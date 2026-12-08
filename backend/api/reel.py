"""
VidFusion Reel Studio API Endpoints.
Enables generating 9:16 vertical shorts/reels from completed jobs.
"""
import asyncio
import hashlib
import logging
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional, List
from fastapi import APIRouter, HTTPException, Depends, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, field_validator

from ..core.database import get_database
from ..core.security import create_media_token, get_current_user, get_current_user_optional
from ..core.security import verify_media_token
from ..services.reel_service import FOCUS_STEPS, get_reel_service, reel_id_for
from ..services.shorts_picker import MIN_VIDEO_SECONDS, PICKER_VERSION, pick_moments
from .merge import _get_media_job, _get_owned_job, _source_titles, get_jobs_collection
from ..services.summary_title import summary_title

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/reel", tags=["Reel Studio"])

# Reels are private to the job owner. <video src> cannot send a Bearer
# header, so playback/download uses a short-lived token scoped to this kind.
REEL_MEDIA_KIND = "reel"
_SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
REELS_DIR = Path("audio_cache/reels")
MAX_LISTED_REELS = 100
MAX_LISTED_SOURCES = 60
MAX_LISTED_SETS = 8


# --- shorts picked straight from one video (no summary job) -------------------------
# A "short set" is one user's moments of one video. Its id is derived from both, so
# asking again for the same video returns the same set (the idempotency key), and its
# files and gallery records sit beside those of summary jobs without clashing.
SHORT_SET_ID = re.compile(r"^sv[0-9a-f]{30}$")
PICK_TIMEOUT_SECONDS = 180.0
# A video without captions is listened to (speech-to-text), which takes minutes, not seconds.
# Measured on this machine: 25 s per video minute when idle, about 45 s when busy; the longest allowed video is 20 minutes.
LISTEN_TIMEOUT_SECONDS = 1500.0
MIN_SPOKEN_WORDS = 20
_LISTEN_PART = re.compile(r"chunk (\d+)/(\d+)")
MAX_PICKS_PER_USER = 2
CC_LABEL = "⚖️ CC BY (Safe to Publish)"
STANDARD_LABEL = "🔒 Standard License (Fair-Use Transformative)"
PICK_FAILURES = {
    "no_captions": "We couldn't read or hear the words of this video, so we can't find its moments. Try another video.",
    "no_speech": "There is almost no speech in this video, so there are no moments to cut. Try another video.",
    "too_long": "This video has no captions and is too long for us to listen to. Try one under {minutes} minutes.",
    "too_short": "This video is under a minute, too short to cut shorts from.",
    "unavailable": "This video is private or unavailable.",
    "timeout": "Finding the moments took too long. Please try again.",
    "no_moments": "We couldn't find a moment that stands on its own in this video. Try another video.",
    "failed": "We couldn't find moments in this video. Please try again.",
}
# set_id -> (user_id, task) for the picks running in this process.
_PICKS: Dict[str, Any] = {}
_sets_indexed = False


def _short_set_id(user_id: str, video_id: str) -> str:
    return "sv" + hashlib.sha256(f"{user_id}:{video_id}".encode()).hexdigest()[:30]


async def _short_sets():
    global _sets_indexed
    collection = (await get_database())["short_sets"]
    if not _sets_indexed:
        await collection.create_index("set_id", unique=True)
        _sets_indexed = True
    return collection


async def _owned_set(set_id: str, principal: dict) -> dict:
    doc = await (await _short_sets()).find_one({"set_id": set_id}, {"_id": 0})
    if not doc or (principal.get("role") != "admin" and doc.get("user_id") != principal.get("sub")):
        raise HTTPException(404, "Shorts not found")
    return doc


async def _owned_source(job_id: str, principal: dict) -> dict:
    """What a short is cut from, checked for ownership: a short set or a summary job."""
    if SHORT_SET_ID.match(job_id):
        doc = await _owned_set(job_id, principal)
        return {
            "job_id": job_id,
            "user_id": doc.get("user_id"),
            "video_ids": [doc.get("video_id")],
            "short_moments": doc.get("moments") or [] if doc.get("status") == "ready" else [],
            "short_source_title": doc.get("title") or "",
        }
    return await _get_owned_job(job_id, principal)


