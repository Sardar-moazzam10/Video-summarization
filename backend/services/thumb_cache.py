"""Local copies of YouTube thumbnails, so saved work still has its pictures offline."""

import asyncio
import logging
import os
import re
from pathlib import Path
from typing import Iterable, List

import httpx

logger = logging.getLogger(__name__)

THUMB_DIR = Path("audio_cache/thumbs")
VIDEO_ID = re.compile(r"^[\w-]{11}$")
MAX_IDS_PER_CALL = 60
MAX_BYTES = 512 * 1024
_FETCH_TIMEOUT = 10.0
_CONCURRENCY = 4


def remote_url(video_id: str) -> str:
    return f"https://i.ytimg.com/vi/{video_id}/mqdefault.jpg"


def thumb_path(video_id: str) -> Path:
    if not VIDEO_ID.match(video_id or ""):
        raise ValueError("not a YouTube video id")
    return THUMB_DIR / f"{video_id}.jpg"


async def _fetch_one(client: httpx.AsyncClient, video_id: str, gate: asyncio.Semaphore) -> bool:
    target = thumb_path(video_id)
    async with gate:
        try:
            response = await client.get(remote_url(video_id))
        except httpx.HTTPError as exc:
            logger.warning("Thumbnail %s not saved: %s", video_id, exc)
            return False
    body = response.content
    if response.status_code != 200 or not body or len(body) > MAX_BYTES:
        logger.warning("Thumbnail %s not saved: HTTP %s, %d bytes", video_id, response.status_code, len(body))
        return False
    # Idempotency key: the video id. Written beside the target then swapped in, so a
    # half-written file is never served and a repeated call just rewrites the same image.
    partial = target.with_suffix(f".{os.getpid()}.part")
    partial.write_bytes(body)
    os.replace(partial, target)
    return True


async def warm(video_ids: Iterable[str]) -> List[str]:
    """Save the thumbnails not on disk yet. Returns the ids saved by this call."""
    wanted = [v for v in dict.fromkeys(video_ids) if VIDEO_ID.match(v or "")][:MAX_IDS_PER_CALL]
    missing = [v for v in wanted if not thumb_path(v).is_file()]
    if not missing:
        return []
    THUMB_DIR.mkdir(parents=True, exist_ok=True)
    gate = asyncio.Semaphore(_CONCURRENCY)
    async with httpx.AsyncClient(timeout=_FETCH_TIMEOUT) as client:
        saved = await asyncio.gather(*[_fetch_one(client, v, gate) for v in missing])
    return [v for v, ok in zip(missing, saved) if ok]
