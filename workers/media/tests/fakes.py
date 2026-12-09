"""Stand-ins for Sarvam and Claude so the whole pipeline runs in tests without keys or network."""
from spinoffly_media.ai import Version
from spinoffly_media.ffmpeg import probe
from spinoffly_media.ranking import Candidate
from spinoffly_media.transcribe import Word


class FakeTranscriber:
    """One word every 0.5 s; every 8th word ends a sentence."""

    def __init__(self) -> None:
        self.calls: list[tuple[int, str]] = []

    def transcribe(self, files, language):
        self.calls.append((len(files), language))
        out = []
        for f in files:
            duration = probe(f).duration_seconds
            words, t, n = [], 0.0, 0
            while t + 0.4 < duration:
                n += 1
                words.append(Word(f"word{n}." if n % 8 == 0 else f"word{n}", round(t, 3), round(t + 0.4, 3)))
                t += 0.5
            out.append(words)
        return out


class FakeWriter:
    def __init__(self) -> None:
        self.version_calls: list[tuple[int, str]] = []
        self._tokens = (0, 0)

    def take_usage(self) -> tuple[int, int]:
        # Every call "uses" 2,000 tokens in and 800 out, so cost recording can be checked.
        used, self._tokens = self._tokens, (0, 0)
        return used

    def find_candidates(self, segments, language):
        self._tokens = (self._tokens[0] + 2000, self._tokens[1] + 800)
        # Three non-overlapping windows of 5 segments (~20 s each), plus one too short to keep.
        return [
            Candidate(0, 4, "Kya aapko pata hai?", 80, ["Question opener"], "question", "brand pricing"),
            Candidate(5, 9, "The invoice story", 70, ["Story with tension"], "story", "payments"),
            Candidate(10, 14, "Five apps I use", 75, ["List"], "list", "tools"),
            Candidate(15, 15, "Too short", 99, ["x"], "other", "x"),
        ]

    def write_versions(self, clips, language, voice_samples):
        self.version_calls.append((len(clips), language))
        self._tokens = (self._tokens[0] + 2000, self._tokens[1] + 800)
        return [[Version(p, f"hook {i} {p}", f"caption {i} {p} in {language}") for p in ("instagram", "youtube", "linkedin", "x")]
                for i, _ in enumerate(clips)]
