"""The per-video summary on keyword search printed BART's tokenised spacing
("talk about . Education"): the endpoint skipped the punctuation clean-up the
main summary pipeline applies. Cached summaries were stored uncleaned too."""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from backend.api import transcript as route
from backend.core.security import get_current_user
from backend.main import app

RAW = "Themes ran through the conference , which matter . Education takes us into the future ."
CLEAN = "Themes ran through the conference, which matter. Education takes us into the future."


@pytest.fixture(autouse=True)
def signed_in():
    app.dependency_overrides[get_current_user] = lambda: {"sub": "u", "role": "user", "username": "u"}
    yield
    app.dependency_overrides.clear()


def _post(pool, service=None):
    with patch.object(route, "get_redis_pool", AsyncMock(return_value=pool)), \
         patch.object(route, "get_transcript_service", AsyncMock(return_value=service)):
        return TestClient(app).post("/api/v1/transcript/summarize", json={"text": "words " * 40})


def test_a_fresh_summary_has_normal_punctuation_spacing():
    service = MagicMock()
    service.summarize.return_value = RAW
    assert _post(None, service).json()["summary"] == CLEAN


def test_a_summary_cached_before_the_fix_is_cleaned_on_the_way_out():
    pool = MagicMock()
    pool.get = AsyncMock(return_value=RAW.encode())
    assert _post(pool).json()["summary"] == CLEAN
