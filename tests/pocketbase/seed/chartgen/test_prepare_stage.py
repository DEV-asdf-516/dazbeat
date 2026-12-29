import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[4]
SCRIPT = ROOT / 'pocketbase/seed/chartgen/prepare_stage.py'


class StagePreparationTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.features = self.home / 'features'
        self.features.mkdir()
        self.src = self.home / 'sources' / 'demo'
        self.src.mkdir(parents=True)
        timing = {
            'tempoCorrectionMargin': 0.4,
            'detectorBiasMs': {'stemOnset': 12.0, 'mixOnset': 12.0, 'ddcOnset': 0.0, 'basicPitch': 0.0},
        }
        self.calibration = self.home / 'calibration.json'
        self.calibration.write_text(json.dumps(timing))
        self.meta = {
            'audio': {'sha256': 'wave'},
            'cacheKey': {'audioToVideoOffsetMs': 125, 'rangeMs': {'startMs': 2300, 'endMs': 8000}},
            'segmentStartMs': 2000.0,
            'frameMs': {'stemOnset': 10},
        }
        self.source_file = self.src / 'sources.json'
        self.source_file.write_text(json.dumps(self.meta))
        self.feature_file = self.features / 'demo.json'
        self.feature_file.write_text(json.dumps({
            **self.meta['cacheKey'], 'audio': self.meta['audio'], 'songKey': 'demo',
            'cacheKey': {
                **self.meta['cacheKey'],
                'calibrationSha256': hashlib.sha256(json.dumps(timing, sort_keys=True).encode()).hexdigest(),
            },
        }))
        self.arrays = {
            'rms_mix': np.r_[np.full(300, .25), np.ones(300)],
            'rms_vocals': np.r_[np.zeros(100), np.full(180, .24), np.zeros(320)],
            'stem_onset_layer': np.array(['vocal', 'melody', 'vocal', 'vocal']),
            'stem_onset_time_ms': np.array([3000, 3300, 3600, 6500]),
            'stem_onset_sustain_ms': np.array([900, 800, 450, 800]),
            'stem_onset_strength': np.ones(4),
            'stem_onset_pitch': np.full(4, 62.0),
        }

    def generate(self, script=SCRIPT):
        np.savez(self.src / 'arrays.npz', **self.arrays)
        return subprocess.run(
            [sys.executable, '-B', str(script), '--features', str(self.features),
             '--sources', str(self.src.parent), '--calibration', str(self.calibration),
             '--out', str(self.home / 'prepared')], capture_output=True, text=True,
        )

    def test_acoustic_time_and_next_articulation_are_preserved(self):
        before = self.feature_file.read_bytes()
        run = self.generate()
        self.assertEqual(run.returncode, 0, run.stderr)
        result = json.loads((self.home / 'prepared/demo.json').read_text())['stageExpression']
        first, second = result['vocals']
        self.assertTrue(first['entry'])
        self.assertFalse(second['entry'])
        self.assertEqual(first['atMs'], 2988)
        self.assertEqual(first['durationMs'], 600)
        self.assertLess(result['intensity'][0], result['intensity'][-1])
        self.assertNotEqual(self.generate().returncode, 0)
        self.assertEqual(self.feature_file.read_bytes(), before)

    def test_does_not_invent_a_hold_from_an_unpitched_entry(self):
        self.arrays['stem_onset_pitch'][:] = np.nan
        self.assertEqual(self.generate().returncode, 0)
        result = json.loads((self.home / 'prepared/demo.json').read_text())['stageExpression']
        self.assertEqual(len(result['vocals']), 1)
        self.assertEqual(result['vocals'][0]['durationMs'], 0)

    def test_recovers_real_instruments_without_treating_octaves_as_extra_voices(self):
        self.arrays.update({
            'stem_onset_time_ms': np.array([3012, 3512, 4012, 4512, 5012, 5512]),
            'stem_onset_layer': np.array(['melody', 'melody', 'melody', 'melody', 'snare', 'bass']),
            'stem_onset_strength': np.full(6, .9),
            'stem_onset_sustain_ms': np.zeros(6),
            'stem_onset_pitch': np.full(6, np.nan),
            'rms_other': np.ones(600),
            'rms_bass': np.zeros(600),
            'rms_drums': np.full(600, .6),
            'mix_attack_ms': np.array([3012, 3512, 4512, 5012, 5512]),
            'basic_pitch_other_start_ms': np.array([3000, 3010, 3500, 3510, 4000, 4010, 4500, 4510]),
            'basic_pitch_other_end_ms': np.array([3300, 3320, 3900, 3800, 4300, 4380, 4700, 4550]),
            'basic_pitch_other_pitch': np.array([60, 72, 60, 60, 60, 64, 60, 64]),
            'basic_pitch_other_frame_ms': np.arange(2000, 8000, 10),
            'basic_pitch_other_posteriors': np.full((600, 88), .87),
        })
        run = self.generate()
        self.assertEqual(run.returncode, 0, run.stderr)
        parts = json.loads((self.home / 'prepared/demo.json').read_text())['stageExpression']['parts']
        self.assertEqual([x['atMs'] for x in parts], [3000, 3500, 4000, 4500, 5000])
        self.assertEqual([x['harmony'] for x in parts], [False, False, True, False, False])
        self.assertEqual(parts[-1]['voice'], 'snare')

    def test_separate_vocal_and_accompaniment_need_three_resolved_tones(self):
        self.arrays.update({
            'basic_pitch_vocals_start_ms': np.array([3000, 3500, 4000, 4500, 5000, 5500]),
            'basic_pitch_vocals_end_ms': np.array([3400, 3800, 4400, 4800, 5300, 5800]),
            'basic_pitch_vocals_pitch': np.full(6, 67),
            'basic_pitch_vocals_frame_ms': np.arange(2000, 8000, 10),
            'basic_pitch_vocals_posteriors': np.full((600, 88), .82),
            'basic_pitch_other_start_ms': np.array([3000, 3010, 3500, 3510, 4000, 4010, 4500, 4550, 5010, 5020, 5500, 5510]),
            'basic_pitch_other_end_ms': np.array([3300, 3320, 3900, 3800, 4400, 4380, 4700, 4750, 5100, 5100, 5850, 5800]),
            'basic_pitch_other_pitch': np.array([60, 64, 60, 72, 55, 67, 60, 64, 60, 64, 60, 64]),
            'basic_pitch_other_frame_ms': np.arange(2000, 8000, 10),
            'basic_pitch_other_posteriors': np.full((600, 88), .87),
        })
        self.arrays['basic_pitch_vocals_posteriors'][350:, :] = .15
        run = self.generate()
        self.assertEqual(run.returncode, 0, run.stderr)
        events = json.loads((self.home / 'prepared/demo.json').read_text())['stageExpression']['voicings']
        self.assertEqual([x for x in events if x['width'] == 3],
                         [{'firstMs': 3000, 'lastMs': 3010, 'width': 3}])
        self.assertEqual({x['firstMs'] for x in events}, {3000, 3500, 4500})

    def test_part_rests_measure_contiguous_silence_in_audio_time(self):
        melody = np.ones(600)
        melody[20:23] = 0
        melody[115:124] = .059
        melody[275:279] = .061
        melody[596:] = 0
        self.arrays.update(rms_other=melody, rms_bass=np.zeros(600), rms_drums=np.ones(600))
        result = self.generate()
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads((self.home / 'prepared/demo.json').read_text())
        gaps = data['stageExpression']['texture']['rests']
        self.assertEqual(gaps['bass'], [[2000, 8000]])
        self.assertEqual(gaps['melody'], [[3150, 3240], [7960, 8000]])

    def test_stem_blocks_capture_a_short_release_that_the_onset_window_missed(self):
        self.arrays.update(rms_other=np.ones(600), rms_bass=np.ones(600), rms_drums=np.ones(600))
        root = self.src / 'stems'
        root.mkdir()
        blocks = np.full((300, 882), 2000, dtype='<i2')
        blocks[12] = 0
        blocks[179:182] = 0
        with wave.open(str(root / 'bass.wav'), 'wb') as f:
            f.setparams((1, 2, 44100, 0, 'NONE', 'not compressed'))
            f.writeframes(blocks.tobytes())
        result = self.generate()
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads((self.home / 'prepared/demo.json').read_text())
        self.assertEqual(data['stageExpression']['texture']['rests']['bass'], [[5580, 5640]])

    def test_new_section_needs_a_matching_recording_and_offset(self):
        self.arrays.update(rms_other=np.ones(600), rms_bass=np.zeros(600), rms_drums=np.zeros(600))
        script = self.home / SCRIPT.name
        shutil.copyfile(SCRIPT, script)
        shutil.copyfile(SCRIPT.with_name('hashing.py'), self.home / 'hashing.py')
        direction = [{'fromMs': 3300, 'part': 'vocal', 'shape': 'response'}]
        for audio, offset, matches in [('wave', 125, True), ('other', 125, False), ('wave', 0, False)]:
            with self.subTest(audio=audio, offset=offset):
                sheet = {'demo': {'sha256': audio, 'offsetMs': offset, 'sections': direction}}
                script.with_name('stageDirections.json').write_text(json.dumps(sheet))
                result = self.generate(script)
                self.assertEqual(result.returncode, 0, result.stderr)
                path = self.home / 'prepared'
                section = json.loads((path / 'demo.json').read_text())['stageExpression']['texture']
                self.assertEqual(section.get('directions'), direction if matches else None)
                self.assertEqual(section['startMs'], 2000)
                self.assertEqual(section['hopMs'], 90)
                self.assertEqual(section['frames'][0][0], 0)
                self.assertGreater(section['frames'][13][0], 0)
                self.assertTrue(all(row[2:4] == [0, 0] for row in section['frames']))
                path.rename(self.home / f'check-{audio}-{offset}')

    def test_only_marks_a_vocal_pickup_when_pitch_and_an_energy_rise_agree(self):
        self.arrays.update({
            'basic_pitch_vocals_start_ms': np.array([3000, 5100]),
            'basic_pitch_vocals_end_ms': np.array([3400, 5500]),
            'basic_pitch_vocals_pitch': np.full(2, 65),
            'basic_pitch_vocals_frame_ms': np.arange(2000, 8000, 10),
            'basic_pitch_vocals_posteriors': np.full((600, 88), .75),
            'stem_onset_layer': np.array(['melody'] * 4),
        })
        self.arrays['rms_vocals'][430:490] = .5
        run = self.generate()
        self.assertEqual(run.returncode, 0, run.stderr)
        expr = json.loads((self.home / 'prepared/demo.json').read_text())['stageExpression']
        self.assertNotIn('texture', expr)
        self.assertEqual(len(expr['vocals']), 1)
        onset = expr['vocals'][0]
        self.assertTrue(onset['front'])
        self.assertEqual(onset['durationMs'], 0)
        self.assertIsNone(onset['pitch'])
        self.assertAlmostEqual(onset['atMs'], 3000, delta=40)

    def test_invalid_stem_energy_is_rejected(self):
        self.arrays.update(rms_other=np.ones(600), rms_bass=np.zeros(600), rms_drums=np.zeros(600))
        self.arrays['rms_drums'][230] = np.nan
        self.assertIn('Invalid texture frames', self.generate().stderr)
        self.assertFalse((self.home / 'prepared/demo.json').exists())

    def test_wrong_source_or_timing_never_publishes_song(self):
        self.meta['cacheKey']['audioToVideoOffsetMs'] += 50
        self.source_file.write_text(json.dumps(self.meta))
        self.assertIn('Analysis source mismatch', self.generate().stderr)
        self.assertFalse((self.home / 'prepared/demo.json').exists())


if __name__ == '__main__':
    unittest.main()
