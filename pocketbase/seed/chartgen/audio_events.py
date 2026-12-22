import math

import numpy as np

STRONG_DRUM_STRENGTH = 0.5
STRONG_DRUM_LAYERS = ('kick', 'snare')

MIN_SIGMA_SAMPLES = 16
MIN_ON_GRID_SHARE = 0.5
CHANCE_MIDPOINT = 0.5
QUIET_GAP_MS = 2000
QUIET_PEAK_PERCENTILE = 95
QUIET_PEAK_SHARE = 0.8
SIGMA_GRID_DIVISORS = (3, 4)
SIGMA_GRID_FRACTIONS = tuple(sorted({step / divisor for divisor in SIGMA_GRID_DIVISORS for step in range(divisor + 1)}))
SIGMA_GRID_GAPS = np.diff(SIGMA_GRID_FRACTIONS)
MAD_TO_SIGMA = 1.4826
SIGMA_SPREAD = 3
FALLBACK_SPREAD_MS = 30
AUDIBILITY_WINDOW_MS = 50
ACCENT_BARS = 2
ACCENT_Z = 1
CONFIDENCE_SCALE = 2
SILENCE_RMS = 1e-4
PITCHED_VOICES = ('vocal', 'melody')
VOICE_STEMS = {
    'kick': 'drums',
    'snare': 'drums',
    'hat': 'drums',
    'tom': 'drums',
    'cymbal': 'drums',
    'bass': 'bass',
    'vocal': 'vocals',
    'melody': 'other',
}
STEM_ONSET_SOURCE = 'stemOnset'
MIX_SOURCE = 'mixOnset'
DDC_SOURCE = 'ddcOnset'
SOURCE_FRAMES = {
    'stemOnset': 'stemOnset',
    'basicPitch': 'basicPitch',
    'adtof': 'adtof',
    'ddcRecovered': MIX_SOURCE,
}
DETECTOR_ARRAYS = {
    'adtof': ('adtof_hit_ms',),
    'basicPitch': tuple(f'basic_pitch_{stem}_start_ms' for stem in ('vocals', 'other', 'bass')),
    'stemOnset': ('stem_onset_time_ms',),
    MIX_SOURCE: ('mix_attack_ms',),
    DDC_SOURCE: ('ddc_peak_ms',),
}
DRUM_VOICES = ('kick', 'snare', 'hat', 'tom', 'cymbal')
ADTOF_VOICES = {35: 'kick', 38: 'snare', 47: 'tom', 42: 'hat', 49: 'cymbal'}
BASIC_PITCH_VOICES = {'vocals': 'vocal', 'other': 'melody', 'bass': 'bass'}
BASIC_PITCH_MIDI_OFFSET = 21
STEM_WITNESS_VOICES = ('melody',)
STROKE_RULE = 'chord notes are one stroke'
MIX_VOICE = 'mix'

SETTINGS = {
    'strongDrumStrength': STRONG_DRUM_STRENGTH,
    'strongDrumLayers': STRONG_DRUM_LAYERS,
    'minSigmaSamples': MIN_SIGMA_SAMPLES,
    'minOnGridShare': MIN_ON_GRID_SHARE,
    'chanceMidpoint': CHANCE_MIDPOINT,
    'quietGapMs': QUIET_GAP_MS,
    'quietPeakPercentile': QUIET_PEAK_PERCENTILE,
    'quietPeakShare': QUIET_PEAK_SHARE,
    'sigmaGridDivisors': SIGMA_GRID_DIVISORS,
    'madToSigma': MAD_TO_SIGMA,
    'sigmaSpread': SIGMA_SPREAD,
    'fallbackSpreadMs': FALLBACK_SPREAD_MS,
    'audibilityWindowMs': AUDIBILITY_WINDOW_MS,
    'accentBars': ACCENT_BARS,
    'accentZ': ACCENT_Z,
    'confidenceScale': CONFIDENCE_SCALE,
    'silenceRms': SILENCE_RMS,
    'voiceStems': VOICE_STEMS,
    'adtofVoices': ADTOF_VOICES,
    'basicPitchVoices': BASIC_PITCH_VOICES,
    'stemWitnessVoices': STEM_WITNESS_VOICES,
    'strokeRule': STROKE_RULE,
}


