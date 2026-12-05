"""When no transcript could be fetched, say so honestly: YouTube refusing us is not "no captions"."""
import time

import backend.services.transcript_service as ts
from backend.api.merge import no_transcripts_message


def test_generic_message_when_youtube_is_not_blocking(monkeypatch):
    monkeypatch.setattr(ts, "_youtube_blocked_until", 0.0)
    assert no_transcripts_message() == "Could not fetch any transcripts"


def test_block_message_while_youtube_is_refusing_requests(monkeypatch):
    monkeypatch.setattr(ts, "_youtube_blocked_until", time.monotonic() + 60)
    message = no_transcripts_message()
    assert "YouTube" in message and "try again later" in message.lower()


# A Discover summary of two videos failed during a caption block with only
# "Transcript recovery failed for 2 of 2 selected videos." The multi-video
# halt now gives the same reason the single-video path does.
def test_multi_video_halt_names_the_block(monkeypatch):
    from backend.api.merge import sources_unavailable_message
    monkeypatch.setattr(ts, "_youtube_blocked_until", time.monotonic() + 60)
    message = sources_unavailable_message(2, 2)
    assert "YouTube" in message and "try again later" in message.lower()


def test_multi_video_halt_without_a_block_counts_the_videos(monkeypatch):
    from backend.api.merge import sources_unavailable_message
    monkeypatch.setattr(ts, "_youtube_blocked_until", 0.0)
    assert sources_unavailable_message(1, 3) == "Transcript recovery failed for 1 of 3 selected videos."
