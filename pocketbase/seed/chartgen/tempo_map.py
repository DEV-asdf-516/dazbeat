from collections import Counter

import numpy as np
import torch
from beat_this.model.postprocessor import Postprocessor

import audio_events

BEAT_FPS = 50
BEAT_MARGIN_MS = 3000
STABLE_MIN_MS = 200
STABLE_MAX_MS = 1500
STABLE_TOLERANCE = 0.12
NEIGHBOR_COUNT = 4
MATCH_MS = 70
ADTOF_KICK_LABEL = 35
ADTOF_SNARE_LABEL = 38
METER_WINDOW = 4
SMOOTHING_BEATS = 4
MIN_PHASE_SAMPLES = 16
PHASE_SEARCH_FRACTION = 1 / 8
MIN_BAR_BEATS = 2
SCORE_DIGITS = 4

SETTINGS = {
    'beatFps': BEAT_FPS,
    'beatMarginMs': BEAT_MARGIN_MS,
    'stableMinMs': STABLE_MIN_MS,
    'stableMaxMs': STABLE_MAX_MS,
    'stableTolerance': STABLE_TOLERANCE,
    'neighborCount': NEIGHBOR_COUNT,
    'matchMs': MATCH_MS,
    'strongDrumStrength': audio_events.STRONG_DRUM_STRENGTH,
    'strongDrumLayers': audio_events.STRONG_DRUM_LAYERS,
    'adtofKickLabel': ADTOF_KICK_LABEL,
    'adtofSnareLabel': ADTOF_SNARE_LABEL,
    'meterWindow': METER_WINDOW,
    'minBarBeats': MIN_BAR_BEATS,
    'smoothingBeats': SMOOTHING_BEATS,
    'minPhaseSamples': MIN_PHASE_SAMPLES,
    'phaseSearchFraction': PHASE_SEARCH_FRACTION,
}


def build_tempo_map(sources, margin):
    arrays = sources['arrays']
    range_ms = sources['cacheKey']['rangeMs']
    beat_logits = arrays['beat_logits']
    downbeat_logits = arrays['downbeat_logits']
    beat_secs, downbeat_secs = Postprocessor(type='minimal', fps=BEAT_FPS)(
        torch.from_numpy(beat_logits), torch.from_numpy(downbeat_logits)
    )
    window_start_ms = max(0.0, range_ms['startMs'] - BEAT_MARGIN_MS)
    window_end_ms = min(sources['audio']['durationMs'], range_ms['endMs'] + BEAT_MARGIN_MS)
    beats_ms = np.asarray(beat_secs, dtype=np.float64) * 1000
    beats_ms = beats_ms[(beats_ms >= window_start_ms) & (beats_ms <= window_end_ms)]
    downbeats_ms = np.asarray(downbeat_secs, dtype=np.float64) * 1000

    if sources['status']['adtof']['status'] == 'used':
        labels = arrays['adtof_hit_label']
        drum_ms = arrays['adtof_hit_ms'][np.isin(labels, (ADTOF_KICK_LABEL, ADTOF_SNARE_LABEL))]
        kick_ms = arrays['adtof_hit_ms'][labels == ADTOF_KICK_LABEL]
    else:
        layers = arrays['stem_onset_layer']
        strong = audio_events.find_strong_stem_drums(arrays)
        drum_ms = arrays['stem_onset_time_ms'][strong]
        kick_ms = arrays['stem_onset_time_ms'][strong & (layers == 'kick')]
    evidence = {
        'beatActivation': sigmoid(beat_logits),
        'downbeatActivation': sigmoid(downbeat_logits),
        'drumMs': drum_ms,
        'kickMs': kick_ms,
        'mixMs': arrays['mix_attack_ms'],
        'mixStrength': arrays['mix_attack_strength'],
        'margin': margin,
    }

    segments = []
    for start_ms, end_ms, kind, segment_beats_ms in split_by_interval(beats_ms, window_start_ms, window_end_ms):
        if kind == 'free':
            segments.append(free_segment(start_ms, end_ms, beats_ms))
            continue
        for meter_start_ms, meter_end_ms, meter_beats_ms in split_by_meter(
            segment_beats_ms, start_ms, end_ms, downbeats_ms
        ):
            segments.append(grid_segment(meter_beats_ms, meter_start_ms, meter_end_ms, downbeats_ms, evidence))
    return {'segments': segments}


def sigmoid(logits):
    return 1 / (1 + np.exp(-logits.astype(np.float64)))


