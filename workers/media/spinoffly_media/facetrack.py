"""Speaker tracking for the 9:16 crop.

Samples 2 frames a second at low resolution, finds the largest face, smooths the path, and turns it into
a few steady camera positions with hard cuts between them (how a human editor reframes talking heads;
a slow pan looks robotic). No face found -> centre crop.
"""
from __future__ import annotations

import statistics
import subprocess
from dataclasses import dataclass

SAMPLE_FPS = 2
SAMPLE_WIDTH = 640
MOVE_THRESHOLD = 0.12  # fraction of source width the speaker must move before we cut
HOLD_SAMPLES = 2  # ...and stay there this many samples (1 s)
MIN_SHOT_SECONDS = 1.5


@dataclass(frozen=True)
class Shot:
    start: float  # seconds from clip start
    x: int  # crop left edge in source pixels


def crop_box(src_w: int, src_h: int) -> tuple[int, int, int]:
    """Largest 9:16 box that fits the source: (width, height, top). Even numbers for the encoder."""
    if src_w * 16 >= src_h * 9:  # landscape or square: full height
        cw, ch = int(src_h * 9 / 16) // 2 * 2, src_h // 2 * 2
    else:  # taller than 9:16: full width
        cw, ch = src_w // 2 * 2, int(src_w * 16 / 9) // 2 * 2
    return cw, ch, (src_h - ch) // 2 // 2 * 2


def sample_face_centres(source: str, start: float, duration: float, src_w: int, src_h: int) -> list[float | None]:
    """Normalised (0–1) horizontal face centre for each sample, or None where no face was found."""
    import cv2
    import numpy as np

    h = int(round(SAMPLE_WIDTH * src_h / src_w / 2)) * 2
    proc = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-ss", f"{start:.3f}", "-t", f"{duration:.3f}", "-i", source,
         "-vf", f"fps={SAMPLE_FPS},scale={SAMPLE_WIDTH}:{h},format=gray", "-f", "rawvideo", "-"],
        capture_output=True, timeout=600,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"frame sampling failed: {proc.stderr.decode(errors='replace')[-500:]}")
    frame_bytes = SAMPLE_WIDTH * h
    frames = np.frombuffer(proc.stdout, dtype=np.uint8)
    n = len(frames) // frame_bytes
    cascade = cv2.CascadeClassifier(cv2.data.haarcascades + "haarcascade_frontalface_default.xml")
    out: list[float | None] = []
    for i in range(n):
        img = frames[i * frame_bytes:(i + 1) * frame_bytes].reshape(h, SAMPLE_WIDTH)
        faces = cascade.detectMultiScale(img, scaleFactor=1.05, minNeighbors=4, minSize=(20, 20))
        if len(faces) == 0:
            out.append(None)
            continue
        x, _, w, _ = max(faces, key=lambda f: f[2] * f[3])  # largest face = closest speaker
        out.append((x + w / 2) / SAMPLE_WIDTH)
    return out


def plan_shots(centres: list[float | None], src_w: int, src_h: int) -> list[Shot]:
    cw, _, _ = crop_box(src_w, src_h)
    centre_x = (src_w - cw) // 2 // 2 * 2
    if cw >= src_w or not any(c is not None for c in centres):
        return [Shot(0.0, centre_x)]

    # Fill gaps with the last known position (first known for leading gaps), then median-smooth.
    first = next(c for c in centres if c is not None)
    filled, last = [], first
    for c in centres:
        last = c if c is not None else last
        filled.append(last)
    smooth = [statistics.median(filled[max(0, i - 2):i + 3]) for i in range(len(filled))]

    def to_x(c: float) -> int:
        return int(max(0, min(src_w - cw, c * src_w - cw / 2))) // 2 * 2

    shots = [Shot(0.0, to_x(smooth[0]))]
    pending = 0
    for i, c in enumerate(smooth):
        if abs(c * src_w - (shots[-1].x + cw / 2)) > MOVE_THRESHOLD * src_w:
            pending += 1
        else:
            pending = 0
        t = (i - HOLD_SAMPLES + 1) / SAMPLE_FPS
        if pending >= HOLD_SAMPLES and t - shots[-1].start >= MIN_SHOT_SECONDS:
            shots.append(Shot(round(t, 2), to_x(c)))
            pending = 0
    return shots


def crop_x_expression(shots: list[Shot]) -> str:
    """FFmpeg expression for the crop's x: a step function of time over the shots."""
    expr = str(shots[-1].x)
    for prev, nxt in zip(reversed(shots[:-1]), reversed(shots[1:])):
        expr = f"if(lt(t,{nxt.start}),{prev.x},{expr})"
    return expr


def crop_position(source: str, start: float, duration: float, src_w: int, src_h: int) -> float:
    """Where to place a 9:16 crop to frame the speaker over a short window: 0 = left edge, 1 = right edge."""
    cw, _, _ = crop_box(src_w, src_h)
    if cw >= src_w:
        return 0.5
    shots = plan_shots(sample_face_centres(source, start, duration, src_w, src_h), src_w, src_h)
    return round(shots[0].x / (src_w - cw), 3)
