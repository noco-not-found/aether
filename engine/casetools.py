"""Pattern tools for the Case Board. They only run when asked, on events you pick, and they never link
anything: they measure. Each event is an interval [t0, t1) in days; gaps are measured between midpoints.

- window:      events overlapping a time window around one event
- lag:         gaps between two groups of events (A -> the nearest B)
- coincidence: how often randomly shuffled dates produce a pattern at least as tight as yours
- cycles:      whether events bunch at the same point of a repeating period (Rayleigh test)
"""
from __future__ import annotations

import math

import numpy as np

YEAR = 365.2425
PERIODS = {"week": 7.0, "month": YEAR / 12, "quarter": YEAR / 4, "year": YEAR}
MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
               "November", "December"]


def mid(e: dict) -> float:
    return (e["t0"] + e["t1"]) / 2


def window(events: list[dict], center: dict, days: float) -> list[int]:
    """Ids of events whose span overlaps [center.t0 - days, center.t1 + days], the center excluded."""
    lo, hi = center["t0"] - days, center["t1"] + days
    return [e["id"] for e in events if e["id"] != center["id"] and e["t0"] < hi and e["t1"] > lo]


def _gaps(a: np.ndarray, b_sorted: np.ndarray, direction: str) -> np.ndarray:
    """For every A time, the gap to the nearest B in the given direction (inf when there is none)."""
    if not len(b_sorted):
        return np.full(len(a), np.inf)
    i = np.searchsorted(b_sorted, a, side="left")
    after = np.where(i < len(b_sorted), b_sorted[np.minimum(i, len(b_sorted) - 1)] - a, np.inf)
    j = np.searchsorted(b_sorted, a, side="right") - 1
    before = np.where(j >= 0, a - b_sorted[np.maximum(j, 0)], np.inf)
    if direction == "after":
        return after
    if direction == "before":
        return before
    return np.minimum(after, before)


def lag(A: list[dict], B: list[dict], direction: str = "after") -> dict:
    """How long after (or before) each A event the nearest B event happens."""
    a = np.array([mid(e) for e in A], float)
    b = np.sort(np.array([mid(e) for e in B if e["id"] not in {x["id"] for x in A}], float))
    g = _gaps(a, b, direction)
    pairs = [{"a": A[k]["id"], "gap_days": round(float(g[k]), 2)} for k in range(len(A)) if np.isfinite(g[k])]
    finite = g[np.isfinite(g)]
    out = {"direction": direction, "pairs": pairs, "count": int(len(finite)), "unmatched": int(len(g) - len(finite))}
    if len(finite):
        q1, med, q3 = np.percentile(finite, [25, 50, 75])
        hi = float(finite.max())
        edges = np.linspace(0, hi if hi > 0 else 1, min(20, max(5, len(finite))) + 1)
        counts, edges = np.histogram(finite, bins=edges)
        out.update(median=round(float(med), 2), q1=round(float(q1), 2), q3=round(float(q3), 2),
                   histogram={"edges": [round(float(x), 2) for x in edges], "counts": counts.tolist()})
    return out


