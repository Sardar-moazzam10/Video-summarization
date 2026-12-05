"""Library history: one entry per summary/video/query, newest first, bounded.

Uses a throwaway database on the local Mongo (dropped afterwards); skipped when
Mongo is not reachable. No models or network needed.
"""
import uuid
from datetime import datetime, timedelta

import pytest
import pytest_asyncio
from pydantic import ValidationError

from backend.models.user import HistoryItem
from backend.services import auth_service
from backend.services.auth_service import AuthService

MONGO_URI = "mongodb://127.0.0.1:27017"
NOW = datetime(2026, 11, 24, 12, 0, 0)


@pytest_asyncio.fixture
async def service():
    from motor.motor_asyncio import AsyncIOMotorClient

    client = AsyncIOMotorClient(MONGO_URI, serverSelectionTimeoutMS=2000)
    try:
        await client.admin.command("ping")
    except Exception:
        client.close()
        pytest.skip("local MongoDB not reachable")
    name = f"vidfusion_test_{uuid.uuid4().hex[:10]}"
    yield AuthService(client[name])
    await client.drop_database(name)
    client.close()


def item(**kw):
    base = {"username": "sam", "type": "merge", "jobId": "job-1", "title": "A talk",
            "videoCount": 1, "videoIds": ["abc"], "timestamp": NOW}
    base.update(kw)
    return base


@pytest.mark.asyncio
async def test_revisiting_a_summary_updates_one_entry(service):
    await service.save_history(item())
    await service.save_history(item(timestamp=NOW + timedelta(minutes=5), title="A talk (again)"))
    rows = await service.get_history("sam")
    assert len(rows) == 1
    assert rows[0]["title"] == "A talk (again)"


@pytest.mark.asyncio
async def test_each_kind_has_its_own_key(service):
    await service.save_history(item())
    await service.save_history(item(type="watch", videoId="abc", jobId=None))
    await service.save_history(item(type="watch", videoId="abc", jobId=None))
    await service.save_history(item(type="search", query="stress", videoId=None, jobId=None))
    await service.save_history(item(type="search", query="stress", videoId=None, jobId=None))
    rows = await service.get_history("sam")
    assert sorted(r["type"] for r in rows) == ["merge", "search", "watch"]


@pytest.mark.asyncio
async def test_newest_first_and_users_are_isolated(service):
    await service.save_history(item(jobId="old", timestamp=NOW))
    await service.save_history(item(jobId="new", timestamp=NOW + timedelta(hours=1)))
    await service.save_history(item(username="other", jobId="theirs"))
    rows = await service.get_history("sam")
    assert [r["jobId"] for r in rows] == ["new", "old"]


@pytest.mark.asyncio
async def test_legacy_duplicates_collapse_to_the_newest(service):
    # Rows written before upserts existed: same job saved three times.
    for minutes in (0, 10, 20):
        await service.history.insert_one(item(timestamp=NOW + timedelta(minutes=minutes), title=f"v{minutes}"))
    rows = await service.get_history("sam")
    assert len(rows) == 1 and rows[0]["title"] == "v20"


@pytest.mark.asyncio
async def test_read_is_bounded(service, monkeypatch):
    monkeypatch.setattr(auth_service, "HISTORY_LIMIT", 5)
    for n in range(12):
        await service.history.insert_one(item(jobId=f"j{n}", timestamp=NOW + timedelta(minutes=n)))
    rows = await service.get_history("sam")
    assert [r["jobId"] for r in rows] == ["j11", "j10", "j9", "j8", "j7"]


@pytest.mark.asyncio
async def test_delete_one_and_clear(service):
    await service.save_history(item(jobId="a"))
    await service.save_history(item(jobId="b", timestamp=NOW + timedelta(minutes=1)))
    assert await service.delete_history_item("sam", NOW) is True
    assert [r["jobId"] for r in await service.get_history("sam")] == ["b"]
    assert await service.clear_history("sam") == 1


@pytest.mark.asyncio
async def test_a_blank_title_does_not_erase_a_saved_one(service):
    await service.save_history(item(type="watch", videoId="abc", jobId=None, title="Real title"))
    await service.save_history(item(type="watch", videoId="abc", jobId=None, title="",
                                    timestamp=NOW + timedelta(minutes=3)))
    rows = await service.get_history("sam")
    assert len(rows) == 1
    assert rows[0]["title"] == "Real title"
    assert rows[0]["timestamp"] == NOW + timedelta(minutes=3)


def test_source_video_ids_are_capped_at_five():
    HistoryItem(username="sam", type="merge", jobId="j", videoIds=list("abcde"))
    with pytest.raises(ValidationError):
        HistoryItem(username="sam", type="merge", jobId="j", videoIds=list("abcdef"))


