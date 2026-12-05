"""Regression tests for the pre-launch QA findings (#1, #3, #6, #18).

These are unit-level: they prove the individual defects are fixed, not that a
full summary job behaves correctly end to end.
"""
import shutil
import subprocess

import pytest
from pydantic import ValidationError

from backend.api.reel import RenderReelRequest
from backend.services.fusion_engine import FusionEngine, SourcedSentence
from backend.services.grounding_check import (
    drop_sentences_with_unsupported_names,
    unsupported_names,
)
from backend.services.reel_service import REEL_FILTER_COMPLEX


# ---- #1: invented speaker name at the start of a sentence -----------------

SOURCE = "the speaker says it is not spreading sunshine. Tim talked about rain."


@pytest.mark.parametrize("sentence", [
    "Cameron says it's not spreading sunshine.",
    "Cameron said it was not spreading sunshine.",
])
def test_sentence_initial_invented_speaker_is_flagged(sentence):
    assert unsupported_names(sentence, SOURCE) == ["Cameron"]


@pytest.mark.parametrize("sentence", [
    "Tim says it's not spreading sunshine.",          # name is in the source
    "She says it's not spreading sunshine.",          # pronoun
    "The speaker says it's not spreading sunshine.",  # generic subject
    "Learning is hard.",                              # ordinary sentence start
    "Overall, the talk is about rain.",
])
def test_legitimate_sentence_openers_are_not_flagged(sentence):
    assert unsupported_names(sentence, SOURCE) == []


def test_invented_speaker_sentence_is_dropped_but_neighbours_kept():
    text = "Tim talked about rain. Cameron says it's not spreading sunshine."
    kept, dropped = drop_sentences_with_unsupported_names(text, SOURCE)
    assert "Cameron" not in kept
    assert "Tim talked about rain." in kept
    assert len(dropped) == 1


# ---- #3: repeated sentence broke the narrative order check ----------------

def _sent(text, pos, vid="a"):
    return SourcedSentence(text=text, video_id=vid, manifest_position=pos)


@pytest.mark.parametrize("transitions", [True, False])
def test_repeated_sentence_across_videos_does_not_fail_narrative(transitions):
    engine = FusionEngine.__new__(FusionEngine)
    sentences = [_sent("Thank you.", 0), _sent("We build things.", 1), _sent("Thank you.", 2, "b")]
    narrative = engine._synthesize_selected_evidence(sentences, 100, False, transitions)
    assert narrative.count("Thank you.") == 2
    assert narrative.index("We build things.") < narrative.rindex("Thank you.")


# ---- #6: reel must be a true 9:16 (SAR 1:1) -------------------------------

@pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="ffmpeg not installed")
def test_reel_filter_outputs_square_pixels(tmp_path):
    src, out = tmp_path / "src.mp4", tmp_path / "reel.mp4"
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i",
         "testsrc=size=1280x720:rate=30:duration=1", "-pix_fmt", "yuv420p", str(src)],
        check=True, timeout=60,
    )
    subprocess.run(
        ["ffmpeg", "-loglevel", "error", "-y", "-i", str(src),
         "-filter_complex", REEL_FILTER_COMPLEX, "-map", "[v]",
         "-c:v", "libx264", "-pix_fmt", "yuv420p", str(out)],
        check=True, timeout=60,
    )
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries",
         "stream=width,height,sample_aspect_ratio,display_aspect_ratio", "-of", "csv=p=0", str(out)],
        check=True, capture_output=True, text=True, timeout=30,
    ).stdout.strip()
    width, height, sar, dar = probe.split(",")
    assert (width, height) == ("720", "1280")
    assert sar in ("1:1", "N/A")
    assert dar in ("9:16", "N/A")


# ---- #18: out-of-range reel index is rejected, not silently clip 0 --------

@pytest.mark.parametrize("idx", [-1, 4, 9])
def test_reel_request_rejects_out_of_range_index(idx):
    with pytest.raises(ValidationError):
        RenderReelRequest(candidate_idx=idx)


