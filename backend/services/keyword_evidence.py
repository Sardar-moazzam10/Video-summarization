"""Which pieces of the selected videos are about each requested keyword.

One rule, used by the length check, clip selection, clip labels and the written
summary, so they cannot disagree:

  a piece is evidence for a keyword when the keyword is spoken in it (any common
  word form), or when the keyword fits the piece clearly better than every other
  topic the same videos talk about.

The rival topics come from the videos' own subtitles, so nothing here knows any
subject. A keyword that is the subject of a whole video (searching "SQL joins" on
a joins tutorial) would lose every piece to its narrower subtopics; for such a
video the contest is skipped and the pieces about the keyword are kept.
"""
from __future__ import annotations

import math
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence

import numpy as np

RULE_VERSION = "contrastive-v1"

MAX_KEYWORDS = 30
MAX_KEYWORD_CHARS = 80

# A keyword must fit a piece this much better (cosine) than the best rival topic.
WIN_MARGIN = 0.02
# Within this distance below the margin a piece is a near miss: it can stand as a
# "weak match" for a keyword that has no clear evidence anywhere.
WEAK_BAND = 0.02
# A rival this close to a keyword is another name for it ("deque" / "double-ended
# queue"), not a competitor.
COPY_SIMILARITY = 0.90
RIVAL_LIMIT = 40
# Said once, a keyword is evidence only when the piece does not clearly belong to
# another topic ("the array" in a circular-queue walkthrough is not about arrays).
SPOKEN_ONCE_SLACK = 0.03

_WORD = re.compile(r"[a-z0-9]+(?:['’][a-z]+)?")
_CONTRACTION = re.compile(r"['’]")
_HAS_WORD_CHAR = re.compile(r"\w", re.UNICODE)


class KeywordInputError(ValueError):
    """A keyword list the server refuses, with a message the user can act on."""


def clean_keywords(values: Sequence) -> List[str]:
    """Trimmed, de-duplicated (case-insensitive) keywords, or KeywordInputError.

    Enforced on the server for every keyword request, whatever the page sent.
    """
    seen, out = set(), []
    for value in values or []:
        text = " ".join(str(value).split())
        if not text or text.casefold() in seen:
            continue
        if not any(ch.isalnum() for ch in text):
            raise KeywordInputError(f"“{text[:20]}” has no letters or numbers. Please type a word.")
        if len(text) > MAX_KEYWORD_CHARS:
            raise KeywordInputError(
                f"Each keyword can be at most {MAX_KEYWORD_CHARS} characters. "
                f"“{text[:30]}…” is {len(text)}."
            )
        seen.add(text.casefold())
        out.append(text)
    if len(out) > MAX_KEYWORDS:
        raise KeywordInputError(f"Please use at most {MAX_KEYWORDS} keywords (you sent {len(out)}).")
    return out


def _tokens(text: str) -> List[str]:
    return _WORD.findall((text or "").casefold().replace("-", " "))


def _word_form(token: str) -> str:
    """One token with its common plural/possessive endings, as a regex."""
    stem = re.escape(token)
    return rf"{stem}(?:s|es|['’]s)?"


def spoken_pattern(keyword: str) -> Optional[re.Pattern]:
    """Matches the keyword as whole words, in plural forms, with at most one word
    between its words ("left outer join" for "left join"). "dequeue" does not
    match "deque": every word must end where the keyword's word ends."""
    words = _tokens(keyword)
    if not words:
        return None
    gap = r"(?:[\s\-]+[a-z0-9]+)?[\s\-]+"
    body = gap.join(_word_form(word) for word in words)
    return re.compile(rf"(?<![a-z0-9]){body}(?![a-z0-9])")


def spoken_count(keyword: str, text: str) -> int:
    pattern = spoken_pattern(keyword)
    return len(pattern.findall((text or "").casefold().replace("-", " "))) if pattern else 0


def spoken_in(keyword: str, text: str) -> bool:
    return spoken_count(keyword, text) > 0


# --- rival topics -----------------------------------------------------------

def _stopwords() -> frozenset:
    from sklearn.feature_extraction.text import ENGLISH_STOP_WORDS
    spoken_filler = {
        "yeah", "okay", "ok", "gonna", "wanna", "like", "just", "really", "actually",
        "basically", "right", "thing", "things", "lot", "lots", "guys", "today",
        "video", "videos", "lecture", "let", "lets", "know", "going", "want", "need",
        "say", "said", "says", "use", "used", "using", "make", "makes", "way", "ways",
        "look", "example", "examples", "number", "numbers", "time", "times", "good",
        "new", "great", "kind", "sort", "type", "types", "means", "mean", "called",
        "simply", "case", "cases", "point", "points", "different", "same", "people",
        "work", "works", "following", "first", "second", "third", "now", "also", "one",
        "two", "three", "four", "five", "yes", "well", "see", "um", "uh", "hey",
    }
    return frozenset(ENGLISH_STOP_WORDS) | frozenset(spoken_filler)


