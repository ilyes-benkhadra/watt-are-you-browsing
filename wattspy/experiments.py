"""Reproduce every number and figure of the README:  python -m wattspy experiments"""
from __future__ import annotations

import json
import os

import numpy as np

from . import plots, sim
from .model import cross_validate, train

OUT = "docs"
N_MAIN = 60     # traces per site for the headline result
N_SWEEP = 30    # traces per site for each point of the sweeps


def _acc(cond, n=N_SWEEP, seed=1):
    X, y = sim.make_dataset(None, n, cond, seed=seed)
    return cross_validate(X, y, cond.fs, cond.duration)


def run():
    os.makedirs(OUT, exist_ok=True)
    chance = 1 / len(sim.SITES)
    results = {}

    # 1. what the traces look like
    rng = np.random.default_rng(7)
    c = sim.Conditions()
    ex = {s: sim.simulate(s, c, rng)[1] for s in ["wikipedia", "youtube", "netflix", "lemonde"]}
    plots.example_traces(ex, c.fs, f"{OUT}/traces.png")

    # 2. headline result: 20 sites, full battery, WiFi, 500 Hz
    X, y = sim.make_dataset(None, N_MAIN, c, seed=0)
    top1, top3, pred, classes = cross_validate(X, y, c.fs, c.duration)
    results["baseline"] = {"top1": top1, "top3": top3, "n_traces": len(y), "n_sites": len(classes)}
    plots.confusion(y, pred, classes, f"{OUT}/confusion.png", f"top-1 = {top1:.0%}, top-3 = {top3:.0%}")
    print(f"baseline: top-1 {top1:.1%}  top-3 {top3:.1%}")

    # 3. live-demo GIF on a fresh visit the model never saw
    spy = train(X, y, c.fs, c.duration)
    demo = sim.simulate("netflix", c, np.random.default_rng(2026))[1]
    plots.demo_gif(demo, c.fs, "netflix", spy.guess(demo, 5), f"{OUT}/demo.gif")

    # 4. how fast must the sensor be?
    rates = [10, 25, 50, 100, 250, 500]
    accs = [_acc(sim.Conditions(fs=f))[0] for f in rates]
    results["sampling_rate"] = dict(zip(map(str, rates), accs))
    plots.sweep(rates, accs, "sensor sampling rate (Hz, log scale)",
                "Faster sensor, better guess", f"{OUT}/sampling_rate.png", chance, xlog=True)
    print("sampling rate:", results["sampling_rate"])

    # 5. battery level: charging current masks the signal
    levels = [0.5, 0.8, 0.9, 0.95, 1.0]
    accs = [_acc(sim.Conditions(battery=b))[0] for b in levels]
    results["battery"] = dict(zip(map(str, levels), accs))
    plots.sweep(levels, accs, "phone battery level when plugged in",
                "A full battery leaks the most", f"{OUT}/battery.png", chance,
                xticklabels=[f"{b:.0%}" for b in levels])
    print("battery:", results["battery"])

    # 6. countermeasures
    scen = [("No defense (WiFi)", sim.Conditions()),
            ("No defense (4G, radio tail)", sim.Conditions(network="lte")),
            ("Random power noise", sim.Conditions(defense="noise")),
            ("Constant-draw battery buffer", sim.Conditions(defense="buffer")),
            ("Charging at 50 %", sim.Conditions(battery=0.5))]
    accs = [_acc(cond)[0] for _, cond in scen]
    results["defenses"] = {n: a for (n, _), a in zip(scen, accs)}
    plots.bars([n for n, _ in scen], accs, "What actually stops the attack?",
               f"{OUT}/defenses.png", chance)
    print("defenses:", results["defenses"])

    with open(f"{OUT}/results.json", "w") as f:
        json.dump(results, f, indent=2)
    print(f"figures + results.json -> {OUT}/")
