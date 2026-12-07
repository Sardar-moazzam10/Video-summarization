"""How much of the selected videos is actually about the requested keywords.

A keyword summary can only be as long as the material that discusses the keyword.
This measures that material with the same evidence rule the pipeline uses to label
clips, so the lengths offered in the picker, the lengths the API accepts and the
labels on the finished clips cannot disagree.
"""
from typing import Callable, Dict, List, Sequence

import numpy as np

# A keyword summary may run a little past the measured material: clips are widened
# to sentence boundaries, and a short bridge between two keyword passages is useful.
CAPACITY_HEADROOM = 1.15
# Below this there is not enough on the keyword to make a summary at all.
MIN_KEYWORD_SECONDS = 120.0


def keyword_scores(vectors: np.ndarray, keyword_vectors: np.ndarray) -> np.ndarray:
    """Cosine similarity, one row per segment and one column per keyword."""
    seg = np.atleast_2d(np.asarray(vectors, dtype=float))
    key = np.atleast_2d(np.asarray(keyword_vectors, dtype=float))
    seg = seg / np.maximum(np.linalg.norm(seg, axis=1, keepdims=True), 1e-9)
    key = key / np.maximum(np.linalg.norm(key, axis=1, keepdims=True), 1e-9)
    return seg @ key.T


def measure_keyword_capacity(
    segments: Sequence,
    keywords: Sequence[str],
    scores: np.ndarray,
    evidence: Callable[[Sequence[str], Sequence[float], str], List[str]],
) -> Dict:
    """Seconds of source material with evidence for each keyword, and for any of them.

    `scores` is the segments x keywords similarity matrix; `evidence` is the
    pipeline's own evidence rule.
    """
    per_keyword = {keyword: 0.0 for keyword in keywords}
    per_video: Dict[str, float] = {}
    matched_indices = []
    total = 0.0
    for index, segment in enumerate(segments):
        matched = evidence(keywords, scores[index], getattr(segment, "text", ""))
        if not matched:
            continue
        matched_indices.append(index)
        seconds = max(0.0, float(segment.end_time) - float(segment.start_time))
        total += seconds
        video_id = getattr(segment, "video_id", "")
        per_video[video_id] = per_video.get(video_id, 0.0) + seconds
        for keyword in matched:
            per_keyword[keyword] += seconds
    return {
        "seconds": round(total, 1),
        "per_keyword": {keyword: round(value, 1) for keyword, value in per_keyword.items()},
        "per_video": {video: round(value, 1) for video, value in per_video.items()},
        "matched_indices": matched_indices,
    }


def lengths_keyword_can_fill(keyword_seconds: float, lengths_minutes: Sequence[int]) -> List[int]:
    """The summary lengths this much keyword material can fill.

    When there is real material but less than the shortest length needs, the
    shortest length stays available and the summary is as long as the material.
    """
    usable = float(keyword_seconds) * CAPACITY_HEADROOM
    fits = [minutes for minutes in sorted(lengths_minutes) if minutes * 60 <= usable]
    if not fits and lengths_minutes and float(keyword_seconds) >= MIN_KEYWORD_SECONDS:
        return [min(lengths_minutes)]
    return fits
