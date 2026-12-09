"""End-to-end over a real Postgres with stand-ins for Sarvam and Claude."""
import math
import uuid

from conftest import LocalStorage
from fakes import FakeTranscriber, FakeWriter

from spinoffly_media import steps
from spinoffly_media.main import run_one
from spinoffly_media.steps import Context

UPLOAD_JOBS = ["video.probe", "video.extract_audio", "video.make_preview"]


def _enqueue(db, video_id, kinds):
    for kind in kinds:
        db.execute(
            "INSERT INTO jobs (kind, video_id, payload) VALUES (%s, %s, jsonb_build_object('videoId', %s::text))",
            (kind, video_id, video_id),
        )
    db.commit()


def _drain(db, ctx):
    ran = 0
    while run_one(db, ctx, "test-worker"):
        ran += 1
    return ran


def test_full_pipeline_produces_ranked_clips_with_captions(db, video_row, long_video, tmp_path):
    vid = video_row["video_id"]
    storage = LocalStorage(str(tmp_path), {video_row["source_key"]: long_video})
    ctx = Context(storage=storage, transcriber=FakeTranscriber(), writer=FakeWriter())
    _enqueue(db, vid, UPLOAD_JOBS)

    assert _drain(db, ctx) == 6  # probe, audio, preview, transcribe, find_clips, write_versions

    status, language = db.execute("SELECT status, language FROM videos WHERE id = %s", (vid,)).fetchone()
    assert (status, language) == ("ready", "hinglish")

    clips = db.execute(
        "SELECT id, title, score, format, end_seconds - start_seconds, thumbnail_key FROM clips WHERE video_id = %s ORDER BY score DESC",
        (vid,),
    ).fetchall()
    assert [c[1] for c in clips] == ["Kya aapko pata hai?", "Five apps I use", "The invoice story"]  # too-short one dropped
    assert all(15 <= float(c[4]) <= 75 for c in clips)
    assert all(c[5] and c[5].endswith(".webp") for c in clips)

    n_versions = db.execute(
        "SELECT count(*) FROM clip_versions cv JOIN clips c ON c.id = cv.clip_id WHERE c.video_id = %s AND cv.language = 'hinglish'",
        (vid,),
    ).fetchone()[0]
    assert n_versions == 12  # 3 clips x 4 platforms (Instagram, YouTube, LinkedIn, X)
    # Every paid step is in the cost ledger: transcription by minute, Claude by tokens.
    costs = dict(db.execute(
        "SELECT kind, sum(paise) FROM usage_costs WHERE video_id = %s GROUP BY kind", (vid,)
    ).fetchall())
    assert costs["stt"] >= 1 and costs["ai"] == 2 * (math.ceil(2000 * 0.0176 + 800 * 0.088))
    assert storage.uploaded[f"transcripts/{video_row['workspace_id']}/{vid}.json"] == "application/json"


def test_skips_lower_a_format_on_the_next_video(db, video_row, long_video, tmp_path):
    """After a creator skips list-style clips, list clips rank lower next time."""
    vid = video_row["video_id"]
    storage = LocalStorage(str(tmp_path), {video_row["source_key"]: long_video})
    ctx = Context(storage=storage, transcriber=FakeTranscriber(), writer=FakeWriter())
    _enqueue(db, vid, UPLOAD_JOBS)
    _drain(db, ctx)

    list_clip = db.execute("SELECT id FROM clips WHERE video_id = %s AND format = 'list'", (vid,)).fetchone()[0]
    for _ in range(4):
        db.execute("INSERT INTO feedback_events (workspace_id, clip_id, kind) VALUES (%s, %s, 'skip')",
                   (video_row["workspace_id"], list_clip))
    db.execute("UPDATE clips SET status = 'skipped' WHERE id = %s", (list_clip,))
    db.commit()

    # Re-run ranking for the same video (as a new upload would).
    db.execute("INSERT INTO jobs (kind, video_id, payload) VALUES ('video.find_clips', %s, jsonb_build_object('videoId', %s::text))", (vid, vid))
    db.commit()
    _drain(db, ctx)

    rows = db.execute(
        "SELECT format, score, reasons FROM clips WHERE video_id = %s AND status = 'suggested' ORDER BY score DESC", (vid,)
    ).fetchall()
    ranked = {r[0]: (r[1], r[2]) for r in rows}
    assert ranked["list"][0] < ranked["story"][0]  # was 75 vs 70 before the skips
    assert "skipped often" in ranked["list"][1][0]


