"""Claude calls: find candidate moments in a transcript, and write platform-native captions.

Both use forced tool calls so the reply is always structured JSON that matches a schema.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol

from .ranking import FORMATS, Candidate
from .transcribe import Segment

LANGUAGE_NAMES = {
    "english": "English",
    "hinglish": "Hinglish (Hindi in Roman script mixed with English, as Indian creators write on Instagram)",
    "hindi": "Hindi in Devanagari script",
    "tamil": "Tamil in Tamil script",
    "tanglish": "Tanglish (Tamil in Roman script mixed with English, as Tamil creators write on Instagram)",
}
# Platforms that get their own caption. Facebook Reels and TikTok reuse the Instagram caption.
PLATFORMS = ("instagram", "youtube", "linkedin", "x")


@dataclass
class Version:
    platform: str
    hook: str
    caption: str


class ClipWriter(Protocol):
    def find_candidates(self, segments: list[Segment], language: str) -> list[Candidate]: ...
    def write_versions(self, clips: list[dict[str, str]], language: str, voice_samples: list[str]) -> list[list[Version]]: ...


FIND_TOOL = {
    "name": "report_candidates",
    "description": "Report the best short-clip moments found in the transcript.",
    "input_schema": {
        "type": "object",
        "properties": {
            "candidates": {
                "type": "array",
                "maxItems": 30,
                "items": {
                    "type": "object",
                    "properties": {
                        "start_segment": {"type": "integer"},
                        "end_segment": {"type": "integer"},
                        "title": {"type": "string", "description": "The clip's strongest line, in the speaker's own words"},
                        "hook_score": {"type": "integer", "minimum": 0, "maximum": 100},
                        "reasons": {"type": "array", "items": {"type": "string"}, "maxItems": 3},
                        "format": {"type": "string", "enum": list(FORMATS)},
                        "topic": {"type": "string", "description": "2-4 word topic, e.g. 'brand deal pricing'"},
                    },
                    "required": ["start_segment", "end_segment", "title", "hook_score", "reasons", "format", "topic"],
                },
            }
        },
        "required": ["candidates"],
    },
}

FIND_SYSTEM = """You are a short-form video producer for Indian creators. From a long video's transcript you pick
moments that work as standalone 20–60 second vertical clips (YouTube Shorts, Instagram Reels).

A good clip: opens with a hook in the first 3 seconds (a question, a bold claim, a surprising number, a story's
tension), makes sense without the rest of the video, and ends on a payoff. Avoid intros, sponsor reads,
"like and subscribe", and moments that refer to things shown earlier.

Segments are numbered. A clip spans whole segments from start_segment to end_segment inclusive and must last
20–60 seconds. Propose 15–30 candidates, best first. hook_score is how strongly the first 3 seconds stop a scroll.
Reasons are short phrases a creator understands, e.g. "Question opener", "Concrete number in first line"."""

VERSIONS_TOOL = {
    "name": "report_versions",
    "description": "Report the per-platform hook and caption for every clip, in input order.",
    "input_schema": {
        "type": "object",
        "properties": {
            "clips": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "versions": {
                            "type": "array",
                            "items": {
                                "type": "object",
                                "properties": {
                                    "platform": {"type": "string", "enum": list(PLATFORMS)},
                                    "hook": {"type": "string", "description": "On-screen opening line, max 8 words"},
                                    "caption": {"type": "string", "description": "Post caption"},
                                },
                                "required": ["platform", "hook", "caption"],
                            },
                        }
                    },
                    "required": ["versions"],
                },
            }
        },
        "required": ["clips"],
    },
}

VERSIONS_SYSTEM = """You write posts for an Indian creator, in their voice. For each clip write one version per
platform: instagram (Reels: punchy, 1–2 lines, up to 3 relevant hashtags at the end), youtube (Shorts title-style
caption, under 90 characters, no hashtags), linkedin (2–4 short lines, professional, a takeaway, no hashtags),
x (one line that makes people stop scrolling, under 240 characters including at most 1 hashtag).
The hook is the on-screen text for the first 3 seconds, max 8 words. Never invent facts that are not in the clip."""


def format_segments(segments: list[Segment]) -> str:
    return "\n".join(f"[{i}] ({s.start:.1f}-{s.end:.1f}s) {s.text}" for i, s in enumerate(segments))


class ClaudeClipWriter:
    def __init__(self, api_key: str, find_model: str, caption_model: str) -> None:
        import anthropic  # lazy: tests use a fake writer

        import threading

        self._client = anthropic.Anthropic(api_key=api_key, max_retries=4, timeout=180)
        self._find_model = find_model
        self._caption_model = caption_model
        # Token counts per worker thread, read by the step that made the call to record its cost.
        self._local = threading.local()

    def take_usage(self) -> tuple[int, int]:
        """Input and output tokens used by this thread since the last call."""
        used = getattr(self._local, "usage", (0, 0))
        self._local.usage = (0, 0)
        return used

    def _tool_call(self, model: str, system: str, tool: dict[str, Any], prompt: str, max_tokens: int) -> dict[str, Any]:
        msg = self._client.messages.create(
            model=model,
            max_tokens=max_tokens,
            system=system,
            tools=[tool],
            tool_choice={"type": "tool", "name": tool["name"]},
            messages=[{"role": "user", "content": prompt}],
        )
        before = getattr(self._local, "usage", (0, 0))
        self._local.usage = (before[0] + msg.usage.input_tokens, before[1] + msg.usage.output_tokens)
        for block in msg.content:
            if block.type == "tool_use":
                return block.input  # type: ignore[return-value]
        raise RuntimeError("Claude did not return structured output")

    def find_candidates(self, segments: list[Segment], language: str) -> list[Candidate]:
        prompt = f"Spoken language: {LANGUAGE_NAMES.get(language, language)}.\n\nTranscript:\n{format_segments(segments)}"
        data = self._tool_call(self._find_model, FIND_SYSTEM, FIND_TOOL, prompt, 8000)
        return [
            Candidate(int(c["start_segment"]), int(c["end_segment"]), str(c["title"]), int(c["hook_score"]),
                      [str(r) for r in c.get("reasons", [])], str(c["format"]), str(c.get("topic", "")))
            for c in data.get("candidates", [])
        ]

    def write_versions(self, clips: list[dict[str, str]], language: str, voice_samples: list[str]) -> list[list[Version]]:
        voice = "\n".join(f"- {s}" for s in voice_samples[:5]) or "(none provided)"
        listing = "\n\n".join(f"Clip {i + 1}: \"{c['title']}\"\nTranscript: {c['text']}" for i, c in enumerate(clips))
        prompt = (f"Write in {LANGUAGE_NAMES.get(language, language)}.\n\nThe creator's past captions (match this voice):\n"
                  f"{voice}\n\n{listing}")
        data = self._tool_call(self._caption_model, VERSIONS_SYSTEM, VERSIONS_TOOL, prompt, 6000)
        out: list[list[Version]] = []
        for item in data.get("clips", [])[: len(clips)]:
            out.append([Version(v["platform"], v["hook"].strip(), v["caption"].strip())
                        for v in item.get("versions", []) if v.get("platform") in PLATFORMS])
        if len(out) != len(clips):
            raise RuntimeError(f"expected versions for {len(clips)} clips, got {len(out)}")
        return out
