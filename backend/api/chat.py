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
from ..services.fusion_engine import get_sentence_transformer
from .merge import _get_owned_job

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/chat", tags=["Video Chat & Q&A"])

# Per-job segment embeddings. Bounded: each entry is a (segments x 768) float matrix.
_JOB_EMBEDDINGS_CACHE: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
_JOB_EMBEDDINGS_CACHE_MAX = 32

# bge-base cosine scores measured on 79 real transcript segments (TED talk, 2026-11-17):
# questions the video answers scored 0.60-0.80; questions it does not answer scored
# 0.39-0.54 ("How do vaccines work?" was the highest). 0.57 sits in that gap.
# One video, 15 questions: re-measure on more videos before tightening further.
RELEVANCE_THRESHOLD = 0.57
HIGH_CONFIDENCE_THRESHOLD = 0.70


class ChatQueryRequest(BaseModel):
    question: str = Field(..., min_length=2, max_length=500, description="User question about the video(s)")


class CitationItem(BaseModel):
    video_id: str
    video_title: str
    timestamp_seconds: float
    timestamp_label: str
    snippet: str
    score: float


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
            if len(text.split()) >= 5:
                start = float(s.get("start", s.get("start_time", 0.0)))
                segments.append({
                    "video_id": vid,
                    "start_time": start,
                    "end_time": start + float(s.get("duration", 0.0)),
                    "text": text,
                })
    return segments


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


def _synthesize_answer(question: str, top_citations: List[CitationItem], topics: List[str]) -> str:
    """
    Synthesize a coherent, concise answer directly from the top grounded citations.
    Zero hallucination guarantee: answers directly from retrieved video transcript evidence.
    """
    if not top_citations:
        return "I couldn't find anything in this video that answers that question."

    lead_snippet = top_citations[0].snippet.rstrip(".")
    secondary_points = [c.snippet.rstrip(".") for c in top_citations[1:3] if len(c.snippet) > 20]

    # Clean sentence capitalization
    if lead_snippet:
        lead_snippet = lead_snippet[0].upper() + lead_snippet[1:]

    parts = [f"According to the source video, {lead_snippet}."]
    if secondary_points:
        sec = secondary_points[0]
        if sec:
            sec = sec[0].upper() + sec[1:]
            parts.append(f"The speaker further highlights that {sec}.")

    return " ".join(parts)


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

    # 1. Gather candidate segments. The full transcript is searched first: the
    # highlight clips are only what the summary kept, so questions about anything
    # else in the video were wrongly refused. Clips are the fallback.
    video_ids = job.get("video_ids", [])
    segments_to_search = await _full_transcript_segments(video_ids)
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

    # Check LRU cache for segments matrix
    cached = _JOB_EMBEDDINGS_CACHE.get(job_id)
    if cached and cached.get("count") == len(segments_to_search):
        seg_vectors = cached["vectors"]
    else:
        texts = [s["text"] for s in segments_to_search]
        seg_vectors = await asyncio.to_thread(
            embedder.encode,
            texts,
            normalize_embeddings=True,
            show_progress_bar=False,
        )
        _cache_embeddings(job_id, len(segments_to_search), seg_vectors)

    # Encode query
    q_vec = await asyncio.to_thread(
        embedder.encode,
        question,
        normalize_embeddings=True,
        show_progress_bar=False,
    )

    # 3. Dense Cosine Similarity Search
    scores = np.dot(seg_vectors, q_vec)
    ranked_indices = np.argsort(scores)[::-1]

    # Map video IDs to readable channel / title if known
    video_titles = _video_titles(job)

    citations: List[CitationItem] = []
    top_score = float(scores[ranked_indices[0]]) if len(ranked_indices) > 0 else 0.0

    if top_score >= RELEVANCE_THRESHOLD:
        for idx in ranked_indices[:3]:
            score = float(scores[idx])
            if score < RELEVANCE_THRESHOLD:
                continue
            seg = segments_to_search[idx]
            vid = seg["video_id"]
            title = video_titles.get(vid, f"Video {vid[:6]}")
            citations.append(CitationItem(
                video_id=vid,
                video_title=title,
                timestamp_seconds=round(seg["start_time"], 2),
                timestamp_label=_format_timestamp(seg["start_time"]),
                snippet=_clean_snippet(seg["text"]),
                score=round(score, 3),
            ))

    # Determine confidence level
    if top_score >= HIGH_CONFIDENCE_THRESHOLD:
        confidence = "high"
    elif top_score >= RELEVANCE_THRESHOLD:
        confidence = "medium"
    else:
        confidence = "none"

    topics = job.get("fusion_metadata", {}).get("topics_found") or []
    answer = _synthesize_answer(question, citations, topics)

    return ChatQueryResponse(
        job_id=job_id,
        question=question,
        answer=answer,
        citations=citations,
        found=bool(citations),
        confidence=confidence,
    )
