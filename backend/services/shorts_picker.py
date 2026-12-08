"""
Pick the best short moments of one video, straight from its transcript.

A moment is a run of whole sentences, 25 to 60 seconds long, that a viewer can
follow without the rest of the video. Everything here is deterministic: the
title and quote are the speaker's own words, so nothing can be invented, and the
limits (length, whole sentences, no overlap, at most three) are enforced in code.
"""
import re
from typing import Dict, List, Optional, Sequence

from .semantic_segmenter import Sentence, build_sentences, segment_semantically

# Stored with every set of picks; a set made by an older picker is picked again.
PICKER_VERSION = "moments-v4"

MIN_SECONDS = 25.0
MAX_SECONDS = 60.0
MAX_MOMENTS = 3
MIN_VIDEO_SECONDS = 60.0
# Two chosen moments are at least this far apart, so they never repeat each other.
MIN_GAP_SECONDS = 20.0
# Below this a moment is weak enough that showing fewer is better.
MIN_SCORE = 0.38
TITLE_CHARS = 64

_WORD = re.compile(r"[a-z0-9']+")
_STOP = frozenset("""
a an the and or but so if then than that this these those is are was were be been being am
i you he she it we they me him her us them my your his its our their of to in on at by for
with from as about into over after before up down out off not no do does did done have has
had will would can could should may might must just very really also too there here what
which who whom when where why how all any some more most other such only own same s t don
now ll re ve m d going go get got one like know think want let lets gonna kind sort thing
things actually basically okay ok yeah right well
""".split())

# Spoken sentences often open with one of these; it says nothing about whether the
# sentence stands alone, so the word after it is the one that is checked.
_OPENERS = frozenset("so and now okay ok well alright yeah yes see look basically actually".split())
# A sentence whose first real word is one of these leans on what was said before it:
# a pronoun with nothing to point at, a joining word, or a verb with its subject left out.
_LEANS_BACK = frozenset("""
but or because which that then also however though although yet nor it its it's
this these those they them he she his her their there here anyway otherwise instead
that's they're they've they'll he's she's
therefore thus hence meanwhile similarly likewise again like whereas maybe kind
is are was were of to in on at for with from by as than across between into
isn't aren't wasn't weren't doesn't don't didn't hasn't haven't hadn't won't wouldn't can't
couldn't shouldn't does did has had
""".split())
# A clip ending on one of these stops in the middle of a thought.
_LEFT_HANGING = frozenset("""
and but or so because the a an to of in on at for with if that which is are was were when
while as than then your my our their this these those very
""".split())
_HOOK = re.compile(
    r"^(what|how|why|when|where|who|have you|did you|do you|can you|imagine|let's|lets|here's|"
    r"here is|the (first|second|third|key|main|biggest|most|best|real|problem|reason|idea|goal)|"
    r"one of|if you|there are|there is|suppose|first|next|let me|in short)\b"
)
_PROMO = re.compile(
    r"subscribe|like button|hit the bell|notification bell|sponsor|link in the description|"
    r"in the description below|patreon|thanks for watching|thank you for watching|"
    r"see you in the next|welcome back|discount code|promo code|comment below|"
    r"leave a comment|don't forget to like|follow me on|check out my|hope this video|"
    r"hope you (enjoyed|liked|found)|for more such|that's it for|this was all about|this has been"
)
_GREETING = re.compile(r"^(hi|hey|hello|welcome|what's up|good (morning|evening|afternoon))\b")
_FILLER = re.compile(r"\b(um+|uh+|erm|you know|i mean)\b")
# Caption notes such as (Laughter) or [Music]: not the speaker's words.
_NOTE = re.compile(r"[\(\[][^)\]]{0,40}[\)\]]")
_SENTENCE_END = re.compile(r"[.?!][\"')\]]*$")
_ABBREVIATIONS = frozenset("mr mrs ms dr prof vs etc e.g i.e st jr sr inc ltd".split())
# Speech has a full stop every 15 to 25 words; far fewer means the captions carry no real punctuation.
WORDS_PER_FULL_STOP = 45
RUN_ON_WORDS = 70
# A moment whose last sentence only announces what comes next leaves the viewer with nothing.
_SETS_UP_NEXT = re.compile(
    r"\b(let's (dive|jump|get|look|talk|move|start|see|go)|let me (show|explain|walk)|"
    r"(first|second|third|next|number one|number two)( one| thing| up| bucket| step)? (is|are|we|let's|up)|"
    r"moving on|now let's|in the next|coming up|here's (how|what|why)|the (first|next) (one|thing|step|bucket))\b"
)
_COUNTS_BACK = re.compile(r"^(?:[a-z']+,? ){0,4}of (which|these|those|them)\b")
# An opening that only says what the speaker is about to do.
_ANNOUNCES = re.compile(
    r"\b(i will|i'll|i'm going to|i am going to|i want to|we will|we'll|we're going to|we are going to|let me|let's)"
    r"( quickly| briefly| just| first| now)? (explain|show|talk|tell|walk|cover|discuss|go over|go through|look at|"
    r"take a look|share|break down|teach|learn|see|dive|start|begin)\b|"
    r"\b(in this (video|lesson|tutorial|episode|lecture|session)|by the end of this)\b"
)
# A last sentence that draws the conclusion gives the moment its point.
_CONCLUDES = re.compile(
    r"^(?:(?:so|and|now|okay|well),? )*(so as you can see|that's why|that is why|that's the reason|that is the reason|that's exactly why|which means|"
    r"this means|that means|in short|in other words|the point is|the bottom line|this is why|this is how|that's how)\b"
)
# "..., right?" and "..., okay?" are statements said with a rising voice, not questions left open.
_TAG_QUESTION = re.compile(r"\b(right|okay|ok|yeah|no|you know|isn't it|correct)\?$")
# Talk that points at an earlier part of the video the viewer of the short never saw.
_POINTS_BACK = re.compile(
    r"\b(we (just )?(talked|spoke|discussed|covered|saw|looked)|as i (said|mentioned)|like i (said|mentioned)|"
    r"i (just )?(mentioned|showed)|what (i|we) just|(mentioned|said|showed) (earlier|before)|from earlier|in the (last|previous) (video|section|part))\b"
)


