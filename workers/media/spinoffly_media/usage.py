"""Plans, costs and the spending cap, checked before every paid step.

Mirrors PLANS, COST_RATES, COST_ESTIMATES and costCapPaise in packages/shared/src/index.ts;
tests/test_usage.py checks they match. The rule: a creator never costs more than half of what
they paid, after the payment fee.
"""
from __future__ import annotations

import math
from typing import Any

import psycopg

# plan: (minutes per period, longest video in minutes, videos allowed in total or None, price ₹ or None, one-time)
PLANS: dict[str, tuple[int, int, int | None, int | None, bool]] = {
    "none": (0, 0, None, None, False),
    "trial": (30, 30, 1, 99, True),
    "creator": (240, 120, None, 999, False),
    "pro": (720, 180, None, 2499, False),
    "agency": (2400, 240, None, 6999, False),
}
LABELS = {"none": "No plan", "trial": "Try it", "creator": "Creator", "pro": "Pro", "agency": "Agency"}

STT_PAISE_PER_MINUTE = 49
AI_INPUT_PAISE_PER_MTOK = 17_600
AI_OUTPUT_PAISE_PER_MTOK = 88_000
RENDER_PAISE_PER_SECOND = 2
PAYMENT_FEE = 0.0236
MARGIN_FLOOR = 0.5

ESTIMATE_PER_VIDEO_MINUTE = 100
ESTIMATE_PER_LANGUAGE = 300
ESTIMATE_PER_RENDER_SECOND = 3

NO_PLAN = "Choose a plan to start. Try it is ₹99 for one video."


def cap_paise(plan: str) -> int:
    price = PLANS.get(plan, PLANS["none"])[3]
    return math.floor(price * 100 * (1 - MARGIN_FLOOR - PAYMENT_FEE)) if price else 0


def ai_paise(input_tokens: int, output_tokens: int) -> int:
    return math.ceil(input_tokens * AI_INPUT_PAISE_PER_MTOK / 1e6 + output_tokens * AI_OUTPUT_PAISE_PER_MTOK / 1e6)


# Start of the current period: the plan's start for one-time plans, else the calendar month in IST.
_PERIOD = """CASE WHEN w.plan = 'trial' THEN w.plan_started_at
            ELSE date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' END"""


def _plan_and_spent(conn: psycopg.Connection, workspace_id: str) -> tuple[str, int]:
    row = conn.execute(
        f"""SELECT w.plan, coalesce((SELECT sum(paise) FROM usage_costs u
                                     WHERE u.workspace_id = w.id AND u.created_at >= {_PERIOD}), 0)
              FROM workspaces w WHERE w.id = %s""",
        (workspace_id,),
    ).fetchone()
    return (row[0], int(row[1])) if row else ("none", 0)


def budget_refusal(conn: psycopg.Connection, workspace_id: str, estimate_paise: int) -> str | None:
    """Why a paid step costing about `estimate_paise` must not run, or None."""
    plan, spent = _plan_and_spent(conn, workspace_id)
    if plan == "none":
        return NO_PLAN
    if spent + estimate_paise > cap_paise(plan):
        if PLANS[plan][4]:
            return "Your trial is used up. Choose a plan to keep going."
        return "You've reached this month's limit for your plan. It resets on the 1st."
    return None


def record(conn: psycopg.Connection, workspace_id: str, kind: str, paise: int, *,
           video_id: str | None = None, clip_id: str | None = None, detail: dict[str, Any] | None = None) -> None:
    import json

    conn.execute(
        "INSERT INTO usage_costs (workspace_id, video_id, clip_id, kind, paise, detail) VALUES (%s, %s, %s, %s, %s, %s::jsonb)",
        (workspace_id, video_id, clip_id, kind, max(0, int(paise)), json.dumps(detail or {})),
    )


def format_minutes(minutes: float) -> str:
    m = round(minutes)
    if m < 60:
        return f"{m} min"
    h, rest = divmod(m, 60)
    return f"{h} h" if rest == 0 else f"{h} h {rest} min"


def refusal(conn: psycopg.Connection, video_id: str, duration_seconds: float) -> str | None:
    """Why this video can't be processed on its workspace's plan, or None."""
    workspace_id, plan, used_seconds, other_videos = conn.execute(
        f"""
        SELECT w.id, w.plan,
               coalesce(sum(o.duration_seconds) FILTER (WHERE o.created_at >= {_PERIOD}), 0),
               count(o.id) FILTER (WHERE o.created_at >= w.plan_started_at)
          FROM videos v
          JOIN workspaces w ON w.id = v.workspace_id
          LEFT JOIN videos o ON o.workspace_id = v.workspace_id AND o.id <> v.id
                            AND o.status IN ('uploaded', 'processing', 'ready')
         WHERE v.id = %s
         GROUP BY w.id, w.plan
        """,
        (video_id,),
    ).fetchone()
    if plan == "none":
        return NO_PLAN
    monthly, longest, lifetime, _, _ = PLANS.get(plan, PLANS["none"])
    minutes = duration_seconds / 60
    if lifetime is not None and other_videos >= lifetime:
        return "Your trial video is used. Choose a plan to keep making clips."
    if minutes > longest:
        return f"This video is {math.ceil(minutes)} min. {LABELS[plan]} takes videos up to {longest} min."
    left = max(0.0, monthly - float(used_seconds) / 60)
    if minutes > left:
        if left <= 0:
            return f"You've used all {format_minutes(monthly)} this month."
        return f"This video is {math.ceil(minutes)} min and you have {format_minutes(left)} left this month."
    return budget_refusal(conn, str(workspace_id), math.ceil(minutes) * ESTIMATE_PER_VIDEO_MINUTE)


def margin_problems() -> list[str]:
    """Plans whose hours could cost more than their cap. The worker refuses to start if any."""
    out = []
    for plan, (minutes, _, _, price, _) in PLANS.items():
        if price and minutes * ESTIMATE_PER_VIDEO_MINUTE > cap_paise(plan):
            out.append(f"{LABELS[plan]}: {minutes} min could cost more than its cap")
    return out
