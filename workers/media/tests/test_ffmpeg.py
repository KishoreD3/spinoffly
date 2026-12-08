import os

from spinoffly_media import ffmpeg


def test_probe_reads_duration_and_size(sample_video):
    result = ffmpeg.probe(sample_video)
    assert 5.9 <= result.duration_seconds <= 6.1
    assert (result.width, result.height) == (1280, 720)
    assert result.has_audio


def test_extract_audio_makes_mono_16k_opus(sample_video, tmp_path):
    out = str(tmp_path / "a.ogg")
    ffmpeg.extract_audio(sample_video, out)
    info = ffmpeg.probe(out)
    assert info.width is None and info.has_audio
    assert os.path.getsize(out) < 60_000


def test_preview_is_480p(sample_video, tmp_path):
    out = str(tmp_path / "p.mp4")
    ffmpeg.make_preview(sample_video, out)
    info = ffmpeg.probe(out)
    assert info.height == 480 and info.width == 854


def test_probe_raises_on_bad_input(tmp_path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a video")
    try:
        ffmpeg.probe(str(bad))
    except ffmpeg.FFmpegError:
        return
    raise AssertionError("expected FFmpegError")
