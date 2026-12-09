"""Pipeline step handlers. Each takes a job, does one thing, records the result, and may queue follow-ups.

Flow:  upload ─┬─ video.probe
               ├─ video.make_preview
               └─ video.extract_audio ─▶ video.transcribe ─▶ video.find_clips ─▶ clip.write_versions
"""
from __future__ import annotations

import json
import math
import os
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Any, Callable

import psycopg

from . import ffmpeg, ranking, transcribe
from .ai import ClipWriter
from .queue import Job
from .storage import Storage
from .transcribe import Segment, Transcriber

FollowUps = list[tuple[str, dict[str, Any]]]


@dataclass
class Context:
    storage: Storage
    transcriber: Transcriber | None = None
    writer: ClipWriter | None = None
    thumb_workers: int = 4
    publisher: Any = None  # publish.Publisher
    secrets: Any = None  # publish.Secrets
    media_public_base_url: str | None = None
    extra: dict[str, Any] = field(default_factory=dict)

    def need_transcriber(self) -> Transcriber:
        if self.transcriber is None:
            raise RuntimeError("SARVAM_API_KEY is not configured")
        return self.transcriber

    def need_writer(self) -> ClipWriter:
        if self.writer is None:
            raise RuntimeError("ANTHROPIC_API_KEY is not configured")
        return self.writer


Handler = Callable[[psycopg.Connection, Context, Job], "FollowUps | None"]


# ---------- helpers ----------

def _video(conn: psycopg.Connection, video_id: str) -> dict[str, Any]:
    row = conn.execute(
        """SELECT v.workspace_id, v.source_key, v.audio_key, coalesce(v.language, w.default_language), w.voice_samples
             FROM videos v JOIN workspaces w ON w.id = v.workspace_id WHERE v.id = %s""",
        (video_id,),
    ).fetchone()
    if row is None:
        raise LookupError(f"video {video_id} not found")
    return {"workspace_id": str(row[0]), "source_key": row[1], "audio_key": row[2], "language": row[3],
            "voice_samples": list(row[4] or [])}


def _set(conn: psycopg.Connection, video_id: str, **fields: object) -> None:
    cols = ", ".join(f"{k} = %({k})s" for k in fields)
    conn.execute(f"UPDATE videos SET {cols}, updated_at = now() WHERE id = %(id)s", {**fields, "id": video_id})
    conn.commit()


def _segments(conn: psycopg.Connection, video_id: str) -> list[Segment]:
    row = conn.execute("SELECT segments FROM transcripts WHERE video_id = %s", (video_id,)).fetchone()
    if row is None:
        raise LookupError(f"no transcript for video {video_id}")
    return [Segment(float(s["start"]), float(s["end"]), s["text"]) for s in row[0]]


# ---------- upload steps ----------

def probe(conn: psycopg.Connection, ctx: Context, job: Job) -> FollowUps | None:
    video_id = job.payload["videoId"]
    v = _video(conn, video_id)
    result = ffmpeg.probe(ctx.storage.presigned_get(v["source_key"]))
    _set(conn, video_id, duration_seconds=result.duration_seconds, width=result.width, height=result.height)
    return None


def extract_audio(conn: psycopg.Connection, ctx: Context, job: Job) -> FollowUps | None:
    video_id = job.payload["videoId"]
    v = _video(conn, video_id)
    key = f"audio/{v['workspace_id']}/{video_id}.ogg"
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "audio.ogg")
        ffmpeg.extract_audio(ctx.storage.presigned_get(v["source_key"]), out)
        ctx.storage.upload(out, key, "audio/ogg")
    _set(conn, video_id, audio_key=key)
    return [("video.transcribe", {"videoId": video_id})]