def find_strong_stem_drums(arrays):
    return np.isin(arrays['stem_onset_layer'], STRONG_DRUM_LAYERS) & (
        arrays['stem_onset_strength'] >= STRONG_DRUM_STRENGTH
    )


def correct_onsets(sources, detector_bias_ms):
    arrays = dict(sources['arrays'])
    for detector, names in DETECTOR_ARRAYS.items():
        for name in names:
            if name in arrays:
                arrays[name] = arrays[name] - detector_bias_ms[detector]
    return {**sources, 'arrays': arrays}


def find_quiet_attacks(envelope, envelope_start_ms, envelope_frame_ms, attacks_ms):
    frames_ms = envelope_start_ms + np.arange(len(envelope)) * envelope_frame_ms
    if len(frames_ms) == 0:
        return np.array([], dtype=np.float64)
    edges_ms = [frames_ms[0], *attacks_ms, frames_ms[-1]]
    quiet_ms = []
    for start_ms, end_ms in zip(edges_ms, edges_ms[1:]):
        if end_ms - start_ms < QUIET_GAP_MS:
            continue
        first, stop = np.searchsorted(frames_ms, (start_ms, end_ms))
        values = envelope[first:stop]
        limit = QUIET_PEAK_SHARE * float(np.percentile(values, QUIET_PEAK_PERCENTILE)) if len(values) > 0 else 0
        if limit <= 0:
            continue
        is_peak = (values[1:-1] > values[:-2]) & (values[1:-1] >= values[2:]) & (values[1:-1] >= limit)
        quiet_ms.extend(frames_ms[first:stop][1:-1][is_peak])
    return np.array(quiet_ms, dtype=np.float64)


