"""The wait shown for a new summary comes from finished jobs of the same length.

Before, every job was told "30 s per video + 60 s" (90 s for one video) while
30-min summaries took 7-11 minutes.
"""
import asyncio

from backend.services.job_eta import typical_range, typical_seconds_range


def test_the_middle_half_of_past_jobs_is_the_range():
    # The five 30-min jobs of 2026-12-06 (seconds).
    assert typical_range([421, 523, 531, 684, 640]) == [523, 640]


def test_too_few_jobs_give_no_range():
    assert typical_range([421, 523]) is None
    assert typical_range([]) is None


class _Cursor:
    def __init__(self, rows):
        self.rows = rows
    def sort(self, *a):
        return self
    def limit(self, n):
        self.rows = self.rows[:n]
        return self
    async def to_list(self, length):
        return self.rows[:length]


class _Jobs:
    def __init__(self, rows):
        self.rows, self.query = rows, None
    def find(self, query, projection):
        self.query = query
        return _Cursor([r for r in self.rows if r["target_duration_minutes"] == query["target_duration_minutes"]])


def test_only_jobs_of_the_same_length_count():
    jobs = _Jobs([{"target_duration_minutes": 30, "elapsed_seconds": s} for s in (421, 523, 531, 684, 640)]
                 + [{"target_duration_minutes": 5, "elapsed_seconds": s} for s in (30, 60, 90, 120, 150)])
    assert asyncio.run(typical_seconds_range(jobs, 30)) == [523, 640]
    assert jobs.query["status"] == "completed"
    assert asyncio.run(typical_seconds_range(jobs, 15)) is None
