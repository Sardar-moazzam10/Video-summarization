"""Search results are cached, and start-screen recommendations are served from that cache.

Uses a throwaway database on the local Mongo (dropped afterwards); skipped when Mongo is
not reachable. YouTube itself is replaced by a counter, so no quota is spent.
"""
import uuid
from datetime import datetime, timedelta
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from fastapi import HTTPException

from backend.api import youtube

MONGO_URI = "mongodb://127.0.0.1:27017"
USER = {"sub": "u1", "username": "sam"}


def _video(video_id, title="A talk"):
    return {"id": {"videoId": video_id}, "snippet": {"title": title, "channelTitle": "Channel"}}


@pytest_asyncio.fixture
async def live(monkeypatch):
    """A fake YouTube that records each call; the cache is switched on for these tests."""
    from motor.motor_asyncio import AsyncIOMotorClient

    client = AsyncIOMotorClient(MONGO_URI, serverSelectionTimeoutMS=2000)
    try:
        await client.admin.command("ping")
    except Exception:
        client.close()
        pytest.skip("local MongoDB not reachable")
    name = f"vidfusion_test_{uuid.uuid4().hex[:10]}"
    database = client[name]
    calls = []

    async def fake_live(q, duration, max_results, license_val, with_rights):
        calls.append(q)
        return {"items": [_video(f"{len(calls)}".rjust(11, "0"), f"Result for {q}")]}

    monkeypatch.setattr(youtube, "get_database", AsyncMock(return_value=database))
    monkeypatch.setattr(youtube, "_cache_enabled", lambda: True)
    monkeypatch.setattr(youtube, "_cache_index_ready", False)
    monkeypatch.setattr(youtube, "_search_live", fake_live)
    yield {"calls": calls, "db": database}
    await client.drop_database(name)
    client.close()


@pytest.mark.asyncio
async def test_a_repeated_search_is_answered_without_calling_youtube(live):
    first = await youtube._search("Deep Work", "any", 20, "any", True)
    again = await youtube._search("  deep   work ", "any", 20, "any", True)  # same request, different spacing/case
    assert again == first
    assert live["calls"] == ["Deep Work"]

    await youtube._search("Deep Work", "any", 20, "creativeCommon", True)  # a different request
    assert len(live["calls"]) == 2


@pytest.mark.asyncio
async def test_a_stale_entry_is_refetched_for_search_but_reused_for_recommendations(live):
    key = youtube._cache_key("old", "any", 20, "any", True)
    await live["db"][youtube.SEARCH_CACHE_COLLECTION].insert_one(
        {"_id": key, "q": "old", "items": [_video("stale000000")], "fetched_at": datetime.utcnow() - timedelta(days=2)}
    )
    assert (await youtube._cached_items(key, None))[0]["id"]["videoId"] == "stale000000"
    await youtube._search("old", "any", 20, "any", True)
    assert live["calls"] == ["old"]


@pytest.mark.asyncio
async def test_recommendations_come_from_the_users_own_last_search_at_no_cost(live):
    await youtube._search("deep work", "any", 20, "any", True)
    await live["db"]["history"].insert_one(
        {"username": "sam", "type": "search", "origin": "search", "query": "deep work", "timestamp": datetime.utcnow()}
    )
    live["calls"].clear()

    result = await youtube.recommended(kind="search", current_user=USER)

    assert result["basis"] == "deep work" and result["own"] is True
    assert result["items"][0]["snippet"]["title"] == "Result for deep work"
    assert live["calls"] == []


@pytest.mark.asyncio
async def test_a_new_user_gets_the_seed_search_fetched_once(live):
    first = await youtube.recommended(kind="search", current_user=USER)
    second = await youtube.recommended(kind="search", current_user={"sub": "u2", "username": "kim"})
    assert first["basis"] == youtube.SEED_SEARCH and first["own"] is False
    assert second["items"] == first["items"]
    assert live["calls"] == [youtube.SEED_SEARCH]


@pytest.mark.asyncio
async def test_keyword_recommendations_put_the_users_keywords_first(live):
    await live["db"]["history"].insert_one({
        "username": "sam", "type": "search", "origin": "keyword", "query": "neural network",
        "videoIds": ["abcdefghijk"], "timestamp": datetime.utcnow(),
    })
    result = await youtube.recommended(kind="keyword", current_user=USER)
    keywords = result["keywords"]
    assert keywords[0] == {"keyword": "neural network", "own": True, "video_id": "abcdefghijk", "title": ""}
    assert len(keywords) == youtube.MAX_RECOMMENDED_KEYWORDS
    assert all(not k["own"] for k in keywords[1:])
    assert "Neural Networks" not in [k["keyword"] for k in keywords]  # same idea as the user's own

    live["calls"].clear()
    await youtube.recommended(kind="keyword", current_user=USER)
    assert live["calls"] == []  # the seeds were stored the first time


@pytest.mark.asyncio
async def test_no_recommendations_when_youtube_refuses_and_nothing_is_stored(live, monkeypatch):
    async def refused(*args):
        raise HTTPException(403, "YouTube search quota has been reached. Please try again later.")

    monkeypatch.setattr(youtube, "_search_live", refused)
    assert await youtube.recommended(kind="search", current_user=USER) == {"basis": None, "own": False, "items": []}
    assert await youtube.recommended(kind="keyword", current_user=USER) == {"keywords": []}
