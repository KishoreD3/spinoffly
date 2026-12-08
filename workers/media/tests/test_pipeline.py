"""End-to-end over a real Postgres: queue three jobs, run them, check the video ends up ready."""
from conftest import LocalStorage

from spinoffly_media.main import run_one


def _enqueue(db, video_id, kinds):
    for kind in kinds:
        db.execute(
            "INSERT INTO jobs (kind, video_id, payload) VALUES (%s, %s, jsonb_build_object('videoId', %s::text))",
            (kind, video_id, video_id),
        )
    db.commit()


def test_upload_pipeline_marks_video_ready(db, video_row, sample_video, tmp_path):
    vid = video_row["video_id"]
    storage = LocalStorage(str(tmp_path), {video_row["source_key"]: sample_video})
    _enqueue(db, vid, ["video.probe", "video.extract_audio", "video.make_preview"])

    ran = 0
    while run_one(db, storage, "test-worker"):
        ran += 1
    assert ran >= 3

    status, duration, audio_key, preview_key = db.execute(
        "SELECT status, duration_seconds, audio_key, preview_key FROM videos WHERE id = %s", (vid,)
    ).fetchone()
    assert status == "ready"
    assert 5.9 <= float(duration) <= 6.1
    assert audio_key.endswith(f"{vid}.ogg") and preview_key.endswith(f"{vid}.mp4")
    assert set(storage.uploaded.values()) == {"audio/ogg", "video/mp4"}


def test_failing_job_retries_then_fails_video(db, video_row, tmp_path):
    vid = video_row["video_id"]
    storage = LocalStorage(str(tmp_path), {video_row["source_key"]: str(tmp_path / "missing.mp4")})
    _enqueue(db, vid, ["video.probe"])

    assert run_one(db, storage, "test-worker")
    status, attempts = db.execute("SELECT status, attempts FROM jobs WHERE video_id = %s", (vid,)).fetchone()
    assert (status, attempts) == ("queued", 1)  # scheduled for retry with backoff

    # Skip the backoff wait and exhaust retries.
    for _ in range(2):
        db.execute("UPDATE jobs SET run_after = now() WHERE video_id = %s", (vid,))
        db.commit()
        assert run_one(db, storage, "test-worker")

    status, last_error = db.execute("SELECT status, last_error FROM jobs WHERE video_id = %s", (vid,)).fetchone()
    assert status == "failed" and "FFmpegError" in last_error
    assert db.execute("SELECT status FROM videos WHERE id = %s", (vid,)).fetchone()[0] == "failed"
