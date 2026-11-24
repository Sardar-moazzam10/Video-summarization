"""Users are promised "Pick 1-5 sources to combine". The limit must hold on
every endpoint that accepts a list of source videos, and the frontend must use
the same number."""

import re
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.core.security import get_current_user
from backend.main import app
from backend.models.job import MAX_SOURCE_VIDEOS, MergeJobCreate

FRONTEND_LIMIT_FILE = Path(__file__).resolve().parents[2] / "src" / "utils" / "sourceSelection.js"


def _ids(n):
    return [f"vid{i:08d}"[:11] for i in range(n)]


@pytest.fixture
def signed_in():
    app.dependency_overrides[get_current_user] = lambda: {"sub": "user-1", "role": "user"}
    yield TestClient(app)
    app.dependency_overrides.pop(get_current_user, None)


def test_limit_is_five():
    assert MAX_SOURCE_VIDEOS == 5


def test_frontend_uses_the_same_limit():
    source = FRONTEND_LIMIT_FILE.read_text(encoding="utf-8")
    match = re.search(r"export const MAX_SOURCE_VIDEOS = (\d+);", source)
    assert match, "src/utils/sourceSelection.js must export MAX_SOURCE_VIDEOS"
    assert int(match.group(1)) == MAX_SOURCE_VIDEOS


def test_merge_request_accepts_five_sources():
    assert len(MergeJobCreate(video_ids=_ids(5)).video_ids) == 5


def test_merge_request_rejects_six_sources():
    with pytest.raises(ValidationError):
        MergeJobCreate(video_ids=_ids(6))


def test_create_merge_endpoint_rejects_six_sources_before_any_work(signed_in):
    with patch("backend.api.merge.get_durations") as probe:
        response = signed_in.post("/api/v1/merge", json={"video_ids": _ids(6)})
    assert response.status_code == 422
    probe.assert_not_called()


def test_video_durations_rejects_six_sources_without_probing(signed_in):
    with patch("backend.api.merge.get_durations") as probe:
        response = signed_in.get("/api/v1/merge/video-durations", params={"video_ids": ",".join(_ids(6))})
    assert response.status_code == 400
    assert str(MAX_SOURCE_VIDEOS) in response.json()["detail"]
    probe.assert_not_called()


@pytest.mark.parametrize("method, expected_status", [("post", 422), ("get", 400)])
def test_preflight_rejects_six_sources_without_fetching_transcripts(signed_in, method, expected_status):
    fake_service = AsyncMock()
    fake_service.preflight_sources.return_value = {}
    with patch("backend.services.transcript_service.get_transcript_service", AsyncMock(return_value=fake_service)):
        if method == "post":
            response = signed_in.post("/api/v1/merge/preflight", json={"video_ids": _ids(6)})
        else:
            response = signed_in.get("/api/v1/merge/preflight", params=[("video_ids", v) for v in _ids(6)])
    assert response.status_code == expected_status
    fake_service.preflight_sources.assert_not_called()
