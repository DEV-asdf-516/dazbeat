"""Locate attacks on a verified original WAV in the game clock."""
import hashlib

import numpy as np
import soundfile as sf
from scipy.fft import rfft
from scipy.ndimage import gaussian_filter1d, uniform_filter1d
from scipy.signal import find_peaks


def extract(file, info):
    with file.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != info['audio']['sha256']:
            raise ValueError(f'Wrong audio for {info["songKey"]}')
    start = info['rangeMs']['startMs']
    end = info['rangeMs']['endMs']
    with sf.SoundFile(file) as stream:
        rate = stream.samplerate
        hop = round(.004 * rate)
        length = hop * 8
        if start < 0:
            raise ValueError(file)
        stream.seek(round(start * rate / 1000))
        data = stream.read(round((end - start) * rate / 1000), dtype='float32', always_2d=True)
    if len(data)<length or len(data)<round((end-start)*rate/1000)-1:
        raise ValueError(f'Truncated original: {file.name}')
    window = np.hanning(length).astype('float32')
    output = []
    for channel in data.T:
        frames = np.lib.stride_tricks.sliding_window_view(np.pad(channel, length // 2), length)[::hop]
        score = []
        for i in range(0, len(frames) - 6, 1536):
            spec = rfft(window * frames[i:i + 1542], axis=-1)[:, 1:400]
            amplitude = np.abs(spec)
            expected = np.square(spec[3:-3]) * np.conj(spec[:-6])
            expected /= np.maximum(1e-7, np.abs(expected))
            residual = np.abs(spec[6:] - amplitude[3:-3] * expected)
            novelty = np.sqrt(residual) * np.clip((amplitude[6:]-amplitude[:-6]) /
                                                   (.18 + amplitude[6:]), 0, 1)
            score.append(novelty.mean(axis=1))
        output.append(np.concatenate(score))
    curve = gaussian_filter1d(np.mean(output, axis=0), .85)
    baseline = uniform_filter1d(curve, 133)
    relative = np.maximum(0, curve - .9 * baseline) / (.045 + baseline)
    cut = np.percentile(relative, 94) * .18 + np.median(relative)
    peaks, _ = find_peaks(relative, height=cut, distance=round(.085 * rate / hop))
    if not len(peaks):
        raise ValueError(f'No reference attacks: {file.name}')
    strong = peaks[relative[peaks] >= np.quantile(relative[peaks], .75)]
    approx = (peaks + 3) * hop
    block = round(rate * .001)
    scores = np.zeros(len(data) // block)
    for source in (data, np.diff(data, axis=0, prepend=data[:1])):
        power = np.mean(np.square(source[:len(scores)*block]).reshape(len(scores), -1), axis=1)
        energy = np.cumsum(np.pad(power.astype(float),(1,0)))
        avg=(energy[6:]-energy[:-6])/6
        db = np.log(.018 * max(1e-9, float(np.quantile(power, .94))) + avg)
        change = np.pad(db[6:] - db[:-6], (6,5))
        scores += gaussian_filter1d(change, .55)
    first_ms = info['rangeMs']['startMs'] + info['audioToVideoOffsetMs']
    def stamps(indices):
        return np.round(first_ms + (indices + 3) * hop * 1000 / rate, 1).tolist()
    def align(at):
        center = int(round(at / block))
        lo,hi = max(0,center-3),min(len(scores),center+23)
        best = lo + int(np.argmax(scores[lo:hi]))
        return round(first_ms + best * 1000 * block / rate, 1)
    real = [align(a) for a in approx]
    loud = [real[i] for i in np.searchsorted(peaks, strong)]
    return dict(all=real, strong=loud, spectral=stamps(peaks), spectralStrong=stamps(strong))
