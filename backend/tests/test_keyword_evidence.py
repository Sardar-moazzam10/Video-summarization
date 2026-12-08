"""The keyword rule shared by the length check, clip selection, labels and summary.

Vectors here are synthetic, so these tests prove the rule's logic, not how well
the real embedding model separates topics (that is measured on real videos)."""
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import pytest
from fastapi.testclient import TestClient

from backend.api.merge import _with_every_keyword
from backend.core.security import get_current_user
from backend.main import app
from backend.services.keyword_capacity import capacity_from_evidence
from backend.services.keyword_evidence import (
    MAX_KEYWORD_CHARS,
    KeywordEvidence,
    KeywordInputError,
    clean_keywords,
    judge_pieces,
    keyword_coverage,
    spoken_count,
    spoken_in,
    video_topics,
)


def _piece(video, start, end, text=""):
    return SimpleNamespace(video_id=video, start_time=start, end_time=end, text=text,
                           duration=end - start, keyword_matches=[])


def _encoder(table):
    def encode(texts):
        return np.array([table[text] for text in texts], dtype=float)
    return encode


# --- words -------------------------------------------------------------------

@pytest.mark.parametrize("keyword,text,expected", [
    ("left join", "we use a LEFT JOIN here", True),
    ("left join", "left joins keep every row", True),
    ("left join", "a left outer join keeps rows", True),         # one word between
    ("left join", "left side, then we join", False),            # two words between
    ("left join", "a left-join", True),
    ("deque", "dequeue removes the front", False),
    ("deque", "a deque has two ends", True),
    ("array", "arrays are contiguous", True),
    ("array", "the disarray of it", False),
    ("queue", "the queue's front", True),
])
def test_keyword_is_spoken_as_whole_words(keyword, text, expected):
    assert spoken_in(keyword, text) is expected


def test_spoken_count_counts_each_mention():
    assert spoken_count("left join", "left join, then another left join") == 2


# --- input rules -------------------------------------------------------------

def test_clean_keywords_trims_and_deduplicates_ignoring_case():
    assert clean_keywords(["  Left   Join ", "left join", "Right join", ""]) == ["Left Join", "Right join"]


@pytest.mark.parametrize("values,fragment", [
    (["!!!"], "no letters or numbers"),
    (["x" * (MAX_KEYWORD_CHARS + 1)], f"at most {MAX_KEYWORD_CHARS} characters"),
    ([f"k{i}" for i in range(31)], "at most 30 keywords"),
])
def test_clean_keywords_refuses_inputs_it_cannot_search(values, fragment):
    with pytest.raises(KeywordInputError, match=fragment):
        clean_keywords(values)


def test_non_latin_keyword_is_accepted():
    assert clean_keywords(["جوائن"]) == ["جوائن"]


# --- rival topics ------------------------------------------------------------

def test_video_topics_are_recurring_phrases_without_contractions_or_filler():
    texts = [
        "the inner join returns matching rows. inner join is common. we'll see it",
        "a full outer join keeps all rows. full outer join pads with null. let's go",
        "select select select from table, okay, select again",
    ]
    topics = video_topics(texts)
    assert "inner join" in topics
    assert "full outer join" in topics or "outer join" in topics
    assert not any("'" in topic or "’" in topic for topic in topics)
    assert "okay" not in topics


# --- the rule ----------------------------------------------------------------

KEY = {"left join": [1, 0, 0], "inner join": [0, 1, 0]}


def test_keyword_must_beat_the_best_rival_topic():
    pieces = [_piece("v", 0, 60), _piece("v", 60, 120)]
    vectors = [[0.9, 0.3, 0.0],    # about left join
               [0.5, 0.8, 0.0]]    # about inner join, merely near left join
    evidence = judge_pieces(pieces, ["left join"], vectors, _encoder(KEY), rivals=["inner join"])
    assert evidence.matches == [["left join"], []]
    assert evidence.owner == ["left join", None]


def test_spoken_twice_is_evidence_even_when_a_rival_fits_better():
    pieces = [_piece("v", 0, 60, "left join here and a left join there")]
    evidence = judge_pieces(pieces, ["left join"], [[0.3, 0.9, 0.0]], _encoder(KEY), rivals=["inner join"])
    assert evidence.matches == [["left join"]]


