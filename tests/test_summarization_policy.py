"""
Tests for summarization_policy — the replacement for the BART bypass bug.

The anchor case is real. Job f39f1089 in this repo's database asked for a
10-minute summary (1500-word target), the fusion engine produced 820 words, the
old `if word_count <= target_words: return text` shortcut fired, and 19 raw
"Additionally,/Furthermore,/Moreover," artifacts reached the user.
"""

import pytest

from backend.services.summarization_policy import (
    assess_coherence,
    clean_text,
    decide,
    deduplicate_sentences,
)


def fused_narrative(paragraphs: int = 8) -> str:
    """Reproduce what fusion_engine._synthesize_narrative actually emits."""
    transitions = ["Additionally,", "Furthermore,", "Moreover,", "In related terms,",
                   "Building on this,", "Another key point is that",
                   "It's also worth noting that", "Expanding on this idea,"]
    # Each cluster contributes DIFFERENT material — that is what a cluster is.
    # An earlier version of this fixture repeated one template sentence with only
    # a number changed, which made the dedup pass legitimately delete almost all
    # of it and tested nothing about connective removal.
    subjects = ["gradient descent", "feature scaling", "cross validation", "regularisation",
                "attention heads", "token embeddings", "batch normalisation", "learning rates",
                "loss surfaces", "weight decay", "dropout layers", "early stopping"]
    verbs = ["reshapes", "constrains", "accelerates", "stabilises", "complicates", "clarifies"]
    objects = ["the optimisation problem", "the resulting representation", "downstream accuracy",
               "the training curve", "generalisation behaviour", "convergence speed"]
    parts = ["The model learns patterns from the training data it is given."]
    for i in range(paragraphs):
        parts.append(
            f"{transitions[i % len(transitions)]} {subjects[i % len(subjects)]} "
            f"{verbs[(i * 5) % len(verbs)]} {objects[(i * 7) % len(objects)]} "
            f"in ways practitioners discover only through experiment number {i}."
        )
    return " ".join(parts)


class TestAssessCoherence:
    def test_narrative_metric_accepts_valid_short_replies(self):
        text = "Why? No. To work. The manager asks everyone to stay."
        report = assess_coherence(text, content_type="narrative")
        assert report.fragment_rate == 0

    def test_narrative_metric_still_detects_incomplete_honorific(self):
        text = "I would appreciate the job, Mrs. The manager continues speaking."
        report = assess_coherence(text, content_type="narrative")
        assert report.fragment_rate > 0

    def test_flags_fusion_connectives(self, embedder):
        report = assess_coherence(fused_narrative(), embedder=embedder)
        assert not report.is_coherent
        assert report.artifact_density > 0.12
        assert any("fusion connective" in r for r in report.reasons)

    def test_flags_source_attribution_artifacts(self, embedder):
        text = ("The speaker explains the concept in detail here (discussed in 3 videos). "
                "A second unrelated statement follows the first one closely.")
        report = assess_coherence(text, embedder=embedder)
        assert report.source_artifacts == 1
        assert not report.is_coherent

    def test_flags_fragments(self, embedder):
        text = "Yeah. Right. Okay so. Um. The model learns from the data it receives."
        report = assess_coherence(text, embedder=embedder)
        assert report.fragment_rate > 0.20
        assert not report.is_coherent

    def test_flags_adjacent_restatement(self, embedder):
        repeated = "Overfitting means the model memorises the training data completely."
        text = " ".join([repeated] * 6)
        report = assess_coherence(text, embedder=embedder)
        assert report.self_similarity_rate > 0.15
        assert not report.is_coherent

    def test_accepts_genuinely_clean_prose(self, embedder):
        text = (
            "Machine learning systems infer rules from examples rather than being "
            "programmed with them directly. A model trained on labelled photographs "
            "eventually recognises objects it has never encountered before. That "
            "generalisation is the whole point of the exercise. When it fails, the "
            "usual culprit is a training set too narrow to represent the real world."
        )
        report = assess_coherence(text, embedder=embedder)
        assert report.is_coherent, report.reasons

    def test_empty_text(self, embedder):
        report = assess_coherence("", embedder=embedder)
        assert not report.is_coherent


class TestDecide:
    def test_long_text_is_compressed(self, embedder):
        text = "word " * 2000
        decision = decide(text, target_words=750, embedder=embedder)
        assert decision.action == "compress"

    def test_THE_BUG_short_but_incoherent_is_rewritten_not_passed_through(self, embedder):
        """
        The exact case the old code got wrong: 820 words against a 1500-word
        target. Under `if word_count <= target_words: return text` this was
        shipped verbatim, connectives and all.
        """
        text = fused_narrative(paragraphs=60)
        word_count = len(text.split())
        assert word_count < 1500, "fixture must sit UNDER the target to reproduce the bug"

        decision = decide(text, target_words=1500, embedder=embedder)
        assert decision.action == "rewrite", (
            f"raw fused text of {word_count} words passed straight through again"
        )

    def test_short_and_clean_is_left_alone(self, embedder):
        text = (
            "Machine learning systems infer rules from examples rather than being "
            "programmed with them directly. A model trained on labelled photographs "
            "eventually recognises objects it has never encountered before. That "
            "generalisation is the whole point of the exercise."
        )
        decision = decide(text, target_words=1500, embedder=embedder)
        assert decision.action == "clean"

    def test_compression_wins_over_coherence_when_both_apply(self, embedder):
        decision = decide(fused_narrative(200), target_words=100, embedder=embedder)
        assert decision.action == "compress"

    def test_empty(self, embedder):
        assert decide("", 750, embedder=embedder).action == "pass"

    def test_decision_is_serialisable_and_explains_itself(self, embedder):
        decision = decide(fused_narrative(60), 1500, embedder=embedder)
        payload = decision.to_dict()
        assert payload["action"] == "rewrite"
        assert payload["reason"]
        assert payload["coherence"]["reasons"]


