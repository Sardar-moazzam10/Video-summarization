"""
Video Chat & Interactive Q&A API.
Enables users to ask questions grounded in merged video transcripts with clickable timestamp citations.
"""
import asyncio
import logging
import re
from collections import OrderedDict
from typing import List, Optional, Dict, Any
from fastapi import APIRouter, HTTPException, Depends
from pydantic import BaseModel, Field
import numpy as np

from ..core.security import get_current_user
from ..services.chat_vectors import COLLECTION as CHAT_VECTORS_COLLECTION, passage_vectors
from ..services.fusion_engine import get_sentence_transformer
from ..services.highlight_timeline import highlight_position
from .merge import _get_owned_job

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/chat", tags=["Video Chat & Q&A"])

# Per-job segment embeddings. Bounded: each entry is a (segments x 768) float matrix.
_JOB_EMBEDDINGS_CACHE: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
_JOB_EMBEDDINGS_CACHE_MAX = 32

# Caption lines are 5-9 words: too short to answer anything, and their scores for
# answerable and unanswerable questions overlapped. The chat searches passages of
# about this many words instead.
PASSAGE_WORDS = 45

# bge-base cosine scores on ~45-word passages, measured 2026-11-25 on two real
# transcripts (52 and 68 passages): 11 questions the videos answer scored 0.61-0.83;
# 8 unrelated questions scored 0.35-0.56. 0.58 sits in that gap.
# Small sample: re-measure on more videos before tightening further.
RELEVANCE_THRESHOLD = 0.58
HIGH_CONFIDENCE_THRESHOLD = 0.70

# A follow-up is searched with its own words plus the topic question's. One that names
# a new subject ("and unsupervised?") leans on its own words; one that only points back
# ("why?", "how does it work?") leans more on the topic.
FOLLOW_UP_WEIGHT_NEW_SUBJECT = 0.8
FOLLOW_UP_WEIGHT_POINTING_BACK = 0.6
MAX_HISTORY_TURNS = 6

_VIDEO_WORDS = r"(?:video|videos|talk|speaker|podcast|lecture|presenter|episode|clip)"
# "What is the main point?", "summarize it", "what is this video about?"
_OVERVIEW = re.compile(
    r"\b(main (point|idea|message|takeaway|topic)s?|summar(y|ise|ize|ies)|overview|gist|tl;?dr"
    r"|key (points|takeaways|ideas|lessons)|in (short|brief)"
    r"|what(?:'s| is| are) (this|the|these) " + _VIDEO_WORDS + r" (all )?about)\b",
    re.IGNORECASE,
)
# "tell me more", "go on", "explain that": nothing new to search for, continue the last topic.
_CONTINUE = re.compile(
    r"^\W*(?:(?:can|could) you |please )*(?:tell me more|more(?: details?| info)?|go on|continue|keep going|what else"
    r"|anything else|elaborate|explain|expand)(?: (?:on|about))?(?: (?:that|this|it|them))?(?: more| further| again| please)*\W*$",
    re.IGNORECASE,
)
_LEADING_LINK = re.compile(r"^\W*(and|also|but|so|or|what about|how about|then)\b", re.IGNORECASE)
_PRONOUN = re.compile(r"\b(it|its|that|this|those|these|they|them|their|he|she|him|her)\b", re.IGNORECASE)
_SELF_REFERENCE = re.compile(r"\b(this|the|that|these|those) " + _VIDEO_WORDS + r"\b", re.IGNORECASE)


class ChatTurn(BaseModel):
    """An earlier question in the same conversation, and the moments it was answered with."""
    question: str = Field(..., min_length=1, max_length=500)
    cited_seconds: List[float] = Field(default_factory=list, max_length=6)


class ChatQueryRequest(BaseModel):
    question: str = Field(..., min_length=2, max_length=500, description="User question about the video(s)")
    history: List[ChatTurn] = Field(default_factory=list, max_length=MAX_HISTORY_TURNS)


class CitationItem(BaseModel):
    video_id: str
    video_title: str
    timestamp_seconds: float
    timestamp_label: str
    snippet: str
    score: float
    # Where this moment plays in the job's highlight video; None when the job
    # has no video or the moment was not kept in it.
    highlight_seconds: Optional[float] = None


class ChatQueryResponse(BaseModel):
    job_id: str
    question: str
    answer: str
    citations: List[CitationItem]
    found: bool
    confidence: str


class SuggestionsResponse(BaseModel):
    job_id: str
    suggestions: List[str]


def _format_timestamp(seconds: float) -> str:
    """Format seconds into HH:MM:SS or MM:SS."""
    s = max(0, int(seconds))
    hrs = s // 3600
    mins = (s % 3600) // 60
    secs = s % 60
    if hrs > 0:
        return f"{hrs:02d}:{mins:02d}:{secs:02d}"
    return f"{mins:02d}:{secs:02d}"