def video_topics(texts: Sequence[str], limit: int = RIVAL_LIMIT) -> List[str]:
    """Phrases the videos talk about, most specific first.

    Two- and three-word phrases that recur ("inner join", "circular queue") and
    single words that are concentrated in part of the material rather than spread
    evenly ("union" is a topic, "select" is everywhere). Nothing is subject-specific.
    """
    stop = _stopwords()
    docs = [_tokens(text) for text in texts if text]
    if not docs:
        return []
    count: Counter = Counter()
    present: Counter = Counter()
    for words in docs:
        seen = set()
        for n in (1, 2, 3):
            for i in range(len(words) - n + 1):
                gram = words[i:i + n]
                if gram[0] in stop or gram[-1] in stop or any(
                        len(w) < 3 or w.isdigit() or _CONTRACTION.search(w) for w in gram):
                    continue
                if n > 1 and any(w in stop for w in gram):
                    continue
                phrase = " ".join(gram)
                count[phrase] += 1
                seen.add(phrase)
        present.update(seen)
    n_docs = len(docs)
    scored = []
    for phrase, freq in count.items():
        if freq < 2:
            continue
        spread = present[phrase] / n_docs
        n_words = phrase.count(" ") + 1
        if n_words == 1 and spread > 0.6:
            continue
        specificity = math.log(1 + n_docs / present[phrase])
        scored.append((freq * specificity * (1.6 if n_words > 1 else 1.0), phrase))
    scored.sort(reverse=True)
    out: List[str] = []
    for _, phrase in scored:
        # "inner join" already stands for "inner join syntax"; keep the shorter one.
        if any(phrase.startswith(kept + " ") or phrase.endswith(" " + kept) for kept in out):
            continue
        out.append(phrase)
        if len(out) >= limit:
            break
    return out


# --- the rule ------------------------------------------------------------------

@dataclass
class KeywordEvidence:
    """Per piece: keywords with evidence, the best-fitting one, near misses."""
    matches: List[List[str]]
    owner: List[Optional[str]]
    near_miss: List[List[str]]
    margins: np.ndarray                       # pieces x keywords: keyword score - best rival
    mentions: np.ndarray = None               # pieces x keywords: times the keyword is said
    main_subject: Dict[str, List[str]] = field(default_factory=dict)   # keyword -> video ids
    rivals: List[str] = field(default_factory=list)
    # (video id, keyword index) -> the score a main-subject video's piece must reach
    typical: Dict = field(default_factory=dict)
    rule_version: str = RULE_VERSION


def _unit(matrix) -> np.ndarray:
    values = np.atleast_2d(np.asarray(matrix, dtype=float))
    return values / np.maximum(np.linalg.norm(values, axis=1, keepdims=True), 1e-9)


