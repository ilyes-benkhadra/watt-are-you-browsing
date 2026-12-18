"""Turn a raw current trace into a fixed-size feature vector.

Works for any sampling rate, so the same model code runs on simulated traces and on
real INA219 captures."""
from __future__ import annotations

import numpy as np

ENVELOPE_HZ = 10        # slow shape of the page load (downloads, rendering, display)
N_SPECTRAL = 40         # log-spaced FFT bands (CPU ripple, video frame rate...)


def _envelope(x, fs, duration):
    n_out = int(duration * ENVELOPE_HZ)
    step = fs / ENVELOPE_HZ
    idx = (np.arange(n_out + 1) * step).astype(int).clip(0, len(x))
    return np.array([x[a:b].mean() if b > a else x[-1] for a, b in zip(idx[:-1], idx[1:])])


def _spectrum(x, fs):
    x = x - x.mean()
    mag = np.abs(np.fft.rfft(x * np.hanning(len(x)))) / len(x)
    freqs = np.fft.rfftfreq(len(x), 1 / fs)
    edges = np.geomspace(0.2, 100.0, N_SPECTRAL + 1)     # 100 Hz max: reachable at fs >= 200 Hz
    out = []
    for lo, hi in zip(edges[:-1], edges[1:]):
        m = (freqs >= lo) & (freqs < hi)
        out.append(np.log1p(mag[m].mean()) if m.any() else 0.0)
    return np.array(out)


def extract(x, fs, duration=12.0):
    x = np.asarray(x, dtype=np.float64)[: int(fs * duration)]
    env = _envelope(x, fs, duration)
    d_env = np.diff(env)
    cum = np.cumsum(env - env.min())
    cum = cum / (cum[-1] + 1e-9)
    stats = [x.mean(), x.std(), *np.percentile(x, [1, 10, 50, 90, 99]),
             np.abs(np.diff(x)).mean(),                     # high-frequency activity
             (env > env.mean() + env.std()).mean(),         # time spent "busy"
             np.argmax(env) / ENVELOPE_HZ]                  # when the peak happens
    return np.concatenate([env, d_env, cum[::4], _spectrum(x, fs), stats]).astype(np.float32)


def extract_many(X, fs, duration=12.0):
    return np.stack([extract(x, fs, duration) for x in X])