def _clean_snippet(text: str, max_words: int = 40) -> str:
    """Format and clean spoken transcript snippet."""
    clean = re.sub(r"\s+", " ", text or "").strip()
    words = clean.split()
    if len(words) > max_words:
        return " ".join(words[:max_words]) + "…"
    return clean


def _passages(segments: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Join consecutive caption lines into overlapping ~PASSAGE_WORDS-word passages, per video."""
    by_video: "OrderedDict[str, List[Dict[str, Any]]]" = OrderedDict()
    for seg in segments:
        by_video.setdefault(seg["video_id"], []).append(seg)

    passages: List[Dict[str, Any]] = []
    for video_id, lines in by_video.items():
        lines.sort(key=lambda line: line["start_time"])
        counts = [len(line["text"].split()) for line in lines]
        i = 0
        while i < len(lines):
            words, j = 0, i
            while j < len(lines) and words < PASSAGE_WORDS:
                words += counts[j]
                j += 1
            passages.append({
                "video_id": video_id,
                "start_time": lines[i]["start_time"],
                "end_time": max(lines[j - 1]["end_time"], lines[j - 1]["start_time"]),
                "text": " ".join(line["text"] for line in lines[i:j]),
            })
            if j >= len(lines):
                break
            # Half-window step, so an answer that straddles a boundary is whole in one passage.
            stepped, k = 0, i
            while k < j and stepped < PASSAGE_WORDS / 2:
                stepped += counts[k]
                k += 1
            i = max(k, i + 1)
    return passages


def _question_mode(question: str, has_previous: bool) -> str:
    """How to search: 'overview', 'continue' (previous topic, new moments),
    'follow_up' (blend with the previous question) or 'standalone'."""
    if _OVERVIEW.search(question):
        return "overview"
    if not has_previous:
        return "standalone"
    if _CONTINUE.match(question):
        return "continue"
    stripped = _SELF_REFERENCE.sub("", question)
    if _LEADING_LINK.match(stripped) or _PRONOUN.search(stripped) or len(stripped.split()) <= 2:
        return "follow_up"
    return "standalone"


def _follow_up_weight(question: str) -> float:
    stripped = _SELF_REFERENCE.sub("", question)
    names_new_subject = _LEADING_LINK.match(stripped) and not _PRONOUN.search(stripped) and len(stripped.split()) > 1
    return FOLLOW_UP_WEIGHT_NEW_SUBJECT if names_new_subject else FOLLOW_UP_WEIGHT_POINTING_BACK


def _topic_question(history: List[ChatTurn]) -> str:
    """The last question that named its own subject. After "What is supervised
    learning?" then "why?", a "tell me more" is still about supervised learning."""
    for turn in reversed(history):
        if _question_mode(turn.question, True) == "standalone":
            return turn.question.strip()
    return history[-1].question.strip() if history else ""


def _job_overview(job: Dict[str, Any]) -> str:
    """The summary this job already produced from the transcript, for 'what is it about' questions."""
    rich = job.get("rich_output") or {}
    tldr = rich.get("tldr") if isinstance(rich, dict) else None
    if isinstance(tldr, str) and tldr.strip():
        return tldr.strip()
    sentences = re.split(r"(?<=[.!?])\s+", (job.get("summary_text") or "").strip())
    return " ".join(sentences[:3]).strip()


def _overlaps(passage: Dict[str, Any], chosen: List[Dict[str, Any]]) -> bool:
    return any(
        passage["video_id"] == other["video_id"]
        and passage["start_time"] < other["end_time"] and other["start_time"] < passage["end_time"]
        for other in chosen
    )


def _cache_embeddings(job_id: str, count: int, vectors: Any) -> None:
    _JOB_EMBEDDINGS_CACHE[job_id] = {"count": count, "vectors": vectors}
    _JOB_EMBEDDINGS_CACHE.move_to_end(job_id)
    while len(_JOB_EMBEDDINGS_CACHE) > _JOB_EMBEDDINGS_CACHE_MAX:
        _JOB_EMBEDDINGS_CACHE.popitem(last=False)


def _highlight_segments(job: Dict[str, Any], video_ids: List[str]) -> List[Dict[str, Any]]:
    segments = []
    for seg in job.get("highlight_segments", []):
        text = (seg.get("text") or "").strip()
        if len(text.split()) >= 5:
            segments.append({
                "video_id": seg.get("video_id", video_ids[0] if video_ids else ""),
                "start_time": float(seg.get("start_time", 0.0)),
                "end_time": float(seg.get("end_time", 0.0)),
                "text": text,
            })
    return segments


async def _full_transcript_segments(video_ids: List[str]) -> List[Dict[str, Any]]:
    """Cached transcript segments for the job's videos; [] when unavailable."""
    if not video_ids:
        return []
    from .merge import fetch_transcripts_with_segments
    try:
        _, seg_map = await fetch_transcripts_with_segments(
            video_ids, allow_whisper=False, per_source_timeout=20.0
        )
    except Exception as exc:
        logger.warning("Chat: full transcript unavailable (%s); using highlight clips", exc)
        return []
    segments = []
    for vid, segs in seg_map.items():
        for s in segs:
            text = (s.get("text") or "").strip()
            if text:
                start = float(s.get("start", s.get("start_time", 0.0)))
                segments.append({
                    "video_id": vid,
                    "start_time": start,
                    "end_time": start + float(s.get("duration", 0.0)),
                    "text": text,
                })
    return segments


async def _stored_passage_vectors(passages: List[Dict[str, Any]]) -> Any:
    from ..core.config import get_settings
    from ..core.database import get_database
    embedder = get_sentence_transformer()
    db = await get_database()
    return await passage_vectors(
        db[CHAT_VECTORS_COLLECTION], get_settings().EMBEDDING_MODEL, passages,
        lambda texts: embedder.encode(texts, normalize_embeddings=True, show_progress_bar=False),
    )


async def prepare_chat_search(job_id: str) -> int:
    """Encode and store a completed job's passage vectors, so its first chat question is fast.
    Returns the number of passages ready."""
    from ..core.database import get_database
    db = await get_database()
    job = await db["jobs"].find_one({"job_id": job_id}, {"video_ids": 1})
    passages = _passages(await _full_transcript_segments((job or {}).get("video_ids") or []))
    if passages:
        await _stored_passage_vectors(passages)
    return len(passages)


def _video_titles(job: Dict[str, Any]) -> Dict[str, str]:
    """video_id -> title from the rights snapshot ({"sources": [{"source_id", "title", "creator"}]})."""
    titles: Dict[str, str] = {}
    for src in (job.get("rights_snapshot") or {}).get("sources") or []:
        if not isinstance(src, dict):
            continue
        vid = src.get("source_id") or src.get("video_id")
        name = src.get("title") or src.get("creator")
        if vid and name:
            titles[vid] = name
    return titles


def _grounded_topics(job: Dict[str, Any], topics: List[str]) -> List[str]:
    """Topic labels are keyword-extracted and often not phrases ("royal ballet").
    Only offer one as a suggestion if it literally appears in the summary or the
    transcript clips the chat searches."""
    summary = " ".join(
        [job.get("summary_text") or ""] + [seg.get("text") or "" for seg in job.get("highlight_segments") or []]
    ).lower()
    seen, usable = set(), []
    for topic in topics:
        label = topic.strip()
        key = label.lower()
        if key in seen or not (3 <= len(label) <= 40) or len(label.split()) > 4:
            continue
        seen.add(key)
        if key in summary:
            usable.append(label)
    return usable


def _synthesize_answer(citations: List[CitationItem], passages: List[str]) -> str:
    """Quote the best-matching passage. The transcript is the only source: nothing is
    paraphrased or invented, and the quote is marked as an excerpt because captions
    rarely start or end on a sentence."""
    if not citations:
        return "I couldn't find anything in this video that answers that question."

    answer = f"The video covers this at {citations[0].timestamp_label}: “…{_clean_snippet(passages[0], 70).rstrip('…')}…”"
    if len(citations) > 1:
        later = " and ".join(c.timestamp_label for c in citations[1:])
        answer += f" It comes up again at {later}."
    return answer


@router.get("/{job_id}/suggestions", response_model=SuggestionsResponse)
async def get_chat_suggestions(
    job_id: str,
    current_user: dict = Depends(get_current_user),
):
    """
    Return dynamic suggested starter questions for this specific video job.
    """
    job = await _get_owned_job(job_id, current_user)

    topics = []
    fusion_meta = job.get("fusion_metadata") or {}
    if isinstance(fusion_meta, dict) and fusion_meta.get("topics_found"):
        topics = [t for t in fusion_meta.get("topics_found", []) if isinstance(t, str)]

    if not topics and job.get("concepts"):
        for c in job.get("concepts", []):
            if isinstance(c, dict) and c.get("name"):
                topics.append(c["name"])

    topics = _grounded_topics(job, topics)
    suggestions = ["What is the main point of this video?"]
    if topics:
        suggestions.append(f"What does the video say about {topics[0]}?")
    if len(topics) > 1:
        suggestions.append(f"How does the video explain {topics[1]}?")
    suggestions += [
        "What examples does the speaker give?",
        "What advice or conclusions does the speaker offer?",
    ]
    suggestions = suggestions[:4]

    return SuggestionsResponse(job_id=job_id, suggestions=suggestions)


@router.post("/{job_id}/ask", response_model=ChatQueryResponse)
async def ask_job_question(
    job_id: str,
    payload: ChatQueryRequest,
    current_user: dict = Depends(get_current_user),
):
    """
    Interactive Q&A: Semantically search video transcripts using SBERT embeddings
    and return an answer with exact, clickable timestamp citations.
    """
    question = payload.question.strip()
    if not question:
        raise HTTPException(status_code=400, detail="Question cannot be empty")

    job = await _get_owned_job(job_id, current_user)

    # 1. Gather candidate passages. The full transcript is searched first: the
    # highlight clips are only what the summary kept, so questions about anything
    # else in the video were wrongly refused. Clips are the fallback.
    video_ids = job.get("video_ids", [])
    segments_to_search = _passages(await _full_transcript_segments(video_ids))
    full_transcript = bool(segments_to_search)
    if not segments_to_search:
        segments_to_search = _highlight_segments(job, video_ids)

    if not segments_to_search:
        return ChatQueryResponse(
            job_id=job_id,
            question=question,
            answer="Transcript segments are not available for this job to perform Q&A.",
            citations=[],
            found=False,
            confidence="none",
        )

    # 2. Vector encoding via Sentence-BERT
    embedder = get_sentence_transformer()

    def _encode(texts):
        return asyncio.to_thread(embedder.encode, texts, normalize_embeddings=True, show_progress_bar=False)

    cached = _JOB_EMBEDDINGS_CACHE.get(job_id)
    if cached and cached.get("count") == len(segments_to_search):
        seg_vectors = cached["vectors"]
    elif full_transcript:
        seg_vectors = await _stored_passage_vectors(segments_to_search)
        _cache_embeddings(job_id, len(segments_to_search), seg_vectors)
    else:
        seg_vectors = await _encode([s["text"] for s in segments_to_search])
        _cache_embeddings(job_id, len(segments_to_search), seg_vectors)

    # 3. Decide what to search for. The conversation so far only changes the query;
    # every answer is still quoted from the transcript.
    previous = _topic_question(payload.history)
    mode = _question_mode(question, bool(previous))
    overview = _job_overview(job) if mode == "overview" else ""
    already_cited: List[float] = []

    if mode == "overview" and overview:
        scores = np.dot(seg_vectors, await _encode(overview))
    elif mode == "continue":
        scores = np.dot(seg_vectors, await _encode(previous))
        already_cited = [t for turn in payload.history for t in turn.cited_seconds]
    elif mode == "follow_up":
        current, earlier = await _encode([question, previous])
        own = _follow_up_weight(question)
        scores = own * np.dot(seg_vectors, current) + (1 - own) * np.dot(seg_vectors, earlier)
    else:
        scores = np.dot(seg_vectors, await _encode(question))
    ranked_indices = np.argsort(scores)[::-1]

    video_titles = _video_titles(job)
    citations: List[CitationItem] = []
    chosen: List[Dict[str, Any]] = []
    top_score = 0.0

    for idx in ranked_indices:
        score = float(scores[idx])
        if score < RELEVANCE_THRESHOLD or len(chosen) == 3:
            break
        seg = segments_to_search[idx]
        # Overlapping windows repeat the same words; "tell me more" must move to new moments.
        if _overlaps(seg, chosen) or any(seg["start_time"] <= t < seg["end_time"] for t in already_cited):
            continue
        top_score = max(top_score, score)
        chosen.append(seg)
        vid = seg["video_id"]
        citations.append(CitationItem(
            video_id=vid,
            video_title=video_titles.get(vid, "Source video"),
            timestamp_seconds=round(seg["start_time"], 2),
            timestamp_label=_format_timestamp(seg["start_time"]),
            snippet=_clean_snippet(seg["text"], 18),
            score=round(score, 3),
            highlight_seconds=(highlight_position(vid, seg["start_time"], job.get("highlight_segments") or [],
                                                  until_seconds=seg["end_time"])
                               if job.get("video_path") else None),
        ))

    if top_score >= HIGH_CONFIDENCE_THRESHOLD:
        confidence = "high"
    elif top_score >= RELEVANCE_THRESHOLD:
        confidence = "medium"
    else:
        confidence = "none"

    if mode == "overview" and overview:
        answer = f"In short: {overview}"
        found = True
        confidence = "high"
    elif mode == "continue" and not citations:
        answer = "That is everything I found in this video on that. Try asking about a specific part."
        found = False
    else:
        answer = _synthesize_answer(citations, [seg["text"] for seg in chosen])
        found = bool(citations)

    return ChatQueryResponse(
        job_id=job_id,
        question=question,
        answer=answer,
        citations=citations,
        found=found,
        confidence=confidence,
    )
