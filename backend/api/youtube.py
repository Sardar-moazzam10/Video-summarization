"""Server-side YouTube Data API proxy used by the video search pages."""

import hashlib
import json
import logging
import sys
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

import httpx
import re
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Path as PathParam, Query
from fastapi.responses import FileResponse, RedirectResponse
from pydantic import BaseModel, Field

from ..services import thumb_cache
from ..services.media_probe import prime_duration_cache

from ..core.config import get_settings
from ..core.database import get_database
from ..core.security import get_current_user

logger = logging.getLogger(__name__)

# Every YouTube search costs 100 units of a 10,000-a-day quota shared by all users, so
# results are kept and reused. Idempotency key: the normalised request (see _cache_key).
SEARCH_CACHE_COLLECTION = "youtube_search_cache"
SEARCH_CACHE_FRESH = timedelta(hours=6)       # a repeated search is answered from the cache
SEARCH_CACHE_KEEP_SECONDS = 30 * 24 * 3600    # recommendations may reuse older entries
SEARCH_USAGE_COLLECTION = "youtube_search_usage"

# Shown as recommendations to someone with no searches of their own yet.
SEED_SEARCH = "Andrew Huberman sleep science"
SEED_KEYWORDS = ["Neural Networks", "Gradient Descent", "Climate Change", "Inflation rate"]
MAX_RECOMMENDED_VIDEOS = 6
MAX_RECOMMENDED_KEYWORDS = 4


router = APIRouter(prefix="/api/v1/youtube", tags=["youtube"])

_ISO_DURATION = re.compile(r"^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$")

def _duration_seconds(value):
    match = _ISO_DURATION.match(str(value or ""))
    if not match:
        return None
    hours, minutes, seconds = (int(part or 0) for part in match.groups())
    total = hours * 3600 + minutes * 60 + seconds
    return float(total) if total > 0 else None


def _cache_enabled() -> bool:
    # Tests mock the YouTube HTTP calls and assert on them; a cache hit from an
    # earlier run on the same local database would silently skip those calls.
    return "pytest" not in sys.modules


def _cache_key(q: str, duration: str, max_results: int, license_val: str, with_rights: bool) -> str:
    request = [" ".join(q.lower().split()), duration, int(max_results), license_val or "any", bool(with_rights)]
    return hashlib.sha256(json.dumps(request).encode()).hexdigest()


_cache_index_ready = False


async def _search_cache():
    global _cache_index_ready
    collection = (await get_database())[SEARCH_CACHE_COLLECTION]
    if not _cache_index_ready:
        await collection.create_index("fetched_at", expireAfterSeconds=SEARCH_CACHE_KEEP_SECONDS)
        _cache_index_ready = True
    return collection


_usage_index_ready = False


async def _charge_new_search(user_id: str) -> None:
    """Take one new search from the user's daily allowance, or refuse with 429.

    Atomic across API processes: the conditional upsert only matches while the
    count is under the limit; at the limit it collides with the existing row.
    """
    global _usage_index_ready
    if not _cache_enabled():
        return
    from pymongo.errors import DuplicateKeyError
    limit = get_settings().YOUTUBE_SEARCHES_PER_USER_PER_DAY
    now = datetime.utcnow()
    collection = (await get_database())[SEARCH_USAGE_COLLECTION]
    if not _usage_index_ready:
        await collection.create_index("expires_at", expireAfterSeconds=0)
        _usage_index_ready = True
    try:
        await collection.update_one(
            {"_id": f"{user_id}:{now:%Y-%m-%d}", "count": {"$lt": limit}},
            {"$inc": {"count": 1}, "$setOnInsert": {"expires_at": now + timedelta(days=2)}},
            upsert=True,
        )
    except DuplicateKeyError:
        raise HTTPException(429, detail=(
            f"You've run today's {limit} new YouTube searches. Searches you've already "
            "run still work, and new ones are available again after midnight UTC."
        ))


async def _cached_items(key: str, max_age: Optional[timedelta]) -> Optional[List[Dict[str, Any]]]:
    """Stored results for this request, or None. max_age=None accepts any stored age."""
    if not _cache_enabled():
        return None
    try:
        row = await (await _search_cache()).find_one({"_id": key})
    except Exception:
        logger.exception("YouTube search cache read failed")
        return None
    if not row:
        return None
    if max_age is not None and datetime.utcnow() - row["fetched_at"] > max_age:
        return None
    return row["items"]


async def _store_items(key: str, q: str, items: List[Dict[str, Any]]) -> None:
    if not _cache_enabled() or not items:
        return
    try:
        await (await _search_cache()).update_one(
            {"_id": key}, {"$set": {"q": q, "items": items, "fetched_at": datetime.utcnow()}}, upsert=True
        )
    except Exception:
        logger.exception("YouTube search cache write failed")


async def _search(q: str, duration: str, max_results: int, license_val: str, with_rights: bool,
                  max_age: Optional[timedelta] = SEARCH_CACHE_FRESH,
                  charge_user: Optional[str] = None) -> Dict[str, Any]:
    key = _cache_key(q, duration, max_results, license_val, with_rights)
    cached = await _cached_items(key, max_age)
    if cached is not None:
        return {"items": cached}
    if charge_user:
        await _charge_new_search(charge_user)
    result = await _search_live(q, duration, max_results, license_val, with_rights)
    await _store_items(key, q, result["items"])
    return result


