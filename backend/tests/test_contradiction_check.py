"""A summary sentence that flips what the speaker said must not be published.

Real case, job f3906d13 (TED talk RcGyVTAoXEU): the summary said "people who
believe stress is harmful for their health are no more likely to die", while
the talk says the 43% higher risk of dying was "only true for the people who
also believed that stress is harmful". Cosine grounding scored it as supported.

The first two tests run the real NLI cross-encoder and embedder (skipped when
they cannot be loaded); the rest check orchestration with fakes.
"""
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

from backend.services import grounding_check as g

# Verbatim caption text of the talk around the study (line breaks as captioned).
TALK = (
    "Let me start with the study\nthat made me rethink my whole approach to stress. This study tracked 30,000 adults\n"
    "in the United States for eight years, and they started by asking people, \"How much stress have you\n"
    "experienced in the last year?\" They also asked, \"Do you believe that stress\nis harmful for your health?\" "
    "And then they used public death records\nto find out who died. (Laughter) Okay. Some bad news first. "
    "People who experienced a lot of stress\nin the previous year had a 43 percent increased risk of dying. "
    "But that was only true for the people who also believed that stress\nis harmful for your health. (Laughter) "
    "People who experienced a lot of stress but did not view stress as harmful were no more likely to die. "
    "In fact, they had the lowest risk of dying of anyone in the study, including people\nwho had relatively little stress. "
    "Now the researchers estimated\nthat over the eight years they were tracking deaths, 182,000 Americans died prematurely, "
    "not from stress, but from the belief\nthat stress is bad for you. (Laughter) That is over 20,000 deaths a year."
)
FLIPPED = ("A new study shows that people who believe stress is harmful for their health are no more "
           "likely to die than those who believe it is.")
FAITHFUL = "The study tracked 30,000 adults in the United States for eight years."


@pytest.fixture(scope="module")
def real_nli():
    model = g.get_nli_model()
    if model is None or g._embed_sentences(["probe"]) is None:
        pytest.skip("NLI model or embedder not available")
    return model


def test_the_real_flipped_sentence_is_replaced_by_the_speakers_words(real_nli):
    text, flagged = g.replace_contradicted_sentences(f"{FAITHFUL} {FLIPPED}", TALK, nli=real_nli)
    assert FLIPPED not in text
    assert FAITHFUL in text
    assert [f.sentence for f in flagged] == [FLIPPED]
    assert flagged[0].replacement == (
        "People who experienced a lot of stress but did not view stress as harmful were no more likely to die.")
    assert "Laughter" not in text


def test_faithful_sentences_and_paraphrases_are_kept(real_nli):
    summary = (f"{FAITHFUL} People who had a lot of stress but did not see it as harmful were no more "
               "likely to die. The researchers used public death records to find out who died.")
    text, flagged = g.replace_contradicted_sentences(summary, TALK, nli=real_nli)
    assert flagged == []
    assert text == summary


class _FakeNLI:
    """Contradicts any hypothesis containing 'never', supports everything else."""

    def predict(self, pairs, **kwargs):
        return np.array([[0.95, 0.01, 0.04] if "never" in h else [0.01, 0.95, 0.04] for _, h in pairs])


def _fake_embed(sentences, embedder=None):
    vecs = np.ones((len(sentences), 4))
    return vecs / np.linalg.norm(vecs, axis=1, keepdims=True)


def test_a_replacement_already_in_the_summary_is_not_repeated():
    source = "Cats sleep a lot. Dogs bark at night. Birds sing in the morning."
    with patch.object(g, "_embed_sentences", _fake_embed):
        text, flagged = g.replace_contradicted_sentences(
            "Cats sleep a lot. Cats never sleep.", source, nli=_FakeNLI())
    assert text == "Cats sleep a lot."
    assert flagged[0].replacement is None


def test_without_the_model_the_summary_is_unchanged():
    with patch.object(g, "get_nli_model", return_value=None):
        text, flagged = g.replace_contradicted_sentences("Cats never sleep.", "Cats sleep a lot.")
    assert (text, flagged) == ("Cats never sleep.", [])


def test_the_summarizer_applies_the_check_to_each_chunk():
    from backend.services import summarization_service as ss
    from backend.services.duration_profiles import get_profile, get_summarization_config

    service = ss.SummarizationService.__new__(ss.SummarizationService)
    service._ensure_complete_sentences = lambda s: s
    fake_pipe = lambda text, **kw: [{"summary_text": f"{FAITHFUL} {FLIPPED}"}]
    flagged = g.ContradictedSentence(FLIPPED, "premise", 0.99, "Stress was only harmful for those who believed it.")
    with patch.object(ss, "_get_pipeline", return_value=fake_pipe), \
         patch.object(ss, "_count_tokens", return_value=300), \
         patch.object(ss, "check_grounding", return_value=MagicMock(is_grounded=True, reasons=[])), \
         patch.object(ss, "_looks_degenerate", return_value=""), \
         patch.object(ss, "replace_contradicted_sentences",
                      return_value=(f"{FAITHFUL} {flagged.replacement}", [flagged])) as check:
        out = service._summarize_chunk(TALK, 60, get_summarization_config(get_profile(5)))
    assert check.call_args.args[1] == TALK   # judged against the text this chunk was made from
    assert FLIPPED not in out


def test_an_unpunctuated_caption_run_is_not_pasted_in_as_a_replacement():
    source = "cats sleep a lot " * 30   # auto-captions: one 120-word "sentence"
    with patch.object(g, "_embed_sentences", _fake_embed):
        text, flagged = g.replace_contradicted_sentences("Dogs bark. Cats never sleep.", source, nli=_FakeNLI())
    assert text == "Dogs bark."
    assert flagged[0].replacement is None


def test_a_failing_model_call_leaves_the_summary_unchanged_and_is_logged(caplog):
    class _OOM:
        def predict(self, pairs, **kwargs):
            raise RuntimeError("DefaultCPUAllocator: not enough memory")
    with patch.object(g, "_embed_sentences", _fake_embed), caplog.at_level("ERROR"):
        text, flagged = g.replace_contradicted_sentences("Cats never sleep.", "Cats sleep a lot.", nli=_OOM())
    assert (text, flagged) == ("Cats never sleep.", [])
    assert "NLI model call failed" in caplog.text
