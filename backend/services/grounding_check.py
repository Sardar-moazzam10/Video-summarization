"""
Post-generation grounding check for BART output.

Complements the n-gram/sentence-repetition degeneration guard in
summarization_service.py, which was built to catch LOOP degeneration (the
same phrase paraphrased and repeated: "not to worry... not to fear... not
in fear..."). That guard measures lexical repetition *within the output
alone*, so it is blind to a structurally different failure: ungrounded
hallucination, where BART -- forced past the point where the input has
genuine content left -- falls back on lexically DIVERSE text memorised
from its CNN/DailyMail fine-tuning data (site-navigation boilerplate:
"Back to Mail Online home", "Contact us", concatenated fake domains). No
two of those sentences repeat each other, so n-gram and sentence-
uniqueness checks pass it straight through.

Real anchor case (job YIszsqhLGIs, 20-min COMPREHENSIVE profile): a
745-word, clean fusion narrative about failure/risk/trust produced a
summary whose second half drifted into DailyMail-style navigation text.
Per-sentence cosine similarity against the source (BAAI/bge-base-en-v1.5,
the same embedder singleton already used by fusion_engine/vector_store)
split cleanly:

    text                                           best-match similarity
    ----------------------------------------------  ----------------------
    genuine extractive/near-verbatim summary lines   0.87 - 1.00
    a deliberately paraphrased (non-verbatim) line    0.72
    the actual hallucinated boilerplate sentences     0.50 - 0.64

SENTENCE_GROUNDING_THRESHOLD (0.65) sits in the ~0.08 gap between the
worst real paraphrase (0.72) and the best hallucinated line (0.64). On
the real bad output, 63% of sentences fell under it with an unbroken
17-sentence run at the tail -- MAX_UNSUPPORTED_FRACTION and
MIN_CONSECUTIVE_UNSUPPORTED are checked independently since either alone
is already far past a normal summary's signature.

The regex layer exists only for the small set of patterns that need no
semantic judgement at all (a concatenated fake domain is never legitimate
spoken content), not as the primary detector -- per the design brief,
grounding must not rely on a denylist alone.
"""

from dataclasses import dataclass, field
import re
from typing import List, Optional, Sequence

from .summarization_policy import _embed as _embed_sentences

# Calibrated against the real anchor case above -- see module docstring.
SENTENCE_GROUNDING_THRESHOLD = 0.65
MAX_UNSUPPORTED_FRACTION = 0.30
MIN_CONSECUTIVE_UNSUPPORTED = 4

# Below this many sentences, per-sentence similarity is too noisy to judge
# (a single short sentence can legitimately paraphrase its source down to
# ~0.6-0.7 similarity without being hallucinated).
MIN_SENTENCES_FOR_GROUNDING_CHECK = 4

# Three or more dot-separated alphanumeric segments ("tomtom.tom.com",
# "tomahrahn.tomarhin.tomam...") never occurs in real spoken transcripts --
# no semantic judgement needed, this alone is decisive.
_DOMAIN_GARBAGE_RE = re.compile(r'\b[a-zA-Z0-9]+(?:\.[a-zA-Z0-9]+){2,}\b')

# The exact literal boilerplate observed in the anchor case. A weak,
# supporting signal only (kept short and literal on purpose) -- NOT relied
# on as the primary detector.
_BOILERPLATE_PHRASES = (
    "mail online",
    "back to the page",
    "back to homepage",
    "back to the front page",
)


def _sentence_split(text: str) -> List[str]:
    from .summarization_service import _split_sentences
    return _split_sentences(text)


@dataclass
class GroundingResult:
    is_grounded: bool
    reasons: List[str] = field(default_factory=list)
    unsupported_fraction: float = 0.0
    longest_unsupported_run: int = 0
    unsupported_sentences: List[str] = field(default_factory=list)


