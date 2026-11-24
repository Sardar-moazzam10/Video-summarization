"""
VidFusion Reel Studio API Endpoints.
Enables generating 9:16 vertical shorts/reels from completed jobs.
"""
import logging
import os
import re
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, Optional, List
from fastapi import APIRouter, HTTPException, Depends, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from ..core.database import get_database
from ..core.security import create_media_token, get_current_user, get_current_user_optional
from ..services.reel_service import get_reel_service
from .merge import _get_media_job, _get_owned_job, _source_titles, get_jobs_collection

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/reel", tags=["Reel Studio"])

# Reels are private to the job owner. <video src> cannot send a Bearer
# header, so playback/download uses a short-lived token scoped to this kind.
REEL_MEDIA_KIND = "reel"
_SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
REELS_DIR = Path("audio_cache/reels")
MAX_LISTED_REELS = 100
MAX_LISTED_SOURCES = 60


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


@router.get("/mine")
async def list_my_reels(current_user: dict = Depends(get_current_user)):
    """The signed-in user's rendered reels, newest first. Reels whose file was cleaned up are left out."""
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
        if not (_SAFE_ID.match(job_id) and _SAFE_ID.match(reel_id)) or not _reel_path(job_id, reel_id).exists():
            continue
        if job_id not in tokens:
            tokens[job_id] = create_media_token(job_id, REEL_MEDIA_KIND, current_user["sub"])
        reels.append({
            **row,
            "video_url": f"/api/v1/reel/{job_id}/download/{reel_id}",
            "media_token": tokens[job_id],
        })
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
        titles = _source_titles(row)
        names = [titles[v] for v in video_ids if v in titles]
        count = len(video_ids)
        title = (
            f"Summary of {count} video{'s' if count != 1 else ''}" if not names
            else names[0] if len(names) == 1 else f"{names[0]} + {len(names) - 1} more"
        )
        sources.append({
            "job_id": row["job_id"],
            "title": title,
            "video_ids": video_ids[:5],
            "updated_at": row.get("updated_at"),
        })
    return {"sources": sources}


class RenderReelRequest(BaseModel):
    candidate_idx: int = Field(0, ge=0, le=3, description="Index of the chosen highlight moment (0-3)")
    audio_mode: str = Field("original", pattern="^(original|voiceover)$", description="Audio track mode")
    voice_language: str = Field("en", pattern="^(en|ur|hi)$", description="Voice language if voiceover is selected")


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
    job = await _get_owned_job(job_id, current_user)

    svc = get_reel_service()
    candidates = svc.get_reel_candidates(job)
    return ReelCandidatesResponse(job_id=job_id, candidates=candidates)


@router.post("/{job_id}/render")
async def render_reel_endpoint(
    job_id: str,
    payload: RenderReelRequest,
    current_user: dict = Depends(get_current_user),
):
    """
    Render a 9:16 vertical reel from the selected moment.
    """
    job = await _get_owned_job(job_id, current_user)

    svc = get_reel_service()
    # render_reel would silently fall back to clip 0 for an index past the job's candidates.
    if payload.candidate_idx >= len(svc.get_reel_candidates(job)):
        raise HTTPException(status_code=422, detail="candidate_idx is out of range for this job")
    try:
        result = await svc.render_reel(
            job_id=job_id,
            job_data=job,
            candidate_idx=payload.candidate_idx,
            audio_mode=payload.audio_mode,
            voice_lang=payload.voice_language,
        )
        result["media_token"] = create_media_token(job_id, REEL_MEDIA_KIND, current_user["sub"])
        try:
            source_id = (result.get("candidate") or {}).get("video_id")
            await _record_reel(current_user["sub"], result, _source_titles(job).get(source_id, ""))
        except Exception:
            # The reel itself is rendered and playable; only its gallery entry is missing.
            logger.exception("Could not record reel %s for job %s", result.get("reel_id"), job_id)
        return result
    except HTTPException:
        raise
    except Exception:
        # The cause (an ffmpeg or file error) is for the log, not the user's screen.
        logger.exception("Reel render failed for job %s", job_id)
        raise HTTPException(status_code=500, detail="The reel could not be created. Please try again.")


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
    await _get_owned_job(job_id, current_user)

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
