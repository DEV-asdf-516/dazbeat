"""Measure per-stem attack windows from a verified local v3 cache."""
import argparse
import json
import re
import wave
from pathlib import Path

import numpy as np
from scipy.fft import rfft
from scipy.ndimage import gaussian_filter1d, maximum_filter1d, uniform_filter1d
from scipy.signal import find_peaks, resample_poly

from master_attacks import extract

RATE = 44100
HOP = 49
DECIMATION = 3
STEP_MS = HOP * DECIMATION * 1000 / RATE
SETTINGS = {
    'drums': (256, 1, 52),
    'other': (512, 2, 63),
    'bass': (1024, 3, 80),
    'vocals': (512, 2, 72),
}


def read_track(folder, name):
    with wave.open(str(folder / 'stems' / (name + '.wav')), 'rb') as stream:
        if (stream.getframerate(), stream.getsampwidth(), stream.getnchannels()) != (RATE, 2, 1):
            raise ValueError(f'Unexpected format at {folder}/{name}')
        frames = stream.getnframes()
        raw = np.frombuffer(stream.readframes(frames), dtype='<i2')
        if len(raw) != frames or frames < RATE // 4:
            raise ValueError(f'Truncated stem at {folder}/{name}')
        return raw.astype(np.float32) / 32768


