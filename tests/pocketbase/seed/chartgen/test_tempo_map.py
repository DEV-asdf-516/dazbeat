import sys
import unittest
from pathlib import Path

import numpy as np

REPO_ROOT = Path(__file__).resolve().parents[4]
sys.path.insert(0, str(REPO_ROOT / 'pocketbase/seed/chartgen'))

import tempo_map


class FreeSegmentTest(unittest.TestCase):
    def test_records_the_median_tracker_beat_interval_inside_the_range(self):
        beats_ms = np.array([0, 900, 1500, 2300, 2900, 5000], dtype=np.float64)

        segment = tempo_map.free_segment(1000, 3000, beats_ms)

        self.assertEqual(segment['trackerBeatIntervalMs'], 700.0)
        self.assertEqual(segment['beatsMs'], [])

    def test_has_no_tracker_interval_with_fewer_than_two_beats(self):
        segment = tempo_map.free_segment(1000, 3000, np.array([0, 1500, 5000], dtype=np.float64))

        self.assertIsNone(segment['trackerBeatIntervalMs'])


if __name__ == '__main__':
    unittest.main()
