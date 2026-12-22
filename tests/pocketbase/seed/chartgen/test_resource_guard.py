import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = 'pocketbase/seed/chartgen/resource_guard.py'
sys.path.insert(0, str(REPO_ROOT / 'pocketbase/seed/chartgen'))

import resource_guard

LINUX_MEMINFO = (
    'MemTotal:       16384000 kB\n'
    'MemFree:         1024000 kB\n'
    'MemAvailable:    7340032 kB\n'
    'SwapCached:            0 kB\n'
    'SwapTotal:       4194304 kB\n'
    'SwapFree:        3145728 kB\n'
    'HugePages_Total:       0\n'
)
NORMAL = {
    'pressureLevel': 1,
    'availableMb': 8192,
    'swapUsedMb': 1000,
    'freeDiskMb': 100000,
    'load1': 1.0,
    'ncpu': 10,
    'testcontainersCount': 0,
    'processes': [],
    'childRssMb': 500,
}
LONG_CHILD_MS = 30_000
SHORT_CHILD_MS = 5000
EXIT_WAIT_MS = 5000
POLL_MS = 100
MS_PER_S = 1000


def is_alive(pid):
    deadline = time.monotonic() + EXIT_WAIT_MS / MS_PER_S
    while time.monotonic() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        time.sleep(POLL_MS / MS_PER_S)
    return True


