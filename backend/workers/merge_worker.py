"""
Dedicated ARQ Redis worker for VidFusion video summarization and merge jobs.

Run with:
    arq backend.workers.merge_worker.WorkerSettings
Or:
    python -m backend.workers.merge_worker
"""
import asyncio
import logging
import os
import sys

from ..core.config import get_settings
from ..core.database import get_database, close_database
from ..core.redis_queue import WORKER_HEALTH_CHECK_SECONDS, get_redis_settings
from ..services.job_recovery import ARQ_JOB_TIMEOUT_SECONDS, job_heartbeat

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] (MergeWorker) %(message)s",
)
logger = logging.getLogger("merge_worker")
# Encoding a 2-video transcript took 45 s idle, 99 s with a job running.
CHAT_SEARCH_PREP_TIMEOUT_SECONDS = 300
# Transcripts are fetched in the job's first stage; Whisper on a long video can take this long.
CHAT_SEARCH_TRANSCRIPT_WAIT_SECONDS = 900
settings = get_settings()


async def run_merge_job(ctx, job_id: str):
    """
    ARQ worker function to execute a video merge and summarization pipeline.
    """
    logger.info("Worker received merge job: %s", job_id)
    from ..api.merge import process_merge_job

    db = await get_database()
    # Chat search is prepared while the summary is made: done after it, a user who
    # opened chat right away still waited 47-71 s with four jobs running.
    chat_prep = asyncio.create_task(prepare_chat_search_for(job_id))
    try:
        async with job_heartbeat(db["jobs"], job_id):
            await process_merge_job(job_id, is_worker=True)
        logger.info("Worker completed merge job: %s", job_id)
    except Exception as exc:
        chat_prep.cancel()
        logger.error("Worker failed while processing job %s: %s", job_id, exc, exc_info=True)
        raise exc
    await chat_prep


async def _transcripts_cached(db, job_id: str) -> bool:
    """Wait until the job's transcripts are stored; False if the job ends first."""
    deadline = asyncio.get_running_loop().time() + CHAT_SEARCH_TRANSCRIPT_WAIT_SECONDS
    while asyncio.get_running_loop().time() < deadline:
        job = await db["jobs"].find_one({"job_id": job_id}, {"video_ids": 1, "status": 1})
        ids = (job or {}).get("video_ids") or []
        if ids and await db["transcripts"].count_documents({"video_id": {"$in": ids}}) >= len(set(ids)):
            return True
        if (job or {}).get("status") in ("completed", "partial_success", "error", "cancelled"):
            return False
        await asyncio.sleep(5)
    return False


async def prepare_chat_search_for(job_id: str):
    """Encode the job's transcript passages for chat ahead of the first question.
    Never raises: chat still works without it, the first question encodes them itself."""
    from ..api.chat import prepare_chat_search

    try:
        db = await get_database()
        if not await _transcripts_cached(db, job_id):
            logger.info("Chat search not prepared for job %s: transcripts were not stored", job_id)
            return
        count = await asyncio.wait_for(prepare_chat_search(job_id), CHAT_SEARCH_PREP_TIMEOUT_SECONDS)
        logger.info("Chat search ready for job %s (%d passages)", job_id, count)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        logger.error("Chat search preparation failed for job %s: %s", job_id, exc, exc_info=True)


async def startup(ctx):
    """
    Worker startup hook: Connects to MongoDB and pre-loads/warms ML models.
    """
    logger.info("Initializing Merge Worker database connection...")
    db = await get_database()
    logger.info("Database connection established for database: %s", db.name)

    # Optional model warm-up so the first queued job has zero cold-start delay
    try:
        from ..services.summarization_service import _get_pipeline
        _get_pipeline()
        logger.info("BART summarization model warmed up in worker process.")
    except Exception as exc:
        logger.warning("Could not pre-warm summarization model in worker: %s", exc)

    try:
        from ..services.fusion_engine import get_sentence_transformer
        get_sentence_transformer()
        logger.info("Sentence-BERT embedding model warmed up in worker process.")
        from ..services.semantic_segmenter import enable_segment_store
        enable_segment_store()
    except Exception as exc:
        logger.warning("Could not pre-warm embedding model in worker: %s", exc)

    from ..services.grounding_check import get_nli_model
    if get_nli_model() is not None:  # logs its own failure
        logger.info("NLI contradiction-check model warmed up in worker process.")

    logger.info("Merge Worker is ready and listening for jobs from Redis...")


async def shutdown(ctx):
    """
    Worker shutdown hook: Safely close database connections.
    """
    logger.info("Shutting down Merge Worker...")
    await close_database()
    logger.info("Merge Worker shutdown completed.")


class WorkerSettings:
    """
    ARQ worker configuration.
    """
    functions = [run_merge_job]
    redis_settings = get_redis_settings()
    max_jobs = 2          # Strict concurrency limit: max 2 simultaneous video pipelines to protect CPU/RAM
    job_timeout = ARQ_JOB_TIMEOUT_SECONDS   # 30 min; job_recovery relies on this bound
    keep_result = 3600   # Retain completed job status in Redis for 1 hour
    # The API only enqueues while this heartbeat key is fresh (redis_queue.worker_is_alive).
    health_check_interval = WORKER_HEALTH_CHECK_SECONDS
    on_startup = startup
    on_shutdown = shutdown


if __name__ == "__main__":
    from arq import run_worker
    run_worker(WorkerSettings)
