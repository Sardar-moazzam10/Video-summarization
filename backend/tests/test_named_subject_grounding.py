"""A person named as the subject of a summary sentence must do that in the transcript.

Job 91c5994b (30-min summary of MIT 6.0002 lecture 11, h0e2HAPTGF4) published:
  "Professor Guttag started working in AI in 1975"   - the speaker said "I started"
  "Grimson says it's relevant ..., John Guttag says" - built from "JOHN GUTTAG: ... ERIC GRIMSON:"
and job a56f752b: "Lisha says it has 13,00 knobs" - the narrator says it, not his guest.
Every name is in the transcript, so the name check passed them.
"""
from backend.services.grounding_check import drop_sentences_with_unattested_subjects

LECTURE = (
    "And I'm going to admit with my gray hair, I started working in AI in 1975 when machine "
    "learning was a pretty simple thing to do. It's actually an MIT spin-off called Two Sigma, "
    "it's a hedge fund in New York. They heavily use AI and machine learning techniques. "
    "Professor Guttag is smiling. But it has a nice punch to it. JOHN GUTTAG: Relevant, but not "
    "accidental. ERIC GRIMSON: But not accidental. It's called the Manhattan metric. "
    "But we'll see you next time where Professor Guttag will show you examples of this."
)


def test_a_person_made_to_do_what_the_transcript_never_has_them_do_is_dropped():
    invented = [
        "Professor Guttag started working in AI in 1975 when machine learning was a pretty simple thing to do.",
        "Grimson says it's relevant, but it has a nice punch to it, but not accidental, John Guttag says.",
    ]
    grounded = [
        "Two Sigma, a hedge fund in New York, heavily uses AI and machine learning techniques.",
        "It's called the Manhattan metric.",
        "Professor Guttag will show you examples of machine learning algorithms.",
    ]
    kept, dropped = drop_sentences_with_unattested_subjects(
        " ".join(invented + grounded), LECTURE, "11. Introduction to Machine Learning")
    assert [sentence for sentence, _ in dropped] == invented
    assert kept == " ".join(grounded)


# In his own talk, "I was a government major" summarized as "Tim Urban was a
# government major" is true; the title names him. A character the talk calls
# "he" ("The Monkey has no memory") is not a person who can be misattributed.
def test_the_titled_speaker_and_named_characters_are_kept():
    talk = ("I was a government major, which means I had to write a lot of papers. "
            "And they say, Is this Tim Urban? The Instant Gratification Monkey. "
            "He has no memory of the past, no knowledge of the future.")
    summary = ("Tim Urban was a government major, which means he had to write a lot of papers. "
               "The Monkey has no memory of the past, no knowledge of the future.")
    kept, dropped = drop_sentences_with_unattested_subjects(
        summary, talk, "Inside the Mind of a Master Procrastinator | Tim Urban | TED")
    assert dropped == []
    assert kept == summary


# Ken Robinson's talk tells Gillian Lynne's story as "she": naming her is right.
# Only a first-person claim ("I started working in AI") given to someone else
# is misattribution. 8 stored summaries carry this sentence.
def test_a_name_standing_in_for_she_is_kept():
    talk = ("Gillian Lynne. Have you heard of her? Some have. She's a choreographer. "
            "She was a dancer who couldn't sit still, and had to move to think.")
    summary = "Gillian Lynne was a dancer who couldn't sit still and had to move to think."
    kept, dropped = drop_sentences_with_unattested_subjects(summary, talk, "Do schools kill creativity? | Sir Ken Robinson | TED")
    assert dropped == []
