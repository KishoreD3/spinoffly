import base64
import subprocess
import uuid

import pytest

from spinoffly_media import publish
from spinoffly_media.main import run_one
from spinoffly_media.publish import PublishError, PublishResult, Secrets, UncertainPublish
from spinoffly_media.steps import Context

KEY = base64.b64encode(bytes([7]) * 32).decode()
SECRETS = Secrets(KEY)
KINDS = ["post.publish"]


class FakePublisher:
    def __init__(self, outcome=None):
        self.calls = []
        self.outcome = outcome

    def publish(self, profile_key, request):
        self.calls.append((profile_key, request))
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return PublishResult("yt-123", "https://youtube.com/shorts/yt-123")


class NoStorage:
    def presigned_get(self, key, expires_seconds=3600):
        return f"https://signed/{key}"


def ctx_with(publisher):
    return Context(storage=NoStorage(), publisher=publisher, secrets=SECRETS, media_public_base_url="https://media.spinoffly.app")


@pytest.fixture
def post(db, video_row):
    """A clip with a finished render, its YouTube caption, a linked posting profile, and one due post."""
    db.execute("DELETE FROM jobs WHERE kind = 'post.publish'")
    ws, video = video_row["workspace_id"], video_row["video_id"]
    db.execute("UPDATE workspaces SET posting_profile_key_enc = %s WHERE id = %s", (SECRETS.encrypt("profile-abc"), ws))
    clip_id, version_id, post_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    db.execute(
        """INSERT INTO clips (id, video_id, title, start_seconds, end_seconds, score, status, render_status, render_key)
           VALUES (%s, %s, 'Rates 3x', 10, 40, 90, 'approved', 'ready', %s)""",
        (clip_id, video, f"renders/{ws}/{clip_id}.mp4"),
    )
    db.execute(
        "INSERT INTO clip_versions (id, clip_id, platform, language, hook, caption) VALUES (%s, %s, 'youtube', 'hinglish', %s, %s)",
        (version_id, clip_id, "Brands aapko kam pay kar rahe hain?", "Rate math jo koi nahi sikhata #creators"),
    )
    db.execute(
        """INSERT INTO posts (id, workspace_id, clip_id, clip_version_id, platform, language, title, caption, status, scheduled_at)
           VALUES (%s, %s, %s, %s, 'youtube', 'hinglish', %s, %s, 'scheduled', now() - interval '1 second')""",
        (post_id, ws, clip_id, version_id, "Brands aapko kam pay kar rahe hain?", "Rate math jo koi nahi sikhata #creators"),
    )
    db.execute("INSERT INTO jobs (kind, payload) VALUES ('post.publish', jsonb_build_object('postId', %s::text))", (str(post_id),))
    db.commit()
    yield {"id": str(post_id), "clip_id": str(clip_id), "workspace_id": ws}
    db.execute("DELETE FROM jobs WHERE kind IN ('post.publish', 'clip.render') AND payload->>'postId' = %s OR payload->>'clipId' = %s",
               (str(post_id), str(clip_id)))
    db.commit()


def post_state(db, post_id):
    return db.execute("SELECT status, error, external_post_id, post_url FROM posts WHERE id = %s", (post_id,)).fetchone()


def job_state(db, post_id):
    return db.execute(
        "SELECT status, attempts, run_after > now() + interval '5 seconds' FROM jobs WHERE kind = 'post.publish' AND payload->>'postId' = %s",
        (post_id,),
    ).fetchone()


def test_publishes_a_due_post(db, post):
    fake = FakePublisher()
    assert run_one(db, ctx_with(fake), "w", KINDS)
    status, error, external_id, url = post_state(db, post["id"])
    assert (status, error, external_id, url) == ("posted", None, "yt-123", "https://youtube.com/shorts/yt-123")
    profile_key, req = fake.calls[0]
    assert profile_key == "profile-abc"
    assert req.platform == "youtube" and req.title.startswith("Brands")
    assert req.video_url == f"https://media.spinoffly.app/renders/{post['workspace_id']}/{post['clip_id']}.mp4"
    assert job_state(db, post["id"])[0] == "succeeded"


def test_waits_for_the_final_render_without_using_attempts(db, post):
    db.execute("UPDATE clips SET render_status = 'rendering' WHERE id = %s", (post["clip_id"],))
    db.commit()
    fake = FakePublisher()
    assert run_one(db, ctx_with(fake), "w", KINDS)
    assert fake.calls == []
    assert post_state(db, post["id"])[0] == "scheduled"
    status, attempts, later = job_state(db, post["id"])
    assert (status, attempts, later) == ("queued", 0, True)


def test_queues_a_render_when_the_clip_was_never_rendered(db, post):
    db.execute("UPDATE clips SET render_status = 'none', render_key = NULL WHERE id = %s", (post["clip_id"],))
    db.commit()
    assert run_one(db, ctx_with(FakePublisher()), "w", KINDS)
    renders = db.execute("SELECT count(*) FROM jobs WHERE kind = 'clip.render' AND payload->>'clipId' = %s", (post["clip_id"],)).fetchone()[0]
    assert renders == 1
    assert db.execute("SELECT render_status FROM clips WHERE id = %s", (post["clip_id"],)).fetchone()[0] == "queued"


def test_defers_a_post_moved_later(db, post):
    db.execute("UPDATE posts SET scheduled_at = now() + interval '2 hours' WHERE id = %s", (post["id"],))
    db.commit()
    fake = FakePublisher()
    assert run_one(db, ctx_with(fake), "w", KINDS)
    assert fake.calls == []
    assert job_state(db, post["id"])[2] is True


