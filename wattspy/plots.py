"""Figures for the README (static PNG / GIF, light background)."""
from __future__ import annotations

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
from matplotlib.colors import LinearSegmentedColormap  # noqa: E402

BLUE = "#257de0"
ORANGE = "#f47230"
INK = "#191919"
INK2 = "#666666"
GRID = "#e6e6e6"
SEQ = LinearSegmentedColormap.from_list("seq", ["#ffffff", "#cce3fd", "#6aabf1", "#2370cd", "#0e3d7e"])

plt.rcParams.update({
    "font.size": 10, "text.color": INK, "axes.labelcolor": INK2, "axes.edgecolor": GRID,
    "xtick.color": INK2, "ytick.color": INK2, "axes.grid": True, "grid.color": GRID,
    "axes.spines.top": False, "axes.spines.right": False, "figure.dpi": 110,
})
SIM_NOTE = "simulated data - wattspy simulator, not hardware measurements"


def _note(fig):
    fig.text(0.99, 0.005, SIM_NOTE, ha="right", va="bottom", fontsize=7, color=INK2)


def example_traces(traces: dict, fs, path):
    fig, axes = plt.subplots(len(traces), 1, figsize=(8, 1.5 * len(traces)), sharex=True, sharey=True)
    for ax, (name, x) in zip(axes, traces.items()):
        t = np.arange(len(x)) / fs
        ax.plot(t, x, color=BLUE, lw=0.6)
        ax.text(0.01, 0.85, name, transform=ax.transAxes, fontweight="bold", va="top")
        ax.set_ylabel("mA")
    axes[-1].set_xlabel("seconds after the page is opened")
    fig.suptitle("USB current while the phone loads each site", x=0.01, ha="left", fontweight="bold")
    _note(fig)
    fig.tight_layout(rect=(0, 0.02, 1, 1))
    fig.savefig(path)
    plt.close(fig)


def confusion(y, pred, classes, path, subtitle=""):
    idx = {c: i for i, c in enumerate(classes)}
    m = np.zeros((len(classes), len(classes)))
    for a, b in zip(y, pred):
        m[idx[a], idx[b]] += 1
    m = m / m.sum(axis=1, keepdims=True)
    fig, ax = plt.subplots(figsize=(8, 7))
    ax.imshow(m, cmap=SEQ, vmin=0, vmax=1)
    ax.grid(False)
    ax.set_xticks(range(len(classes)), classes, rotation=60, ha="right")
    ax.set_yticks(range(len(classes)), classes)
    ax.set_xlabel("guessed site"); ax.set_ylabel("actual site")
    for i in range(len(classes)):
        for j in range(len(classes)):
            if m[i, j] >= 0.1:
                ax.text(j, i, f"{m[i, j]*100:.0f}", ha="center", va="center", fontsize=7,
                        color="#ffffff" if m[i, j] > 0.5 else INK)
    ax.set_title(f"Which site was it?  {subtitle}", loc="left", fontweight="bold")
    _note(fig)
    fig.tight_layout(rect=(0, 0.02, 1, 1))
    fig.savefig(path)
    plt.close(fig)


def sweep(xs, ys, xlabel, title, path, chance, xlog=False, xticklabels=None):
    fig, ax = plt.subplots(figsize=(6.5, 3.4))
    ax.plot(xs, np.array(ys) * 100, color=BLUE, lw=2, marker="o", ms=8,
            markeredgecolor="#ffffff", markeredgewidth=2)
    for x, y in zip(xs, ys):
        ax.annotate(f"{y*100:.0f}%", (x, y * 100), textcoords="offset points", xytext=(0, 9),
                    ha="center", fontsize=8, color=INK)
    ax.axhline(chance * 100, color=INK2, lw=1, ls="--")
    ax.text(xs[0], chance * 100 + 2, "random guess", fontsize=8, color=INK2)
    if xlog:
        ax.set_xscale("log")
    if xticklabels:
        ax.set_xticks(xs, xticklabels)
    else:
        ax.set_xticks(xs, [f"{x:g}" for x in xs])
    ax.set_ylim(0, 105)
    ax.set_xlabel(xlabel); ax.set_ylabel("top-1 accuracy (%)")
    ax.set_title(title, loc="left", fontweight="bold")
    _note(fig)
    fig.tight_layout(rect=(0, 0.03, 1, 1))
    fig.savefig(path)
    plt.close(fig)


def bars(labels, values, title, path, chance):
    fig, ax = plt.subplots(figsize=(6.5, 0.55 * len(labels) + 1.2))
    yy = np.arange(len(labels))[::-1]
    ax.barh(yy, np.array(values) * 100, color=BLUE, height=0.6)
    for y, v in zip(yy, values):
        ax.text(v * 100 + 1, y, f"{v*100:.0f}%", va="center", fontsize=9, color=INK)
    ax.axvline(chance * 100, color=INK2, lw=1, ls="--")
    ax.set_yticks(yy, labels)
    ax.grid(axis="y", visible=False)
    ax.set_xlim(0, 105); ax.set_xlabel("top-1 accuracy (%)")
    ax.set_title(title, loc="left", fontweight="bold")
    _note(fig)
    fig.tight_layout(rect=(0, 0.03, 1, 1))
    fig.savefig(path)
    plt.close(fig)


def demo_gif(trace, fs, truth, guesses, path, frames=36):
    """Trace drawn in 'real time', then the top-5 guesses appear."""
    from matplotlib.animation import FuncAnimation, PillowWriter
    t = np.arange(len(trace)) / fs
    fig, (ax, bx) = plt.subplots(1, 2, figsize=(9, 3.2), gridspec_kw={"width_ratios": [2.2, 1]})
    ax.set_xlim(0, t[-1]); ax.set_ylim(trace.min() - 20, trace.max() + 20)
    ax.set_xlabel("seconds"); ax.set_ylabel("USB current (mA)")
    (line,) = ax.plot([], [], color=BLUE, lw=0.6)
    title = ax.set_title("", loc="left", fontweight="bold")
    names = [g[0] for g in guesses][::-1]
    probs = [g[1] for g in guesses][::-1]
    bx.set_xlim(0, 1.15); bx.grid(axis="y", visible=False)
    bx.set_yticks(range(len(names)), names)
    bx.set_xticks([])
    bx.set_title("guess", loc="left", fontweight="bold")
    bar = bx.barh(range(len(names)), [0] * len(names), color=BLUE, height=0.6)
    txt = [bx.text(0, i, "", va="center", fontsize=9) for i in range(len(names))]
    _note(fig)
    fig.tight_layout(rect=(0, 0.03, 1, 1))
    draw_frames = frames - 12

    def update(k):
        n = int(len(t) * min(1.0, (k + 1) / draw_frames))
        line.set_data(t[:n], trace[:n])
        if k < draw_frames:
            title.set_text("listening to the charger" + "." * (k % 4))
        else:
            title.set_text(f"actual site: {truth}")
            for b, p, tx, i in zip(bar, probs, txt, range(len(names))):
                b.set_width(p)
                b.set_color(ORANGE if names[i] == truth else BLUE)
                tx.set_position((p + 0.02, i)); tx.set_text(f"{p:.0%}")
        return [line, title, *bar, *txt]

    FuncAnimation(fig, update, frames=frames).save(path, writer=PillowWriter(fps=6))
    plt.close(fig)
