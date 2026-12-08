"""Burned-in captions as an ASS subtitle file (rendered by libass inside FFmpeg).

Words appear 1–3 at a time in the lower third, with the spoken word highlighted, the way short-form
creators caption. The hook sits at the top for the first 3 seconds. Each word is set in the Noto font for
its script, so Hinglish, Hindi (Devanagari) and Tamil all render correctly.
"""
from __future__ import annotations

from dataclasses import dataclass

from .transcribe import Word

WIDTH, HEIGHT = 1080, 1920
MAX_WORDS = 3
MAX_CHARS = 18
MAX_GAP = 0.6
HOOK_SECONDS = 3.0

# ASS colours are &HAABBGGRR
WHITE = "&H00FFFFFF"
BLACK = "&H00000000"
SPARK = "&H003CC9FF"  # #FFC93C
SHADOW = "&H80000000"

STYLES = {
    #        size outline shadow border-style primary  outline  back    highlight
    "bold":    (84,   7,     0,     1,          WHITE,   BLACK,   SHADOW, SPARK),
    "minimal": (64,   0,     3,     1,          WHITE,   BLACK,   SHADOW, WHITE),
    "boxed":   (72,   14,    0,     3,          WHITE,   BLACK,   BLACK,  SPARK),
}


def font_for(text: str) -> str:
    for ch in text:
        if "ऀ" <= ch <= "ॿ":
            return "Noto Sans Devanagari"
        if "஀" <= ch <= "௿":
            return "Noto Sans Tamil"
    return "Noto Sans"


def _escape(text: str) -> str:
    return text.replace("\\", "/").replace("{", "(").replace("}", ")").replace("\n", " ").strip()


def _ts(seconds: float) -> str:
    seconds = max(0.0, seconds)
    cs = int(round(seconds * 100))
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


@dataclass(frozen=True)
class Chunk:
    words: tuple[Word, ...]

    @property
    def start(self) -> float:
        return self.words[0].start

    @property
    def end(self) -> float:
        return self.words[-1].end


def chunk_words(words: list[Word]) -> list[Chunk]:
    chunks: list[Chunk] = []
    current: list[Word] = []
    for w in words:
        too_long = len(" ".join(x.text for x in current + [w])) > MAX_CHARS
        if current and (len(current) >= MAX_WORDS or too_long or w.start - current[-1].end > MAX_GAP):
            chunks.append(Chunk(tuple(current)))
            current = []
        current.append(w)
        if w.text.endswith((".", "?", "!", "।", ",")):
            chunks.append(Chunk(tuple(current)))
            current = []
    if current:
        chunks.append(Chunk(tuple(current)))
    return chunks


def _line(words: tuple[Word, ...], highlight_index: int | None, base: str, highlight: str) -> str:
    parts = []
    for i, w in enumerate(words):
        colour = highlight if i == highlight_index else base
        font = font_for(w.text)
        if font == "Noto Sans":
            parts.append(f"{{\\fn{font}\\fscx100\\fscy100\\c{colour}}}{_escape(w.text).upper()}")
        else:  # Indic scripts have no capitals; set them 15% larger so they read at the same weight
            parts.append(f"{{\\fn{font}\\fscx115\\fscy115\\c{colour}}}{_escape(w.text)}")
    return " ".join(parts)


def build_ass(words: list[Word], style: str = "bold", hook: str | None = None, clip_seconds: float | None = None) -> str:
    """words: times relative to the clip start."""
    size, outline, shadow, border, primary, outline_c, back, highlight = STYLES.get(style, STYLES["bold"])
    header = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {WIDTH}
PlayResY: {HEIGHT}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Caption,Noto Sans,{size},{primary},{primary},{outline_c},{back},-1,0,0,0,100,100,0,0,{border},{outline},{shadow},2,80,80,520,1
Style: Hook,Noto Sans,76,&H001A0E0E,&H001A0E0E,{SPARK},{SPARK},-1,0,0,0,100,100,0,0,3,22,0,8,90,90,230,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    events: list[str] = []
    if hook and hook.strip():
        end = min(HOOK_SECONDS, clip_seconds or HOOK_SECONDS)
        events.append(f"Dialogue: 1,{_ts(0)},{_ts(end)},Hook,,0,0,0,,{{\\fn{font_for(hook)}}}{_escape(hook)}")

    chunks = chunk_words(words)
    for i, chunk in enumerate(chunks):
        # Hold each chunk until the next one starts if the pause is short, so text doesn't flicker.
        next_start = chunks[i + 1].start if i + 1 < len(chunks) else None
        chunk_end = next_start if next_start is not None and next_start - chunk.end < 0.4 else chunk.end + 0.15
        if style == "minimal":
            events.append(f"Dialogue: 0,{_ts(chunk.start)},{_ts(chunk_end)},Caption,,0,0,0,,{_line(chunk.words, None, primary, highlight)}")
            continue
        for j, w in enumerate(chunk.words):
            start = chunk.start if j == 0 else w.start
            end = chunk.words[j + 1].start if j + 1 < len(chunk.words) else chunk_end
            if end <= start:
                continue
            events.append(f"Dialogue: 0,{_ts(start)},{_ts(end)},Caption,,0,0,0,,{_line(chunk.words, j, primary, highlight)}")
    return header + "\n".join(events) + "\n"
