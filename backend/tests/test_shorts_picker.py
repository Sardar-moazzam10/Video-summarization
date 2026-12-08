"""Shorts picked straight from a video: the picker's limits, and who may see a set.

The picker tests use a made-up transcript and a stub embedder: they prove the limits
(length, whole sentences, no overlap, at most three, the speaker's own words), not that
the picks are the best moments of a real video. The API tests use a throwaway database
on the local Mongo and are skipped when it is not reachable. No network or rendering.
"""
import asyncio
import uuid
from datetime import datetime, timedelta
from unittest.mock import AsyncMock

import numpy as np
import pytest
import pytest_asyncio
from fastapi import HTTPException

from backend.api import reel as reel_api
from backend.services import shorts_picker
from backend.services.shorts_picker import MAX_MOMENTS, MAX_SECONDS, MIN_SECONDS, pick_moments

MONGO_URI = "mongodb://127.0.0.1:27017"
OWNER = {"sub": "owner-id", "username": "owner", "role": "user"}
OTHER = {"sub": "other-id", "username": "other", "role": "user"}
VIDEO = "abcdefghijk"

TOPICS = [
    ("pipeline", "A pipeline builds the code every time somebody pushes a change."),
    ("testing", "Unit tests check one small piece of the program at a time."),
    ("docker", "A container packs the program together with everything it needs."),
    ("deploy", "Deployment copies the finished build onto the live servers."),
]


class _Embedder:
    def encode(self, texts, **_):
        texts = [texts] if isinstance(texts, str) else list(texts)
        return np.array([[float(len(t) % 7), float(len(t) % 5), 1.0] for t in texts], dtype=np.float32)