def _set_view(doc: dict) -> dict:
    status = doc.get("status")
    started = doc.get("started_at")
    # A pick that outlived its time limit was lost (for example to a restart).
    limit = LISTEN_TIMEOUT_SECONDS if doc.get("stage") == "listening" else PICK_TIMEOUT_SECONDS
    if status == "picking" and started and (datetime.utcnow() - started).total_seconds() > limit + 20:
        status, doc = "failed", {**doc, "failure": "timeout"}
    message = PICK_FAILURES.get(doc.get("failure") or "failed") if status == "failed" else ""
    return {
        "set_id": doc["set_id"],
        "status": status,
        "video_id": doc.get("video_id"),
        "title": doc.get("title") or "",
        "query": doc.get("query") or "",
        "stage": doc.get("stage") or "captions",
        "listened": doc.get("listened") if doc.get("stage") == "listening" else None,
        "updated_at": doc.get("updated_at"),
        "moment_count": len(doc.get("moments") or []) if status == "ready" else 0,
        "message": message.format(minutes=int(_max_listen_seconds() // 60)),
    }


def _max_listen_seconds() -> float:
    from ..core.config import get_settings
    return float(getattr(get_settings(), "MAX_WHISPER_AUDIO_DURATION_SECONDS", 1200.0))


async def _video_rights(user_id: str, video_id: str) -> Dict[str, Any]:
    """Title and licence as recorded by the rights service; unknown counts as standard licence."""
    try:
        from ..services.rights_service import ensure_source_rights_for_videos
        records = await asyncio.wait_for(ensure_source_rights_for_videos(user_id, [video_id]), timeout=20.0)
    except Exception:
        logger.exception("Rights lookup failed for short source %s", video_id)
        records = []
    record = records[0] if records else None
    evidence = getattr(record, "platform_evidence", None)
    is_cc = bool(evidence and evidence.verified and evidence.status_license == "creativeCommon")
    return {"title": (getattr(record, "source_title", None) or "") if record else "", "is_cc": is_cc}


async def _find_moments(user_id: str, video_id: str, query: str, set_id: str = "") -> Dict[str, Any]:
    from ..services.transcript_service import (
        CaptionsUnreachable, VideoUnavailableError, get_transcript_service,
    )
    sets = await _short_sets()
    service = await get_transcript_service()

    listened = {"part": 0}

    async def heard(message: str) -> None:
        # The transcript service reports when captions failed and it starts listening
        # instead, then each one-minute part it works through.
        if "whisper" not in message.lower():
            return
        part = _LISTEN_PART.search(message)
        done, total = (int(part.group(1)) - 1, int(part.group(2))) if part else (0, 0)
        if part and done == listened["part"] and done:
            return
        listened["part"] = done
        await sets.update_one(
            {"set_id": set_id, "status": "picking"},
            {"$set": {"stage": "listening", "listened": {"done": done, "total": total}}},
        )

    try:
        result = await service.get_transcript(video_id, progress_cb=heard, allow_whisper=True)
    except VideoUnavailableError:
        return {"failure": "unavailable"}
    except CaptionsUnreachable:
        return {"failure": "no_captions"}
    transcript = (result or {}).get("transcript") or []
    if not transcript:
        # No captions, and listening was skipped or failed: say so when the length is the reason.
        from ..services.media_probe import get_video_duration_seconds
        length = await asyncio.to_thread(get_video_duration_seconds, video_id)
        return {"failure": "too_long" if length and length > _max_listen_seconds() else "no_captions"}
    if sum(len(str(line.get("text") or "").split()) for line in transcript) < MIN_SPOKEN_WORDS:
        return {"failure": "no_speech"}
    last = transcript[-1]
    video_end = float(last.get("end") or (float(last.get("start") or 0.0) + float(last.get("duration") or 0.0)))
    if video_end < MIN_VIDEO_SECONDS:
        return {"failure": "too_short"}

    # Shown on the waiting screen; the pick itself does not depend on it.
    await sets.update_one({"set_id": set_id, "status": "picking"}, {"$set": {"stage": "moments"}})
    rights = await _video_rights(user_id, video_id)
    moments = await asyncio.to_thread(pick_moments, transcript, video_id, query, rights["title"])
    if not moments:
        return {"failure": "no_moments"}
    for moment in moments:
        moment.update({
            "is_cc_by": rights["is_cc"],
            "license_label": CC_LABEL if rights["is_cc"] else STANDARD_LABEL,
            "safe_to_export": rights["is_cc"],
        })
    return {"moments": moments, "title": rights["title"]}


async def _run_pick(set_id: str, user_id: str, video_id: str, query: str) -> None:
    """Find the moments and store them. Every path ends in "ready" or "failed"."""
    try:
        outcome = await asyncio.wait_for(_find_moments(user_id, video_id, query, set_id), timeout=LISTEN_TIMEOUT_SECONDS)
    except asyncio.TimeoutError:
        logger.warning("Picking shorts for %s timed out", video_id)
        outcome = {"failure": "timeout"}
    except Exception:
        logger.exception("Picking shorts for %s failed", video_id)
        outcome = {"failure": "failed"}
    update = {"updated_at": datetime.utcnow()}
    if outcome.get("moments"):
        update.update({"status": "ready", "moments": outcome["moments"], "failure": ""})
        if outcome.get("title"):
            update["title"] = outcome["title"]
    else:
        update.update({"status": "failed", "moments": [], "failure": outcome.get("failure") or "failed"})
    try:
        # Matched on the search too: a pick overtaken by a newer request for the same video is dropped.
        await (await _short_sets()).update_one({"set_id": set_id, "query": query}, {"$set": update})
    except Exception:
        # The page reports the pick as timed out once its time limit passes.
        logger.exception("Could not store the shorts picked for %s", video_id)


class ShortsRequest(BaseModel):
    video_id: str = Field(..., pattern=r"^[A-Za-z0-9_-]{11}$")
    query: str = Field("", max_length=120, description="What the user searched for, to favour matching moments")
    title: str = Field("", max_length=200, description="Video title as shown in search, used until the rights record has one")


def _reel_path(job_id: str, reel_id: str) -> Path:
    return REELS_DIR / f"reel_{job_id}_{reel_id}.mp4"


async def _reels_collection():
    return (await get_database())["reels"]


async def _record_reel(user_id: str, result: Dict[str, Any], source_title: str = "") -> None:
    """Remember a rendered reel so it shows in the owner's gallery.

    Idempotency key: (job_id, reel_id). Rendering the same moment and audio again
    overwrites the same file, so it refreshes the same record.
    """
    candidate = result.get("candidate") or {}
    await (await _reels_collection()).update_one(
        {"job_id": result["job_id"], "reel_id": result["reel_id"]},
        {"$set": {
            "user_id": user_id,
            "status": result.get("status") or "ready",
            "stage": result.get("stage") or "done",
            "started_at": result.get("started_at"),
            "candidate_id": candidate.get("id") or "",
            "framing": result.get("framing") or "fit",
            "focus": int(result.get("focus") if result.get("focus") is not None else 50),
            "captions": bool(result.get("captions")),
            "title": candidate.get("title") or "Reel",
            "video_id": candidate.get("video_id") or "",
            "source_title": source_title,
            "start_time": float(candidate.get("start_time") or 0.0),
            "duration_seconds": float(result.get("duration_seconds") or 0.0),
            "audio_mode": result.get("audio_mode"),
            "voice_language": result.get("voice_language"),
            "license_label": candidate.get("license_label") or "",
            "safe_to_export": bool(result.get("safe_to_export")),
            "created_at": datetime.utcnow(),
        }},
        upsert=True,
    )


# --- shorts are made in the background -------------------------------------------
# The request that asks for a short returns at once; the page then asks how it is
# going. Idempotency key: (job_id, reel_id), where reel_id names the moment and its look.
RENDER_TIMEOUT_SECONDS = 420.0
MAX_RENDERS_PER_USER = 2
RENDER_FAILED = "We couldn't make this short. Please try again."
# "job_id:reel_id" -> (user_id, task) for the renders running in this process.
_RENDERS: Dict[str, Any] = {}
# ffmpeg is heavy: at most two renders run at a time across all users, the rest wait.
_render_slots = asyncio.Semaphore(2)


def _reel_state(row: dict) -> str:
    status = row.get("status") or "ready"  # records from before background rendering are finished shorts
    if status == "rendering":
        started = row.get("started_at")
        # A render that outlived its time limit was lost (for example to a restart).
        if not started or (datetime.utcnow() - started).total_seconds() > RENDER_TIMEOUT_SECONDS + 30:
            return "failed"
    return status


def _reel_view(row: dict, user_id: str, token: Optional[str] = None) -> Optional[dict]:
    """A short as the page sees it, or None when it is finished but its file is gone."""
    job_id, reel_id = row.get("job_id", ""), row.get("reel_id", "")
    state = _reel_state(row)
    view = {k: v for k, v in row.items() if k not in ("_id", "user_id")}
    view.update({
        "status": state,
        "candidate": {
            "id": row.get("candidate_id") or "", "title": row.get("title") or "",
            "video_id": row.get("video_id") or "", "license_label": row.get("license_label") or "",
        },
    })
    if state == "ready":
        if not _reel_path(job_id, reel_id).exists():
            return None
        view["video_url"] = f"/api/v1/reel/{job_id}/download/{reel_id}"
        view["media_token"] = token or create_media_token(job_id, REEL_MEDIA_KIND, user_id)
    elif state == "failed":
        view["message"] = RENDER_FAILED
    return view


async def _run_render(user_id: str, job_id: str, job: dict, candidate_idx: int, reel_id: str,
                      look: Dict[str, Any], source_title: str) -> None:
    """Make the short and record the outcome. Every path ends in "ready" or "failed"."""
    reels = await _reels_collection()
    key = {"job_id": job_id, "reel_id": reel_id}

    async def on_stage(stage: str) -> None:
        await reels.update_one(key, {"$set": {"stage": stage}})

    try:
        async with _render_slots:
            # The time limit counts from here, not from the wait for a free slot.
            await reels.update_one(key, {"$set": {"started_at": datetime.utcnow()}})
            result = await asyncio.wait_for(
                get_reel_service().render_reel(
                    job_id=job_id, job_data=job, candidate_idx=candidate_idx, on_stage=on_stage, **look),
                timeout=RENDER_TIMEOUT_SECONDS,
            )
        if result["reel_id"] != reel_id:
            raise RuntimeError(f"Rendered {result['reel_id']} while {reel_id} was asked for")
        await _record_reel(user_id, result, source_title)
    except Exception:
        # The cause (a download, ffmpeg or file error) is for the log, not the user's screen.
        logger.exception("Short %s of %s could not be made", reel_id, job_id)
        try:
            _reel_path(job_id, reel_id).unlink(missing_ok=True)
            await reels.update_one(key, {"$set": {"status": "failed"}})
        except Exception:
            # The page reports the render as failed once its time limit passes.
            logger.exception("Could not record the failure of short %s of %s", reel_id, job_id)


@router.get("/mine")
async def list_my_reels(current_user: dict = Depends(get_current_user)):
    """The signed-in user's shorts, newest first: finished ones whose file exists, and those being made."""
    rows = await (
        (await _reels_collection())
        .find({"user_id": current_user["sub"]}, {"_id": 0, "user_id": 0})
        .sort("created_at", -1)
        .limit(MAX_LISTED_REELS)
        .to_list(length=MAX_LISTED_REELS)
    )
    tokens: Dict[str, str] = {}
    reels = []
    for row in rows:
        job_id, reel_id = row.get("job_id", ""), row.get("reel_id", "")
        if not (_SAFE_ID.match(job_id) and _SAFE_ID.match(reel_id)) or _reel_state(row) == "failed":
            continue
        if job_id not in tokens:
            tokens[job_id] = create_media_token(job_id, REEL_MEDIA_KIND, current_user["sub"])
        view = _reel_view(row, current_user["sub"], tokens[job_id])
        if view:
            reels.append(view)
    return {"reels": reels}


@router.get("/sources")
async def list_reel_sources(current_user: dict = Depends(get_current_user)):
    """Finished summaries a reel can be cut from: they have a highlight video on disk.
    The same set of videos summarised twice is listed once, newest first."""
    rows = await (
        (await get_jobs_collection())
        .find(
            {
                "user_id": current_user["sub"],
                "status": {"$in": ["completed", "partial_success"]},
                "video_path": {"$nin": [None, ""]},
            },
            {"_id": 0, "job_id": 1, "video_ids": 1, "video_path": 1, "updated_at": 1,
             "rights_snapshot.sources.source_id": 1, "rights_snapshot.sources.title": 1},
        )
        .sort("updated_at", -1)
        .limit(MAX_LISTED_SOURCES)
        .to_list(length=MAX_LISTED_SOURCES)
    )
    seen, sources = set(), []
    for row in rows:
        video_ids = row.get("video_ids") or []
        key = tuple(sorted(video_ids))
        if key in seen or not os.path.exists(row.get("video_path") or ""):
            continue
        seen.add(key)
        title = summary_title(video_ids, _source_titles(row))
        sources.append({
            "job_id": row["job_id"],
            "title": title,
            "video_ids": video_ids[:5],
            "updated_at": row.get("updated_at"),
        })
    return {"sources": sources}


async def _begin_pick(set_id: str, user_id: str, video_id: str, query: str, title: str) -> dict:
    now = datetime.utcnow()
    fresh = {
        "set_id": set_id, "user_id": user_id, "video_id": video_id, "query": query, "title": title,
        "status": "picking", "stage": "captions", "listened": None, "failure": "", "moments": [],
        "picker_version": PICKER_VERSION,
        "started_at": now, "updated_at": now,
    }
    await (await _short_sets()).update_one({"set_id": set_id}, {"$set": fresh, "$setOnInsert": {"created_at": now}}, upsert=True)
    task = asyncio.create_task(_run_pick(set_id, user_id, video_id, query))
    _PICKS[set_id] = (user_id, task)

    def forget(done, sid=set_id):
        if _PICKS.get(sid, (None, None))[1] is done:
            _PICKS.pop(sid, None)

    task.add_done_callback(forget)
    return _set_view(fresh)


@router.post("/shorts")
async def start_shorts(payload: ShortsRequest, current_user: dict = Depends(get_current_user)):
    """Pick the best moments of one video. Asking again for the same video and search returns the same set."""
    user_id = current_user["sub"]
    set_id = _short_set_id(user_id, payload.video_id)
    query = " ".join(payload.query.split())
    sets = await _short_sets()
    doc = await sets.find_one({"set_id": set_id}, {"_id": 0})

    running = [sid for sid, (owner, task) in _PICKS.items() if owner == user_id and not task.done()]
    same = bool(doc) and doc.get("picker_version") == PICKER_VERSION and (doc.get("query") or "") == query
    if same:
        status = _set_view(doc)["status"]
        # "picking" with no task here means the pick was lost to a restart: start it again.
        if status == "ready" or (status == "picking" and set_id in running):
            return _set_view(doc)

    if set_id not in running and len(running) >= MAX_PICKS_PER_USER:
        raise HTTPException(429, "We are still finding moments in the videos you already started. Try again in a moment.")

    return await _begin_pick(set_id, user_id, payload.video_id, query, (doc or {}).get("title") or " ".join(payload.title.split()))


@router.get("/shorts")
async def list_my_shorts(current_user: dict = Depends(get_current_user)):
    """Videos the user got moments from, newest first, so a pick left half-way is easy to reopen."""
    rows = await (
        (await _short_sets())
        .find({"user_id": current_user["sub"], "status": {"$in": ["ready", "picking"]}}, {"_id": 0})
        .sort("updated_at", -1)
        .limit(MAX_LISTED_SETS)
        .to_list(length=MAX_LISTED_SETS)
    )
    return {"sets": [view for view in map(_set_view, rows) if view["status"] != "failed"]}


@router.get("/shorts/{set_id}")
async def get_shorts(set_id: str, current_user: dict = Depends(get_current_user)):
    """Where the picking stands: picking, ready or failed (with a plain reason)."""
    if not SHORT_SET_ID.match(set_id):
        raise HTTPException(404, "Shorts not found")
    doc = await _owned_set(set_id, current_user)
    user_id = current_user["sub"]
    stale = doc.get("status") == "ready" and doc.get("picker_version") != PICKER_VERSION
    if stale and set_id not in _PICKS:
        # Moments from an older picker are not shown again: the same video and search are picked afresh.
        busy = sum(1 for owner, task in _PICKS.values() if owner == user_id and not task.done())
        if busy < MAX_PICKS_PER_USER:
            return await _begin_pick(set_id, user_id, doc["video_id"], doc.get("query") or "", doc.get("title") or "")
    return _set_view(doc)


class RenderReelRequest(BaseModel):
    candidate_idx: int = Field(0, ge=0, le=3, description="Index of the chosen highlight moment (0-3)")
    # Sent with picked moments, so a set that was picked again cannot render a different moment.
    candidate_id: Optional[str] = Field(None, max_length=64)
    framing: str = Field("fit", pattern="^(fit|fill)$", description="Whole picture on blurred bars, or cropped to fill the screen")
    focus: int = Field(50, description="Which part of the picture a filled short keeps: 0 left, 50 centre, 100 right")
    captions: bool = Field(False, description="Burn the spoken words into the short")

    @field_validator("focus")
    @classmethod
    def _known_focus(cls, value: int) -> int:
        if value not in FOCUS_STEPS:
            raise ValueError(f"focus must be one of {FOCUS_STEPS}")
        return value
    # A short keeps the source video's own audio. The narrator was removed, so a
    # request that still asks for one is refused rather than quietly changed.
    audio_mode: str = Field("original", pattern="^original$", description="Audio track; only the source audio")


class CandidateItem(BaseModel):
    id: str
    index: int
    title: str
    text: str
    start_time: float
    duration_seconds: float
    video_id: str
    is_cc_by: bool
    license_label: str
    safe_to_export: bool
    # "highlight" when start_time is a position in the merged video, not in the source video.
    timeline: Optional[str] = None
    matches_search: bool = False
    has_captions: bool = False


class ReelCandidatesResponse(BaseModel):
    job_id: str
    candidates: List[CandidateItem]


@router.get("/{job_id}/candidates", response_model=ReelCandidatesResponse)
async def get_candidates(
    job_id: str,
    current_user: dict = Depends(get_current_user),
):
    """
    Get top 3-4 viral moments available for 9:16 reel generation from this job.
    """
    job = await _owned_source(job_id, current_user)

    svc = get_reel_service()
    candidates = [{**c, "has_captions": bool(c.get("captions"))} for c in svc.get_reel_candidates(job)]
    return ReelCandidatesResponse(job_id=job_id, candidates=candidates)


@router.post("/{job_id}/render")
async def render_reel_endpoint(
    job_id: str,
    payload: RenderReelRequest,
    current_user: dict = Depends(get_current_user),
):
    """
    Start making a 9:16 short from the selected moment and answer at once. The same
    moment and look asked for again returns the short already made or being made.
    """
    job = await _owned_source(job_id, current_user)
    user_id = current_user["sub"]

    svc = get_reel_service()
    # render_reel would silently fall back to clip 0 for an index past the job's candidates.
    candidates = svc.get_reel_candidates(job)
    if payload.candidate_idx >= len(candidates):
        raise HTTPException(status_code=422, detail="candidate_idx is out of range for this job")
    if payload.candidate_id and candidates[payload.candidate_idx].get("id") != payload.candidate_id:
        raise HTTPException(status_code=409, detail="These moments have changed. Reload the page and pick again.")
    candidate = candidates[payload.candidate_idx]
    look = {
        "framing": payload.framing,
        "focus": payload.focus if payload.framing == "fill" else 50,
        "captions": payload.captions and bool(candidate.get("captions")),
    }
    reel_id = reel_id_for(candidate["id"], **look)
    if not _SAFE_ID.match(reel_id):
        raise HTTPException(status_code=422, detail="This moment cannot be made into a short.")

    reels = await _reels_collection()
    running = [k for k, (owner, task) in _RENDERS.items() if owner == user_id and not task.done()]
    row = await reels.find_one({"job_id": job_id, "reel_id": reel_id}, {"_id": 0})
    if row:
        view = _reel_view(row, user_id)
        being_made = row.get("status") == "rendering" and f"{job_id}:{reel_id}" in running
        if view and (view["status"] == "ready" or being_made):
            return view
    if len(running) >= MAX_RENDERS_PER_USER:
        raise HTTPException(429, "Two of your shorts are still being made. Try again when one is ready.")

    source_title = job.get("short_source_title") or _source_titles(job).get(candidate.get("video_id"), "")
    started = {
        "job_id": job_id, "reel_id": reel_id, "candidate": candidate, "status": "rendering", "stage": "fetching",
        "started_at": datetime.utcnow(), "audio_mode": "original", "voice_language": "original",
        "duration_seconds": candidate.get("duration_seconds"), "safe_to_export": candidate.get("safe_to_export"),
        **look,
    }
    await _record_reel(user_id, started, source_title)
    task = asyncio.create_task(_run_render(user_id, job_id, job, payload.candidate_idx, reel_id, look, source_title))
    _RENDERS[f"{job_id}:{reel_id}"] = (user_id, task)

    def forget(done, key=f"{job_id}:{reel_id}"):
        if _RENDERS.get(key, (None, None))[1] is done:
            _RENDERS.pop(key, None)

    task.add_done_callback(forget)
    return _reel_view(await reels.find_one({"job_id": job_id, "reel_id": reel_id}, {"_id": 0}), user_id)


@router.get("/{job_id}/render/{reel_id}")
async def render_status(job_id: str, reel_id: str, current_user: dict = Depends(get_current_user)):
    """How a short is coming along: rendering (with its stage), ready (with its link) or failed."""
    if not _SAFE_ID.match(job_id) or not _SAFE_ID.match(reel_id):
        raise HTTPException(status_code=404, detail="Short not found")
    job = await _owned_source(job_id, current_user)
    row = await (await _reels_collection()).find_one({"job_id": job_id, "reel_id": reel_id}, {"_id": 0})
    view = _reel_view(row, job.get("user_id") or current_user["sub"]) if row else None
    if not view:
        raise HTTPException(status_code=404, detail="Short not found")
    return view


@router.get("/{job_id}/download/{reel_id}")
async def download_or_stream_reel(
    job_id: str,
    reel_id: str,
    download: bool = Query(False, description="Whether to trigger download attachment"),
    token: Optional[str] = Query(None, description="Media token returned by /render"),
    current_user: Optional[dict] = Depends(get_current_user_optional),
):
    """
    Stream or download the generated 9:16 MP4 reel (owner or valid media token only).
    """
    if not _SAFE_ID.match(job_id) or not _SAFE_ID.match(reel_id):
        raise HTTPException(status_code=404, detail="Reel video not found or not rendered yet")
    if SHORT_SET_ID.match(job_id):
        if not (token and verify_media_token(token, job_id, REEL_MEDIA_KIND)):
            if not current_user:
                raise HTTPException(401, "Authentication required")
            await _owned_set(job_id, current_user)
    else:
        await _get_media_job(job_id, REEL_MEDIA_KIND, token, current_user)

    reel_path = _reel_path(job_id, reel_id)

    if not reel_path.exists():
        raise HTTPException(status_code=404, detail="Reel video not found or not rendered yet")

    return FileResponse(
        str(reel_path),
        media_type="video/mp4",
        filename=f"vidfusion_reel_{job_id[:8]}.mp4" if download else None,
        content_disposition_type="attachment" if download else "inline",
    )


@router.delete("/{job_id}/{reel_id}")
async def delete_reel(
    job_id: str,
    reel_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Remove one of the owner's reels: its gallery entry and its file."""
    if not _SAFE_ID.match(job_id) or not _SAFE_ID.match(reel_id):
        raise HTTPException(status_code=404, detail="Reel not found")
    await _owned_source(job_id, current_user)

    deleted = await (await _reels_collection()).delete_one(
        {"job_id": job_id, "reel_id": reel_id, "user_id": current_user["sub"]}
    )
    path = _reel_path(job_id, reel_id)
    had_file = path.exists()
    if had_file:
        path.unlink()
    if not deleted.deleted_count and not had_file:
        raise HTTPException(status_code=404, detail="Reel not found")
    return {"success": True}
