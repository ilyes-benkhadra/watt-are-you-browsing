import numpy as np

from wattspy import sim
from wattspy.features import extract
from wattspy.model import cross_validate, train
from wattspy.serial_io import resample


def test_trace_shape_and_range():
    c = sim.Conditions()
    t, x = sim.simulate("wikipedia", c, np.random.default_rng(0))
    assert len(t) == len(x) == int(c.fs * c.duration)
    assert 100 < x.mean() < 1500


def test_profiles_are_deterministic():
    a = sim.make_profile("example", 0.5, 2.0, 0.5, 4)
    b = sim.make_profile("example", 0.5, 2.0, 0.5, 4)
    assert a.wave_times == b.wave_times


def test_features_are_rate_independent_in_size():
    x500 = sim.simulate("google", sim.Conditions(fs=500), np.random.default_rng(0))[1]
    x50 = sim.simulate("google", sim.Conditions(fs=50), np.random.default_rng(0))[1]
    assert extract(x500, 500).shape == extract(x50, 50).shape


def test_attack_beats_chance_and_buffer_defense_works():
    sites = ["wikipedia", "youtube", "netflix", "github"]
    X, y = sim.make_dataset(sites, 15, sim.Conditions(fs=100), seed=0)
    top1, *_ = cross_validate(X, y, 100, 12.0, folds=3)
    assert top1 > 0.6                       # chance = 25 %
    X, y = sim.make_dataset(sites, 15, sim.Conditions(fs=100, defense="buffer"), seed=0)
    top1_def, *_ = cross_validate(X, y, 100, 12.0, folds=3)
    assert top1_def < top1


def test_model_guess_and_resample():
    X, y = sim.make_dataset(["google", "twitch"], 6, sim.Conditions(fs=50), seed=0)
    spy = train(X, y, 50, 12.0)
    assert spy.guess(X[0], 2)[0][0] in {"google", "twitch"}
    t = np.sort(np.random.default_rng(0).uniform(0, 12, 400))
    assert len(resample(t, np.ones_like(t), 50, 12.0)) == 600