def _words(text: str) -> List[str]:
    return _WORD.findall(text.lower())


def _keywords(text: str) -> List[str]:
    return [w for w in _words(text) if w not in _STOP and len(w) >= 2]


def _first_real_word(text: str) -> str:
    """The first word after any opener such as "So" or "And now"."""
    for word in _words(text):
        if word not in _OPENERS:
            return word
    return ""


def _leans_back(text: str) -> bool:
    # "The first of which is ..." counts things the viewer was never shown.
    return _first_real_word(text) in _LEANS_BACK or bool(_COUNTS_BACK.match(text.strip().lower()))


def _open_question(text: str) -> bool:
    stripped = text.strip().lower()
    return stripped.endswith("?") and not _TAG_QUESTION.search(stripped)


def _clamp(value: float) -> float:
    return max(0.0, min(1.0, value))


def _ends_sentence(token: str) -> bool:
    if not _SENTENCE_END.search(token):
        return False
    core = token.rstrip("\"')]").rstrip(".?!").lower()
    # "Dr." and a lone initial end in a full stop without ending the sentence.
    return core not in _ABBREVIATIONS and not (len(core) == 1 and core.isalpha() and token.rstrip("\"')]").endswith("."))


def spoken_sentences(raw_segments: Sequence[Dict]) -> List[Sentence]:
    """
    The transcript as sentences, each with its own time span.

    Captions are cut for display width, so a sentence starts and ends in the middle
    of caption lines. Words are given times spread evenly over their line, then cut
    at the full stops, wherever in a line they fall. A transcript with too little
    punctuation to trust goes to the shared pause-based builder instead.
    """
    lines = []
    for entry in raw_segments or []:
        tokens = _NOTE.sub(" ", str(entry.get("text") or "")).split()
        start = entry.get("start", entry.get("start_time"))
        if not tokens or start is None:
            continue
        try:
            start = float(start)
            end = float(entry.get("end") or 0.0) or start + float(entry.get("duration") or 0.0)
        except (TypeError, ValueError):
            continue
        lines.append([tokens, start, max(end, start)])
    lines.sort(key=lambda line: line[1])
    for line, following in zip(lines, lines[1:]):
        line[2] = min(line[2], following[1]) if following[1] > line[1] else line[2]  # auto-captions overlap

    words = []
    for tokens, start, end in lines:
        step = (end - start) / len(tokens)
        words.extend((token, start + k * step, start + (k + 1) * step) for k, token in enumerate(tokens))
    if sum(1 for token, _, _ in words if _ends_sentence(token)) * WORDS_PER_FULL_STOP < len(words):
        return [s for s in build_sentences(raw_segments) if s.text.strip() and s.end > s.start]

    sentences, current = [], []
    for word in words:
        current.append(word)
        if _ends_sentence(word[0]) or len(current) >= RUN_ON_WORDS:
            sentences.append(Sentence(text=" ".join(w[0] for w in current), start=current[0][1], end=current[-1][2]))
            current = []
    if current:
        sentences.append(Sentence(text=" ".join(w[0] for w in current), start=current[0][1], end=current[-1][2]))
    return [s for s in sentences if s.end > s.start]


