"""
Redis Queue Manager for VidFusion using ARQ.

Provides connection pooling, enqueueing, and health checks for background AI/merge jobs.
"""
import logging
from typing import Optional
from arq import create_pool
from arq.connections import ArqRedis, RedisSettings
from arq.constants import default_queue_name, health_check_key_suffix
from .config import get_settings

logger = logging.getLogger("redis_queue")
settings = get_settings()

_redis_pool: Optional[ArqRedis] = None

# The ARQ worker rewrites this key every WORKER_HEALTH_CHECK_SECONDS with a TTL
# of that interval + 1 s, so it disappears about a minute after a worker dies.
# (ARQ's default interval is 3600 s, which would hide a dead worker for an hour.)
WORKER_HEALTH_CHECK_SECONDS = 60
WORKER_HEALTH_KEY = default_queue_name + health_check_key_suffix


async def worker_is_alive(pool: ArqRedis) -> bool:
    """True when an ARQ worker has reported health within the last interval."""
    try:
        return bool(await pool.exists(WORKER_HEALTH_KEY))
    except Exception as exc:
        logger.warning("Could not read ARQ worker health key: %s", exc)
        return False


def get_redis_settings() -> RedisSettings:
    """Return ARQ RedisSettings based on application configuration."""
    return RedisSettings(
        host=settings.REDIS_HOST,
        port=settings.REDIS_PORT,
        database=settings.REDIS_DB,
        password=settings.REDIS_PASSWORD or None,
    )


async def init_redis_pool() -> Optional[ArqRedis]:
    """Initialize the shared ARQ Redis connection pool."""
    global _redis_pool
    if not settings.REDIS_QUEUE_ENABLED:
        logger.info("Redis queue is disabled by configuration (REDIS_QUEUE_ENABLED=False).")
        return None

    try:
        redis_settings = get_redis_settings()
        _redis_pool = await create_pool(redis_settings)
        # Test ping
        await _redis_pool.ping()
        logger.info("Connected to Redis Queue at %s:%s (db=%s)", settings.REDIS_HOST, settings.REDIS_PORT, settings.REDIS_DB)
        return _redis_pool
    except Exception as exc:
        logger.warning("Could not initialize Redis Queue pool: %s. Background jobs will fallback to in-memory processing.", exc)
        _redis_pool = None
        return None


async def get_redis_pool() -> Optional[ArqRedis]:
    """Get the active Redis connection pool, reconnecting if needed."""
    global _redis_pool
    if _redis_pool is None and settings.REDIS_QUEUE_ENABLED:
        return await init_redis_pool()
    return _redis_pool


async def close_redis_pool() -> None:
    """Safely close the Redis connection pool."""
    global _redis_pool
    if _redis_pool is not None:
        try:
            await _redis_pool.aclose()
            logger.info("Redis Queue pool closed gracefully.")
        except Exception as exc:
            logger.warning("Error closing Redis pool: %s", exc)
        finally:
            _redis_pool = None


async def enqueue_merge_job(job_id: str) -> bool:
    """
    Enqueue a merge job into the ARQ Redis worker queue.
    Returns True if successfully enqueued, False otherwise.
    """
    pool = await get_redis_pool()
    if pool is None:
        return False

    # Redis being reachable is not enough: with no ARQ worker consuming the
    # queue, the job would sit at "pending" forever. Only enqueue when a worker
    # has written its health-check key recently; otherwise let the caller run
    # the job in-process (same fallback as when Redis is down).
    if not await worker_is_alive(pool):
        logger.warning(
            "No live ARQ worker (missing %s); running job %s in-process instead of queueing it.",
            WORKER_HEALTH_KEY, job_id,
        )
        return False

    try:
        # Pass _job_id to ensure idempotency (no duplicate execution of same job_id)
        # Same bound job_recovery uses to decide a pending queued job is gone.
        from ..services.job_recovery import ARQ_QUEUE_WAIT_LIMIT_SECONDS
        job = await pool.enqueue_job("run_merge_job", job_id, _job_id=job_id,
                                     _expires=ARQ_QUEUE_WAIT_LIMIT_SECONDS)
        if job:
            logger.info("Job %s successfully enqueued to Redis (arq_id=%s)", job_id, job.job_id)
            return True
        else:
            logger.warning("Job %s was already enqueued in Redis queue.", job_id)
            return True
    except Exception as exc:
        logger.error("Failed to enqueue job %s to Redis queue: %s", job_id, exc)
        return False

