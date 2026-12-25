import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

CHARTGEN = Path(__file__).resolve().parents[4] / 'pocketbase/seed/chartgen'
sys.path.insert(0, str(CHARTGEN))
import setup_models


class SetupModelsTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.root = Path(self.temp_dir.name) / 'managed'
        self.hub = Path(self.temp_dir.name) / 'hub'
        self.entries = setup_models.read_entries('ensomi')
        self.receipt = self.root / 'ensomi-ready.json'
        self.fingerprint = {'python': [3, 10], 'packages': {'ensomi-model': 'pinned'}}
        self.weight = self.hub / 'pinned-weight'
        self.install = patch.object(setup_models, 'install_environment').start()
        self.probe = patch.object(
            setup_models, 'environment_fingerprint', return_value=self.fingerprint
        ).start()
        self.original_run_install = setup_models.run_install
        self.download = patch.object(setup_models, 'run_install', side_effect=self.fake_download).start()
        self.env = patch.dict(os.environ, {'HF_HUB_CACHE': str(self.hub)}).start()
        self.addCleanup(patch.stopall)

    def fake_download(self, command):
        self.assertEqual(command[-2], '--download-manifest')
        self.weight.parent.mkdir(parents=True, exist_ok=True)
        self.weight.write_bytes(b'fixture')
        Path(command[-1]).write_text(json.dumps({str(self.weight): self.weight.stat().st_size}), encoding='utf-8')

    def prepare(self):
        setup_models.prepare(self.root, 'ensomi')

    def test_missing_then_complete_reuses_without_install_or_download(self):
        self.prepare()
        self.assertEqual(self.install.call_count, 1)
        self.assertEqual(self.download.call_count, 1)
        self.assertTrue(self.receipt.is_file())
        self.prepare()
        self.assertEqual(self.install.call_count, 1)
        self.assertEqual(self.download.call_count, 1)

    def test_partial_weights_are_not_ready_and_are_repaired(self):
        self.prepare()
        self.weight.write_bytes(b'broken')
        self.prepare()
        self.assertEqual(self.download.call_count, 2)
        self.assertEqual(self.install.call_count, 1)
        self.assertEqual(self.weight.read_bytes(), b'fixture')
        self.prepare()
        self.assertEqual(self.download.call_count, 2)

    def test_missing_environment_is_not_ready_even_with_receipt(self):
        self.prepare()
        self.probe.side_effect = [RuntimeError('missing dependency'), self.fingerprint]
        self.prepare()
        self.assertEqual(self.install.call_count, 2)
        self.assertEqual(self.download.call_count, 2)

    def test_failed_preparation_does_not_publish_receipt_and_retries_next_run(self):
        self.download.side_effect = RuntimeError('offline')
        with self.assertRaisesRegex(RuntimeError, 'offline'):
            self.prepare()
        self.assertFalse(self.receipt.exists())
        self.download.side_effect = self.fake_download
        self.prepare()
        self.assertTrue(self.receipt.is_file())
        self.assertEqual(self.download.call_count, 2)

    def test_refused_resource_guard_does_not_start_install_command(self):
        with patch.object(setup_models.resource_guard, 'run_guarded', return_value={
            'status': 'refused', 'log': '', 'precheck': {'failures': ['available memory too low']},
            'stopReason': None, 'exitCode': None,
        }) as guard:
            with self.assertRaisesRegex(RuntimeError, 'available memory too low'):
                self.original_run_install(['uv', 'venv'])
            guard.assert_called_once()

    def test_download_rejects_partial_snapshot_even_if_local_download_returns_it(self):
        entry = self.entries[0]
        snapshot = self.hub / 'snapshot'
        snapshot.mkdir(parents=True)
        (snapshot / 'config.json').write_bytes(b'{}')
        info = SimpleNamespace(
            sha=entry['revision'],
            siblings=[SimpleNamespace(rfilename='config.json', size=2),
                      SimpleNamespace(rfilename='model.safetensors', size=10)],
        )
        api = Mock()
        api.model_info.return_value = info
        download = Mock(return_value=str(snapshot))
        hf = SimpleNamespace(HfApi=Mock(return_value=api), snapshot_download=download, hf_hub_download=Mock())
        with patch.dict(sys.modules, {'huggingface_hub': hf}):
            with self.assertRaisesRegex(RuntimeError, 'Incomplete pinned snapshot'):
                setup_models.download_weights([entry])
            (snapshot / 'model.safetensors').write_bytes(b'0123456789')
            files = setup_models.download_weights([entry])
        self.assertEqual(files[str(snapshot / 'model.safetensors')], 10)
        api.model_info.assert_called_with(entry['weights']['repository'], revision=entry['revision'], files_metadata=True)
        download.assert_called_with(
            repo_id=entry['weights']['repository'], revision=entry['revision'],
            allow_patterns=entry['weights']['download'], cache_dir=str(self.hub), max_workers=2,
        )

    def test_failed_weight_repair_keeps_environment_evidence_for_next_attempt(self):
        self.prepare()
        self.weight.unlink()
        self.download.side_effect = RuntimeError('offline')
        with self.assertRaisesRegex(RuntimeError, 'offline'):
            self.prepare()
        self.assertTrue(self.receipt.is_file())
        self.assertEqual(self.install.call_count, 1)
        self.download.side_effect = self.fake_download
        self.prepare()
        self.assertEqual(self.install.call_count, 1)
        self.assertEqual(self.download.call_count, 3)

    def test_mapper_backbones_are_pinned_and_main_ref_drift_invalidates_receipt(self):
        entries = setup_models.read_entries('mapper')
        files = {}
        for entry in entries:
            for backbone in entry['weights']['backboneConfigs']:
                ref = self.hub / f"models--{backbone['repository'].replace('/', '--')}" / 'refs/main'
                ref.parent.mkdir(parents=True, exist_ok=True)
                ref.write_text(backbone['revision'], encoding='utf-8')
                files[str(ref)] = ref.stat().st_size
        self.assertTrue(setup_models.complete_weights(entries, {'weights': files}))
        ref.write_text('0' * len(backbone['revision']), encoding='utf-8')
        self.assertFalse(setup_models.complete_weights(entries, {'weights': files}))

    def test_changed_registry_requires_new_completion_record(self):
        self.prepare()
        changed = [{**self.entries[0], 'revision': 'different-pinned-revision'}]
        with patch.object(setup_models, 'read_entries', return_value=changed):
            self.prepare()
        self.assertEqual(self.install.call_count, 2)
        self.assertEqual(self.download.call_count, 2)


if __name__ == '__main__':
    unittest.main()
