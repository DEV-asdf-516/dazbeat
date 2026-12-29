"""Prepare local dynamics, vocal articulations and independently supported instrumental attacks."""
import argparse
import json
import re
import wave
from pathlib import Path

import numpy as np

from hashing import sha256_json


def expression(arrays, start, hop, bias):
    mix = arrays['rms_mix'].astype(float)
    voice = arrays['rms_vocals'].astype(float)
    if not np.isfinite([start, hop, bias]).all() or hop <= 0 or not len(mix) or not len(voice):
        raise ValueError('Invalid stage clock or empty signal')
    if not np.isfinite(mix).all() or not np.isfinite(voice).all():
        raise ValueError('Non-finite mix or vocal energy')
    step = max(1, round(200 / hop))
    energy = np.cumsum(np.r_[0, mix ** 2])
    centers = np.arange(0, len(mix), step)
    left = np.maximum(centers - 5 * step, 0)
    right = np.minimum(centers + 5 * step, len(mix))
    levels = 10 * np.log10(1e-10 + (energy[right] - energy[left]) / (right - left))
    bottom, top = np.percentile(levels, [15, 85])
    intensity = np.clip(.5 + (levels - (bottom + top) / 2) / max(6, top - bottom), 0, 1)
    reference = max(1e-6, np.percentile(voice, 95))
    times = arrays['stem_onset_time_ms']
    strength = arrays['stem_onset_strength']
    pitch = arrays['stem_onset_pitch']
    durations = arrays['stem_onset_sustain_ms']
    indices = np.flatnonzero(arrays['stem_onset_layer'] == 'vocal')
    cues = []
    for j, idx in enumerate(indices):
        frame = round((times[idx] - start) / hop)
        if frame < 0 or frame >= min(len(mix), len(voice)):
            continue
        window = slice(frame, frame + max(1, round(140 / hop)))
        level = voice[window].mean()
        share = level / max(1e-6, mix[window].mean())
        if level < .19 * reference or share < .16:
            continue
        at = times[idx] - bias
        past = voice[max(0, frame - round(310 / hop)):max(0, frame - round(55 / hop))]
        before = float(past.mean()) if len(past) else 0.0
        entry = before < .15 * reference and level > 3 * before and share >= .21
        voiced = np.isfinite(pitch[idx])
        length = durations[idx] if voiced else 0
        if j + 1 < len(indices):
            length = min(length, times[indices[j+1]] - times[idx])
        if not (entry or (voiced and length >= 320)):
            continue
        if not voiced and (strength[idx] < .2 or share < .28):
            continue
        cues.append({
            'atMs': round(float(at), 1),
            'durationMs': max(0, round(float(length), 1)),
            'pitch': float(pitch[idx]) if voiced else None,
            'entry': bool(entry),
            'db': round(float(20 * np.log10(share)), 2),
            'confidence': round(float(min(.95, .25 + .45 * min(1, share) + .30 * strength[idx])), 3),
        })
    return {
        'startMs': start, 'hopMs': step * hop,
        'intensity': intensity.round(3).tolist(), 'vocals': cues,
    }


def pitched_starts(arrays, stem, bias):
    prefix = f'basic_pitch_{stem}_'
    tones = []
    if (prefix + 'start_ms') not in arrays:
        return tones
    clock = arrays[prefix + 'frame_ms']
    posteriors = arrays[prefix + 'posteriors']
    for onset, end, pitch in zip(
        arrays[prefix + 'start_ms'],
        arrays[prefix + 'end_ms'],
        arrays[prefix + 'pitch'],
    ):
        if end - onset < 130:
            continue
        first, last = np.searchsorted(clock, (onset, end))
        column = int(pitch) - 21
        if last <= first or column < 0 or column >= posteriors.shape[1]:
            continue
        confidence = float(np.mean(posteriors[first:last, column]))
        if confidence >= .46:
            tones.append((float(onset) - bias, int(pitch), confidence))
    return sorted(tones)