def _null_counts(a: np.ndarray, nb: int, lo: float, hi: float, w: float, direction: str, shuffles: int,
                 seed: int) -> np.ndarray:
    """For each shuffle (B's dates drawn uniformly over [lo, hi]): how many A have a B within w.
    Turned around so it vectorises: every fake B date covers a range of the (sorted, small) A array, found
    with one searchsorted for all shuffles of a chunk; B sorted makes the ranges monotone, so the A events
    covered are the ranges' lengths minus their overlap with the one before. Same random draws, in the same
    order, as one rng.uniform call per shuffle."""
    rng = np.random.default_rng(seed)
    a = np.sort(a)
    # an A at time x counts when some B lies in: after [x, x+w], before [x-w, x], either [x-w, x+w];
    # so a B at time y covers the A in: after [y-w, y], before [y, y+w], either [y-w, y+w]
    dl, dr = {"after": (w, 0.0), "before": (0.0, w)}.get(direction, (w, w))
    out = np.empty(shuffles, int)
    chunk = max(1, min(shuffles, 2_000_000 // max(1, nb)))
    for s0 in range(0, shuffles, chunk):
        n = min(chunk, shuffles - s0)
        fake = np.sort(rng.uniform(lo, hi, (n, nb)), axis=1)
        i = np.searchsorted(a, fake - dl, side="left")
        j = np.searchsorted(a, fake + dr, side="right")
        prev = np.concatenate([np.zeros((n, 1), j.dtype), j[:, :-1]], axis=1)
        out[s0:s0 + n] = np.maximum(0, j - np.maximum(i, prev)).sum(axis=1)
    return out


def coincidence(A: list[dict], B: list[dict], within_days: float, direction: str = "after",
                shuffles: int = 1000, seed: int = 0) -> dict:
    """Observed: how many A events have a B event within `within_days` (in the direction).
    Chance: the same count when B's dates are scattered uniformly over the period the events cover,
    repeated `shuffles` times. p = share of shuffles at least as tight as what you found."""
    a = np.array([mid(e) for e in A], float)
    a_ids = {x["id"] for x in A}
    b = np.array([mid(e) for e in B if e["id"] not in a_ids], float)
    if len(a) < 2 or len(b) < 1:
        raise ValueError("needs at least 2 events in the first group and 1 in the second")
    lo = float(min(a.min(), b.min()))
    hi = float(max(a.max(), b.max()))
    if hi - lo <= within_days:
        raise ValueError("the events span less time than the window: everything is 'close' by definition")
    observed = int((_gaps(a, np.sort(b), direction) <= within_days).sum())
    null = _null_counts(a, len(b), lo, hi, within_days, direction, shuffles, seed)
    p = (1 + int((null >= observed).sum())) / (1 + shuffles)
    return {
        "observed": observed, "of": int(len(a)), "within_days": within_days, "direction": direction,
        "chance_mean": round(float(null.mean()), 2), "chance_p95": int(np.percentile(null, 95)),
        "p": round(p, 4), "shuffles": shuffles,
        "distribution": np.bincount(null, minlength=len(a) + 1).tolist(),
        "verdict": _verdict(p),
    }


def _verdict(p: float) -> str:
    if p < 0.01:
        return "Hard to explain by chance (fewer than 1 in 100 shuffles did as well)."
    if p < 0.05:
        return "Unlikely to be chance alone, but not by much (under 1 in 20 shuffles did as well)."
    if p < 0.2:
        return "Weak: random dates match this often enough that it may be a coincidence."
    return "Chance produces this regularly: by timing alone, this looks like coincidence."


def _rayleigh_p(n: int, R: float) -> float:
    z = n * R * R
    p = math.exp(-z) * (1 + (2 * z - z * z) / (4 * n) - (24 * z - 132 * z ** 2 + 76 * z ** 3 - 9 * z ** 4) / (288 * n * n))
    return float(min(1.0, max(0.0, p)))


def cycles(events: list[dict], periods: dict[str, float] | None = None) -> dict:
    """For each period: do the events fall at the same point of the cycle more than chance would say?
    R = 1 means all at the same phase, 0 means spread evenly. Testing several periods at once makes a
    lucky hit likelier, so each p is also given corrected for that (Bonferroni)."""
    t = np.array([mid(e) for e in events], float)
    n = len(t)
    if n < 3:
        raise ValueError("needs at least 3 events")
    periods = periods or PERIODS
    rows = []
    for name, P in periods.items():
        ph = 2 * np.pi * np.mod(t, P) / P
        C, S = np.cos(ph).mean(), np.sin(ph).mean()
        R = float(math.hypot(C, S))
        peak = float(np.mod(math.atan2(S, C), 2 * np.pi) / (2 * np.pi) * P)       # days into the cycle
        p = _rayleigh_p(n, R)
        rows.append({"period": name, "days": round(P, 3), "strength": round(R, 3), "p": round(p, 4),
                     "p_corrected": round(min(1.0, p * len(periods)), 4), "peak": _describe_peak(name, P, peak),
                     "verdict": _verdict(min(1.0, p * len(periods)))})
    # events a year apart also line up every quarter, month...: among equally strong, the longest period first
    rows.sort(key=lambda r: (round(r["p"], 3), -r["days"]))
    return {"n": n, "periods": rows}


def _describe_peak(name: str, P: float, peak: float) -> str:
    if name == "year":                                  # day 0 = 1 January 1970, a year starts on 1 Jan
        m = int(peak / (YEAR / 12)) % 12
        return f"around {MONTH_NAMES[m]}"
    if name == "week":                                  # 1 January 1970 was a Thursday
        return "around " + ["Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday"][int(peak) % 7]
    if name == "month":
        return f"around day {int(peak) + 1} of the month"
    if name == "quarter":
        return f"around day {int(peak) + 1} of the quarter"
    return f"around day {peak:.0f} of each {P:g}-day cycle"
