"""BART-large-CNN adds news-style speech attributions ("he says", "she adds")
and garbles lists ("gossip, complaining, complaining"). Sentences are from job
8ba30f8c (two TED talks); in 13 stored summaries, 6 of 9 pronoun attributions
used a phrase the transcript never contains. The name check ignores pronouns,
so these passed: "She says she was auditioned" credits the story to Gillian
Lynne when Ken Robinson tells it."""
from backend.services.grounding_check import strip_unsupported_attributions

SOURCE = (
    "She was eventually auditioned for the Royal Ballet School. She became a soloist. "
    "I've assembled for your pleasure here seven deadly sins of speaking. Gossip. Judging. "
    "Negativity. And another form of negativity, complaining. Excuses. Embroidery. "
    "And finally, dogmatism. The confusion of facts with opinions. "
    "We have to rethink the fundamental principles on which we're educating our children. "
    "There are many, many ways of thinking."
)


def test_an_invented_leading_attribution_is_removed():
    text, changed = strip_unsupported_attributions(
        "She says she was auditioned for the Royal Ballet School and became a soloist.", SOURCE)
    assert text == "She was auditioned for the Royal Ballet School and became a soloist."
    assert changed


def test_an_invented_trailing_attribution_is_removed():
    text, _ = strip_unsupported_attributions(
        "We have to rethink the principles on which we're educating our children, he says. "
        "The confusion of facts with opinions is difficult to listen to, he adds.", SOURCE)
    assert text == ("We have to rethink the principles on which we're educating our children. "
                    "The confusion of facts with opinions is difficult to listen to.")


def test_an_invented_mid_sentence_attribution_is_removed():
    text, _ = strip_unsupported_attributions(
        "Habits are hard to change, he says, but there are seven deadly sins of speaking.", SOURCE)
    assert text == "Habits are hard to change, but there are seven deadly sins of speaking."


def test_an_attribution_the_source_uses_is_kept():
    source = SOURCE + " And he says, you know, she's not sick, she's a dancer."
    sentence = "He says she's not sick, she's a dancer."
    assert strip_unsupported_attributions(sentence, source) == (sentence, False)


def test_a_repeated_list_item_the_speaker_never_repeated_is_collapsed():
    text, changed = strip_unsupported_attributions(
        "There are seven deadly sins of speaking: gossip, complaining, complaining and embroidery.", SOURCE)
    assert text == "There are seven deadly sins of speaking: gossip, complaining and embroidery."
    assert changed


def test_a_repetition_the_speaker_said_is_kept():
    sentence = "There are many, many ways of thinking."
    assert strip_unsupported_attributions(sentence, SOURCE) == (sentence, False)


def test_names_are_left_to_the_name_check():
    sentence = "Robinson says creativity matters."
    assert strip_unsupported_attributions(sentence, SOURCE) == (sentence, False)
