"""Pipeline step handlers. Each takes a job, does one thing, and records its result on the video."""
from __future__ import annotations

import os
import tempfile
from typing import Callable

import psycopg

from . import ffmpeg
from .queue import Job
from .storage import Storage

Handler = Callable[[psycopg.Connection, Storage, Job], None]


def _video(conn: psycopg.Connection, video_id: str) -> tuple[str, str]:
    row = conn.execute("SELECT workspace_id, source_key FROM videos WHERE id = %s", (video_id,)).fetchone()
    if row is None:
        raise LookupError(f"video {video_id} not found")
    return str(row[0]), row[1]


def _set(conn: psycopg.Connection, video_id: str, **fields: object) -> None:
    cols = ", ".join(f"{k} = %({k})s" for k in fields)
    conn.execute(f"UPDATE videos SET {cols}, updated_at = now() WHERE id = %(id)s", {**fields, "id": video_id})
    conn.commit()


def probe(conn: psycopg.Connection, storage: Storage, job: Job) -> None:
    video_id = job.payload["videoId"]
    _, source_key = _video(conn, video_id)
    result = ffmpeg.probe(storage.presigned_get(source_key))
    _set(conn, video_id, duration_seconds=result.duration_seconds, width=result.width, height=result.height)


def extract_audio(conn: psycopg.Connection, storage: Storage, job: Job) -> None:
    video_id = job.payload["videoId"]
    workspace_id, source_key = _video(conn, video_id)
    key = f"audio/{workspace_id}/{video_id}.ogg"
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "audio.ogg")
        ffmpeg.extract_audio(storage.presigned_get(source_key), out)
        storage.upload(out, key, "audio/ogg")
    _set(conn, video_id, audio_key=key)


def make_preview(conn: psycopg.Connection, storage: Storage, job: Job) -> None:
    video_id = job.payload["videoId"]
    workspace_id, source_key = _video(conn, video_id)
    key = f"previews/{workspace_id}/{video_id}.mp4"
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "preview.mp4")
        ffmpeg.make_preview(storage.presigned_get(source_key), out)
        storage.upload(out, key, "video/mp4")
    _set(conn, video_id, preview_key=key)


HANDLERS: dict[str, Handler] = {
    "video.probe": probe,
    "video.extract_audio": extract_audio,
    "video.make_preview": make_preview,
}


def settle_video(conn: psycopg.Connection, video_id: str) -> None:
    """Mark the video ready once every job for it has succeeded, or failed if any job gave up."""
    conn.execute(
        """
        UPDATE videos v
           SET status = CASE WHEN s.failed > 0 THEN 'failed'::video_status ELSE 'ready'::video_status END,
               error = CASE WHEN s.failed > 0 THEN 'A processing step failed' ELSE NULL END,
               updated_at = now()
          FROM (SELECT count(*) FILTER (WHERE status = 'failed') AS failed,
                       count(*) FILTER (WHERE status IN ('queued', 'running')) AS open
                  FROM jobs WHERE video_id = %(id)s) s
         WHERE v.id = %(id)s AND v.status = 'processing' AND (s.failed > 0 OR s.open = 0)
        """,
        {"id": video_id},
    )
    conn.commit()