def _pattern_reasons(summary_text: str) -> List[str]:
    reasons = []

    domain_hits = _DOMAIN_GARBAGE_RE.findall(summary_text)
    if domain_hits:
        reasons.append(f"domain-like garbage: {domain_hits[:3]}")

    low = summary_text.lower()
    phrase_hits = [p for p in _BOILERPLATE_PHRASES if p in low]
    if phrase_hits:
        reasons.append(f"navigation boilerplate phrase(s): {phrase_hits}")

    # "back to" repeated 3+ times reads as site-navigation drift; real
    # spoken content essentially never says it that often in one summary.
    back_to_count = low.count("back to")
    if back_to_count >= 3:
        reasons.append(f"'back to' repeated {back_to_count}x")

    return reasons


def check_grounding(
    summary_text: str,
    source_text: str,
    embedder=None,
) -> GroundingResult:
    """
    Is `summary_text` actually supported by `source_text` (the exact text
    that was fed into BART)?

    Cheap, deterministic, no extra LLM call: pattern tripwires plus
    per-sentence cosine similarity against the source using the existing
    SBERT singleton.
    """
    reasons = _pattern_reasons(summary_text)

    summary_sentences = _sentence_split(summary_text)
    source_sentences = _sentence_split(source_text)

    if len(summary_sentences) < MIN_SENTENCES_FOR_GROUNDING_CHECK or not source_sentences:
        return GroundingResult(is_grounded=not reasons, reasons=reasons)

    source_vectors = _embed_sentences(source_sentences, embedder)
    summary_vectors = _embed_sentences(summary_sentences, embedder)

    if source_vectors is None or summary_vectors is None:
        # Embedding unavailable -- fail open on the semantic check (the
        # pattern check above still applies) rather than blocking a job.
        return GroundingResult(is_grounded=not reasons, reasons=reasons)

    best_sims = summary_vectors @ source_vectors.T
    best_sims = best_sims.max(axis=1)

    unsupported_flags = best_sims < SENTENCE_GROUNDING_THRESHOLD
    unsupported_count = int(unsupported_flags.sum())
    unsupported_fraction = unsupported_count / len(summary_sentences)

    longest_run = 0
    current_run = 0
    for flag in unsupported_flags:
        current_run = current_run + 1 if flag else 0
        longest_run = max(longest_run, current_run)

    if unsupported_fraction > MAX_UNSUPPORTED_FRACTION:
        reasons.append(
            f"{unsupported_fraction:.0%} of sentences unsupported by source "
            f"(> {MAX_UNSUPPORTED_FRACTION:.0%})"
        )
    if longest_run >= MIN_CONSECUTIVE_UNSUPPORTED:
        reasons.append(
            f"{longest_run} consecutive unsupported sentences "
            f"(>= {MIN_CONSECUTIVE_UNSUPPORTED})"
        )

    unsupported_sentences = [
        s for s, flag in zip(summary_sentences, unsupported_flags) if flag
    ]

    return GroundingResult(
        is_grounded=not reasons,
        reasons=reasons,
        unsupported_fraction=unsupported_fraction,
        longest_unsupported_run=longest_run,
        unsupported_sentences=unsupported_sentences,
    )


# =====================================================
# NAMED-ENTITY GROUNDING
# =====================================================
#
# check_grounding() scores whole sentences, so it is blind to a third failure
# that real jobs hit: BART-large-CNN (fine-tuned on CNN/DailyMail news) wraps
# REAL transcript content in INVENTED news-style attributions. Anchor case
# (Tim Urban + Brene Brown TED talks, 5-min merge):
#     "Bob Greene says the Monkey has no memory of the past ..."      (0.78)
#     "CNN's John Sutter says people who have a strong sense ..."     (0.72)
#     '... a book called "The Power of the Heart" She says ...'        (0.68)
# Every sentence cleared the 0.65 similarity threshold because most of its
# words are real, yet "Bob Greene", "CNN", "John Sutter" and "The Power of the
# Heart" occur 0 times in either transcript. Names are exactly what a reader
# trusts most, so any sentence naming a person/organisation/title that the
# source never mentions is dropped -- deterministic, no extra model call.

