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
