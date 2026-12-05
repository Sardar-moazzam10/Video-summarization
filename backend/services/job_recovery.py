"""Deterministic recovery for process-local merge workers."""
import asyncio
import logging
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from ..models.job import JobStatus

logger = logging.getLogger(__name__)

NON_TERMINAL = [
    JobStatus.PENDING.value, JobStatus.TRANSCRIBING.value,
    JobStatus.ANALYZING.value, JobStatus.FUSING.value,
    JobStatus.SUMMARIZING.value, JobStatus.ENRICHING.value,
    JobStatus.GENERATING_VOICE.value, JobStatus.GENERATING_VIDEO.value,
    JobStatus.VIDEO_READY.value,
]

# Merge jobs dispatched to the ARQ worker are owned by that worker, not by the
# API process, so an API restart must not fail them. ARQ hard-kills any job
# after ARQ_JOB_TIMEOUT_SECONDS; a heartbeat older than that (plus margin)
# therefore means the worker is gone and the job can safely be failed.
ARQ_EXECUTION_MODE = "arq_worker"
ARQ_JOB_TIMEOUT_SECONDS = 1800
ARQ_ORPHAN_AFTER_SECONDS = ARQ_JOB_TIMEOUT_SECONDS + 300

# A queued job is "pending" with no heartbeat and an updated_at that does not
# move, so neither says whether it is still alive; the queue does. ARQ is told
# to drop a job not started within this time (enqueue_merge_job), and the same
# bound decides when a pending queued job is gone. 10 users x 3 active jobs x
# 30 min / 2 worker slots is 7.5 h, the worst backlog the launch setup allows.
ARQ_QUEUE_WAIT_LIMIT_SECONDS = 8 * 3600

# A running job's owner (ARQ worker or in-process task) stamps worker_heartbeat_at
# every HEARTBEAT_SECONDS for as long as it runs, independent of pipeline stages.
# A started job with no beat for STALLED_AFTER_SECONDS has lost its owner (crash,
# OOM kill, restart, or a terminal write that failed because Mongo was down) and
# is resolved by the periodic sweep instead of staying "in progress" forever.
HEARTBEAT_SECONDS = 30
STALLED_AFTER_SECONDS = 300
STALL_SWEEP_SECONDS = 60

_PENDING = JobStatus.PENDING.value


def _waiting_in_queue(now):
    """Queued and not yet started, within the time the queue still runs it."""
    return {"status": _PENDING, "merge_execution_mode": ARQ_EXECUTION_MODE,
            "worker_heartbeat_at": None,
            "created_at": {"$gte": now - timedelta(seconds=ARQ_QUEUE_WAIT_LIMIT_SECONDS)}}


def live_jobs_filter(user_id, now=None):
    """A user's jobs that something is still going to run."""
    now = now or datetime.utcnow()
    return {
        "user_id": user_id,
        "status": {"$in": NON_TERMINAL},
        "$or": [
            _waiting_in_queue(now),
            {"updated_at": {"$gte": now - timedelta(seconds=ARQ_ORPHAN_AFTER_SECONDS)}},
        ],
    }


async def recover_orphaned_jobs(jobs_collection) -> dict:
    """Resolve process-local workers without disturbing durable output workers.

    Jobs explicitly handed to the Mongo-backed output queue survive an API
    process restart.  Their worker leases are recovered separately by
    ``recover_expired_output_tasks`` and must never be converted to an error
    merely because the API process restarted.
    """
    now = datetime.utcnow()
    arq_cutoff = now - timedelta(seconds=ARQ_ORPHAN_AFTER_SECONDS)
    queue_cutoff = now - timedelta(seconds=ARQ_QUEUE_WAIT_LIMIT_SECONDS)
    # Process-local = not owned by durable output workers, and either not an
    # ARQ job or an ARQ job whose worker has provably exceeded its hard timeout,
    # or that the queue would no longer start.
    process_local_only = {
        "output_execution_mode": {"$ne": "durable_workers"},
        "$or": [
            {"merge_execution_mode": {"$ne": ARQ_EXECUTION_MODE}},
            {"worker_heartbeat_at": {"$lt": arq_cutoff}},
            {"worker_heartbeat_at": None, "status": {"$ne": _PENDING}, "updated_at": {"$lt": arq_cutoff}},
            {"worker_heartbeat_at": None, "status": _PENDING, "created_at": {"$lt": queue_cutoff}},
        ],
    }
    preserved, failed = await _resolve_unowned_jobs(
        jobs_collection, process_local_only, now,
        include_pending=True,
        stage_message="Processing was interrupted by a backend restart. This job can be retried.",
        error="WORKER_INTERRUPTED: backend restarted before a safe resumable checkpoint",
    )

    try:
        from .storage_hygiene import cleanup_temp_scratch, cleanup_download_scratch
        cleanup_temp_scratch()
        cleanup_download_scratch()
    except Exception as e:
        print(f"[WARN] Orphan disk artifact cleanup: {e}")

    return {"render_checkpoints_preserved": preserved, "recoverable_failures": failed}