def make_preview(conn: psycopg.Connection, ctx: Context, job: Job) -> FollowUps | None:
    video_id = job.payload["videoId"]
    v = _video(conn, video_id)
    key = f"previews/{v['workspace_id']}/{video_id}.mp4"
    with tempfile.TemporaryDirectory() as tmp:
        out = os.path.join(tmp, "preview.mp4")
        ffmpeg.make_preview(ctx.storage.presigned_get(v["source_key"]), out)
        ctx.storage.upload(out, key, "video/mp4")
    _set(conn, video_id, preview_key=key)
    return None


# ---------- Phase 2: transcription, clip finding, captions ----------

def transcribe_video(conn: psycopg.Connection, ctx: Context, job: Job) -> FollowUps | None:
    from . import usage
    from .queue import Defer, Permanent

    video_id = job.payload["videoId"]
    v = _video(conn, video_id)
    if not v["audio_key"]:
        raise LookupError("audio not extracted yet")
    # Check the plan with the real length (probe runs alongside audio extraction) before paying for STT.
    probed = conn.execute("SELECT width IS NOT NULL, duration_seconds, status FROM videos WHERE id = %s", (video_id,)).fetchone()
    if probed[2] == "failed":
        return None
    if not probed[0]:
        raise Defer(3, "Waiting for the video's length")
    reason = usage.refusal(conn, video_id, float(probed[1] or 0))
    if reason:
        conn.execute("UPDATE videos SET error = %s, updated_at = now() WHERE id = %s", (reason, video_id))
        conn.commit()
        raise Permanent(reason)
    with tempfile.TemporaryDirectory() as tmp:
        chunks = transcribe.split_audio(ctx.storage.presigned_get(v["audio_key"]), tmp)
        per_chunk = ctx.need_transcriber().transcribe([p for p, _ in chunks], v["language"])
    # Sarvam bills by audio minute: record it now, even if the transcript turns out empty.
    usage.record(conn, v["workspace_id"], "stt", math.ceil(float(probed[1] or 0) / 60 * usage.STT_PAISE_PER_MINUTE),
                 video_id=video_id, detail={"seconds": float(probed[1] or 0)})
    conn.commit()
    words = transcribe.stitch(per_chunk, [o for _, o in chunks])
    if not words:
        raise ValueError("no speech found in this video")
    segments = transcribe.to_segments(words)

    words_key = f"transcripts/{v['workspace_id']}/{video_id}.json"
    payload = json.dumps([{"t": w.text, "s": w.start, "e": w.end} for w in words], ensure_ascii=False).encode()
    ctx.storage.upload_bytes(payload, words_key, "application/json")
    conn.execute(
        """INSERT INTO transcripts (video_id, language, words_key, segments)
           VALUES (%(v)s, %(l)s, %(k)s, %(s)s::jsonb)
           ON CONFLICT (video_id) DO UPDATE SET language = EXCLUDED.language,
                 words_key = EXCLUDED.words_key, segments = EXCLUDED.segments""",
        {"v": video_id, "l": v["language"], "k": words_key,
         "s": json.dumps([{"start": s.start, "end": s.end, "text": s.text} for s in segments], ensure_ascii=False)},
    )
    conn.commit()
    _set(conn, video_id, language=v["language"])
    return [("video.find_clips", {"videoId": video_id})]


def _format_history(conn: psycopg.Connection, workspace_id: str) -> dict[str, tuple[int, int]]:
    rows = conn.execute(
        """SELECT c.format,
                  count(*) FILTER (WHERE fe.kind = 'approve'),
                  count(*) FILTER (WHERE fe.kind = 'skip')
             FROM feedback_events fe JOIN clips c ON c.id = fe.clip_id
            WHERE fe.workspace_id = %s AND c.format IS NOT NULL
            GROUP BY c.format""",
        (workspace_id,),
    ).fetchall()
    return {r[0]: (int(r[1]), int(r[2])) for r in rows}