def test_a_rejected_post_fails_with_the_reason_and_is_not_retried(db, post):
    fake = FakePublisher(PublishError("Video aspect ratio not supported", retryable=False))
    assert run_one(db, ctx_with(fake), "w", KINDS)
    status, error, *_ = post_state(db, post["id"])
    assert status == "failed" and error == "Video aspect ratio not supported"
    assert job_state(db, post["id"])[0] == "failed"


def test_a_service_outage_is_retried(db, post):
    fake = FakePublisher(PublishError("Service unavailable", retryable=True))
    assert run_one(db, ctx_with(fake), "w", KINDS)
    assert post_state(db, post["id"])[0] == "scheduled"
    status, attempts, later = job_state(db, post["id"])
    assert (status, attempts, later) == ("queued", 1, True)


def test_an_uncertain_send_is_never_repeated(db, post):
    fake = FakePublisher(UncertainPublish("read timeout"))
    assert run_one(db, ctx_with(fake), "w", KINDS)
    status, error, *_ = post_state(db, post["id"])
    assert status == "failed" and "Check youtube before you retry" in error
    assert job_state(db, post["id"])[0] == "failed"


def test_an_interrupted_publish_is_not_sent_again(db, post):
    db.execute("UPDATE posts SET status = 'publishing' WHERE id = %s", (post["id"],))
    db.commit()
    fake = FakePublisher()
    run_one(db, ctx_with(fake), "w", KINDS)
    assert fake.calls == []
    assert post_state(db, post["id"])[0] == "failed"


def test_needs_linked_accounts(db, post):
    db.execute("UPDATE workspaces SET posting_profile_key_enc = NULL WHERE id = %s", (post["workspace_id"],))
    db.commit()
    run_one(db, ctx_with(FakePublisher()), "w", KINDS)
    assert post_state(db, post["id"])[1] == "Connect your accounts in Settings, then retry."


def test_a_deleted_post_is_a_no_op(db, post):
    db.execute("DELETE FROM posts WHERE id = %s", (post["id"],))
    db.commit()
    fake = FakePublisher()
    assert run_one(db, ctx_with(fake), "w", KINDS)
    assert fake.calls == []


def test_publishing_jobs_wait_for_a_worker_with_the_key():
    from spinoffly_media.steps import available_kinds

    assert "post.publish" not in available_kinds(Context(storage=NoStorage()))
    assert "post.publish" in available_kinds(ctx_with(FakePublisher()))


# ---------- Ayrshare request and response ----------

def req(platform):
    return publish.PublishRequest(platform=platform, title="T" * 120, caption="Caption", video_url="https://m/x.mp4")


def test_youtube_goes_out_as_a_public_short_with_a_title():
    body = publish.ayrshare_body(req("youtube"))
    assert body["platforms"] == ["youtube"] and body["mediaUrls"] == ["https://m/x.mp4"]
    assert body["youTubeOptions"] == {"title": "T" * 100, "shorts": True, "visibility": "public"}
    assert publish.ayrshare_body(req("instagram"))["instagramOptions"] == {"shareReelsFeed": True}


def test_parses_profile_wrapped_success_and_tiktok_pending():
    ok = {"posts": [{"status": "success", "postIds": [{"platform": "instagram", "status": "success", "id": "ig1", "postUrl": "https://instagram.com/reel/1"}]}]}
    assert publish.parse_ayrshare(200, ok, "instagram") == PublishResult("ig1", "https://instagram.com/reel/1")
    pending = {"status": "success", "postIds": [{"platform": "tiktok", "status": "success", "id": "pending"}]}
    assert publish.parse_ayrshare(200, pending, "tiktok") == PublishResult(None, None)


def test_parses_errors_and_retryability():
    bad = {"status": "error", "errors": [{"platform": "youtube", "message": "Title required"}], "postIds": []}
    with pytest.raises(PublishError) as e:
        publish.parse_ayrshare(400, bad, "youtube")
    assert str(e.value) == "Title required" and not e.value.retryable
    with pytest.raises(PublishError) as e:
        publish.parse_ayrshare(503, {}, "youtube")
    assert e.value.retryable


def test_reads_secrets_written_by_the_api():
    """The API (Node) encrypts the profile key; the worker must read exactly that format."""
    script = (
        "const c=require('node:crypto');const k=Buffer.alloc(32,7);const iv=c.randomBytes(12);"
        "const x=c.createCipheriv('aes-256-gcm',k,iv);const b=Buffer.concat([x.update('profile-xyz','utf8'),x.final()]);"
        "process.stdout.write('v1:'+Buffer.concat([iv,b,x.getAuthTag()]).toString('base64'))"
    )
    try:
        stored = subprocess.run(["node", "-e", script], capture_output=True, text=True, check=True).stdout
    except FileNotFoundError:
        pytest.skip("node not installed")
    assert SECRETS.decrypt(stored) == "profile-xyz"


def test_x_and_facebook_use_ayrshare_names_and_reels():
    x = publish.ayrshare_body(req("x"))
    assert x["platforms"] == ["twitter"]
    fb = publish.ayrshare_body(req("facebook"))
    assert fb["platforms"] == ["facebook"] and fb["faceBookOptions"] == {"reels": True, "title": "T" * 120}
    ok = {"status": "success", "postIds": [{"platform": "twitter", "status": "success", "id": "17", "postUrl": "https://x.com/i/17"}]}
    assert publish.parse_ayrshare(200, ok, "x") == PublishResult("17", "https://x.com/i/17")
