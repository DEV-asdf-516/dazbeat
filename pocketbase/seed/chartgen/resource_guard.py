import argparse
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from pathlib import Path

PRESSURE_NORMAL = 1
PRESSURE_WARNING = 2
MIN_START_AVAILABLE_MB = 6 * 1024
MAX_START_SWAP_USED_MB = 6144
MIN_START_FREE_DISK_MB = 20 * 1024
LOAD_PER_CPU_LIMIT = 0.5
HEAVY_CPU_PERCENT = 100
HEAVY_RSS_MB = 4 * 1024
SAMPLE_INTERVAL_MS = 2000
MIN_RUN_AVAILABLE_MB = 1536
MAX_FOOTPRINT_MB = 9216
MAX_ELAPSED_MS = 2_700_000
MAX_SWAP_GROWTH_MB = 1024
SWAP_GROWTH_SAMPLES = 3
KILL_GRACE_MS = 10_000
POLL_MS = 100
DOCKER_TIMEOUT_MS = 10_000
MS_PER_S = 1000
NS_PER_MS = 1_000_000
TESTCONTAINERS_LABEL = 'label=org.testcontainers=true'
MPS_PEAKS_ENV = 'DAZBEAT_MPS_PEAKS_PATH'
PS_FIELDS = ('pid', 'ppid', 'pcpu', 'rss', 'comm')
KB_PER_MB = 1024
PROC_DIR = Path('/proc')


class LiveReadings:
    def sample(self, child_pid=None):
        processes = read_processes()
        return {
            **read_memory(),
            'freeDiskMb': shutil.disk_usage(Path.home()).free / (1024 * 1024),
            'load1': os.getloadavg()[0],
            'ncpu': os.cpu_count(),
            'testcontainersCount': count_testcontainers(),
            'processes': processes,
            'childRssMb': tree_rss_mb(processes, child_pid),
        }


class ReplayReadings:
    def __init__(self, path):
        self.lines = [json.loads(line) for line in Path(path).read_text(encoding='utf-8').splitlines() if line.strip()]
        self.index = 0

    def sample(self, child_pid=None):
        reading = self.lines[min(self.index, len(self.lines) - 1)]
        self.index += 1
        return {'childRssMb': 0, 'processes': [], 'testcontainersCount': 0, **reading}


def open_readings(path):
    return LiveReadings() if path is None else ReplayReadings(path)


def read_command(command):
    return subprocess.run(command, capture_output=True, text=True, check=True).stdout.strip()


def read_memory():
    if sys.platform == 'darwin':
        return {
            'pressureLevel': int(read_command(['sysctl', '-n', 'kern.memorystatus_vm_pressure_level'])),
            'availableMb': read_available_mb(),
            'swapUsedMb': read_swap_used_mb(),
        }
    meminfo_mb = parse_meminfo_mb((PROC_DIR / 'meminfo').read_text(encoding='utf-8'))
    return {
        'pressureLevel': None,
        'availableMb': meminfo_mb['MemAvailable'],
        'swapUsedMb': meminfo_mb['SwapTotal'] - meminfo_mb['SwapFree'],
    }


def parse_meminfo_mb(text):
    return {
        match.group(1): int(match.group(2)) / KB_PER_MB
        for match in re.finditer(r'^(\w+):\s+(\d+) kB$', text, flags=re.MULTILINE)
    }


def read_available_mb():
    text = read_command(['vm_stat'])
    page_size = int(re.search(r'page size of (\d+) bytes', text).group(1))
    pages = {
        match.group(1): int(match.group(2))
        for match in re.finditer(r'^Pages ([a-z ]+):\s+(\d+)\.', text, flags=re.MULTILINE)
    }
    available = sum(pages.get(name, 0) for name in ('free', 'inactive', 'speculative', 'purgeable'))
    return available * page_size / (1024 * 1024)


def read_swap_used_mb():
    text = read_command(['sysctl', '-n', 'vm.swapusage'])
    return float(re.search(r'used = ([\d.]+)M', text).group(1))