class ResourceGuardTest(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.marker = self.root / 'started'

    def tearDown(self):
        self.temp_dir.cleanup()

    def child(self, duration_ms):
        code = (
            f'import pathlib, time; pathlib.Path({str(self.marker)!r}).write_text("x"); '
            f'time.sleep({duration_ms / MS_PER_S})'
        )
        return [sys.executable, '-c', code]

    def family(self, ignores_term, child_ms):
        pid_path = self.root / 'grandchild.pid'
        code = (
            'import pathlib, signal, subprocess, sys, time\n'
            f'if {ignores_term}:\n'
            '    signal.signal(signal.SIGTERM, signal.SIG_IGN)\n'
            f"grandchild = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep({LONG_CHILD_MS / MS_PER_S})'])\n"
            f'pathlib.Path({str(pid_path)!r}).write_text(str(grandchild.pid))\n'
            f'time.sleep({child_ms / MS_PER_S})\n'
        )
        return [sys.executable, '-c', code], pid_path

    def guard(self, readings, command=None, is_precheck=False):
        readings_path = self.root / 'readings.jsonl'
        readings_path.write_text(''.join(json.dumps({**NORMAL, **reading}) + '\n' for reading in readings))
        args = [sys.executable, SCRIPT, '--readings', str(readings_path)]
        args += ['--precheck'] if is_precheck else ['--', *command]
        completed = subprocess.run(args, cwd=REPO_ROOT, capture_output=True, text=True, check=False)
        return completed.returncode, json.loads(completed.stdout)

    def test_linux_memory_comes_from_proc_meminfo_and_has_no_pressure_level(self):
        (self.root / 'meminfo').write_text(LINUX_MEMINFO)

        with mock.patch.object(resource_guard.sys, 'platform', 'linux'), mock.patch.object(
            resource_guard, 'PROC_DIR', self.root
        ):
            memory = resource_guard.read_memory()

        self.assertEqual(memory, {'pressureLevel': None, 'availableMb': 7168, 'swapUsedMb': 1024})

    def test_an_unmeasured_pressure_level_neither_refuses_nor_stops_the_child(self):
        code, result = self.guard([{'pressureLevel': None}] * 3, self.child(SHORT_CHILD_MS // 5))

        self.assertEqual(code, 0)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['precheck']['failures'], [])

    def test_one_warning_pressure_sample_stops_the_child(self):
        code, result = self.guard([{}, {'pressureLevel': 2}], self.child(LONG_CHILD_MS))

        self.assertEqual(code, 1)
        self.assertEqual(result['status'], 'stopped')
        self.assertIn('pressure', result['stopReason'])
        self.assertIsNotNone(result['signal'])
        self.assertLess(result['elapsedMs'], LONG_CHILD_MS)

    def test_swap_growth_in_one_sample_does_not_stop_the_child(self):
        code, result = self.guard([{}, {'swapUsedMb': 3000}, {}], self.child(SHORT_CHILD_MS))

        self.assertEqual(code, 0)
        self.assertEqual(result['status'], 'ok')
        self.assertIsNone(result['stopReason'])
        self.assertEqual(result['exitCode'], 0)
        self.assertEqual(result['swapGrowthMb'], 2000)

    def test_swap_growth_over_consecutive_samples_stops_the_child(self):
        growth = {'swapUsedMb': 3000}
        code, result = self.guard([{}, growth, growth, growth], self.child(LONG_CHILD_MS))

        self.assertEqual(code, 1)
        self.assertEqual(result['status'], 'stopped')
        self.assertIn('swap', result['stopReason'])

    def test_reserve_and_footprint_limits_stop_the_child(self):
        _, reserve = self.guard([{}, {'availableMb': 1000}], self.child(LONG_CHILD_MS))
        _, footprint = self.guard([{}, {'childRssMb': 9500}], self.child(LONG_CHILD_MS))

        self.assertEqual(reserve['status'], 'stopped')
        self.assertIn('available memory', reserve['stopReason'])
        self.assertEqual(footprint['status'], 'stopped')
        self.assertIn('footprint', footprint['stopReason'])
        self.assertEqual(footprint['peakRssMb'], 9500)

    def test_records_the_mps_peaks_the_child_reports(self):
        code = (
            'import json, os; '
            "json.dump({'mpsAllocatedPeakBytes': 1024, 'mpsDriverPeakBytes': 4096}, "
            "open(os.environ['DAZBEAT_MPS_PEAKS_PATH'], 'w'))"
        )
        _, reported = self.guard([{}], [sys.executable, '-c', code])
        _, silent = self.guard([{}], [sys.executable, '-c', 'pass'])

        self.assertEqual((reported['mpsAllocatedPeakBytes'], reported['mpsDriverPeakBytes']), (1024, 4096))
        self.assertEqual(reported['peakRssMb'], 0)
        self.assertEqual((silent['mpsAllocatedPeakBytes'], silent['mpsDriverPeakBytes']), (None, None))

    def test_a_stopped_child_that_ignores_term_is_killed_with_its_grandchild(self):
        command, pid_path = self.family(True, LONG_CHILD_MS)

        code, result = self.guard([{}, {}, {'pressureLevel': 2}], command)

        self.assertEqual((code, result['status']), (1, 'stopped'))
        self.assertEqual(result['signal'], 9)
        self.assertFalse(is_alive(int(pid_path.read_text())))

    def test_a_grandchild_left_after_a_normal_exit_is_killed(self):
        command, pid_path = self.family(False, 0)

        code, result = self.guard([{}], command)

        self.assertEqual((code, result['status']), (0, 'ok'))
        self.assertFalse(is_alive(int(pid_path.read_text())))

    def test_a_failing_monitor_stops_the_child_before_it_fails(self):
        command, pid_path = self.family(False, LONG_CHILD_MS)
        readings_path = self.root / 'readings.jsonl'
        broken = {key: value for key, value in NORMAL.items() if key != 'swapUsedMb'}
        readings_path.write_text(json.dumps(NORMAL) + '\n' + json.dumps(broken) + '\n')

        completed = subprocess.run(
            [sys.executable, SCRIPT, '--readings', str(readings_path), '--', *command],
            cwd=REPO_ROOT,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertNotEqual(completed.returncode, 0)
        self.assertIn('KeyError', completed.stderr)
        self.assertFalse(is_alive(int(pid_path.read_text())))

    def test_failing_prechecks_start_nothing_and_stop_no_other_process(self):
        bystander = subprocess.Popen([sys.executable, '-c', f'import time; time.sleep({LONG_CHILD_MS / MS_PER_S})'])
        try:
            heavy = {
                'processes': [
                    {'pid': bystander.pid, 'ppid': 1, 'cpuPercent': 150, 'rssMb': 100, 'command': 'user-app'}
                ]
            }
            memory_code, memory = self.guard([{'availableMb': 4000}], self.child(LONG_CHILD_MS))
            heavy_code, heavy_result = self.guard([heavy], self.child(LONG_CHILD_MS))
            precheck_code, precheck = self.guard([heavy], is_precheck=True)

            self.assertEqual((memory_code, memory['status']), (1, 'refused'))
            self.assertIn('available memory', ' '.join(memory['precheck']['failures']))
            self.assertEqual((heavy_code, heavy_result['status']), (1, 'refused'))
            self.assertIn(f'heavy process {bystander.pid}', ' '.join(heavy_result['precheck']['failures']))
            self.assertEqual(precheck_code, 1)
            self.assertNotEqual(precheck['failures'], [])
            self.assertFalse(self.marker.exists())
            self.assertIsNone(bystander.poll())
            os.kill(bystander.pid, 0)
        finally:
            bystander.kill()
            bystander.wait()


if __name__ == '__main__':
    unittest.main()
