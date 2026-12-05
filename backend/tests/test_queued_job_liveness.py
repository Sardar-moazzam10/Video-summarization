"""A job waiting in the ARQ queue is alive although nothing updates it.

Queued jobs are "pending" with no heartbeat, and their updated_at stays at
creation time. With 2 worker slots and jobs of up to 30 minutes, a wait past
ARQ_ORPHAN_AFTER_SECONDS (35 min) is normal once a few users queue at once.
Two things treated that wait as death:
  * an API restart (recover_orphaned_jobs) failed the queued job, and the
    worker then skipped it because it had already ended;
  * the create endpoint stopped counting it, so the per-user cap and the
    duplicate-request check no longer saw it.
Checked against a real MongoDB (skipped when none is reachable).
"""
import asyncio
from datetime import datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest
import pytest_asyncio
from fastapi import HTTPException

from backend.models.job import JobStatus, MergeJob, MergeJobCreate
from backend.services import job_recovery
from backend.services.job_recovery import ARQ_EXECUTION_MODE, ARQ_QUEUE_WAIT_LIMIT_SECONDS


@pytest_asyncio.fixture
async def jobs():
    motor = pytest.importorskip("motor.motor_asyncio")
    client = motor.AsyncIOMotorClient("mongodb://127.0.0.1:27017", serverSelectionTimeoutMS=1500)
    try:
        await client.admin.command("ping")
    except Exception:
        pytest.skip("no local MongoDB")
    db = client["vidfusion_test_queued_liveness"]
    yield db["jobs"]
    await client.drop_database(db.name)
    client.close()


def _queued(job_id, waited, user="u1", video="abc12345678"):
    since = datetime.utcnow() - waited
    doc = MergeJob(job_id=job_id, user_id=user, video_ids=[video], target_duration_minutes=5).model_dump()
    doc.update(status=JobStatus.PENDING.value, merge_execution_mode=ARQ_EXECUTION_MODE,
               created_at=since, updated_at=since, worker_heartbeat_at=None)
    return doc


@pytest.mark.asyncio
async def test_an_api_restart_leaves_a_job_that_is_waiting_its_turn(jobs):
    await jobs.insert_one(_queued("waiting", timedelta(minutes=50)))
    await job_recovery.recover_orphaned_jobs(jobs)
    assert (await jobs.find_one({"job_id": "waiting"}))["status"] == JobStatus.PENDING.value


@pytest.mark.asyncio
async def test_a_job_the_queue_has_given_up_on_is_ended_with_a_plain_message(jobs):
    await jobs.insert_one(_queued("expired", timedelta(seconds=ARQ_QUEUE_WAIT_LIMIT_SECONDS + 60)))
    await job_recovery.fail_stalled_jobs(jobs)
    doc = await jobs.find_one({"job_id": "expired"})
    assert doc["status"] == JobStatus.ERROR.value
    assert doc["recoverable"] is True
    assert "wait" in doc["stage_message"].lower()


@pytest.mark.asyncio
async def test_a_started_job_without_a_heartbeat_is_still_failed_on_restart(jobs):
    doc = _queued("dead", timedelta(minutes=50))
    doc["status"] = JobStatus.TRANSCRIBING.value
    await jobs.insert_one(doc)
    await job_recovery.recover_orphaned_jobs(jobs)
    assert (await jobs.find_one({"job_id": "dead"}))["status"] == JobStatus.ERROR.value


async def _submit(jobs, video):
    from backend.api import merge as merge_api
    patches = (
        patch.object(merge_api, "get_jobs_collection", AsyncMock(return_value=jobs)),
        patch.object(merge_api, "create_shadow_job_decisions", AsyncMock(return_value=[])),
        patch.object(merge_api, "append_event", AsyncMock()),
        patch.object(merge_api, "get_durations", lambda ids_: {i: 3600.0 for i in ids_}),
        patch.object(merge_api, "get_job_status", AsyncMock(side_effect=lambda job_id, _u: {"job_id": job_id})),
        patch("backend.core.redis_queue.enqueue_merge_job", AsyncMock(return_value=False)),
    )
    background = type("BG", (), {"add_task": lambda *a, **k: None})()
    for p in patches:
        p.start()
    try:
        return await merge_api.create_merge_job(MergeJobCreate(video_ids=[video]), background, {"sub": "u1", "role": "user"})
    finally:
        for p in patches:
            p.stop()


@pytest.mark.asyncio
async def test_long_queued_jobs_still_count_against_the_cap(jobs):
    from backend.api.merge import settings
    for n in range(settings.MAX_ACTIVE_JOBS_PER_USER):
        await jobs.insert_one(_queued(f"q{n}", timedelta(minutes=50), video=f"vid{n:08d}"))
    with pytest.raises(HTTPException) as err:
        await _submit(jobs, "zzzzzzzzzzz")
    assert err.value.status_code == 429


@pytest.mark.asyncio
async def test_resubmitting_a_long_queued_request_returns_the_same_job(jobs):
    first = await _submit(jobs, "aaaaaaaaaaa")
    await jobs.update_many({}, {"$set": {
        "merge_execution_mode": ARQ_EXECUTION_MODE,
        "created_at": datetime.utcnow() - timedelta(minutes=50),
        "updated_at": datetime.utcnow() - timedelta(minutes=50),
    }})
    second = await _submit(jobs, "aaaaaaaaaaa")
    assert await jobs.count_documents({}) == 1
    assert second["job_id"] == first.job_id
