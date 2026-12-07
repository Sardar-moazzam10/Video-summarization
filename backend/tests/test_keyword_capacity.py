"""Keyword capacity: how much material exists, and which lengths it can fill."""
from types import SimpleNamespace

import numpy as np

from backend.api.merge import (
    _clean_keywords,
    _keyword_capacity_error,
    _keyword_capacity_payload,
    _keyword_evidence_matches,
)
from backend.services.keyword_capacity import (
    keyword_scores,
    lengths_keyword_can_fill,
    measure_keyword_capacity,
)

LENGTHS = [5, 10, 15, 20, 30]


def _segment(video_id, start, end, text):
    return SimpleNamespace(video_id=video_id, start_time=start, end_time=end, text=text)


def test_counts_seconds_with_literal_or_strong_semantic_evidence():
    segments = [
        _segment("a", 0, 60, "The brain adapts."),          # literal
        _segment("a", 60, 100, "Neurons rewire with use."),  # semantic only
        _segment("b", 0, 50, "A recipe for bread."),         # neither
    ]
    scores = np.array([[0.40], [0.70], [0.30]])
    capacity = measure_keyword_capacity(segments, ["brain"], scores, _keyword_evidence_matches)

    assert capacity["seconds"] == 100.0
    assert capacity["per_keyword"] == {"brain": 100.0}
    assert capacity["per_video"] == {"a": 100.0}
    assert capacity["matched_indices"] == [0, 1]


def test_a_segment_matching_two_keywords_is_counted_once_in_the_total():
    segments = [_segment("a", 0, 30, "brain and memory"), _segment("a", 30, 50, "memory only")]
    scores = np.zeros((2, 2))
    capacity = measure_keyword_capacity(segments, ["brain", "memory"], scores, _keyword_evidence_matches)

    assert capacity["seconds"] == 50.0
    assert capacity["per_keyword"] == {"brain": 30.0, "memory": 50.0}


def test_keyword_scores_are_cosine_similarities():
    scores = keyword_scores(np.array([[2.0, 0.0], [0.0, 3.0]]), np.array([[5.0, 0.0]]))
    assert scores.shape == (2, 1)
    assert np.allclose(scores[:, 0], [1.0, 0.0])


def test_only_lengths_the_material_can_fill_are_offered():
    assert lengths_keyword_can_fill(457, LENGTHS) == [5]
    assert lengths_keyword_can_fill(1100, LENGTHS) == [5, 10, 15, 20]
    assert lengths_keyword_can_fill(2000, LENGTHS) == LENGTHS


def test_shortest_length_stays_available_for_a_few_minutes_of_material():
    assert lengths_keyword_can_fill(259, LENGTHS) == [5]
    assert lengths_keyword_can_fill(119, LENGTHS) == []
    assert lengths_keyword_can_fill(0, LENGTHS) == []


def test_unknown_capacity_allows_every_length_and_claims_nothing():
    payload = _keyword_capacity_payload(["brain"], None)
    assert payload["status"] == "unknown"
    assert payload["allowed_durations"] == LENGTHS
    assert payload["keywords"] == [{"keyword": "brain", "seconds": None, "found": None}]


def test_payload_reports_each_keyword_as_found_or_not():
    capacity = {"seconds": 700.0, "per_keyword": {"brain": 700.0, "quark": 0.0}}
    payload = _keyword_capacity_payload(["brain", "quark"], capacity)
    assert payload["status"] == "measured"
    assert payload["allowed_durations"] == [5, 10]
    assert [(k["keyword"], k["found"]) for k in payload["keywords"]] == [("brain", True), ("quark", False)]


def test_error_messages_are_plain_language_for_each_case():
    found = _keyword_capacity_payload(["brain"], {"seconds": 457.0, "per_keyword": {"brain": 457.0}})
    error = _keyword_capacity_error(["brain"], found, 30)
    assert error["code"] == "KEYWORD_MATERIAL_TOO_SHORT"
    assert error["max_allowed_minutes"] == 5
    assert "5 minutes or less" in error["message"]

    missing = _keyword_capacity_payload(["quark"], {"seconds": 0.0, "per_keyword": {"quark": 0.0}})
    assert missing["status"] == "not_found"
    assert "do not talk about" in _keyword_capacity_error(["quark"], missing, 5)["message"]

    thin = _keyword_capacity_payload(["quark"], {"seconds": 40.0, "per_keyword": {"quark": 40.0}})
    assert thin["status"] == "too_little"
    assert "too little" in _keyword_capacity_error(["quark"], thin, 5)["message"]


