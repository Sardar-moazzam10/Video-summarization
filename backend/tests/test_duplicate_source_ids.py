"""M4: the source limit counts unique videos, so the job must store unique
videos too. [a, a, a, b] passed a limit of 3 (two unique) but the job kept all
four ids, so one video was fetched, summarised and charged three times."""
import asyncio

from backend.models.job import MergeJobCreate
from backend.tests.test_launch_blockers import _FakeJobs, _patched_endpoint
from backend.api import merge as merge_api


def _submit(jobs, ids):
    async def run():
        with _patched_endpoint(jobs):
            background = type("BG", (), {"add_task": lambda *a, **k: None})()
            return await merge_api.create_merge_job(
                MergeJobCreate(video_ids=ids), background, {"sub": "u1", "role": "user"}
            )
    return asyncio.run(run())


def test_repeated_ids_are_stored_once_in_request_order():
    jobs = _FakeJobs()
    a, b = "aaaaaaaaaaa", "bbbbbbbbbbb"
    _submit(jobs, [a, a, f"https://www.youtube.com/watch?v={a}", b])
    doc = jobs.docs[0]
    assert doc["video_ids"] == [a, b]
    assert doc["requested_video_ids"] == [a, b]
    assert doc["used_video_ids"] == [a, b]


def test_repeating_a_video_is_the_same_request_as_not_repeating_it():
    jobs = _FakeJobs()
    a, b = "aaaaaaaaaaa", "bbbbbbbbbbb"
    first = _submit(jobs, [a, b])
    second = _submit(jobs, [a, a, b])
    assert len(jobs.docs) == 1
    assert second["job_id"] == first.job_id
