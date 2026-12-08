"""FFmpeg wrappers. Inputs may be local paths or presigned HTTPS URLs: FFmpeg streams
from the URL and seeks with range requests, so workers never download whole source files."""
from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass

TIMEOUT_SECONDS = 60 * 60


class FFmpegError(RuntimeError):
    pass


@dataclass(frozen=True)
class ProbeResult:
    duration_seconds: float
    width: int | None
    height: int | None
    has_audio: bool


def _run(args: list[str]) -> str:
    proc = subprocess.run(args, capture_output=True, text=True, timeout=TIMEOUT_SECONDS)
    if proc.returncode != 0:
        raise FFmpegError(f"{args[0]} exited {proc.returncode}: {proc.stderr.strip()[-2000:]}")
    return proc.stdout


def probe(source: str) -> ProbeResult:
    out = _run(["ffprobe", "-v", "error", "-print_format", "json", "-show_format", "-show_streams", source])
    data = json.loads(out)
    streams = data.get("streams", [])
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    duration = float(data.get("format", {}).get("duration") or (video or {}).get("duration") or 0)
    if duration <= 0:
        raise FFmpegError("could not read video duration")
    return ProbeResult(
        duration_seconds=round(duration, 3),
        width=int(video["width"]) if video and video.get("width") else None,
        height=int(video["height"]) if video and video.get("height") else None,
        has_audio=any(s.get("codec_type") == "audio" for s in streams),
    )


def extract_audio(source: str, dest: str) -> None:
    """16 kHz mono Opus: what speech-to-text needs, about 15 MB per hour."""
    _run([
        "ffmpeg", "-nostdin", "-v", "error", "-y", "-i", source,
        "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libopus", "-b:a", "32k", dest,
    ])


def make_preview(source: str, dest: str) -> None:
    """480p H.264 copy for instant in-browser clip previews; faststart so playback begins immediately."""
    _run([
        "ffmpeg", "-nostdin", "-v", "error", "-y", "-i", source,
        "-vf", "scale=-2:'min(480,ih)'",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "96k", "-ac", "2",
        "-movflags", "+faststart", dest,
    ])
