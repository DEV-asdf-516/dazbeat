import argparse
import json
import math
import statistics
import subprocess
import sys
from pathlib import Path

import numpy as np
import rosu_pp_py

import align_reference
import analyze_audio
import audio_events
import synthetic_fixtures
import tempo_map

CALIBRATION_VERSION = 2
DIFFICULTIES = ('easy', 'normal', 'hard', 'expert')
KEY_COUNT = 4
DENSITY_PERCENTILE = 95
SPACING_PERCENTILE = 5
DENSITY_WINDOW_MS = 2000
MS_PER_S = 1000
OSU_WIDTH = 512
BIAS_SEARCH_MS = 60
BIAS_DETECTOR_VOICES = {
    'adtof_hit_ms': audio_events.DRUM_VOICES,
    'basic_pitch_vocals_start_ms': ('vocal',),
    'basic_pitch_other_start_ms': ('melody',),
    'basic_pitch_bass_start_ms': ('bass',),
    'stem_onset_time_ms': tuple(audio_events.VOICE_STEMS),
    'mix_attack_ms': tuple(audio_events.VOICE_STEMS),
    'ddc_peak_ms': tuple(audio_events.VOICE_STEMS),
}
SMALLEST_POSITIVE_MARGIN = math.nextafter(0.0, math.inf)
OSU_Y = 192
OSU_TAP = 1
OSU_HOLD = 128
OVERALL_DIFFICULTY = 8
ANALYZER = Path(__file__).resolve().parent / 'analyze_audio.py'
LIMITS = {
    'maxNotesPerSecond': (
        DENSITY_PERCENTILE,
        max,
        f'{DENSITY_PERCENTILE}th percentile of distinct note times per second over {DENSITY_WINDOW_MS} ms windows, '
        'pooled across songs, not below the difficulty before',
    ),
    'minGapMs': (
        SPACING_PERCENTILE,
        min,
        f'{SPACING_PERCENTILE}th percentile of the gap between neighbouring note times, pooled across songs, '
        'not above the difficulty before',
    ),
    'comfortLaneGapMs': (
        SPACING_PERCENTILE,
        min,
        f'{SPACING_PERCENTILE}th percentile of the gap from the end of a note to the next note in its lane, pooled '
        'across songs, not above the difficulty before',
    ),
    'minHoldMs': (
        SPACING_PERCENTILE,
        min,
        f'{SPACING_PERCENTILE}th percentile of the hold length, pooled across songs, not above the difficulty before',
    ),
    'minHoldSpanBeats': (
        SPACING_PERCENTILE,
        min,
        f'{SPACING_PERCENTILE}th percentile of the beats from a hold start to the first note at or after its end, a '
        'beat being the most common gap of the easy chart, pooled across songs, not above the difficulty before',
    ),
    'minReleaseGapMs': (
        SPACING_PERCENTILE,
        min,
        f'{SPACING_PERCENTILE}th percentile of the gap from a hold end to the next note, pooled across songs, not '
        'above the difficulty before',
    ),
}


def main():
    parser = argparse.ArgumentParser(description='Derive the chartgen calibration file.')
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--generator-version', required=True)
    phases = parser.add_subparsers(dest='phase', required=True)
    timing = phases.add_parser(
        'timing', help='Derive detectorBiasMs and tempoCorrectionMargin from synthetic fixtures.'
    )
    timing.add_argument('--work', required=True, type=Path)
    timing.add_argument('cases', nargs='*')
    charts = phases.add_parser('charts', help='Derive the physical limits of each difficulty from legacy charts.')
    charts.add_argument('--legacy-data', required=True, type=Path)
    charts.add_argument('song_keys', nargs='+')
    args = parser.parse_args()

    calibration = json.loads(args.out.read_text(encoding='utf-8')) if args.out.is_file() else {}
    calibration['calibrationVersion'] = CALIBRATION_VERSION
    calibration.setdefault('sources', {})
    if args.phase == 'timing':
        unknown = [name for name in args.cases if name not in synthetic_fixtures.CASES]
        if unknown:
            print(f'Unknown cases: {", ".join(unknown)}', file=sys.stderr)
            return 2
        values = derive_timing(args.work, args.cases or list(synthetic_fixtures.CASES), args.generator_version)
    else:
        values = derive_chart_limits(args.legacy_data, args.song_keys)
    if values is None:
        return 2
    for name, (value, source) in values.items():
        group, _, difficulty = name.partition('.')
        if difficulty:
            calibration.setdefault(group, {})[difficulty] = value
        else:
            calibration[name] = value
        calibration['sources'][name] = source
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(calibration, indent=2) + '\n', encoding='utf-8')
    return 0


