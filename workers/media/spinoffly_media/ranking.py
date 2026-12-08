"""Turns raw AI candidates into the ranked clips a creator sees.

Pure functions: no I/O, easy to test. The creator profile is learned from their own
approve/skip history, so the ranking drifts toward what *this* creator keeps.
"""
from __future__ import annotations

from dataclasses import dataclass, field

from .transcribe import Segment

MIN_SECONDS = 15.0
MAX_SECONDS = 75.0
KEEP = 9
MAX_OVERLAP = 0.2
FORMATS = ("question", "story", "list", "opinion", "educational", "other")


@dataclass
class Candidate:
    start_segment: int
    end_segment: int
    title: str
    hook_score: int
    reasons: list[str]
    format: str
    topic: str


@dataclass
class RankedClip:
    title: str
    start: float
    end: float
    score: int
    reasons: list[str]
    format: str
    topic: str
    profile_note: str | None = field(default=None)


def to_window(c: Candidate, segments: list[Segment]) -> tuple[float, float] | None:
    """Snap a candidate to sentence boundaries; reject windows outside 15–75 s."""
    if not (0 <= c.start_segment <= c.end_segment < len(segments)):
        return None
    start, end = segments[c.start_segment].start, segments[c.end_segment].end
    if not (MIN_SECONDS <= end - start <= MAX_SECONDS):
        return None
    return round(max(0.0, start - 0.15), 3), round(end + 0.25, 3)  # small breathing room


def format_adjustments(history: dict[str, tuple[int, int]]) -> dict[str, float]:
    """Per-format score shift from (approved, skipped) counts, smoothed so a few clicks don't swing it.

    rate = (approved + 2) / (approved + skipped + 4)   -> 0.5 with no history
    shift = (rate - 0.5) * 40                           -> roughly -20 … +20 points
    """
    out: dict[str, float] = {}
    for fmt, (approved, skipped) in history.items():
        rate = (approved + 2) / (approved + skipped + 4)
        out[fmt] = (rate - 0.5) * 40
    return out


def rank(candidates: list[Candidate], segments: list[Segment], history: dict[str, tuple[int, int]]) -> list[RankedClip]:
    shifts = format_adjustments(history)
    scored: list[RankedClip] = []
    for c in candidates:
        window = to_window(c, segments)
        if window is None:
            continue
        fmt = c.format if c.format in FORMATS else "other"
        shift = shifts.get(fmt, 0.0)
        note = None
        if shift <= -6:
            note = f"{fmt.capitalize()} clips have been skipped often by you"
        elif shift >= 6:
            note = f"You usually keep {fmt} clips"
        reasons = ([note] if note else []) + [r for r in c.reasons if r][:3]
        score = int(max(0, min(100, round(c.hook_score + shift))))
        scored.append(RankedClip(c.title.strip()[:120], window[0], window[1], score, reasons, fmt, c.topic[:60], note))

    scored.sort(key=lambda r: r.score, reverse=True)
    kept: list[RankedClip] = []
    for clip in scored:
        if all(_overlap(clip, k) <= MAX_OVERLAP for k in kept):
            kept.append(clip)
        if len(kept) == KEEP:
            break
    return kept


def _overlap(a: RankedClip, b: RankedClip) -> float:
    inter = max(0.0, min(a.end, b.end) - max(a.start, b.start))
    return inter / min(a.end - a.start, b.end - b.start)
