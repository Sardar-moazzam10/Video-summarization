"""A keyword summary cut to the keyword's material says so.

Job 01877e5d asked for 30 min on "machine learning"; the lecture says 18m29s
about it, so the video was 16:43 and the job carried no warning.
"""
from backend.api.merge import _keyword_length_note


def test_a_summary_capped_by_the_keyword_says_why():
    note = _keyword_length_note(["machine learning"], 1108.9, 30)
    assert note == ("The videos say about 18m 29s on \u201cmachine learning\u201d, "
                    "so this summary is shorter than the 30 minutes you chose.")


def test_no_note_when_the_keyword_fills_the_length():
    assert _keyword_length_note(["learning"], 1830.0, 30) is None


def test_no_note_without_a_measurement():
    assert _keyword_length_note(["learning"], None, 30) is None