@pytest.mark.asyncio
async def test_delete_accepts_the_iso_string_the_api_returned(service):
    # Regression: the browser sends back "2026-11-24T12:00:00.000000", Mongo holds a datetime.
    await service.save_history(item(jobId="a"))
    wire = (await service.get_history("sam"))[0]["timestamp"].isoformat()
    assert await service.delete_history_item("sam", wire) is True
    assert await service.get_history("sam") == []
    assert await service.delete_history_item("sam", "not a date") is False


@pytest.mark.asyncio
async def test_a_started_summary_is_in_the_library_before_it_finishes(service):
    await service.record_started_summary("sam", "job-9", ["a", "b"], "deep work")
    rows = await service.get_history("sam")
    assert len(rows) == 1
    assert rows[0]["jobId"] == "job-9"
    assert rows[0]["title"] == "Summary of 2 videos"
    assert rows[0]["videoIds"] == ["a", "b"]
    assert rows[0]["query"] == "deep work"


@pytest.mark.asyncio
async def test_recording_the_start_twice_keeps_one_entry_and_the_real_title(service):
    await service.record_started_summary("sam", "job-9", ["a"])
    await service.save_history(item(jobId="job-9", title="The real title"))
    await service.record_started_summary("sam", "job-9", ["a"])
    rows = await service.get_history("sam")
    assert [r["title"] for r in rows] == ["The real title"]


@pytest.mark.asyncio
async def test_a_summary_remembers_the_page_it_was_started_from(service):
    await service.record_started_summary("sam", "job-k", ["a"], "neural network", "keyword")
    await service.save_history(item(jobId="job-k", title="The real title"))  # the result page sends no origin
    rows = await service.get_history("sam")
    assert [(r["title"], r["origin"]) for r in rows] == [("The real title", "keyword")]


@pytest.mark.asyncio
async def test_the_same_words_searched_two_ways_are_two_entries(service):
    for origin in ("search", "keyword", "keyword"):
        await service.save_history({"username": "sam", "type": "search", "query": "deep work",
                                    "origin": origin, "timestamp": NOW})
    rows = await service.get_history("sam")
    assert sorted(r["origin"] for r in rows) == ["keyword", "search"]


@pytest.mark.asyncio
async def test_a_pasted_video_gets_its_title_from_an_earlier_job(service):
    await service._db["jobs"].insert_one({
        "job_id": "j", "rights_snapshot": {"sources": [{"source_id": "abc", "title": "A talk"}]},
    })
    await service.save_history({"username": "sam", "type": "transcript-view", "videoId": "abc", "timestamp": NOW})
    await service.save_history({"username": "sam", "type": "transcript-view", "videoId": "never-seen", "timestamp": NOW})
    titles = {r["videoId"]: r.get("title") for r in await service.get_history("sam")}
    assert titles == {"abc": "A talk", "never-seen": None}


def test_origin_is_limited_to_the_known_pages():
    assert HistoryItem(username="sam", type="merge", origin="discover").origin == "discover"
    with pytest.raises(ValidationError):
        HistoryItem(username="sam", type="merge", origin="somewhere-else")


# A summary's Library entry kept its placeholder "Summary of N videos" unless the
# browser was on the result page when the job finished (12 of 16 such entries
# locally belonged to finished jobs). The job already holds its videos' titles.
@pytest.mark.asyncio
async def test_placeholder_title_is_named_after_the_jobs_videos(service):
    await service._db["jobs"].insert_one({"job_id": "job-1", "video_ids": ["abc", "def"], "rights_snapshot": {
        "sources": [{"source_id": "abc", "title": "How to Learn"}, {"source_id": "def", "title": "Deep Work"}]}})
    await service.record_started_summary("sam", "job-1", ["abc", "def"], origin="discover")
    rows = await service.get_history("sam")
    assert rows[0]["title"] == "How to Learn + 1 more"


@pytest.mark.asyncio
async def test_placeholder_count_follows_the_distinct_videos(service):
    await service.save_history(item(title="Summary of 4 videos", videoIds=["abc", "abc", "def", "def"], videoCount=4))
    rows = await service.get_history("sam")
    assert rows[0]["title"] == "Summary of 2 videos"


@pytest.mark.asyncio
async def test_a_title_the_result_page_saved_is_kept(service):
    await service._db["jobs"].insert_one({"job_id": "job-1", "rights_snapshot": {
        "sources": [{"source_id": "abc", "title": "Other name"}]}})
    await service.save_history(item(title="A talk"))
    assert (await service.get_history("sam"))[0]["title"] == "A talk"
