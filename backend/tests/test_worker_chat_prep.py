import asyncio
from unittest.mock import AsyncMock, patch

from backend.workers import merge_worker


class Col:
    def __init__(self, find=None, count=0):
        self.find_one = AsyncMock(side_effect=find)
        self.count_documents = AsyncMock(return_value=count)


def db_with(job_states, cached):
    states = iter(job_states)
    return {"jobs": Col(find=lambda *a, **k: next(states)), "transcripts": Col(count=cached)}


def test_prepares_once_the_transcripts_are_stored():
    db = db_with([{"video_ids": ["a"], "status": "transcribing"}], cached=1)
    prep = AsyncMock(return_value=12)
    with patch.object(merge_worker, "get_database", AsyncMock(return_value=db)), \
         patch("backend.api.chat.prepare_chat_search", prep):
        asyncio.run(merge_worker.prepare_chat_search_for("job"))
    prep.assert_awaited_once_with("job")


def test_a_job_that_ends_without_transcripts_is_not_waited_on():
    db = db_with([{"video_ids": ["a"], "status": "error"}], cached=0)
    prep = AsyncMock()
    with patch.object(merge_worker, "get_database", AsyncMock(return_value=db)), \
         patch("backend.api.chat.prepare_chat_search", prep):
        asyncio.run(asyncio.wait_for(merge_worker.prepare_chat_search_for("job"), 2))
    prep.assert_not_awaited()


def test_a_preparation_failure_never_fails_the_merge_job():
    db = db_with([{"video_ids": ["a"], "status": "summarizing"}], cached=1)
    with patch.object(merge_worker, "get_database", AsyncMock(return_value=db)), \
         patch("backend.api.chat.prepare_chat_search", AsyncMock(side_effect=RuntimeError("encode failed"))):
        asyncio.run(merge_worker.prepare_chat_search_for("job"))