def find_clips(conn: psycopg.Connection, ctx: Context, job: Job) -> FollowUps | None:
    video_id = job.payload["videoId"]
    v = _video(conn, video_id)
    segments = _segments(conn, video_id)
    candidates = ctx.need_writer().find_candidates(segments, v["language"])
    _record_ai(conn, ctx, v["workspace_id"], video_id, "find_clips")
    ranked = ranking.rank(candidates, segments, _format_history(conn, v["workspace_id"]))
    if not ranked:
        raise ValueError("no usable clip moments found")

    # Idempotent on retry: replace this video's untouched suggestions.
    conn.execute("DELETE FROM clips WHERE video_id = %s AND status = 'suggested'", (video_id,))
    ids = []
    for clip in ranked:
        row = conn.execute(
            """INSERT INTO clips (video_id, title, start_seconds, end_seconds, score, reasons, format, topic)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s) RETURNING id""",
            (video_id, clip.title, clip.start, clip.end, clip.score, clip.reasons, clip.format, clip.topic),
        ).fetchone()
        ids.append(str(row[0]))
    conn.commit()

    from . import facetrack

    source = ctx.storage.presigned_get(v["source_key"])
    dims = conn.execute("SELECT width, height FROM videos WHERE id = %s", (video_id,)).fetchone()
    src_w, src_h = (dims[0], dims[1]) if dims and dims[0] else (lambda i: (i.width or 1920, i.height or 1080))(ffmpeg.probe(source))

    def thumb(args: tuple[str, ranking.RankedClip]) -> tuple[str, str, float]:
        clip_id, clip = args
        key = f"thumbnails/{v['workspace_id']}/{clip_id}.webp"
        # Frame on the speaker over the clip's first 3 seconds, like the final render will.
        try:
            position = facetrack.crop_position(source, clip.start, min(3.0, clip.end - clip.start), src_w, src_h)
        except Exception:  # noqa: BLE001 - framing is a nicety; fall back to centre
            position = 0.5
        with tempfile.TemporaryDirectory() as tmp:
            out = os.path.join(tmp, "t.webp")
            ffmpeg.frame_webp(source, min(clip.start + 1.0, clip.end), out, crop_position=position)
            ctx.storage.upload(out, key, "image/webp")
        return clip_id, key, position

    with ThreadPoolExecutor(max_workers=ctx.thumb_workers) as pool:
        for clip_id, key, position in pool.map(thumb, zip(ids, ranked)):
            conn.execute("UPDATE clips SET thumbnail_key = %s, crop_position = %s WHERE id = %s", (key, position, clip_id))
    conn.commit()
    return [("clip.write_versions", {"videoId": video_id, "language": v["language"]})]


def _record_ai(conn: psycopg.Connection, ctx: Context, workspace_id: str, video_id: str, what: str) -> None:
    """Record what the Claude calls this thread just made cost, from the token counts Claude reports."""
    from . import usage

    take = getattr(ctx.writer, "take_usage", None)
    if take is None:
        return
    tokens_in, tokens_out = take()
    usage.record(conn, workspace_id, "ai", usage.ai_paise(tokens_in, tokens_out), video_id=video_id,
                 detail={"step": what, "input_tokens": tokens_in, "output_tokens": tokens_out})
    conn.commit()