# Lower-case words allowed inside a capitalised title ("Power of the Heart").
_NAME_CONNECTORS = {"of", "the", "and", "de", "da", "van", "von", "der", "la", "le", "al", "bin"}
_WORD_RE = re.compile(r"[A-Za-z\u00C0-\u024F][A-Za-z\u00C0-\u024F'\u2019\-.]*")


# "Cameron says ..." opens a sentence with a single capital that the rule in
# _name_candidates would wave through as an ordinary sentence start. An
# attribution verb right after a sentence-initial word marks it as a speaker
# name, so it must be grounded like any other name.
_ATTRIBUTION_VERBS = {
    "says", "said", "explains", "explained", "argues", "argued", "notes", "noted",
    "believes", "believed", "thinks", "thought", "tells", "told", "describes",
    "described", "shares", "shared", "adds", "added", "claims", "claimed",
    "recalls", "recalled", "admits", "admitted", "reveals", "revealed", "warns",
    "warned", "suggests", "suggested", "asks", "asked", "states", "stated",
    "emphasizes", "emphasized", "mentions", "mentioned", "reflects", "reflected",
}
# Sentence-initial subjects that are not names.
_NON_NAME_SUBJECTS = {
    "he", "she", "they", "it", "we", "you", "everyone", "someone", "speaker",
    "narrator", "host", "presenter", "author", "people", "one", "who", "this",
    "that", "these", "those", "there", "here", "nobody", "anyone",
}


