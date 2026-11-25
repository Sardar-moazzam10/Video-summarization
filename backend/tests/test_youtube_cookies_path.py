import os

from backend.core import config
from backend.core.config import cookies_look_expired, youtube_cookies_path


def test_cookie_path_does_not_depend_on_working_directory(tmp_path, monkeypatch):
    monkeypatch.setattr(config.get_settings(), "YT_COOKIES_PATH", "")
    here = youtube_cookies_path()
    monkeypatch.chdir(tmp_path)
    assert youtube_cookies_path() == here
    assert os.path.isabs(here) and here.endswith("cookies.txt")


def test_configured_cookie_path_wins(monkeypatch, tmp_path):
    target = str(tmp_path / "yt.txt")
    monkeypatch.setattr(config.get_settings(), "YT_COOKIES_PATH", target)
    assert youtube_cookies_path() == target


def test_transcript_and_video_services_use_the_same_path():
    from backend.services.transcript_service import TranscriptService
    assert TranscriptService(db={"transcripts": None}).cookie_path == youtube_cookies_path()


def test_expired_cookie_error_text_is_recognised():
    assert cookies_look_expired("ERROR: Sign in to confirm you're not a bot. Use --cookies-from-browser")
    assert cookies_look_expired("WARNING: The provided YouTube account cookies are no longer valid")
    assert not cookies_look_expired("ERROR: Video unavailable")
