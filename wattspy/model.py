"""Train / evaluate / save the website classifier."""
from __future__ import annotations

import pickle
from dataclasses import dataclass

import numpy as np
from sklearn.ensemble import ExtraTreesClassifier
from sklearn.model_selection import StratifiedKFold

from .features import extract, extract_many


@dataclass
class Spy:
    clf: ExtraTreesClassifier
    fs: float
    duration: float

    def predict_proba(self, trace):
        f = extract(trace, self.fs, self.duration)[None]
        return dict(zip(self.clf.classes_, self.clf.predict_proba(f)[0]))

    def guess(self, trace, k=3):
        p = self.predict_proba(trace)
        return sorted(p.items(), key=lambda kv: -kv[1])[:k]

    def save(self, path):
        with open(path, "wb") as f:
            pickle.dump(self, f)

    @staticmethod
    def load(path) -> "Spy":
        # only load models you trained yourself: pickle runs code on load
        with open(path, "rb") as f:
            return pickle.load(f)


def new_classifier(seed=0):
    return ExtraTreesClassifier(n_estimators=400, n_jobs=-1, random_state=seed)


def train(X, y, fs, duration=12.0, seed=0) -> Spy:
    return Spy(new_classifier(seed).fit(extract_many(X, fs, duration), y), fs, duration)


def cross_validate(X, y, fs, duration=12.0, folds=5, seed=0):
    """Return top-1, top-3 accuracy and the out-of-fold predictions."""
    F = extract_many(X, fs, duration)
    classes = np.unique(y)
    proba = np.zeros((len(y), len(classes)))
    for tr, te in StratifiedKFold(folds, shuffle=True, random_state=seed).split(F, y):
        clf = new_classifier(seed).fit(F[tr], y[tr])
        proba[te] = clf.predict_proba(F[te])
    order = np.argsort(-proba, axis=1)
    truth = np.searchsorted(classes, y)
    top1 = (order[:, 0] == truth).mean()
    top3 = (order[:, :3] == truth[:, None]).any(axis=1).mean()
    return top1, top3, classes[order[:, 0]], classes