def split_by_interval(beats_ms, window_start_ms, window_end_ms):
    if len(beats_ms) < 2:
        return [(window_start_ms, window_end_ms, 'free', beats_ms)]
    intervals = np.diff(beats_ms)
    half = NEIGHBOR_COUNT // 2
    local = [float(np.median(intervals[max(0, index - half) : index + half])) for index in range(len(intervals))]
    runs = []
    for index, local_ms in enumerate(local):
        kind = 'gridded' if STABLE_MIN_MS <= local_ms <= STABLE_MAX_MS else 'free'
        if runs and runs[-1]['kind'] == kind:
            run = runs[-1]
            run_median = float(np.median(intervals[run['first'] : index]))
            if kind == 'free' or abs(local_ms - run_median) <= STABLE_TOLERANCE * run_median:
                run['last'] = index
                continue
        runs.append({'kind': kind, 'first': index, 'last': index})

    parts = []
    if beats_ms[0] - window_start_ms > STABLE_MAX_MS:
        parts.append((window_start_ms, float(beats_ms[0]), 'free', beats_ms[:0]))
    for run_index, run in enumerate(runs):
        is_last = run_index == len(runs) - 1
        next_is_free = not is_last and runs[run_index + 1]['kind'] == 'free'
        start_ms = window_start_ms if not parts else float(beats_ms[run['first']])
        end_ms = window_end_ms if is_last else float(beats_ms[run['last'] + 1])
        beat_stop = run['last'] + 2 if is_last or next_is_free else run['last'] + 1
        parts.append((start_ms, end_ms, run['kind'], beats_ms[run['first'] : beat_stop]))
    if window_end_ms - beats_ms[-1] > STABLE_MAX_MS:
        start_ms, _, kind, segment_beats_ms = parts.pop()
        parts.append((start_ms, float(beats_ms[-1]), kind, segment_beats_ms))
        parts.append((float(beats_ms[-1]), window_end_ms, 'free', beats_ms[:0]))
    merged = []
    for part in parts:
        if merged and merged[-1][2] == 'free' and part[2] == 'free':
            merged[-1] = (merged[-1][0], part[1], 'free', beats_ms[:0])
            continue
        merged.append(part)
    return merged


def snap_downbeats(beats_ms, downbeats_ms):
    indices = []
    for downbeat_ms in downbeats_ms:
        nearest = int(np.argmin(np.abs(beats_ms - downbeat_ms)))
        if abs(beats_ms[nearest] - downbeat_ms) <= MATCH_MS and nearest not in indices:
            indices.append(nearest)
    return sorted(indices)


def bar_indices(beats_ms, downbeats_ms):
    indices = []
    for index in snap_downbeats(beats_ms, downbeats_ms):
        if indices and index - indices[-1] < MIN_BAR_BEATS:
            continue
        indices.append(index)
    return indices


def mode(values, preferred):
    counts = Counter(values)
    top = max(counts.values())
    if preferred in counts and counts[preferred] == top:
        return preferred
    return min(value for value, count in counts.items() if count == top)


def split_by_meter(beats_ms, start_ms, end_ms, downbeats_ms):
    if len(beats_ms) == 0:
        return [(start_ms, end_ms, beats_ms)]
    indices = bar_indices(beats_ms, downbeats_ms)
    spacings = list(np.diff(indices))
    if len(spacings) < METER_WINDOW:
        return [(start_ms, end_ms, beats_ms)]
    current = mode(spacings[:METER_WINDOW], None)
    cuts = []
    for position in range(len(spacings) - METER_WINDOW + 1):
        window_mode = mode(spacings[position : position + METER_WINDOW], current)
        if window_mode != current:
            cuts.append(indices[position])
            current = window_mode
    bounds = [0, *cuts, len(beats_ms)]
    parts = []
    for part_index, (first, stop) in enumerate(zip(bounds, bounds[1:])):
        part_start_ms = start_ms if part_index == 0 else float(beats_ms[first])
        part_end_ms = end_ms if stop == len(beats_ms) else float(beats_ms[stop])
        parts.append((part_start_ms, part_end_ms, beats_ms[first:stop]))
    return parts


def activation_at(activation, times_ms):
    frames = np.clip(np.round(np.asarray(times_ms) * BEAT_FPS / 1000).astype(int), 0, len(activation) - 1)
    return activation[frames]


