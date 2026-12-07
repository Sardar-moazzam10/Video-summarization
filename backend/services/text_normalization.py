"""Small upstream filters for obvious ASR control/noise fragments."""
import re

# Sound cues captioners put in the text, in either bracket style: "[Music]", "(Laughter)".
NON_SPEECH_CUE = re.compile(
    r"[\[(](?:noise|inaudible|music|applause|silence|laughter|laughs|cheering)[\])]", re.I)
_NOISE_TOKEN = NON_SPEECH_CUE
# Captioners mark a change of speaker with ">>"; it is not speech.
SPEAKER_CHANGE = re.compile(r"\s*>>+\s*")
# Stage directions in published transcripts: "(Laughter)", "[Nope!]" (on-screen text). Never speech.
STAGE_CUE = re.compile(r"\s*(?:\[[^\]]{0,120}\]|\((?:laughter|applause|music|laughs|cheering|inaudible|noise|silence)\))", re.IGNORECASE)
SPOKEN_REPEAT = re.compile(r"\b(?!had\b)([A-Za-z'’]{2,}|a)(?:\s+\1\b)+", re.IGNORECASE)
_PUNCT_ONLY = re.compile(r"^[\W_]+$", re.UNICODE)

def sanitize_asr_fragment(value: object) -> str:
    text = SPEAKER_CHANGE.sub(" ", _NOISE_TOKEN.sub(" ", str(value or "")))
    text = " ".join(text.split()).strip(" .,:;!?-–—")
    if not text or _PUNCT_ONLY.fullmatch(text):
        return ""
    return text

def sanitize_asr_items(values, *, min_words: int = 2, limit: int | None = None):
    result = []
    seen = set()
    for value in values or []:
        clean = sanitize_asr_fragment(value)
        if len(clean.split()) < min_words or clean.casefold() in seen:
            continue
        seen.add(clean.casefold())
        result.append(clean)
        if limit is not None and len(result) >= limit:
            break
    return result


# A phrase ends at punctuation or at any word that is not a content word
# (stop word, one-letter word, number), so a phrase is always words the speaker
# said next to each other. Dropping such words *before* joining turned "serve a
# specific purpose" into the chapter title "Serve Specific Purpose".
_PHRASE_BREAK = re.compile(r"[.!?,;:()\[\]\"“”।]+")


def spoken_phrases(text, *, stop_words, content_word, max_words=3):
    """All 1..max_words phrases made only of adjacent content words."""
    out = []
    for piece in _PHRASE_BREAK.split((text or "").lower()):
        run = []
        for word in piece.split() + [""]:  # "" flushes the last run
            if word and word not in stop_words and content_word.fullmatch(word):
                run.append(word)
                continue
            for n in range(1, max_words + 1):
                out.extend(" ".join(run[i:i + n]) for i in range(len(run) - n + 1))
            run = []
    return out


# No apostrophes: contractions ("we're", "i've") are function words, not topics.
_KEYPHRASE_WORD = re.compile(r"[a-z][a-z-]+")
_KEYPHRASE_FILLER = frozenset(
    "like just really going know want need okay actually look looks good say said make thing "
    "things let's you're you'll i'm working turn left right hey hello yes no sir madam bit".split()
)


def _same_word(a, b):
    """'learn' and 'learning' are one word for title purposes."""
    return a == b or (min(len(a), len(b)) >= 4 and (a.startswith(b) or b.startswith(a)))


def _near_repeat(words, other):
    """True when most of `words` already appear in `other` ("machine learn" vs "machine learning")."""
    shared = sum(1 for word in words if any(_same_word(word, o) for o in other))
    return shared / max(len(words), 1) > 0.5