def _topic_starts(video_id: str, sentences: List[Sentence], embedder) -> set:
    """Indexes of the sentences that open a new topic, from the shared segmenter."""
    starts = {0}
    try:
        segments = segment_semantically(
            sentences, video_id=video_id, min_duration=MIN_SECONDS, max_duration=MAX_SECONDS, embedder=embedder,
        )
    except Exception as exc:
        # Moments are still whole sentences; only the topic preference is lost.
        print(f"[Shorts] Topic segmentation failed for {video_id or 'video'}: {exc}")
        return starts
    opening = {round(seg.start_time, 2) for seg in segments}
    for idx, sentence in enumerate(sentences):
        if round(sentence.start, 2) in opening:
            starts.add(idx)
    return starts


def captions_for(raw_segments: Sequence[Dict], start: float, duration: float) -> List[Dict]:
    """
    The caption lines spoken during a moment, timed from the moment's start. A line
    never runs into the next one (auto-captions overlap), and notes like [Music] are left out.
    """
    end = start + duration
    lines = []
    for entry in raw_segments:
        text = re.sub(r"\s+", " ", _NOTE.sub(" ", str(entry.get("text") or ""))).strip()
        begin = float(entry.get("start") or 0.0)
        until = float(entry.get("end") or 0.0) or begin + float(entry.get("duration") or 0.0)
        if not text or until <= start or begin >= end:
            continue
        lines.append({"start": max(begin, start) - start, "end": min(until, end) - start, "text": text[:200]})
    lines.sort(key=lambda line: line["start"])
    for line, following in zip(lines, lines[1:]):
        line["end"] = min(line["end"], following["start"])
    return [
        {"start": round(line["start"], 2), "end": round(line["end"], 2), "text": line["text"]}
        for line in lines if line["end"] - line["start"] >= 0.2
    ]


def _clip_end(sentences: List[Sentence], j: int) -> float:
    """Where the audio of sentence j stops: a little after its caption, never into the next sentence."""
    end = sentences[j].end + 0.3
    if j + 1 < len(sentences):
        nxt = sentences[j + 1].start
        if nxt > sentences[j].start + 1.0:
            end = min(end, nxt)
    return end