def test_jobs_wait_when_keys_are_missing(db, video_row, long_video, tmp_path):
    vid = video_row["video_id"]
    storage = LocalStorage(str(tmp_path), {video_row["source_key"]: long_video})
    ctx = Context(storage=storage)  # no transcriber, no writer
    assert "video.transcribe" not in steps.available_kinds(ctx)
    _enqueue(db, vid, UPLOAD_JOBS)
    assert _drain(db, ctx) == 3

    status, attempts = db.execute("SELECT status, attempts FROM jobs WHERE video_id = %s AND kind = 'video.transcribe'", (vid,)).fetchone()
    assert (status, attempts) == ("queued", 0)  # untouched, waiting for a worker with a key
    assert db.execute("SELECT status FROM videos WHERE id = %s", (vid,)).fetchone()[0] == "processing"


def test_failing_job_retries_then_fails_video(db, video_row, tmp_path):
    vid = video_row["video_id"]
    storage = LocalStorage(str(tmp_path), {video_row["source_key"]: str(tmp_path / "missing.mp4")})
    ctx = Context(storage=storage)
    _enqueue(db, vid, ["video.probe"])

    assert run_one(db, ctx, "test-worker")
    status, attempts = db.execute("SELECT status, attempts FROM jobs WHERE video_id = %s", (vid,)).fetchone()
    assert (status, attempts) == ("queued", 1)

    for _ in range(2):
        db.execute("UPDATE jobs SET run_after = now() WHERE video_id = %s", (vid,))
        db.commit()
        assert run_one(db, ctx, "test-worker")

    status, last_error = db.execute("SELECT status, last_error FROM jobs WHERE video_id = %s", (vid,)).fetchone()
    assert status == "failed" and "FFmpegError" in last_error
    assert db.execute("SELECT status FROM videos WHERE id = %s", (vid,)).fetchone()[0] == "failed"


def test_other_language_on_demand(db, video_row, long_video, tmp_path):
    vid = video_row["video_id"]
    storage = LocalStorage(str(tmp_path), {video_row["source_key"]: long_video})
    writer = FakeWriter()
    ctx = Context(storage=storage, transcriber=FakeTranscriber(), writer=writer)
    _enqueue(db, vid, UPLOAD_JOBS)
    _drain(db, ctx)

    clip_id = str(db.execute("SELECT id FROM clips WHERE video_id = %s ORDER BY score DESC LIMIT 1", (vid,)).fetchone()[0])
    db.execute(
        "INSERT INTO jobs (kind, video_id, payload) VALUES ('clip.write_versions', %s, %s::jsonb)",
        (vid, f'{{"videoId": "{vid}", "clipIds": ["{clip_id}"], "language": "tamil"}}'),
    )
    db.commit()
    _drain(db, ctx)
    assert writer.version_calls[-1] == (1, "tamil")
    assert db.execute("SELECT count(*) FROM clip_versions WHERE clip_id = %s AND language = 'tamil'", (clip_id,)).fetchone()[0] == 4
    # Asking again does no new AI work.
    db.execute(
        "INSERT INTO jobs (kind, video_id, payload) VALUES ('clip.write_versions', %s, %s::jsonb)",
        (vid, f'{{"videoId": "{vid}", "clipIds": ["{clip_id}"], "language": "tamil"}}'),
    )
    db.commit()
    calls = len(writer.version_calls)
    _drain(db, ctx)
    assert len(writer.version_calls) == calls


def _unused():  # keep uuid import meaningful for future fixtures
    return uuid.uuid4()
