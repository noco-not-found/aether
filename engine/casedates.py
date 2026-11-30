"""Fuzzy dates for the Case Board: "early March 1998", "Q3 2019", "1990s", "between 2001 and 2003"...

A parsed date is a span on one axis: t0 (inclusive) .. t1 (exclusive), in days since 1970-01-01
(negative before 1970, fractions are times of day), plus how precise it is. Every computation on
the board (ordering, overlaps, gaps, the pattern tools) uses the span, so an uncertain date stays
uncertain instead of being pinned to a made-up day.

Slash dates are read day-first (12/03/1998 = 12 March), as written in India and most of the world.
"""
from __future__ import annotations

import calendar
import re
from datetime import date

EPOCH = date(1970, 1, 1).toordinal()
MONTHS = {m.lower(): i for i, m in enumerate(calendar.month_name) if m} | \
         {m.lower(): i for i, m in enumerate(calendar.month_abbr) if m} | {"sept": 9}
_MON = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
SEASONS = {"spring": (3, 3), "summer": (6, 3), "autumn": (9, 3), "fall": (9, 3), "winter": (12, 3)}   # northern
PRECISIONS = ("time", "day", "month", "season", "quarter", "year", "decade", "range", "circa")


class DateError(ValueError):
    pass


def day(y: int, m: int, d: int) -> float:
    try:
        return float(date(y, m, d).toordinal() - EPOCH)
    except ValueError as e:
        raise DateError(f"there is no {d} {calendar.month_name[m]} {y}") from e


