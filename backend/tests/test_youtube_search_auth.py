"""The YouTube search proxy spends a shared server API key, so only signed-in
users may call it. Anonymous callers could otherwise exhaust the daily quota
and break search for every real user."""

from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.api import youtube
from backend.core.security import get_current_user
from backend.main import app

SEARCH = "/api/v1/youtube/search?q=python"


class _FakeYouTube:
    """Stands in for httpx.AsyncClient and counts outbound YouTube calls."""

    calls = 0

    def __init__(self, **_kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_args):
        return None

    async def get(self, _url, params):
        _FakeYouTube.calls += 1

        class _Resp:
            is_error = False
            status_code = 200

            def json(self):
                return {"items": [{"id": {"videoId": "abc123"}}]}

        return _Resp()


def _fresh_settings():
    _FakeYouTube.calls = 0
    settings = type("S", (), {"REACT_APP_YOUTUBE_API_KEY": "server-key"})()
    return settings


def test_search_without_token_is_rejected_and_spends_no_quota():
    settings = _fresh_settings()
    with patch.object(youtube, "get_settings", lambda: settings), \
         patch.object(youtube.httpx, "AsyncClient", _FakeYouTube):
        response = TestClient(app).get(SEARCH)

    assert response.status_code == 401
    assert _FakeYouTube.calls == 0


def test_search_with_invalid_token_is_rejected_and_spends_no_quota():
    settings = _fresh_settings()
    with patch.object(youtube, "get_settings", lambda: settings), \
         patch.object(youtube.httpx, "AsyncClient", _FakeYouTube):
        response = TestClient(app).get(SEARCH, headers={"Authorization": "Bearer not-a-real-token"})

    assert response.status_code == 401
    assert _FakeYouTube.calls == 0


def test_search_for_signed_in_user_still_works():
    settings = _fresh_settings()
    app.dependency_overrides[get_current_user] = lambda: {"sub": "user-1", "role": "user"}
    try:
        with patch.object(youtube, "get_settings", lambda: settings), \
             patch.object(youtube.httpx, "AsyncClient", _FakeYouTube):
            response = TestClient(app).get(SEARCH)
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    assert response.status_code == 200
    assert response.json()["items"][0]["id"]["videoId"] == "abc123"
    assert _FakeYouTube.calls == 1
