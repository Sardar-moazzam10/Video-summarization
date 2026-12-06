"""
Unit and integration tests for the Video Chat & Q&A API.
"""
import pytest
from httpx import AsyncClient, ASGITransport
from unittest.mock import AsyncMock, patch, MagicMock
import numpy as np

from backend.main import app
from backend.core.security import get_current_user

OWNER = {"sub": "owner-user-id", "role": "user", "username": "owner"}


@pytest.fixture(autouse=True)
def as_job_owner():
    """Chat is private to the job owner; authenticate as that owner."""
    app.dependency_overrides[get_current_user] = lambda: OWNER
    yield
    app.dependency_overrides.pop(get_current_user, None)


@pytest.fixture(autouse=True)
def no_real_database():
    """Stored chat vectors go to an in-memory collection, never a real Mongo."""
    from backend.tests.test_chat_vectors import FakeCollection
    collection = FakeCollection()
    with patch("backend.core.database.get_database", AsyncMock(return_value={"chat_passage_vectors": collection})):
        yield collection


def _jobs_returning(job):
    """Patch only the jobs lookup, so the real ownership check still runs."""
    collection = MagicMock()
    collection.find_one = AsyncMock(return_value=job)
    return patch("backend.api.merge.get_jobs_collection", AsyncMock(return_value=collection))


@pytest.fixture
def mock_job_data():
    return {
        "job_id": "test-chat-job-123",
        "user_id": OWNER["sub"],
        "status": "completed",
        "video_ids": ["vid_abc"],
        "highlight_segments": [
            {
                "video_id": "vid_abc",
                "start_time": 120.0,
                "end_time": 150.0,
                "text": "Gradient descent minimizes the cost function by taking steps proportional to the negative gradient.",
            },
            {
                "video_id": "vid_abc",
                "start_time": 200.0,
                "end_time": 230.0,
                "text": "The learning rate controls the step size taken in the direction of the steepest descent.",
            },
        ],
        "fusion_metadata": {
            "topics_found": ["Gradient Descent", "Learning Rate", "Cost Function"],
        },
        # Real shape from rights_service.build_job_rights_snapshot.
        "rights_snapshot": {
            "sources": [{"source_id": "vid_abc", "title": "AI Academy", "creator": "Some Channel"}],
        },
    }


@pytest.mark.asyncio
async def test_chat_suggestions_success(mock_job_data):
    with _jobs_returning(mock_job_data):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get("/api/v1/chat/test-chat-job-123/suggestions")
            assert resp.status_code == 200
            data = resp.json()
            assert data["job_id"] == "test-chat-job-123"
            assert len(data["suggestions"]) >= 3
            assert any("Gradient Descent" in s for s in data["suggestions"])


@pytest.mark.asyncio
async def test_chat_suggestions_not_found():
    with _jobs_returning(None):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get("/api/v1/chat/non-existent/suggestions")
            assert resp.status_code == 404
            assert "Job not found" in resp.json()["detail"]


@pytest.mark.asyncio
async def test_chat_ask_relevant_question(mock_job_data):
    mock_embedder = MagicMock()
    # Mock embeddings: 2 segments -> shape (2, 4), query -> shape (4,)
    seg_vecs = np.array([
        [0.9, 0.1, 0.0, 0.0],
        [0.1, 0.9, 0.0, 0.0],
    ])
    q_vec = np.array([0.95, 0.05, 0.0, 0.0])

    def fake_encode(text_or_texts, **kwargs):
        if isinstance(text_or_texts, list):
            return seg_vecs
        return q_vec

    mock_embedder.encode = MagicMock(side_effect=fake_encode)

    with _jobs_returning(mock_job_data), \
         patch("backend.api.chat.get_sentence_transformer", return_value=mock_embedder), \
         patch.dict("backend.api.chat._JOB_EMBEDDINGS_CACHE", {}, clear=True):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.post(
                "/api/v1/chat/test-chat-job-123/ask",
                json={"question": "What does gradient descent minimize?"},
            )
            assert resp.status_code == 200
            data = resp.json()
            assert data["found"] is True
            assert data["confidence"] == "high"
            assert len(data["citations"]) > 0
            citation = data["citations"][0]
            assert citation["video_id"] == "vid_abc"
            assert citation["video_title"] == "AI Academy"
            assert citation["timestamp_label"] == "02:00"
            assert "minimizes the cost function" in citation["snippet"]
            assert "minimizes the cost function" in data["answer"]
            assert "According to the source video" not in data["answer"]


@pytest.mark.asyncio
async def test_chat_ask_empty_question():
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/chat/test-chat-job-123/ask",
            json={"question": ""},
        )
        assert resp.status_code == 422  # Pydantic validation error for min_length


