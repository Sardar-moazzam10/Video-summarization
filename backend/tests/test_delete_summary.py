"""Deleting a summary removes it everywhere, for its owner only.

Uses a throwaway database on a local Mongo (dropped afterwards); skipped when
it is not reachable. TEST_MONGO_URI picks the server.
"""
import os
import uuid
from datetime import datetime
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from fastapi import HTTPException

from backend.api import merge as merge_api
from backend.api import reel as reel_api

MONGO_URI = os.getenv("TEST_MONGO_URI", "mongodb://127.0.0.1:27017")
OWNER = {"sub": "owner-id", "username": "owner", "role": "user"}
OTHER = {"sub": "other-id", "username": "other", "role": "user"}


@pytest_asyncio.fixture
async def db(tmp_path, monkeypatch):
    from motor.motor_asyncio import AsyncIOMotorClient

    client = AsyncIOMotorClient(MONGO_URI, serverSelectionTimeoutMS=2000)
    try:
        await client.admin.command("ping")
    except Exception:
        client.close()
        pytest.skip("local MongoDB not reachable")
    name = f"vidfusion_test_{uuid.uuid4().hex[:10]}"
    database = client[name]
    monkeypatch.setattr(merge_api, "get_database", AsyncMock(return_value=database))
    monkeypatch.setattr(merge_api, "get_jobs_collection", AsyncMock(return_value=database["jobs"]))
    monkeypatch.setattr(merge_api, "_JOB_FILES_ROOT", os.path.realpath(tmp_path))
    monkeypatch.setattr(reel_api, "REELS_DIR", tmp_path)
    yield database
    await client.drop_database(name)
    client.close()


async def _summary(db, tmp_path, job_id="job-1", status="completed"):
    video = tmp_path / f"highlight_{job_id}.mp4"
    reel = tmp_path / f"reel_{job_id}_clip_0_original.mp4"
    shared = tmp_path / "shared.mp4"  # not named for the job: never removed
    for path in (video, reel, shared):
        path.write_bytes(b"x")
    await db["jobs"].insert_one({"job_id": job_id, "user_id": OWNER["sub"], "status": status,
                                 "video_path": str(video), "audio_path": str(shared)})
    await db["reels"].insert_one({"job_id": job_id, "reel_id": "clip_0_original", "user_id": OWNER["sub"]})
    await db["history"].insert_one({"username": "owner", "type": "merge", "jobId": job_id,
                                    "timestamp": datetime.utcnow()})
    await db["history"].insert_one({"username": "owner", "type": "search", "timestamp": datetime.utcnow()})
    return video, reel, shared


@pytest.mark.asyncio
async def test_the_owner_deletes_a_summary_everywhere(db, tmp_path):
    video, reel, shared = await _summary(db, tmp_path)

    assert await merge_api.delete_summary("job-1", current_user=OWNER) == {"success": True}

    assert await db["jobs"].count_documents({}) == 0
    assert await db["reels"].count_documents({}) == 0
    assert [h["type"] for h in await db["history"].find().to_list(None)] == ["search"]
    assert not video.exists() and not reel.exists()
    assert shared.exists()


@pytest.mark.asyncio
async def test_another_user_cannot_delete_it_or_learn_it_exists(db, tmp_path):
    video, _, _ = await _summary(db, tmp_path)

    with pytest.raises(HTTPException) as err:
        await merge_api.delete_summary("job-1", current_user=OTHER)

    assert err.value.status_code == 404
    assert await db["jobs"].count_documents({}) == 1 and video.exists()


@pytest.mark.asyncio
async def test_a_summary_still_being_made_is_not_deleted(db, tmp_path):
    await _summary(db, tmp_path, status="summarizing")

    with pytest.raises(HTTPException) as err:
        await merge_api.delete_summary("job-1", current_user=OWNER)

    assert err.value.status_code == 409
    assert await db["jobs"].count_documents({}) == 1


@pytest.mark.asyncio
async def test_deleting_twice_says_it_is_gone(db, tmp_path):
    await _summary(db, tmp_path)
    await merge_api.delete_summary("job-1", current_user=OWNER)

    with pytest.raises(HTTPException) as err:
        await merge_api.delete_summary("job-1", current_user=OWNER)
    assert err.value.status_code == 404
