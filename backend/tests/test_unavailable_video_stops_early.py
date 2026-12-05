"""YouTube saying a video does not exist ends the search: no subtitle, duration or audio fallbacks.

A made-up 11-character ID took 93 s on the transcript page: YouTube's caption
API answered VideoUnavailable at once, and the code still ran yt-dlp
subtitles, three duration probes and an audio download.
"""
import asyncio
from unittest.mock import AsyncMock

import pytest
from youtube_transcript_api import VideoUnavailable

import backend.services.transcript_service as ts
from backend.services.transcript_service import TranscriptService, VideoUnavailableError


class _NoCache:
    async def find_one(self, *_a, **_k):
        return None


class _MissingVideoApi:
    def list(self, video_id):
        raise VideoUnavailable(video_id)


def _service(monkeypatch, fallbacks):
    monkeypatch.setattr(ts, "append_event", AsyncMock(), raising=False)
    monkeypatch.setattr(ts, "_youtube_blocked_until", 0.0)
    monkeypatch.setattr(ts, "make_transcript_api", lambda: _MissingVideoApi())
    monkeypatch.setattr("backend.services.media_probe.get_video_duration_seconds",
                        lambda *_a, **_k: fallbacks.append("duration") or None)
    svc = TranscriptService.__new__(TranscriptService)
    svc.transcripts = _NoCache()
    svc._fetch_ytdlp = lambda *_a, **_k: fallbacks.append("yt_dlp") or None
    return svc


def test_get_transcript_stops_at_video_unavailable(monkeypatch):
    fallbacks = []
    svc = _service(monkeypatch, fallbacks)
    with pytest.raises(VideoUnavailableError):
        asyncio.run(svc.get_transcript("zzzzzzzzzz1"))
    assert fallbacks == []


def test_preflight_reports_a_missing_video_without_fallbacks(monkeypatch):
    fallbacks = []
    svc = _service(monkeypatch, fallbacks)
    res = asyncio.run(svc.preflight_source("zzzzzzzzzz1"))
    assert res["ready"] is False
    assert res["error_code"] == "VIDEO_UNAVAILABLE"
    assert fallbacks == []