def derive_timing(work_dir, case_names, generator_version):
    audio_dir = work_dir / 'audio'
    truths = {}
    for name in case_names:
        synthetic_fixtures.render_case(name, audio_dir)
        truth = json.loads((audio_dir / f'{name}.truth.json').read_text(encoding='utf-8'))
        if any(segment['kind'] == 'gridded' for segment in truth['segments']):
            truths[name] = truth
    manifest_path = work_dir / 'manifest.json'
    manifest_path.write_text(
        json.dumps(
            {
                'songs': [
                    {
                        'key': name,
                        'youtubeVideoId': name,
                        'gameStartMs': round(truth['segments'][0]['startMs']),
                        'gameEndMs': round(truth['segments'][-1]['endMs']),
                    }
                    for name, truth in truths.items()
                ]
            }
        ),
        encoding='utf-8',
    )
    bootstrap_path = work_dir / 'bootstrap-calibration.json'
    bootstrap_path.write_text(
        json.dumps(
            {
                'tempoCorrectionMargin': 0,
                'detectorBiasMs': {detector: 0 for detector in audio_events.DETECTOR_ARRAYS},
            }
        ),
        encoding='utf-8',
    )
    sources_dir = work_dir / 'sources'
    result = subprocess.run(
        [
            sys.executable,
            '-B',
            str(ANALYZER),
            '--manifest',
            str(manifest_path),
            '--audio-dir',
            str(audio_dir),
            '--calibration',
            str(bootstrap_path),
            '--stage',
            'sources',
            '--sources',
            str(sources_dir),
            '--out',
            str(work_dir / 'analysis'),
            '--generator-version',
            generator_version,
            *truths,
        ],
        check=False,
    )
    if result.returncode != 0:
        print('The analyzer sources stage failed', file=sys.stderr)
        return None

    sources_by_case = {}
    for name in truths:
        source_dir = sources_dir / name
        cache_key = json.loads((source_dir / analyze_audio.SOURCES_FILE).read_text(encoding='utf-8'))['cacheKey']
        sources_by_case[name] = analyze_audio.read_source_cache(source_dir, cache_key)
    differences_ms = measure_detectors(sources_by_case, truths)
    silent = [detector for detector, values in differences_ms.items() if not values]
    if silent:
        print(f'No detector hit near a fixture attack: {", ".join(silent)}', file=sys.stderr)
        return None
    detector_bias_ms = {detector: statistics.median(values) for detector, values in differences_ms.items()}

    gains = []
    for name, truth in truths.items():
        sources = audio_events.correct_onsets(sources_by_case[name], detector_bias_ms)
        for segment in tempo_map.build_tempo_map(sources, math.inf)['segments']:
            if segment['kind'] != 'gridded':
                continue
            middle_ms = (segment['startMs'] + segment['endMs']) / 2
            truth_segment = next(
                (
                    item
                    for item in truth['segments']
                    if item['kind'] == 'gridded' and item['startMs'] <= middle_ms < item['endMs']
                ),
                None,
            )
            if truth_segment is None:
                continue
            scores = segment['evidence']['scores']
            gains.append(
                {
                    'case': name,
                    'startMs': segment['startMs'],
                    'endMs': segment['endMs'],
                    'truth': truth_segment['hypothesis'],
                    'scores': scores,
                    'gain': max(scores['x0.5'], scores['x2']) - scores['x1'],
                }
            )
    corrections = [item['gain'] for item in gains if item['truth'] != 'x1']
    keeps = [item['gain'] for item in gains if item['truth'] == 'x1']
    if not corrections or not keeps:
        print(
            'The margin rule needs fixture segments whose truth is x1 and segments whose truth is not x1; '
            f'found {len(keeps)} x1 and {len(corrections)} non-x1. Gains: {json.dumps(gains)}',
            file=sys.stderr,
        )
        return None
    smallest_correction = min(corrections)
    largest_keep = max(keeps)
    overlaps = smallest_correction <= largest_keep
    rule_margin = math.nextafter(largest_keep, math.inf) if overlaps else (smallest_correction + largest_keep) / 2
    margin = max(rule_margin, SMALLEST_POSITIVE_MARGIN)
    return {
        'detectorBiasMs': (
            detector_bias_ms,
            {
                'statistic': f'median of detected minus true attack time within {BIAS_SEARCH_MS} ms, per detector',
                'data': {
                    detector: {
                        'sampleCount': len(values),
                        'p10Ms': float(np.percentile(values, 10)),
                        'p90Ms': float(np.percentile(values, 90)),
                    }
                    for detector, values in differences_ms.items()
                },
            },
        ),
        'tempoCorrectionMargin': (
            margin,
            {
                'statistic': 'midpoint of the smallest non-x1 gain and the largest x1 gain; when they overlap, the '
                'next float above the largest x1 gain so no x1 segment is corrected; never below the smallest positive '
                'float, so a hypothesis scoring below x1 never replaces it (gain = best non-x1 score minus x1 score '
                'per gridded segment)',
                'data': {
                    'smallestNonX1Gain': smallest_correction,
                    'largestX1Gain': largest_keep,
                    'overlap': overlaps,
                    'clampedToPositive': margin != rule_margin,
                    'uncorrectedNonX1': [item for item in gains if item['truth'] != 'x1' and item['gain'] < margin],
                    'segments': gains,
                },
            },
        )
    }