def test_reel_request_accepts_valid_index():
    assert RenderReelRequest(candidate_idx=3).candidate_idx == 3


# ---- #2: Whisper hallucinations on non-speech audio -----------------------
# Fixture values are the real whisper-base stats measured on the QA rain video
# (hallucinated) and a TED talk (speech). The gate itself is proven separately
# by re-running the production chunk path on the real audio.

from backend.services.transcript_service import _whisper_segment_is_speech  # noqa: E402


@pytest.mark.parametrize("segment", [
    {"no_speech_prob": 0.53, "avg_logprob": -5.92, "compression_ratio": 0.94},  # garbled words
    {"no_speech_prob": 0.57, "avg_logprob": -4.60, "compression_ratio": 1.15},
    {"no_speech_prob": 0.85, "avg_logprob": -0.81, "compression_ratio": 2.27},  # looped sentence
    {"no_speech_prob": 0.40, "avg_logprob": -0.30, "compression_ratio": 3.10},  # repetition loop
])
def test_hallucinated_whisper_segments_are_rejected(segment):
    assert _whisper_segment_is_speech(segment) is False


@pytest.mark.parametrize("segment", [
    {"no_speech_prob": 0.56, "avg_logprob": -0.20, "compression_ratio": 1.69},  # worst speech seen
    {"no_speech_prob": 0.00, "avg_logprob": -0.78, "compression_ratio": 1.87},
    {},  # missing fields must not drop real text
])
def test_real_speech_segments_are_kept(segment):
    assert _whisper_segment_is_speech(segment) is True


# ---- #9: duplicate submits and per-user active-job cap --------------------
# MOCKED: an in-memory jobs collection stands in for Mongo, so this proves the
# endpoint's orchestration (idempotency + cap + race), not Mongo query behaviour.

import asyncio  # noqa: E402
from datetime import datetime  # noqa: E402
from unittest.mock import AsyncMock, patch  # noqa: E402

from fastapi import HTTPException  # noqa: E402

from backend.api import merge as merge_api  # noqa: E402
from backend.models.job import MergeJobCreate  # noqa: E402


class _FakeJobs:
    """Just enough of a motor collection for create_merge_job."""

    def __init__(self):
        self.docs = []

    @staticmethod
    def _matches(doc, flt):
        for key, cond in flt.items():
            if key == "$or":
                if not any(_FakeJobs._matches(doc, branch) for branch in cond):
                    return False
                continue
            value = doc.get(key)
            if isinstance(cond, dict):
                if "$in" in cond and value not in cond["$in"]:
                    return False
                if "$gte" in cond and not (value is not None and value >= cond["$gte"]):
                    return False
            elif value != cond:
                return False
        return True

    async def find_one(self, flt, projection=None):
        await asyncio.sleep(0)  # yield, so an unlocked check-then-insert would race
        return next((d for d in self.docs if self._matches(d, flt)), None)

    async def count_documents(self, flt):
        await asyncio.sleep(0)
        return sum(1 for d in self.docs if self._matches(d, flt))

    async def insert_one(self, doc):
        await asyncio.sleep(0)
        self.docs.append(dict(doc))

    async def update_one(self, flt, update):
        for d in self.docs:
            if self._matches(d, flt):
                d.update(update.get("$set", {}))


import contextlib  # noqa: E402


@contextlib.contextmanager
def _patched_endpoint(jobs):
    """Patch once around a whole scenario: concurrent submits share these patches."""
    with contextlib.ExitStack() as stack:
        for p in (
            patch.object(merge_api, "get_jobs_collection", AsyncMock(return_value=jobs)),
            patch.object(merge_api, "create_shadow_job_decisions", AsyncMock(return_value=[])),
            patch.object(merge_api, "append_event", AsyncMock()),
            patch.object(merge_api, "get_durations", lambda ids_: {i: 3600.0 for i in ids_}),
            patch.object(merge_api, "get_job_status", AsyncMock(side_effect=lambda job_id, _u: {"job_id": job_id, "reused": True})),
            patch("backend.core.redis_queue.enqueue_merge_job", AsyncMock(return_value=False)),
        ):
            stack.enter_context(p)
        yield