def test_keywords_are_trimmed_and_deduplicated_ignoring_case():
    assert _clean_keywords([" Brain ", "brain", "", "Memory"]) == ["Brain", "Memory"]


# ---- create_merge_job enforcement ------------------------------------------
# MOCKED: Mongo, duration probing and the capacity measurement are stubbed, so this
# proves the endpoint refuses or accepts on the measured value, not the measurement.

import asyncio  # noqa: E402
import contextlib  # noqa: E402
from unittest.mock import AsyncMock, patch  # noqa: E402

from fastapi import HTTPException  # noqa: E402

from backend.api import merge as merge_api  # noqa: E402
from backend.models.job import MergeJobCreate  # noqa: E402


class _Jobs:
    def __init__(self):
        self.docs = []

    async def find_one(self, flt, projection=None):
        return None

    async def count_documents(self, flt):
        return 0

    async def insert_one(self, doc):
        self.docs.append(doc)

    async def update_one(self, flt, update, upsert=False):
        return None


def _create(measure, minutes, **request_fields):
    async def run():
        jobs = _Jobs()
        request = MergeJobCreate(video_ids=["aaaaaaaaaaa"], target_duration_minutes=minutes, **request_fields)
        background = type("BG", (), {"add_task": lambda *a, **k: None})()
        with contextlib.ExitStack() as stack:
            for p in (
                patch.object(merge_api, "get_jobs_collection", AsyncMock(return_value=jobs)),
                patch.object(merge_api, "create_shadow_job_decisions", AsyncMock(return_value=[])),
                patch.object(merge_api, "append_event", AsyncMock()),
                patch.object(merge_api, "get_durations", lambda ids_: {i: 3600.0 for i in ids_}),
                patch.object(merge_api, "_measure_keyword_capacity", measure),
                patch("backend.core.redis_queue.enqueue_merge_job", AsyncMock(return_value=False)),
            ):
                stack.enter_context(p)
            try:
                await merge_api.create_merge_job(request, background, {"sub": "u1", "role": "user"})
            except HTTPException as exc:
                return jobs, exc
        return jobs, None

    return asyncio.run(run())


KEYWORD_REQUEST = {"summary_scope": "keyword", "summary_query": "brain", "selected_keywords": ["brain"]}


def test_keyword_job_longer_than_the_keyword_material_is_refused_before_it_exists():
    measure = AsyncMock(return_value={"seconds": 457.0, "per_keyword": {"brain": 457.0}})
    jobs, error = _create(measure, 30, **KEYWORD_REQUEST)

    assert error is not None and error.status_code == 422
    assert error.detail["code"] == "KEYWORD_MATERIAL_TOO_SHORT"
    assert error.detail["allowed_durations"] == [5]
    assert jobs.docs == []


def test_keyword_job_within_the_keyword_material_is_created():
    measure = AsyncMock(return_value={"seconds": 457.0, "per_keyword": {"brain": 457.0}})
    jobs, error = _create(measure, 5, **KEYWORD_REQUEST)

    assert error is None
    assert len(jobs.docs) == 1


def test_keyword_job_is_created_when_the_material_cannot_be_measured_yet():
    jobs, error = _create(AsyncMock(return_value=None), 30, **KEYWORD_REQUEST)

    assert error is None
    assert len(jobs.docs) == 1


def test_title_job_is_never_measured_against_keywords():
    measure = AsyncMock(return_value={"seconds": 0.0, "per_keyword": {}})
    jobs, error = _create(measure, 30)

    assert error is None
    assert len(jobs.docs) == 1
    measure.assert_not_awaited()


def test_creating_a_keyword_job_does_not_wait_for_a_slow_measurement():
    async def slow(_ids, _keywords):
        await asyncio.sleep(30)
        return {"seconds": 0.0, "per_keyword": {"brain": 0.0}}

    with patch.object(merge_api, "KEYWORD_CAPACITY_CREATE_WAIT", 0.05):
        jobs, error = _create(slow, 30, **KEYWORD_REQUEST)

    assert error is None
    assert len(jobs.docs) == 1
