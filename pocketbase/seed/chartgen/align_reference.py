import argparse
import json
import os
import sys
import tempfile
from pathlib import Path

import numpy as np

LAG_WINDOW_MS = 3000
MIN_Z_SCORE = 3
ALIGNED_LANE_COUNT = '4'
ALIGNMENT_DIFFICULTY = 'expert'
REPORT_FILE_NAME = 'alignment.json'
NOT_HUMAN_LEGACY_KEYS = ('sample', 'karma', 'lucy', 'moechakka')


def load_chart(data_dir, relative_path):
    return json.loads((data_dir / relative_path).read_text(encoding='utf-8'))


def align_chart(chart, envelope, audio_to_video_offset_ms):
    values = np.asarray(envelope['values'], dtype=np.float64)
    hop_ms = envelope['hopMs']
    max_lag = round(LAG_WINDOW_MS / hop_ms)
    note_audio_ms = np.array(
        sorted({note['timeMs'] - chart['offsetMs'] - audio_to_video_offset_ms for note in chart['notes']}),
        dtype=np.float64,
    )
    frames = np.round((note_audio_ms - envelope['startMs']) / hop_ms).astype(np.int64)
    norm = np.sqrt(len(frames) * float(np.sum(np.square(values))))
    lags = np.arange(-max_lag, max_lag + 1)
    scores = np.zeros(len(lags))
    for index, lag in enumerate(lags):
        shifted = frames + lag
        inside = shifted[(shifted >= 0) & (shifted < len(values))]
        scores[index] = float(np.sum(values[inside])) / norm if norm > 0 else 0.0
    best = int(np.argmax(scores))
    others = np.delete(scores, best)
    spread = float(np.std(others))
    z_score = (float(scores[best]) - float(np.mean(others))) / spread if spread > 0 else 0.0
    return {
        'lagMs': round(float(lags[best]) * hop_ms, 3),
        'score': round(float(scores[best]), 6),
        'zScore': round(z_score, 3),
        'admitted': z_score >= MIN_Z_SCORE,
    }


def shift_chart(chart, song_key, lag_ms):
    shift_ms = round(lag_ms)

    def shift_note(note):
        shifted = dict(note, timeMs=note['timeMs'] + shift_ms)
        if note['type'] == 'hold':
            shifted['endTimeMs'] = note['endTimeMs'] + shift_ms
        return shifted

    return dict(chart, songId=song_key, notes=[shift_note(note) for note in chart['notes']])


def reserve_sibling(path, suffix, text=''):
    file_descriptor, name = tempfile.mkstemp(dir=path.parent, prefix=f'.{path.name}.', suffix=suffix)
    sibling = Path(name)
    try:
        with os.fdopen(file_descriptor, 'w', encoding='utf-8') as file:
            file.write(text)
    except BaseException:
        sibling.unlink(missing_ok=True)
        raise
    return sibling


def publish_files(texts, stale_paths):
    staged = {}
    try:
        for path, text in texts.items():
            path.parent.mkdir(parents=True, exist_ok=True)
            staged[path] = reserve_sibling(path, '.tmp', text)
    except BaseException:
        for staged_path in staged.values():
            staged_path.unlink(missing_ok=True)
        raise
    backups = {}
    published = []
    try:
        for path in [*texts, *stale_paths]:
            if path.exists():
                backup = reserve_sibling(path, '.bak')
                try:
                    os.replace(path, backup)
                except BaseException:
                    backup.unlink(missing_ok=True)
                    raise
                backups[path] = backup
            if path in staged:
                os.replace(staged[path], path)
                del staged[path]
                published.append(path)
    except BaseException:
        for path in published:
            path.unlink(missing_ok=True)
        for path, backup in backups.items():
            os.replace(backup, path)
        for staged_path in staged.values():
            staged_path.unlink(missing_ok=True)
        raise
    for backup in backups.values():
        backup.unlink(missing_ok=True)


def aligned_chart_path(out_dir, song_key, difficulty):
    return out_dir / song_key / 'charts' / f'{ALIGNED_LANE_COUNT}k-{difficulty}.json'