def measure_detectors(sources_by_case, truths):
    differences_ms = {detector: [] for detector in audio_events.DETECTOR_ARRAYS}
    for name, sources in sources_by_case.items():
        for detector, array_names in audio_events.DETECTOR_ARRAYS.items():
            for array_name in array_names:
                voices = BIAS_DETECTOR_VOICES[array_name]
                attacks_ms = np.array([event['timeMs'] for event in truths[name]['events'] if event['voice'] in voices])
                if len(attacks_ms) == 0:
                    continue
                for detected_ms in sources['arrays'][array_name].astype(np.float64):
                    difference_ms = detected_ms - attacks_ms[np.argmin(np.abs(attacks_ms - detected_ms))]
                    if abs(difference_ms) <= BIAS_SEARCH_MS:
                        differences_ms[detector].append(float(difference_ms))
    return differences_ms


def derive_chart_limits(legacy_data_dir, song_keys):
    songs = {
        song['key']: song for song in json.loads((legacy_data_dir / 'manifest.json').read_text(encoding='utf-8'))['songs']
    }
    unknown = [song_key for song_key in song_keys if song_key not in songs]
    if unknown:
        print(f'No songs with these keys in the legacy data: {", ".join(unknown)}', file=sys.stderr)
        return None
    not_human = [song_key for song_key in song_keys if song_key in align_reference.NOT_HUMAN_LEGACY_KEYS]
    if not_human:
        print(f'These legacy charts were not made by people: {", ".join(not_human)}', file=sys.stderr)
        return None

    values = {}
    previous = {}
    for difficulty in DIFFICULTIES:
        charts = {
            song_key: json.loads(
                (legacy_data_dir / songs[song_key]['charts'][str(KEY_COUNT)][difficulty]).read_text(encoding='utf-8')
            )
            for song_key in song_keys
        }
        if difficulty == DIFFICULTIES[0]:
            beats_ms = {song_key: find_beat_ms(chart['notes']) for song_key, chart in charts.items()}
        samples = {name: [] for name in LIMITS}
        stars = {}
        hold_ratios = {}
        for song_key, chart in charts.items():
            for name, measured in measure_spacing(chart['notes'], beats_ms[song_key]).items():
                samples[name].extend(measured)
            stars[song_key] = rosu_pp_py.Difficulty().calculate(rosu_pp_py.Beatmap(content=format_osu(chart))).stars
            hold_ratios[song_key] = sum(note['type'] == 'hold' for note in chart['notes']) / len(chart['notes'])
        for name, (percentile, keep_order, statistic) in LIMITS.items():
            if not samples[name]:
                print(f'No {name} sample in the {difficulty} charts', file=sys.stderr)
                return None
            measured = float(np.percentile(samples[name], percentile))
            value = measured if name not in previous else keep_order(measured, previous[name])
            previous[name] = value
            values[f'{name}.{difficulty}'] = (
                value,
                {
                    'statistic': statistic,
                    'data': {'songs': song_keys, 'sampleCount': len(samples[name]), 'measured': measured},
                },
            )
        values[f'starTargets.{difficulty}'] = (
            statistics.median(stars.values()),
            {
                'statistic': f'median rosu-pp-py star of the charts as osu!mania {KEY_COUNT}K',
                'data': {'stars': stars, 'overallDifficulty': OVERALL_DIFFICULTY},
            },
        )
        values[f'holdRatioTargets.{difficulty}'] = (
            statistics.median(hold_ratios.values()),
            {'statistic': 'median share of hold notes per chart', 'data': {'holdRatios': hold_ratios}},
        )
    return values