async def _submit(jobs, ids, minutes=5, user="u1"):
    request = MergeJobCreate(video_ids=ids, target_duration_minutes=minutes)
    background = type("BG", (), {"add_task": lambda *a, **k: None})()
    return await merge_api.create_merge_job(request, background, {"sub": user, "role": "user"})


def test_three_simultaneous_identical_posts_create_one_job():
    async def run():
        jobs = _FakeJobs()
        with _patched_endpoint(jobs):
            results = await asyncio.gather(*[_submit(jobs, ["aaaaaaaaaaa"]) for _ in range(3)])
        return jobs, results

    jobs, results = asyncio.run(run())
    assert len(jobs.docs) == 1
    assert len({r.job_id if hasattr(r, "job_id") else r["job_id"] for r in results}) == 1


def test_active_job_cap_rejects_with_429_but_other_users_unaffected():
    async def run():
        jobs = _FakeJobs()
        cap = merge_api.settings.MAX_ACTIVE_JOBS_PER_USER
        with _patched_endpoint(jobs):
            for n in range(cap):  # different videos each time, so not duplicates
                await _submit(jobs, [f"vid{n:08d}"[:11]])
            with pytest.raises(HTTPException) as err:
                await _submit(jobs, ["zzzzzzzzzzz"])
            other = await _submit(jobs, ["zzzzzzzzzzz"], user="u2")
        return err.value, other, jobs

    err, other, jobs = asyncio.run(run())
    assert err.status_code == 429
    assert err.detail["code"] == "TOO_MANY_ACTIVE_JOBS"
    assert other.job_id


def test_dead_job_does_not_count_against_the_cap():
    async def run():
        jobs = _FakeJobs()
        cap = merge_api.settings.MAX_ACTIVE_JOBS_PER_USER
        with _patched_endpoint(jobs):
            for n in range(cap):
                await _submit(jobs, [f"vid{n:08d}"[:11]])
            for d in jobs.docs:  # nothing reported progress for hours
                d["updated_at"] = datetime(2020, 1, 1)
            return await _submit(jobs, ["zzzzzzzzzzz"])

    assert asyncio.run(run()).job_id


# ---- #4: in-process fallback must be concurrency-bounded ------------------

def test_in_process_jobs_never_exceed_the_slot_limit():
    running, peak = 0, 0

    async def fake_process(job_id, is_worker=False, retain_seconds=300):
        assert retain_seconds == 0, "retention sleep would hold the slot"
        nonlocal running, peak
        running += 1
        peak = max(peak, running)
        await asyncio.sleep(0.01)
        running -= 1

    async def run():
        merge_api._inprocess_slots = None  # fresh semaphore bound to this loop
        jobs = _FakeJobs()
        with patch.object(merge_api, "process_merge_job", fake_process), \
             patch.object(merge_api, "get_jobs_collection", AsyncMock(return_value=jobs)):
            await asyncio.gather(*[merge_api._run_in_process(f"job{n}") for n in range(6)])

    asyncio.run(run())
    assert peak == merge_api.settings.MAX_INPROCESS_MERGE_JOBS


# ---- #5 / #13: chat threshold, titles, refusal, suggestions ---------------
# MOCKED embedder: proves the endpoint wiring. The 0.57 threshold itself comes
# from scores measured with the real bge-base model on a real transcript.

import numpy as np  # noqa: E402

from backend.api import chat as chat_api  # noqa: E402


class _StubEmbedder:
    """Segments and query are fixed unit vectors with a chosen cosine to each other."""

    def __init__(self, cosines):
        self.cosines = cosines

    def encode(self, text, **_):
        if isinstance(text, str):
            return np.array([1.0, 0.0])
        return np.array([[c, float(np.sqrt(1 - c * c))] for c in self.cosines[: len(text)]])


