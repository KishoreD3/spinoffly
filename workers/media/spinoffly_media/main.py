"""Worker entry point: N threads claim and run jobs; a listener wakes them the moment a job is queued."""
from __future__ import annotations

import json
import logging
import signal
import threading
import time

import psycopg

from . import queue, steps
from .config import Config
from .storage import S3Storage, Storage

log = logging.getLogger("spinoffly.worker")


def log_event(level: int, message: str, **fields: object) -> None:
    log.log(level, json.dumps({"message": message, **fields}))


def run_one(conn: psycopg.Connection, storage: Storage, worker_id: str) -> bool:
    """Claim and run a single job. Returns False when the queue had nothing ready."""
    job = queue.claim(conn, worker_id, steps.HANDLERS.keys())
    if job is None:
        return False
    started = time.monotonic()
    try:
        steps.HANDLERS[job.kind](conn, storage, job)
    except Exception as exc:  # noqa: BLE001 - every failure is recorded and retried
        conn.rollback()
        will_retry = queue.fail(conn, job, f"{type(exc).__name__}: {exc}")
        log_event(logging.WARNING, "job failed", job=job.id, kind=job.kind, attempt=job.attempts, retry=will_retry)
        if not will_retry and job.video_id:
            steps.settle_video(conn, job.video_id)
        return True
    queue.succeed(conn, job)
    if job.video_id:
        steps.settle_video(conn, job.video_id)
    log_event(logging.INFO, "job done", job=job.id, kind=job.kind, ms=round((time.monotonic() - started) * 1000))
    return True


def _worker_loop(cfg: Config, storage: Storage, wake: threading.Event, stop: threading.Event, n: int) -> None:
    worker_id = f"{cfg.worker_id}-{n}"
    with psycopg.connect(cfg.database_url) as conn:
        while not stop.is_set():
            try:
                if run_one(conn, storage, worker_id):
                    continue
            except psycopg.OperationalError:
                log_event(logging.ERROR, "database connection lost; exiting thread")
                stop.set()
                return
            wake.wait(cfg.poll_seconds)
            wake.clear()


def _listener(cfg: Config, wake: threading.Event, stop: threading.Event) -> None:
    with psycopg.connect(cfg.database_url, autocommit=True) as conn:
        conn.execute("LISTEN jobs_queued")
        while not stop.is_set():
            for _ in conn.notifies(timeout=cfg.poll_seconds, stop_after=1):
                wake.set()


def _reaper(cfg: Config, stop: threading.Event) -> None:
    with psycopg.connect(cfg.database_url) as conn:
        while not stop.wait(60):
            if n := queue.requeue_stale(conn, cfg.stale_lock_minutes):
                log_event(logging.WARNING, "requeued stale jobs", count=n)


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    cfg = Config.from_env()
    storage = S3Storage(cfg)
    wake, stop = threading.Event(), threading.Event()

    def shutdown(*_: object) -> None:
        log_event(logging.INFO, "shutting down after current jobs")
        stop.set()
        wake.set()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)

    threads = [threading.Thread(target=_listener, args=(cfg, wake, stop), daemon=True),
               threading.Thread(target=_reaper, args=(cfg, stop), daemon=True)]
    threads += [threading.Thread(target=_worker_loop, args=(cfg, storage, wake, stop, i)) for i in range(cfg.concurrency)]
    for t in threads:
        t.start()
    log_event(logging.INFO, "worker started", id=cfg.worker_id, concurrency=cfg.concurrency)
    for t in threads[2:]:
        t.join()


if __name__ == "__main__":
    main()