def _title(sentences: List[Sentence], focus: set) -> str:
    """The speaker's own sentence that says most about the subject, trimmed to fit."""
    def clean(sentence):
        return re.sub(r"\s+", " ", _NOTE.sub(" ", sentence.text)).strip()

    def weight(item):
        idx, sentence = item
        text = clean(sentence)
        words = _words(text)
        value = float(min(len(set(_keywords(text)) & focus), 3))
        if len(text) <= TITLE_CHARS:
            value += 0.75  # a whole sentence reads better than a trimmed one
        if _leans_back(text):
            value -= 2.0
        if text.endswith("?") or _ANNOUNCES.search(text.lower()):
            value -= 1.0
        if idx == 0:
            value += 0.5  # the title then matches the first thing heard
        return (value, -idx)

    usable = [(i, s) for i, s in enumerate(sentences) if len(_words(clean(s))) >= 4] or list(enumerate(sentences))
    text = clean(max(usable, key=weight)[1])
    text = re.sub(r"^((so|and|now|okay|ok|well|but|right|alright|all right|yeah|then)[, ]+)+", "", text, flags=re.I)
    text = re.sub(r"\s+", " ", text).strip(" ,;:-")
    if len(text) > TITLE_CHARS:
        cut = text[:TITLE_CHARS].rsplit(" ", 1)[0].rstrip(" ,;:-")
        # Never end the trimmed title on a word that only points forward.
        while cut and _words(cut)[-1:] and _words(cut)[-1] in _LEFT_HANGING and " " in cut:
            cut = cut.rsplit(" ", 1)[0].rstrip(" ,;:-")
        text = f"{cut}…"
    else:
        text = text.rstrip(".")
    return text[:1].upper() + text[1:] if text else "Moment"


def _score(sentences, i, j, start, end, topic_starts, query_keys, central, video_end, cased) -> Optional[Dict]:
    span = sentences[i:j + 1]
    spoken = " ".join(s.text.strip() for s in span)
    notes = len(_NOTE.findall(spoken))
    text = re.sub(r"\s+", " ", _NOTE.sub(" ", spoken)).strip()
    lowered = text.lower()
    words = _words(text)
    duration = end - start
    if not words or duration <= 0:
        return None

    opening = 0.5
    if i in topic_starts:
        opening += 0.3
    if _leans_back(span[0].text):
        opening -= 0.35
    # In a transcript written with capitals, a lower-case start is the middle of a sentence.
    if cased and span[0].text.strip()[:1].islower():
        opening -= 0.3
    if _HOOK.match(span[0].text.strip().lower()) or _open_question(span[0].text):
        opening += 0.2

    last = _words(span[-1].text)
    closing = 0.5
    last_sentence = j + 1 >= len(sentences)
    if last_sentence or (j + 1) in topic_starts:
        closing += 0.3
    if span[-1].text.strip()[-1:] in ".!" or _TAG_QUESTION.search(span[-1].text.strip().lower()):
        closing += 0.15
    if _CONCLUDES.match(span[-1].text.strip().lower()) and not _SETS_UP_NEXT.search(span[-1].text.lower()):
        closing += 0.2
    if not last_sentence and sentences[j + 1].start - sentences[j].end >= 0.6:
        closing += 0.1
    if last and last[-1] in _LEFT_HANGING:
        closing -= 0.4
    if _SETS_UP_NEXT.search(span[-1].text.lower()):
        closing -= 0.45
    # Ending on a question hands the answer to a part of the video the short does not have.
    left_open = _open_question(span[-1].text) or (j > i and _open_question(span[-2].text))
    if left_open:
        closing -= 0.3

    crossed = sum(1 for k in range(i + 1, j + 1) if k in topic_starts)
    one_thought = (1.0, 0.55, 0.2)[min(crossed, 2)]

    key_words = _keywords(text)
    keys = set(key_words)
    # Share of the moment's own words that are about the video's subject.
    on_subject = _clamp(sum(1 for w in key_words if w in central) / max(len(key_words), 1) / 0.3) if central else 0.5
    if query_keys:
        matched = len(keys & query_keys) / len(query_keys)
        relevance = 0.6 * matched + 0.4 * on_subject
    else:
        relevance = on_subject

    pace = len(words) / duration
    density = _clamp(1.0 - abs(pace - 2.7) / 1.8)
    density *= 1.0 - _clamp(len(_FILLER.findall(lowered)) / max(len(words), 1) * 12)

    length = 1.0 if 28.0 <= duration <= 50.0 else _clamp(1.0 - min(abs(duration - 28.0), abs(duration - 50.0)) / 12.0)

    score = (
        0.22 * _clamp(opening) + 0.16 * _clamp(closing) + 0.18 * one_thought
        + 0.24 * relevance + 0.10 * density + 0.10 * length
    )
    if _PROMO.search(lowered):
        score -= 0.35
    if _POINTS_BACK.search(lowered):
        score -= 0.12
    if left_open:
        score -= 0.06
    # Opening by saying what is about to be explained: the short is over before it is.
    if _ANNOUNCES.search(span[0].text.lower()):
        score -= 0.1
    # Laughter, applause or music in the captions: the moment leans on the room, not the words.
    score -= min(0.24, 0.08 * notes)
    if start < 10.0 and _GREETING.match(span[0].text.strip().lower()):
        score -= 0.2
    # The sign-off at the very end of a video is rarely a moment worth keeping.
    if video_end - end < 8.0 and video_end > 180.0:
        score -= 0.1

    return {
        "i": i, "j": j, "start": start, "end": end, "text": text, "score": round(score, 4),
        "parts": {
            "opening": round(_clamp(opening), 2), "closing": round(_clamp(closing), 2),
            "one_thought": one_thought, "relevance": round(relevance, 2),
            "matches_search": bool(query_keys) and bool(keys & query_keys),
        },
    }


