"""
Summary text for a job: the speakers' own sentences, chosen to fit the target.

summarization_policy.decide() says whether the text needs compressing, a
restatement pass, or only cleanup; select_sentences and deduplicate_sentences
do the work. No model writes the summary.
"""

from .duration_profiles import DurationProfile
import logging

logger = logging.getLogger(__name__)


class SummarizationService:
    """Extractive summarization driven by summarization_policy."""

    def hierarchical_summarize(
        self,
        text: str,
        target_words: int,
        profile: DurationProfile,
        embedder=None,
    ) -> str:
        return self.summarize_with_policy(text, target_words, profile, embedder)[0]

    def summarize_with_policy(
        self,
        text: str,
        target_words: int,
        profile: DurationProfile,
        embedder=None,
        content_type: str = "explanatory",
        progress_callback=None,
    ):
        """
        Same as hierarchical_summarize() but also returns the decision.

        Returns:
            (summary_text, decision_dict) — the dict is stored on the job so the
            results page and the evaluation script can show WHY the text took
            the path it did.
        """
        from .summarization_policy import (
            clean_text as _policy_clean,
            decide as _policy_decide,
            deduplicate_sentences as _policy_dedup,
            select_sentences as _policy_select,
        )

        if not text or not text.strip():
            return "", {"action": "pass", "reason": "empty input"}

        text = self._clean_text(text)
        decision = _policy_decide(
            text, target_words, embedder=embedder, content_type=content_type
        )
        print(f"[Summarizer] Policy: {decision.action.upper()} — {decision.reason}")

        # Scaffolding is removed on every path: it is never wanted in the output.
        text = "\n\n".join(_policy_clean(p) for p in text.split("\n\n") if p.strip())

        # The output is the speaker's own sentences: summarization_policy.select_sentences
        # explains why the rewriting model no longer writes the summary.
        if decision.action == "compress":
            result = _policy_select(text, target_words, embedder=embedder)
            if progress_callback:
                try:
                    progress_callback(1, 1)
                except Exception as exc:
                    logger.warning("Summary progress update failed: %s", exc)
        elif decision.action == "rewrite":
            # Machine-glued text: drop restatements; the sentences stay as said.
            result = _policy_dedup(text, embedder=embedder)
        else:  # "clean" or "pass"
            result = text

        return result.strip(), decision.to_dict()

    @staticmethod
    def _clean_text(text: str) -> str:
        """Clean text for summarization."""
        import re
        # Remove excessive whitespace
        paragraphs = [re.sub(r'\s+', ' ', p).strip() for p in text.split('\n\n')]
        return '\n\n'.join(p for p in paragraphs if p).strip()


def _split_sentences(text: str) -> list:
    """Split text into sentences."""
    import re
    sentences = re.split(r'(?<=[.!?])\s+', text)
    return [s.strip() for s in sentences if s.strip()]


# =====================================================
# SINGLETON
# =====================================================

_service = None


def get_summarization_service() -> SummarizationService:
    """Get singleton summarization service."""
    global _service
    if _service is None:
        _service = SummarizationService()
    return _service