class TestCleanText:
    def test_removes_leading_connectives_and_restores_capitalisation(self):
        out = clean_text("Additionally, the model learns from data. Moreover, it generalises well.")
        assert "Additionally" not in out
        assert "Moreover" not in out
        assert out.startswith("The model learns")
        assert "It generalises well." in out

    def test_removes_source_attribution(self):
        out = clean_text("The concept is explained clearly (discussed in 3 videos). Next point.")
        assert "discussed in" not in out

    def test_preserves_content_words(self):
        text = "Furthermore, overfitting happens when the model memorises training data."
        out = clean_text(text).lower()   # the connective's capital is moved onto "Overfitting"
        for word in ("overfitting", "memorises", "training", "data"):
            assert word in out

    def test_idempotent(self):
        text = fused_narrative()
        assert clean_text(clean_text(text)) == clean_text(text)

    def test_empty(self):
        assert clean_text("") == ""
        assert clean_text(None) == ""


class TestDeduplicate:
    def test_removes_restatements_and_keeps_order(self, embedder):
        a = "Overfitting means the model memorises the training data."
        b = "Feature engineering shapes raw inputs into useful signals."
        out = deduplicate_sentences(f"{a} {a} {a} {b}", embedder=embedder)
        assert out.count("Overfitting") == 1
        assert "Feature engineering" in out
        assert out.index("Overfitting") < out.index("Feature")

    def test_keeps_distinct_sentences(self, embedder):
        text = ("Alpha covers the first idea entirely. "
                "Beta explains a completely separate matter. "
                "Gamma introduces yet another distinct subject.")
        assert len(deduplicate_sentences(text, embedder=embedder).split(".")) == len(text.split("."))

    # Job 01877e5d (30-min keyword summary of MIT 6.0002 lecture 11) printed
    # "IBM Watson-- cancer diagnosis." right after the sentence it was cut from;
    # the fragment scored below the similarity threshold, so it was kept.
    def test_drops_a_later_fragment_of_a_kept_sentence(self, embedder):
        full = "IBM Watson-- cancer diagnosis-- are all just examples of machine learning being used everywhere."
        text = f"Facebook uses this to recognize faces. {full} IBM Watson-- cancer diagnosis. It learned a model."
        out = deduplicate_sentences(text, embedder=embedder)
        assert out.count("IBM Watson") == 1
        assert full in out and "It learned a model." in out

    def test_keeps_a_short_sentence_whose_words_are_scattered_elsewhere(self, embedder):
        text = ("The program did not learn anything from the data it saw. "
                "But it really didn't learn.")
        assert deduplicate_sentences(text, embedder=embedder) == text

    def test_single_sentence_untouched(self, embedder):
        text = "Only one sentence here."
        assert deduplicate_sentences(text, embedder=embedder) == text

    def test_survives_a_broken_embedder(self):
        class Broken:
            def encode(self, texts, **kw):
                raise RuntimeError("no model")

        text = "First sentence here. Second sentence here."
        assert deduplicate_sentences(text, embedder=Broken()) == text


class TestServiceIntegration:
    def test_hierarchical_summarize_no_longer_bypasses(self, embedder, monkeypatch):
        """
        End-to-end through SummarizationService: raw fused text no longer skips
        every transform, and the rewrite path keeps the speaker's sentences
        instead of asking the model to reword them.
        """
        from backend.services import summarization_service as svc
        from backend.services.duration_profiles import get_profile

        service = svc.SummarizationService()

        def no_model(*args, **kwargs):
            raise AssertionError("the rewriting model was called")

        monkeypatch.setattr(service, "_smooth", no_model)
        monkeypatch.setattr(service, "_summarize_chunk", no_model)

        raw = fused_narrative(paragraphs=60)
        out, decision = service.summarize_with_policy(
            raw, target_words=1500, profile=get_profile(10), embedder=embedder
        )

        assert decision["action"] == "rewrite"
        for connective in ("Additionally,", "Furthermore,", "Moreover,"):
            assert connective not in out, f"{connective} survived into the output"
        assert len(out.split()) > 100, "rewrite destroyed the content"


