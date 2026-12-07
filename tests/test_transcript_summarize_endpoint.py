import pytest
from unittest.mock import AsyncMock, MagicMock, patch
from backend.api.transcript import summarize_text, SummarizeRequest


@pytest.mark.asyncio
async def test_summarize_text_runs_in_thread_and_caches():
    """Verify endpoint uses threadpool, calls summarize, and caches to Redis."""
    mock_service = MagicMock()
    mock_service.summarize.return_value = "Test summary output."

    mock_redis = AsyncMock()
    mock_redis.get.return_value = None  # Cache miss first time

    req = SummarizeRequest(text="This is a sufficiently long transcript text for summarization testing.", max_length=150, min_length=50)
    fake_user = {"sub": "user123", "role": "user"}

    with patch("backend.api.transcript.get_transcript_service", AsyncMock(return_value=mock_service)), \
         patch("backend.api.transcript.get_redis_pool", AsyncMock(return_value=mock_redis)), \
         patch("asyncio.to_thread", wraps=__import__("asyncio").to_thread) as mock_to_thread:

        # 1. First call: cache miss -> calls to_thread
        res1 = await summarize_text(req, _user=fake_user)
        assert res1 == {"summary": "Test summary output."}
        assert mock_to_thread.called
        mock_service.summarize.assert_called_once()
        mock_redis.set.assert_called_once()

        # 2. Second call: cache hit -> returns directly from redis without calling summarize again
        mock_redis.get.return_value = b"Cached summary output."
        mock_service.summarize.reset_mock()

        res2 = await summarize_text(req, _user=fake_user)
        assert res2 == {"summary": "Cached summary output."}
        mock_service.summarize.assert_not_called()


@pytest.mark.asyncio
async def test_summarize_text_works_without_redis():
    """Verify endpoint works smoothly if Redis is unavailable."""
    mock_service = MagicMock()
    mock_service.summarize.return_value = "Summary without redis."

    req = SummarizeRequest(text="Test text without redis caching.", max_length=150, min_length=50)
    fake_user = {"sub": "user123", "role": "user"}

    with patch("backend.api.transcript.get_transcript_service", AsyncMock(return_value=mock_service)), \
         patch("backend.api.transcript.get_redis_pool", AsyncMock(return_value=None)):

        res = await summarize_text(req, _user=fake_user)
        assert res == {"summary": "Summary without redis."}
        mock_service.summarize.assert_called_once()


def test_quick_summary_is_the_speakers_own_sentences_from_the_whole_text():
    """No model rewrites it (the old one invented a 'last class of the MIT
    OpenCourseWare course'), and the end of a long transcript counts too."""
    import numpy as np
    from backend.services.transcript_service import TranscriptService

    class TopicEmbedder:
        def encode(self, texts, **kwargs):
            return np.array([[1.0 if w in t.lower() else 0.0 for w in ("monkey", "panic", "deadline")] + [0.1] for t in texts])

    filler = " ".join(f"Number {i} is a plain sentence about nothing much at all." for i in range(400))
    text = filler + " The panic monster wakes up when a deadline gets close. The monkey takes the wheel and plays games."
    service = TranscriptService(MagicMock())
    with patch("backend.services.summarization_service._get_pipeline", side_effect=AssertionError("model called")),          patch("backend.services.fusion_engine.get_sentence_transformer", return_value=TopicEmbedder()):
        out = service.summarize(text, max_length=60)
    from backend.services.summarization_policy import split_sentences
    assert out and all(sentence in text for sentence in split_sentences(out))
    assert len(out.split()) <= 45 * 1.15


def test_unpunctuated_text_gives_a_marked_excerpt_not_the_whole_transcript():
    from backend.services.transcript_service import TranscriptService
    text = " ".join(["so we went down to the river and talked about the plan"] * 60)
    with patch("backend.services.fusion_engine.get_sentence_transformer", return_value=None):
        out = TranscriptService(MagicMock()).summarize(text, max_length=60)
    assert out.endswith("…") and len(out.split()) == 45


@pytest.mark.asyncio
async def test_with_a_video_id_the_stored_timed_captions_are_used():
    """Auto-captions without punctuation: sentences are rebuilt from caption timing."""
    lines = [{"text": f"part {i} of what was said", "start": i * 2.0 + (3.0 if i % 4 == 0 else 0.0), "duration": 1.5}
             for i in range(12)]
    service = MagicMock()
    service.transcripts.find_one = AsyncMock(return_value={"transcript": lines})
    service.summarize.side_effect = lambda text, **kw: text
    req = SummarizeRequest(text="ignored when the stored captions exist", videoId="abc123def45")
    with patch("backend.api.transcript.get_transcript_service", AsyncMock(return_value=service)),          patch("backend.api.transcript.get_redis_pool", AsyncMock(return_value=None)):
        res = await summarize_text(req, _user={"sub": "u"})
    sent = service.summarize.call_args.args[0]
    assert "ignored" not in sent and "part 0 of what was said" in sent
    assert res["summary"]