def share_near(attacks_ms, positions_ms):
    if len(attacks_ms) == 0 or len(positions_ms) == 0:
        return 0.0
    positions_ms = np.sort(positions_ms)
    after = np.clip(np.searchsorted(positions_ms, attacks_ms), 0, len(positions_ms) - 1)
    before = np.clip(after - 1, 0, len(positions_ms) - 1)
    distance = np.minimum(np.abs(positions_ms[after] - attacks_ms), np.abs(positions_ms[before] - attacks_ms))
    return float(np.mean(distance <= MATCH_MS))


def score_beats(beats_ms, context):
    if len(beats_ms) == 0:
        return {'score': 0.0, 'activationMean': 0.0, 'drumShare': 0.0, 'mixShare': 0.0}
    positions_ms = np.concatenate([beats_ms, (beats_ms[1:] + beats_ms[:-1]) / 2])
    activation_mean = float(np.mean(activation_at(context['beatActivation'], beats_ms)))
    drum_share = share_near(context['drumMs'], positions_ms)
    mix_share = share_near(context['mixMs'], positions_ms)
    return {
        'score': (activation_mean + drum_share + mix_share) / 3,
        'activationMean': activation_mean,
        'drumShare': drum_share,
        'mixShare': mix_share,
    }


def inside(times_ms, start_ms, end_ms):
    return times_ms[(times_ms >= start_ms) & (times_ms < end_ms)]


def grid_segment(beats_ms, start_ms, end_ms, downbeats_ms, evidence):
    mix_inside = (evidence['mixMs'] >= start_ms) & (evidence['mixMs'] < end_ms)
    mix_strength = evidence['mixStrength'][mix_inside]
    strong_mix = evidence['mixMs'][mix_inside]
    if len(mix_strength) > 0:
        strong_mix = strong_mix[mix_strength >= np.median(mix_strength)]
    context = {
        'beatActivation': evidence['beatActivation'],
        'drumMs': inside(evidence['drumMs'], start_ms, end_ms),
        'mixMs': strong_mix,
    }
    margin = evidence['margin']

    midpoints_ms = (beats_ms[1:] + beats_ms[:-1]) / 2
    hypotheses = {
        'x1': beats_ms,
        'x0.5': max(
            (beats_ms[0::2], beats_ms[1::2]),
            key=lambda candidate: score_beats(candidate, context)['score'],
        ),
        'x2': np.sort(np.concatenate([beats_ms, midpoints_ms])),
    }
    scores = {
        name: round(score_beats(candidate, context)['score'], SCORE_DIGITS) for name, candidate in hypotheses.items()
    }
    hypothesis = 'x1'
    best = max(('x0.5', 'x2'), key=lambda name: scores[name])
    if scores[best] - scores['x1'] >= margin:
        hypothesis = best
    chosen_ms, beats_fixed = fix_beats(hypotheses[hypothesis], context, margin)

    indices = snap_downbeats(chosen_ms, downbeats_ms)
    spacings = np.diff(bar_indices(chosen_ms, downbeats_ms)).tolist()
    beats_per_bar = mode(spacings, None) if spacings else None
    downbeats_out = []
    phase_corrected = False
    if beats_per_bar is not None:
        tracker_phase = mode([index % beats_per_bar for index in indices], None)
        kick_ms = inside(evidence['kickMs'], start_ms, end_ms)

        def phase_score(phase):
            phase_ms = chosen_ms[phase::beats_per_bar]
            activation = float(np.mean(activation_at(evidence['downbeatActivation'], phase_ms)))
            return activation + share_near(kick_ms, phase_ms)

        phase_scores = [phase_score(phase) for phase in range(beats_per_bar)]
        best_phase = int(np.argmax(phase_scores))
        phase = tracker_phase
        if best_phase != tracker_phase and phase_scores[best_phase] - phase_scores[tracker_phase] >= margin:
            phase = best_phase
            phase_corrected = True
        downbeats_out = chosen_ms[phase::beats_per_bar]

    chosen = score_beats(chosen_ms, context)
    refined_ms = refine_beats(chosen_ms, context['drumMs'])
    refined_of = dict(zip(chosen_ms.tolist(), refined_ms.tolist()))
    return {
        'startMs': round(float(start_ms), 1),
        'endMs': round(float(end_ms), 1),
        'kind': 'gridded',
        'beatsMs': [round(time_ms, 1) for time_ms in refined_ms.tolist()],
        'downbeatsMs': [round(refined_of[float(time_ms)], 1) for time_ms in downbeats_out],
        'beatsPerBar': beats_per_bar,
        'hypothesis': hypothesis,
        'corrected': hypothesis != 'x1' or beats_fixed or phase_corrected,
        'confidence': round(chosen['score'], SCORE_DIGITS),
        'evidence': {
            'scores': {name: scores[name] for name in ('x0.5', 'x1', 'x2')},
            'drumShare': round(chosen['drumShare'], SCORE_DIGITS),
            'activationMean': round(chosen['activationMean'], SCORE_DIGITS),
        },
    }


