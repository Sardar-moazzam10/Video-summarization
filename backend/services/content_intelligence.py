"""Deterministic content semantics and rich-output planning.

This module deliberately does not summarize.  It cleans the selector's frozen
evidence, preserves its metadata, and ranks source-attested text for downstream
DistilBART input and structured output.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import re
from time import perf_counter
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

import numpy as np

from .manifest_boundary_repair import non_content_hits
from .text_normalization import NON_SPEECH_CUE, sanitize_asr_fragment, topic_keyphrase, sanitize_summary_text


_SENTENCE_SPLIT = re.compile(r"(?<=[.!?])\s+")
_WORD = re.compile(r"\b[\w'-]+\b", re.UNICODE)
_DIALOGUE_MARKER = re.compile(
    r"(?:^|\s)(?:i|you|we|he|she|they|sir|madam|hey|hello|yes|no|okay|please|thank you)\b",
    re.I,
)
_CONVERSATIONAL_CUE = re.compile(
    r"\b(?:sir|madam|hey|hello|yes|no|okay|please|thank you|excuse me)\b",
    re.I,
)
_EXPLANATORY_MARKER = re.compile(
    r"\b(?:means|defined as|because|therefore|for example|results? in|causes?|"
    r"method|process|step|recommend|conclusion|evidence|study|research)\b",
    re.I,
)
_QUESTION = re.compile(r"\?\s*$")
_SPEAKER_PREFIX = re.compile(r"^\s*[A-Z][\w .'-]{0,24}:\s+")
_QUOTE = re.compile(r"(?:^|\s)[\"'“”]|[\"'“”](?:\s|$)")
_INCOMPLETE_END = re.compile(
    r"\b(?:and|or|but|because|so|that|which|who|when|while|if|to|of|for|with)\s*$",
    re.I,
)
_FIRST_SECOND_PERSON = re.compile(r"\b(?:i|me|my|mine|you|your|yours|we|us|our|ours)\b", re.I)
_HONORIFIC_BREAK = re.compile(r"\b(Mr|Mrs|Ms|Dr|Prof)\.\s+(?=[A-Z])")
_BAD_TOPIC = re.compile(
    r"^(?:i(?:'m| am)?|you(?:'re| are)?|we(?:'re| are)?|let'?s|please|turn|go|come|"
    r"look|okay|yes|no|hey|hello)\b",
    re.I,
)


@dataclass
class ContentTypeResult:
    content_type: str
    confidence: float
    signals: Dict[str, float]


@dataclass
class ContentBlock:
    clean_text: str
    video_id: str
    start_time: float
    end_time: float
    manifest_positions: List[int]
    concepts: List[str] = field(default_factory=list)
    knowledge_units: List[str] = field(default_factory=list)
    importance: float = 0.0


@dataclass
class ContentPlan:
    content_type: str
    confidence: float
    blocks: List[ContentBlock]

    @property
    def bart_input(self) -> str:
        return "\n\n".join(block.clean_text for block in self.blocks if block.clean_text)


def _words(text: str) -> List[str]:
    return _WORD.findall(text or "")


def _item_value(item: Any, name: str, default=None):
    return item.get(name, default) if isinstance(item, dict) else getattr(item, name, default)


def detect_content_type(
    segments: Sequence,
    titles: Optional[Sequence[str]] = None,
    structural_segments: Optional[Sequence] = None,
) -> ContentTypeResult:
    """Classify organization style without losing pre-consolidation turns."""
    semantic_texts = [str(_item_value(item, "text", "")).strip() for item in segments or ()]
    semantic_texts = [text for text in semantic_texts if text]
    if structural_segments is not None:
        structural = list(structural_segments)
    else:
        # Compatibility fallback for callers that only possess consolidated
        # text: recover punctuation-delimited utterances without pretending
        # they are the preferred raw caption structure.
        structural = [
            {"text": utterance}
            for text in semantic_texts
            for utterance in re.split(r"(?<=[.!?])\s+", text)
            if utterance.strip()
        ]
    structural_pairs = [
        (item, str(_item_value(item, "text", "")).strip()) for item in structural
    ]
    structural_pairs = [(item, text) for item, text in structural_pairs if text]
    structural = [item for item, _text in structural_pairs]
    texts = [text for _item, text in structural_pairs]
    if not texts or not semantic_texts:
        return ContentTypeResult("explanatory", 0.0, {})

    word_counts = [len(_words(text)) for text in texts]
    short = sum(count <= 12 for count in word_counts) / len(texts)
    dialogue = sum(bool(_DIALOGUE_MARKER.search(text)) for text in texts) / len(texts)
    questions = sum(bool(_QUESTION.search(text)) for text in texts) / len(texts)
    speakers = sum(bool(_SPEAKER_PREFIX.search(text)) for text in texts) / len(texts)
    quotes = sum(bool(_QUOTE.search(text)) for text in texts) / len(texts)
    first_second = sum(bool(_FIRST_SECOND_PERSON.search(text)) for text in texts) / len(texts)
    semantic_sentences = [
        sentence
        for text in semantic_texts
        for sentence in re.split(r"(?<=[.!?])\s+", text)
        if sentence.strip()
    ]
    explanatory = sum(
        bool(_EXPLANATORY_MARKER.search(text)) for text in semantic_sentences
    ) / max(len(semantic_sentences), 1)
    total_words = max(sum(word_counts), 1)
    conversation_density = min(
        1.0,
        sum(len(_CONVERSATIONAL_CUE.findall(text)) for text in texts) / total_words * 10.0,
    )
    title_text = " ".join(titles or ()).casefold()
    title_dialogue = float(bool(re.search(r"\b(dialogue|conversation|episode|scene|story|interview|drama)\b", title_text)))

    comparable_pairs = rapid_pairs = response_pairs = 0
    for left_item, right_item, left_text, right_text in zip(structural, structural[1:], texts, texts[1:]):
        left_source = str(_item_value(left_item, "video_id", ""))
        right_source = str(_item_value(right_item, "video_id", ""))
        if left_source and right_source and left_source != right_source:
            continue
        left_end = float(_item_value(left_item, "end_time", _item_value(left_item, "start", 0.0)) or 0.0)
        right_start = float(_item_value(right_item, "start_time", _item_value(right_item, "start", 0.0)) or 0.0)
        gap = right_start - left_end
        if gap < -0.25 or gap > 3.0:
            continue
        comparable_pairs += 1
        if gap <= 1.25 and len(_words(left_text)) <= 16 and len(_words(right_text)) <= 16:
            rapid_pairs += 1
        if _QUESTION.search(left_text) and len(_words(right_text)) <= 16:
            response_pairs += 1
    rapid = rapid_pairs / max(comparable_pairs, 1)
    question_response = response_pairs / max(comparable_pairs, 1)
    structural_score = (
        0.28 * short + 0.20 * first_second + 0.14 * conversation_density
        + 0.13 * rapid + 0.13 * questions + 0.07 * question_response
        + 0.05 * speakers
    )
    semantic_dialogue = sum(bool(_DIALOGUE_MARKER.search(text)) for text in semantic_texts) / len(semantic_texts)

    narrative_score = (
        0.76 * structural_score + 0.16 * semantic_dialogue
        + 0.03 * quotes + 0.05 * title_dialogue - 0.32 * explanatory
    )
    content_type = "narrative" if narrative_score >= 0.43 else "explanatory"
    distance = abs(narrative_score - 0.43)
    confidence = min(0.99, 0.50 + distance * 1.6)
    return ContentTypeResult(content_type, round(confidence, 4), {
        "short_utterance_ratio": round(short, 4),
        "dialogue_marker_ratio": round(dialogue, 4),
        "question_ratio": round(questions, 4),
        "speaker_prefix_ratio": round(speakers, 4),
        "first_second_person_ratio": round(first_second, 4),
        "rapid_adjacent_utterance_ratio": round(rapid, 4),
        "question_response_ratio": round(question_response, 4),
        "conversation_cue_density": round(conversation_density, 4),
        "explanatory_marker_ratio": round(explanatory, 4),
        "structural_score": round(structural_score, 4),
        "structural_segment_count": float(len(texts)),
        "semantic_segment_count": float(len(semantic_texts)),
        "narrative_score": round(narrative_score, 4),
    })


def _clean_evidence(text: str) -> str:
    clean = re.sub(
        r"\[(?:noise|inaudible|music|applause|silence|laughter)\]",
        " ",
        str(text or ""),
        flags=re.I,
    )
    clean = re.sub(r"\b(\w+)(?:\s+\1){2,}\b", r"\1", clean, flags=re.I)
    clean = _HONORIFIC_BREAK.sub(r"\1 ", clean)
    clean = re.sub(r"\s+([,.;!?])", r"\1", clean)
    return " ".join(clean.split()).strip()


def _is_strong_continuation(left: ContentBlock, right_text: str, right: Dict[str, Any]) -> bool:
    """Merge only obvious repaired-clause continuations, never generic similarity."""
    if left.video_id != str(right.get("video_id", "")):
        return False
    if float(right.get("start_time", 0.0)) - left.end_time > 0.75:
        return False
    current_evidence = right.get("start_boundary_evidence") or {}
    explicit_incomplete = (
        current_evidence.get("is_complete") is False
        or bool(_INCOMPLETE_END.search(left.clean_text))
        or (left.clean_text and left.clean_text[-1] not in ".!?" and right_text[:1].islower())
    )
    return bool(explicit_incomplete)


def build_content_plan(
    evidence: Sequence[Dict[str, Any]],
    content_type: str,
    confidence: float = 0.0,
) -> ContentPlan:
    """Clean frozen evidence without inventing, paraphrasing, or broad reordering."""
    blocks: List[ContentBlock] = []
    seen = set()
    for position, item in enumerate(evidence or ()):
        text = _clean_evidence(str(item.get("text", "")))
        if len(_words(text)) < 4 and not (
            content_type == "narrative" and text[-1:] in ".!?" and _words(text)
        ):
            continue
        normalized = re.sub(r"\W+", " ", text.casefold()).strip()
        if not normalized or normalized in seen:
            continue
        seen.add(normalized)
        if blocks and _is_strong_continuation(blocks[-1], text, item):
            previous = blocks[-1]
            previous.clean_text = f"{previous.clean_text} {text}".strip()
            previous.end_time = float(item.get("end_time", previous.end_time))
            previous.manifest_positions.append(int(item.get("order", position)))
            previous.concepts = list(dict.fromkeys(previous.concepts + list(item.get("canonical_concepts", ()) or ())))
            previous.knowledge_units = list(dict.fromkeys(previous.knowledge_units + list(item.get("knowledge_units", ()) or ())))
            continue

        density = float(item.get("information_density", 0.0) or 0.0)
        filler = float(item.get("filler_penalty", 0.0) or 0.0)
        query = float(item.get("query_relevance", 0.0) or 0.0)
        importance = max(0.0, 0.45 * density + 0.35 * query + 0.20 * (1.0 - min(filler, 1.0)))
        blocks.append(ContentBlock(
            clean_text=text,
            video_id=str(item.get("video_id", "")),
            start_time=float(item.get("start_time", 0.0)),
            end_time=float(item.get("end_time", item.get("start_time", 0.0))),
            manifest_positions=[int(item.get("order", position))],
            concepts=list(dict.fromkeys(item.get("canonical_concepts", ()) or item.get("covered_concepts", ()) or ())),
            knowledge_units=list(dict.fromkeys(item.get("knowledge_units", ()) or ())),
            importance=importance,
        ))
    return ContentPlan(content_type, confidence, blocks)


def _split_sentences(text: str) -> List[str]:
    return [sentence.strip() for sentence in _SENTENCE_SPLIT.split(text.strip())
            if len(_words(sentence)) >= 5]


def _narrative_chapters(sentences: Sequence[str]) -> List[Dict[str, Any]]:
    if not sentences:
        return []
    target = min(5, max(2, round(len(sentences) ** 0.5))) if len(sentences) > 2 else 1
    size = max(1, int(np.ceil(len(sentences) / target)))
    chapters = []
    for start in range(0, len(sentences), size):
        group = list(sentences[start:start + size])
        label = topic_keyphrase(group[:1], exclude=[chapter["title"] for chapter in chapters])
        if not _valid_topic(label):
            label = " ".join(_words(group[0])[:6])
        clean_text = sanitize_summary_text(" ".join(group))
        chapters.append({
            "title": chapter_label(label)[:80],
            "text": clean_text,
            "timestamp_seconds": None,
            "timestamp_label": None,
            "video_id": "",
        })
    return chapters


def _normalize_vectors(matrix) -> np.ndarray:
    values = np.asarray(matrix, dtype=float)
    norms = np.linalg.norm(values, axis=1, keepdims=True)
    return values / np.maximum(norms, 1e-9)


def _fallback_vectors(texts: Sequence[str]) -> np.ndarray:
    from sklearn.feature_extraction.text import TfidfVectorizer
    try:
        return TfidfVectorizer(stop_words="english", max_features=512).fit_transform(texts).toarray()
    except ValueError:
        return np.eye(len(texts), dtype=float)


def _candidate_penalty(text: str) -> float:
    words = _words(text)
    quote_density = sum(text.count(mark) for mark in ('"', "'", "“", "”")) / max(len(words), 1)
    fragment = float(text[-1:] not in ".!?")
    excessive = max(0.0, (len(words) - 45) / 45)
    return min(1.5, quote_density * 2.0 + fragment * 0.35 + excessive * 0.4)


def _select_diverse(
    sentences: Sequence[str], vectors: np.ndarray, base_scores: Sequence[float], count: int,
) -> List[int]:
    vectors = _normalize_vectors(vectors)
    centroid = _normalize_vectors(np.mean(vectors, axis=0, keepdims=True))[0]
    centrality = vectors @ centroid
    selected: List[int] = []
    while len(selected) < min(count, len(sentences)):
        best = None
        best_score = -1e9
        for index, sentence in enumerate(sentences):
            if index in selected:
                continue
            redundancy = max((float(vectors[index] @ vectors[other]) for other in selected), default=0.0)
            region_bonus = 0.10 if not any(abs(index - other) <= max(1, len(sentences) // 4) for other in selected) else 0.0
            score = 0.58 * float(centrality[index]) + 0.27 * float(base_scores[index]) + region_bonus
            score -= 0.42 * max(0.0, redundancy - 0.55) + _candidate_penalty(sentence)
            if score > best_score:
                best, best_score = index, score
        if best is None:
            break
        selected.append(best)
    return selected


def _valid_topic(label: str) -> bool:
    words = [word.casefold() for word in _words(label)]
    if not (2 <= len(words) <= 5) or _BAD_TOPIC.search(label):
        return False
    if len(set(words)) <= max(1, len(words) // 2):
        return False
    return not all(len(word) <= 3 for word in words)


_WORD_WITH_APOSTROPHES = re.compile(r"[A-Za-z]+(?:['’][A-Za-z]+)*")


def _collapse_repeated_words(text: str) -> str:
    """"Vulnerability Pushed Pushed" -> "Vulnerability Pushed" (keyphrase extraction can repeat a word)."""
    out: List[str] = []
    for word in text.split():
        if not out or out[-1].casefold() != word.casefold():
            out.append(word)
    return " ".join(out)


def chapter_label(text: str) -> str:
    return title_case(_collapse_repeated_words(text))


def title_case(text: str) -> str:
    """str.title() capitalises after every apostrophe ("don't" -> "Don'T"); this keeps
    contractions and possessives intact."""
    return _WORD_WITH_APOSTROPHES.sub(lambda m: m.group(0)[0].upper() + m.group(0)[1:].lower(), text)


def _content_texts(blocks: Sequence[ContentBlock]) -> List[str]:
    """Block texts to name topics from, without adverts and channel plugs
    ("…subscribe at blog…" became the title "Tech Industry Subscribe"). A false
    match only costs a candidate phrase, never content; if every block matches,
    all are used."""
    texts = [block.clean_text for block in blocks if not non_content_hits(block.clean_text)]
    return texts or [block.clean_text for block in blocks]


def _chapter_title(blocks: Sequence[ContentBlock], used: Sequence[str] = ()) -> str:
    """Title from what this chapter is about, never repeating an earlier chapter's."""
    taken = {item.casefold() for item in used}
    concepts = [concept.strip() for block in blocks for concept in block.concepts if concept.strip()]
    for concept in concepts:
        if _valid_topic(concept) and chapter_label(concept[:80]).casefold() not in taken:
            return chapter_label(concept[:80])
    label = topic_keyphrase(_content_texts(blocks), exclude=taken)
    if _valid_topic(label):
        return chapter_label(label[:80])
    words = _words(blocks[0].clean_text)[:7] if blocks else []
    return " ".join(words).strip().capitalize() or "Selected highlights"