def pick_moments(
    raw_segments: Sequence[Dict],
    video_id: str = "",
    query: str = "",
    video_title: str = "",
    embedder=None,
    max_moments: int = MAX_MOMENTS,
) -> List[Dict]:
    """
    The best moments of a video, best first. Returns [] when the transcript has
    no stretch of 25 to 60 seconds made of whole sentences.
    """
    sentences = spoken_sentences(raw_segments)
    if not sentences:
        return []
    video_end = max(s.end for s in sentences)
    topic_starts = _topic_starts(video_id, sentences, embedder)

    counts: Dict[str, int] = {}
    for sentence in sentences:
        for word in set(_keywords(sentence.text)):
            counts[word] = counts.get(word, 0) + 1
    central = {w for w, _ in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:14] if counts[w] > 1}
    central |= set(_keywords(video_title))
    query_keys = set(_keywords(query))
    cased = sum(1 for s in sentences if s.text.strip()[:1].isupper()) > 0.6 * len(sentences)

    scored = []
    for i in range(len(sentences)):
        start = max(0.0, sentences[i].start)
        for j in range(i, len(sentences)):
            end = _clip_end(sentences, j)
            if end - start > MAX_SECONDS:
                break
            if end - start < MIN_SECONDS:
                continue
            cand = _score(sentences, i, j, start, end, topic_starts, query_keys, central, video_end, cased)
            if cand:
                scored.append(cand)
    scored.sort(key=lambda c: (-c["score"], c["start"]))

    chosen: List[Dict] = []
    for cand in scored:
        if len(chosen) >= max(1, min(max_moments, MAX_MOMENTS)):
            break
        if chosen and cand["score"] < MIN_SCORE:
            break
        if any(cand["start"] < c["end"] + MIN_GAP_SECONDS and c["start"] < cand["end"] + MIN_GAP_SECONDS for c in chosen):
            continue
        chosen.append(cand)

    focus = central | query_keys
    moments = []
    for rank, cand in enumerate(chosen):
        start = round(cand["start"], 2)
        duration = round(min(MAX_SECONDS, cand["end"] - cand["start"]), 2)
        moments.append({
            # Named by its position in the video, so the same moment always gets the same file.
            "id": f"m{int(round(start * 1000))}x{int(round(duration * 1000))}",
            "index": rank,
            "title": _title(sentences[cand["i"]:cand["j"] + 1], focus),
            "text": cand["text"],
            "start_time": start,
            "duration_seconds": duration,
            "video_id": video_id,
            "score": cand["score"],
            "matches_search": cand["parts"]["matches_search"],
            "captions": captions_for(raw_segments, start, duration),
        })
    return moments