def refine_beats(beats_ms, drum_ms):
    count = len(beats_ms)
    if count < 3:
        return beats_ms
    intervals_ms = np.diff(beats_ms)
    median_ms = float(np.median(intervals_ms))
    is_steady = np.abs(intervals_ms - median_ms) <= STABLE_TOLERANCE * median_ms
    run_starts = np.concatenate([[0], np.flatnonzero(~is_steady) + 1, [count]])
    smoothed_ms = beats_ms.copy()
    for run_first, run_stop in zip(run_starts, run_starts[1:]):
        for index in range(run_first, run_stop):
            first = max(run_first, index - SMOOTHING_BEATS)
            stop = min(run_stop, index + SMOOTHING_BEATS + 1)
            if stop - first >= 3:
                offsets = np.arange(first, stop) - index
                window_ms = beats_ms[first:stop]
                pairs = np.triu_indices(len(offsets), 1)
                slopes = (window_ms[pairs[1]] - window_ms[pairs[0]]) / (offsets[pairs[1]] - offsets[pairs[0]])
                smoothed_ms[index] = np.median(window_ms - np.median(slopes) * offsets)
    frame_ms = 1000 / BEAT_FPS
    smoothed_ms = beats_ms + np.clip(smoothed_ms - beats_ms, -frame_ms, frame_ms)
    beat = np.clip(np.searchsorted(smoothed_ms, drum_ms, side='right') - 1, 0, count - 2)
    half_ms = (smoothed_ms[beat + 1] - smoothed_ms[beat]) / 2
    steps = np.round((drum_ms - smoothed_ms[beat]) / half_ms)
    residual_ms = drum_ms - (smoothed_ms[beat] + steps * half_ms)
    near_ms = residual_ms[np.abs(residual_ms) <= 2 * half_ms * PHASE_SEARCH_FRACTION]
    if len(near_ms) < MIN_PHASE_SAMPLES:
        return smoothed_ms
    return smoothed_ms + float(np.clip(np.median(near_ms), -frame_ms, frame_ms))


def fix_beats(beats_ms, context, margin):
    if len(beats_ms) < 3:
        return beats_ms, False
    median_ms = float(np.median(np.diff(beats_ms)))
    current = beats_ms
    current_score = score_beats(current, context)['score']
    fixed = False
    index = 0
    while index < len(current) - 1:
        interval_ms = current[index + 1] - current[index]
        candidate = None
        if abs(interval_ms - 2 * median_ms) < abs(interval_ms - median_ms):
            candidate = np.insert(current, index + 1, (current[index] + current[index + 1]) / 2)
        elif abs(interval_ms - median_ms / 2) < abs(interval_ms - median_ms):
            pair = current[index : index + 2]
            weaker = index + int(np.argmin(activation_at(context['beatActivation'], pair)))
            candidate = np.delete(current, weaker)
        if candidate is not None:
            candidate_score = score_beats(candidate, context)['score']
            if candidate_score - current_score >= margin:
                current = candidate
                current_score = candidate_score
                fixed = True
                continue
        index += 1
    return current, fixed


def free_segment(start_ms, end_ms, beats_ms):
    inside_ms = beats_ms[(beats_ms >= start_ms) & (beats_ms <= end_ms)]
    tracker_interval_ms = round(float(np.median(np.diff(inside_ms))), 1) if len(inside_ms) >= 2 else None
    return {
        'startMs': round(float(start_ms), 1),
        'endMs': round(float(end_ms), 1),
        'kind': 'free',
        'trackerBeatIntervalMs': tracker_interval_ms,
        'beatsMs': [],
        'downbeatsMs': [],
        'beatsPerBar': None,
        'hypothesis': 'x1',
        'corrected': False,
        'confidence': 0.0,
        'evidence': {'scores': {}, 'drumShare': 0.0, 'activationMean': 0.0},
    }
