from spinoffly_media import ranking, transcribe
from spinoffly_media.ranking import Candidate
from spinoffly_media.transcribe import Segment, Word


def segs(n, length=4.0):
    return [Segment(i * length, i * length + length - 0.2, f"s{i}") for i in range(n)]


def cand(a, b, score=70, fmt="story", title="t"):
    return Candidate(a, b, title, score, ["r"], fmt, "topic")


def test_windows_snap_to_sentences_and_respect_length():
    s = segs(30)
    assert ranking.to_window(cand(0, 4), s) == (0.0, 20.05)  # 19.8 s + breathing room
    assert ranking.to_window(cand(0, 1), s) is None  # 7.8 s: too short
    assert ranking.to_window(cand(0, 25), s) is None  # too long
    assert ranking.to_window(cand(5, 2), s) is None  # reversed
    assert ranking.to_window(cand(0, 99), s) is None  # out of range


def test_no_history_means_no_shift():
    assert ranking.format_adjustments({}) == {}
    assert ranking.format_adjustments({"list": (0, 0)})["list"] == 0


def test_skips_push_a_format_down_and_approvals_up():
    adj = ranking.format_adjustments({"list": (0, 6), "question": (6, 0)})
    assert adj["list"] < -9 and adj["question"] > 9


def test_rank_drops_overlaps_and_keeps_best():
    s = segs(30)
    out = ranking.rank([cand(0, 4, 90, title="a"), cand(1, 5, 85, title="overlaps a"), cand(6, 10, 60, title="b")], s, {})
    assert [c.title for c in out] == ["a", "b"]


def test_rank_explains_history_based_changes():
    s = segs(30)
    out = ranking.rank([cand(0, 4, 80, fmt="list")], s, {"list": (0, 8)})
    assert out[0].score < 80 and "skipped often" in out[0].reasons[0]


def test_segments_split_on_punctuation_and_pauses():
    words = [Word("Kya", 0, 0.3), Word("baat", 0.4, 0.7), Word("hai?", 0.8, 1.0), Word("Haan", 2.5, 2.8), Word("ji", 2.9, 3.1)]
    out = transcribe.to_segments(words)
    assert [s.text for s in out] == ["Kya baat hai?", "Haan ji"]


def test_stitch_shifts_each_chunk_by_its_offset():
    out = transcribe.stitch([[Word("a", 1.0, 1.5)], [Word("b", 0.5, 0.9)]], [0.0, 600.0])
    assert [(w.text, w.start) for w in out] == [("a", 1.0), ("b", 600.5)]


def test_split_audio_offsets(long_video, tmp_path, monkeypatch):
    from spinoffly_media import ffmpeg

    audio = str(tmp_path / "a.ogg")
    ffmpeg.extract_audio(long_video, audio)
    monkeypatch.setattr(transcribe, "CHUNK_SECONDS", 20)
    chunks = transcribe.split_audio(audio, str(tmp_path))
    assert len(chunks) == 4
    offsets = [o for _, o in chunks]
    assert offsets[0] == 0 and all(abs(o - 20 * i) < 0.5 for i, o in enumerate(offsets))
