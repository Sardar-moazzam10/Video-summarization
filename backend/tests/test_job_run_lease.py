"""A job has one owner at a time, and a job that already ended is never run again.

Reviewed failure: the stall sweep fails a job whose worker was OOM-killed; ARQ
(max_tries default 5) later re-delivers the same job and the pipeline ran it
from the start, writing TRANSCRIBING over the ERROR the user had already seen.
Checked against a real MongoDB (skipped when none is reachable).
"""
from datetime import datetime

import pytest
import pytest_asyncio

from backend.models.job import JobStatus, MergeJob


@pytest_asyncio.fixture
async def jobs(monkeypatch):
    motor = pytest.importorskip("motor.motor_asyncio")
    client = motor.AsyncIOMotorClient("mongodb://127.0.0.1:27017", serverSelectionTimeoutMS=1500)
    try:
        await client.admin.command("ping")
    except Exception:
        pytest.skip("no local MongoDB")
    db = client["vidfusion_test_job_run_lease"]
    from backend.api import merge

    async def _collection():
        return db["jobs"]
    monkeypatch.setattr(merge, "get_jobs_collection", _collection)
    yield db["jobs"]
    await client.drop_database(db.name)
    client.close()


def _job(job_id, status):
    doc = MergeJob(job_id=job_id, video_ids=["abc12345678"], target_duration_minutes=5).model_dump()
    doc.update(status=status, error="WORKER_STALLED: no heartbeat", updated_at=datetime.utcnow())
    return doc


@pytest.mark.asyncio
async def test_a_job_that_already_failed_is_not_run_again(jobs, monkeypatch):
    from backend.api import merge
    fetched = []

    async def fake_fetch(*args, **kwargs):
        fetched.append(args)
        raise RuntimeError("pipeline ran")
    monkeypatch.setattr(merge, "fetch_transcripts_with_segments", fake_fetch)

    await jobs.insert_one(_job("ended", JobStatus.ERROR.value))
    await merge.process_merge_job("ended", is_worker=True, retain_seconds=0)

    doc = await jobs.find_one({"job_id": "ended"})
    assert doc["status"] == JobStatus.ERROR.value
    assert doc["error"] == "WORKER_STALLED: no heartbeat"
    assert fetched == []


@pytest.mark.asyncio
async def test_a_run_that_lost_its_lease_stops_writing(jobs):
    from backend.services.job_recovery import JobLeaseLost, claim_job_run

    await jobs.insert_one(_job("j", JobStatus.PENDING.value))
    first = await claim_job_run(jobs, "j")
    assert first is not None
    second = await claim_job_run(jobs, "j")   # a re-delivered copy takes over
    assert second is not None

    await second.update_one({"job_id": "j"}, {"$set": {"status": JobStatus.FUSING.value}})
    with pytest.raises(JobLeaseLost):
        await first.update_one({"job_id": "j"}, {"$set": {"status": JobStatus.TRANSCRIBING.value}})
    assert (await jobs.find_one({"job_id": "j"}))["status"] == JobStatus.FUSING.value


@pytest.mark.asyncio
async def test_a_live_owner_may_still_finish_a_job_the_sweep_gave_up_on(jobs):
    # Existing contract (see the final write in process_merge_job): a slow but
    # live worker finishing beats a guessed failure.
    from backend.services.job_recovery import claim_job_run

    await jobs.insert_one(_job("slow", JobStatus.SUMMARIZING.value))
    run = await claim_job_run(jobs, "slow")
    await jobs.update_one({"job_id": "slow"}, {"$set": {"status": JobStatus.ERROR.value}})
    await run.update_one({"job_id": "slow"}, {"$set": {"status": JobStatus.COMPLETED.value}})
    assert (await jobs.find_one({"job_id": "slow"}))["status"] == JobStatus.COMPLETED.value
    assert await claim_job_run(jobs, "slow") is None    # ended: no new run


@pytest.mark.asyncio
async def test_writes_about_other_jobs_are_not_fenced(jobs):
    from backend.services.job_recovery import claim_job_run

    await jobs.insert_many([_job("a", JobStatus.PENDING.value), _job("b", JobStatus.PENDING.value)])
    run = await claim_job_run(jobs, "a")
    await run.update_one({"job_id": "b"}, {"$set": {"note": "x"}})
    assert (await jobs.find_one({"job_id": "b"}))["note"] == "x"
