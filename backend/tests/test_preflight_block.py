"""Preflight must tell "YouTube refused us" apart from "this video has no captions"."""
import asyncio

from backend.services.transcript_service import TranscriptService


class _NoCache:
    async def find_one(self, *_a, **_k):
        return None


def _service(youtube_blocked: bool):
    svc = TranscriptService.__new__(TranscriptService)
    svc.transcripts = _NoCache()

    def fake_api(video_id, max_retries=2, outcome=None):
        if youtube_blocked and outcome is not None:
            outcome["blocked"] = True
        return None

    svc._fetch_youtube_api = fake_api
    svc._fetch_ytdlp = lambda *_a, **_k: None
    return svc


def test_blocked_youtube_is_reported_as_blocked_not_as_no_captions():
    res = asyncio.run(_service(True).preflight_source("FyjA5IfpnV0"))
    assert res["ready"] is False
    assert res["error_code"] == "YOUTUBE_REQUEST_BLOCKED"
    assert "captions unavailable" not in res["error"].lower()


def test_genuinely_missing_captions_keep_the_old_status(monkeypatch):
    monkeypatch.setattr("backend.services.media_probe.get_video_duration_seconds", lambda _v: 300.0)
    res = asyncio.run(_service(False).preflight_source("FyjA5IfpnV0"))
    assert res["error_code"] == "TRANSCRIPT_UNAVAILABLE"


def test_too_long_message_shows_seconds(monkeypatch):
    monkeypatch.setattr("backend.services.media_probe.get_video_duration_seconds", lambda _v: 1205.0)
    res = asyncio.run(_service(False).preflight_source("FyjA5IfpnV0"))
    assert res["error_code"] == "AUDIO_TRANSCRIPTION_EXCEEDED"
    assert "20m 5s" in res["error"]


def test_block_pauses_further_youtube_requests_then_recovers(monkeypatch):
    import backend.services.transcript_service as ts

    monkeypatch.setattr(ts, "_youtube_blocked_until", 0.0)
    calls = {"n": 0}

    class IpBlocked(Exception):
        pass

    class FakeApi:
        def list(self, _vid):
            calls["n"] += 1
            raise IpBlocked("blocked")

    monkeypatch.setattr(ts, "YouTubeTranscriptApi", lambda: FakeApi())
    svc = TranscriptService.__new__(TranscriptService)

    first = {}
    assert svc._fetch_youtube_api("aaaaaaaaaaa", 0, first) is None
    assert first["blocked"] and calls["n"] == 1

    second = {}  # paused: no second request goes to YouTube
    assert svc._fetch_youtube_api("bbbbbbbbbbb", 0, second) is None
    assert second["blocked"] and calls["n"] == 1

    monkeypatch.setattr(ts, "_youtube_blocked_until", 0.0)  # cooldown over: asks again
    svc._fetch_youtube_api("ccccccccccc", 0, {})
    assert calls["n"] == 2


def test_preflight_while_paused_skips_every_network_check(monkeypatch):
    import time as _t
    import backend.services.transcript_service as ts

    monkeypatch.setattr(ts, "_youtube_blocked_until", _t.monotonic() + 60)
    svc = _service(False)
    svc._fetch_ytdlp = lambda *_a, **_k: (_ for _ in ()).throw(AssertionError("yt-dlp must not run"))
    res = asyncio.run(svc.preflight_source("FyjA5IfpnV0"))
    assert res["error_code"] == "YOUTUBE_REQUEST_BLOCKED"
