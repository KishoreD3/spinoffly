import os
import shutil
import subprocess
import uuid

import pytest


@pytest.fixture(scope="session")
def sample_video(tmp_path_factory) -> str:
    """A 6-second 720p clip with a test pattern and a tone, made on the fly."""
    path = str(tmp_path_factory.mktemp("media") / "sample.mp4")
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y",
         "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=6",
         "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
         "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", path],
        check=True,
    )
    return path


class LocalStorage:
    """Stand-in for S3: 'keys' map to files in a temp folder."""

    def __init__(self, root: str, sources: dict[str, str]) -> None:
        self.root = root
        self.sources = sources
        self.uploaded: dict[str, str] = {}

    def presigned_get(self, key: str, expires_seconds: int = 3600) -> str:
        return self.sources[key]

    def upload(self, path: str, key: str, content_type: str) -> None:
        dest = os.path.join(self.root, key.replace("/", "_"))
        shutil.copyfile(path, dest)
        self.uploaded[key] = content_type
        self.sources[key] = dest  # later steps can read what earlier steps wrote

    def upload_bytes(self, data: bytes, key: str, content_type: str) -> None:
        dest = os.path.join(self.root, key.replace("/", "_"))
        with open(dest, "wb") as fh:
            fh.write(data)
        self.uploaded[key] = content_type
        self.sources[key] = dest

    def get_bytes(self, key: str) -> bytes:
        with open(self.sources[key], "rb") as fh:
            return fh.read()


@pytest.fixture(scope="session")
def long_video(tmp_path_factory) -> str:
    """70 seconds: long enough for real clip windows."""
    path = str(tmp_path_factory.mktemp("media") / "long.mp4")
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y",
         "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=15:duration=70",
         "-f", "lavfi", "-i", "sine=frequency=300:duration=70",
         "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-shortest", path],
        check=True,
    )
    return path


@pytest.fixture
def db():
    url = os.environ.get("DATABASE_URL")
    if not url:
        pytest.skip("DATABASE_URL not set")
    import psycopg

    with psycopg.connect(url) as conn:
        yield conn


@pytest.fixture
def video_row(db):
    user_id, ws_id, video_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    db.execute("INSERT INTO users (id, email) VALUES (%s, %s)", (user_id, f"{user_id}@test.dev"))
    # A paying creator: nothing is processed without a plan.
    db.execute("INSERT INTO workspaces (id, owner_id, name, plan) VALUES (%s, %s, 'Test', 'creator')", (ws_id, user_id))
    db.execute(
        "INSERT INTO videos (id, workspace_id, title, status, source_key) VALUES (%s, %s, 'Ep 1', 'processing', %s)",
        (video_id, ws_id, f"sources/{ws_id}/{video_id}.mp4"),
    )
    db.commit()
    yield {"workspace_id": str(ws_id), "video_id": str(video_id), "source_key": f"sources/{ws_id}/{video_id}.mp4"}
    db.execute("DELETE FROM users WHERE id = %s", (user_id,))
    db.commit()
