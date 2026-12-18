"""Read the current stream sent by firmware/wattspy_ina219 over USB serial.

Protocol (one line per sample, 115200+ baud):  ``<micros>,<current_mA>``
Lines starting with ``#`` are comments from the board."""
from __future__ import annotations

import time

import numpy as np


def open_port(port, baud=500000):
    import serial  # pyserial, only needed with real hardware
    return serial.Serial(port, baud, timeout=1)


def read_samples(ser, seconds):
    """Record ``seconds`` of samples. Returns (t_seconds, current_mA, measured_fs)."""
    ts, cur = [], []
    ser.reset_input_buffer()
    end = time.time() + seconds
    while time.time() < end:
        line = ser.readline().decode(errors="ignore").strip()
        if not line or line.startswith("#"):
            continue
        try:
            us, ma = line.split(",")
            ts.append(int(us) / 1e6)
            cur.append(float(ma))
        except ValueError:
            continue
    t = np.array(ts) - ts[0]
    fs = (len(t) - 1) / (t[-1] - t[0]) if len(t) > 1 else 0.0
    return t, np.array(cur, dtype=np.float32), fs


def resample(t, x, fs, duration):
    """Put an irregular real capture on the regular grid used by the simulator."""
    grid = np.arange(int(fs * duration)) / fs
    return np.interp(grid, t, x).astype(np.float32)
