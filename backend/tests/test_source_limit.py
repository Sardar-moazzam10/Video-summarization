"""How many videos one summary may combine. The limit is set per summary type in
settings (MAX_SOURCES_OVERALL for title search / Discover / assistant,
MAX_SOURCES_KEYWORD for keyword search), capped by MAX_SOURCE_VIDEOS, and must
hold on every endpoint that accepts a list of source videos before any work."""

from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.api.merge import settings
from backend.core.config import Settings
from backend.core.security import get_current_user
from backend.main import app
from backend.models.job import MAX_SOURCE_VIDEOS, MergeJobCreate


def _ids(n):
    return [f"vid{i:08d}"[:11] for i in range(n)]


@pytest.fixture
def signed_in():
    app.dependency_overrides[get_current_user] = lambda: {"sub": "user-1", "role": "user"}
    yield TestClient(app)
    app.dependency_overrides.pop(get_current_user, None)


@pytest.fixture
def limits(monkeypatch):
    def set_limits(overall, keyword):
        monkeypatch.setattr(settings, "MAX_SOURCES_OVERALL", overall)
        monkeypatch.setattr(settings, "MAX_SOURCES_KEYWORD", keyword)
    return set_limits


def test_defaults_are_three_and_ceiling_is_five(monkeypatch):
    monkeypatch.delenv("MAX_SOURCES_OVERALL", raising=False)
    monkeypatch.delenv("MAX_SOURCES_KEYWORD", raising=False)
    fresh = Settings(_env_file=None)
    assert (fresh.MAX_SOURCES_OVERALL, fresh.MAX_SOURCES_KEYWORD) == (3, 3)
    assert MAX_SOURCE_VIDEOS == 5


def test_env_sets_each_limit_independently(monkeypatch):
    monkeypatch.setenv("MAX_SOURCES_OVERALL", "4")
    monkeypatch.setenv("MAX_SOURCES_KEYWORD", "2")
    fresh = Settings(_env_file=None)
    assert (fresh.MAX_SOURCES_OVERALL, fresh.MAX_SOURCES_KEYWORD) == (4, 2)


@pytest.mark.parametrize("value", ["0", "6"])
def test_env_limit_outside_one_to_five_is_refused(monkeypatch, value):
    monkeypatch.setenv("MAX_SOURCES_OVERALL", value)
    with pytest.raises(ValidationError):
        Settings(_env_file=None)


def test_limits_endpoint_is_public_and_reports_settings(limits):
    limits(3, 2)
    response = TestClient(app).get("/api/v1/merge/limits")
    assert response.status_code == 200
    assert response.json() == {"overall": 3, "keyword": 2}


def test_model_still_rejects_more_than_the_ceiling():
    with pytest.raises(ValidationError):
        MergeJobCreate(video_ids=_ids(MAX_SOURCE_VIDEOS + 1))


@pytest.mark.parametrize("body", [
    {"summary_scope": "overall"},
    {},  # Discover sends no scope; it resolves to overall
])
def test_overall_summary_over_limit_is_refused_before_any_work(signed_in, limits, body):
    limits(3, 5)
    with patch("backend.api.merge.get_durations") as probe:
        response = signed_in.post("/api/v1/merge", json={"video_ids": _ids(4), **body})
    assert response.status_code == 400
    assert "Maximum 3 videos" in response.json()["detail"]
    probe.assert_not_called()


def test_keyword_summary_uses_its_own_limit(signed_in, limits):
    limits(5, 2)
    with patch("backend.api.merge.get_durations") as probe:
        response = signed_in.post("/api/v1/merge", json={
            "video_ids": _ids(3), "summary_scope": "keyword", "selected_keywords": ["inflation"],
        })
    assert response.status_code == 400
    assert "Maximum 2 videos" in response.json()["detail"]
    probe.assert_not_called()


def test_duplicate_ids_count_once(signed_in, limits):
    limits(1, 1)
    with patch("backend.api.merge.get_durations", return_value={}) as probe:
        signed_in.post("/api/v1/merge", json={"video_ids": [_ids(1)[0]] * 3, "summary_scope": "overall"})
    probe.assert_called()  # passed the limit check: three copies of one video is one source


def test_video_durations_rejects_over_limit_without_probing(signed_in, limits):
    limits(3, 3)
    with patch("backend.api.merge.get_durations") as probe:
        response = signed_in.get("/api/v1/merge/video-durations", params={"video_ids": ",".join(_ids(4))})
    assert response.status_code == 400
    assert "Maximum 3 videos" in response.json()["detail"]
    probe.assert_not_called()


def test_keyword_capacity_uses_keyword_limit(signed_in, limits):
    limits(5, 2)
    response = signed_in.get(
        "/api/v1/merge/keyword-capacity",
        params={"video_ids": ",".join(_ids(3)), "keywords": "inflation"},
    )
    assert response.status_code == 400
    assert "Maximum 2 videos" in response.json()["detail"]


@pytest.mark.parametrize("method", ["post", "get"])
def test_preflight_rejects_over_limit_without_fetching_transcripts(signed_in, limits, method):
    limits(3, 3)
    fake_service = AsyncMock()
    fake_service.preflight_sources.return_value = {}
    with patch("backend.services.transcript_service.get_transcript_service", AsyncMock(return_value=fake_service)):
        if method == "post":
            response = signed_in.post("/api/v1/merge/preflight", json={"video_ids": _ids(4)})
        else:
            response = signed_in.get("/api/v1/merge/preflight", params=[("video_ids", v) for v in _ids(4)])
    assert response.status_code == 400
    fake_service.preflight_sources.assert_not_called()