def fuse_events(sources, tempo_map, mix_bias_ms=0, ddc_bias_ms=0):
    arrays = sources['arrays']
    frame_ms = sources['frameMs']
    segments = tempo_map['segments']

    status = sources['status']
    uses_adtof = status['adtof']['status'] == 'used'
    uses_basic_pitch = status['basic_pitch']['status'] == 'used'
    uses_ddc = status['ddc_onset']['status'] == 'used'

    layers = arrays['stem_onset_layer']
    times_ms = arrays['stem_onset_time_ms']
    sigma_ms = measure_sigma_ms(times_ms[find_strong_stem_drums(arrays)], segments)
    spread_ms = FALLBACK_SPREAD_MS if sigma_ms is None else SIGMA_SPREAD * sigma_ms

    def tolerance_ms(frame_a, frame_b):
        return max(frame_ms[frame_a], frame_ms[frame_b]) + spread_ms

    quiet_attack_ms = find_quiet_attacks(
        arrays['mix_envelope'], sources['segmentStartMs'] - mix_bias_ms, frame_ms[MIX_SOURCE], arrays['mix_attack_ms']
    )
    mix_order = np.argsort(np.concatenate([arrays['mix_attack_ms'], quiet_attack_ms]), kind='stable')
    mix_attack_ms = np.concatenate([arrays['mix_attack_ms'], quiet_attack_ms])[mix_order]
    mix_attack_strength = np.concatenate([arrays['mix_attack_strength'], np.zeros(len(quiet_attack_ms))])[mix_order]
    rms_mix = arrays['rms_mix']
    envelope_start_ms = sources['segmentStartMs']
    envelope_frame_ms = frame_ms[MIX_SOURCE]

    def audibility_db(voice, attack_ms):
        if voice == MIX_VOICE:
            return 0.0
        first = max(0, math.ceil((attack_ms - envelope_start_ms) / envelope_frame_ms))
        last = max(first, math.floor((attack_ms + AUDIBILITY_WINDOW_MS - envelope_start_ms) / envelope_frame_ms))
        stem_rms = arrays[f'rms_{VOICE_STEMS[voice]}'][first : last + 1]
        mix_rms = rms_mix[first : last + 1]
        if len(stem_rms) == 0 or len(mix_rms) == 0:
            return 0.0
        return 20 * math.log10(max(float(np.mean(stem_rms)), SILENCE_RMS) / max(float(np.mean(mix_rms)), SILENCE_RMS))

    def nearest_mix_attack(attack_ms, frame):
        if len(mix_attack_ms) == 0:
            return None
        nearest = int(nearest_indices(mix_attack_ms, np.array([attack_ms]))[0])
        if abs(mix_attack_ms[nearest] - attack_ms) > tolerance_ms(frame, MIX_SOURCE):
            return None
        return nearest

    def salience_at(time_ms):
        salience = arrays['ddc_salience']
        frame = round((time_ms + ddc_bias_ms) / frame_ms[DDC_SOURCE])
        return float(salience[min(len(salience) - 1, max(0, frame))])

    candidates = []
    replaced_layers = (DRUM_VOICES if uses_adtof else ()) + (tuple(BASIC_PITCH_VOICES.values()) if uses_basic_pitch else ())
    for index in range(len(times_ms)):
        voice = str(layers[index])
        if voice in replaced_layers:
            continue
        attack_ms = float(times_ms[index])
        pitch = float(arrays['stem_onset_pitch'][index])
        sustain_ms = float(arrays['stem_onset_sustain_ms'][index])
        candidates.append(
            {
                'voice': voice,
                'source': STEM_ONSET_SOURCE,
                'attackMs': attack_ms,
                'confidence': float(arrays['stem_onset_strength'][index]) / CONFIDENCE_SCALE,
                'pitchMidi': None if math.isnan(pitch) else pitch,
                'sustainEndMs': attack_ms + sustain_ms if voice in PITCHED_VOICES and sustain_ms > 0 else None,
                'sustainConfidence': None,
            }
        )
    if uses_adtof:
        for attack_ms, label, activation in zip(
            arrays['adtof_hit_ms'], arrays['adtof_hit_label'], arrays['adtof_hit_activation']
        ):
            candidates.append(
                {
                    'voice': ADTOF_VOICES[int(label)],
                    'source': 'adtof',
                    'attackMs': float(attack_ms),
                    'confidence': float(activation),
                    'pitchMidi': None,
                    'sustainEndMs': None,
                    'sustainConfidence': None,
                    }
            )
    if uses_basic_pitch:
        for stem_name, voice in BASIC_PITCH_VOICES.items():
            prefix = f'basic_pitch_{stem_name}'
            posteriors = arrays[f'{prefix}_posteriors']
            note_frame_ms = arrays[f'{prefix}_frame_ms']
            notes = []
            for start_ms, end_ms, pitch in zip(
                arrays[f'{prefix}_start_ms'], arrays[f'{prefix}_end_ms'], arrays[f'{prefix}_pitch']
            ):
                first = int(np.searchsorted(note_frame_ms, start_ms))
                last = int(np.searchsorted(note_frame_ms, end_ms))
                note_posteriors = posteriors[first:last, int(pitch) - BASIC_PITCH_MIDI_OFFSET]
                if len(note_posteriors) == 0:
                    continue
                notes.append(
                    {
                        'voice': voice,
                        'source': 'basicPitch',
                        'attackMs': float(start_ms),
                        'confidence': float(np.mean(note_posteriors)),
                        'pitchMidi': float(pitch),
                        'sustainEndMs': float(end_ms),
                        'sustainConfidence': (
                            float(np.mean(note_posteriors[1:])) if len(note_posteriors) > 1 else None
                        ),
                            }
                )
            candidates.extend(gather_strokes(notes, tolerance_ms('basicPitch', 'basicPitch')))
    if uses_ddc:
        candidates.sort(key=lambda item: item['attackMs'])
        candidate_ms = np.array([candidate['attackMs'] for candidate in candidates], dtype=np.float64)
        max_tolerance_ms = max(tolerance_ms(DDC_SOURCE, frame) for frame in SOURCE_FRAMES.values())
        recovered_mix_indices = set()
        for peak_ms in arrays['ddc_peak_ms']:
            first = int(np.searchsorted(candidate_ms, peak_ms - max_tolerance_ms))
            last = int(np.searchsorted(candidate_ms, peak_ms + max_tolerance_ms, side='right'))
            covered = any(
                abs(candidate['attackMs'] - peak_ms) <= tolerance_ms(DDC_SOURCE, SOURCE_FRAMES[candidate['source']])
                for candidate in candidates[first:last]
            )
            if covered:
                continue
            mix_index = nearest_mix_attack(float(peak_ms), DDC_SOURCE)
            if mix_index is None or mix_index in recovered_mix_indices:
                continue
            recovered_mix_indices.add(mix_index)
            candidates.append(
                {
                    'voice': MIX_VOICE,
                    'source': 'ddcRecovered',
                    'attackMs': float(mix_attack_ms[mix_index]),
                    'confidence': salience_at(float(peak_ms)),
                    'pitchMidi': None,
                    'sustainEndMs': None,
                    'sustainConfidence': None,
                    }
            )

    events = []
    for candidate in sorted(candidates, key=lambda item: (item['attackMs'], item['voice'], item['source'])):
        attack_ms = candidate['attackMs']
        mix_index = nearest_mix_attack(attack_ms, SOURCE_FRAMES[candidate['source']])
        frame = SOURCE_FRAMES[candidate['source']]
        if mix_index is not None:
            witness = 'mixAttack'
        elif uses_ddc and is_near(arrays['ddc_peak_ms'], attack_ms, tolerance_ms(frame, DDC_SOURCE)):
            witness = DDC_SOURCE
        elif (
            candidate['source'] == 'basicPitch'
            and candidate['voice'] in STEM_WITNESS_VOICES
            and is_near(
                np.sort(times_ms[layers == candidate['voice']]), attack_ms, tolerance_ms(frame, STEM_ONSET_SOURCE)
            )
        ):
            witness = STEM_ONSET_SOURCE
        else:
            witness = None
        events.append(
            {
                'id': len(events),
                'voice': candidate['voice'],
                'source': candidate['source'],
                'corroboratedBy': witness,
                'attackMs': round(attack_ms, 1),
                'confidence': round(candidate['confidence'], 3),
                'groupId': None,
                'mixAttackStrength': 0.0 if mix_index is None else round(float(mix_attack_strength[mix_index]), 3),
                'ddcSalience': round(salience_at(attack_ms), 3) if uses_ddc else None,
                'audibilityDb': round(audibility_db(candidate['voice'], attack_ms), 2),
                'accent': False,
                'pitchMidi': candidate['pitchMidi'],
                'sustainEndMs': None if candidate['sustainEndMs'] is None else round(candidate['sustainEndMs'], 1),
                'sustainConfidence': None
                if candidate['sustainConfidence'] is None
                else round(candidate['sustainConfidence'], 3),
                'beat': beat_position(attack_ms, segments),
            }
        )

    group_id = -1
    anchor = None
    group_voices = set()
    for item in events:
        if (
            anchor is not None
            and item['voice'] not in group_voices
            and item['attackMs'] - anchor['attackMs']
            <= tolerance_ms(SOURCE_FRAMES[anchor['source']], SOURCE_FRAMES[item['source']])
        ):
            item['groupId'] = group_id
            group_voices.add(item['voice'])
            continue
        group_id += 1
        anchor = item
        group_voices = {item['voice']}
        item['groupId'] = group_id

    windows = {}
    for item in events:
        windows.setdefault((item['voice'], *accent_window(item['attackMs'], segments)), []).append(item)
    for item in events:
        segment_index, bar = accent_window(item['attackMs'], segments)
        values = [
            other['audibilityDb']
            for (voice, other_segment, other_bar), others in windows.items()
            if voice == item['voice']
            and other_segment == segment_index
            and (bar is None or abs(other_bar - bar) <= ACCENT_BARS)
            for other in others
        ]
        median = float(np.median(values))
        mad = float(np.median(np.abs(np.array(values) - median)))
        item['accent'] = mad > 0 and (item['audibilityDb'] - median) / (MAD_TO_SIGMA * mad) >= ACCENT_Z

    return {
        'timing': {
            'sigmaMs': None if sigma_ms is None else round(sigma_ms, 2),
            'frameMs': {source: round(value, 3) for source, value in sorted(frame_ms.items())},
            'simultaneityFallback': sigma_ms is None,
        },
        'mixAttacks': [
            {'timeMs': round(float(time_ms), 1), 'strength': round(float(strength), 3)}
            for time_ms, strength in zip(mix_attack_ms, mix_attack_strength)
        ],
        'events': events,
    }


