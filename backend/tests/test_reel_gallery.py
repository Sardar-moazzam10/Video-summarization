"""Reel gallery: a rendered reel is listed for its owner only, once, and can be deleted.

Uses a throwaway database on the local Mongo (dropped afterwards); skipped when
Mongo is not reachable. No rendering, models or network.
"""
import uuid
from datetime import datetime, timedelta
from unittest.mock import AsyncMock

import pytest
import pytest_asyncio
from fastapi import HTTPException

from backend.api import merge as merge_api
from backend.api import reel as reel_api

MONGO_URI = "mongodb://127.0.0.1:27017"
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
    monkeypatch.setattr(reel_api, "get_database", AsyncMock(return_value=database))
    monkeypatch.setattr(reel_api, "get_jobs_collection", AsyncMock(return_value=database["jobs"]))
    monkeypatch.setattr(merge_api, "get_jobs_collection", AsyncMock(return_value=database["jobs"]))
    monkeypatch.setattr(reel_api, "REELS_DIR", tmp_path)
    yield database
    await client.drop_database(name)
    client.close()


def _rendered(job_id="job-1", reel_id="clip_0_original", title="Key Clip 1"):
    return {
        "job_id": job_id, "reel_id": reel_id, "audio_mode": "original", "voice_language": "original",
        "duration_seconds": 60.0, "safe_to_export": False,
        "candidate": {"title": title, "video_id": "abc", "start_time": 12.0, "license_label": "Standard License"},
    }


def _file(tmp_path, job_id="job-1", reel_id="clip_0_original"):
    path = tmp_path / f"reel_{job_id}_{reel_id}.mp4"
    path.write_bytes(b"x")
    return path


@pytest.mark.asyncio
async def test_a_rendered_reel_is_listed_for_its_owner_only(db, tmp_path):
    _file(tmp_path)
    await reel_api._record_reel(OWNER["sub"], _rendered(), "A talk")

    mine = (await reel_api.list_my_reels(current_user=OWNER))["reels"]
    assert [(r["title"], r["source_title"]) for r in mine] == [("Key Clip 1", "A talk")]
    assert mine[0]["video_url"] == "/api/v1/reel/job-1/download/clip_0_original"
    assert mine[0]["media_token"]
    assert "user_id" not in mine[0]

    assert (await reel_api.list_my_reels(current_user=OTHER))["reels"] == []


@pytest.mark.asyncio
async def test_rendering_the_same_reel_again_keeps_one_entry(db, tmp_path):
    _file(tmp_path)
    await reel_api._record_reel(OWNER["sub"], _rendered())
    await reel_api._record_reel(OWNER["sub"], _rendered(title="Key Clip 1 (again)"))

    mine = (await reel_api.list_my_reels(current_user=OWNER))["reels"]
    assert [r["title"] for r in mine] == ["Key Clip 1 (again)"]


@pytest.mark.asyncio
async def test_a_reel_whose_file_was_cleaned_up_is_not_listed(db, tmp_path):
    await reel_api._record_reel(OWNER["sub"], _rendered())  # no file on disk
    assert (await reel_api.list_my_reels(current_user=OWNER))["reels"] == []


@pytest.mark.asyncio
async def test_delete_removes_the_entry_and_the_file_for_the_owner_only(db, tmp_path):
    path = _file(tmp_path)
    await db["jobs"].insert_one({"job_id": "job-1", "user_id": OWNER["sub"]})
    await reel_api._record_reel(OWNER["sub"], _rendered())

    with pytest.raises(HTTPException) as denied:
        await reel_api.delete_reel("job-1", "clip_0_original", current_user=OTHER)
    assert denied.value.status_code in (403, 404)
    assert path.exists()

    assert await reel_api.delete_reel("job-1", "clip_0_original", current_user=OWNER) == {"success": True}
    assert not path.exists()
    assert (await reel_api.list_my_reels(current_user=OWNER))["reels"] == []

    with pytest.raises(HTTPException) as gone:
        await reel_api.delete_reel("job-1", "clip_0_original", current_user=OWNER)
    assert gone.value.status_code == 404


@pytest.mark.asyncio
async def test_sources_are_finished_summaries_with_a_video_listed_once(db, tmp_path):
    video = tmp_path / "highlight.mp4"
    video.write_bytes(b"x")
    now = datetime(2026, 11, 25, 12, 0, 0)
    snapshot = {"sources": [{"source_id": "abc", "title": "A talk"}]}
    await db["jobs"].insert_many([
        {"job_id": "old", "user_id": OWNER["sub"], "status": "completed", "video_ids": ["abc"],
         "video_path": str(video), "updated_at": now - timedelta(hours=2), "rights_snapshot": snapshot},
        {"job_id": "new", "user_id": OWNER["sub"], "status": "completed", "video_ids": ["abc"],
         "video_path": str(video), "updated_at": now, "rights_snapshot": snapshot},
        {"job_id": "no-video", "user_id": OWNER["sub"], "status": "completed", "video_ids": ["xyz"],
         "video_path": None, "updated_at": now},
        {"job_id": "file-gone", "user_id": OWNER["sub"], "status": "completed", "video_ids": ["gone"],
         "video_path": str(tmp_path / "missing.mp4"), "updated_at": now},
        {"job_id": "running", "user_id": OWNER["sub"], "status": "summarizing", "video_ids": ["run"],
         "video_path": str(video), "updated_at": now},
        {"job_id": "theirs", "user_id": OTHER["sub"], "status": "completed", "video_ids": ["zzz"],
         "video_path": str(video), "updated_at": now},
    ])

    sources = (await reel_api.list_reel_sources(current_user=OWNER))["sources"]
    assert [(s["job_id"], s["title"]) for s in sources] == [("new", "A talk")]