def count_testcontainers():
    try:
        result = subprocess.run(
            ['docker', 'ps', '-q', '--filter', TESTCONTAINERS_LABEL],
            capture_output=True,
            text=True,
            check=False,
            timeout=DOCKER_TIMEOUT_MS / MS_PER_S,
        )
    except FileNotFoundError:
        return 0
    except subprocess.TimeoutExpired:
        return None
    return len(result.stdout.split()) if result.returncode == 0 else 0


def read_processes():
    text = read_command(['ps', '-Ao', ','.join(f'{field}=' for field in PS_FIELDS)])
    processes = []
    for line in text.splitlines():
        fields = line.split(None, len(PS_FIELDS) - 1)
        if len(fields) < len(PS_FIELDS):
            continue
        row = dict(zip(PS_FIELDS, fields))
        processes.append(
            {
                'pid': int(row['pid']),
                'ppid': int(row['ppid']),
                'cpuPercent': float(row['pcpu']),
                'rssMb': int(row['rss']) / KB_PER_MB,
                'command': row['comm'],
            }
        )
    return processes


def tree_rss_mb(processes, root_pid):
    if root_pid is None:
        return 0
    tree = {root_pid}
    grew = True
    while grew:
        children = {process['pid'] for process in processes if process['ppid'] in tree} - tree
        tree |= children
        grew = bool(children)
    return sum(process['rssMb'] for process in processes if process['pid'] in tree)


def precheck(readings):
    reading = readings.sample()
    failures = []
    if reading['pressureLevel'] is not None and reading['pressureLevel'] != PRESSURE_NORMAL:
        failures.append(f"memory pressure level {reading['pressureLevel']} is not normal")
    if reading['availableMb'] < MIN_START_AVAILABLE_MB:
        failures.append(f"available memory {reading['availableMb']:.0f} MB is under {MIN_START_AVAILABLE_MB} MB")
    if reading['swapUsedMb'] > MAX_START_SWAP_USED_MB:
        failures.append(f"swap used {reading['swapUsedMb']:.0f} MB is over {MAX_START_SWAP_USED_MB} MB")
    if reading['freeDiskMb'] < MIN_START_FREE_DISK_MB:
        failures.append(f"free disk {reading['freeDiskMb']:.0f} MB is under {MIN_START_FREE_DISK_MB} MB")
    if reading['load1'] > reading['ncpu'] * LOAD_PER_CPU_LIMIT:
        failures.append(f"1-minute load {reading['load1']:.2f} is over {reading['ncpu'] * LOAD_PER_CPU_LIMIT:g}")
    if reading['testcontainersCount'] is None:
        failures.append(f'docker did not answer within {DOCKER_TIMEOUT_MS} ms, Testcontainers unknown')
    elif reading['testcontainersCount'] > 0:
        failures.append(f"{reading['testcontainersCount']} Testcontainers container(s) running")
    for process in reading['processes']:
        if process['pid'] != os.getpid() and (
            process['cpuPercent'] > HEAVY_CPU_PERCENT or process['rssMb'] > HEAVY_RSS_MB
        ):
            failures.append(
                f"heavy process {process['pid']} {process['command']}: "
                f"{process['cpuPercent']:.0f}% CPU, {process['rssMb']:.0f} MB RSS"
            )
    return {'failures': failures, 'reading': reading}


