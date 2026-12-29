import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[4]
SCRIPT = ROOT / 'pocketbase/seed/chartgen/stem_windows.py'


class StemWindowTest(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.root = Path(home.name)
        self.features = self.root / 'features'
        self.stems = self.root / 'sources' / 'local' / 'stems'
        self.features.mkdir()
        self.stems.mkdir(parents=True)
        self.recording = self.root / 'master.wav'
        data = np.zeros(3 * 44100, dtype='<i2')
        data[66150] = 26000
        data[88200] = 26000
        with wave.open(str(self.recording), 'wb') as stream:
            stream.setparams((1, 2, 44100, 0, 'NONE', 'not compressed'))
            stream.writeframes(data.tobytes())
        digest = hashlib.sha256(self.recording.read_bytes()).hexdigest()
        cache = {'audioToVideoOffsetMs': 200, 'rangeMs': {'startMs': 1000, 'endMs': 2500},
                 'wavSha256': digest}
        meta = {'segmentStartMs': 1000, 'cacheKey': cache, 'status': {'demucs': {'status': 'used'}},
                'audio': {'fileName': self.recording.name, 'sha256': digest}}
        analysis = dict(songKey='local', cacheKey=cache, audio=meta['audio'],
                        audioToVideoOffsetMs=200, rangeMs=cache['rangeMs'])
        (self.stems.parent / 'sources.json').write_text(json.dumps(meta))
        (self.features / 'local.json').write_text(json.dumps(analysis))
        rng = np.random.default_rng(380)
        for part in ('vocals', 'other', 'bass', 'drums'):
            samples = np.zeros(88200, dtype='<i2')
            if part in ('drums', 'vocals'):
                starts = [44100] if part == 'vocals' else [22050, 44100]
                for start in starts:
                    samples[start:start+5000] = rng.integers(-9000, 9000, 5000, dtype='<i2')
            with wave.open(str(self.stems / (part + '.wav')), 'wb') as stream:
                stream.setparams((1, 2, 44100, 0, 'NONE', 'not compressed'))
                stream.writeframes(samples.tobytes())

    def generate(self, target):
        return subprocess.run([sys.executable, '-B', str(SCRIPT), '--features', str(self.features),
                               '--sources', str(self.root / 'sources'), '--masters', str(self.root),
                               '--out', str(self.root / target)],
                              capture_output=True, text=True)

    def test_reads_distinct_and_simultaneous_attacks_in_audio_time(self):
        result = self.generate('a')
        self.assertEqual(result.returncode, 0, result.stderr)
        file = self.root / 'a/local.json'
        data = json.loads(file.read_text())
        self.assertEqual(data['parts']['bass'], [])
        self.assertEqual(data['parts']['other'], [])
        for part, times in [('vocals', [2000]), ('drums', [1500, 2000])]:
            hits = data['parts'][part]
            for t in times:
                self.assertTrue(any(abs(x['atMs'] - t) <= 14 for x in hits))
                self.assertTrue(any(abs(u-t) <= 6 for u in data['frontsMs']))
        self.assertFalse(any(x['atMs'] < 1900 for x in data['parts']['vocals']))
        self.assertEqual(data['audioToVideoOffsetMs'], 200)
        self.assertNotEqual(self.generate('a').returncode, 0)
        self.assertEqual(self.generate('b').returncode, 0)
        self.assertEqual(file.read_bytes(), (self.root / 'b/local.json').read_bytes())

    def test_master_attacks_use_video_clock_and_require_the_registered_file(self):
        result = self.generate('master-index')
        self.assertEqual(result.returncode, 0, result.stderr)
        doc = json.loads((self.root / 'master-index/local.json').read_text())
        for moment in (1700, 2200):
            self.assertTrue(any(abs(t - moment) <= 5 for t in doc['originalMs']))
        self.recording.write_bytes(b'invalid')
        result = self.generate('wrong-file')
        self.assertIn('Wrong audio', result.stderr)

    def test_rejects_wrong_clock_and_unequal_lengths(self):
        file = self.features / 'local.json'
        data = json.loads(file.read_text())
        file.write_text(json.dumps(dict(data, audioToVideoOffsetMs=0)))
        self.assertIn('Mismatched audio analysis', self.generate('bad-clock').stderr)
        file.write_text(json.dumps(data))
        with wave.open(str(self.stems / 'bass.wav'), 'wb') as stream:
            stream.setparams((1, 2, 44100, 0, 'NONE', 'not compressed'))
            stream.writeframes(bytes(88200))
        self.assertIn('Unequal stem lengths', self.generate('bad-length').stderr)


if __name__ == '__main__':
    unittest.main()