def judge_pieces(
    segments: Sequence,
    keywords: Sequence[str],
    segment_vectors,
    encode,
    margin: float = WIN_MARGIN,
    titles: Optional[Dict[str, str]] = None,
    rivals: Optional[Sequence[str]] = None,
    typical: Optional[Dict] = None,
) -> KeywordEvidence:
    """Apply the rule to every piece. `encode(list_of_texts) -> vectors`.

    `rivals` and `typical` re-judge pieces (final clips after their boundaries
    moved) against the rival topics and main-subject bar the job was judged with;
    otherwise both come from the pieces themselves. The bar is a median over the
    whole video, so taken from only the selected clips it would reject half of them."""
    keywords = list(keywords)
    n = len(segments)
    if not keywords or not n:
        return KeywordEvidence([[] for _ in range(n)], [None] * n, [[] for _ in range(n)],
                               np.zeros((n, len(keywords))))
    seg = _unit(segment_vectors)
    texts = [getattr(s, "text", "") or "" for s in segments]
    if rivals is None:
        rivals = video_topics(texts)
    rivals = [r for r in rivals if r.casefold() not in {k.casefold() for k in keywords}]
    key = _unit(encode(keywords))
    riv = _unit(encode(rivals)) if rivals else np.zeros((0, seg.shape[1]))

    key_scores = seg @ key.T                                   # pieces x keywords
    riv_scores = seg @ riv.T if len(rivals) else np.zeros((n, 0))
    copies = (key @ riv.T >= COPY_SIMILARITY) if len(rivals) else np.zeros((len(keywords), 0), bool)
    # A rival inside the keyword ("left" in "left join") is part of it, not a competitor.
    for k, keyword in enumerate(keywords):
        padded = f" {' '.join(_tokens(keyword))} "
        for r, rival in enumerate(rivals):
            if f" {' '.join(_tokens(rival))} " in padded:
                copies[k, r] = True

    margins = np.zeros((n, len(keywords)))
    for k in range(len(keywords)):
        rival_mask = ~copies[k]
        best_rival = (riv_scores[:, rival_mask].max(axis=1) if rival_mask.any()
                      else np.full(n, -1.0))
        margins[:, k] = key_scores[:, k] - best_rival

    main_subject = _main_subject_videos(segments, keywords, titles or {})
    mentions = np.array([[spoken_count(keyword, text) for keyword in keywords] for text in texts])
    video_of = [getattr(segment, "video_id", "") for segment in segments]
    # In a video about the keyword, its more-on-topic half is kept without a contest.
    if typical is None:
        typical = {
            (video, k): float(np.median([key_scores[i, k] for i in range(n) if video_of[i] == video]))
            for k, keyword in enumerate(keywords) for video in main_subject.get(keyword, ())
        }
    else:
        typical = {key: value for key, value in typical.items() if key[0] in set(video_of)}

    def evidence(i: int, k: int) -> bool:
        if mentions[i, k] >= 2 or margins[i, k] >= margin:
            return True
        if mentions[i, k] == 1 and margins[i, k] >= -SPOKEN_ONCE_SLACK:
            return True
        return (video_of[i], k) in typical and key_scores[i, k] >= typical[(video_of[i], k)]

    matches, owner, near = [], [], []
    for i in range(n):
        hit = [keyword for k, keyword in enumerate(keywords) if evidence(i, k)]
        miss = [keyword for k, keyword in enumerate(keywords)
                if keyword not in hit and (margins[i, k] >= margin - WEAK_BAND or mentions[i, k] == 1)]
        matches.append(hit)
        near.append(miss)
        if hit:
            index = {keyword: k for k, keyword in enumerate(keywords)}
            owner.append(max(hit, key=lambda keyword: (
                (video_of[i], index[keyword]) in typical, int(mentions[i, index[keyword]]),
                float(key_scores[i, index[keyword]]))))
        else:
            owner.append(None)
    return KeywordEvidence(matches, owner, near, margins, mentions, main_subject, rivals, typical)


def _main_subject_videos(segments, keywords, titles: Dict[str, str]) -> Dict[str, List[str]]:
    """Videos whose title names the keyword: the keyword is what the whole video is
    about, so its pieces are not made to compete with the video's own subtopics."""
    out: Dict[str, List[str]] = {}
    for video in dict.fromkeys(getattr(segment, "video_id", "") for segment in segments):
        title = titles.get(video) or ""
        for keyword in keywords:
            if title and spoken_in(keyword, title):
                out.setdefault(keyword, []).append(video)
    return out


def keyword_coverage(segments: Sequence, keywords: Sequence[str], evidence: KeywordEvidence) -> List[Dict]:
    """Per keyword: found (clear evidence), weak (only near misses) or not_found,
    with the seconds of material and the strongest piece."""
    out = []
    for k, keyword in enumerate(keywords):
        owned = [i for i, owner in enumerate(evidence.owner) if owner == keyword]
        hits = owned or [i for i, m in enumerate(evidence.matches) if keyword in m]
        near = [i for i, m in enumerate(evidence.near_miss) if keyword in m]
        if hits:
            status, rows = "found", hits
        elif near:
            status, rows = "weak", near
        else:
            out.append({"keyword": keyword, "status": "not_found", "seconds": 0.0, "videos": []})
            continue
        best = max(rows, key=lambda i: (int(evidence.mentions[i, k]), float(evidence.margins[i, k])))
        out.append({
            "keyword": keyword,
            "status": status,
            "seconds": round(sum(_duration(segments[i]) for i in rows), 1),
            "videos": list(dict.fromkeys(getattr(segments[i], "video_id", "") for i in rows)),
            "best_index": best,
        })
    return out


def _duration(segment) -> float:
    return max(0.0, float(getattr(segment, "end_time", 0.0)) - float(getattr(segment, "start_time", 0.0)))
