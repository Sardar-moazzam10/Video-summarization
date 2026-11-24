"""Nothing raw reaches the screen: ids, model names, exceptions and JSON stay server-side."""
import json

import pytest

from backend.services import user_messages as um

# Real progress lines recorded from live jobs on 2026-11-24/25.
RAW_STAGE_LINES = [
    ("transcribing", "Checking YouTube captions for ukzFI9rgwfU..."),
    ("transcribing", "Trying subtitle fallback for IzuiuRgwwrc..."),
    ("generating_video", "Building semantic segments for ukzFI9rgwfU..."),
    ("generating_video", "Selecting the best 300s from the global candidate pool..."),
    ("fusing", "Reconstructing transcript from selected video segments..."),
    ("summarizing", "Running BART-large-CNN hierarchical summarization on selected content..."),
    ("summarizing", "Running BART-large-CNN summarization (Chunk 1/3)..."),
    ("summarizing", "BART summary ready: 131 words"),
    ("fusing", "Fusing transcripts (Target: 150 words, headline style)..."),
]


@pytest.mark.parametrize("status, raw", RAW_STAGE_LINES)
def test_progress_lines_never_carry_pipeline_text(status, raw):
    shown = um.stage_text(status, raw)
    assert shown == um.STAGE_TEXT[status]
    for leak in ("ukzFI9rgwfU", "IzuiuRgwwrc", "BART", "semantic", "candidate pool", "Chunk"):
        assert leak not in shown


def test_outcome_messages_written_for_users_are_kept():
    assert um.stage_text("completed", "Your summary is ready!") == "Your summary is ready!"
    kept = "Highlight video ready, but AI summary generation failed."
    assert um.stage_text("partial_success", kept) == kept
    assert um.stage_text("error", "Error: transcript recovery failed for 2 video(s).") == \
        "Transcript recovery failed for 2 video(s)."
    waiting = "Waiting for another summary to finish before starting."
    assert um.stage_text("pending", waiting) == waiting


def test_unknown_status_and_missing_text_still_read_well():
    assert um.stage_text("something_new", "tmp_x9 phase=3") == um.WORKING
    assert um.stage_text("pending", None) == um.STAGE_TEXT["pending"]
    assert um.stage_text("error", "KeyError: 'video_path'") == um.STAGE_TEXT["error"]


@pytest.mark.parametrize("raw", [
    "KeyError: 'highlight_segments'",
    "[Errno 2] No such file or directory: 'audio_cache/highlights/x.mp4'",
    "Multi-video semantic selection failed: ValueError('empty')",
    "pymongo.errors.ServerSelectionTimeoutError: localhost:27017",
    "ffmpeg exited with code 1 for IzuiuRgwwrc",
])
def test_exception_text_becomes_a_generic_error(raw):
    assert um.friendly_error(raw) == um.GENERIC_ERROR


def test_structured_and_known_errors_become_their_readable_message():
    payload = json.dumps({
        "error_code": "TRANSCRIPT_UNAVAILABLE_FOR_SOURCES",
        "message": "Transcript recovery failed for 1 of 3 selected videos.",
        "unavailable_video_ids": ["ukzFI9rgwfU"],
    })
    assert um.friendly_error(payload) == "Transcript recovery failed for 1 of 3 selected videos."
    assert um.friendly_error("{broken json") == um.GENERIC_ERROR
    assert "restart" in um.friendly_error("WORKER_INTERRUPTED: backend restarted before a safe resumable checkpoint")
    assert um.friendly_error("Job was cancelled") == "Job was cancelled"
    block = "YouTube is temporarily blocking caption downloads from this server. Please try again later."
    assert um.friendly_error(block) == block
    assert um.friendly_error(None) is None


def test_warnings_keep_readable_parts_and_soften_the_rest():
    raw = "Video stitching failed: [WinError 2] file not found | Video generation skipped because no highlight segments were identified."
    assert um.friendly_warning(raw) == (
        "Video stitching failed. Video generation skipped because no highlight segments were identified."
    )
    assert um.friendly_warning("tmp_merge_7f3a.concat missing") == um.GENERIC_WARNING
    assert um.friendly_warning("") is None
