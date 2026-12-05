"""Text that is not a YouTube link or video ID used to be sent to YouTube,
three duration probes and a yt-dlp download as-is, and the user waited over
a minute for "No transcript available." It is now refused before any
outside call."""
from unittest.mock import AsyncMock, patch

import pytest
from fastapi import HTTPException

from backend.api import transcript


@pytest.mark.asyncio
@pytest.mark.parametrize("text", ["hello there", "https://example.com/watch?v=abc", "abc", ""])
async def test_non_youtube_input_is_refused_without_calling_youtube(text):
    service = AsyncMock()
    with patch.object(transcript, "get_transcript_service", AsyncMock(return_value=service)):
        with pytest.raises(HTTPException) as err:
            await transcript.get_transcript(videoId=text, allow_whisper=True, fast_search=False, _user={"sub": "u"})
    assert err.value.status_code == 400
    service.get_transcript.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("text", ["arj7oStGLkU", "https://www.youtube.com/watch?v=arj7oStGLkU&t=30s",
                                  "https://youtu.be/arj7oStGLkU?si=x"])
async def test_links_and_ids_still_reach_the_service(text):
    service = AsyncMock()
    service.get_transcript.return_value = {"transcript": [{"text": "hi", "start": 0}]}
    with patch.object(transcript, "get_transcript_service", AsyncMock(return_value=service)):
        await transcript.get_transcript(videoId=text, allow_whisper=True, fast_search=False, _user={"sub": "u"})
    service.get_transcript.assert_awaited_once()