def is_near(sorted_ms, time_ms, tolerance_ms):
    if len(sorted_ms) == 0:
        return False
    return abs(float(sorted_ms[nearest_indices(sorted_ms, np.array([time_ms]))[0]]) - time_ms) <= tolerance_ms


def gather_strokes(notes, tolerance_ms):
    strokes = []
    for note in sorted(notes, key=lambda item: (item['attackMs'], item['pitchMidi'])):
        if strokes and note['attackMs'] - strokes[-1][0]['attackMs'] <= tolerance_ms:
            strokes[-1].append(note)
        else:
            strokes.append([note])
    return [max(stroke, key=lambda item: item['confidence']) for stroke in strokes]


def nearest_indices(sorted_ms, times_ms):
    after = np.clip(np.searchsorted(sorted_ms, times_ms), 0, len(sorted_ms) - 1)
    before = np.clip(after - 1, 0, len(sorted_ms) - 1)
    return np.where(np.abs(sorted_ms[before] - times_ms) <= np.abs(sorted_ms[after] - times_ms), before, after)


def segment_index_at(time_ms, segments):
    for index, segment in enumerate(segments):
        is_last = index == len(segments) - 1
        if segment['startMs'] <= time_ms < segment['endMs'] or (is_last and time_ms == segment['endMs']):
            return index
    return None


