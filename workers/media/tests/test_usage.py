import math
import pathlib
import re
import uuid

from spinoffly_media import usage

SHARED = (pathlib.Path(__file__).resolve().parents[3] / "packages" / "shared" / "src" / "index.ts").read_text()


def test_plans_and_rates_match_the_shared_package():
    """The API and the worker must refuse the same work and count the same costs."""
    for plan, (minutes, longest, lifetime, price, one_time) in usage.PLANS.items():
        m = re.search(rf"\b{plan}: \{{ label: '[^']+', monthlyMinutes: (\d+), maxVideoMinutes: (\d+)(?:, lifetimeVideos: (\d+))?, priceInr: (\d+|null)(, oneTime: true)?", SHARED)
        assert m, plan
        assert (int(m[1]), int(m[2]), int(m[3]) if m[3] else None, None if m[4] == "null" else int(m[4]), bool(m[5])) == (minutes, longest, lifetime, price, one_time)
    for name, value in [("sttPaisePerMinute", usage.STT_PAISE_PER_MINUTE), ("aiInputPaisePerMillionTokens", usage.AI_INPUT_PAISE_PER_MTOK),
                        ("aiOutputPaisePerMillionTokens", usage.AI_OUTPUT_PAISE_PER_MTOK), ("renderPaisePerSecond", usage.RENDER_PAISE_PER_SECOND),
                        ("paymentFee", usage.PAYMENT_FEE), ("marginFloor", usage.MARGIN_FLOOR), ("perVideoMinutePaise", usage.ESTIMATE_PER_VIDEO_MINUTE),
                        ("perLanguagePaise", usage.ESTIMATE_PER_LANGUAGE), ("perRenderSecondPaise", usage.ESTIMATE_PER_RENDER_SECOND)]:
        m = re.search(rf"\b{name}: ([\d_.]+)", SHARED)
        assert m and float(m[1].replace("_", "")) == value, name


def test_no_plan_can_lose_money():
    for plan, (minutes, _, _, price, _) in usage.PLANS.items():
        if not price:
            assert usage.cap_paise(plan) == 0
            continue
        assert minutes * usage.ESTIMATE_PER_VIDEO_MINUTE <= usage.cap_paise(plan), plan
        assert price * 100 * (1 - usage.PAYMENT_FEE) - usage.cap_paise(plan) >= price * 100 / 2, plan


def _set_plan(db, ws, plan):
    db.execute("UPDATE workspaces SET plan = %s, plan_started_at = now() WHERE id = %s", (plan, ws))
    db.commit()


def _add_video(db, ws, status="ready", minutes=30):
    vid = uuid.uuid4()
    db.execute(
        "INSERT INTO videos (id, workspace_id, title, status, source_key, duration_seconds) VALUES (%s, %s, 'x', %s, 'k', %s)",
        (vid, ws, status, minutes * 60),
    )
    db.commit()
    return str(vid)


def test_nothing_runs_without_a_plan(db, video_row):
    _set_plan(db, video_row["workspace_id"], "none")
    assert usage.refusal(db, video_row["video_id"], 60) == usage.NO_PLAN


def test_try_it_is_one_video_up_to_30_minutes(db, video_row):
    ws, v = video_row["workspace_id"], video_row["video_id"]
    _set_plan(db, ws, "trial")
    assert usage.refusal(db, v, 25 * 60) is None
    assert usage.refusal(db, v, 40 * 60) == "This video is 40 min. Try it takes videos up to 30 min."
    _add_video(db, ws, "failed")  # failed videos don't count
    assert usage.refusal(db, v, 10 * 60) is None
    _add_video(db, ws, "ready", 20)
    assert usage.refusal(db, v, 5 * 60) == "Your trial video is used. Choose a plan to keep making clips."


def test_monthly_minutes_and_the_spending_cap(db, video_row):
    ws, v = video_row["workspace_id"], video_row["video_id"]
    for _ in range(3):
        _add_video(db, ws, "ready", 70)  # Creator: 3 h 30 min used of 4 h
    assert usage.refusal(db, v, 30 * 60) is None
    assert usage.refusal(db, v, 45 * 60) == "This video is 45 min and you have 30 min left this month."
    usage.record(db, ws, "ai", usage.cap_paise("creator") - 1000)
    db.commit()
    assert usage.refusal(db, v, 20 * 60) == "You've reached this month's limit for your plan. It resets on the 1st."


def test_ai_cost_from_tokens():
    # 20k tokens in, 6k out at $2 / $10 per million and ₹88 to the dollar: about ₹8.80.
    assert usage.ai_paise(20_000, 6_000) == math.ceil(20_000 * 0.0176 + 6_000 * 0.088)


def test_transcription_stops_an_over_limit_video_with_the_reason(db, video_row):
    from spinoffly_media.main import run_one
    from spinoffly_media.steps import Context

    v = video_row["video_id"]
    _set_plan(db, video_row["workspace_id"], "trial")
    _add_video(db, video_row["workspace_id"], "ready", 10)  # the trial video is already used
    db.execute("UPDATE videos SET audio_key = 'a', width = 1920, height = 1080, duration_seconds = 600 WHERE id = %s", (v,))
    db.execute("INSERT INTO jobs (kind, video_id, payload) VALUES ('video.transcribe', %s, jsonb_build_object('videoId', %s::text))", (v, v))
    db.commit()

    class NeverCalled:
        def transcribe(self, *a):
            raise AssertionError("must not pay for transcription")

    assert run_one(db, Context(storage=None, transcriber=NeverCalled()), "w", ["video.transcribe"])
    status, error = db.execute("SELECT status, error FROM videos WHERE id = %s", (v,)).fetchone()
    assert status == "failed"
    assert error == "Your trial video is used. Choose a plan to keep making clips."
