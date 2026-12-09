import json
import os
import subprocess

import pytest
from conftest import LocalStorage

from spinoffly_media import captions, facetrack, ffmpeg
from spinoffly_media.main import run_one
from spinoffly_media.steps import Context
from spinoffly_media.transcribe import Word

REPO = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
PHOTO = os.path.join(REPO, "apps", "web", "public", "images", "creator-1.webp")


# ---------- crop geometry ----------

def test_crop_box_landscape_portrait_and_tall():
    assert facetrack.crop_box(1920, 1080) == (606, 1080, 0)
    assert facetrack.crop_box(1080, 1920) == (1080, 1920, 0)
    assert facetrack.crop_box(720, 1600) == (720, 1280, 160)


def test_no_face_means_centre_crop():
    assert facetrack.plan_shots([None] * 10, 1920, 1080) == [facetrack.Shot(0.0, 656)]


def test_steady_speaker_is_one_shot():
    assert len(facetrack.plan_shots([0.3] * 20, 1920, 1080)) == 1


def test_speaker_change_cuts_once_and_ignores_a_blip():
    centres = [0.25] * 10 + [0.75] + [0.25] * 5 + [0.75] * 12  # one-frame blip, then a real move
    shots = facetrack.plan_shots(centres, 1920, 1080)
    assert len(shots) == 2
    assert shots[0].x < shots[1].x
    assert 7.0 <= shots[1].start <= 8.5


def test_crop_expression_is_a_step_function():
    shots = [facetrack.Shot(0.0, 100), facetrack.Shot(4.5, 900), facetrack.Shot(9.0, 300)]
    assert facetrack.crop_x_expression(shots) == "if(lt(t,4.5),100,if(lt(t,9.0),900,300))"
    assert facetrack.crop_x_expression([facetrack.Shot(0.0, 42)]) == "42"


def test_detects_a_real_face_on_the_left(tmp_path):
    """A photo placed on the left of a wide frame: the tracker should put the crop on the left."""
    video = str(tmp_path / "left.mp4")
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=gray:s=1920x1080:d=3", "-loop", "1", "-t", "3", "-i", PHOTO,
         "-filter_complex", "[1]scale=-2:1080[p];[0][p]overlay=x=80:y=0", "-c:v", "libx264", "-preset", "ultrafast", video],
        check=True,
    )
    centres = facetrack.sample_face_centres(video, 0.0, 3.0, 1920, 1080)
    assert any(c is not None for c in centres)
    shots = facetrack.plan_shots(centres, 1920, 1080)
    assert shots[0].x < (1920 - 606) // 2  # left of centre
    # Thumbnails and the editor preview use the same framing.
    assert facetrack.crop_position(video, 0.0, 3.0, 1920, 1080) < 0.5
    thumb = str(tmp_path / "t.webp")
    ffmpeg.frame_webp(video, 1.0, thumb, crop_position=0.0)
    assert os.path.getsize(thumb) > 0


# ---------- captions ----------

def words(*pairs):
    return [Word(t, s, s + 0.35) for t, s in pairs]


def test_chunks_break_on_count_length_gaps_and_punctuation():
    w = words(("Kya", 0.0), ("aapko", 0.4), ("pata", 0.8), ("hai?", 1.2), ("Brands", 1.6), ("pay", 3.0))
    chunks = captions.chunk_words(w)
    assert [[x.text for x in c.words] for c in chunks] == [["Kya", "aapko", "pata"], ["hai?"], ["Brands"], ["pay"]]


def test_each_word_gets_its_highlight_and_scripts_get_their_fonts():
    ass = captions.build_ass(words(("क्या", 0.0), ("brand", 0.4), ("{pay}", 0.8)), "bold", "Rate math", 10.0)
    assert ass.count("Style: Caption") == 1 and "Dialogue: 1,0:00:00.00,0:00:03.00,Hook" in ass
    caption_lines = [line for line in ass.splitlines() if line.startswith("Dialogue: 0")]
    assert len(caption_lines) == 3  # one per highlighted word
    assert "\\fnNoto Sans Devanagari" in ass and "(PAY)" in ass  # script font; braces escaped
    assert captions.SPARK in caption_lines[1]


def test_minimal_style_has_no_per_word_highlight():
    ass = captions.build_ass(words(("one", 0.0), ("two", 0.4)), "minimal", None, 5.0)
    assert len([line for line in ass.splitlines() if line.startswith("Dialogue")]) == 1


# ---------- full render through the queue ----------

def test_render_job_makes_a_vertical_captioned_clip(db, video_row, long_video, tmp_path):
    vid, ws = video_row["video_id"], video_row["workspace_id"]
    words_key = f"transcripts/{ws}/{vid}.json"
    storage = LocalStorage(str(tmp_path), {video_row["source_key"]: long_video})
    storage.upload_bytes(json.dumps([{"t": f"word{i}", "s": i * 0.5, "e": i * 0.5 + 0.4} for i in range(130)]).encode(),
                         words_key, "application/json")
    db.execute("UPDATE videos SET width = 640, height = 360 WHERE id = %s", (vid,))
    db.execute("INSERT INTO transcripts (video_id, language, words_key) VALUES (%s, 'hinglish', %s)", (vid, words_key))
    clip_id = db.execute(
        """INSERT INTO clips (video_id, title, start_seconds, end_seconds, score, edit)
           VALUES (%s, 'Rate math', 10, 32, 80, '{"captionStyle": "boxed", "hook": "Rate math, explained"}') RETURNING id""",
        (vid,),
    ).fetchone()[0]
    db.execute("INSERT INTO jobs (kind, video_id, payload) VALUES ('clip.render', %s, jsonb_build_object('clipId', %s::text))",
               (vid, str(clip_id)))
    db.commit()

    assert run_one(db, Context(storage=storage), "test-worker")
    status, key = db.execute("SELECT render_status, render_key FROM clips WHERE id = %s", (clip_id,)).fetchone()
    render_cost = db.execute("SELECT paise FROM usage_costs WHERE clip_id = %s AND kind = 'render'", (clip_id,)).fetchone()
    assert render_cost and render_cost[0] >= 1
    assert status == "ready" and key.startswith(f"renders/{ws}/{clip_id}")

    out = storage.sources[key]
    info = ffmpeg.probe(out)
    assert (info.width, info.height) == (1080, 1920)
    assert 21.5 <= info.duration_seconds <= 22.5
    assert info.has_audio


@pytest.mark.parametrize("style", ["bold", "minimal", "boxed"])
def test_all_caption_styles_render(style, long_video, tmp_path):
    ass = str(tmp_path / "c.ass")
    with open(ass, "w", encoding="utf-8") as fh:
        fh.write(captions.build_ass(words(("Kya", 0.2), ("aapko", 0.6), ("क्या", 1.0), ("தமிழ்", 1.4)), style, "Hook", 3.0))
    out = str(tmp_path / f"{style}.mp4")
    ffmpeg.render_vertical(long_video, 1.0, 3.0, 202, 360, 0, "219", ass, os.path.join(
        os.path.dirname(captions.__file__), "fonts"), out)
    assert ffmpeg.probe(out).height == 1920