async def _resolve_unowned_jobs(jobs_collection, scope, now, *, include_pending,
                                stage_message, error):
    """Move jobs nobody is running any more to a terminal, retryable state.

    A job past the rendered-video checkpoint keeps its video as partial
    success; any other non-terminal job becomes a recoverable error. Both
    updates are conditional on the job still being non-terminal, so running
    this repeatedly or from several processes is safe.
    """
    statuses = [s for s in NON_TERMINAL if s != JobStatus.VIDEO_READY.value]
    if not include_pending:
        statuses.remove(JobStatus.PENDING.value)
    preserved = await jobs_collection.update_many(
        {
            "status": JobStatus.VIDEO_READY.value,
            "video_path": {"$nin": [None, ""]},
            **scope,
        },
        {"$set": {
            "status": JobStatus.PARTIAL_SUCCESS.value,
            "progress_percent": 100,
            "stage_message": "Video recovered; summary worker was interrupted. Retry is available.",
            "warning": "The summary worker stopped after the rendered-video checkpoint; written summary may be incomplete.",
            "recovery_state": "render_checkpoint_preserved", "recoverable": True,
            "completed_at": now, "updated_at": now,
            "evaluation_state": "unavailable",
            "evaluation_error": "Written-summary worker was interrupted before evaluation.",
            "evaluation_updated_at": now,
        }},
    )
    failed = await jobs_collection.update_many(
        {"status": {"$in": statuses}, **scope},
        {"$set": {
            "status": JobStatus.ERROR.value,
            "stage_message": stage_message,
            "error": error,
            "recovery_state": "recoverable_failure", "recoverable": True,
            "completed_at": now, "updated_at": now,
            "evaluation_state": "unavailable",
            "evaluation_error": "Job did not reach a completed summary.",
            "evaluation_updated_at": now,
        }},
    )
    return preserved.modified_count, failed.modified_count


async def fail_stalled_jobs(jobs_collection, now=None) -> dict:
    """Resolve started jobs whose owner stopped beating, whatever ran them,
    and queued jobs the queue will no longer start.

    Other pending jobs are left alone: they are waiting their turn in the queue
    and have no owner beating yet.
    """
    now = now or datetime.utcnow()
    cutoff = now - timedelta(seconds=STALLED_AFTER_SECONDS)
    stalled = {
        "output_execution_mode": {"$ne": "durable_workers"},
        "$or": [
            {"worker_heartbeat_at": {"$lt": cutoff}},
            {"worker_heartbeat_at": None, "updated_at": {"$lt": cutoff}},
        ],
    }
    preserved, failed = await _resolve_unowned_jobs(
        jobs_collection, stalled, now,
        include_pending=False,
        stage_message="This summary stopped unexpectedly. You can try again.",
        error="WORKER_STALLED: no heartbeat from the job's worker",
    )
    expired = await jobs_collection.update_many(
        {"status": _PENDING, "merge_execution_mode": ARQ_EXECUTION_MODE, "worker_heartbeat_at": None,
         "created_at": {"$lt": now - timedelta(seconds=ARQ_QUEUE_WAIT_LIMIT_SECONDS)}},
        {"$set": {
            "status": JobStatus.ERROR.value,
            "stage_message": "This summary waited too long to start. Please try again.",
            "error": "QUEUE_WAIT_EXPIRED: not started within the queue wait limit",
            "recovery_state": "recoverable_failure", "recoverable": True,
            "completed_at": now, "updated_at": now,
            "evaluation_state": "unavailable",
            "evaluation_error": "Job did not reach a completed summary.",
            "evaluation_updated_at": now,
        }},
    )
    return {"render_checkpoints_preserved": preserved,
            "recoverable_failures": failed + expired.modified_count}


@asynccontextmanager
async def job_heartbeat(jobs_collection, job_id, every=HEARTBEAT_SECONDS):
    """Stamp worker_heartbeat_at while the wrapped job runs.

    Runs on the event loop, so it also stops if the loop is blocked for long;
    STALLED_AFTER_SECONDS leaves room for that.
    """
    async def beat():
        while True:
            try:
                await jobs_collection.update_one(
                    {"job_id": job_id, "status": {"$in": NON_TERMINAL}},
                    {"$set": {"worker_heartbeat_at": datetime.utcnow()}},
                )
            except Exception as exc:  # a missed beat is retried; a long outage ends in the sweep
                logger.warning("Heartbeat for job %s failed: %s", job_id, exc)
            await asyncio.sleep(every)

    task = asyncio.create_task(beat())
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass


def heartbeat_is_stale(value, *, now=None, stale_after_seconds=120):
    """Pure helper used by monitoring/tests; missing heartbeat is stale."""
    now = now or datetime.utcnow()
    if value is None:
        return True
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00")).replace(tzinfo=None)
        except ValueError:
            return True
    return now - value > timedelta(seconds=stale_after_seconds)


class JobLeaseLost(RuntimeError):
    """A newer run took over this job; the old run must stop without writing."""


class LeasedJobs:
    """The jobs collection as seen by one run of one job.

    Writes about that job only land while the run still holds the job
    (`run_id`), so a re-delivered or retried copy never interleaves its stages
    with an older one. Everything else passes through unchanged.
    """

    def __init__(self, collection, job_id, run_id):
        self._collection = collection
        self.job_id = job_id
        self.run_id = run_id

    def __getattr__(self, name):
        return getattr(self._collection, name)

    async def update_one(self, filter, update, *args, **kwargs):
        if filter.get("job_id") != self.job_id:
            return await self._collection.update_one(filter, update, *args, **kwargs)
        result = await self._collection.update_one({**filter, "run_id": self.run_id}, update, *args, **kwargs)
        if result.matched_count == 0:
            raise JobLeaseLost(f"job {self.job_id} is no longer owned by run {self.run_id}")
        return result


async def claim_job_run(jobs_collection, job_id):
    """Take ownership of a job that has not ended, or None if it already has.

    At-least-once delivery (ARQ retries, a stalled job re-queued) can hand the
    same job to several runs; the latest claim owns it.
    """
    import uuid

    run_id = uuid.uuid4().hex
    claimed = await jobs_collection.find_one_and_update(
        {"job_id": job_id, "status": {"$in": NON_TERMINAL}},
        {"$set": {"run_id": run_id}},
        projection={"_id": 1},
    )
    return LeasedJobs(jobs_collection, job_id, run_id) if claimed else None