def write_versions(conn: psycopg.Connection, ctx: Context, job: Job) -> FollowUps | None:
    """Captions for every clip of a video (after ranking) or for chosen clips (a language asked for later)."""
    language = job.payload["language"]
    video_id = job.payload.get("videoId")
    clip_ids = job.payload.get("clipIds")
    if clip_ids:
        rows = conn.execute(
            "SELECT id, video_id, title, start_seconds, end_seconds FROM clips WHERE id = ANY(%s::uuid[])",
            (clip_ids,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT id, video_id, title, start_seconds, end_seconds FROM clips WHERE video_id = %s ORDER BY score DESC",
            (video_id,),
        ).fetchall()
    have = {str(r[0]) for r in conn.execute(
        "SELECT DISTINCT clip_id FROM clip_versions WHERE language = %s AND clip_id = ANY(%s::uuid[])",
        (language, [r[0] for r in rows]),
    ).fetchall()}
    todo = [r for r in rows if str(r[0]) not in have]
    if not todo:
        return None

    vid = str(todo[0][1])
    v = _video(conn, vid)
    if clip_ids:  # a language asked for later: a new paid step, so check the plan first
        from . import usage
        from .queue import Permanent

        reason = usage.budget_refusal(conn, v["workspace_id"], usage.ESTIMATE_PER_LANGUAGE)
        if reason:
            raise Permanent(reason)
    segments = _segments(conn, vid)
    clips = [{"title": r[2], "text": " ".join(s.text for s in segments
                                               if s.start >= float(r[3]) - 0.5 and s.end <= float(r[4]) + 0.5)}
             for r in todo]
    versions = ctx.need_writer().write_versions(clips, language, v["voice_samples"])
    _record_ai(conn, ctx, v["workspace_id"], vid, f"captions:{language}")
    for row, per_clip in zip(todo, versions, strict=True):
        for ver in per_clip:
            conn.execute(
                """INSERT INTO clip_versions (clip_id, platform, language, hook, caption)
                   VALUES (%s, %s, %s, %s, %s)
                   ON CONFLICT (clip_id, platform, language)
                   DO UPDATE SET hook = EXCLUDED.hook, caption = EXCLUDED.caption, updated_at = now()""",
                (row[0], ver.platform, language, ver.hook, ver.caption),
            )
    conn.commit()
    return None


# ---------- Phase 3: final render ----------

FONTS_DIR = os.path.join(os.path.dirname(__file__), "fonts")


def render_clip(conn: psycopg.Connection, ctx: Context, job: Job) -> FollowUps | None:
    """1080x1920 MP4 of one clip, using the creator's latest edits (trim, caption style, hook, follow speaker)."""
    from . import captions, facetrack

    clip_id = job.payload["clipId"]
    row = conn.execute(
        """SELECT c.video_id, c.start_seconds, c.end_seconds, c.edit, v.workspace_id, v.source_key,
                  v.width, v.height, coalesce(v.language, w.default_language), t.words_key
             FROM clips c JOIN videos v ON v.id = c.video_id JOIN workspaces w ON w.id = v.workspace_id
             LEFT JOIN transcripts t ON t.video_id = v.id
            WHERE c.id = %s""",
        (clip_id,),
    ).fetchone()
    if row is None:
        raise LookupError(f"clip {clip_id} not found")
    video_id, start, end, edit, workspace_id, source_key, src_w, src_h, language, words_key = row
    start, end, edit = float(start), float(end), edit or {}
    from . import usage
    from .queue import Permanent

    reason = usage.budget_refusal(conn, str(workspace_id), math.ceil(end - start) * usage.ESTIMATE_PER_RENDER_SECOND)
    if reason:
        raise Permanent(reason)
    began = time.perf_counter()
    conn.execute("UPDATE clips SET render_status = 'rendering', updated_at = now() WHERE id = %s", (clip_id,))
    conn.commit()

    words: list[transcribe.Word] = []
    if words_key:
        for w in json.loads(ctx.storage.get_bytes(words_key)):
            if w["s"] >= start - 0.05 and w["e"] <= end + 0.05:
                words.append(transcribe.Word(w["t"], round(w["s"] - start, 3), round(w["e"] - start, 3)))

    hook = edit.get("hook")  # explicit null in the edit = the creator removed the hook
    if "hook" not in edit:  # never edited: use the Instagram hook written for this clip
        found = conn.execute(
            "SELECT hook FROM clip_versions WHERE clip_id = %s AND language = %s ORDER BY platform = 'instagram' DESC LIMIT 1",
            (clip_id, language),
        ).fetchone()
        hook = found[0] if found else None

    source = ctx.storage.presigned_get(source_key)
    if not src_w or not src_h:
        info = ffmpeg.probe(source)
        src_w, src_h = info.width or 1920, info.height or 1080
    duration = round(end - start, 3)
    cw, ch, cy = facetrack.crop_box(src_w, src_h)
    if edit.get("autoFollow", True):
        shots = facetrack.plan_shots(facetrack.sample_face_centres(source, start, duration, src_w, src_h), src_w, src_h)
    else:
        shots = [facetrack.Shot(0.0, (src_w - cw) // 2 // 2 * 2)]

    key = f"renders/{workspace_id}/{clip_id}-{job.id[:8]}.mp4"
    with tempfile.TemporaryDirectory() as tmp:
        ass = os.path.join(tmp, "captions.ass")
        with open(ass, "w", encoding="utf-8") as fh:
            fh.write(captions.build_ass(words, edit.get("captionStyle", "bold"), hook, duration))
        out = os.path.join(tmp, "clip.mp4")
        has_audio = ffmpeg.probe(source).has_audio
        ffmpeg.render_vertical(source, start, duration, cw, ch, cy, facetrack.crop_x_expression(shots),
                               ass, FONTS_DIR, out, has_audio)
        ctx.storage.upload(out, key, "video/mp4")
    seconds = time.perf_counter() - began
    usage.record(conn, str(workspace_id), "render", math.ceil(seconds * usage.RENDER_PAISE_PER_SECOND),
                 video_id=str(video_id), clip_id=clip_id, detail={"seconds": round(seconds, 1)})
    conn.execute(
        "UPDATE clips SET render_status = 'ready', render_key = %s, rendered_at = now(), updated_at = now() WHERE id = %s",
        (key, clip_id),
    )
    conn.commit()
    return None


# ---------- publishing ----------

RENDER_WAIT_SECONDS = 20


def _public_url(ctx: Context, key: str) -> str:
    if ctx.media_public_base_url:
        return f"{ctx.media_public_base_url.rstrip('/')}/{key}"
    return ctx.storage.presigned_get(key, expires_seconds=6 * 3600)


def publish_post(conn: psycopg.Connection, ctx: Context, job: Job) -> FollowUps | None:
    """Send one scheduled post to the posting service at its time, once the clip's final render exists."""
    from .publish import PublishError, PublishRequest, UncertainPublish
    from .queue import Defer, Permanent

    post_id = job.payload["postId"]
    row = conn.execute(
        """
        SELECT p.status, p.platform, p.title, p.caption, extract(epoch from (p.scheduled_at - now())),
               c.id, c.video_id, c.render_status, c.render_key, w.posting_profile_key_enc
          FROM posts p JOIN clips c ON c.id = p.clip_id JOIN workspaces w ON w.id = p.workspace_id
         WHERE p.id = %s
        """,
        (post_id,),
    ).fetchone()
    if row is None:
        return None  # deleted after it was queued
    status, platform, title, caption, wait, clip_id, video_id, render_status, render_key, profile_enc = row
    if status == "publishing":
        raise Permanent("Publishing was interrupted. Check the platform before you retry, so it doesn't post twice.")
    if status != "scheduled":
        return None
    if wait is not None and wait > 1:
        raise Defer(float(wait), "Rescheduled for later")
    if render_status == "failed":
        raise Permanent("The final video couldn't be made. Open the clip, save it again, then retry.")
    if render_status != "ready" or not render_key:
        if render_status == "none":
            conn.execute("UPDATE clips SET render_status = 'queued', updated_at = now() WHERE id = %s", (clip_id,))
            conn.execute("INSERT INTO jobs (kind, video_id, payload) VALUES ('clip.render', %s, %s::jsonb)",
                         (video_id, json.dumps({"clipId": str(clip_id), "videoId": str(video_id)})))
            conn.commit()
        raise Defer(RENDER_WAIT_SECONDS, "Waiting for the final video")
    if not profile_enc:
        raise Permanent("Connect your accounts in Settings, then retry.")

    # Commit 'publishing' before the call: if this worker dies mid-request, the post is never sent twice.
    claimed = conn.execute(
        "UPDATE posts SET status = 'publishing', updated_at = now() WHERE id = %s AND status = 'scheduled'", (post_id,)
    ).rowcount
    conn.commit()
    if claimed == 0:
        return None

    request = PublishRequest(platform=platform, title=title, caption=caption, video_url=_public_url(ctx, render_key))
    try:
        result = ctx.publisher.publish(ctx.secrets.decrypt(profile_enc), request)
    except PublishError as exc:
        if exc.retryable:
            conn.execute("UPDATE posts SET status = 'scheduled', updated_at = now() WHERE id = %s", (post_id,))
            conn.commit()
            raise
        raise Permanent(str(exc)) from exc
    except UncertainPublish as exc:
        raise Permanent(f"We couldn't confirm the post went out ({exc}). Check {platform} before you retry.") from exc

    conn.execute(
        """
        UPDATE posts SET status = 'posted', posted_at = now(), external_post_id = %s, post_url = %s,
                         error = NULL, updated_at = now()
         WHERE id = %s
        """,
        (result.external_id, result.url, post_id),
    )
    conn.commit()
    return None


def on_permanent_failure(conn: psycopg.Connection, job: Job, error: str = "") -> None:
    """Make a failure visible where the creator looks for it."""
    if job.kind == "clip.render" and job.payload.get("clipId"):
        conn.execute("UPDATE clips SET render_status = 'failed', updated_at = now() WHERE id = %s", (job.payload["clipId"],))
        conn.commit()
    if job.kind == "post.publish" and job.payload.get("postId"):
        conn.execute("UPDATE posts SET status = 'failed', error = %s, updated_at = now() WHERE id = %s",
                     (error[:1000] or "Posting failed", job.payload["postId"]))
        conn.commit()


HANDLERS: dict[str, Handler] = {
    "clip.render": render_clip,
    "video.probe": probe,
    "video.extract_audio": extract_audio,
    "video.make_preview": make_preview,
    "video.transcribe": transcribe_video,
    "video.find_clips": find_clips,
    "clip.write_versions": write_versions,
    "post.publish": publish_post,
}

# Steps that need an outside service. A worker without that key leaves these jobs queued
# for a worker that has it, instead of failing them.
NEEDS_TRANSCRIBER = {"video.transcribe"}
NEEDS_WRITER = {"video.find_clips", "clip.write_versions"}
NEEDS_PUBLISHER = {"post.publish"}


def available_kinds(ctx: Context) -> list[str]:
    kinds = set(HANDLERS)
    if ctx.transcriber is None:
        kinds -= NEEDS_TRANSCRIBER
    if ctx.writer is None:
        kinds -= NEEDS_WRITER
    if ctx.publisher is None or ctx.secrets is None:
        kinds -= NEEDS_PUBLISHER
    return sorted(kinds)


def settle_video(conn: psycopg.Connection, video_id: str) -> None:
    """Mark the video ready once every job for it has succeeded, or failed if any job gave up."""
    conn.execute(
        """
        UPDATE videos v
           SET status = CASE WHEN s.failed > 0 THEN 'failed'::video_status ELSE 'ready'::video_status END,
               error = CASE WHEN s.failed > 0 THEN coalesce(v.error, 'A processing step failed') ELSE NULL END,
               updated_at = now()
          FROM (SELECT count(*) FILTER (WHERE status = 'failed') AS failed,
                       count(*) FILTER (WHERE status IN ('queued', 'running')) AS open
                  FROM jobs WHERE video_id = %(id)s) s
         WHERE v.id = %(id)s AND v.status = 'processing' AND (s.failed > 0 OR s.open = 0)
        """,
        {"id": video_id},
    )
    conn.commit()
