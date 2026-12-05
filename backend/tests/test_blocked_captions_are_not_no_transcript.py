"""While YouTube refuses caption requests, coming back empty-handed says
nothing about whether the video has a transcript. A 35-minute video with
captions (too long to transcribe from audio) was shown "No transcript
available." during a block; it is now "YouTube didn't answer"."""
import time
from unittest.mock import AsyncMock, MagicMock

import pytest

from backend.services import transcript_service as ts
from backend.services.transcript_service import CaptionsUnreachable, TranscriptService


class _Collection:
    async def find_one(self, *a, **k):
        return None

    async def update_one(self, *a, **k):
        return MagicMock(matched_count=1)


@pytest.fixture
def service(monkeypatch):
    monkeypatch.setattr(ts, "append_event", AsyncMock(), raising=False)
    svc = TranscriptService({"transcripts": _Collection()})
    monkeypatch.setattr(svc, "_fetch_youtube_api", lambda vid, *_a: None)
    monkeypatch.setattr(svc, "_fetch_ytdlp", lambda vid: None)
    import backend.services.media_probe as probe
    monkeypatch.setattr(probe, "get_video_duration_seconds", lambda vid: 2099.0)
    return svc


@pytest.mark.asyncio
async def test_nothing_found_during_a_block_is_unreachable(service, monkeypatch):
    monkeypatch.setattr(ts, "_youtube_blocked_until", time.monotonic() + 300)
    with pytest.raises(CaptionsUnreachable):
        await service.get_transcript("RTgJSQtvo88")


@pytest.mark.asyncio
async def test_nothing_found_without_a_block_is_still_no_transcript(service, monkeypatch):
    monkeypatch.setattr(ts, "_youtube_blocked_until", 0.0)
    assert await service.get_transcript("RTgJSQtvo88") is None
