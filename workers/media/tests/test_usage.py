import pathlib
import re
import uuid

from spinoffly_media import usage

SHARED = pathlib.Path(__file__).resolve().parents[3] / "packages" / "shared" / "src" / "index.ts"


def test_plan_limits_match_the_shared_package():
    """The API and the worker must refuse the same videos."""
    text = SHARED.read_text()
    for plan, (monthly, longest, lifetime) in usage.PLANS.items():
        m = re.search(rf"\b{plan}: \{{ label: '[^']+', monthlyMinutes: (\d+), maxVideoMinutes: (\d+)(?:, lifetimeVideos: (\d+))?", text)
        assert m, plan
        assert (int(m[1]), int(m[2]), int(m[3]) if m[3] else None) == (monthly, longest, lifetime)


def _add_video(db, ws, status="ready", minutes=30):
    vid = uuid.uuid4()
    db.execute(
        "INSERT INTO videos (id, workspace_id, title, status, source_key, duration_seconds) VALUES (%s, %s, 'x', %s, 'k', %s)",
        (vid, ws, status, minutes * 60),
    )
    db.commit()
    return str(vid)


def test_free_plan_allows_one_video_up_to_an_hour(db, video_row):
    v = video_row["video_id"]
    assert usage.refusal(db, v, 48 * 60) is None
    assert usage.refusal(db, v, 75 * 60) == "This video is 75 min. Free trial takes videos up to 60 min."
    _add_video(db, video_row["workspace_id"], "failed")  # failed videos don't count
    assert usage.refusal(db, v, 10 * 60) is None
    _add_video(db, video_row["workspace_id"], "ready")
    assert usage.refusal(db, v, 10 * 60) == "Your free video is used. Upgrade to keep making clips."


def test_monthly_minutes_on_a_paid_plan(db, video_row):
    ws, v = video_row["workspace_id"], video_row["video_id"]
    db.execute("UPDATE workspaces SET plan = 'creator' WHERE id = %s", (ws,))
    db.commit()
    for _ in range(3):
        _add_video(db, ws, "ready", 70)  # 3 h 30 min used of 4 h
    assert usage.refusal(db, v, 30 * 60) is None
    assert usage.refusal(db, v, 45 * 60) == "This video is 45 min and you have 30 min left this month."


def test_transcription_stops_an_over_limit_video_with_the_reason(db, video_row):
    from spinoffly_media.main import run_one
    from spinoffly_media.steps import Context

    v = video_row["video_id"]
    _add_video(db, video_row["workspace_id"], "ready")  # the free video is already used
    db.execute("UPDATE videos SET audio_key = 'a', width = 1920, height = 1080, duration_seconds = 600 WHERE id = %s", (v,))
    db.execute("INSERT INTO jobs (kind, video_id, payload) VALUES ('video.transcribe', %s, jsonb_build_object('videoId', %s::text))", (v, v))
    db.commit()

    class NeverCalled:
        def transcribe(self, *a):
            raise AssertionError("must not pay for transcription")

    assert run_one(db, Context(storage=None, transcriber=NeverCalled()), "w", ["video.transcribe"])
    status, error = db.execute("SELECT status, error FROM videos WHERE id = %s", (v,)).fetchone()
    assert status == "failed"
    assert error == "Your free video is used. Upgrade to keep making clips."
