"""Regression tests for the critical fixes on branch fix/critical-ux-and-security.

Each test reproduces a bug that was demonstrated live before the fix:
  * SPA fallback served arbitrary files outside build/ (path traversal)
  * run_subprocess_safe crashed on Windows timeouts and orphaned the child
  * API restart failed merge jobs still owned by a live ARQ worker
  * Reel endpoints served/rendered any user's job without login
"""
import subprocess
import sys
import time
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from httpx import ASGITransport, AsyncClient

from backend.main import app, safe_frontend_asset
from backend.services import job_recovery
from backend.services.transcript_service import run_subprocess_safe


# ---------------------------------------------------------------- path traversal

def test_safe_frontend_asset_serves_files_inside_build(tmp_path):
    build = tmp_path / "build"
    build.mkdir()
    (build / "favicon.ico").write_text("icon")
    assert safe_frontend_asset(build, "favicon.ico") == (build / "favicon.ico").resolve()


@pytest.mark.parametrize("attack", ["../secret.txt", "static/../../secret.txt", "{abs}"])
def test_safe_frontend_asset_blocks_escape(tmp_path, attack):
    build = tmp_path / "build"
    build.mkdir()
    secret = tmp_path / "secret.txt"
    secret.write_text("SECRET")
    requested = attack.replace("{abs}", str(secret))  # "//etc/passwd"-style absolute path
    assert safe_frontend_asset(build, requested) is None


# ---------------------------------------------------------------- subprocess timeout

def test_run_subprocess_safe_times_out_cleanly_and_kills_child():
    cmd = [sys.executable, "-c", "import time; time.sleep(30)"]
    started = time.monotonic()
    with pytest.raises(subprocess.TimeoutExpired):
        run_subprocess_safe(cmd, timeout=1)
    # Must not hang until the child's 30 s sleep finishes.
    assert time.monotonic() - started < 15


# ---------------------------------------------------------------- job recovery

def _matches(doc, flt):
    for key, cond in flt.items():
        if key == "$or":
            if not any(_matches(doc, sub) for sub in cond):
                return False
            continue
        value = doc.get(key)
        if isinstance(cond, dict):
            for op, arg in cond.items():
                if op == "$in" and value not in arg:
                    return False
                if op == "$nin" and value in arg:
                    return False
                if op == "$ne" and value == arg:
                    return False
                if op == "$lt" and not (value is not None and value < arg):
                    return False
        elif value != cond:
            return False
    return True


class FakeJobs:
    """Minimal in-memory stand-in for the Motor collection used by recovery."""

    def __init__(self, docs):
        self.docs = docs

    async def update_many(self, flt, update):
        hits = [d for d in self.docs if _matches(d, flt)]
        for d in hits:
            d.update(update["$set"])
        return SimpleNamespace(modified_count=len(hits))


def _job(job_id, **extra):
    return {"job_id": job_id, "status": "transcribing", **extra}


@pytest.mark.asyncio
async def test_restart_does_not_fail_job_owned_by_live_arq_worker():
    now = datetime.utcnow()
    live = _job("arq-live", merge_execution_mode="arq_worker",
                worker_heartbeat_at=now - timedelta(seconds=67), updated_at=now)
    jobs = FakeJobs([live])
    with patch("backend.services.storage_hygiene.cleanup_temp_scratch"), \
         patch("backend.services.storage_hygiene.cleanup_download_scratch"):
        await job_recovery.recover_orphaned_jobs(jobs)
    assert live["status"] == "transcribing"


@pytest.mark.asyncio
async def test_restart_still_fails_orphaned_jobs():
    now = datetime.utcnow()
    long_dead = now - timedelta(seconds=job_recovery.ARQ_ORPHAN_AFTER_SECONDS + 60)
    in_process = _job("in-process", worker_heartbeat_at=now, updated_at=now)
    dead_arq = _job("arq-dead", merge_execution_mode="arq_worker",
                    worker_heartbeat_at=long_dead, updated_at=long_dead)
    jobs = FakeJobs([in_process, dead_arq])
    with patch("backend.services.storage_hygiene.cleanup_temp_scratch"), \
         patch("backend.services.storage_hygiene.cleanup_download_scratch"):
        await job_recovery.recover_orphaned_jobs(jobs)
    # In-process jobs die with the API process; an ARQ job past the worker's
    # hard timeout cannot still be running.
    assert in_process["status"] == "error"
    assert dead_arq["status"] == "error"


# ---------------------------------------------------------------- reel auth

OWNER = {"sub": "owner-user-id", "role": "user"}


def _jobs_returning(job):
    collection = MagicMock()
    collection.find_one = AsyncMock(return_value=job)
    return patch("backend.api.merge.get_jobs_collection", AsyncMock(return_value=collection))


@pytest.mark.asyncio
async def test_reel_endpoints_require_login_and_ownership(tmp_path, monkeypatch):
    from backend.core.security import create_media_token, get_current_user

    job = {"job_id": "job-1", "user_id": OWNER["sub"], "status": "completed"}
    monkeypatch.chdir(tmp_path)
    reels = tmp_path / "audio_cache" / "reels"
    reels.mkdir(parents=True)
    (reels / "reel_job-1_moment_0_original.mp4").write_bytes(b"PRIVATE-REEL")

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        with _jobs_returning(job):
            # No login at all.
            assert (await client.get("/api/v1/reel/job-1/candidates")).status_code in (401, 403)
            assert (await client.get("/api/v1/reel/job-1/download/moment_0_original")).status_code == 401

            # Valid media token for this job's reel -> served.
            token = create_media_token("job-1", "reel", OWNER["sub"])
            ok = await client.get(f"/api/v1/reel/job-1/download/moment_0_original?token={token}")
            assert ok.status_code == 200 and ok.content == b"PRIVATE-REEL"

            # A token for a different media kind must not unlock reels.
            wrong = create_media_token("job-1", "video_preview", OWNER["sub"])
            assert (await client.get(
                f"/api/v1/reel/job-1/download/moment_0_original?token={wrong}")).status_code == 401

        # Another user's job is invisible even when logged in.
        with _jobs_returning({**job, "user_id": "someone-else"}):
            app.dependency_overrides[get_current_user] = lambda: OWNER
            try:
                assert (await client.get("/api/v1/reel/job-1/candidates")).status_code == 404
            finally:
                app.dependency_overrides.pop(get_current_user, None)