def _transcript(minutes=6):
    entries, t = [], 0.0
    while t < minutes * 60:
        topic, line = TOPICS[int(t // 90) % len(TOPICS)]
        # One sentence per caption, so every sentence start is a caption start.
        entries.append({"text": f"{line[:-1]}, which is point {int(t)} about {topic}.", "start": t, "duration": 6.0})
        t += 6.0
    return entries


def test_moments_respect_every_limit():
    transcript = _transcript()
    moments = pick_moments(transcript, video_id=VIDEO, query="docker container", embedder=_Embedder())

    assert 1 <= len(moments) <= MAX_MOMENTS
    spoken = " ".join(e["text"] for e in transcript)
    starts = {e["start"] for e in transcript}
    for moment in moments:
        assert MIN_SECONDS <= moment["duration_seconds"] <= MAX_SECONDS
        assert moment["start_time"] in starts                      # begins on a sentence
        assert moment["text"] in spoken                            # the speaker's own words
        assert moment["title"].rstrip("…") in spoken               # and so is the title
        assert moment["id"] == f"m{int(moment['start_time'] * 1000)}x{int(round(moment['duration_seconds'] * 1000))}"
    spans = sorted((m["start_time"], m["start_time"] + m["duration_seconds"]) for m in moments)
    assert all(a_end < b_start for (_, a_end), (b_start, _) in zip(spans, spans[1:]))
    assert [m["index"] for m in moments] == list(range(len(moments)))


def test_the_search_words_decide_which_moment_comes_first():
    transcript = _transcript()
    docker = pick_moments(transcript, video_id=VIDEO, query="docker container", embedder=_Embedder())[0]
    tests = pick_moments(transcript, video_id=VIDEO, query="unit tests", embedder=_Embedder())[0]
    assert "container" in docker["text"] and docker["matches_search"]
    assert "Unit tests" in tests["text"]


def test_a_transcript_too_short_for_a_moment_gives_none():
    assert pick_moments([{"text": "Hello there.", "start": 0.0, "duration": 3.0}], embedder=_Embedder()) == []
    assert pick_moments([], embedder=_Embedder()) == []


def test_a_sign_off_is_not_picked_over_content():
    transcript = _transcript(4)
    end = transcript[-1]["start"] + 6.0
    for k in range(5):
        transcript.append({"text": "Thanks for watching, please subscribe and hit the bell.", "start": end + 6.0 * k, "duration": 6.0})
    for moment in pick_moments(transcript, video_id=VIDEO, embedder=_Embedder()):
        assert "subscribe" not in moment["text"]


@pytest_asyncio.fixture
async def db(tmp_path, monkeypatch):
    from motor.motor_asyncio import AsyncIOMotorClient

    client = AsyncIOMotorClient(MONGO_URI, serverSelectionTimeoutMS=2000)
    try:
        await client.admin.command("ping")
    except Exception:
        client.close()
        pytest.skip("local MongoDB not reachable")
    name = f"vidfusion_test_{uuid.uuid4().hex[:10]}"
    database = client[name]
    monkeypatch.setattr(reel_api, "get_database", AsyncMock(return_value=database))
    monkeypatch.setattr(reel_api, "_sets_indexed", False)
    monkeypatch.setattr(reel_api, "REELS_DIR", tmp_path)
    reel_api._PICKS.clear()
    yield database
    await client.drop_database(name)
    client.close()


def _found(**extra):
    moment = {
        "id": "m17000x25000", "index": 0, "title": "What CI stands for", "text": "CI stands for continuous integration.",
        "start_time": 17.0, "duration_seconds": 25.0, "video_id": VIDEO, "score": 0.8, "matches_search": True,
        "is_cc_by": False, "license_label": reel_api.STANDARD_LABEL, "safe_to_export": False,
    }
    return {"moments": [moment], "title": "A CI talk", **extra}


async def _settle():
    await asyncio.gather(*(task for _, task in list(reel_api._PICKS.values())), return_exceptions=True)


@pytest.mark.asyncio
async def test_a_set_is_picked_once_and_belongs_to_its_owner(db, monkeypatch):
    finder = AsyncMock(return_value=_found())
    monkeypatch.setattr(reel_api, "_find_moments", finder)
    request = reel_api.ShortsRequest(video_id=VIDEO, query="ci  cd")

    started = await reel_api.start_shorts(request, current_user=OWNER)
    assert started["status"] == "picking"
    await _settle()
    set_id = started["set_id"]

    ready = await reel_api.get_shorts(set_id, current_user=OWNER)
    assert (ready["status"], ready["moment_count"], ready["title"]) == ("ready", 1, "A CI talk")
    again = await reel_api.start_shorts(request, current_user=OWNER)
    assert again["status"] == "ready" and again["set_id"] == set_id
    assert finder.await_count == 1                                  # same video and search: not picked twice

    listed = await reel_api.get_candidates(set_id, current_user=OWNER)
    assert [c.id for c in listed.candidates] == ["m17000x25000"]

    for call in (reel_api.get_shorts(set_id, current_user=OTHER), reel_api.get_candidates(set_id, current_user=OTHER)):
        with pytest.raises(HTTPException) as denied:
            await call
        assert denied.value.status_code == 404
    with pytest.raises(HTTPException) as no_token:
        await reel_api.download_or_stream_reel(set_id, "m17000x25000_original", download=False, token=None, current_user=None)
    assert no_token.value.status_code == 401
    # Another user asking for the same video gets a set of their own.
    assert (await reel_api.start_shorts(request, current_user=OTHER))["set_id"] != set_id
    await _settle()


@pytest.mark.asyncio
async def test_a_failed_or_lost_pick_ends_with_a_plain_reason(db, monkeypatch):
    monkeypatch.setattr(reel_api, "_find_moments", AsyncMock(return_value={"failure": "no_captions"}))
    started = await reel_api.start_shorts(reel_api.ShortsRequest(video_id=VIDEO), current_user=OWNER)
    await _settle()
    failed = await reel_api.get_shorts(started["set_id"], current_user=OWNER)
    assert failed["status"] == "failed" and "read or hear" in failed["message"]
    assert (await reel_api.get_candidates(started["set_id"], current_user=OWNER)).candidates == []

    monkeypatch.setattr(reel_api, "_find_moments", AsyncMock(side_effect=RuntimeError("boom")))
    await reel_api.start_shorts(reel_api.ShortsRequest(video_id=VIDEO), current_user=OWNER)
    await _settle()
    crashed = await reel_api.get_shorts(started["set_id"], current_user=OWNER)
    assert crashed["status"] == "failed" and "boom" not in crashed["message"]

    # A pick that never finished (the server restarted) stops showing as running.
    await db["short_sets"].update_one(
        {"set_id": started["set_id"]},
        {"$set": {"status": "picking", "started_at": datetime.utcnow() - timedelta(minutes=10)}},
    )
    lost = await reel_api.get_shorts(started["set_id"], current_user=OWNER)
    assert lost["status"] == "failed" and "too long" in lost["message"]


@pytest.mark.asyncio
async def test_render_refuses_a_moment_that_changed_and_limits_parallel_picks(db, monkeypatch):
    monkeypatch.setattr(reel_api, "_find_moments", AsyncMock(return_value=_found()))
    started = await reel_api.start_shorts(reel_api.ShortsRequest(video_id=VIDEO), current_user=OWNER)
    await _settle()
    with pytest.raises(HTTPException) as changed:
        await reel_api.render_reel_endpoint(
            started["set_id"], reel_api.RenderReelRequest(candidate_idx=0, candidate_id="m1x2"), current_user=OWNER)
    assert changed.value.status_code == 409

    gate = asyncio.Event()

    async def slow(*_):
        await gate.wait()
        return _found()

    monkeypatch.setattr(reel_api, "_find_moments", slow)
    for video in ("aaaaaaaaaaa", "bbbbbbbbbbb")[:reel_api.MAX_PICKS_PER_USER]:
        await reel_api.start_shorts(reel_api.ShortsRequest(video_id=video), current_user=OWNER)
    with pytest.raises(HTTPException) as limited:
        await reel_api.start_shorts(reel_api.ShortsRequest(video_id="ccccccccccc"), current_user=OWNER)
    assert limited.value.status_code == 429
    gate.set()
    await _settle()


# --- looks (framing, captions) and background creation -----------------------------

def test_each_look_of_a_moment_gets_its_own_file_and_the_plain_look_keeps_the_old_name():
    from backend.services.reel_service import reel_id_for, video_filter

    assert reel_id_for("m1x2") == "m1x2_original"
    names = {reel_id_for("m1x2", f, p, c) for f, p, c in
             [("fit", 50, False), ("fit", 50, True), ("fill", 0, False), ("fill", 100, False), ("fill", 100, True)]}
    assert len(names) == 5 and all(reel_api._SAFE_ID.match(n) for n in names)

    assert "crop=720:1280:(iw-720)*0.25" in video_filter("fill", 25)
    assert "crop" not in video_filter("fit") and video_filter("fit").endswith("[v]")
    with_captions = video_filter("fill", 50, "cap_x.ass")
    assert with_captions.endswith("subtitles=cap_x.ass[v]") and with_captions.count("[v]") == 1


def test_captions_follow_the_speech_and_stay_inside_the_moment():
    from backend.services.reel_service import build_captions
    from backend.services.shorts_picker import captions_for

    raw = [
        {"text": "before the moment", "start": 0.0, "duration": 4.0},
        {"text": "one two three four five six", "start": 10.0, "duration": 6.0},   # overlaps the next line
        {"text": "[Music]", "start": 13.0, "duration": 1.0},
        {"text": "seven {eight}", "start": 14.0, "duration": 2.0},
        {"text": "after the moment", "start": 40.0, "duration": 3.0},
    ]
    lines = captions_for(raw, start=10.0, duration=20.0)
    assert lines == [
        {"start": 0.0, "end": 4.0, "text": "one two three four five six"},
        {"start": 4.0, "end": 6.0, "text": "seven {eight}"},
    ]
    events = [e for e in build_captions(lines, 20.0).splitlines() if e.startswith("Dialogue:")]
    assert [e.rsplit(",,", 1)[1] for e in events] == ["one two three four", "five six", "seven (eight)"]
    assert events[0].startswith("Dialogue: 0,0:00:00.00,0:00:02.67,") and events[1].split(",")[2] == "0:00:04.00"


def _rendered_by(job_id):
    async def render(job_id=job_id, job_data=None, candidate_idx=0, framing="fit", focus=50, captions=False, on_stage=None):
        await on_stage("fetching")
        await on_stage("rendering")
        candidate = job_data["short_moments"][candidate_idx]
        reel_id = reel_api.reel_id_for(candidate["id"], framing, focus, captions and bool(candidate.get("captions")))
        reel_api._reel_path(job_id, reel_id).write_bytes(b"video")
        return {"reel_id": reel_id, "job_id": job_id, "candidate": candidate, "audio_mode": "original",
                "voice_language": "original", "framing": framing, "focus": focus, "captions": captions,
                "duration_seconds": 25.0, "safe_to_export": False}
    return render


async def _renders_settle():
    await asyncio.gather(*(task for _, task in list(reel_api._RENDERS.values())), return_exceptions=True)


@pytest.mark.asyncio
async def test_a_short_is_made_in_the_background_once_per_look(db, monkeypatch):
    reel_api._RENDERS.clear()
    moment = {**_found()["moments"][0], "captions": [{"start": 0.0, "end": 2.0, "text": "CI stands for"}]}
    monkeypatch.setattr(reel_api, "_find_moments", AsyncMock(return_value={"moments": [moment], "title": "A CI talk"}))
    set_id = (await reel_api.start_shorts(reel_api.ShortsRequest(video_id=VIDEO), current_user=OWNER))["set_id"]
    await _settle()
    assert (await reel_api.get_candidates(set_id, current_user=OWNER)).candidates[0].has_captions

    service = reel_api.get_reel_service()
    render = AsyncMock(side_effect=_rendered_by(set_id))
    monkeypatch.setattr(service, "render_reel", render)
    ask = reel_api.RenderReelRequest(candidate_idx=0, candidate_id="m17000x25000", framing="fill", focus=75, captions=True)

    started = await reel_api.render_reel_endpoint(set_id, ask, current_user=OWNER)
    assert (started["status"], started["reel_id"]) == ("rendering", "m17000x25000_original_fill75_cc")
    assert "video_url" not in started
    await _renders_settle()

    ready = await reel_api.render_status(set_id, started["reel_id"], current_user=OWNER)
    assert ready["status"] == "ready" and ready["media_token"] and ready["source_title"] == "A CI talk"
    assert (ready["framing"], ready["focus"], ready["captions"], ready["candidate"]["id"]) == ("fill", 75, True, "m17000x25000")
    again = await reel_api.render_reel_endpoint(set_id, ask, current_user=OWNER)
    assert again["status"] == "ready" and render.await_count == 1          # same moment and look: not made twice

    plain = await reel_api.render_reel_endpoint(
        set_id, reel_api.RenderReelRequest(candidate_idx=0, framing="fit", focus=75), current_user=OWNER)
    assert plain["reel_id"] == "m17000x25000_original"                       # focus means nothing without fill
    await _renders_settle()
    assert {r["reel_id"] for r in (await reel_api.list_my_reels(current_user=OWNER))["reels"]} == {
        "m17000x25000_original", "m17000x25000_original_fill75_cc"}

    with pytest.raises(HTTPException) as denied:
        await reel_api.render_status(set_id, started["reel_id"], current_user=OTHER)
    assert denied.value.status_code == 404
    with pytest.raises(Exception):
        reel_api.RenderReelRequest(candidate_idx=0, focus=33)


@pytest.mark.asyncio
async def test_a_short_that_fails_or_is_lost_ends_as_failed_and_can_be_asked_for_again(db, monkeypatch):
    reel_api._RENDERS.clear()
    monkeypatch.setattr(reel_api, "_find_moments", AsyncMock(return_value=_found()))
    set_id = (await reel_api.start_shorts(reel_api.ShortsRequest(video_id=VIDEO), current_user=OWNER))["set_id"]
    await _settle()
    service = reel_api.get_reel_service()
    monkeypatch.setattr(service, "render_reel", AsyncMock(side_effect=RuntimeError("ffmpeg exploded")))
    ask = reel_api.RenderReelRequest(candidate_idx=0)

    started = await reel_api.render_reel_endpoint(set_id, ask, current_user=OWNER)
    await _renders_settle()
    failed = await reel_api.render_status(set_id, started["reel_id"], current_user=OWNER)
    assert failed["status"] == "failed" and "ffmpeg" not in failed["message"]
    assert (await reel_api.list_my_reels(current_user=OWNER))["reels"] == []

    # Lost to a restart: still "rendering" in the database, long past its time limit.
    await db["reels"].update_one({"job_id": set_id}, {"$set": {"status": "rendering", "started_at": datetime.utcnow() - timedelta(hours=1)}})
    assert (await reel_api.render_status(set_id, started["reel_id"], current_user=OWNER))["status"] == "failed"

    monkeypatch.setattr(service, "render_reel", AsyncMock(side_effect=_rendered_by(set_id)))
    # The stand-in render is instant, so on a busy machine it can finish before the answer is read.
    assert (await reel_api.render_reel_endpoint(set_id, ask, current_user=OWNER))["status"] in ("rendering", "ready")
    await _renders_settle()
    assert (await reel_api.render_status(set_id, started["reel_id"], current_user=OWNER))["status"] == "ready"


@pytest.mark.asyncio
async def test_one_user_cannot_have_more_than_two_shorts_being_made(db, monkeypatch):
    reel_api._RENDERS.clear()
    moments = [{**_found()["moments"][0], "id": f"m{k}000x25000", "index": k} for k in range(3)]
    monkeypatch.setattr(reel_api, "_find_moments", AsyncMock(return_value={"moments": moments, "title": "t"}))
    set_id = (await reel_api.start_shorts(reel_api.ShortsRequest(video_id=VIDEO), current_user=OWNER))["set_id"]
    await _settle()
    gate = asyncio.Event()
    finish = _rendered_by(set_id)

    async def slow(**kwargs):
        await gate.wait()
        return await finish(**kwargs)

    monkeypatch.setattr(reel_api.get_reel_service(), "render_reel", slow)
    for k in range(reel_api.MAX_RENDERS_PER_USER):
        await reel_api.render_reel_endpoint(set_id, reel_api.RenderReelRequest(candidate_idx=k), current_user=OWNER)
    with pytest.raises(HTTPException) as limited:
        await reel_api.render_reel_endpoint(set_id, reel_api.RenderReelRequest(candidate_idx=2), current_user=OWNER)
    assert limited.value.status_code == 429
    making = (await reel_api.list_my_reels(current_user=OWNER))["reels"]
    assert [r["status"] for r in making] == ["rendering", "rendering"]
    gate.set()
    await _renders_settle()


@pytest.mark.parametrize("method,path,counted", [
    ("GET", "/api/v1/reel/mine", False),
    ("GET", "/api/v1/reel/shorts", False),
    ("GET", "/api/v1/reel/shorts/sv0123", False),
    ("GET", "/api/v1/reel/sv0123/render/m1x2_original", False),
    ("POST", "/api/v1/reel/shorts", True),                 # starts a pick
    ("POST", "/api/v1/reel/sv0123/render", True),          # starts a short
    ("GET", "/api/v1/reel/sv0123/download/m1x2_original", True),
    ("GET", "/api/v1/reel/sv0123/candidates", True),
])
def test_status_checks_do_not_use_up_the_request_limit_but_starting_work_does(method, path, counted):
    from backend.main import request_counts_toward_rate_limit

    assert request_counts_toward_rate_limit(path, method) is counted


# --- sentences cut mid-line, and videos without captions ---------------------------

def _wrapped_captions():
    """Auto-captions as YouTube writes them now: punctuated, but each line breaks mid-sentence."""
    talk = []
    for k in range(40):
        talk.append(f"Idea number {k} is that a deployed engineer works directly with the customer every single day.")
        talk.append("That matters because the hard part is never the model, it is the messy systems around it.")
    words = " ".join(talk).split()
    lines, t = [], 0.0
    for i in range(0, len(words), 7):                       # 7 words a line, so lines rarely end a sentence
        lines.append({"text": " ".join(words[i:i + 7]), "start": t, "duration": 2.8})
        t += 2.8
    return lines, talk


def test_a_moment_starts_and_ends_on_a_sentence_even_when_caption_lines_do_not():
    from backend.services.shorts_picker import spoken_sentences

    lines, talk = _wrapped_captions()
    assert sum(1 for line in lines if line["text"].endswith(".")) < len(lines) / 4
    sentences = spoken_sentences(lines)
    assert [s.text for s in sentences[:2]] == talk[:2]
    assert all(a.end <= b.start + 1e-6 for a, b in zip(sentences, sentences[1:]))

    moments = pick_moments(lines, video_id=VIDEO, embedder=_Embedder())
    assert moments
    for moment in moments:
        assert moment["text"].startswith(("Idea number", "That matters"))      # never the middle of a sentence
        assert moment["text"].endswith(".")
        assert MIN_SECONDS <= moment["duration_seconds"] <= MAX_SECONDS


def test_a_moment_does_not_end_by_announcing_the_next_part():
    lines, _ = _wrapped_captions()
    end = lines[-1]["start"] + 2.8
    setup = ("That is why this role exists today. So now let's dive into the three buckets of skills. "
             "First is real software engineering.").split()
    for i in range(0, len(setup), 7):
        lines.append({"text": " ".join(setup[i:i + 7]), "start": end, "duration": 2.8})
        end += 2.8
    for moment in pick_moments(lines, video_id=VIDEO, embedder=_Embedder()):
        assert "let's dive into" not in moment["text"]


class _Transcripts:
    def __init__(self, transcript, parts=0):
        self.transcript, self.parts, self.asked = transcript, parts, None

    async def get_transcript(self, video_id, progress_cb=None, allow_whisper=True, fast_search=False):
        self.asked = allow_whisper
        for part in range(1, self.parts + 1):
            await progress_cb(f"{video_id}: Whisper chunk {part}/{self.parts} (0.0s..60.0s)")
        return {"transcript": self.transcript, "source": "whisper"} if self.transcript else None


@pytest.mark.asyncio
async def test_a_video_without_captions_is_listened_to_and_says_how_far_it_is(db, monkeypatch):
    from backend.services import media_probe, transcript_service

    lines, _ = _wrapped_captions()
    service = _Transcripts(lines, parts=3)
    monkeypatch.setattr(transcript_service, "get_transcript_service", AsyncMock(return_value=service))
    monkeypatch.setattr(reel_api, "_video_rights", AsyncMock(return_value={"title": "A talk", "is_cc": False}))
    monkeypatch.setattr(reel_api, "pick_moments", lambda *a, **k: pick_moments(*a, embedder=_Embedder(), **k))
    seen = []
    real_view = reel_api._set_view
    sets = await reel_api._short_sets()
    original = sets.update_one

    async def spy(query, update, *args, **kwargs):
        result = await original(query, update, *args, **kwargs)
        doc = await sets.find_one({"set_id": query["set_id"]}, {"_id": 0})
        if doc:
            seen.append((real_view(doc)["stage"], (real_view(doc)["listened"] or {}).get("done")))
        return result

    monkeypatch.setattr(type(sets), "update_one", lambda self, *a, **k: spy(*a, **k))
    started = await reel_api.start_shorts(reel_api.ShortsRequest(video_id=VIDEO), current_user=OWNER)
    await _settle()
    monkeypatch.undo()

    assert service.asked is True                                   # listening is allowed
    assert [s for s in seen if s[0] == "listening"] == [("listening", 0), ("listening", 1), ("listening", 2)]
    assert seen[-1][0] == "moments"


@pytest.mark.asyncio
@pytest.mark.parametrize("transcript,length,reason", [
    (None, 4000.0, "too long"),                                    # no captions and over the listening limit
    (None, 300.0, "couldn't read or hear"),                        # listening found nothing usable
    ([{"text": "la la", "start": 0.0, "duration": 90.0}], 300.0, "almost no speech"),
])
async def test_a_video_with_nothing_to_read_or_hear_fails_with_the_real_reason(db, monkeypatch, transcript, length, reason):
    from backend.services import media_probe, transcript_service

    monkeypatch.setattr(transcript_service, "get_transcript_service", AsyncMock(return_value=_Transcripts(transcript)))
    monkeypatch.setattr(media_probe, "get_video_duration_seconds", lambda *_: length)
    started = await reel_api.start_shorts(reel_api.ShortsRequest(video_id=VIDEO), current_user=OWNER)
    await _settle()
    failed = await reel_api.get_shorts(started["set_id"], current_user=OWNER)
    assert failed["status"] == "failed" and reason in failed["message"] and "{" not in failed["message"]


@pytest.mark.asyncio
async def test_moments_picked_by_an_older_picker_are_picked_again_when_the_set_is_opened(db, monkeypatch):
    finder = AsyncMock(return_value=_found())
    monkeypatch.setattr(reel_api, "_find_moments", finder)
    started = await reel_api.start_shorts(reel_api.ShortsRequest(video_id=VIDEO, query="ci cd"), current_user=OWNER)
    await _settle()
    set_id = started["set_id"]
    await db.short_sets.update_one({"set_id": set_id}, {"$set": {"picker_version": "moments-v1"}})

    opened = await reel_api.get_shorts(set_id, current_user=OWNER)
    assert opened["status"] == "picking" and opened["query"] == "ci cd"
    await _settle()
    assert finder.await_count == 2
    assert (await reel_api.get_shorts(set_id, current_user=OWNER))["status"] == "ready"
    assert finder.await_count == 2                                  # current picker: opened without picking again


# --- openings that lean on the unseen, and openings that only announce ------------------
# Worded after real picks that read badly (a forward-deployed-engineer explainer), on a
# made-up transcript. They prove the rules fire, not that real picks are the best ones.

def _spoken(sentences, per_line=7, seconds=2.8, start=0.0):
    words, lines, t = " ".join(sentences).split(), [], start
    for i in range(0, len(words), per_line):
        lines.append({"text": " ".join(words[i:i + per_line]), "start": t, "duration": seconds})
        t += seconds
    return lines


@pytest.mark.parametrize("sentence,leans", [
    ("Doesn't have to be an AI engineer necessarily.", True),          # the subject was in the sentence before
    ("And they can be data engineers as well, right?", True),          # "they" is nobody yet
    ("The first of which is a Kubernetes pod.", True),
    ("Whereas FDEs build for one customer at a time.", True),
    ("So what Microsoft will do is deploy a person at the bank.", False),  # "So" is only how people start talking
    ("And FDEs are hired by service companies as well.", False),
    ("Now, a pod is just a wrapper around your container.", False),
    ("AI engineers work inside the product company.", False),
])
def test_an_opening_is_judged_by_its_first_real_word_not_by_so_or_and(sentence, leans):
    assert shorts_picker._leans_back(sentence) is leans


def test_a_moment_does_not_open_on_a_sentence_with_its_subject_left_out():
    block = [
        "And they can be data engineers as well, right?",
        "Doesn't have to be an AI engineer necessarily.",
        "So an engineer who talks to the customer every day is much harder to replace.",
        "The deployed engineer sits with the customer and learns how the bank really works.",
        "The deployed engineer then builds the missing piece between the product and the bank.",
        "That is the reason many people want this engineer role today.",
    ]
    moments = pick_moments(_spoken(block * 8), video_id=VIDEO, embedder=_Embedder())
    assert moments
    for moment in moments:
        assert not moment["text"].startswith(("Doesn't", "And they"))
        assert not moment["title"].startswith(("Doesn't", "They can"))


def test_an_opening_that_only_announces_ranks_below_the_explanation_itself():
    announce = [
        "Using a very simple example, I will explain what a deployed engineer is.",
        "So let's take the example of a large bank and its software.",
        "The bank has a product that builds agents for loans.",
        "The loan process in any bank is quite complicated for the engineer.",
        "The bank has many teams and every team uses different software.",
    ]
    explain = [
        "A deployed engineer is an engineer who works at the site of the customer.",
        "The deployed engineer knows the product deeply and knows how the bank works.",
        "The engineer builds the first version, gets it approved and takes it to production.",
        "The engineer also carries what the bank needs back to the product team.",
        "That is why the deployed engineer is measured by whether the customer went live.",
    ]
    filler = ["The bank and the engineer meet again and again about the loan software."] * 6
    lines = _spoken(announce + filler + explain + filler + explain + filler)
    moments = pick_moments(lines, video_id=VIDEO, embedder=_Embedder())
    assert moments and not moments[0]["text"].startswith("Using a very simple example")
    opened = next((m for m in moments if m["text"].startswith("Using a very simple example")), None)
    if opened:
        assert "I will explain" not in opened["title"]             # the title is never the announcement


def test_a_spoken_tag_is_not_an_open_question_but_a_real_question_is():
    assert not shorts_picker._open_question("So let's say the bank is in Mumbai, right?")
    assert not shorts_picker._open_question("They can build a middle layer as well, okay?")
    assert shorts_picker._open_question("So how do you build the first two buckets of skills?")


def test_a_moment_does_not_stop_one_sentence_after_asking_a_question():
    talk = []
    for k in range(10):
        talk += [
            f"Skill number {k} for a deployed engineer is talking to the customer every day.",
            "The engineer learns the customer systems and builds what the customer is missing.",
            "Technical skill gets the engineer in the door and customer skill gets the offer.",
            "So how does an engineer build these customer skills?",
            "Because watching a video is not it, right?",
        ]
    for moment in pick_moments(_spoken(talk), video_id=VIDEO, embedder=_Embedder()):
        assert not moment["text"].endswith(("customer skills?", "is not it, right?"))
