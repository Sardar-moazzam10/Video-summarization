"""Where a moment of a source video plays in the rendered highlight video.

Chapters, quotes and chat citations carry source-video times. The highlight
video is the selected clips joined back to back in list order (see
VideoService.generate_highlight_reel), so the same moment plays at the
clip's position in that list plus the offset inside the clip.
"""
from typing import Any, Dict, Iterable, Optional


def _clip_bounds(clip: Dict[str, Any]):
    start = float(clip.get("start_time", clip.get("start", 0.0)) or 0.0)
    end = float(clip.get("end_time", clip.get("end", start)) or start)
    return start, max(start, end)


def highlight_position(video_id: str, source_seconds: float, clips: Iterable[Dict[str, Any]],
                       *, next_clip_if_cut: bool = False,
                       until_seconds: Optional[float] = None) -> Optional[float]:
    """Seconds into the highlight video where `source_seconds` of `video_id` plays.

    None when that moment is not in the video. With `next_clip_if_cut`, a cut
    moment maps to the start of the next kept clip of the same source (a chapter
    starting just before a kept clip still has somewhere to go). With
    `until_seconds`, the moment is a span: a cut start maps to the first kept
    clip that begins inside the span (a cited passage that runs into a clip).
    """
    offset = 0.0
    following = None  # (source start, highlight position) of the nearest later clip
    for clip in clips or []:
        start, end = _clip_bounds(clip)
        same_source = not video_id or not clip.get("video_id") or clip.get("video_id") == video_id
        if same_source:
            if start <= source_seconds < end:
                return round(offset + (source_seconds - start), 2)
            if start > source_seconds and (following is None or start < following[0]):
                following = (start, offset)
        offset += end - start
    if following is not None and (next_clip_if_cut or (until_seconds is not None and following[0] < until_seconds)):
        return round(following[1], 2)
    return None


def with_highlight_positions(rich_output: Optional[Dict[str, Any]], clips) -> Optional[Dict[str, Any]]:
    """rich_output whose timed chapters also carry `highlight_seconds` (None when
    the chapter's moment is not in the video). Without clips it is unchanged."""
    if not rich_output or not clips or not rich_output.get("chapters"):
        return rich_output
    chapters = []
    for chapter in rich_output["chapters"]:
        chapter = dict(chapter)
        seconds = chapter.get("timestamp_seconds")
        if seconds is not None:
            chapter["highlight_seconds"] = highlight_position(
                chapter.get("video_id") or "", float(seconds), clips, next_clip_if_cut=True)
        chapters.append(chapter)
    return {**rich_output, "chapters": chapters}
