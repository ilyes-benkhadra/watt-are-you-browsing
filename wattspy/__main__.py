"""Command line: python -m wattspy <command> ...  (see README)"""
from __future__ import annotations

import argparse
import glob
import os
import sys

import numpy as np

from . import sim
from .model import Spy, cross_validate, train


def _conditions(a):
    return sim.Conditions(fs=a.fs, network=a.network, battery=a.battery, defense=a.defense)


def _add_cond_args(p):
    p.add_argument("--fs", type=float, default=500.0, help="sampling rate (Hz)")
    p.add_argument("--network", choices=["wifi", "lte"], default="wifi")
    p.add_argument("--battery", type=float, default=1.0, help="state of charge 0..1")
    p.add_argument("--defense", choices=["none", "noise", "buffer"], default="none")


def _load(paths):
    X, y, fs, dur = [], [], None, None
    for path in paths:
        d = np.load(path)
        X.append(d["X"]); y.append(d["y"])
        fs, dur = float(d["fs"]), float(d["duration"])
    return np.concatenate(X), np.concatenate(y), fs, dur


def cmd_simulate(a):
    c = _conditions(a)
    X, y = sim.make_dataset(a.sites, a.per_site, c, seed=a.seed)
    os.makedirs(os.path.dirname(a.out) or ".", exist_ok=True)
    np.savez_compressed(a.out, X=X, y=y, fs=c.fs, duration=c.duration)
    print(f"{len(y)} traces ({len(set(y))} sites x {a.per_site}) -> {a.out}")


def cmd_train(a):
    X, y, fs, dur = _load(a.data)
    top1, top3, pred, classes = cross_validate(X, y, fs, dur)
    print(f"5-fold cross-validation on {len(y)} traces, {len(classes)} sites "
          f"(chance = {1/len(classes):.1%}):")
    print(f"  top-1 accuracy: {top1:.1%}\n  top-3 accuracy: {top3:.1%}")
    if a.confusion:
        from .plots import confusion
        confusion(y, pred, classes, a.confusion, f"top-1 = {top1:.1%}")
        print(f"  confusion matrix -> {a.confusion}")
    train(X, y, fs, dur).save(a.model)
    print(f"model -> {a.model}")


def cmd_guess(a):
    spy = Spy.load(a.model)
    if a.npz:
        d = np.load(a.npz)
        trace = d["X"][a.index]
        truth = str(d["y"][a.index])
    else:
        c = sim.Conditions(fs=spy.fs, duration=spy.duration, network=a.network,
                           battery=a.battery, defense=a.defense)
        trace = sim.simulate(a.site, c, np.random.default_rng(a.seed))[1]
        truth = a.site
    print(f"actual site: {truth}")
    for site, p in spy.guess(trace, 5):
        print(f"  {site:<15}{'#' * int(p * 40):<40} {p:.0%}")


def cmd_capture(a):
    from .serial_io import open_port, read_samples, resample
    ser = open_port(a.port, a.baud)
    out = os.path.join(a.out, f"{a.label}.npz")
    X = list(np.load(out)["X"]) if os.path.exists(out) else []
    print(f"Recording {a.n} visits of '{a.label}' ({len(X)} already in {out}).")
    print("For each visit: close the tab, wait for the phone to be idle, then press Enter "
          "and immediately open the site on the phone.")
    for i in range(a.n):
        input(f"[{i + 1}/{a.n}] Enter = start recording ")
        t, x, real_fs = read_samples(ser, a.duration)
        X.append(resample(t, x, a.fs, a.duration))
        print(f"   {len(t)} samples, ~{real_fs:.0f} Hz, mean {x.mean():.0f} mA")
        os.makedirs(a.out, exist_ok=True)
        np.savez_compressed(out, X=np.stack(X), y=np.array([a.label] * len(X)),
                            fs=a.fs, duration=a.duration)


def cmd_live(a):
    from .serial_io import open_port, read_samples, resample
    spy = Spy.load(a.model)
    ser = open_port(a.port, a.baud)
    while True:
        input("Enter = start listening, then open a site on the phone (Ctrl-C to quit) ")
        t, x, _ = read_samples(ser, spy.duration)
        for site, p in spy.guess(resample(t, x, spy.fs, spy.duration), 3):
            print(f"  {site:<15}{'#' * int(p * 40):<40} {p:.0%}")


def main(argv=None):
    ap = argparse.ArgumentParser(prog="wattspy", description=__doc__)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("simulate", help="generate a synthetic dataset")
    _add_cond_args(p)
    p.add_argument("--per-site", type=int, default=60)
    p.add_argument("--sites", nargs="*", default=None, help=f"default: all {len(sim.SITES)}")
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--out", default="data/sim.npz")
    p.set_defaults(func=cmd_simulate)

    p = sub.add_parser("train", help="cross-validate then train on one or more .npz datasets")
    p.add_argument("data", nargs="+", help="npz files (globs ok)")
    p.add_argument("--model", default="data/model.pkl")
    p.add_argument("--confusion", default=None, help="save a confusion matrix PNG here")
    p.set_defaults(func=cmd_train)

    p = sub.add_parser("guess", help="guess the site of one simulated visit (or a trace from an npz)")
    _add_cond_args(p)
    p.add_argument("--model", default="data/model.pkl")
    p.add_argument("--site", default="youtube", choices=list(sim.SITES))
    p.add_argument("--seed", type=int, default=None)
    p.add_argument("--npz", default=None)
    p.add_argument("--index", type=int, default=0)
    p.set_defaults(func=cmd_guess)

    for name, fn, hlp in [("capture", cmd_capture, "record labelled traces from the INA219 board"),
                          ("live", cmd_live, "real-time guessing with the INA219 board")]:
        p = sub.add_parser(name, help=hlp)
        p.add_argument("--port", required=True, help="e.g. /dev/ttyUSB0 or COM3")
        p.add_argument("--baud", type=int, default=500000)
        p.set_defaults(func=fn)
        if name == "capture":
            p.add_argument("--label", required=True)
            p.add_argument("--n", type=int, default=30)
            p.add_argument("--fs", type=float, default=500.0)
            p.add_argument("--duration", type=float, default=12.0)
            p.add_argument("--out", default="data/real")
        else:
            p.add_argument("--model", default="data/model.pkl")

    sub.add_parser("experiments", help="regenerate every figure of the README").set_defaults(
        func=lambda a: __import__("wattspy.experiments", fromlist=["run"]).run())

    a = ap.parse_args(argv)
    if getattr(a, "data", None):
        a.data = [f for pat in a.data for f in sorted(glob.glob(pat))] or sys.exit("no data file")
    a.func(a)


if __name__ == "__main__":
    main()
