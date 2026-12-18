"""Physically-inspired simulator of the USB current drawn by a phone loading a web page.

Nothing here is a measurement. The goal is to produce traces that have the same
*structure* as the ones reported in the literature (Yang et al., IEEE TIFS 2017),
so the whole pipeline can be built and tested before buying any hardware:

    I_usb(t) = charger( I_system(t), battery_level )

    I_system(t) = idle + display(luminance(t)) + cpu(render/JS bursts) + radio(downloads, tail)

Each website gets a *profile* (how heavy it is, how bright the page is, whether a
video autoplays, how many waves of resources it loads...). Each *visit* then adds
the randomness of real life: network speed, cache hits, ads, CPU frequency
scaling, sensor noise, and an unknown start offset.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import zlib

import numpy as np

# ---------------------------------------------------------------- constants (mA, 5 V USB)
IDLE_MA = 180.0            # SoC + RAM + screen backlight floor, phone awake
DISPLAY_MAX_MA = 260.0     # extra current for a full-white OLED screen
CPU_BURST_MA = 420.0       # big cores at high frequency
WIFI_ACTIVE_MA = 230.0
WIFI_TAIL_S = 0.20
LTE_ACTIVE_MA = 380.0
LTE_TAIL_S = 6.0           # LTE "tail energy": the radio stays hot for seconds
USB_INPUT_LIMIT_MA = 1500.0


@dataclass(frozen=True)
class SiteProfile:
    name: str
    luminance: float          # 0 = black page (dark mode), 1 = white page
    weight_mb: float          # total transferred bytes
    js_heaviness: float       # 0..1, how much the CPU works after the download
    waves: int                # number of resource "waves" (HTML -> CSS/JS -> images -> lazy...)
    video: bool = False       # autoplay video => periodic decode bursts
    ads: float = 0.0          # 0..1, amount of third-party ad/tracker activity
    scroll_feed: bool = False  # infinite feed that keeps fetching
    # derived, deterministic "fingerprint" of the page structure
    wave_times: tuple = field(default=(), compare=False)
    wave_sizes: tuple = field(default=(), compare=False)
    lum_changes: tuple = field(default=(), compare=False)


def _seed(name: str) -> int:
    return zlib.crc32(name.encode())


def make_profile(name, luminance, weight_mb, js_heaviness, waves, **kw) -> SiteProfile:
    """Derive the page structure (when each wave of resources starts, its size, when the
    page content changes color) deterministically from the site name."""
    rng = np.random.default_rng(_seed(name))
    gaps = rng.gamma(2.0, 0.35, size=waves)
    times = np.cumsum(gaps) - gaps[0] + 0.15          # first wave right after navigation
    sizes = rng.dirichlet(np.ones(waves) * 1.5) * weight_mb
    lum = []
    t = 0.4
    for _ in range(rng.integers(2, 5)):              # hero image / banner / layout shifts
        t += rng.uniform(0.3, 2.0)
        lum.append((t, float(np.clip(luminance + rng.normal(0, 0.25), 0, 1))))
    return SiteProfile(name, luminance, weight_mb, js_heaviness, waves,
                       wave_times=tuple(times), wave_sizes=tuple(sizes),
                       lum_changes=tuple(lum), **kw)


# The traits below are rough, hand-written guesses (dark/light theme, page weight,
# video...). They make sites *different in plausible ways*; they are NOT measured.
SITES: dict[str, SiteProfile] = {p.name: p for p in [
    make_profile("google",        0.95, 0.9, 0.25, 3),
    make_profile("youtube",       0.30, 4.5, 0.80, 6, video=True, ads=0.6),
    make_profile("wikipedia",     0.97, 0.6, 0.10, 2),
    make_profile("amazon",        0.90, 5.5, 0.70, 7, ads=0.5),
    make_profile("netflix",       0.05, 3.5, 0.60, 5, video=True),
    make_profile("instagram",     0.92, 3.0, 0.75, 5, scroll_feed=True, ads=0.3),
    make_profile("x",             0.08, 2.8, 0.70, 5, scroll_feed=True, ads=0.3),
    make_profile("reddit",        0.85, 3.2, 0.65, 6, scroll_feed=True, ads=0.5),
    make_profile("github",        0.15, 1.8, 0.45, 4),
    make_profile("lemonde",       0.95, 3.8, 0.55, 6, ads=0.9),
    make_profile("leboncoin",     0.93, 2.9, 0.50, 5, ads=0.6),
    make_profile("chatgpt",       0.20, 1.5, 0.55, 3),
    make_profile("twitch",        0.12, 5.0, 0.85, 6, video=True, ads=0.4),
    make_profile("spotify",       0.06, 2.2, 0.55, 4),
    make_profile("gmail",         0.96, 2.4, 0.60, 4),
    make_profile("linkedin",      0.90, 3.4, 0.65, 6, scroll_feed=True, ads=0.3),
    make_profile("tiktok",        0.04, 4.2, 0.80, 5, video=True, scroll_feed=True),
    make_profile("bbc",           0.94, 3.6, 0.50, 6, ads=0.7),
    make_profile("stackoverflow", 0.93, 1.6, 0.35, 4, ads=0.4),
    make_profile("doctolib",      0.97, 1.9, 0.40, 4),
]}


@dataclass
class Conditions:
    """Everything about the visit that the attacker does not control."""
    fs: float = 500.0              # sampling rate of the current sensor (Hz)
    duration: float = 12.0         # seconds recorded after navigation starts
    network: str = "wifi"          # "wifi" or "lte"
    bandwidth_mbps: float | None = None   # None = random per visit
    battery: float = 1.0           # 0..1 state of charge (1.0 = full, best case for the attacker)
    sensor_noise_ma: float = 4.0   # INA219-class noise (+ quantisation)
    defense: str = "none"          # "none" | "noise" | "buffer"  (see countermeasures)


def _boxcar(t, start, dur):
    return ((t >= start) & (t < start + dur)).astype(float)


def system_current(site: SiteProfile, c: Conditions, rng: np.random.Generator):
    """Current the phone *needs* (mA) over time, before the charger circuit."""
    n = int(c.fs * c.duration)
    t = np.arange(n) / c.fs
    offset = rng.uniform(0.0, 1.0)                       # user taps "go" at an unknown instant
    bw = c.bandwidth_mbps or rng.lognormal(np.log(20), 0.6)    # Mbit/s
    rtt = rng.uniform(0.02, 0.12)
    cpu_speed = rng.uniform(0.8, 1.2)                    # DVFS / thermal state

    radio = np.zeros(n)
    cpu = np.zeros(n)
    active_ma, tail_s = (WIFI_ACTIVE_MA, WIFI_TAIL_S) if c.network == "wifi" else (LTE_ACTIVE_MA, LTE_TAIL_S)

    for wt, ws in zip(site.wave_times, site.wave_sizes):
        ws *= rng.lognormal(0, 0.35)                     # dynamic content changes every visit
        if rng.random() < 0.15:                          # served from cache
            ws *= 0.15
        start = offset + wt * rng.uniform(0.9, 1.15) + rtt
        dl = ws * 8 / bw
        radio += active_ma * _boxcar(t, start, dl)
        # radio tail: decays after the transfer
        tail = (t >= start + dl) * np.exp(-(t - start - dl) / tail_s)
        radio = np.maximum(radio, 0.45 * active_ma * tail * (t >= start + dl))
        # parse / layout / JS once the wave arrives
        work = (0.15 + 1.2 * site.js_heaviness * ws / site.weight_mb) / cpu_speed
        cpu += CPU_BURST_MA * _boxcar(t, start + dl, work) * rng.uniform(0.8, 1.0)

    # the page is never identical: an extra lazy-loaded block from time to time
    for _ in range(rng.poisson(1.0)):
        s = offset + rng.uniform(0.5, c.duration - 1)
        d = rng.uniform(0.1, 0.8)
        radio += active_ma * _boxcar(t, s, d)
        cpu += 0.6 * CPU_BURST_MA * _boxcar(t, s + d, rng.uniform(0.1, 0.5))

    # background noise from the rest of the phone (notification sync, GPS, other apps)
    for _ in range(rng.poisson(0.8)):
        s = rng.uniform(0, c.duration)
        cpu += rng.uniform(100, 300) * _boxcar(t, s, rng.uniform(0.2, 1.5))

    # ads & trackers: small, randomly timed requests + script execution
    for _ in range(rng.poisson(site.ads * 8)):
        s = offset + rng.uniform(0.5, c.duration)
        d = rng.uniform(0.05, 0.4)
        radio += 0.6 * active_ma * _boxcar(t, s, d)
        cpu += 0.4 * CPU_BURST_MA * _boxcar(t, s + d, d)

    # autoplay video: hardware decoder + periodic segment downloads (~every 2 s)
    if site.video:
        vstart = offset + site.wave_times[-1] * 0.7 + 1.0
        cpu += 120.0 * (t > vstart)
        seg = vstart
        while seg < c.duration:
            radio += 0.8 * active_ma * _boxcar(t, seg, 0.25 * 25 / bw)
            seg += 2.0 * rng.uniform(0.9, 1.1)
        # frame rendering at 30 fps shows up as a ripple in the current
        cpu += 25.0 * (t > vstart) * (np.sin(2 * np.pi * 30 * t) > 0)

    # infinite feed: background prefetching
    if site.scroll_feed:
        for s in offset + np.arange(4.0, c.duration, rng.uniform(2.5, 3.5)):
            radio += 0.5 * active_ma * _boxcar(t, s, 0.3)
            cpu += 0.5 * CPU_BURST_MA * _boxcar(t, s + 0.3, 0.25)

    # display: page goes white (loading) then takes the colours of the site
    lum = np.full(n, 0.9)                                # blank white page while loading
    first_paint = offset + site.wave_times[min(1, len(site.wave_times) - 1)] + 0.1
    jitter = rng.normal(0, 0.08)                         # today's headline photo, user brightness...
    lum[t >= first_paint] = site.luminance + jitter
    for lt, lv in site.lum_changes:
        lum[t >= offset + lt * rng.uniform(0.85, 1.2)] = lv + jitter + rng.normal(0, 0.06)
    lum = lum.clip(0, 1)
    brightness = rng.uniform(0.6, 1.0)                   # auto-brightness differs every visit
    display = DISPLAY_MAX_MA * brightness * lum

    # CPU current is spiky: big cores toggle many times per second
    cpu *= 1 + 0.25 * rng.standard_normal(n).clip(-2, 2)
    return t, IDLE_MA + display + cpu + radio


def charger(i_sys, c: Conditions, rng):
    """What the USB current sensor actually sees.

    - Full battery: the charger only feeds the system => I_usb ~ I_sys (leaks everything).
    - Charging: battery current fills the gap up to the input limit, the PMIC regulates the
      total, so the website signal is partially squashed (the higher the charge current,
      the more it is masked)."""
    if c.battery >= 0.99:
        i = i_sys.copy()
    else:
        charge = 1200.0 * (1 - c.battery) ** 0.6 if c.battery > 0.8 else 1200.0
        wanted = i_sys + charge
        # the PMIC regulates input current with a slow loop -> clipping + smoothing
        i = np.minimum(wanted, USB_INPUT_LIMIT_MA)
        k = max(1, int(c.fs * 0.05))
        i = np.convolve(i, np.ones(k) / k, mode="same")
    if c.defense == "noise":     # countermeasure: phone burns random power on purpose
        bursts = np.repeat(rng.random(len(i) // 25 + 1) < 0.5, 25)[: len(i)]
        i = i + 350.0 * bursts * rng.uniform(0.5, 1.0)
    elif c.defense == "buffer":  # countermeasure: constant-current draw through a battery buffer
        i = np.full_like(i, i.mean()) + rng.normal(0, 6.0, len(i))
    return i


def simulate(site: str | SiteProfile, c: Conditions | None = None, rng=None):
    """Return (t, current_mA) for one visit of ``site``."""
    c = c or Conditions()
    rng = rng if rng is not None else np.random.default_rng()
    p = SITES[site] if isinstance(site, str) else site
    t, i_sys = system_current(p, c, rng)
    i = charger(i_sys, c, rng)
    i = i + rng.normal(0, c.sensor_noise_ma, len(i))
    i = np.round(i / 0.8) * 0.8                          # INA219 LSB ~ 0.8 mA with a 0.1 ohm shunt
    return t, i.astype(np.float32)


def make_dataset(sites=None, n_per_site=40, conditions: Conditions | None = None, seed=0):
    """Generate a labelled dataset: X (n_traces, n_samples), y (site names)."""
    sites = sites or list(SITES)
    rng = np.random.default_rng(seed)
    X, y = [], []
    for s in sites:
        for _ in range(n_per_site):
            X.append(simulate(s, conditions, rng)[1])
            y.append(s)
    return np.stack(X), np.array(y)