CHAPTER_SENTENCES = 2
CHAPTER_EXCERPT_WORDS = 30
CHAPTER_WINDOW_WORDS = 60


def _chapter_excerpt(group: Sequence[ContentBlock]) -> str:
    words = _content_texts(group)[0].split()
    excerpt = " ".join(words[:CHAPTER_EXCERPT_WORDS])
    return f"{excerpt}…" if len(words) > CHAPTER_EXCERPT_WORDS else sanitize_summary_text(excerpt)


def _chapters(plan: ContentPlan, sentences: Sequence[str] = (), sentence_vectors=None,
              block_vectors=None) -> List[Dict[str, Any]]:
    """Chapters over the plan's blocks, each told in the summary's own sentences.

    Each summary sentence belongs to the chapter whose blocks it matches best,
    and a chapter shows up to CHAPTER_SENTENCES of its own in summary order.
    The raw captions were shown before: hundreds of unpunctuated words with ASR
    errors per chapter. A chapter no sentence belongs to gets a short excerpt
    of its own text, and a chapter that is only an advert is not a chapter.
    """
    blocks = plan.blocks
    if not blocks:
        return []
    target = min(6, max(2, round(len(blocks) ** 0.5))) if len(blocks) > 2 else 1
    size = max(1, int(np.ceil(len(blocks) / target)))
    starts = [start for start in range(0, len(blocks), size)
              if not all(non_content_hits(block.clean_text) for block in blocks[start:start + size])]
    if not starts:
        starts = list(range(0, len(blocks), size))

    owned: Dict[int, List[int]] = {start: [] for start in starts}
    usable = (len(sentences) and sentence_vectors is not None and block_vectors is not None
              and len(block_vectors) == len(blocks))
    if usable:
        for index, vector in enumerate(sentence_vectors):
            similarity = block_vectors @ vector
            best = max(starts, key=lambda start: float(np.max(similarity[start:start + size])))
            owned[best].append(index)

    chapters = []
    for start in starts:
        group = blocks[start:start + size]
        first_block = group[0]
        start_secs = int(getattr(first_block, "start_time", 0))
        mins, secs = divmod(start_secs, 60)
        own = [sentences[index] for index in owned[start][:CHAPTER_SENTENCES]]
        chapters.append({
            "title": _chapter_title(group, [chapter["title"] for chapter in chapters]),
            "text": sanitize_summary_text(" ".join(own)) if own else _chapter_excerpt(group),
            "timestamp_seconds": start_secs,
            "timestamp_label": f"{mins:02d}:{secs:02d}",
            "video_id": getattr(first_block, "video_id", ""),
        })
    return chapters


