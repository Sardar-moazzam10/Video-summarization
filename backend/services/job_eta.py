"""How long a summary usually takes, from the jobs this deployment has finished.

The time depends on things unknown at creation (whether transcripts are cached,
whether Whisper must run, how busy the worker is): in one week a 5-minute
summary of the same 14-minute video took 30 s to 8 min. So this reports the
middle half of recent same-length jobs as a range, not a single prediction.
"""
from typing import List, Optional

# Recent jobs reflect the current hardware and load; older ones may not.
RECENT_JOBS = 50
# Fewer finished jobs than this give a range too unreliable to show.
MIN_SAMPLES = 5


def typical_range(elapsed_seconds: List[float]) -> Optional[List[int]]:
    """[25th, 75th] percentile in seconds, or None when there are too few jobs."""
    values = sorted(float(v) for v in elapsed_seconds if v and v > 0)
    if len(values) < MIN_SAMPLES:
        return None

    def percentile(p: float) -> float:
        k = (len(values) - 1) * p
        lo = int(k)
        hi = min(lo + 1, len(values) - 1)
        return values[lo] + (values[hi] - values[lo]) * (k - lo)

    return [round(percentile(0.25)), round(percentile(0.75))]


async def typical_seconds_range(jobs_collection, target_minutes: int) -> Optional[List[int]]:
    """Range for a new job of this length, from recent completed jobs of the same length."""
    cursor = (
        jobs_collection.find(
            {"status": "completed", "target_duration_minutes": target_minutes,
             "elapsed_seconds": {"$gt": 0}},
            {"elapsed_seconds": 1},
        )
        .sort("completed_at", -1)
        .limit(RECENT_JOBS)
    )
    rows = await cursor.to_list(length=RECENT_JOBS)
    return typical_range([row.get("elapsed_seconds") for row in rows])