def voicings(backing, lead):
    starts = np.array([t for t, _, _ in backing])
    chords = []
    for t, n, confidence in lead:
        if confidence < .50:
            continue
        left, right = np.searchsorted(starts, [t - 36, t + 36])
        tones = [(x, m, p) for x, m, p in backing[left:right]
                 if 2 <= abs(m - n) <= 24 and (m - n) % 12 and max(p, confidence) >= .56]
        if not tones:
            continue
        for i, (x, m, p) in enumerate(tones):
            chord = [x, t]
            for y, j, q in tones[i+1:]:
                if (y - x <= 28 and 2 <= abs(j - m) <= 18 and abs(j - m) != 12
                        and max(p, q) >= .56 and min(p, q) >= .48):
                    chord.append(y)
                    break
            chords.append({
                'firstMs': round(min(chord), 1), 'lastMs': round(max(chord), 1), 'width': len(chord)
            })
    return sorted(chords, key=lambda x: x['firstMs'])


def instrument_attacks(arrays, start, hop, biases, tones):
    if 'mix_attack_ms' not in arrays:
        return []
    raw = arrays['stem_onset_time_ms']
    strength = arrays['stem_onset_strength']
    pitch = arrays['stem_onset_pitch']
    layers = arrays['stem_onset_layer']
    mix = arrays['rms_mix']
    peaks = arrays['mix_attack_ms'] - biases['mixOnset']
    ddc = arrays['ddc_peak_ms'] - biases['ddcOnset'] if 'ddc_peak_ms' in arrays else np.array([])
    stems = {
        'vocal': 'vocals', 'bass': 'bass', 'melody': 'other',
        'kick': 'drums', 'snare': 'drums', 'hat': 'drums',
    }
    signals = {stem: arrays[f'rms_{stem}'] for stem in set(stems.values())}
    if any(not np.isfinite(levels).all() or not len(levels) for levels in signals.values()):
        raise ValueError('Invalid stem energy')
    floors = {stem: max(1e-4, .13 * float(np.percentile(levels, 95))) for stem, levels in signals.items()}
    mixed_floor = max(1e-4, .04 * np.percentile(mix, 95))
    tone_times = np.array([x[0] for x in tones])

    def near(seq, t):
        i = np.searchsorted(seq, t)
        return (i < len(seq) and seq[i] - t <= 36) or (i > 0 and t - seq[i-1] <= 36)

    cues = []
    for idx, voice in enumerate(layers):
        if voice not in stems or strength[idx] < .23:
            continue
        stem = stems[voice]
        levels = signals[stem]
        t = float(raw[idx]) - biases['stemOnset']
        frame = round((raw[idx] - start) / hop)
        if frame < 0 or frame >= min(len(mix), len(levels)):
            continue
        window = slice(frame, frame + max(1, round(65 / hop)))
        level = float(levels[window].mean())
        bed = float(mix[window].mean())
        share = level / max(bed, 1e-5)
        if bed < mixed_floor or level < floors[stem] or share < .125:
            continue
        has_mix = near(peaks, t)
        has_salience = near(ddc, t)
        harmony = False
        if voice == 'melody' and share >= .32:
            first, last = np.searchsorted(tone_times, [t - 33, t + 33])
            relevant = tones[first:last]
            harmony = any(
                2 <= abs(n - m) <= 18 and abs(n - m) != 12 and max(c, s) >= .56 and abs(x - y) <= 28
                for x, n, c in relevant for y, m, s in relevant
            )
        if not (has_mix or has_salience or harmony):
            continue
        if stem == 'drums' and (strength[idx] < .47 or share < .20 or not has_mix):
            continue
        if voice == 'vocal' and not np.isfinite(pitch[idx]) and strength[idx] < .46:
            continue
        confidence = min(.96, .13 + .46 * min(1, float(strength[idx])) + .25 * min(1, share) + .12 * has_salience)
        if confidence < .38 and not harmony:
            continue
        cues.append({
            'atMs': round(t, 1),
            'voice': str(voice),
            'confidence': round(float(confidence), 3),
            'db': round(float(20 * np.log10(share)), 2),
            'accent': bool(strength[idx] >= .85),
            'pitch': float(pitch[idx]) if np.isfinite(pitch[idx]) else None,
            'harmony': harmony,
        })
    return cues