def main(argv):
    parser = argparse.ArgumentParser(
        description='Map legacy charts to current songs by video id and align them to the onset envelope.'
    )
    parser.add_argument('--manifest', required=True, type=Path)
    parser.add_argument('--legacy-data', required=True, type=Path)
    parser.add_argument('--envelopes', required=True, type=Path)
    parser.add_argument('--audio-offset-ms', type=int, default=0)
    parser.add_argument('--out', required=True, type=Path)
    args = parser.parse_args(argv)
    out_dir = args.out.resolve()
    for flag, seed_dir in (('--legacy-data', args.legacy_data.resolve()), ('--manifest', args.manifest.resolve().parent)):
        if out_dir.is_relative_to(seed_dir) or seed_dir.is_relative_to(out_dir):
            print(f'--out {args.out} overlaps {flag} {seed_dir}', file=sys.stderr)
            return 2

    current_songs = json.loads(args.manifest.read_text(encoding='utf-8'))['songs']
    legacy_songs = json.loads((args.legacy_data / 'manifest.json').read_text(encoding='utf-8'))['songs']
    keys_by_video_id = {song['youtubeVideoId']: song['key'] for song in current_songs}
    report = []
    admitted = []
    for legacy_song in legacy_songs:
        song_key = keys_by_video_id.get(legacy_song['youtubeVideoId'])
        entry = {
            'legacySongKey': legacy_song['key'],
            'youtubeVideoId': legacy_song['youtubeVideoId'],
            'songKey': song_key,
        }
        if legacy_song['key'] in NOT_HUMAN_LEGACY_KEYS:
            report.append(dict(entry, admitted=False, reason='notHumanChart'))
            continue
        if song_key is None:
            report.append(dict(entry, admitted=False, reason='unmapped'))
            continue
        envelope_path = args.envelopes / f'{song_key}.json'
        if not envelope_path.exists():
            print(f'No onset envelope for {song_key}: {envelope_path}', file=sys.stderr)
            return 2
        envelope = json.loads(envelope_path.read_text(encoding='utf-8'))
        chart_paths = legacy_song.get('charts', {}).get(ALIGNED_LANE_COUNT, {})
        if ALIGNMENT_DIFFICULTY not in chart_paths:
            report.append(dict(entry, admitted=False, reason='noExpertChart'))
            continue
        alignment = align_chart(
            load_chart(args.legacy_data, chart_paths[ALIGNMENT_DIFFICULTY]), envelope, args.audio_offset_ms
        )
        print(
            f"{song_key} ({legacy_song['key']}): lag {alignment['lagMs']} ms, "
            f"score {alignment['score']}, z {alignment['zScore']}, "
            f"{'admitted' if alignment['admitted'] else 'excluded'}"
        )
        if not alignment['admitted']:
            report.append(dict(entry, **alignment, reason='lowZScore'))
            continue
        report.append(
            dict(entry, **alignment, reason=None, laneCount=int(ALIGNED_LANE_COUNT), difficulties=list(chart_paths))
        )
        admitted.append((song_key, chart_paths, alignment['lagMs']))

    report_path = args.out / REPORT_FILE_NAME
    previous_report = json.loads(report_path.read_text(encoding='utf-8')) if report_path.exists() else []
    chart_texts = {
        aligned_chart_path(args.out, song_key, difficulty): json.dumps(
            shift_chart(load_chart(args.legacy_data, relative_path), song_key, lag_ms)
        )
        for song_key, chart_paths, lag_ms in admitted
        for difficulty, relative_path in chart_paths.items()
    }
    stale_paths = [
        path
        for entry in previous_report
        for difficulty in entry.get('difficulties', [])
        if (path := aligned_chart_path(args.out, entry['songKey'], difficulty)) not in chart_texts
    ]
    for target in [report_path, *stale_paths, *chart_texts]:
        if not target.resolve().is_relative_to(out_dir):
            print(f'{target} resolves outside --out {out_dir}', file=sys.stderr)
            return 2
    publish_files({**chart_texts, report_path: json.dumps(report, indent=2)}, stale_paths)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
