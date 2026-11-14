"""Reels must show the chosen moment.

Regression: Every reel had the same footage: when cutting from the merged highlight
video, the source-video start time (e.g. 509.8 s) was clamped to 15 s, so
all candidates rendered 0:15 of the highlight video (frame diff 0.0 between
reels, measured on a real job).
"""


_REEL_SEGMENTS = [  # merged video = these, back to back, in "order"
    {"order": 0, "video_id": "vidB", "start_time": 509.8, "end_time": 551.2, "text": "a"},
    {"order": 1, "video_id": "vidB", "start_time": 553.6, "end_time": 622.6, "text": "b"},
    {"order": 2, "video_id": "vidB", "start_time": 624.4, "end_time": 728.4, "text": "c"},
    {"order": 3, "video_id": "vidA", "start_time": 540.6, "end_time": 571.8, "text": "d"},
]


def _render_cmds(tmp_path, monkeypatch, cached_sources):
    import asyncio
    import subprocess
    import types
    import video_cache_manager
    from backend.services import reel_service

    monkeypatch.chdir(tmp_path)
    for name in ["highlight.mp4", *cached_sources.values()]:
        (tmp_path / name).write_bytes(b"x")
    fake_cache = types.SimpleNamespace(get_cached_video=lambda vid: cached_sources.get(vid))
    monkeypatch.setattr(video_cache_manager, "get_video_cache_manager", lambda: fake_cache)
    cmds = []
    monkeypatch.setattr(reel_service.subprocess, "run",
                        lambda cmd, **kw: cmds.append(cmd) or subprocess.CompletedProcess(cmd, 0, b"", b""))
    svc = reel_service.ReelService(output_dir=str(tmp_path / "reels"))
    job = {"video_path": "highlight.mp4", "highlight_segments": _REEL_SEGMENTS, "video_ids": ["vidA", "vidB"]}
    for idx in range(4):
        asyncio.run(svc.render_reel("job1", job, candidate_idx=idx))
    return [(c[c.index("-i") + 1], float(c[c.index("-ss") + 1])) for c in cmds]


def test_reels_cut_each_moment_from_its_source_video(tmp_path, monkeypatch):
    sources = {"vidA": "srcA.mp4", "vidB": "srcB.mp4"}
    got = _render_cmds(tmp_path, monkeypatch, sources)
    assert got == [("srcB.mp4", 509.8), ("srcB.mp4", 553.6), ("srcB.mp4", 624.4), ("srcA.mp4", 540.6)]


def test_reels_use_the_moments_position_in_the_merged_video_without_source(tmp_path, monkeypatch):
    got = _render_cmds(tmp_path, monkeypatch, cached_sources={})
    # positions inside the merged video: cumulative lengths 0, 41.4, 110.4, 214.4
    assert [path for path, _ in got] == ["highlight.mp4"] * 4
    assert [round(start, 1) for _, start in got] == [0.0, 41.4, 110.4, 214.4]

