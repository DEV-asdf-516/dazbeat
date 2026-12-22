import argparse
import hashlib
import json
import sys
from pathlib import Path

import librosa
import numpy as np

ENVELOPE_VERSION = 2
ONSET_LAG_FRAMES = 1
SAMPLE_RATE = 22050
HOP = 256
MARGIN_MS = 1000
NORMALIZE_PERCENTILE = 95


def main(argv):
    parser = argparse.ArgumentParser(
        description='Write the full-mix onset strength envelope used to cross-check charts.'
    )
    parser.add_argument('--manifest', required=True, type=Path)
    parser.add_argument('--audio-dir', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--audio-offset-ms', type=int, default=0)
    parser.add_argument('song_keys', nargs='*')
    args = parser.parse_args(argv)

    with args.manifest.open(encoding='utf-8') as file:
        songs = json.load(file)['songs']
    known_keys = {song['key'] for song in songs}
    unknown_keys = [key for key in args.song_keys if key not in known_keys]
    if unknown_keys:
        print(f'No songs with these keys in the manifest: {", ".join(unknown_keys)}', file=sys.stderr)
        return 2
    targets = [song for song in songs if not args.song_keys or song['key'] in args.song_keys]
    args.out.mkdir(parents=True, exist_ok=True)
    missing = []
    for song in targets:
        audio_path = args.audio_dir / f"{song['youtubeVideoId']}.wav"
        out_path = args.out / f"{song['key']}.json"
        if not audio_path.exists():
            missing.append(song['key'])
            continue
        audio_sha256 = hashlib.sha256(audio_path.read_bytes()).hexdigest()
        start_ms = max(0, song['gameStartMs'] - args.audio_offset_ms - MARGIN_MS)
        end_ms = song['gameEndMs'] - args.audio_offset_ms + MARGIN_MS
        if out_path.exists():
            existing = json.loads(out_path.read_text(encoding='utf-8'))
            if (
                existing.get('envelopeVersion') == ENVELOPE_VERSION
                and existing.get('audioSha256') == audio_sha256
                and existing.get('startMs') == start_ms - ONSET_LAG_FRAMES * HOP * 1000 / SAMPLE_RATE
                and existing.get('endMs') == end_ms
            ):
                continue
        samples, _ = librosa.load(
            audio_path,
            sr=SAMPLE_RATE,
            mono=True,
            offset=start_ms / 1000,
            duration=(end_ms - start_ms) / 1000,
        )
        envelope = librosa.onset.onset_strength(y=samples, sr=SAMPLE_RATE, hop_length=HOP)
        scale = float(np.percentile(envelope, NORMALIZE_PERCENTILE)) or 1.0
        values = [round(float(value) / scale, 3) for value in envelope]
        out_path.write_text(
            json.dumps(
                {
                    'envelopeVersion': ENVELOPE_VERSION,
                    'songKey': song['key'],
                    'audioSha256': audio_sha256,
                    'startMs': start_ms - ONSET_LAG_FRAMES * HOP * 1000 / SAMPLE_RATE,
                    'endMs': end_ms,
                    'hopMs': HOP * 1000 / SAMPLE_RATE,
                    'values': values,
                }
            ),
            encoding='utf-8',
        )
    if missing:
        print(f'No audio for: {", ".join(missing)}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