def run_guarded(command, env, readings, cwd=None):
    checked = precheck(readings)
    result = {
        'status': 'refused',
        'exitCode': None,
        'signal': None,
        'stopReason': None,
        'elapsedMs': 0,
        'peakRssMb': 0,
        'swapGrowthMb': 0,
        'mpsAllocatedPeakBytes': None,
        'mpsDriverPeakBytes': None,
        'precheck': checked,
        'log': '',
    }
    if checked['failures']:
        return result

    start_swap_mb = checked['reading']['swapUsedMb']
    swap_streak = 0
    started_ms = time.monotonic_ns() // NS_PER_MS
    next_sample_ms = started_ms + SAMPLE_INTERVAL_MS
    with (
        tempfile.TemporaryDirectory() as work_dir,
        tempfile.TemporaryFile(mode='w+', encoding='utf-8', errors='replace') as log,
    ):
        peaks_path = Path(work_dir) / 'mps-peaks.json'
        child = subprocess.Popen(
            command,
            env={**env, MPS_PEAKS_ENV: str(peaks_path)},
            cwd=cwd,
            stdout=log,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        try:
            while child.poll() is None:
                time.sleep(POLL_MS / MS_PER_S)
                now_ms = time.monotonic_ns() // NS_PER_MS
                if now_ms - started_ms > MAX_ELAPSED_MS:
                    result['stopReason'] = f'elapsed over {MAX_ELAPSED_MS} ms'
                    break
                if now_ms < next_sample_ms or child.poll() is not None:
                    continue
                next_sample_ms = now_ms + SAMPLE_INTERVAL_MS
                reading = readings.sample(child.pid)
                growth_mb = reading['swapUsedMb'] - start_swap_mb
                result['peakRssMb'] = max(result['peakRssMb'], reading['childRssMb'])
                result['swapGrowthMb'] = max(result['swapGrowthMb'], growth_mb)
                swap_streak = swap_streak + 1 if growth_mb > MAX_SWAP_GROWTH_MB else 0
                result['stopReason'] = find_stop_reason(reading, swap_streak)
                if result['stopReason'] is not None:
                    break
        except BaseException:
            stop_child(child)
            raise
        if result['stopReason'] is not None:
            stop_child(child)
        child.wait()
        signal_group(child, signal.SIGKILL)
        log.seek(0)
        result['log'] = log.read()
        try:
            peaks = json.loads(peaks_path.read_text(encoding='utf-8'))
            result['mpsAllocatedPeakBytes'] = peaks['mpsAllocatedPeakBytes']
            result['mpsDriverPeakBytes'] = peaks['mpsDriverPeakBytes']
        except (OSError, ValueError, KeyError):
            pass
    result['elapsedMs'] = time.monotonic_ns() // NS_PER_MS - started_ms
    if child.returncode < 0:
        result['signal'] = -child.returncode
    else:
        result['exitCode'] = child.returncode
    if result['stopReason'] is not None:
        result['status'] = 'stopped'
    else:
        result['status'] = 'ok' if child.returncode == 0 else 'failed'
    return result


def find_stop_reason(reading, swap_streak):
    if reading['pressureLevel'] is not None and reading['pressureLevel'] >= PRESSURE_WARNING:
        return f"memory pressure level {reading['pressureLevel']}"
    if reading['availableMb'] < MIN_RUN_AVAILABLE_MB:
        return f"available memory {reading['availableMb']:.0f} MB under {MIN_RUN_AVAILABLE_MB} MB"
    if reading['childRssMb'] > MAX_FOOTPRINT_MB:
        return f"process footprint {reading['childRssMb']:.0f} MB over {MAX_FOOTPRINT_MB} MB"
    if swap_streak >= SWAP_GROWTH_SAMPLES:
        return f'swap grew over {MAX_SWAP_GROWTH_MB} MB in {SWAP_GROWTH_SAMPLES} consecutive samples'
    return None


def stop_child(child):
    signal_group(child, signal.SIGTERM)
    try:
        child.wait(timeout=KILL_GRACE_MS / MS_PER_S)
    except subprocess.TimeoutExpired:
        pass
    signal_group(child, signal.SIGKILL)


def signal_group(child, signum):
    try:
        os.killpg(child.pid, signum)
    except (ProcessLookupError, PermissionError):
        pass


def main():
    parser = argparse.ArgumentParser(description='Pre-check resources and run one model process under limits.')
    parser.add_argument('--readings', type=Path)
    parser.add_argument('--precheck', action='store_true')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    readings = open_readings(args.readings)
    if args.precheck:
        result = precheck(readings)
        print(json.dumps(result))
        return 1 if result['failures'] else 0
    command = args.command[1:] if args.command[:1] == ['--'] else args.command
    if not command:
        parser.error('a command to run is required')
    result = run_guarded(command, dict(os.environ), readings)
    print(json.dumps(result))
    return 0 if result['status'] == 'ok' else 1


if __name__ == '__main__':
    sys.exit(main())