def test_spoken_once_counts_only_when_the_piece_is_not_clearly_another_topic():
    pieces = [_piece("v", 0, 60, "unlike a left join, the inner join drops rows"),
              _piece("v", 60, 120, "a left join keeps every row")]
    vectors = [[0.3, 0.9, 0.0],     # clearly the inner join piece
               [0.70, 0.71, 0.0]]   # nearly a tie
    evidence = judge_pieces(pieces, ["left join"], vectors, _encoder(KEY), rivals=["inner join"])
    assert evidence.matches == [[], ["left join"]]
    assert evidence.near_miss[0] == ["left join"]   # said once: a weak match at best


def test_a_rival_inside_the_keyword_is_not_a_competitor():
    table = dict(KEY, left=[0.95, 0.0, 0.31])
    pieces = [_piece("v", 0, 60)]
    evidence = judge_pieces(pieces, ["left join"], [[0.9, 0.1, 0.3]], _encoder(table), rivals=["left", "inner join"])
    assert evidence.matches == [["left join"]]


def test_a_near_copy_of_the_keyword_is_not_a_competitor():
    table = dict(KEY, **{"left outer join": [0.97, 0.0, 0.24]})
    evidence = judge_pieces([_piece("v", 0, 60)], ["left join"], [[0.9, 0.1, 0.4]], _encoder(table),
                            rivals=["left outer join", "inner join"])
    assert evidence.matches == [["left join"]]


def test_main_subject_video_keeps_its_more_on_topic_half_without_a_contest():
    pieces = [_piece("v", i * 60, i * 60 + 60) for i in range(4)]
    # Every piece fits a subtopic better than the broad keyword.
    vectors = [[0.6, 0.8, 0], [0.5, 0.86, 0], [0.4, 0.92, 0], [0.3, 0.95, 0]]
    table = {"sql joins": [1, 0, 0], "inner join": [0, 1, 0]}
    plain = judge_pieces(pieces, ["sql joins"], vectors, _encoder(table), rivals=["inner join"])
    titled = judge_pieces(pieces, ["sql joins"], vectors, _encoder(table), rivals=["inner join"],
                          titles={"v": "SQL Joins explained"})
    assert [m for m in plain.matches if m] == []
    assert titled.main_subject == {"sql joins": ["v"]}
    assert [bool(m) for m in titled.matches] == [True, True, False, False]


def test_a_piece_belongs_to_its_best_fitting_keyword():
    table = {"left join": [1, 0, 0], "right join": [0, 1, 0], "union": [0, 0, 1]}
    vectors = [[0.8, 0.6, 0.0]]   # a comparison piece, closer to left join
    evidence = judge_pieces([_piece("v", 0, 60)], ["left join", "right join"], vectors, _encoder(table),
                            rivals=["union"])
    assert set(evidence.matches[0]) == {"left join", "right join"}
    assert evidence.owner == ["left join"]


def test_no_keywords_or_pieces_gives_empty_evidence():
    assert judge_pieces([], ["x"], np.zeros((0, 3)), _encoder({})).matches == []
    assert judge_pieces([_piece("v", 0, 10)], [], [[1, 0, 0]], _encoder({})).owner == [None]


# --- coverage and capacity ---------------------------------------------------

def _evidence(matches, owner, near, margins, mentions):
    return KeywordEvidence(matches, owner, near, np.array(margins, float), np.array(mentions))


def test_coverage_is_found_weak_or_not_found_and_never_padded():
    pieces = [_piece("a", 0, 60), _piece("b", 0, 40), _piece("b", 40, 100)]
    evidence = _evidence(
        matches=[["left join"], [], []], owner=["left join", None, None],
        near=[[], ["right join"], []],
        margins=[[0.05, -0.2, -0.3], [-0.1, 0.01, -0.3], [-0.2, -0.2, -0.3]],
        mentions=[[0, 0, 0], [0, 0, 0], [0, 0, 0]],
    )
    keywords = ["left join", "right join", "cross join"]
    coverage = keyword_coverage(pieces, keywords, evidence)
    assert [(c["keyword"], c["status"]) for c in coverage] == [
        ("left join", "found"), ("right join", "weak"), ("cross join", "not_found")]

    capacity = capacity_from_evidence(pieces, keywords, evidence)
    assert capacity["matched_indices"] == [0, 1]      # the weak keyword adds one piece, not more
    assert capacity["per_keyword"] == {"left join": 60.0, "right join": 0.0, "cross join": 0.0}
    assert capacity["seconds"] == 100.0
    assert all("best_index" not in c for c in capacity["coverage"])


