"""Keyword search must tell "this video has no English captions" from "YouTube
could not be asked". Both used to come back as "no captions": a YouTube block
returned None (404) and the 12 s timeout escaped as a 500, which the keyword
page also counted as "skipped without English captions"."""
import asyncio
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient
from youtube_transcript_api._errors import IpBlocked, TranscriptsDisabled

from backend.services import transcript_service as ts
from backend.services.transcript_service import CaptionsUnreachable, TranscriptService


class _Collection:
    async def find_one(self, *a, **k):
        return None

    async def update_one(self, *a, **k):
        return MagicMock(matched_count=1)


@pytest.fixture
def service(monkeypatch):
    monkeypatch.setattr(ts, "_youtube_blocked_until", 0.0)
    monkeypatch.setattr(ts, "append_event", AsyncMock(), raising=False)
    return TranscriptService({"transcripts": _Collection()})


@pytest.mark.asyncio
async def test_a_youtube_block_is_unreachable_not_no_captions(service):
    with patch.object(ts, "YouTubeTranscriptApi") as api:
        api.return_value.list.side_effect = IpBlocked("vid")
        with pytest.raises(CaptionsUnreachable):
            await service.get_transcript("vid", allow_whisper=False, fast_search=True)


@pytest.mark.asyncio
async def test_a_slow_youtube_is_unreachable_not_a_server_error(service, monkeypatch):
    def slow(video_id):
        import time
        time.sleep(0.3)
        return None
    monkeypatch.setattr(service, "_fetch_fast_english_transcript", slow)
    monkeypatch.setattr(ts, "FAST_CAPTION_TIMEOUT_SECONDS", 0.05)
    with pytest.raises(CaptionsUnreachable):
        await service.get_transcript("vid", allow_whisper=False, fast_search=True)


@pytest.mark.asyncio
async def test_disabled_captions_are_still_no_captions(service):
    with patch.object(ts, "YouTubeTranscriptApi") as api:
        api.return_value.list.side_effect = TranscriptsDisabled("vid")
        assert await service.get_transcript("vid", allow_whisper=False, fast_search=True) is None


def test_the_route_answers_503_with_a_plain_message():
    from backend.api import transcript as route
    from backend.core.security import get_current_user
    from backend.main import app

    svc = MagicMock()
    svc.get_transcript = AsyncMock(side_effect=CaptionsUnreachable("vid"))
    app.dependency_overrides[get_current_user] = lambda: {"sub": "u", "role": "user", "username": "u"}
    try:
        with patch.object(route, "get_transcript_service", AsyncMock(return_value=svc)):
            r = TestClient(app).get("/api/v1/transcript", params={"videoId": "arj7oStGLkU", "fast_search": True})
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 503
    assert "YouTube" in r.json()["detail"]


def _listing_whose_english_fetch_raises(exc):
    from youtube_transcript_api._errors import NoTranscriptFound
    english = MagicMock(language_code="en")
    english.fetch.side_effect = exc
    listing = MagicMock()
    listing.find_manually_created_transcript.side_effect = NoTranscriptFound("vid", ["en"], [])
    listing.find_generated_transcript.return_value = english
    listing.__iter__ = lambda self: iter([english])
    return listing


@pytest.mark.asyncio
async def test_a_block_while_downloading_english_captions_is_unreachable(service):
    """Reproduced live: the list call succeeded, the caption download was IP-blocked,
    and the video was reported as having 'non-English captions only (['en'])'."""
    with patch.object(ts, "YouTubeTranscriptApi") as api:
        api.return_value.list.return_value = _listing_whose_english_fetch_raises(IpBlocked("vid"))
        with pytest.raises(CaptionsUnreachable):
            await service.get_transcript("vid", allow_whisper=False, fast_search=True)
    assert ts._youtube_blocked_until > 0


@pytest.mark.asyncio
async def test_only_non_english_tracks_is_still_no_captions(service):
    from youtube_transcript_api._errors import NoTranscriptFound
    listing = MagicMock()
    listing.find_manually_created_transcript.side_effect = NoTranscriptFound("vid", ["en"], [])
    listing.find_generated_transcript.side_effect = NoTranscriptFound("vid", ["en"], [])
    listing.__iter__ = lambda self: iter([MagicMock(language_code="fr")])
    with patch.object(ts, "YouTubeTranscriptApi") as api:
        api.return_value.list.return_value = listing
        assert await service.get_transcript("vid", allow_whisper=False, fast_search=True) is None
