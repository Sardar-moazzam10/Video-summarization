"""A started job whose worker died must not stay "in progress" forever.

The owner of a running job beats worker_heartbeat_at; the periodic sweep fails
jobs whose beat stopped. Filter behaviour is checked against a real MongoDB
(skipped when none is reachable), because query semantics such as
`None` matching a missing field are what the fix depends on.
"""
import asyncio
from datetime import datetime, timedelta
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio

from backend.models.job import JobStatus
from backend.services import job_recovery
from backend.services.job_recovery import fail_stalled_jobs, job_heartbeat

NOW = datetime(2026, 12, 5, 12, 0, 0)
OLD = NOW - timedelta(seconds=job_recovery.STALLED_AFTER_SECONDS + 60)
FRESH = NOW - timedelta(seconds=30)


@pytest_asyncio.fixture
async def jobs():
    motor = pytest.importorskip("motor.motor_asyncio")
    client = motor.AsyncIOMotorClient("mongodb://127.0.0.1:27017", serverSelectionTimeoutMS=1500)
    try:
        await client.admin.command("ping")
    except Exception:
        pytest.skip("no local MongoDB")
    db = client["vidfusion_test_stalled_jobs"]
    yield db["jobs"]
    await client.drop_database(db.name)
    client.close()


async def _status(jobs, job_id):
    return (await jobs.find_one({"job_id": job_id}))["status"]


@pytest.mark.asyncio
async def test_job_with_dead_worker_becomes_retryable_error(jobs):
    await jobs.insert_many([
        {"job_id": "dead", "status": JobStatus.FUSING.value, "worker_heartbeat_at": OLD,
         "merge_execution_mode": "arq_worker", "updated_at": OLD},
        {"job_id": "alive", "status": JobStatus.FUSING.value, "worker_heartbeat_at": FRESH,
         "updated_at": OLD},
        {"job_id": "never-beat", "status": JobStatus.TRANSCRIBING.value, "updated_at": OLD},
    ])
    result = await fail_stalled_jobs(jobs, now=NOW)

    assert result == {"render_checkpoints_preserved": 0, "recoverable_failures": 2}
    dead = await jobs.find_one({"job_id": "dead"})
    assert dead["status"] == JobStatus.ERROR.value
    assert dead["recoverable"] is True
    assert dead["error"].startswith("WORKER_STALLED")
    assert await _status(jobs, "never-beat") == JobStatus.ERROR.value
    assert await _status(jobs, "alive") == JobStatus.FUSING.value


@pytest.mark.asyncio
async def test_sweep_leaves_queued_finished_and_durable_jobs_alone(jobs):
    await jobs.insert_many([
        {"job_id": "queued", "status": JobStatus.PENDING.value, "updated_at": OLD},
        {"job_id": "done", "status": JobStatus.COMPLETED.value, "worker_heartbeat_at": OLD},
        {"job_id": "durable", "status": JobStatus.GENERATING_VIDEO.value,
         "worker_heartbeat_at": OLD, "output_execution_mode": "durable_workers"},
    ])
    result = await fail_stalled_jobs(jobs, now=NOW)

    assert result["recoverable_failures"] == 0
    assert await _status(jobs, "queued") == JobStatus.PENDING.value
    assert await _status(jobs, "done") == JobStatus.COMPLETED.value
    assert await _status(jobs, "durable") == JobStatus.GENERATING_VIDEO.value


@pytest.mark.asyncio
async def test_stalled_job_with_rendered_video_keeps_it(jobs):
    await jobs.insert_one({"job_id": "rendered", "status": JobStatus.VIDEO_READY.value,
                           "video_path": "out.mp4", "worker_heartbeat_at": OLD})
    result = await fail_stalled_jobs(jobs, now=NOW)

    assert result["render_checkpoints_preserved"] == 1
    assert await _status(jobs, "rendered") == JobStatus.PARTIAL_SUCCESS.value


@pytest.mark.asyncio
async def test_sweep_twice_changes_nothing_more(jobs):
    await jobs.insert_one({"job_id": "dead", "status": JobStatus.FUSING.value, "worker_heartbeat_at": OLD})
    await fail_stalled_jobs(jobs, now=NOW)
    again = await fail_stalled_jobs(jobs, now=NOW + timedelta(minutes=1))
    assert again == {"render_checkpoints_preserved": 0, "recoverable_failures": 0}


@pytest.mark.asyncio
async def test_heartbeat_beats_while_job_runs_and_stops_after():
    collection = AsyncMock()
    async with job_heartbeat(collection, "job-1", every=0.01):
        await asyncio.sleep(0.05)
    beats = collection.update_one.await_count
    assert beats >= 2
    query, update = collection.update_one.await_args.args
    assert query["job_id"] == "job-1"
    assert "worker_heartbeat_at" in update["$set"]

    await asyncio.sleep(0.05)
    assert collection.update_one.await_count == beats


@pytest.mark.asyncio
async def test_failed_beat_is_logged_and_beating_continues(caplog):
    collection = AsyncMock()
    collection.update_one.side_effect = [RuntimeError("mongo down"), None, None, None, None, None]
    async with job_heartbeat(collection, "job-1", every=0.01):
        await asyncio.sleep(0.05)
    assert collection.update_one.await_count >= 2
    assert "mongo down" in caplog.text


@pytest.mark.asyncio
async def test_job_error_still_propagates_through_heartbeat():
    with pytest.raises(ValueError):
        async with job_heartbeat(AsyncMock(), "job-1", every=0.01):
            raise ValueError("pipeline failed")