@router.get("/search")
async def search_videos(
    q: str = Query(..., min_length=1, max_length=200),
    duration: str = Query("any", pattern="^(any|short|medium|long)$"),
    max_results: int = Query(20, ge=1, le=50),
    license: str = Query("any", pattern="^(any|creativeCommon|youtube)$"),
    include_rights: bool = Query(False, description="Whether to enrich items with status.license from videos.list"),
    # Every call spends the shared server API key's daily quota, so anonymous
    # callers must not be able to exhaust it for signed-in users.
    _user: dict = Depends(get_current_user),
):
    # Support both FastAPI dependency injection and direct function calls in tests
    license_val = license.default if hasattr(license, "default") else license
    is_rights_enabled = include_rights is True
    if hasattr(include_rights, "default"):
        is_rights_enabled = include_rights.default is True
    user = _user if isinstance(_user, dict) else {}
    user_id = user.get("user_id") or user.get("sub") or user.get("username")
    return await _search(q, duration, max_results, license_val, is_rights_enabled, charge_user=user_id)


async def _search_live(q: str, duration: str, max_results: int, license_val: str, is_rights_enabled: bool) -> Dict[str, Any]:
    api_key = get_settings().REACT_APP_YOUTUBE_API_KEY.strip()
    if not api_key:
        raise HTTPException(503, "YouTube search is not configured on the server.")

    params = {
        "part": "snippet",
        "q": q,
        "type": "video",
        "videoDuration": duration,
        "maxResults": max_results,
        "key": api_key,
    }
    if license_val and license_val != "any":
        params["videoLicense"] = license_val

    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.get(
                "https://www.googleapis.com/youtube/v3/search",
                params=params,
            )

            if response.is_error:
                try:
                    error = response.json().get("error", {})
                except ValueError:
                    error = {}
                reason = next(
                    (item.get("reason") for item in error.get("errors", []) if item.get("reason")),
                    None,
                )
                if reason in {"quotaExceeded", "dailyLimitExceeded"}:
                    detail = "YouTube search quota has been reached. Please try again later."
                elif reason in {"keyInvalid", "accessNotConfigured"}:
                    detail = "YouTube search is not configured correctly."
                else:
                    detail = error.get("message") or "YouTube search failed. Please try again."
                raise HTTPException(response.status_code, detail)

            data = response.json()
            items = data.get("items", [])

            # Opt-in Rights Enrichment: one batched call to videos.list(part=status)
            if is_rights_enabled and items:
                video_ids = [
                    item["id"]["videoId"]
                    for item in items
                    if isinstance(item.get("id"), dict) and item["id"].get("videoId")
                ]
                if video_ids:
                    videos_resp = await client.get(
                        "https://www.googleapis.com/youtube/v3/videos",
                        params={
                            "part": "status,contentDetails",
                            "id": ",".join(video_ids),
                            "key": api_key,
                        },
                    )
                    status_map = {}
                    duration_map = {}
                    if not videos_resp.is_error:
                        for v_item in videos_resp.json().get("items", []):
                            raw_id = v_item.get("id")
                            vid_str = raw_id if isinstance(raw_id, str) else (raw_id.get("videoId") if isinstance(raw_id, dict) else None)
                            if vid_str:
                                status_map[vid_str] = v_item.get("status", {}).get("license")
                                seconds = _duration_seconds(v_item.get("contentDetails", {}).get("duration"))
                                if seconds:
                                    duration_map[vid_str] = seconds
                                    prime_duration_cache(vid_str, seconds)

                    # A failed or incomplete videos.list response is explicit
                    # unverified evidence; the search filter alone grants nothing.
                    for item in items:
                        vid = item.get("id", {}).get("videoId")
                        raw_lic = status_map.get(vid)
                        if duration_map.get(vid):
                            item["duration_seconds"] = duration_map[vid]
                        if raw_lic == "creativeCommon":
                            item["rights"] = {
                                "youtube_license": "creativeCommon",
                                "license_identifier": "CC BY (YouTube)",
                                "license_version": None,
                                "attribution_required": True,
                                "verified_metadata": True,
                            }
                        elif raw_lic == "youtube":
                            item["rights"] = {
                                "youtube_license": "youtube",
                                "license_identifier": "YouTube Standard",
                                "license_version": None,
                                "attribution_required": False,
                                "verified_metadata": True,
                            }
                        else:
                            item["rights"] = {
                                "youtube_license": None,
                                "license_identifier": None,
                                "license_version": None,
                                "attribution_required": False,
                                "verified_metadata": False,
                            }

    except httpx.RequestError as exc:
        raise HTTPException(502, "Could not connect to YouTube. Please try again.") from exc

    if response.is_error:
        try:
            error = response.json().get("error", {})
        except ValueError:
            error = {}
        reason = next(
            (item.get("reason") for item in error.get("errors", []) if item.get("reason")),
            None,
        )
        if reason in {"quotaExceeded", "dailyLimitExceeded"}:
            detail = "YouTube search quota has been reached. Please try again later."
        elif reason in {"keyInvalid", "accessNotConfigured"}:
            detail = "YouTube search is not configured correctly."
        else:
            detail = error.get("message") or "YouTube search failed. Please try again."
        raise HTTPException(response.status_code, detail)

    return {"items": items}


