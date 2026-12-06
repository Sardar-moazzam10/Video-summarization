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


# Job e9120a7d (30-min Discover summary with Brené Brown's talk) kept three
# credits after a closing quote: the trailing pattern needed the pronoun right
# after the comma, and "writes" was not a reporting verb. The talk is in her
# own voice, and the last one even calls her "he".
def test_credits_after_a_closing_quote_are_removed():
    from backend.services.grounding_check import strip_unsupported_attributions
    source = ('And I\'m more of the, "life\'s messy, clean it up, organize it and put it into a bento box." '
              "I could not believe I had pledged allegiance to research. "
              "We numb vulnerability -- when we're waiting for the call.")
    summary = ('"Life\'s messy, clean it up, organize it and put it into a bento box," she says. '
               '"I could not believe I had pledged allegiance to research," she writes. '
               '"We numb vulnerability -- when we\'re waiting for the call," he says.')
    text, changed = strip_unsupported_attributions(summary, source)
    assert changed
    for credit in ("she says", "she writes", "he says"):
        assert credit not in text
    assert "bento box" in text and "pledged allegiance" in text and "waiting for the call" in text


# Job c3842807 (15-min summary of the same talk): the credit ran on with
# "of her social work career", so nothing ended right after the verb.
def test_a_credit_that_runs_on_with_of_is_removed():
    source = 'And I\'m more of the, "life\'s messy, clean it up, organize it and put it into a bento box."'
    summary = '"Life\'s messy, clean it up, organize it and put it in a bento box," she says of her social work career. It is universal.'
    text, changed = strip_unsupported_attributions(summary, source)
    assert changed
    assert "she says" not in text and "social work career" not in text
    assert "bento box" in text and "It is universal." in text


# Stored summary bc673e65: "He wrote 90 pages over 72 hours" describes an act;
# only a credit after a quote treats "wrote" as reporting speech.
def test_wrote_at_the_start_of_a_sentence_is_an_act_not_a_credit():
    source = "I wrote 90 pages over 72 hours, pulling not one but two all-nighters."
    summary = "He wrote 90 pages over 72 hours, pulling not one but two all-nighters."
    assert strip_unsupported_attributions(summary, source) == (summary, False)