def month_span(y: int, m: int, n: int = 1) -> tuple[float, float]:
    """n months starting at month m of year y (rolls over into next years)."""
    m2 = m - 1 + n
    return day(y, m, 1), day(y + m2 // 12, m2 % 12 + 1, 1)


def to_text(t: float) -> str:
    """A day number back to 2019-03-12 (for reports and tests)."""
    return date.fromordinal(int(t // 1) + EPOCH).isoformat()


def _year(s: str) -> int:
    y = int(s.replace("'", ""))
    if len(s.replace("'", "")) == 2:                   # '98 -> 1998, '07 -> 2007
        y += 1900 if y >= 30 else 2000
    if not 1 <= y <= 9999:
        raise DateError(f"year {y} is out of range")
    return y


def _part(t0: float, t1: float, which: str) -> tuple[float, float]:
    """early / mid / late: the first, middle or last third of a span."""
    third = (t1 - t0) / 3
    return {"early": (t0, t0 + third), "mid": (t0 + third, t1 - third), "late": (t1 - third, t1)}[which]


# one date, most specific patterns first. Each returns (t0, t1, precision)
_SINGLE: list[tuple[re.Pattern, callable]] = []


def _rule(pattern: str):
    def deco(fn):
        _SINGLE.append((re.compile(r"^\s*" + pattern + r"\s*$", re.I), fn))
        return fn
    return deco


def _time(t: float, hh: str | None, mm: str | None, ampm: str | None) -> tuple[float, float, str]:
    if hh is None:
        return t, t + 1, "day"
    h, mi = int(hh), int(mm or 0)
    if ampm:
        h = h % 12 + (12 if ampm.lower() == "pm" else 0)
    if not (0 <= h < 24 and 0 <= mi < 60):
        raise DateError("that time of day doesn't exist")
    s = t + (h * 60 + mi) / 1440
    return s, s + 1 / 1440, "time"


_T = r"(?:[ ,t]+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?)?"


@_rule(r"(\d{4})-(\d{1,2})-(\d{1,2})" + r"(?:[ t](\d{1,2}):(\d{2}))?")
def _iso(m):
    return _time(day(int(m[1]), int(m[2]), int(m[3])), m[4], m[5], None)


@_rule(r"(\d{1,2})(?:st|nd|rd|th)?(?:\s+of)?\s+(" + _MON + r")\.?,?\s+('?\d{2,4})" + _T)
def _dmy(m):
    return _time(day(_year(m[3]), MONTHS[m[2].lower()[:3]], int(m[1])), m[4], m[5], m[6])


@_rule(r"(" + _MON + r")\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+('?\d{2,4})" + _T)
def _mdy(m):
    return _time(day(_year(m[3]), MONTHS[m[1].lower()[:3]], int(m[2])), m[4], m[5], m[6])


@_rule(r"(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})" + _T)
def _slash(m):                                          # day first
    return _time(day(_year(m[3]), int(m[2]), int(m[1])), m[4], m[5], m[6])


@_rule(r"(\d{4})-(\d{1,2})")
def _iso_month(m):
    return (*month_span(int(m[1]), int(m[2])), "month")


@_rule(r"(" + _MON + r")\.?,?\s+('?\d{2,4})")
def _month(m):
    return (*month_span(_year(m[2]), MONTHS[m[1].lower()[:3]]), "month")


@_rule(r"(?:q([1-4])\s*,?\s*('?\d{2,4})|('?\d{2,4})\s*q([1-4]))")
def _quarter(m):
    q, y = (m[1], m[2]) if m[1] else (m[4], m[3])
    return (*month_span(_year(y), 3 * int(q) - 2, 3), "quarter")


@_rule(r"(spring|summer|autumn|fall|winter)\s+(?:of\s+)?('?\d{2,4})")
def _season(m):
    start, n = SEASONS[m[1].lower()]
    y = _year(m[2])
    return (*month_span(y, start, n), "season")


@_rule(r"(?:the\s+)?(\d{3})0'?s|(?:the\s+)?'(\d)0s")
def _decade(m):
    y = int(m[1]) * 10 if m[1] else _year(m[2] + "0")
    return day(y, 1, 1), day(y + 10, 1, 1), "decade"


@_rule(r"(?:the\s+)?(\d)0s")
def _short_decade(m):
    y = _year(m[1] + "0")
    return day(y, 1, 1), day(y + 10, 1, 1), "decade"


@_rule(r"(\d{3,4})")
def _year_only(m):
    y = _year(m[1])
    return day(y, 1, 1), day(y + 1, 1, 1), "year"


@_rule(r"(\d{1,2})\s*[-–]\s*(\d{1,2})\s+(" + _MON + r")\.?,?\s+('?\d{2,4})")
def _day_range(m):                                      # 3-7 March 2019
    y, mo = _year(m[4]), MONTHS[m[3].lower()[:3]]
    a, b = day(y, mo, int(m[1])), day(y, mo, int(m[2]))
    return min(a, b), max(a, b) + 1, "range"


@_rule(r"(" + _MON + r")\.?\s+(\d{1,2})\s*[-–]\s*(\d{1,2}),?\s+('?\d{2,4})")
def _day_range_us(m):                                   # March 3-7, 2019
    y, mo = _year(m[4]), MONTHS[m[1].lower()[:3]]
    a, b = day(y, mo, int(m[2])), day(y, mo, int(m[3]))
    return min(a, b), max(a, b) + 1, "range"


def _single(text: str) -> tuple[float, float, str]:
    for rx, fn in _SINGLE:
        m = rx.match(text)
        if m:
            return fn(m)
    raise DateError(f"couldn't read “{text.strip()}” as a date")


_CIRCA = re.compile(r"^\s*(?:c\.|ca\.|circa|around|about|approx(?:imately)?\.?|~)\s*", re.I)
_PART = re.compile(r"^\s*(early|mid|late)[\s-]+", re.I)
_RANGE = re.compile(r"^\s*(?:between|from)?\s*(.+?)\s+(?:and|to|until|till|through|[-–—])\s+(.+?)\s*$", re.I)


def parse(text: str) -> dict:
    """Read a fuzzy date. Returns {t0, t1, precision, when} or raises DateError with a readable message."""
    raw = re.sub(r"\s+", " ", (text or "").strip())
    if not raw:
        raise DateError("a date is needed")
    s = raw.rstrip(".")
    circa = bool(_CIRCA.match(s))
    if circa:
        s = _CIRCA.sub("", s)

    try:
        t0, t1, prec = _with_part(s)
    except DateError as single_error:
        m = _RANGE.match(s)
        if not m:
            raise single_error
        left, right = _share_year(m[1], m[2])
        a0, a1, _ = _with_part(left)
        b0, b1, _ = _with_part(right)
        if b1 <= a0:
            raise DateError("a range must end after it starts") from None
        t0, t1, prec = a0, b1, "range"

    if circa:                                           # widen by about one unit of the given precision
        pad = max((t1 - t0) * 0.5, 3.0)
        t0, t1, prec = t0 - pad, t1 + pad, "circa"
    return {"t0": t0, "t1": t1, "precision": prec, "when": raw}


def _with_part(s: str) -> tuple[float, float, str]:
    m = _PART.match(s)
    if not m:
        return _single(s)
    t0, t1, prec = _single(s[m.end():])
    if prec in ("time", "day"):
        raise DateError("early/mid/late needs a month, year or decade")
    a, b = _part(t0, t1, m[1].lower())
    return a, b, "range"


_HAS_YEAR = re.compile(r"\d{3,4}|'\d\d")


def _share_year(a: str, b: str) -> tuple[str, str]:
    """"March to May 2019" and "May 2019 to July": the half without a year borrows the other's."""
    ya, yb = _HAS_YEAR.search(a), _HAS_YEAR.search(b)
    if ya and not yb:
        b = f"{b} {re.findall(r'(\d{4})', a)[-1]}" if re.search(r"\d{4}", a) else b
    elif yb and not ya:
        a = f"{a} {re.findall(r'(\d{4})', b)[-1]}" if re.search(r"\d{4}", b) else a
    return a, b


def contains_date(a: str) -> bool:
    try:
        parse(a)
        return True
    except DateError:
        return False


# ----------------------------------------------------------------------------------- extraction
# Dates as they appear inside running text. Bare years only after a word that makes them a date
# ("in 1998", "since 2004"), otherwise every number would look like a year.
_FIND = re.compile(
    r"(?:early|mid|late)[\s-]+\d{4}\b(?!s)"
    r"|(?:(?:early|mid|late)[\s-]+)?(?:"
    r"\d{4}-\d{1,2}-\d{1,2}"
    r"|\d{1,2}(?:st|nd|rd|th)?\s*[-–]\s*\d{1,2}\s+" + _MON + r"\.?,?\s+\d{4}"
    r"|\d{1,2}(?:st|nd|rd|th)?(?:\s+of)?\s+" + _MON + r"\.?,?\s+\d{4}"
    r"|" + _MON + r"\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}"
    r"|\d{1,2}/\d{1,2}/\d{4}"
    r"|" + _MON + r"\.?,?\s+\d{4}"
    r"|q[1-4]\s+\d{4}"
    r"|(?:spring|summer|autumn|fall|winter)\s+(?:of\s+)?\d{4}"
    r"|(?:the\s+)?\d{3}0s"
    r"|\b(?:in|since|during|by|until|from|of|year)\s\d{4}\b"
    r")",
    re.I,
)
_LEAD = re.compile(r"^(?:in|since|during|by|until|from|of|year)\s+", re.I)   # "in 1998" -> "1998"


def find_dates(text: str, limit: int = 40) -> list[dict]:
    """Proposals for events, one per date mentioned: the date as written, its sentence, and the parse.
    Nothing is linked to anything: these are only offered for you to edit, accept or throw away."""
    text = text or ""
    out, seen = [], set()
    for m in _FIND.finditer(text):
        expr = _LEAD.sub("", m.group(0).strip())
        try:
            p = parse(expr)
        except DateError:
            continue
        # the sentence around it, as a starting title / note
        dot, nl = text.rfind(". ", 0, m.start()), text.rfind("\n", 0, m.start())
        start = max(dot + 2 if dot != -1 else 0, nl + 1 if nl != -1 else 0)
        ends = [e for e in (text.find(". ", m.end()), text.find("\n", m.end())) if e != -1]
        end = min(ends) + 1 if ends else len(text)
        sentence = re.sub(r"\s+", " ", text[start:end]).strip()
        key = (expr.lower(), sentence.lower())
        if key in seen:
            continue
        seen.add(key)
        title = sentence if len(sentence) <= 120 else sentence[:117].rsplit(" ", 1)[0] + "…"
        out.append({"when": expr, "title": title, "context": sentence[:600], "at": m.start(), **p})
        if len(out) >= limit:
            break
    return out