def _keyword_window(text: str, keyword: str) -> str:
    """About CHAPTER_EXCERPT_WORDS words of `text` around the first time `keyword` is said."""
    from .keyword_evidence import spoken_pattern

    words = text.split()
    pattern = spoken_pattern(keyword)
    match = pattern.search(text.casefold().replace("-", " ")) if pattern else None
    at = len(text[:match.start()].split()) if match else 0
    start = max(0, at - CHAPTER_EXCERPT_WORDS // 3)
    window = words[start:start + CHAPTER_EXCERPT_WORDS]
    return ("…" if start else "") + " ".join(window) + ("…" if start + len(window) < len(words) else "")


def keyword_chapters(summary_text: str, coverage: Sequence[Dict[str, Any]],
                     clips: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """One chapter per requested keyword that the selected clips cover.

    A keyword summary is organised by what the user asked for, so a chapter is
    titled with the keyword and starts at the clip that fits it best by the job's
    keyword rule (`keyword_scores` holds that rule's margins). Its text is the
    summary's own sentences that say the keyword, or the clip's opening words.
    A keyword with no clip gets no chapter; the result page reports it as not found.
    """
    from .keyword_evidence import spoken_in

    def margin(clip, keyword):
        return float((clip.get("keyword_scores") or {}).get(keyword, 0.0))

    def owner(clip):
        # A clip that fits several keywords (a comparison) belongs to the best-fitting one.
        matches = list(clip.get("keyword_matches") or ())
        return max(matches, key=lambda keyword: margin(clip, keyword)) if matches else None

    sentences = _split_sentences(sanitize_summary_text(summary_text or ""))
    chapters, used = [], set()
    for item in coverage or []:
        keyword = item.get("keyword") or ""
        if item.get("status") not in ("found", "weak"):
            continue
        labelled = [clip for clip in clips or [] if keyword in (clip.get("keyword_matches") or ())]
        if not labelled:
            continue
        # Prefer a clip this keyword owns, then one no earlier chapter starts at.
        best = max(labelled, key=lambda clip: (owner(clip) == keyword, id(clip) not in used, margin(clip, keyword)))
        used.add(id(best))
        own = [sentence for sentence in sentences if spoken_in(keyword, sentence)][:CHAPTER_SENTENCES]
        if own:
            text = sanitize_summary_text(" ".join(own))
            words = text.split()
            if len(words) > CHAPTER_WINDOW_WORDS:
                # Unpunctuated captions make one "sentence" of hundreds of words, shared
                # by every keyword it names: show where the keyword is said in the
                # chapter's own clip, or else in that sentence.
                clip_text = " ".join(str(best.get("text") or "").split())
                text = _keyword_window(clip_text if spoken_in(keyword, clip_text) else text, keyword)
        else:
            words = " ".join(str(best.get("text") or "").split()).split()
            text = " ".join(words[:CHAPTER_EXCERPT_WORDS]) + ("…" if len(words) > CHAPTER_EXCERPT_WORDS else "")
        start_secs = int(float(best.get("start_time", 0.0) or 0.0))
        mins, secs = divmod(start_secs, 60)
        chapters.append({
            "title": chapter_label(keyword) if keyword.isascii() else keyword,
            "text": text,
            "timestamp_seconds": start_secs,
            "timestamp_label": f"{mins:02d}:{secs:02d}",
            "video_id": best.get("video_id") or "",
        })
    return chapters


# Best Quotes / Action Steps are taken verbatim from the selected source
# clips, never generated: a quote that is not in the transcript must not exist.
_STAGE_MARKER = NON_SPEECH_CUE
_LEADING_CONNECTOR = re.compile(r"^(?:(?:and|so|but|well|now|okay|um|uh)[,]?\s+)+", re.I)
_ADVICE = re.compile(
    r"^(?:start|stop|try|make|take|ask|remember|keep|find|write|give|focus|practice|"
    r"choose|set|build|learn|spend|avoid|accept|stay|track|plan|don't|do not|never|always)\b"
    r"|\b(?:you|we) (?:should|need to|have to|must|ought to)\b"
    r"|\bi (?:encourage|urge|recommend|suggest) (?:you|that you)\b",
    re.I,
)


def _source_sentences(blocks: Sequence[ContentBlock]) -> List[str]:
    """Complete, clean source sentences, each still a verbatim span of a block."""
    out: List[str] = []
    for block in blocks:
        text = _STAGE_MARKER.sub(" ", block.clean_text)
        for raw in _SENTENCE_SPLIT.split(" ".join(text.split())):
            sentence = _LEADING_CONNECTOR.sub("", raw.strip())
            if (not sentence or sentence[-1:] not in ".!" or sentence.endswith("...")
                    or any(mark in sentence for mark in ('"', "“", "”", "--"))
                    or not sentence[0].isalpha() or _INCOMPLETE_END.search(sentence)):
                continue
            out.append(sentence[0].upper() + sentence[1:])
    return list(dict.fromkeys(out))


def _is_verbatim(sentence: str, source: str) -> bool:
    norm = lambda value: " ".join(_WORD.findall(value.casefold()))
    return norm(sentence) in norm(source)


def _best_quotes(blocks, takeaways, embedder=None, limit: int = 4) -> List[Dict[str, str]]:
    source = " ".join(block.clean_text for block in blocks)
    taken = [set(_words(t.casefold())) for t in takeaways]
    candidates = []
    for sentence in _source_sentences(blocks):
        words = set(_words(sentence.casefold()))
        if not (8 <= len(_words(sentence)) <= 30) or _ADVICE.search(sentence):
            continue
        if any(len(words & t) / max(len(words | t), 1) >= 0.6 for t in taken):
            continue  # already shown as a takeaway
        if _is_verbatim(sentence, source):
            candidates.append(sentence)
    if len(candidates) < 2:
        return []
    try:
        vectors = embedder.encode(candidates, show_progress_bar=False) if embedder is not None \
            else _fallback_vectors(candidates)
    except Exception:
        vectors = _fallback_vectors(candidates)
    chosen = sorted(_select_diverse(candidates, vectors, [0.5] * len(candidates), limit))
    return [{"text": candidates[index], "speaker": ""} for index in chosen]


def _action_steps(blocks, limit: int = 5) -> List[str]:
    source = " ".join(block.clean_text for block in blocks)
    steps = [sentence for sentence in _source_sentences(blocks)
             if 6 <= len(_words(sentence)) <= 30 and _ADVICE.search(sentence)
             and _is_verbatim(sentence, source)][:limit]
    return steps if len(steps) >= 2 else []  # one stray imperative is not a plan


def enrich_summary(
    summary_text: str,
    plan: Optional[ContentPlan],
    style: str,
    embedder=None,
    timings: Optional[Dict[str, float]] = None,
):
    """Build global extractive TLDR, takeaways/events, chapters, and topics."""
    from ..models.job import RichOutput

    timings = timings if timings is not None else {}
    total_started = perf_counter()
    summary_text = sanitize_summary_text(summary_text)
    sentences = _split_sentences(summary_text)
    if not sentences:
        return RichOutput(summary=summary_text, style_applied=style), []
    blocks = plan.blocks if plan else []
    texts = sentences + [block.clean_text for block in blocks]
    encode_started = perf_counter()
    try:
        vectors = embedder.encode(texts, show_progress_bar=False) if embedder is not None else _fallback_vectors(texts)
        vectors = _normalize_vectors(vectors)
        if vectors.shape[0] != len(texts):
            raise ValueError("embedding row count does not match enrichment candidates")
    except Exception:
        vectors = _normalize_vectors(_fallback_vectors(texts))
    timings["phase3_bge_encode"] = round(perf_counter() - encode_started, 4)
    sentence_vectors = vectors[:len(sentences)]
    block_vectors = vectors[len(sentences):]

    sentence_support = []
    for vector in sentence_vectors:
        support = float(np.max(block_vectors @ vector)) if len(block_vectors) else 0.5
        sentence_support.append(support)
    stage_started = perf_counter()
    tldr_indices = sorted(_select_diverse(sentences, sentence_vectors, sentence_support, min(2, len(sentences))))
    tldr = sanitize_summary_text(" ".join(sentences[index] for index in tldr_indices))
    timings["tldr_ranking"] = round(perf_counter() - stage_started, 4)

    stage_started = perf_counter()
    takeaway_indices = _select_diverse(sentences, sentence_vectors, sentence_support, min(5, len(sentences)))
    takeaways = [sanitize_summary_text(sentences[index]) for index in takeaway_indices]
    timings["events_or_takeaways"] = round(perf_counter() - stage_started, 4)

    stage_started = perf_counter()
    topics: List[str] = []
    topic_sources = sentences if plan and plan.content_type == "narrative" else blocks
    for source in topic_sources:
        candidates = [] if isinstance(source, str) else list(source.concepts)
        source_text = source if isinstance(source, str) else source.clean_text
        if non_content_hits(source_text):
            continue
        phrase = topic_keyphrase([source_text])
        if phrase:
            candidates.append(phrase)
        for candidate in candidates:
            clean = sanitize_asr_fragment(candidate)
            if _valid_topic(clean) and clean.casefold() not in {item.casefold() for item in topics}:
                topics.append(clean)
                break
        if len(topics) >= 10:
            break
    timings["topic_refinement"] = round(perf_counter() - stage_started, 4)

    stage_started = perf_counter()
    chapters = (
        _narrative_chapters(sentences)
        if plan and plan.content_type == "narrative"
        else (_chapters(plan, sentences, sentence_vectors, block_vectors) if plan else [])
    )
    timings["chapters"] = round(perf_counter() - stage_started, 4)

    stage_started = perf_counter()
    best_quotes = _best_quotes(blocks, takeaways, embedder)
    action_steps = _action_steps(blocks)
    timings["quotes_and_action_steps"] = round(perf_counter() - stage_started, 4)
    timings["total_enrichment"] = round(perf_counter() - total_started, 4)

    return RichOutput(
        summary=summary_text,
        tldr=tldr,
        key_takeaways=takeaways,
        best_quotes=best_quotes,
        action_steps=action_steps,
        chapters=chapters,
        style_applied=style,
    ), topics
