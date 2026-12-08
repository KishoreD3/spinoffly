"""Postgres job queue: claim with SKIP LOCKED, retry with backoff, recover stale locks.

Many workers can run this safely at once: each job is claimed by exactly one worker.
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any, Iterable

import psycopg

BACKOFF_BASE_SECONDS = 10


class Defer(Exception):
    """Not ready yet: run this job again after `seconds`, without using up an attempt."""

    def __init__(self, seconds: float, reason: str) -> None:
        super().__init__(reason)
        self.seconds = seconds


class Permanent(Exception):
    """Retrying cannot help (or could do harm, such as posting twice): fail now."""


@dataclass
class Job:
    id: str
    kind: str
    payload: dict[str, Any]
    attempts: int
    max_attempts: int
    video_id: str | None


def claim(conn: psycopg.Connection, worker_id: str, kinds: Iterable[str]) -> Job | None:
    row = conn.execute(
        """
        UPDATE jobs
           SET status = 'running', attempts = attempts + 1, locked_by = %(worker)s,
               locked_at = now(), updated_at = now()
         WHERE id = (
               SELECT id FROM jobs
                WHERE status = 'queued' AND run_after <= now() AND kind = ANY(%(kinds)s)
                ORDER BY run_after
                FOR UPDATE SKIP LOCKED
                LIMIT 1)
        RETURNING id, kind, payload, attempts, max_attempts, video_id
        """,
        {"worker": worker_id, "kinds": list(kinds)},
    ).fetchone()
    conn.commit()
    if row is None:
        return None
    payload = row[2] if isinstance(row[2], dict) else json.loads(row[2])
    return Job(str(row[0]), row[1], payload, row[3], row[4], str(row[5]) if row[5] else None)


def succeed(conn: psycopg.Connection, job: Job, follow_ups: list[tuple[str, dict[str, Any]]] | None = None) -> None:
    """Mark the job done and queue its follow-up steps in the same transaction, so a crash
    between the two can never lose the next step."""
    conn.execute(
        "UPDATE jobs SET status = 'succeeded', locked_by = NULL, locked_at = NULL, updated_at = now() WHERE id = %s",
        (job.id,),
    )
    for kind, payload in follow_ups or []:
        conn.execute(
            "INSERT INTO jobs (kind, video_id, payload) VALUES (%s, %s, %s::jsonb)",
            (kind, payload.get("videoId", job.video_id), json.dumps(payload)),
        )
    conn.commit()


def fail(conn: psycopg.Connection, job: Job, error: str, permanent: bool = False) -> bool:
    """Record a failure. Returns True if the job will be retried, False if it is now permanently failed."""
    retry = not permanent and job.attempts < job.max_attempts
    delay = BACKOFF_BASE_SECONDS * (2 ** (job.attempts - 1))
    conn.execute(
        """
        UPDATE jobs
           SET status = CASE WHEN %(retry)s THEN 'queued'::job_status ELSE 'failed'::job_status END,
               run_after = now() + make_interval(secs => %(delay)s),
               last_error = %(error)s, locked_by = NULL, locked_at = NULL, updated_at = now()
         WHERE id = %(id)s
        """,
        {"retry": retry, "delay": delay, "error": error[:4000], "id": job.id},
    )
    conn.commit()
    return retry


def defer(conn: psycopg.Connection, job: Job, seconds: float, reason: str) -> None:
    conn.execute(
        """
        UPDATE jobs
           SET status = 'queued', attempts = GREATEST(attempts - 1, 0),
               run_after = now() + make_interval(secs => %(delay)s),
               last_error = %(reason)s, locked_by = NULL, locked_at = NULL, updated_at = now()
         WHERE id = %(id)s
        """,
        {"delay": max(1.0, seconds), "reason": reason[:4000], "id": job.id},
    )
    conn.commit()


def requeue_stale(conn: psycopg.Connection, minutes: int) -> int:
    """Return jobs whose worker died mid-run to the queue."""
    cur = conn.execute(
        """
        UPDATE jobs SET status = 'queued', locked_by = NULL, locked_at = NULL, updated_at = now()
         WHERE status = 'running' AND locked_at < now() - make_interval(mins => %s)
        """,
        (minutes,),
    )
    conn.commit()
    return cur.rowcount
