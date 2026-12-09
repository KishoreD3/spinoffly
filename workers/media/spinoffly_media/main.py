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
from .steps import Context
from .storage import S3Storage

log = logging.getLogger("spinoffly.worker")


def log_event(level: int, message: str, **fields: object) -> None:
    log.log(level, json.dumps({"message": message, **fields}))


def run_one(conn: psycopg.Connection, ctx: Context, worker_id: str, kinds: list[str] | None = None) -> bool:
    """Claim and run a single job. Returns False when the queue had nothing ready."""
    job = queue.claim(conn, worker_id, kinds or steps.available_kinds(ctx))
    if job is None:
        return False
    started = time.monotonic()
    try:
        follow_ups = steps.HANDLERS[job.kind](conn, ctx, job)
    except queue.Defer as wait:
        conn.rollback()
        queue.defer(conn, job, wait.seconds, str(wait))
        log_event(logging.INFO, "job deferred", job=job.id, kind=job.kind, seconds=round(wait.seconds), reason=str(wait))
        return True
    except Exception as exc:  # noqa: BLE001 - every failure is recorded and retried
        conn.rollback()
        permanent = isinstance(exc, queue.Permanent)
        message = str(exc) if permanent else f"{type(exc).__name__}: {exc}"
        will_retry = queue.fail(conn, job, message, permanent=permanent)
        log_event(logging.WARNING, "job failed", job=job.id, kind=job.kind, attempt=job.attempts,
                  retry=will_retry, error=str(exc)[:300])
        if not will_retry:
            steps.on_permanent_failure(conn, job, message)
            if job.video_id:
                steps.settle_video(conn, job.video_id)
        return True
    queue.succeed(conn, job, follow_ups)
    if job.video_id:
        steps.settle_video(conn, job.video_id)
    log_event(logging.INFO, "job done", job=job.id, kind=job.kind, ms=round((time.monotonic() - started) * 1000))
    return True


def build_context(cfg: Config) -> Context:
    ctx = Context(storage=S3Storage(cfg))
    if cfg.sarvam_api_key:
        from .transcribe import SarvamTranscriber

        ctx.transcriber = SarvamTranscriber(cfg.sarvam_api_key)
    else:
        log_event(logging.WARNING, "SARVAM_API_KEY not set: transcription jobs will wait in the queue")
    if cfg.anthropic_api_key:
        from .ai import ClaudeClipWriter

        ctx.writer = ClaudeClipWriter(cfg.anthropic_api_key, cfg.find_model, cfg.caption_model)
    else:
        log_event(logging.WARNING, "ANTHROPIC_API_KEY not set: clip finding and caption jobs will wait in the queue")
    if cfg.ayrshare_api_key and cfg.secrets_key:
        from .publish import AyrsharePublisher, Secrets

        ctx.publisher = AyrsharePublisher(cfg.ayrshare_api_key, base_url=cfg.ayrshare_base_url)
        ctx.secrets = Secrets(cfg.secrets_key)
    else:
        log_event(logging.WARNING, "AYRSHARE_API_KEY or SECRETS_KEY not set: scheduled posts will wait in the queue")
    ctx.media_public_base_url = cfg.media_public_base_url
    return ctx


def _worker_loop(cfg: Config, ctx: Context, wake: threading.Event, stop: threading.Event, n: int) -> None:
    worker_id = f"{cfg.worker_id}-{n}"
    kinds = steps.available_kinds(ctx)
    with psycopg.connect(cfg.database_url) as conn:
        while not stop.is_set():
            try:
                if run_one(conn, ctx, worker_id, kinds):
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
    from .usage import margin_problems

    if problems := margin_problems():
        raise SystemExit("Plans could lose money: " + "; ".join(problems))
    cfg = Config.from_env()
    ctx = build_context(cfg)
    wake, stop = threading.Event(), threading.Event()

    def shutdown(*_: object) -> None:
        log_event(logging.INFO, "shutting down after current jobs")
        stop.set()
        wake.set()

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)

    threads = [threading.Thread(target=_listener, args=(cfg, wake, stop), daemon=True),
               threading.Thread(target=_reaper, args=(cfg, stop), daemon=True)]
    threads += [threading.Thread(target=_worker_loop, args=(cfg, ctx, wake, stop, i)) for i in range(cfg.concurrency)]
    for t in threads:
        t.start()
    log_event(logging.INFO, "worker started", id=cfg.worker_id, concurrency=cfg.concurrency,
              kinds=steps.available_kinds(ctx))
    for t in threads[2:]:
        t.join()


if __name__ == "__main__":
    main()