def front_levels(data):
    step = HOP * DECIMATION

    def amplitude(track):
        frames = track[:len(track) // step * step].reshape(-1, step)
        squared = np.square(frames).mean(axis=1)
        return np.sqrt(np.convolve(squared, np.full(3, 1 / 3), 'valid'))

    return amplitude(data), amplitude(np.diff(data, prepend=data[:1]))


def common_fronts(levels, first_ms):
    tracks = np.asarray(levels)
    scale = np.quantile(tracks, .95, axis=(0, 2), keepdims=True)
    loudness = np.log1p(tracks / np.maximum(1e-7, .1 * scale))
    rise = np.maximum(0, loudness[:, :, 3:] - loudness[:, :, :-3]).sum(axis=(0, 1))
    threshold = max(.1, np.median(rise) + .12 * np.quantile(rise, .99))
    peaks, _ = find_peaks(rise, height=threshold, distance=27)
    return (first_ms + (peaks + 3) * STEP_MS).round(3).tolist()


def edge_curve(data):
    step = HOP * DECIMATION
    frames = data[:len(data) // step * step].reshape(-1, step)
    channels = (frames, np.diff(frames, axis=1))
    edge = np.zeros(len(frames), dtype=np.float32)
    level = np.sqrt(np.mean(frames ** 2, axis=1))
    for channel in channels:
        envelope = np.sqrt(gaussian_filter1d(np.mean(channel ** 2, axis=1), 1.2))
        floor = max(0.0004, float(np.quantile(envelope, .94)) * .17)
        energy = np.log1p(envelope / floor)
        edge += np.maximum(0, gaussian_filter1d(energy, 1.28, order=1))
    return edge, level


def locate(curve, i, start):
    slope = curve[i+1] - curve[i-1]
    curvature = 2 * curve[i] - curve[i-1] - curve[i+1]
    fraction = float(np.clip(.5 * slope / curvature, -.5, .5)) if curvature > 0 else 0
    return round(start + (int(i) + fraction) * STEP_MS, 1)


def articulations(tracks, first_ms):
    edges, energy = map(np.array, zip(*tracks.values()))
    total = np.linalg.norm(energy, axis=0)
    reference = np.maximum(.0007, np.quantile(energy, .95, axis=1))[:, None]
    level = np.minimum(1, energy / reference)
    share = energy / np.maximum(total, max(.0005, np.quantile(total, .95) * .035))
    weight = np.sqrt(maximum_filter1d(share, 7, axis=1, origin=-3))
    combined = (edges * (.38 + weight)).sum(axis=0)
    threshold = max(.008, float(np.quantile(combined, .68) + .062 * np.quantile(combined, .992)))
    indices, _ = find_peaks(combined, distance=24, height=threshold, prominence=.014)
    norm = max(.016, float(np.quantile(combined, .991)))
    focus = maximum_filter1d(combined, 451)
    offset = first_ms + .5 * STEP_MS
    joints = [{'atMs': locate(combined, i, offset),
               'power': round(min(1, float(combined[i] / (.55 * norm + .25 * focus[i]))) ** .62, 3)}
              for i in indices]
    entries = []
    for j, name in enumerate(tracks):
        prior = uniform_filter1d(level[j], 72, origin=35)
        after = uniform_filter1d(level[j], 32, origin=-16)
        peaks, _ = find_peaks(edges[j], distance=43, height=.022)
        for i in peaks:
            if i < 76 or i + 38 >= len(total):
                continue
            if prior[i-5] >= .126 or after[i+2] < .172 or weight[j,i:i+30].mean() < .435:
                continue
            if after[i+2] < 3.25 * prior[i-5]:
                continue
            entries.append({'atMs': locate(edges[j], i, offset), 'stem': name})
    return joints, sorted(entries, key=lambda p:p['atMs'])


def attack_curve(data, name):
    size, radius, _ = SETTINGS[name]
    audio = resample_poly(data, 1, DECIMATION)
    half = size // 2
    centered = np.pad(audio, (half, half))
    frames = np.lib.stride_tricks.sliding_window_view(centered, size)[::HOP]
    bands = np.unique(np.rint(np.geomspace(1, half, 36)).astype(np.int32))
    window = np.hanning(size).astype(np.float32)
    chunks = []
    for start in range(0, len(frames), 2048):
        spec = np.abs(rfft(frames[start:start + 2048] * window))
        chunks.append(np.sqrt(np.add.reduceat(spec * spec, bands, axis=1)) / size)
    mag = np.concatenate(chunks)
    rms = np.linalg.norm(mag, axis=1)
    reference = max(0.001, float(np.quantile(rms, .95)))
    mag = np.log1p(mag / (.018 * reference + .10 * np.quantile(mag, .95, axis=0)))
    earlier = mag[:-2 * radius]
    if name in ('vocals', 'other'):
        earlier = .70 * earlier + .30 * maximum_filter1d(earlier, 3, axis=1)
    diff = np.maximum(0, mag[2 * radius:] - earlier)
    flux = np.pad(diff.mean(axis=1), (radius, radius))
    flux = gaussian_filter1d(flux, .65 if name == 'drums' else 1.15)
    return rms, flux


def detect(track, name, total, first_ms):
    rms, flux = track
    baseline = uniform_filter1d(flux, 103)
    fresh = np.maximum(0, flux - .85 * baseline)
    scale = max(.01, float(np.quantile(fresh, .986)))
    local = maximum_filter1d(fresh, 501)
    relative = fresh / np.maximum(.33 * scale, .63 * scale + .37 * local)
    reference = max(.002, float(np.quantile(rms, .95)))
    near = maximum_filter1d(rms, 13, origin=-5)
    share = rms / np.maximum(.06 * np.quantile(total, .95) + 1e-6, total)
    presence = np.clip(near / reference, 0, 1) * np.clip(maximum_filter1d(share, 11, origin=-4), 0, 1)
    strength = np.minimum(1, relative ** .64) * np.minimum(1, (presence / .13) ** .33)
    indices, _ = find_peaks(strength, height=.135, distance=round(SETTINGS[name][2] / STEP_MS))
    results = []
    for i in indices:
        results.append({
            'atMs': locate(fresh, i, first_ms),
            'power': round(float(strength[i]), 3),
            'presence': round(float(presence[i]), 3),
        })
    return results


def analyze(folder, analysis):
    key = folder.name
    meta = json.loads((folder / 'sources.json').read_bytes())
    cached = meta['cacheKey']
    if (key != analysis['songKey'] or not re.fullmatch(r'[a-zA-Z0-9_-]+', key)
            or meta['status']['demucs']['status'] != 'used'
            or cached['wavSha256'] != analysis['audio']['sha256']
            or meta['audio']['sha256'] != cached['wavSha256']
            or cached['rangeMs'] != analysis['rangeMs']
            or cached['audioToVideoOffsetMs'] != analysis['audioToVideoOffsetMs']
            or any(analysis['cacheKey'].get(k) != v for k, v in cached.items())):
        raise ValueError(f'Mismatched audio analysis: {key}')
    curves = {}
    edges = {}
    levels = {}
    length = None
    for name in SETTINGS:
        data = read_track(folder, name)
        if length is not None and length != len(data):
            raise ValueError(f'Unequal stem lengths: {key}')
        length = len(data)
        curves[name] = attack_curve(data, name)
        edges[name] = edge_curve(data)
        levels[name] = front_levels(data)
    start = meta['segmentStartMs']
    at = start
    if at > cached['rangeMs']['startMs'] + 1 or at + 1000 * length / RATE < cached['rangeMs']['endMs'] - 1:
        raise ValueError(f'Stems do not cover the song: {key}')
    total = np.linalg.norm([pair[0] for pair in curves.values()], axis=0)
    joints, entries = articulations(edges, start)
    fronts = common_fronts([levels[k] for k in sorted(levels)], start)
    return {
        'version': 'stem-windows-3',
        'joints': joints, 'entries': entries, 'frontsMs': fronts,
        'songKey': key, 'sha256': cached['wavSha256'],
        'rangeMs': cached['rangeMs'], 'audioToVideoOffsetMs': cached['audioToVideoOffsetMs'],
        'parts': {part: detect(curve, part, total, start) for part, curve in curves.items()},
    }


def prepare(features, sources, masters, out):
    files = sorted(features.glob('*.json'))
    if not files:
        raise ValueError('Empty features folder')
    out.mkdir()
    for i, file in enumerate(files, 1):
        info = json.loads(file.read_bytes())
        windows = analyze(sources / file.stem, info)
        name = info['audio']['fileName']
        if not re.fullmatch(r'[a-zA-Z0-9_-]+[.]wav', name) or (masters / name).is_symlink():
            raise ValueError(f'Unexpected original for {file.stem}')
        windows['originalMs'] = extract(masters / name, info)['all']
        with (out / file.name).open('x') as fp:
            json.dump(windows, fp, allow_nan=False, separators=(',', ':'))
            fp.write('\n')
        if i % 20 == 0:
            print('Analyzed', i, '/', len(files), flush=True)
    return len(files)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('features', 'sources', 'masters', 'out'):
        parser.add_argument('--' + name, type=Path, required=True)
    print('Prepared', prepare(**vars(parser.parse_args())))