def _job():
    return {
        "video_ids": ["abcdefghijk"],
        "highlight_segments": [
            {"video_id": "abcdefghijk", "start_time": 10.0, "end_time": 20.0,
             "text": "the monkey takes over and watches videos instead of working"},
        ],
        "rights_snapshot": {"sources": [{"source_id": "abcdefghijk", "title": "Inside the mind of a procrastinator", "creator": "TED"}]},
        "summary_text": "The talk explains procrastination and the panic monster.",
        "fusion_metadata": {"topics_found": ["procrastination", "royal ballet", "panic monster"]},
    }


async def _ask(cosine, question="anything"):
    chat_api._JOB_EMBEDDINGS_CACHE.clear()
    with patch.object(chat_api, "_get_owned_job", AsyncMock(return_value=_job())), \
         patch.object(chat_api, "get_sentence_transformer", lambda: _StubEmbedder([cosine])):
        return await chat_api.ask_job_question(
            "job1", chat_api.ChatQueryRequest(question=question), {"sub": "u1", "role": "user"})


def test_unrelated_question_just_above_old_threshold_is_not_found():
    # 0.54 is what "How do vaccines work?" scored against a real transcript; the old cutoff was 0.50.
    response = asyncio.run(_ask(0.54))
    assert response.found is False and response.citations == []
    assert response.confidence == "none"
    assert "think absolute honesty" not in response.answer
    assert response.answer == "I couldn't find anything in this video that answers that question."


def test_related_question_is_found_with_real_title():
    response = asyncio.run(_ask(0.72))
    assert response.found is True
    assert response.confidence == "high"
    assert response.citations[0].video_title == "Inside the mind of a procrastinator"


def test_refusal_never_embeds_a_topic_string():
    # The refusal takes no topic input at all, so a keyword-extracted label cannot leak into it.
    text = chat_api._synthesize_answer([], [])
    assert text == "I couldn't find anything in this video that answers that question."


def test_suggestions_only_use_topics_that_appear_in_the_summary():
    topics = chat_api._grounded_topics(_job(), _job()["fusion_metadata"]["topics_found"])
    assert topics == ["procrastination", "panic monster"]  # "royal ballet" is not in the summary


def test_embeddings_cache_is_bounded():
    chat_api._JOB_EMBEDDINGS_CACHE.clear()
    for n in range(chat_api._JOB_EMBEDDINGS_CACHE_MAX + 10):
        chat_api._cache_embeddings(f"j{n}", 1, None)
    assert len(chat_api._JOB_EMBEDDINGS_CACHE) == chat_api._JOB_EMBEDDINGS_CACHE_MAX
    assert "j0" not in chat_api._JOB_EMBEDDINGS_CACHE  # oldest evicted


# ---- #14: rate limiter exemptions and login bucket ------------------------

from fastapi.testclient import TestClient  # noqa: E402

from backend.main import app as _app, is_auth_rate_limited, rate_limit_store, request_counts_toward_rate_limit  # noqa: E402


@pytest.mark.parametrize("path, method, counted", [
    ("/api/v1/merge/abc123", "GET", False),                 # status polling stays free
    ("/api/v1/merge/abc123/result", "GET", False),
    ("/api/v1/merge/video-durations", "GET", True),         # yt-dlp probe
    ("/api/v1/merge/preflight", "GET", True),
    ("/api/v1/merge/preflight", "POST", True),              # was exempt; anonymous + expensive
    ("/api/v1/merge/abc123/retry-video", "POST", True),
    ("/api/v1/merge", "POST", True),
    ("/api/v1/merge/abc123", "OPTIONS", False),
    ("/api/v1/youtube/search", "GET", True),
])
def test_rate_limit_exemptions_are_limited_to_cheap_reads(path, method, counted):
    assert request_counts_toward_rate_limit(path, method) is counted


def test_login_is_its_own_stricter_bucket_and_does_not_share_the_general_one():
    rate_limit_store.clear()
    client = TestClient(_app)
    from backend.main import settings as main_settings
    statuses = [client.post("/api/v1/auth/login", json={"email": "a@b.c", "password": "x"}).status_code
                for _ in range(main_settings.AUTH_RATE_LIMIT_PER_MINUTE + 2)]
    assert statuses[-1] == 429 and 429 not in statuses[: main_settings.AUTH_RATE_LIMIT_PER_MINUTE]
    # ordinary traffic from the same IP is unaffected by the exhausted login bucket
    assert client.get("/docs").status_code != 429