def measure_sigma_ms(times_ms, segments):
    offsets = [
        offset for offset in (subdivision_offset(time_ms, segments) for time_ms in times_ms) if offset is not None
    ]
    if len(offsets) < MIN_SIGMA_SAMPLES:
        return None
    residuals_ms, chance_ranks = np.array(offsets, dtype=np.float64).T
    off_grid_share = float(np.mean(chance_ranks > CHANCE_MIDPOINT)) / (1 - CHANCE_MIDPOINT)
    if 1 - off_grid_share <= MIN_ON_GRID_SHARE:
        return None
    return MAD_TO_SIGMA * float(np.median(np.abs(residuals_ms - np.median(residuals_ms))))


def subdivision_offset(time_ms, segments):
    index = segment_index_at(time_ms, segments)
    if index is None or segments[index]['kind'] != 'gridded':
        return None
    beats_ms = segments[index]['beatsMs']
    if len(beats_ms) < 2:
        return None
    beat = min(max(int(np.searchsorted(beats_ms, time_ms, side='right')) - 1, 0), len(beats_ms) - 2)
    interval_ms = beats_ms[beat + 1] - beats_ms[beat]
    fraction = (time_ms - beats_ms[beat]) / interval_ms
    nearest = min(SIGMA_GRID_FRACTIONS, key=lambda grid: abs(fraction - (grid + math.floor(fraction))))
    offset = fraction - (nearest + math.floor(fraction))
    chance_rank = float(np.minimum(2 * abs(offset), SIGMA_GRID_GAPS).sum())
    return offset * interval_ms, chance_rank


def accent_window(time_ms, segments):
    index = segment_index_at(time_ms, segments)
    if index is None or not segments[index]['downbeatsMs']:
        return index, None
    downbeats_ms = segments[index]['downbeatsMs']
    return index, int(np.searchsorted(downbeats_ms, time_ms, side='right')) - 1


def beat_position(time_ms, segments):
    index = segment_index_at(time_ms, segments)
    if index is None or len(segments[index]['beatsMs']) < 2:
        return None
    beats_ms = segments[index]['beatsMs']
    beat = int(np.searchsorted(beats_ms, time_ms, side='right')) - 1
    if beat < 0:
        return None
    if beat + 1 < len(beats_ms):
        interval_ms = beats_ms[beat + 1] - beats_ms[beat]
    else:
        interval_ms = beats_ms[beat] - beats_ms[beat - 1]
    fraction = (time_ms - beats_ms[beat]) / interval_ms
    if fraction >= 1:
        return None
    return {'segment': index, 'index': beat, 'fraction': round(fraction, 3)}
