"""Speech to text with word-level timestamps.

Audio is split into ~10-minute chunks that are sent as files of one Sarvam batch job, so they
are transcribed in parallel; word times are then shifted by each chunk's offset and stitched.
"""
from __future__ import annotations

import glob
import json
import os
import re
from dataclasses import dataclass
from typing import Protocol

from . import ffmpeg

CHUNK_SECONDS = 600

# Workspace language -> (Sarvam language code, Sarvam mode).
# Hinglish and Tanglish use `translit` (everything in Roman script), which is how those creators
# write captions; burned-in captions come straight from these words. Hindi and Tamil keep native script.
LANGUAGE_MODES: dict[str, tuple[str, str]] = {
    "english": ("en-IN", "transcribe"),
    "hindi": ("hi-IN", "transcribe"),
    "hinglish": ("hi-IN", "translit"),
    "tamil": ("ta-IN", "transcribe"),
    "tanglish": ("ta-IN", "translit"),
}


@dataclass(frozen=True)
class Word:
    text: str
    start: float
    end: float


@dataclass(frozen=True)
class Segment:
    start: float
    end: float
    text: str


class Transcriber(Protocol):
    def transcribe(self, files: list[str], language: str) -> list[list[Word]]:
        """Return the words of each file, in file order, with times relative to that file."""
        ...


class SarvamTranscriber:
    def __init__(self, api_key: str, model: str = "saaras:v4", timeout_seconds: int = 1800) -> None:
        from sarvamai import SarvamAI  # imported lazily so tests do not need credentials

        self._client = SarvamAI(api_subscription_key=api_key)
        self._model = model
        self._timeout = timeout_seconds

    def transcribe(self, files: list[str], language: str) -> list[list[Word]]:
        code, mode = LANGUAGE_MODES.get(language, LANGUAGE_MODES["hinglish"])
        job = self._client.speech_to_text_job.create_job(
            model=self._model,
            mode=mode,
            language_code=code,
            timestamp_granularity="word",
            input_audio_codec="ogg",
        )
        job.upload_files(files, timeout=300)
        job.start()
        job.wait_until_complete(poll_interval=3, timeout=self._timeout)
        if job.is_failed():
            raise RuntimeError(f"Sarvam job failed: {job.get_status()}")
        out_dir = os.path.join(os.path.dirname(files[0]), "sarvam-out")
        job.download_outputs(out_dir)
        return [_read_words(os.path.join(out_dir, f"{os.path.basename(f)}.json")) for f in files]


def _read_words(path: str) -> list[Word]:
    with open(path, encoding="utf-8") as fh:
        data = json.load(fh)
    words = []
    for w in data.get("words") or []:
        if w.get("start") is None or w.get("end") is None or not str(w.get("text", "")).strip():
            continue  # words Sarvam could not time are skipped
        words.append(Word(str(w["text"]).strip(), float(w["start"]), float(w["end"])))
    return words


def split_audio(audio_path: str, out_dir: str) -> list[tuple[str, float]]:
    """Split into ~10-minute chunks without re-encoding. Returns (path, offset_seconds) pairs."""
    pattern = os.path.join(out_dir, "chunk_%03d.ogg")
    ffmpeg.segment_audio(audio_path, pattern, CHUNK_SECONDS)
    chunks, offset = [], 0.0
    for path in sorted(glob.glob(os.path.join(out_dir, "chunk_*.ogg"))):
        chunks.append((path, offset))
        offset += ffmpeg.probe(path).duration_seconds
    return chunks


def stitch(per_chunk: list[list[Word]], offsets: list[float]) -> list[Word]:
    out: list[Word] = []
    for words, offset in zip(per_chunk, offsets, strict=True):
        out.extend(Word(w.text, round(w.start + offset, 3), round(w.end + offset, 3)) for w in words)
    return out


_SENTENCE_END = re.compile(r"[.?!।]$")


def to_segments(words: list[Word], max_gap: float = 0.8, max_len: float = 20.0) -> list[Segment]:
    """Group words into sentence-like segments: split on end punctuation, long pauses, or length."""
    segments: list[Segment] = []
    current: list[Word] = []
    for w in words:
        if current and (w.start - current[-1].end > max_gap or w.end - current[0].start > max_len):
            segments.append(_seg(current))
            current = []
        current.append(w)
        if _SENTENCE_END.search(w.text):
            segments.append(_seg(current))
            current = []
    if current:
        segments.append(_seg(current))
    return segments


def _seg(words: list[Word]) -> Segment:
    return Segment(words[0].start, words[-1].end, " ".join(w.text for w in words))