def test_general_traffic_cannot_exhaust_the_login_bucket():
    rate_limit_store.clear()
    from backend.main import settings as main_settings
    rate_limit_store["testclient"] = [__import__("time").time()] * main_settings.RATE_LIMIT_PER_MINUTE
    client = TestClient(_app)
    assert client.get("/docs").status_code == 429  # general bucket full
    response = client.post("/api/v1/auth/login", json={"email": "a@b.c", "password": "x"})
    assert response.status_code != 429


def test_auth_paths_are_post_only():
    assert is_auth_rate_limited("/api/v1/auth/login", "POST")
    assert not is_auth_rate_limited("/api/v1/auth/login", "GET")
    assert not is_auth_rate_limited("/api/v1/auth/users", "POST")


# ---- #17: malformed video ids are rejected before any network probe -------

@pytest.mark.parametrize("bad", ["a,b,c", "abc", "dQw4w9WgXcQ,xxxxxxxxxxx", "not a video", "<script>"])
def test_malformed_video_id_is_422_without_probing(bad):
    from backend.core.security import get_current_user
    _app.dependency_overrides[get_current_user] = lambda: {"sub": "u1", "role": "user"}
    try:
        with patch("backend.api.merge.get_durations") as probe:
            response = TestClient(_app).post("/api/v1/merge", json={"video_ids": [bad]})
    finally:
        _app.dependency_overrides.pop(get_current_user, None)
    assert response.status_code == 422
    probe.assert_not_called()


# ---- #11: chapter titles must not be mangled by str.title() ---------------

from backend.services.content_intelligence import title_case  # noqa: E402


@pytest.mark.parametrize("raw, expected", [
    ("don't stop believing", "Don't Stop Believing"),
    ("what's the plan", "What's The Plan"),
    ("writer-blogger guy", "Writer-Blogger Guy"),
    ("PANIC monster", "Panic Monster"),
    ("the speaker’s habit", "The Speaker’s Habit"),
    ("", ""),
])
def test_title_case_keeps_contractions_intact(raw, expected):
    assert title_case(raw) == expected


# ---- summary length: narrative cap must scale with the requested duration --

from backend.services.content_intelligence import refine_narrative_summary  # noqa: E402

_LONG_NARRATIVE = " ".join(
    f"The researcher discovered that student number {i} started the thesis late and explained the delay to everyone."
    for i in range(40)
)


def test_narrative_cap_defaults_to_eight_sentences():
    assert refine_narrative_summary(_LONG_NARRATIVE).count(".") == 8


@pytest.mark.parametrize("target_words, expected_sentences", [(150, 9), (450, 28), (600, 38)])
def test_narrative_cap_grows_with_target_length(target_words, expected_sentences):
    limit = max(8, round(target_words / 16))
    assert limit == expected_sentences
    assert refine_narrative_summary(_LONG_NARRATIVE, limit=limit).count(".") == min(limit, 40)


def test_narrative_filter_that_would_drop_most_of_the_summary_keeps_the_full_text():
    qualifying = [f"The researcher discovered that student number {i} started the thesis late and explained the delay." for i in range(6)]
    filler = [f"I think this idea about connection and courage number {i} matters a great deal to all of us." for i in range(18)]
    text = " ".join(qualifying + filler)
    assert refine_narrative_summary(text, limit=40) == text  # only ~25% would survive


def test_narrative_filter_still_trims_when_most_of_the_text_qualifies():
    qualifying = [f"The researcher discovered that student number {i} started the thesis late and explained the delay." for i in range(20)]
    filler = [f"I think this idea about connection and courage number {i} matters a great deal to all of us." for i in range(2)]
    out = refine_narrative_summary(" ".join(qualifying + filler), limit=40)
    assert "I think this idea" not in out and out.count(".") == 20


