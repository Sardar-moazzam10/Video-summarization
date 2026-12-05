"""One user could spend the whole platform's YouTube quota.

Every uncached search costs 100 of the 10,000 daily units shared by all users
(about 100 searches a day for everyone), and search was only held to the
general 60 requests a minute, so one person typing new queries could use it up
in two minutes. New searches now come out of a per-user daily allowance;
repeating a search answered from the cache costs nothing and stays free.
Checked against a real MongoDB (skipped when none is reachable).
"""
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from fastapi import HTTPException

from backend.api import youtube


@pytest_asyncio.fixture
async def db(monkeypatch):
    motor = pytest.importorskip("motor.motor_asyncio")
    client = motor.AsyncIOMotorClient("mongodb://127.0.0.1:27017", serverSelectionTimeoutMS=1500)
    try:
        await client.admin.command("ping")
    except Exception:
        pytest.skip("no local MongoDB")
    database = client["vidfusion_test_search_budget"]
    monkeypatch.setattr(youtube, "get_database", AsyncMock(return_value=database))
    monkeypatch.setattr(youtube, "_cache_enabled", lambda: True)
    monkeypatch.setattr(youtube, "_cache_index_ready", False)
    monkeypatch.setattr(youtube, "_usage_index_ready", False, raising=False)
    monkeypatch.setattr(youtube.get_settings(), "YOUTUBE_SEARCHES_PER_USER_PER_DAY", 3)
    live = AsyncMock(side_effect=lambda q, *a, **k: {"items": [{"id": {"videoId": q[:11]}}]})
    monkeypatch.setattr(youtube, "_search_live", live)
    yield live
    await client.drop_database(database.name)
    client.close()


async def _search(q, user="u1"):
    return await youtube.search_videos(q=q, duration="any", max_results=20, license="any",
                                       include_rights=True, _user={"sub": user, "username": user})


@pytest.mark.asyncio
async def test_new_searches_beyond_the_daily_allowance_are_refused(db):
    for q in ("first", "second", "third"):
        await _search(q)
    with pytest.raises(HTTPException) as err:
        await _search("fourth")
    assert err.value.status_code == 429
    assert "today" in err.value.detail.lower()
    assert db.await_count == 3


@pytest.mark.asyncio
async def test_a_search_answered_from_the_cache_is_free(db):
    for _ in range(5):
        await _search("same query")
    assert db.await_count == 1
    await _search("second")
    await _search("third")  # still within 3 new searches


@pytest.mark.asyncio
async def test_each_user_has_their_own_allowance(db):
    for q in ("a1", "a2", "a3"):
        await _search(q, user="alice")
    await _search("b1", user="bob")
    assert db.await_count == 4
