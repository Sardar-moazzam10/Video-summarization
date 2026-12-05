"""A transcript fetched by the preflight check is the one the job uses: YouTube is asked once."""
import asyncio
from unittest.mock import AsyncMock

import backend.services.transcript_service as ts
from backend.services.transcript_service import TranscriptService

TRANSCRIPT = [
    {"start": float(i * 5), "duration": 5.0, "text": f"this is english sentence number {i} about the topic"}
    for i in range(40)
]


class _MemoryCache:
    def __init__(self):
        self.docs = {}

    async def find_one(self, query, *_a, **_k):
        return self.docs.get(query["video_id"])

    async def update_one(self, query, update, upsert=False):
        doc = self.docs.setdefault(query["video_id"], {})
        doc.update(update["$set"])


def _service(calls):
    svc = TranscriptService.__new__(TranscriptService)
    svc.transcripts = _MemoryCache()

    def fake_api(video_id, max_retries=2, outcome=None):
        calls.append(video_id)
        return [dict(seg) for seg in TRANSCRIPT]

    svc._fetch_youtube_api = fake_api
    svc._fetch_ytdlp = lambda *_a, **_k: None
    return svc


def test_job_reuses_the_transcript_the_preflight_fetched(monkeypatch):
    monkeypatch.setattr(ts, "append_event", AsyncMock(), raising=False)
    monkeypatch.setattr(ts, "_youtube_blocked_until", 0.0)
    calls = []
    svc = _service(calls)

    async def run():
        pre = await svc.preflight_source("FyjA5IfpnV0")
        assert pre["ready"] is True
        return await svc.get_transcript("FyjA5IfpnV0")

    result = asyncio.run(run())
    assert result["cached"] is True
    assert result["source"] == "youtube_api"
    assert calls == ["FyjA5IfpnV0"]