from backend.services.content_intelligence import chapter_label  # noqa: E402


@pytest.mark.parametrize("raw, expected", [
    ("vulnerability pushed pushed", "Vulnerability Pushed"),
    ("Pushed pushed away", "Pushed Away"),
    ("don't don't stop", "Don't Stop"),
    ("monkey's sneakiest trick", "Monkey's Sneakiest Trick"),
    ("very good very", "Very Good Very"),  # only adjacent repeats collapse
])
def test_chapter_label_collapses_adjacent_repeats_and_keeps_contractions(raw, expected):
    assert chapter_label(raw) == expected


# ---- chat corpus: full transcript first, highlight clips only as a fallback --

async def _ask_with_transcript(seg_map_or_exc, cosines):
    chat_api._JOB_EMBEDDINGS_CACHE.clear()
    fetch = AsyncMock(side_effect=seg_map_or_exc) if isinstance(seg_map_or_exc, Exception) else AsyncMock(return_value=({}, seg_map_or_exc))
    with patch.object(chat_api, "_get_owned_job", AsyncMock(return_value=_job())), \
         patch("backend.api.merge.fetch_transcripts_with_segments", fetch), \
         patch.object(chat_api, "get_sentence_transformer", lambda: _StubEmbedder(cosines)):
        return await chat_api.ask_job_question(
            "job1", chat_api.ChatQueryRequest(question="panic monster"), {"sub": "u1", "role": "user"})


def test_chat_answers_from_the_full_transcript_not_only_the_clips():
    full = {"abcdefghijk": [
        {"text": "the panic monster wakes up when the deadline gets close enough", "start": 300.0, "duration": 6.0},
    ]}
    response = asyncio.run(_ask_with_transcript(full, [0.72]))
    assert response.found is True
    assert response.citations[0].timestamp_seconds == 300.0  # from the transcript, not the 10s clip


@pytest.mark.parametrize("source", [RuntimeError("youtube down"), {}])
def test_chat_falls_back_to_highlight_clips_when_transcript_unavailable(source):
    response = asyncio.run(_ask_with_transcript(source, [0.72]))
    assert response.found is True
    assert response.citations[0].timestamp_seconds == 10.0  # the clip in _job()


# ---- result page: video titles exposed for the page heading ----------------

def test_source_titles_come_from_the_rights_snapshot():
    job = {"rights_snapshot": {"sources": [
        {"source_id": "abcdefghijk", "title": "Inside the Mind of a Master Procrastinator"},
        {"source_id": "zzzzzzzzzzz"},  # no title: skipped
    ]}}
    assert merge_api._source_titles(job) == {"abcdefghijk": "Inside the Mind of a Master Procrastinator"}
    assert merge_api._source_titles({}) == {}


# ---- quality scorecard must not stay "running" forever ---------------------

from datetime import timedelta  # noqa: E402


def test_failed_precompute_marks_the_scorecard_failed_not_running():
    jobs = _FakeJobs()
    jobs.docs.append({"job_id": "j1", "summary_text": "A real summary.", "evaluation_state": None})

    async def boom(*_a, **_k):
        raise MemoryError("not enough memory")

    with patch.object(merge_api, "_build_quality_report", boom):
        asyncio.run(merge_api.precompute_job_quality_scorecard("j1", jobs))
    assert jobs.docs[0]["evaluation_state"] == "failed"
    assert "not enough memory" in jobs.docs[0]["evaluation_error"]


def test_running_scorecard_counts_only_while_recent():
    now = datetime.utcnow()
    assert merge_api._scorecard_is_running({"evaluation_state": "running", "evaluation_updated_at": now}) is True
    stale = now - timedelta(seconds=merge_api.SCORECARD_RUNNING_STALE_SECONDS + 5)
    assert merge_api._scorecard_is_running({"evaluation_state": "running", "evaluation_updated_at": stale}) is False
    assert merge_api._scorecard_is_running({"evaluation_state": "failed", "evaluation_updated_at": now}) is False
    assert merge_api._scorecard_is_running({}) is False
