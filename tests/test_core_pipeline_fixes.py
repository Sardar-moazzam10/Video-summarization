"""Regression tests for core-pipeline bugs reproduced with real videos.

1. Merge stuck forever at "Initializing...": Redis (in WSL2) was reachable, so
   the API enqueued the job, but no ARQ worker was running to consume it.
"""
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from backend.core import redis_queue


def _fake_pool(worker_alive: bool):
    pool = MagicMock()
    pool.exists = AsyncMock(return_value=1 if worker_alive else 0)
    pool.enqueue_job = AsyncMock(return_value=MagicMock(job_id="arq-1"))
    return pool


@pytest.mark.asyncio
async def test_does_not_enqueue_when_no_worker_is_alive():
    pool = _fake_pool(worker_alive=False)
    with patch.object(redis_queue, "get_redis_pool", AsyncMock(return_value=pool)):
        assert await redis_queue.enqueue_merge_job("job-1") is False
    pool.enqueue_job.assert_not_called()  # caller falls back to in-process
    pool.exists.assert_awaited_with(redis_queue.WORKER_HEALTH_KEY)


@pytest.mark.asyncio
async def test_enqueues_when_worker_heartbeat_is_fresh():
    pool = _fake_pool(worker_alive=True)
    with patch.object(redis_queue, "get_redis_pool", AsyncMock(return_value=pool)):
        assert await redis_queue.enqueue_merge_job("job-1") is True
    pool.enqueue_job.assert_awaited_once()


def test_health_key_matches_what_the_arq_worker_writes():
    from arq.worker import Worker
    from backend.workers.merge_worker import WorkerSettings

    worker = Worker(functions=WorkerSettings.functions, redis_pool=MagicMock(),
                    health_check_interval=WorkerSettings.health_check_interval)
    assert worker.health_check_key == redis_queue.WORKER_HEALTH_KEY
    # Short interval so a dead worker stops looking alive within about a minute.
    assert worker.health_check_interval <= 120


# 2. Merged video failed on Windows: with stdout redirected (service / log file)
#    Python used cp1252, and print("... → ...") inside semantic selection raised
#    UnicodeEncodeError, failing the whole video output.

def test_backend_processes_survive_non_ascii_logs_when_stdout_is_redirected(tmp_path):
    import os
    import subprocess
    import sys

    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONIOENCODING", "PYTHONUTF8")}
    code = "import backend; print('Selected 3 segments \u2192 timeline'); print('\u274c cache miss')"
    out_file = tmp_path / "out.log"
    with open(out_file, "wb") as out:  # a real file, like a service log redirect
        result = subprocess.run([sys.executable, "-c", code], stdout=out, stderr=subprocess.PIPE,
                                env=env, cwd=os.getcwd(), timeout=60)
    assert result.returncode == 0, result.stderr.decode(errors="replace")
    assert "→ timeline" in out_file.read_text(encoding="utf-8")


# 3. AI summary invented people: BART-large-CNN wrapped real transcript content
#    in fake news bylines that appear 0 times in either source talk.

SOURCE = (
    "So in college, I was a government major. The Instant Gratification Monkey "
    "has no memory of the past, no knowledge of the future, and he only cares "
    "about two things: easy and fun. Then the Panic Monster shows up. "
    "I'm a researcher. People who have a strong sense of worthiness believe they "
    "are worthy. When we work from a place that says I'm enough, we stop "
    "screaming and start listening. Brene Brown studies vulnerability."
)

REAL_BART_OUTPUT = (
    "Bob Greene says the Monkey has no memory of the past, no knowledge of the "
    "future and only cares about two things: easy and fun. CNN's John Sutter says "
    "people who have a strong sense of worthiness are more likely to struggle for it. "
    'The author of a new book on the subject of a book called "The Power of the Heart" '
    "She says she found that people who shared vulnerability had courage to be imperfect. "
    'When we work from a place, I believe, that says, "I\'m enough" then we stop '
    "screaming and start listening, we're kinder and gentler to the people around us."
)


def test_sentences_with_invented_names_are_dropped():
    from backend.services.grounding_check import drop_sentences_with_unsupported_names

    kept, dropped = drop_sentences_with_unsupported_names(REAL_BART_OUTPUT, SOURCE)
    dropped_names = " ".join(" ".join(names) for _, names in dropped)
    for invented in ("Bob Greene", "CNN", "John Sutter", "Power of the Heart"):
        assert invented in dropped_names
        assert invented not in kept
    assert "I'm enough" in kept  # the grounded sentence survives


def test_names_that_are_in_the_source_are_kept():
    from backend.services.grounding_check import drop_sentences_with_unsupported_names

    summary = ("The Instant Gratification Monkey only cares about easy and fun. "
               "Then the Panic Monster shows up. Brené Brown studies vulnerability. "
               "When we feel worthy, we start listening.")
    kept, dropped = drop_sentences_with_unsupported_names(summary, SOURCE)
    assert dropped == []  # accents folded: Brené == Brene
    assert kept == summary


def test_summarizer_applies_the_name_check_to_each_chunk():
    from backend.services import summarization_service as ss

    service = ss.SummarizationService.__new__(ss.SummarizationService)
    fake_pipe = lambda text, **kw: [{"summary_text": REAL_BART_OUTPUT}]
    from backend.services.duration_profiles import get_profile, get_summarization_config
    config = get_summarization_config(get_profile(5))  # the real 5-minute config
    service._ensure_complete_sentences = lambda s: s
    with patch.object(ss, "_get_pipeline", return_value=fake_pipe), \
         patch.object(ss, "_count_tokens", return_value=300), \
         patch.object(ss, "check_grounding", return_value=MagicMock(is_grounded=True, reasons=[])), \
         patch.object(ss, "_looks_degenerate", return_value=""):
        out = service._summarize_chunk(SOURCE * 3, 60, config)
    assert "Bob Greene" not in out and "CNN" not in out
    assert "I'm enough" in out


# 4. Cold start loaded the embedding model twice: one network-checked load that
#    was immediately thrown away, then the local-cache load (2.2 s of 3.5 s wasted).

def test_embedding_model_is_constructed_once_on_cold_start():
    import sys
    import types
    from backend.services import fusion_engine

    calls = []
    fake_module = types.SimpleNamespace(
        SentenceTransformer=lambda name, **kw: calls.append(kw) or object())
    with patch.dict(sys.modules, {"sentence_transformers": fake_module}), \
         patch.object(fusion_engine, "_sentence_transformer", None):
        model = fusion_engine.get_sentence_transformer()
    assert model is not None
    assert len(calls) == 1, calls
    assert calls[0].get("local_files_only") is True  # cached copy first, no network