@pytest.mark.asyncio
async def test_chat_requires_login(mock_job_data):
    app.dependency_overrides.pop(get_current_user, None)
    with _jobs_returning(mock_job_data):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get("/api/v1/chat/test-chat-job-123/suggestions")
            assert resp.status_code in (401, 403)


@pytest.mark.asyncio
async def test_chat_hides_other_users_jobs(mock_job_data):
    other_users_job = {**mock_job_data, "user_id": "someone-else"}
    with _jobs_returning(other_users_job):
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            resp = await client.get("/api/v1/chat/test-chat-job-123/suggestions")
            assert resp.status_code == 404
            resp = await client.post("/api/v1/chat/test-chat-job-123/ask", json={"question": "anything?"})
            assert resp.status_code == 404


# ---- passages, overview questions and conversation context (no model needed) ----

from backend.api import chat as chat_api


def _lines(n, words_each=6, video_id="vid_abc"):
    return [
        {"video_id": video_id, "start_time": i * 2.0, "end_time": i * 2.0 + 2.0,
         "text": " ".join(f"w{i}_{k}" for k in range(words_each))}
        for i in range(n)
    ]


def test_caption_lines_are_joined_into_overlapping_passages():
    passages = chat_api._passages(_lines(40))
    sizes = [len(p["text"].split()) for p in passages]
    assert all(size >= chat_api.PASSAGE_WORDS for size in sizes[:-1])
    assert max(sizes) <= chat_api.PASSAGE_WORDS + 6
    # Every caption line is searchable, and neighbours overlap so nothing is cut in half.
    assert {w for p in passages for w in p["text"].split()} == {w for l in _lines(40) for w in l["text"].split()}
    assert passages[1]["start_time"] < passages[0]["end_time"]


def test_passages_never_mix_two_videos():
    passages = chat_api._passages(_lines(10, video_id="a") + _lines(10, video_id="b"))
    for passage in passages:
        owners = {word.split("_")[0] for word in passage["text"].split()}
        assert len({passage["video_id"]}) == 1 and owners


@pytest.mark.parametrize("question, has_previous, expected", [
    ("What is the main point of this video?", False, "overview"),
    ("summarize the video", True, "overview"),
    ("tell me more about that", True, "continue"),
    ("can you explain that more", True, "continue"),
    ("why?", True, "follow_up"),
    ("and unsupervised?", True, "follow_up"),
    ("How does it work?", True, "follow_up"),
    ("How do vaccines work?", True, "standalone"),
    ("What does this video say about coins?", True, "standalone"),
    ("why?", False, "standalone"),
])
def test_question_mode(question, has_previous, expected):
    assert chat_api._question_mode(question, has_previous) == expected


async def _ask(job, payload, encode):
    embedder = MagicMock()
    embedder.encode = MagicMock(side_effect=encode)
    with _jobs_returning(job),          patch("backend.api.chat.get_sentence_transformer", return_value=embedder),          patch.dict("backend.api.chat._JOB_EMBEDDINGS_CACHE", {}, clear=True):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.post("/api/v1/chat/test-chat-job-123/ask", json=payload)
    assert resp.status_code == 200, resp.text
    return resp.json()


SEGMENTS = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])
VECTORS = {
    "What does gradient descent minimize?": np.array([1.0, 0.0, 0.0]),
    "why?": np.array([0.0, 0.0, 1.0]),
}


def _encode(text_or_texts, **kwargs):
    if isinstance(text_or_texts, list):
        if all(t in VECTORS for t in text_or_texts):
            return np.array([VECTORS[t] for t in text_or_texts])
        return SEGMENTS
    return VECTORS.get(text_or_texts, np.array([0.0, 0.0, 1.0]))


@pytest.mark.asyncio
async def test_an_overview_question_is_answered_from_the_jobs_own_summary(mock_job_data):
    job = {**mock_job_data, "rich_output": {"tldr": "Gradient descent finds the lowest cost step by step."}}
    data = await _ask(job, {"question": "What is the main point of this video?"}, _encode)
    assert data["answer"] == "In short: Gradient descent finds the lowest cost step by step."
    assert data["found"] is True


@pytest.mark.asyncio
async def test_a_bare_follow_up_is_searched_with_the_previous_question(mock_job_data):
    alone = await _ask(mock_job_data, {"question": "why?"}, _encode)
    assert alone["found"] is False

    history = [{"question": "What does gradient descent minimize?", "cited_seconds": []}]
    # 0.6 * 0 + 0.4 * 1.0 is below the threshold: a follow-up needs real support, not just history.
    weak = await _ask(mock_job_data, {"question": "why?", "history": history}, _encode)
    assert weak["found"] is False

    def related(text_or_texts, **kwargs):
        if text_or_texts == ["why?", "What does gradient descent minimize?"]:
            return np.array([[0.6, 0.0, 0.8], [1.0, 0.0, 0.0]])
        return _encode(text_or_texts, **kwargs)

    answered = await _ask(mock_job_data, {"question": "why?", "history": history}, related)
    assert answered["found"] is True
    assert answered["citations"][0]["timestamp_label"] == "02:00"


