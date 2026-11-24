"""Output-worker liveness and loop resilience.

Uses a throwaway database on the local Mongo, dropped afterwards; skipped when
Mongo is not reachable. No models or network needed. These prove the helpers and
loop only; the dispatch decision inside process_merge_job is covered by a real
run, not here.
"""
import asyncio
import importlib
import uuid
from datetime import datetime, timedelta

import pytest
import pytest_asyncio

from backend.services.output_task_queue import (
    HEARTBEAT_COLLECTION,
    HEARTBEAT_FRESH_SECONDS,
    output_workers_alive,
    record_worker_heartbeat,
)

MONGO_URI = "mongodb://127.0.0.1:27017"


@pytest_asyncio.fixture
async def db():
    from motor.motor_asyncio import AsyncIOMotorClient

    client = AsyncIOMotorClient(MONGO_URI, serverSelectionTimeoutMS=2000)
    try:
        await client.admin.command("ping")
    except Exception:
        client.close()
        pytest.skip("local MongoDB not reachable")
    name = f"vidfusion_test_{uuid.uuid4().hex[:10]}"
    yield client[name]
    await client.drop_database(name)
    client.close()


@pytest.mark.asyncio
async def test_no_worker_heartbeat_means_not_alive(db):
    assert await output_workers_alive(db, ("video", "text")) is False


@pytest.mark.asyncio
async def test_fresh_heartbeats_for_all_types_mean_alive(db):
    await record_worker_heartbeat(db, "video", "video:test")
    await record_worker_heartbeat(db, "text", "text:test")
    assert await output_workers_alive(db, ("video", "text")) is True


@pytest.mark.asyncio
async def test_one_missing_type_means_not_alive(db):
    await record_worker_heartbeat(db, "video", "video:test")
    assert await output_workers_alive(db, ("video", "text")) is False
    assert await output_workers_alive(db, ("video",)) is True


@pytest.mark.asyncio
async def test_stale_heartbeat_means_not_alive(db):
    stale = datetime.utcnow() - timedelta(seconds=HEARTBEAT_FRESH_SECONDS + 5)
    await db[HEARTBEAT_COLLECTION].insert_one(
        {"_id": "video", "worker_id": "video:dead", "at": stale}
    )
    assert await output_workers_alive(db, ("video",)) is False


@pytest.mark.asyncio
@pytest.mark.parametrize("module", ["text_worker", "video_worker"])
async def test_output_worker_loop_survives_a_transient_error(monkeypatch, module):
    worker = importlib.import_module(f"backend.workers.{module}")

    async def fake_get_database():
        return object()

    async def no_heartbeat(*_args, **_kwargs):
        await asyncio.sleep(3600)

    calls = {"n": 0}

    async def flaky_process_one(_database):
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("transient mongo error")
        return False

    monkeypatch.setattr(worker, "get_database", fake_get_database)
    monkeypatch.setattr(worker, "process_one", flaky_process_one)
    monkeypatch.setattr(worker, "run_worker_heartbeat", no_heartbeat)

    # A resilient loop keeps polling, so this times out instead of raising.
    with pytest.raises(asyncio.TimeoutError):
        await asyncio.wait_for(
            worker.run_forever(poll_seconds=0.01, error_backoff_seconds=0.01),
            timeout=0.5,
        )
    assert calls["n"] >= 2, "loop did not continue after the error"
