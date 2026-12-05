"""M12: retrying a part must never redo a part that already finished.

POST /merge/{id}/retry-video only refused a queued or running output, so a
ready video was reset to queued and rendered again (and the completed task
in the durable queue was re-opened).
"""
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from backend.core.security import get_current_user
from backend.main import app

OWNER = {"sub": "u1", "user_id": "u1", "username": "sam", "role": "user"}


def _job(status):
    return {"job_id": "j", "user_id": "u1", "generate_video": True,
            "evidence_manifest": {"manifest_version": 1},
            "video_component": {"status": status, "stage": status, "progress_percent": 100}}


@pytest.fixture(autouse=True)
def signed_in():
    app.dependency_overrides[get_current_user] = lambda: OWNER
    yield
    app.dependency_overrides.clear()


@pytest.mark.parametrize("status", ["ready", "not_requested"])
def test_a_part_that_is_not_failed_is_not_retried(status):
    requeue = AsyncMock(return_value={"task_id": "t"})
    with patch("backend.api.merge._get_owned_job", AsyncMock(return_value=_job(status))), \
         patch("backend.services.output_task_queue.requeue_output_task", requeue):
        r = TestClient(app).post("/api/v1/merge/j/retry-video")
    assert r.status_code == 409
    requeue.assert_not_called()


@pytest.mark.parametrize("status", ["failed", "cancelled"])
def test_a_failed_part_is_retried(status):
    requeue = AsyncMock(return_value={"task_id": "t"})
    jobs = AsyncMock()
    with patch("backend.api.merge._get_owned_job", AsyncMock(return_value=_job(status))), \
         patch("backend.api.merge.get_database", AsyncMock(return_value={})), \
         patch("backend.api.merge.get_jobs_collection", AsyncMock(return_value=jobs)), \
         patch("backend.services.output_task_queue.requeue_output_task", requeue):
        r = TestClient(app).post("/api/v1/merge/j/retry-video")
    assert r.status_code == 200
    requeue.assert_awaited_once()


@pytest.mark.asyncio
async def test_the_queue_does_not_reopen_a_completed_task():
    from backend.services.output_task_queue import TASK_COLLECTION, requeue_output_task
    motor = pytest.importorskip("motor.motor_asyncio")
    client = motor.AsyncIOMotorClient("mongodb://127.0.0.1:27017", serverSelectionTimeoutMS=1500)
    try:
        await client.admin.command("ping")
    except Exception:
        pytest.skip("no local MongoDB")
    db = client["vidfusion_test_retry_finished"]
    try:
        identity = {"job_id": "j", "manifest_version": 1, "output_type": "video", "worker_version": "v1"}
        await db[TASK_COLLECTION].insert_one({**identity, "task_id": "t", "status": "completed"})
        assert await requeue_output_task(db, job_id="j", manifest_version=1, output_type="video") is None
        assert (await db[TASK_COLLECTION].find_one(identity))["status"] == "completed"
    finally:
        await client.drop_database(db.name)
        client.close()
