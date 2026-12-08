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


def segment_audio(source: str, pattern: str, seconds: int) -> None:
    """Split audio into fixed-length pieces without re-encoding (fast, lossless)."""
    _run([
        "ffmpeg", "-nostdin", "-v", "error", "-y", "-i", source,
        "-f", "segment", "-segment_time", str(seconds), "-reset_timestamps", "1", "-c", "copy", pattern,
    ])


def frame_webp(source: str, at_seconds: float, dest: str, width: int = 480, crop_position: float = 0.5) -> None:
    """One frame as a small 9:16 WebP thumbnail, framed on the speaker (crop_position 0 = left, 1 = right).
    Seeking before -i reads only the bytes needed for that frame."""
    cw, ch = "min(iw,ih*9/16)", "min(ih,iw*16/9)"
    crop = f"crop='{cw}':'{ch}':'(iw-{cw})*{crop_position:.3f}':'(ih-{ch})/2'"
    _run([
        "ffmpeg", "-nostdin", "-v", "error", "-y", "-ss", f"{at_seconds:.3f}", "-i", source,
        "-frames:v", "1", "-vf", f"{crop},scale={width}:-2", "-c:v", "libwebp", "-quality", "72", dest,
    ])


def _filter_path(path: str) -> str:
    """Escape a file path for use inside an FFmpeg filter argument."""
    return path.replace("\\", "/").replace(":", "\\:").replace("'", "\\'")


def render_vertical(
    source: str, start: float, duration: float, crop_w: int, crop_h: int, crop_y: int, crop_x_expr: str,
    ass_path: str, fonts_dir: str, dest: str, has_audio: bool = True,
) -> None:
    """Final 1080x1920 clip: speaker-following crop, burned-in captions, loudness evened to -14 LUFS.
    -ss before -i seeks by keyframe then decodes only the clip's seconds."""
    vf = (
        f"crop=w={crop_w}:h={crop_h}:x='{crop_x_expr}':y={crop_y},"
        "scale=1080:1920:flags=lanczos,setsar=1,"
        f"subtitles=filename='{_filter_path(ass_path)}':fontsdir='{_filter_path(fonts_dir)}'"
    )
    args = ["ffmpeg", "-nostdin", "-v", "error", "-y", "-ss", f"{start:.3f}", "-t", f"{duration:.3f}", "-i", source,
            "-vf", vf, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
            "-r", "30"]
    if has_audio:
        args += ["-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-c:a", "aac", "-b:a", "160k", "-ar", "48000"]
    else:
        args += ["-an"]
    _run(args + ["-movflags", "+faststart", dest])


def make_preview(source: str, dest: str) -> None:
    """480p H.264 copy for instant in-browser clip previews; faststart so playback begins immediately."""
    _run([
        "ffmpeg", "-nostdin", "-v", "error", "-y", "-i", source,
        "-vf", "scale=-2:'min(480,ih)'",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "28", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "96k", "-ac", "2",
        "-movflags", "+faststart", dest,
    ])