def part_rests(path, channel, start, hop):
    # The onset analyzer uses overlapping RMS windows, which can smear a
    # short silence between two bass attacks. Use independent 20 ms blocks
    # for release boundaries when the original stem is available.
    if path is not None and path.is_file():
        with wave.open(str(path), 'rb') as wav:
            if wav.getsampwidth() != 2 or wav.getnchannels() != 1:
                raise ValueError('Expected a mono PCM16 analysis stem')
            rate = wav.getframerate()
            if abs(wav.getnframes() * 1000 / rate - len(channel) * hop) > 2 * hop:
                raise ValueError('Stem and analysis durations do not match')
            samples = np.frombuffer(wav.readframes(wav.getnframes()), '<i2')
        width = round(.020 * rate)
        blocks = samples[:len(samples) // width * width].reshape(-1, width)
        if len(blocks):
            channel = np.sqrt(np.mean(np.square(blocks, dtype=np.float64), axis=1)) / 32768
            hop = width * 1000 / rate
    floor = max(1e-6, .06 * float(np.percentile(channel, 95)))
    quiet = channel < floor
    changes = np.flatnonzero(np.diff(np.r_[False, quiet, False])).reshape(-1, 2)
    return [[round(start + i * hop), round(start + j * hop)] for i, j in changes if (j - i) * hop >= 40]


def texture(arrays, start, hop, source=None):
    stems = ('vocals', 'other', 'bass', 'drums')
    if any('rms_' + name not in arrays for name in stems):
        return None
    tracks = [arrays['rms_' + name].astype(float) for name in stems]
    frames = min(map(len, tracks))
    if not frames or not all(np.isfinite(x).all() for x in tracks):
        raise ValueError('Invalid texture frames')
    levels = np.stack([x[:frames] for x in tracks])
    if np.min(levels) < 0:
        raise ValueError('Negative amplitude')
    stride = max(1, round(90 / hop))
    centers = np.arange(0, frames, stride)
    energy = np.cumsum(np.pad(levels ** 2, ((0, 0), (1, 0))), axis=1)

    def window(left, right):
        lo = np.clip(centers + round(left / hop), 0, frames)
        hi = np.clip(centers + round(right / hop), 0, frames)
        return np.sqrt(np.maximum(0, energy[:, hi] - energy[:, lo]) / np.maximum(1, hi - lo))

    base = window(-140, 240)
    power = np.linalg.norm(base, axis=0)
    peak = max(1e-6, float(np.percentile(power, 95)))
    reference = np.maximum(.12 * peak, np.percentile(base, 95, axis=1)[:, None])
    presence = base / np.maximum(.07 * peak, power)
    strength = np.minimum(1, base / reference)
    weights = np.sqrt(presence * strength)
    contrast = np.linalg.norm(window(0, 240), axis=0) - np.linalg.norm(window(-700, -190), axis=0)
    # A short rest in one stem can be hidden by the 380 ms mix window. Preserve
    # continuous gaps only, so a zero crossing or a single-frame dip is ignored.
    rests = {
        part: part_rests(source / 'stems' / (stem + '.wav') if source else None, track, start, hop)
        for part, stem, track in zip(('vocal', 'melody', 'bass'), stems, tracks)
    }
    data = np.vstack((weights, power / peak, contrast / peak))
    return {
        'startMs': start, 'hopMs': stride * hop,
        'frames': np.clip(data, -1, 1).T.round(3).tolist(),
        'rests': rests,
    }


def vocal_entries(arrays, start, hop):
    if 'basic_pitch_vocals_start_ms' not in arrays:
        return []
    voice = arrays['rms_vocals'].astype(float)
    mix = arrays['rms_mix'].astype(float)
    reference = max(float(np.percentile(voice, 95)), 1e-5)
    length = min(len(voice), len(mix))
    starts = np.array(sorted(
        float(t) for t, u in zip(arrays['basic_pitch_vocals_start_ms'], arrays['basic_pitch_vocals_end_ms'])
        if u - t >= 115
    ))
    levels = voice[:length] / reference
    trigger = levels > .16
    edges = np.flatnonzero(trigger & ~np.r_[False, trigger[:-1]])
    window = max(1, round(185 / hop))
    history = max(1, round(280 / hop))
    after = max(1, round(58 / hop))
    prior = max(1, round(46 / hop))
    center = after // 2
    result = []
    for i in edges:
        if i < max(after + prior, round(175 / hop)) or i + window >= length:
            continue
        before = levels[max(0, i - history):i - center]
        ahead = levels[i:i + window]
        if np.percentile(before, 80) > .095 or np.mean(ahead) < .24 or (ahead > .21).sum() < max(1, round(81 / hop)):
            continue
        energy = float(np.mean(voice[i:i + window]))
        ratio = energy / max(1e-6, float(np.mean(mix[i:i + window])))
        if ratio < .22:
            continue
        at = start + i * hop
        first = np.searchsorted(starts, at - 72)
        if first == len(starts) or starts[first] > at + 178:
            continue
        if result and at - result[-1][0] < 240:
            continue
        best = i
        quality = 0
        for j in range(i - after, i + prior):
            score = float((np.mean(levels[j:j + after]) + .035) / (np.mean(levels[j - prior:j]) + .035))
            if score > quality:
                best = j
                quality = score
        if quality < 2:
            continue
        pos = start + (best + center) * hop
        confidence = min(.96, .38 + quality * .043 + .23 * min(1, ratio))
        result.append((round(pos, 1), round(float(20 * np.log10(ratio)), 2), round(confidence, 3)))
    return result


def phrase_attacks(expression, arrays, start, hop):
    vocals = expression['vocals']
    for at, db, confidence in vocal_entries(arrays, start, hop):
        nearby = [note for note in vocals if abs(note['atMs'] - at) <= 25]
        if nearby:
            nearest = min(nearby, key=lambda note: abs(note['atMs'] - at))
            nearest['entry'] = True
            nearest['front'] = True
        else:
            vocals.append({'atMs': at, 'durationMs': 0, 'pitch': None, 'entry': True,
                           'db': db, 'confidence': confidence, 'front': True})
    vocals.sort(key=lambda note: note['atMs'])


def prepare(features, sources, calibration, out):
    values = json.loads(calibration.read_text())
    timing = {
        'tempoCorrectionMargin': float(values['tempoCorrectionMargin']),
        'detectorBiasMs': {k: float(v) for k, v in values['detectorBiasMs'].items()},
    }
    bias = timing['detectorBiasMs']['stemOnset']
    calibration_hash = sha256_json(timing)
    sheet = Path(__file__).with_name('stageDirections.json')
    arrangements = json.loads(sheet.read_text()) if sheet.exists() else {}
    files = sorted(features.glob('*.json'))
    if not files:
        raise ValueError('No analysis files')
    out.mkdir()
    for file in files:
        key = file.stem
        song = json.loads(file.read_text())
        if not re.fullmatch(r'[a-zA-Z0-9_-]+', key) or key != song['songKey']:
            raise ValueError(f'Invalid song key: {key}')
        source = sources / key
        meta = json.loads((source / 'sources.json').read_text())
        if (calibration_hash != song['cacheKey']['calibrationSha256']
                or meta['audio']['sha256'] != song['audio']['sha256']
                or meta['cacheKey']['rangeMs'] != song['rangeMs']
                or meta['cacheKey']['audioToVideoOffsetMs'] != song['audioToVideoOffsetMs']
                or any(song['cacheKey'].get(k) != value for k, value in meta['cacheKey'].items())):
            raise ValueError(f'Analysis source mismatch: {key}')
        with np.load(source / 'arrays.npz', allow_pickle=False) as arrays:
            song['stageExpression'] = expression(
                arrays, meta['segmentStartMs'], meta['frameMs']['stemOnset'], bias
            )
            phrase_attacks(
                song['stageExpression'], arrays, meta['segmentStartMs'], meta['frameMs']['stemOnset']
            )
            dynamics = texture(arrays, meta['segmentStartMs'], meta['frameMs']['stemOnset'], source)
            if dynamics is not None:
                cues = arrangements.get(key)
                if (cues and cues['sha256'] == song['audio']['sha256']
                        and cues['offsetMs'] == song['audioToVideoOffsetMs']):
                    dynamics['directions'] = cues['sections']
                song['stageExpression']['texture'] = dynamics
            pitch_bias = timing['detectorBiasMs']['basicPitch']
            backing = pitched_starts(arrays, 'other', pitch_bias)
            song['stageExpression']['parts'] = instrument_attacks(
                arrays, meta['segmentStartMs'], meta['frameMs']['stemOnset'], timing['detectorBiasMs'], backing
            )
            song['stageExpression']['voicings'] = voicings(
                backing, pitched_starts(arrays, 'vocals', pitch_bias)
            )
        (out / file.name).write_text(json.dumps(song, allow_nan=False, ensure_ascii=False) + '\n')
    return len(files)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ('features', 'sources', 'calibration', 'out'):
        parser.add_argument('--' + name, type=Path, required=True)
    print('Prepared songs', prepare(**vars(parser.parse_args())))
