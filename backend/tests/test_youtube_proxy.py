"""Optional YOUTUBE_PROXY_URL: caption requests go through it when set, and never when unset."""
import types

import backend.services.transcript_service as ts

PROXY = "http://user:secret@proxy.example:8080"


def _settings(url):
    return types.SimpleNamespace(YOUTUBE_PROXY_URL=url, YOUTUBE_BLOCK_COOLDOWN_SECONDS=0)


def test_caption_library_uses_the_proxy_when_configured(monkeypatch):
    seen = {}
    monkeypatch.setattr(ts, "YouTubeTranscriptApi", lambda **kw: seen.update(kw) or object())
    monkeypatch.setattr("backend.core.config.get_settings", lambda: _settings(PROXY))
    ts.make_transcript_api()
    assert seen["proxy_config"].to_requests_dict() == {"http": PROXY, "https": PROXY}


def test_caption_library_is_direct_when_no_proxy(monkeypatch):
    seen = {}
    monkeypatch.setattr(ts, "YouTubeTranscriptApi", lambda **kw: seen.update(kw) or object())
    monkeypatch.setattr("backend.core.config.get_settings", lambda: _settings("  "))
    ts.make_transcript_api()
    assert seen == {}


def _captured_ytdlp_commands(monkeypatch, url):
    cmds = []

    def fake_run(cmd, timeout=None):
        cmds.append(list(cmd))
        return types.SimpleNamespace(returncode=1, stdout="", stderr="")

    monkeypatch.setattr(ts, "run_subprocess_safe", fake_run)
    monkeypatch.setattr(ts, "_ytdlp_cmd", lambda: ["yt-dlp"])
    monkeypatch.setattr("backend.core.config.get_settings", lambda: _settings(url))
    service = ts.TranscriptService.__new__(ts.TranscriptService)
    service.cookie_path = "does-not-exist.txt"
    service._fetch_ytdlp("abc123def45")
    return cmds


def test_ytdlp_subtitle_commands_use_the_proxy(monkeypatch):
    cmds = _captured_ytdlp_commands(monkeypatch, PROXY)
    assert cmds and all(c[c.index("--proxy") + 1] == PROXY for c in cmds)


def test_ytdlp_subtitle_commands_are_direct_without_a_proxy(monkeypatch):
    cmds = _captured_ytdlp_commands(monkeypatch, "")
    assert cmds and all("--proxy" not in c for c in cmds)