def _slim(item: Dict[str, Any]) -> Optional[Dict[str, str]]:
    video_id = (item.get("id") or {}).get("videoId") if isinstance(item.get("id"), dict) else None
    if not video_id:
        return None
    snippet = item.get("snippet") or {}
    return {"video_id": video_id, "title": snippet.get("title") or "", "channel": snippet.get("channelTitle") or ""}


async def _recent_queries(username: Optional[str], origins: List[Optional[str]], limit: int) -> List[Dict[str, Any]]:
    """The user's own latest searches from the given pages, newest first, each query once."""
    if not username:
        return []
    rows = await (
        (await get_database())["history"]
        .find({"username": username, "type": "search", "origin": {"$in": origins}}, {"_id": 0, "query": 1, "videoIds": 1})
        .sort("timestamp", -1)
        .limit(40)
        .to_list(length=40)
    )
    seen, queries = set(), []
    for row in rows:
        query = (row.get("query") or "").strip()
        if query and query.lower() not in seen:
            seen.add(query.lower())
            queries.append({"query": query, "video_ids": row.get("videoIds") or []})
    return queries[:limit]


@router.get("/recommended")
async def recommended(
    kind: str = Query("search", pattern="^(search|keyword)$"),
    current_user: dict = Depends(get_current_user),
):
    """Start-screen recommendations built from results already stored.

    Opening a page never spends YouTube quota: the user's own searches are answered from
    the cache only. The seed suggestions for someone new are fetched once and then reused.
    """
    username = current_user.get("username")

    if kind == "search":
        # Same request shape the Search page sends, so its results are the ones in the cache.
        for recent in await _recent_queries(username, ["search", None], 5):
            items = await _cached_items(_cache_key(recent["query"], "any", 20, "any", True), None)
            if items:
                return {"basis": recent["query"], "own": True, "items": items[:MAX_RECOMMENDED_VIDEOS]}
        try:
            seeded = await _search(SEED_SEARCH, "any", 20, "any", True, max_age=None)
        except HTTPException as exc:
            logger.warning("No recommendations: seed search failed (%s)", exc.detail)
            return {"basis": None, "own": False, "items": []}
        return {"basis": SEED_SEARCH, "own": False, "items": seeded["items"][:MAX_RECOMMENDED_VIDEOS]}

    keywords: List[Dict[str, Any]] = []
    for recent in await _recent_queries(username, ["keyword"], MAX_RECOMMENDED_KEYWORDS):
        if recent["video_ids"]:
            keywords.append({"keyword": recent["query"], "own": True, "video_id": recent["video_ids"][0], "title": ""})
    for seed in SEED_KEYWORDS:
        if len(keywords) >= MAX_RECOMMENDED_KEYWORDS:
            break
        # "neural network" and "Neural Networks" are the same idea; do not offer both.
        if any(k["keyword"].lower().rstrip("s") == seed.lower().rstrip("s") for k in keywords):
            continue
        try:
            found = await _search(seed, "any", 5, "any", False, max_age=None)
        except HTTPException as exc:
            logger.warning("Seed keyword %r could not be loaded (%s)", seed, exc.detail)
            continue
        top = next((slim for slim in map(_slim, found["items"]) if slim), None)
        if top:
            keywords.append({"keyword": seed, "own": False, "video_id": top["video_id"], "title": top["title"]})
    return {"keywords": keywords}


class ThumbWarmRequest(BaseModel):
    video_ids: List[str] = Field(default_factory=list, max_length=thumb_cache.MAX_IDS_PER_CALL)


@router.post("/thumbs/warm")
async def warm_thumbnails(
    request: ThumbWarmRequest,
    background_tasks: BackgroundTasks,
    current_user: dict = Depends(get_current_user),
):
    """Keep local copies of the thumbnails a signed-in user is looking at.

    Downloading is started only here, behind sign-in and the rate limit; the public
    image route below never fetches anything itself.
    """
    background_tasks.add_task(thumb_cache.warm, request.video_ids)
    return {"accepted": len(request.video_ids)}


@router.get("/thumb/{video_id}")
async def thumbnail(video_id: str = PathParam(..., pattern=r"^[\w-]{11}$")):
    """A video's thumbnail: the local copy when there is one, else YouTube's own.

    No sign-in: an <img> cannot send a token, and thumbnails are public.
    """
    local = thumb_cache.thumb_path(video_id)
    if local.is_file():
        return FileResponse(local, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=604800"})
    # Not cacheable, or the browser would keep redirecting after the copy is saved.
    return RedirectResponse(thumb_cache.remote_url(video_id), status_code=307, headers={"Cache-Control": "no-store"})