def test_every_keyword_with_evidence_keeps_its_strongest_piece():
    pieces = [_piece("a", 0, 60), _piece("a", 60, 120), _piece("b", 0, 30)]
    for piece, labels in zip(pieces, [["left join"], ["left join"], ["right join"]]):
        piece.keyword_matches = labels
    evidence = _evidence(
        matches=[["left join"], ["left join"], ["right join"]],
        owner=["left join", "left join", "right join"], near=[[], [], []],
        margins=[[0.10, -0.1], [0.05, -0.1], [-0.1, 0.04]], mentions=[[0, 0]] * 3,
    )
    keywords = ["left join", "right join"]
    material = capacity_from_evidence(pieces, keywords, evidence)
    chosen = _with_every_keyword(pieces[:2], pieces, keywords, evidence, material)
    assert chosen == [pieces[0], pieces[2]]          # weakest left-join piece made room


def test_a_weak_keywords_piece_already_chosen_is_labelled_not_added_twice():
    pieces = [_piece("a", 0, 60), _piece("a", 60, 120)]
    pieces[0].keyword_matches = ["left join"]
    pieces[1].keyword_matches = ["left join"]
    evidence = _evidence(
        matches=[["left join"], ["left join"]], owner=["left join", "left join"],
        near=[[], ["right join"]], margins=[[0.1, -0.3], [0.05, 0.01]], mentions=[[0, 0], [0, 0]],
    )
    keywords = ["left join", "right join"]
    material = capacity_from_evidence(pieces, keywords, evidence)
    chosen = _with_every_keyword(list(pieces), pieces, keywords, evidence, material)
    assert chosen == pieces
    assert pieces[1].keyword_matches == ["left join", "right join"]


# --- the server refuses odd input before any work ------------------------------

@pytest.fixture
def signed_in():
    app.dependency_overrides[get_current_user] = lambda: {"sub": "user-1", "role": "user"}
    yield TestClient(app)
    app.dependency_overrides.pop(get_current_user, None)


@pytest.mark.parametrize("keywords", ["?!?", "x" * 81])
def test_capacity_endpoint_refuses_odd_keywords(signed_in, keywords):
    with patch("backend.api.merge._measure_keyword_capacity") as measure:
        response = signed_in.get("/api/v1/merge/keyword-capacity",
                                 params={"video_ids": "dQw4w9WgXcQ", "keywords": keywords})
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "INVALID_KEYWORDS"
    measure.assert_not_called()


def test_keyword_job_with_odd_keyword_is_refused_before_probing_videos(signed_in):
    with patch("backend.api.merge.get_durations") as probe:
        response = signed_in.post("/api/v1/merge", json={
            "video_ids": ["dQw4w9WgXcQ"], "summary_scope": "keyword", "selected_keywords": ["x" * 81],
        })
    assert response.status_code == 422
    assert response.json()["detail"]["code"] == "INVALID_KEYWORDS"
    probe.assert_not_called()


# --- chapters on the result page ------------------------------------------------

def test_keyword_summary_has_one_chapter_per_covered_keyword():
    from backend.services.content_intelligence import keyword_chapters

    clips = [
        {"video_id": "a", "start_time": 30.0, "end_time": 90.0, "text": "inner join rows",
         "keyword_matches": ["left join"], "keyword_scores": {"left join": 0.03}},
        {"video_id": "a", "start_time": 200.0, "end_time": 260.0, "text": "a left join keeps rows",
         "keyword_matches": ["left join"], "keyword_scores": {"left join": 0.09}},
        {"video_id": "b", "start_time": 75.0, "end_time": 120.0,
         "text": " ".join(["word"] * 40), "keyword_matches": ["right join"], "keyword_scores": {}},
    ]
    coverage = [{"keyword": "left join", "status": "found"},
                {"keyword": "right join", "status": "weak"},
                {"keyword": "cross join", "status": "not_found"}]
    summary = ("A left join keeps every row from the first table. "
               "The customer table has an id column for each person.")

    chapters = keyword_chapters(summary, coverage, clips)

    assert [c["title"] for c in chapters] == ["Left Join", "Right Join"]
    assert (chapters[0]["video_id"], chapters[0]["timestamp_seconds"]) == ("a", 200)
    assert chapters[0]["text"] == "A left join keeps every row from the first table."
    assert chapters[1]["text"].endswith("…")            # no summary sentence says it: clip excerpt
    assert chapters[1]["timestamp_label"] == "01:15"


