"""Thumbnails are kept on disk so saved work keeps its pictures offline.

YouTube is mocked here: these prove the caching and routing, not a real download.
"""
import asyncio

import httpx
from fastapi.testclient import TestClient

from backend import main
from backend.core.security import get_current_user
from backend.main import request_counts_toward_rate_limit
from backend.services import thumb_cache

VID = "RcGyVTAoXEU"


def _fake_youtube(monkeypatch, handler):
    real = httpx.AsyncClient
    monkeypatch.setattr(thumb_cache.httpx, "AsyncClient",
                        lambda **kw: real(transport=httpx.MockTransport(handler), **kw))


def test_warm_saves_once_and_skips_what_is_already_there(tmp_path, monkeypatch):
    monkeypatch.setattr(thumb_cache, "THUMB_DIR", tmp_path)
    calls = []

    def handler(request):
        calls.append(str(request.url))
        return httpx.Response(200, content=b"jpegbytes")

    _fake_youtube(monkeypatch, handler)
    assert asyncio.run(thumb_cache.warm([VID, VID, "../../evil"])) == [VID]
    assert (tmp_path / f"{VID}.jpg").read_bytes() == b"jpegbytes"
    assert asyncio.run(thumb_cache.warm([VID])) == []
    assert calls == [thumb_cache.remote_url(VID)]


def test_a_failed_download_leaves_no_file(tmp_path, monkeypatch):
    monkeypatch.setattr(thumb_cache, "THUMB_DIR", tmp_path)
    _fake_youtube(monkeypatch, lambda request: httpx.Response(404, content=b"nope"))
    assert asyncio.run(thumb_cache.warm([VID])) == []
    assert list(tmp_path.iterdir()) == []


def test_route_serves_the_saved_copy_and_redirects_when_there_is_none(tmp_path, monkeypatch):
    monkeypatch.setattr(thumb_cache, "THUMB_DIR", tmp_path)
    client = TestClient(main.app)

    miss = client.get(f"/api/v1/youtube/thumb/{VID}", follow_redirects=False)
    assert miss.status_code == 307
    assert miss.headers["location"] == thumb_cache.remote_url(VID)
    assert miss.headers["cache-control"] == "no-store"

    (tmp_path / f"{VID}.jpg").write_bytes(b"jpegbytes")
    hit = client.get(f"/api/v1/youtube/thumb/{VID}", follow_redirects=False)
    assert hit.status_code == 200 and hit.content == b"jpegbytes"

    assert client.get("/api/v1/youtube/thumb/short", follow_redirects=False).status_code == 422


def test_saving_needs_sign_in_and_only_the_image_route_skips_the_rate_limit(tmp_path, monkeypatch):
    monkeypatch.setattr(thumb_cache, "THUMB_DIR", tmp_path)
    _fake_youtube(monkeypatch, lambda request: httpx.Response(200, content=b"jpegbytes"))
    client = TestClient(main.app)
    assert client.post("/api/v1/youtube/thumbs/warm", json={"video_ids": [VID]}).status_code in (401, 403)

    main.app.dependency_overrides[get_current_user] = lambda: {"sub": "u1", "username": "u1"}
    try:
        assert client.post("/api/v1/youtube/thumbs/warm", json={"video_ids": [VID]}).status_code == 200
        too_many = [VID] * (thumb_cache.MAX_IDS_PER_CALL + 1)
        assert client.post("/api/v1/youtube/thumbs/warm", json={"video_ids": too_many}).status_code == 422
    finally:
        main.app.dependency_overrides.pop(get_current_user, None)
    assert (tmp_path / f"{VID}.jpg").is_file()

    assert not request_counts_toward_rate_limit(f"/api/v1/youtube/thumb/{VID}", "GET")
    assert request_counts_toward_rate_limit("/api/v1/youtube/thumbs/warm", "POST")