# Job 488b711f (keyword "procrastination") shipped two restatements: BART's
# per-chunk outputs were joined on the compress path and never deduplicated.
# The real SBERT scores for the two pairs are 0.92 and 0.82 with the project's SBERT model.
KEYWORD_SUMMARY = (
    "A couple of years ago, I decided to write about procrastination. "
    "I wanted to explain to the non-procrastinators of the world what goes on in the heads of procrastinators. "
    "The procrastinator's brain also has an Instant Gratification Monkey. "
    "Both brains have a Rational Decision-Maker in them, but the procrastinator's brain also has an Instant Gratification Monkey. "
    "This is what I decided to write about on the blog a couple of years ago. "
    "Thousands of emails came in from all different kinds of people from all over the world."
)


class _PairEmbedder:
    """Sentences naming the same idea get the same vector; all others are orthogonal."""

    IDEAS = ("Instant Gratification Monkey", "decided to write")

    def encode(self, texts, **kw):
        import numpy as np

        out = np.zeros((len(texts), len(texts) + len(self.IDEAS)))
        for i, text in enumerate(texts):
            idea = next((k for k, phrase in enumerate(self.IDEAS) if phrase in text), None)
            out[i, idea if idea is not None else len(self.IDEAS) + i] = 1.0
        return out


class TestRestatementsInCompressedSummaries:
    def test_the_fuller_restatement_is_kept_where_the_first_stood(self):
        out = deduplicate_sentences(KEYWORD_SUMMARY, embedder=_PairEmbedder())
        assert out.count("Instant Gratification Monkey") == 1
        assert "Both brains have a Rational Decision-Maker" in out
        assert out.index("Rational Decision-Maker") < out.index("Thousands of emails")
        assert out.count("decided to write") == 1
        # A longer paraphrase is not a fuller sentence: the opening keeps its subject.
        assert out.startswith("A couple of years ago, I decided to write about procrastination.")

    def test_compress_path_removes_restatements(self, monkeypatch):
        from backend.services import summarization_service as svc
        from backend.services.duration_profiles import get_profile

        service = svc.SummarizationService()
        out, decision = service.summarize_with_policy(
            KEYWORD_SUMMARY, target_words=50, profile=get_profile(1), embedder=_PairEmbedder()
        )
        assert decision["action"] == "compress"
        assert out.count("Instant Gratification Monkey") == 1
        assert out.count("decided to write") == 1


class _TopicEmbedder:
    """Vectors by topic word, so 'similar' means 'same topic'."""
    TOPICS = ("monkey", "panic", "thesis", "weather")

    def encode(self, sentences, **kwargs):
        import numpy as np
        return np.array([[1.0 if t in s.lower() else 0.0 for t in self.TOPICS] + [0.1] for s in sentences])


def test_extractive_summary_is_only_sentences_from_the_text_in_their_order():
    from backend.services.summarization_policy import select_sentences
    text = ("The monkey takes the wheel every single time. The panic monster wakes up near a deadline. "
            "My thesis was ninety pages written in three days. The monkey only cares about easy and fun. "
            "The weather was nice that week in Boston.")
    out = select_sentences(text, target_words=20, embedder=_TopicEmbedder())
    sentences = out.split(". ")
    assert all(s.rstrip(".") + "." in text for s in sentences)
    positions = [text.index(s.rstrip(".")) for s in sentences]
    assert positions == sorted(positions)
    assert len(out.split()) <= 20 * 1.15


def test_extractive_summary_skips_restatements_and_unfinished_sentences():
    from backend.services.summarization_policy import select_sentences
    text = ("The monkey takes the wheel every single time. The monkey takes the wheel again and again here. "
            "in Kuna because they drove a Range Rover. The panic monster wakes up near a deadline.")
    out = select_sentences(text, target_words=18, embedder=_TopicEmbedder())
    assert "Kuna" not in out
    assert out.count("monkey") == 1 and "panic" in out


def test_compress_never_calls_the_rewriting_model():
    from unittest.mock import patch
    from backend.services.summarization_service import SummarizationService
    from backend.services.duration_profiles import get_profile
    service = SummarizationService.__new__(SummarizationService)
    text = " ".join(f"Sentence {i} explains the monkey and the panic monster in detail." for i in range(200))
    with patch.object(SummarizationService, "_summarize_chunk", side_effect=AssertionError("model called")):
        out, decision = service.summarize_with_policy(text, 120, get_profile(5), _TopicEmbedder())
    assert decision["action"] == "compress"
    from backend.services.summarization_policy import split_sentences
    assert out and all(sentence in text for sentence in split_sentences(out))


def test_a_lone_no_and_an_unclosed_quote_never_stand_as_summary_sentences():
    # Job 5c5a8521 printed "No." and 'She went, "Ha.' on their own.
    from backend.services.summarization_policy import select_sentences, split_sentences
    text = ('It was a yearlong street fight about the panic monster. No. So this is what I learned about the monkey. '
            'And she went, "Ha ha. No one wants to talk about the weather here." '
            'The monkey takes the wheel every single time we try. The panic monster wakes up near a deadline.')
    out = select_sentences(text, target_words=30, embedder=_TopicEmbedder())
    assert all(len(s.split()) >= 5 for s in split_sentences(out))
    assert '"Ha' not in out and "No. So" not in out