def _fold(text: str) -> str:
    import unicodedata
    text = unicodedata.normalize("NFKD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


def _clean_word(word: str) -> str:
    word = re.sub(r"['\u2019]s$", "", word)      # possessive: CNN's -> CNN
    return word.strip(".-'\u2019")


def _is_capitalised(word: str) -> bool:
    return bool(word) and word[0].isupper()


def _name_candidates(sentence: str) -> List[str]:
    """Name-like spans: multi-word capitalised runs, acronyms, and capitalised
    words that are not simply the first word of the sentence."""
    words = [_clean_word(w) for w in _WORD_RE.findall(sentence)]
    words = [w for w in words if w]
    names, run, run_start = [], [], 0

    def flush(next_word: str = ""):
        caps = [w for w in run if _is_capitalised(w)]
        while run and not _is_capitalised(run[-1]):
            run.pop()
        if not caps:
            return
        span = " ".join(run)
        single = len(caps) == 1
        if single:
            word = caps[0]
            if word in ("I",) or word.startswith(("I'", "I\u2019")):
                return
            is_acronym = len(word) >= 2 and word.isupper()
            if run_start == 0 and not is_acronym:
                is_attribution = (
                    len(run) == 1
                    and next_word.lower() in _ATTRIBUTION_VERBS
                    and next_word == next_word.lower()
                    and word.lower() not in _NON_NAME_SUBJECTS
                )
                if not is_attribution:
                    return  # ordinary sentence-initial capital ("The", "When")
        names.append(span)

    for i, word in enumerate(words):
        if _is_capitalised(word):
            if not run:
                run_start = i
            run.append(word)
        elif run and word.lower() in _NAME_CONNECTORS:
            run.append(word)
        else:
            flush(word)
            run = []
    flush()
    return names


def unsupported_names(sentence: str, source_text: str) -> List[str]:
    """Names in `sentence` that never appear in `source_text`."""
    source = f" {_fold(source_text)} "
    missing = []
    for name in _name_candidates(sentence):
        folded = _fold(name)
        # Drop a leading article so "The Power of the Heart" is matched as a phrase.
        folded = re.sub(r"^(the|a|an) ", "", folded)
        if folded and f" {folded} " not in source:
            missing.append(name)
    return missing


# The name check above ignores pronouns, so BART's "..., he says." and "She
# says ..." pass it, though a talk is one speaker talking and "She says she was
# auditioned" credits the story to the wrong person. Only verbs that merely
# report speech are removed: dropping "she thought" or "he believes" would
# change what the sentence claims.
_REPORTING_VERBS = r"(?:says|said|adds|added|explains|explained|notes|noted|argues|argued|claims|claimed)"
# After a quote "she writes" only credits the quote; leading "He wrote 90 pages" is an act.
_QUOTE_CREDIT_VERBS = r"(?:says|said|adds|added|explains|explained|notes|noted|argues|argued|claims|claimed|writes|wrote)"
_LEADING_ATTRIBUTION = re.compile(
    rf"(^|(?<=[.!?]\s))((he|she|they)\s+({_REPORTING_VERBS}))(\s+that)?,?\s+(\w)", re.I)
# A closing quote may sit between the comma and the credit, and the credit may
# run on: '"...a bento box," she says of her social work career.'
_TRAILING_ATTRIBUTION = re.compile(
    rf",([\"”'’]?)\s*((he|she|they)\s+({_QUOTE_CREDIT_VERBS}))(\s+of\s[^.!?\"”]*)?(?=\s*[.!?,])", re.I)
_REPEATED_ITEM = re.compile(r"\b([A-Za-z][A-Za-z'\-]*), \1\b", re.I)


def strip_unsupported_attributions(summary_text: str, source_text: str):
    """Remove pronoun speech attributions and doubled list items that the source
    never says. Returns (text, changed)."""
    source = f" {_fold(source_text)} "

    def said_in_source(phrase: str) -> bool:
        return f" {_fold(phrase)} " in source

    def leading(m):
        if said_in_source(m.group(2)):
            return m.group(0)
        return m.group(1) + m.group(6).upper()

    def trailing(m):
        return m.group(0) if said_in_source(m.group(2)) else m.group(1)

    def repeated(m):
        return m.group(0) if said_in_source(f"{m.group(1)} {m.group(1)}") else m.group(1)

    text = _LEADING_ATTRIBUTION.sub(leading, summary_text)
    text = _TRAILING_ATTRIBUTION.sub(trailing, text)
    text = _REPEATED_ITEM.sub(repeated, text)
    return text, text != summary_text


def _unattested_subjects(sentence: str, source: str, speakers: str = "") -> List[str]:
    """Names that act in `sentence` ("Guttag started", "Grimson says") without the
    source ever putting that name before that word. Checked where a name is the
    subject: opening the sentence, or followed by a speech verb anywhere.

    A speaker named in the video's title is exempt: the model turning Tim Urban's
    "I" into "Tim Urban" in his own talk is true. A run opening with an article
    ("The Monkey") names a thing or character, not a person who could be
    misattributed."""
    found = []
    for name in _name_candidates(sentence):
        if re.match(r"(?:the|a|an)\s", name, re.I) or (speakers and f" {_fold(name)} " in speakers):
            continue
        # A name the source never mentions is drop_sentences_with_unsupported_names'
        # case; here only people the source does mention can be misattributed.
        if f" {_fold(name)} " not in source:
            continue
        for m in re.finditer(rf"(?<![\w'’]){re.escape(name)}\s+([a-z][a-z'’]*)", sentence):
            verb = m.group(1)
            if f" {_fold(f'{name} {verb}')} " in source:
                continue
            if verb in _ATTRIBUTION_VERBS:
                found.append(f"{name} {verb}")      # "Grimson says": never said so
            elif not sentence[:m.start()].strip(" \"'“") and _first_person_claim(sentence[m.end(1) - len(verb):], source):
                found.append(f"{name} {verb}")      # the speaker's "I started" given to Guttag
    return found


def _is_first_person(preceding: List[str]) -> bool:
    """["i"], ["we"], or a contraction folded apart: ["i", "ve"], ["we", "re"]."""
    if preceding[-1:] and preceding[-1] in ("i", "we"):
        return True
    return len(preceding) >= 2 and preceding[-1] in ("ve", "m", "d", "ll", "re") and preceding[-2] in ("i", "we")


def _first_person_claim(predicate: str, source: str) -> bool:
    """Whether the source says `predicate` ("started working in ...") only in the
    first person. A name standing in for "she" ("Gillian Lynne was a dancer") is
    usually right; one standing in for "I" credits the speaker's words to someone
    else."""
    words = _fold(predicate).split()[:3]
    if len(words) < 2:
        return False
    phrase = " ".join(words)
    contexts = [source[max(0, m.start() - 12):m.start()].split()
                for m in re.finditer(rf"(?<= ){re.escape(phrase)}(?= )", source)]
    return bool(contexts) and all(_is_first_person(c) for c in contexts)


def drop_sentences_with_unattested_subjects(summary_text: str, source_text: str, speaker_text: str = ""):
    """The name check passes a sentence whose people are all in the source but are
    made to do what the source never has them do: an abstractive model swaps the
    speaker's "I" for a name it saw nearby. `speaker_text` is the videos' titles.
    Return (kept_text, dropped) where `dropped` lists (sentence, name-verb pairs)."""
    source = f" {_fold(source_text)} "
    speakers = f" {_fold(speaker_text)} " if speaker_text else ""
    kept, dropped = [], []
    for sentence in _sentence_split(summary_text):
        missing = _unattested_subjects(sentence, source, speakers)
        if missing:
            dropped.append((sentence, missing))
        else:
            kept.append(sentence)
    return " ".join(kept).strip(), dropped


def drop_sentences_with_unsupported_names(summary_text: str, source_text: str):
    """Return (kept_text, dropped) where `dropped` lists (sentence, names)."""
    kept, dropped = [], []
    for sentence in _sentence_split(summary_text):
        missing = unsupported_names(sentence, source_text)
        if missing:
            dropped.append((sentence, missing))
        else:
            kept.append(sentence)
    return " ".join(kept).strip(), dropped


# =====================================================
# CONTRADICTION CHECK
# =====================================================
#
# Cosine similarity and name checks both pass a sentence that reuses the
# source's words with the meaning flipped. Anchor case (job f3906d13, TED talk
# RcGyVTAoXEU): the talk says heavy stress raised the risk of dying by 43%
# "but that was only true for the people who also believed that stress is
# harmful"; the summary said "people who believe stress is harmful for their
# health are no more likely to die". An NLI cross-encoder reads the source
# passage as premise and the summary sentence as hypothesis; a sentence that
# some nearby passage contradicts and none supports is not published.
#
# The claim and its qualifier often sit in consecutive caption sentences, so
# premises are short windows of consecutive source sentences, not single ones.

import logging
import threading

logger = logging.getLogger(__name__)

NLI_MODEL_NAME = "cross-encoder/nli-deberta-v3-xsmall"
NLI_LABELS = ("contradiction", "entailment", "neutral")   # order from the model card
CONTRADICTION_THRESHOLD = 0.80
SUPPORT_THRESHOLD = 0.50
PREMISE_WINDOW = 3          # consecutive source sentences per premise
# A qualifier often sits beside, not inside, the closest passage (anchor case:
# the contradicting windows ranked 4th-6th by similarity).
PREMISES_PER_SENTENCE = 6   # closest windows checked for each summary sentence
# Unpunctuated auto-captions split into run-on "sentences"; a replacement far
# longer than the sentence it stands in for would blow the summary's length.
MAX_REPLACEMENT_LENGTH_RATIO = 2.0
# Bounds the check's CPU time and peak memory: DeBERTa attention grows with the
# square of the input, and run-on caption windows can be very long.
NLI_MAX_TOKENS = 256
NLI_BATCH_SIZE = 8

_nli_model = None
_nli_lock = threading.Lock()


def get_nli_model():
    """Shared CPU cross-encoder, or None when it cannot be loaded."""
    global _nli_model
    if _nli_model is None:
        with _nli_lock:
            if _nli_model is None:
                try:
                    from sentence_transformers import CrossEncoder
                    from ..core.config import get_hf_token
                    token = get_hf_token()
                    # Local cache first (no network round trip); download only if missing.
                    try:
                        _nli_model = CrossEncoder(NLI_MODEL_NAME, device="cpu", token=token,
                                                  max_length=NLI_MAX_TOKENS, local_files_only=True)
                    except Exception:
                        _nli_model = CrossEncoder(NLI_MODEL_NAME, device="cpu", token=token,
                                                  max_length=NLI_MAX_TOKENS)
                except Exception:
                    logger.exception("Contradiction check unavailable: could not load %s", NLI_MODEL_NAME)
                    return None
    return _nli_model


def _window_starts(count: int) -> range:
    return range(max(1, count - PREMISE_WINDOW + 1))


def _premise_windows(source_sentences: Sequence[str]) -> List[str]:
    return [" ".join(source_sentences[i:i + PREMISE_WINDOW]) for i in _window_starts(len(source_sentences))]


@dataclass
class ContradictedSentence:
    sentence: str
    premise: str
    contradiction: float
    replacement: Optional[str]


def replace_contradicted_sentences(summary_text: str, source_text: str, embedder=None, nli=None):
    """Return (text, contradicted).

    A contradicted sentence is replaced by the source sentence closest to it
    (the speaker's own words on the same point), or dropped when that sentence
    is already in the output or is a run-on caption far longer than it.
    Fails open, with an error logged, when the embedder or NLI model is
    unavailable or the model call fails (e.g. out of memory).
    """
    import numpy as np

    summary_sentences = _sentence_split(summary_text)
    source_sentences = _sentence_split(source_text)
    if not summary_sentences or not source_sentences:
        return summary_text, []
    nli = nli or get_nli_model()
    if nli is None:
        return summary_text, []
    windows = _premise_windows(source_sentences)
    vectors = _embed_sentences(list(summary_sentences) + list(source_sentences), embedder)
    if vectors is None:
        logger.error("Contradiction check skipped: sentence embedder unavailable")
        return summary_text, []
    n, w = len(summary_sentences), len(windows)
    summary_vecs, source_vecs = vectors[:n], vectors[n:]
    # A window's direction is the sum of its sentences' (one embedding pass, not two).
    window_vecs = np.stack([source_vecs[i:i + PREMISE_WINDOW].sum(axis=0) for i in _window_starts(len(source_sentences))])
    window_vecs /= np.maximum(np.linalg.norm(window_vecs, axis=1, keepdims=True), 1e-9)

    k = min(PREMISES_PER_SENTENCE, w)
    closest = np.argsort(-(summary_vecs @ window_vecs.T), axis=1)[:, :k]
    pairs = [(windows[j], sentence) for sentence, row in zip(summary_sentences, closest) for j in row]
    try:
        scores = np.asarray(nli.predict(pairs, apply_softmax=True, batch_size=NLI_BATCH_SIZE,
                                        show_progress_bar=False)).reshape(n, k, len(NLI_LABELS))
    except Exception:
        logger.exception("Contradiction check skipped: NLI model call failed")
        return summary_text, []
    c, e = NLI_LABELS.index("contradiction"), NLI_LABELS.index("entailment")

    kept, contradicted = [], []
    best_source = (summary_vecs @ source_vecs.T).argmax(axis=1)
    for i, sentence in enumerate(summary_sentences):
        worst = int(scores[i, :, c].argmax())
        if scores[i, worst, c] >= CONTRADICTION_THRESHOLD and scores[i, :, e].max() < SUPPORT_THRESHOLD:
            from .text_normalization import NON_SPEECH_CUE
            replacement = " ".join(NON_SPEECH_CUE.sub(" ", source_sentences[int(best_source[i])]).split())
            too_long = len(replacement.split()) > MAX_REPLACEMENT_LENGTH_RATIO * len(sentence.split())
            if too_long or replacement in kept:
                replacement = None
            else:
                kept.append(replacement)
            contradicted.append(ContradictedSentence(
                sentence=sentence, premise=windows[int(closest[i, worst])],
                contradiction=round(float(scores[i, worst, c]), 3), replacement=replacement))
        else:
            kept.append(sentence)
    return " ".join(kept).strip(), contradicted
