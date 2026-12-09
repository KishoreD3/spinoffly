"""Plan limits, checked again with the real video length before transcription (the step that costs money).

Mirrors PLANS and usageRefusal in packages/shared/src/index.ts; tests/test_usage.py checks they match.
"""
from __future__ import annotations

import math

import psycopg

# plan: (monthly minutes, longest video in minutes, videos allowed in total or None)
PLANS: dict[str, tuple[int, int, int | None]] = {
    "free": (60, 60, 1),
    "creator": (240, 120, None),
    "pro": (720, 180, None),
    "agency": (2400, 240, None),
}
LABELS = {"free": "Free trial", "creator": "Creator", "pro": "Pro", "agency": "Agency"}


def format_minutes(minutes: float) -> str:
    m = round(minutes)
    if m < 60:
        return f"{m} min"
    h, rest = divmod(m, 60)
    return f"{h} h" if rest == 0 else f"{h} h {rest} min"


def refusal(conn: psycopg.Connection, video_id: str, duration_seconds: float) -> str | None:
    """Why this video can't be processed on its workspace's plan, or None."""
    plan, used_seconds, other_videos = conn.execute(
        """
        SELECT w.plan,
               coalesce(sum(o.duration_seconds) FILTER (
                 WHERE o.created_at >= date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'), 0),
               count(o.id)
          FROM videos v
          JOIN workspaces w ON w.id = v.workspace_id
          LEFT JOIN videos o ON o.workspace_id = v.workspace_id AND o.id <> v.id
                            AND o.status IN ('uploaded', 'processing', 'ready')
         WHERE v.id = %s
         GROUP BY w.plan
        """,
        (video_id,),
    ).fetchone()
    monthly, longest, lifetime = PLANS.get(plan, PLANS["free"])
    minutes = duration_seconds / 60
    if lifetime is not None and other_videos >= lifetime:
        return "Your free video is used. Upgrade to keep making clips."
    if minutes > longest:
        return f"This video is {math.ceil(minutes)} min. {LABELS[plan]} takes videos up to {longest} min."
    left = max(0.0, monthly - float(used_seconds) / 60)
    if minutes > left:
        if left <= 0:
            return f"You've used all {format_minutes(monthly)} this month."
        return f"This video is {math.ceil(minutes)} min and you have {format_minutes(left)} left this month."
    return None
