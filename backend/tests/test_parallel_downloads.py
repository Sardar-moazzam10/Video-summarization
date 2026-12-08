import asyncio

import pytest

from backend.core.config import get_settings
from backend.services.video_service import VideoService


def _service(monkeypatch, fail=(), delay=0.05):
    service = VideoService.__new__(VideoService)
    state = {"running": 0, "peak": 0, "order": []}

    async def fake_single(video_id, work_dir, timeout=600.0):
        state["running"] += 1
        state["peak"] = max(state["peak"], state["running"])
        try:
            await asyncio.sleep(delay)
            if video_id in fail:
                raise RuntimeError("youtube refused")
            state["order"].append(video_id)
            return f"{work_dir}/{video_id}.mp4"
        finally:
            state["running"] -= 1

    monkeypatch.setattr(service, "_download_single", fake_single)
    return service, state


@pytest.mark.asyncio
async def test_videos_download_together_up_to_the_limit(monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings(), "MAX_PARALLEL_DOWNLOADS", 2)
    monkeypatch.chdir(tmp_path)
    service, state = _service(monkeypatch)
    paths = await service.download_videos(["a", "b", "c"], job_id="job1")
    assert state["peak"] == 2
    assert list(paths) == ["a", "b", "c"]


@pytest.mark.asyncio
async def test_limit_one_downloads_one_after_another(monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings(), "MAX_PARALLEL_DOWNLOADS", 1)
    monkeypatch.chdir(tmp_path)
    service, state = _service(monkeypatch)
    paths = await service.download_videos(["a", "b", "c"], job_id="job1")
    assert state["peak"] == 1
    assert state["order"] == ["a", "b", "c"]
    assert len(paths) == 3


@pytest.mark.asyncio
async def test_one_failed_download_leaves_the_others(monkeypatch, tmp_path):
    monkeypatch.setattr(get_settings(), "MAX_PARALLEL_DOWNLOADS", 3)
    monkeypatch.chdir(tmp_path)
    service, _ = _service(monkeypatch, fail={"b"})
    messages = []

    async def progress(message):
        messages.append(message)

    paths = await service.download_videos(["a", "b", "c"], job_id="job1", progress_callback=progress)
    assert set(paths) == {"a", "c"}
    assert messages[0] == "Downloading 3 source videos..."
    assert messages[-1] == "Downloaded 3 of 3 videos..."