@pytest.mark.asyncio
async def test_tell_me_more_skips_moments_already_shown(mock_job_data):
    history = [{"question": "What does gradient descent minimize?", "cited_seconds": [120.0]}]
    data = await _ask(mock_job_data, {"question": "tell me more", "history": history}, _encode)
    assert data["found"] is False
    assert "everything I found" in data["answer"]


@pytest.mark.asyncio
async def test_history_is_bounded(mock_job_data):
    turns = [{"question": f"q{i}", "cited_seconds": []} for i in range(7)]
    with _jobs_returning(mock_job_data):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.post("/api/v1/chat/test-chat-job-123/ask", json={"question": "why?", "history": turns})
    assert resp.status_code == 422


def test_the_topic_survives_a_chain_of_follow_ups():
    turns = [chat_api.ChatTurn(question=q) for q in
             ["What is supervised learning?", "why?", "tell me more about that"]]
    assert chat_api._topic_question(turns) == "What is supervised learning?"
    assert chat_api._topic_question([chat_api.ChatTurn(question="why?")]) == "why?"
    assert chat_api._topic_question([]) == ""


def test_a_follow_up_that_names_a_new_subject_leans_on_its_own_words():
    assert chat_api._follow_up_weight("and unsupervised?") == chat_api.FOLLOW_UP_WEIGHT_NEW_SUBJECT
    assert chat_api._follow_up_weight("what about reinforcement learning?") == chat_api.FOLLOW_UP_WEIGHT_NEW_SUBJECT
    assert chat_api._follow_up_weight("why?") == chat_api.FOLLOW_UP_WEIGHT_POINTING_BACK
    assert chat_api._follow_up_weight("and how does it work?") == chat_api.FOLLOW_UP_WEIGHT_POINTING_BACK


@pytest.mark.asyncio
async def test_a_citation_starting_just_before_a_kept_clip_can_still_jump_to_it(mock_job_data):
    # The transcript passage cited starts at 110 s; the highlight video keeps 120-150 s.
    job = {**mock_job_data, "video_path": "/media/v.mp4", "highlight_segments": [
        {"video_id": "vid_abc", "start_time": 120.0, "end_time": 150.0}]}
    lines = [{"video_id": "vid_abc", "start_time": 110.0, "end_time": 140.0,
              "text": "Gradient descent minimizes the cost function by taking small steps downhill."}]
    embedder = MagicMock()
    embedder.encode = MagicMock(side_effect=lambda t, **kw: np.array([[1.0, 0.0]]) if isinstance(t, list) else np.array([1.0, 0.0]))
    with _jobs_returning(job), \
         patch("backend.api.chat._full_transcript_segments", AsyncMock(return_value=lines)), \
         patch("backend.api.chat.get_sentence_transformer", return_value=embedder), \
         patch.dict("backend.api.chat._JOB_EMBEDDINGS_CACHE", {}, clear=True):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            resp = await client.post("/api/v1/chat/test-chat-job-123/ask",
                                     json={"question": "What does gradient descent minimize?"})
    citation = resp.json()["citations"][0]
    assert citation["timestamp_label"] == "01:50"
    assert citation["highlight_seconds"] == 0.0


@pytest.mark.asyncio
async def test_first_question_uses_stored_passage_vectors(mock_job_data, no_real_database):
    """Vectors prepared after the job completed are read back; the transcript is not encoded again."""
    from backend.api import chat as chat_api
    lines = [{"video_id": "vid_abc", "start_time": 110.0, "end_time": 140.0,
              "text": "Gradient descent minimizes the cost function by taking small steps downhill."}]
    embedder = MagicMock()
    embedder.encode = MagicMock(side_effect=lambda t, **kw: np.array([[1.0, 0.0]] * len(t)) if isinstance(t, list) else np.array([1.0, 0.0]))
    with _jobs_returning(mock_job_data), \
         patch("backend.api.chat._full_transcript_segments", AsyncMock(return_value=lines)), \
         patch("backend.api.chat.get_sentence_transformer", return_value=embedder):
        await chat_api._stored_passage_vectors(chat_api._passages(lines))
        assert len(no_real_database.docs) == 1
        embedder.encode.reset_mock()
        with patch.dict("backend.api.chat._JOB_EMBEDDINGS_CACHE", {}, clear=True):
            async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
                resp = await client.post("/api/v1/chat/test-chat-job-123/ask",
                                         json={"question": "What does gradient descent minimize?"})
    assert resp.json()["found"] is True
    encoded = [call.args[0] for call in embedder.encode.call_args_list]
    assert encoded == ["What does gradient descent minimize?"]