def test_final_clips_are_judged_against_the_whole_videos_main_subject_bar():
    # Re-judging only the selected clips must not move the bar to their own median.
    pieces = [_piece("v", i * 60, i * 60 + 60) for i in range(4)]
    vectors = [[0.6, 0.8, 0], [0.5, 0.86, 0], [0.4, 0.92, 0], [0.3, 0.95, 0]]
    table = {"sql joins": [1, 0, 0], "inner join": [0, 1, 0]}
    titles = {"v": "SQL Joins explained"}
    job = judge_pieces(pieces, ["sql joins"], vectors, _encoder(table), rivals=["inner join"], titles=titles)
    selected = pieces[:2]
    again = judge_pieces(selected, ["sql joins"], vectors[:2], _encoder(table), rivals=job.rivals,
                         titles=titles, typical=job.typical)
    alone = judge_pieces(selected, ["sql joins"], vectors[:2], _encoder(table), rivals=job.rivals, titles=titles)
    assert [bool(m) for m in again.matches] == [True, True]
    assert [bool(m) for m in alone.matches] == [True, False]


def test_final_clips_are_embedded_like_the_segmenter_embeds_pieces():
    from backend.api.merge import _embed_like_segmenter
    from backend.services.semantic_segmenter import Sentence

    table = {"A left join keeps rows.": [1.0, 0.0], "Nulls fill the gaps.": [0.0, 2.0],
             "A left join keeps rows. Nulls fill the gaps.": [5.0, 5.0], "Extra words here.": [3.0, 4.0]}
    embedder = SimpleNamespace(encode=lambda texts, **_: np.array([table[t] for t in texts], dtype=float))
    whole = SimpleNamespace(start_time=0.0, end_time=10.0, text="A left join keeps rows. Nulls fill the gaps.",
                            sentences=[Sentence("A left join keeps rows.", 0.0, 4.0), Sentence("Nulls fill the gaps.", 4.0, 10.0)])
    widened = SimpleNamespace(start_time=0.0, end_time=14.0, text="Nulls fill the gaps. Extra words here.",
                              sentences=[Sentence("Nulls fill the gaps.", 4.0, 10.0)])
    _embed_like_segmenter([whole, widened], embedder)
    assert np.allclose(whole.embedding, np.array([1.0, 1.0]) / np.sqrt(2))      # mean of unit vectors
    assert np.allclose(widened.embedding, np.array([0.6, 1.8]) / np.linalg.norm([0.6, 1.8]))


def test_a_comparison_clip_starts_only_its_best_fitting_keywords_chapter():
    from backend.services.content_intelligence import keyword_chapters

    clips = [
        {"video_id": "a", "start_time": 456.0, "end_time": 505.0, "text": "left versus right",
         "keyword_matches": ["left join", "right join"], "keyword_scores": {"left join": 0.09, "right join": 0.06}},
        {"video_id": "a", "start_time": 351.0, "end_time": 412.0, "text": "a right join keeps",
         "keyword_matches": ["right join"], "keyword_scores": {"right join": 0.03}},
    ]
    coverage = [{"keyword": "left join", "status": "found"}, {"keyword": "right join", "status": "found"}]
    chapters = keyword_chapters("", coverage, clips)
    assert [(c["title"], c["timestamp_seconds"]) for c in chapters] == [("Left Join", 456), ("Right Join", 351)]


def test_a_chapter_from_an_unpunctuated_run_on_shows_where_its_keyword_is_said():
    from backend.services.content_intelligence import keyword_chapters

    run_on = " ".join([f"w{i}" for i in range(50)] + ["the", "left", "join", "keeps", "rows"] + [f"m{i}" for i in range(50)]
                      + ["a", "right", "join", "keeps", "others"] + [f"t{i}" for i in range(50)]) + "."
    clips = [{"video_id": "a", "start_time": 0.0, "end_time": 60.0, "text": "x",
              "keyword_matches": ["left join", "right join"], "keyword_scores": {"left join": 0.1, "right join": 0.05}},
             {"video_id": "a", "start_time": 60.0, "end_time": 90.0, "text": "here a right join returns unmatched rows too",
              "keyword_matches": ["right join"], "keyword_scores": {"right join": 0.04}}]
    coverage = [{"keyword": "left join", "status": "found"}, {"keyword": "right join", "status": "found"}]
    left, right = keyword_chapters(run_on, coverage, clips)
    assert "left join keeps rows" in left["text"] and "right join" not in left["text"]
    assert right["text"] == "here a right join returns unmatched rows too"   # its own clip says it
    assert len(left["text"].split()) <= 31 and left["text"].startswith("…")