def find_beat_ms(easy_notes):
    return float(statistics.mode(np.diff(sorted({note['timeMs'] for note in easy_notes})).tolist()))


def measure_spacing(notes, beat_ms):
    times_ms = np.array(sorted({note['timeMs'] for note in notes}), dtype=np.float64)
    counts = np.searchsorted(times_ms, times_ms + DENSITY_WINDOW_MS) - np.arange(len(times_ms))
    is_whole_window = times_ms + DENSITY_WINDOW_MS <= times_ms[-1]
    release_gaps_ms = []
    hold_spans_beats = []
    lane_gaps_ms = []
    last_end_by_lane = {}
    for note in notes:
        end_ms = note.get('endTimeMs', note['timeMs'])
        if note['lane'] in last_end_by_lane:
            lane_gaps_ms.append(note['timeMs'] - last_end_by_lane[note['lane']])
        last_end_by_lane[note['lane']] = end_ms
        following = np.searchsorted(times_ms, end_ms)
        if note['type'] == 'hold' and following < len(times_ms):
            release_gaps_ms.append(float(times_ms[following]) - end_ms)
            hold_spans_beats.append((float(times_ms[following]) - note['timeMs']) / beat_ms)
    return {
        'maxNotesPerSecond': (counts[is_whole_window] * MS_PER_S / DENSITY_WINDOW_MS).tolist(),
        'minGapMs': np.diff(times_ms).tolist(),
        'comfortLaneGapMs': lane_gaps_ms,
        'minHoldMs': [note['endTimeMs'] - note['timeMs'] for note in notes if note['type'] == 'hold'],
        'minHoldSpanBeats': hold_spans_beats,
        'minReleaseGapMs': release_gaps_ms,
    }


def format_osu(chart):
    lines = [
        'osu file format v14',
        '',
        '[General]',
        'Mode: 3',
        '',
        '[Difficulty]',
        f'CircleSize:{KEY_COUNT}',
        f'OverallDifficulty:{OVERALL_DIFFICULTY}',
        '',
        '[HitObjects]',
    ]
    for note in chart['notes']:
        x = (note['lane'] * OSU_WIDTH + OSU_WIDTH // 2) // KEY_COUNT
        if note['type'] == 'hold':
            lines.append(f"{x},{OSU_Y},{note['timeMs']},{OSU_HOLD},0,{note['endTimeMs']}:0:0:0:0:")
        else:
            lines.append(f"{x},{OSU_Y},{note['timeMs']},{OSU_TAP},0,0:0:0:0:")
    return '\n'.join(lines)


if __name__ == '__main__':
    sys.exit(main())