def topic_keyphrase(texts, exclude=()):
    """Choose a source-attested phrase instead of a sentence's first words.

    The phrase that wins is the one the text keeps coming back to: how often it
    is said, times how often its words are said. Counting over all texts
    together (not per text) keeps a 12-word fragment from outweighing a long
    passage, and ties go to the phrase said first, not to the alphabet.
    Phrases in `exclude` (e.g. earlier chapter titles) are skipped.
    """
    from collections import Counter
    from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS
    stop = frozenset(ENGLISH_STOP_WORDS) | _KEYPHRASE_FILLER
    phrases = []
    for text in texts or []:
        if text:
            phrases.extend(spoken_phrases(sanitize_asr_fragment(text), stop_words=stop,
                                          content_word=_KEYPHRASE_WORD))
    said = Counter(phrases)
    first_said = {}
    for position, phrase in enumerate(phrases):
        first_said.setdefault(phrase, position)

    def valid(term):
        words = term.split()
        if len(words) < 2 or len(set(words)) <= max(1, len(words) // 2):
            return False
        if words[0] in {"turn", "go", "come"}:
            return False
        return any(len(word) >= 4 for word in words)

    def score(term):
        words = term.split()
        return said[term] * sum(said[word] for word in words) / len(words)

    taken = [str(item).casefold().split() for item in exclude]
    candidates = [term for term in said if valid(term) and not any(_near_repeat(term.split(), t) for t in taken)]
    if not candidates:
        return ""
    best = max(candidates, key=lambda term: (score(term), -first_said[term]))
    # A phrase never said without the same next/previous word is only part of a
    # name: "rectified linear" is always "rectified linear unit". Said once, that
    # proves nothing, so it needs at least two mentions.
    if said[best] < 2:
        return best
    whole = [term for term in candidates
             if len(term.split()) > len(best.split()) and f" {best} " in f" {term} " and said[term] == said[best]]
    return min(whole, key=lambda term: first_said[term]) if whole else best


# Sentences a summary must not keep, because they are not whole sentences: a
# caption tail ("in Kuna because they drove a Range Rover."), a clause cut
# before its end ("...but the procratinator's.", "maybe not today, but."), or an
# "If..." clause with no main clause. On 341 stored summary sentences
# (2026-12-07) these rules hit 11, all unfinished, and no whole sentence.
_STARTS_LOWERCASE = re.compile(r"^[a-z](?![a-z]*[A-Z])")  # "iPhone" and "eBay" are names
_DANGLING_LAST_WORD = re.compile(r"\b(?:the|a|an|and|but|or|nor|because|than|whose|my|your|their|our|its)\W*$", re.I)
# "..., but the procratinator's." is a contrast with no predicate; "It was her father's." is whole.
_DANGLING_POSSESSIVE = re.compile(
    r"\b(?:but|and|or|while|whereas)\s+(?:the|a|an|my|your|his|her|their|our|its)\s+[\w-]+['’]s\W*$", re.I)
_ONLY_A_SUBORDINATE_CLAUSE = re.compile(r"^(?:if|because|although|though|unless|whereas|while|when|since)\b[^,;:]*$", re.I)
_ABBREVIATION_END = re.compile(r"\b(?:e\.g|i\.e|etc|vs|dr|mr|mrs|ms|st|prof|jr|sr|u\.s)\.$", re.I)
# "No. 5" is a number; "No. So this is what I learned." is two sentences.
_NUMBER_ABBREVIATION_END = re.compile(r"\bno\.$", re.I)


def _summary_sentences(text: str) -> list:
    sentences = []
    # Also after a closing quote: '...strategies." Thank you.' is two sentences.
    for piece in re.split(r"(?<=[.!?])\s+|(?<=[.!?][\"”’'])\s+", text):
        if sentences and (_ABBREVIATION_END.search(sentences[-1])
                          or (_NUMBER_ABBREVIATION_END.search(sentences[-1]) and piece[:1].isdigit())):
            sentences[-1] += " " + piece
        elif piece:
            sentences.append(piece)
    return sentences


def is_unfinished_sentence(sentence: str) -> bool:
    s = sentence.strip()
    return bool(_STARTS_LOWERCASE.match(s) or _DANGLING_LAST_WORD.search(s)
                or _DANGLING_POSSESSIVE.search(s) or _ONLY_A_SUBORDINATE_CLAUSE.match(s))


def drop_unfinished_sentences(text: str) -> str:
    """Remove sentences that are not whole; text made only of them is returned as it was."""
    sentences = _summary_sentences(text)
    whole = [s for s in sentences if not is_unfinished_sentence(s)]
    return " ".join(whole) if whole else text


def sanitize_summary_text(text: str) -> str:
    """Clean punctuation spacing artifacts, deduplicate stuttered words, and ensure complete terminal punctuation."""
    if not text or not str(text).strip():
        return ""
    # 1. Clean spacing before punctuation marks (e.g. "output ." -> "output.")
    cleaned = re.sub(r"\s+([.,!?;:])", r"\1", SPEAKER_CHANGE.sub(" ", STAGE_CUE.sub("", str(text))))
    # 2. Fix multiple redundant periods (e.g. ".. " -> ". ")
    cleaned = re.sub(r"\.{2,}", ".", cleaned)
    # 3. A word said again straight away is a stutter: "aquarium aquarium aquarium",
    # "been been been" (job 30a55e09). Single letters are left alone, so a spelled
    # name like "P P U foam" survives; so is "had had", which is grammar.
    cleaned = SPOKEN_REPEAT.sub(r"\1", cleaned)
    # 4. Collapse multi-spaces
    cleaned = re.sub(r"[ \t]+", " ", cleaned).strip()
    # 5. Ensure complete sentence termination (do not leave trailing incomplete fragment)
    if cleaned and cleaned[-1] not in ".!?…":
        last_punct = max(cleaned.rfind("."), cleaned.rfind("!"), cleaned.rfind("?"))
        if last_punct > 0:
            cleaned = cleaned[:last_punct + 1].strip()
        else:
            cleaned = cleaned + "."
    return drop_unfinished_sentences(cleaned)

