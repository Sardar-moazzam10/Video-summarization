"""Clicking a time on the result page must play that moment in the highlight
video, not the same number of seconds into it. Clips below are the real
selection of job 2f9b4867 (source 0-108, 172-337, 500-549; video 322.7 s)."""
from backend.services.highlight_timeline import highlight_position

CLIPS = [
    {"video_id": "v", "start_time": 0.0, "end_time": 108.0},
    {"video_id": "v", "start_time": 172.0, "end_time": 337.0},
    {"video_id": "v", "start_time": 500.0, "end_time": 549.0},
]


def test_moment_inside_a_later_clip_plays_after_the_earlier_clips():
    assert highlight_position("v", 230.0, CLIPS) == 166.0   # chat "03:50" seeked to 231 s
    assert highlight_position("v", 520.0, CLIPS) == 293.0


def test_moment_cut_from_the_video_has_no_position():
    assert highlight_position("v", 400.0, CLIPS) is None


def test_chapter_starting_just_before_a_kept_clip_goes_to_that_clip():
    # chapter "08:19" (499 s) seeked to the end of the video and stopped it
    assert highlight_position("v", 499.0, CLIPS, next_clip_if_cut=True) == 273.0
    assert highlight_position("v", 600.0, CLIPS, next_clip_if_cut=True) is None


def test_clips_from_several_videos_only_match_their_own_source():
    clips = [
        {"video_id": "a", "start_time": 10.0, "end_time": 40.0},
        {"video_id": "b", "start_time": 10.0, "end_time": 70.0},
    ]
    assert highlight_position("b", 20.0, clips) == 40.0
    assert highlight_position("a", 20.0, clips) == 10.0


def test_result_chapters_carry_their_highlight_position():
    from backend.services.highlight_timeline import with_highlight_positions
    rich = {"tldr": "x", "chapters": [
        {"title": "Network Edge", "timestamp_seconds": 0, "video_id": "v"},
        {"title": "Process Called", "timestamp_seconds": 499, "video_id": "v"},
        {"title": "Untimed"},
    ]}
    out = with_highlight_positions(rich, CLIPS)
    assert [c.get("highlight_seconds") for c in out["chapters"]] == [0.0, 273.0, None]
    assert "highlight_seconds" not in out["chapters"][2]
    assert "highlight_seconds" not in rich["chapters"][1]   # stored job data untouched
    assert with_highlight_positions(rich, []) is rich         # no video: unchanged
