"""Text about a job that is safe to show a user.

The pipeline writes progress and failure text for operators: video ids, model
names, exception strings, JSON payloads. That stays in the database and the logs.
Everything the API returns for display goes through this module, so a page can
never show it, whatever the pipeline writes in future.
"""
import json
import re
from typing import Optional

GENERIC_ERROR = "Something went wrong while creating this summary. Please try again."
GENERIC_WARNING = "Part of this summary could not be created."

# One plain sentence per pipeline status. Unknown statuses fall back to WORKING.
WORKING = "Working on your summary."
STAGE_TEXT = {
    "pending": "Getting ready to start.",
    "queued": "Waiting for another summary to finish. Yours starts automatically.",
    "transcribing": "Collecting the captions for your videos.",
    "analyzing": "Working out the topics and structure.",
    "generating_video": "Choosing the strongest moments.",
    "fusing": "Choosing the strongest moments.",
    "video_ready": "The highlight video is ready. Writing the summary.",
    "summarizing": "Writing the summary.",
    "enriching": "Adding chapters and key takeaways.",
    "generating_voice": "Creating the narration.",
    "completed": "Your summary is ready!",
    "partial_success": "Your summary is ready, with some parts missing.",
    "error": "This summary could not be created.",
    "cancelled": "This summary was cancelled.",
}
# Statuses whose message the pipeline writes for the user as a final outcome.
_OUTCOME_STATUSES = {"completed", "partial_success", "error", "cancelled"}
# Written for users, and more specific than the status sentence.
_PASS_THROUGH = {"Waiting for another summary to finish before starting."}

_KNOWN_ERRORS = (
    ("WORKER_INTERRUPTED", "This summary was interrupted by a server restart. Please start it again."),
    ("Could not download any source videos", "The source videos could not be downloaded. Please try again later."),
    ("Timeout", "This took too long and was stopped. Please try again."),
)
# "Video stitching failed: <exception>" keeps its readable half.
_FAILED_PREFIX = re.compile(r"^([A-Z][A-Za-z ]{3,60} failed)\b")

# Anything that is code rather than prose: structure characters, identifiers, paths.
_CODE_CHARS = re.compile(r"[{}\[\]<>\\=_|`]|/\w|\w/|::|\bTraceback\b|\b\w*(Error|Exception)\b")
# A token with a digit inside letters or a capital mid-word ("IzuiuRgwwrc", "ukzFI9rgwfU", uuids).
_ID_LIKE = re.compile(r"\b(?=\w*[a-z])(?=\w*(?:\d|[a-z][A-Z]))[\w-]{8,}\b")
_ERROR_LEAD = re.compile(r"^\s*error\s*:\s*", re.IGNORECASE)


def is_readable(text: str) -> bool:
    """True when the text reads as a sentence for a person, with nothing raw in it."""
    text = (text or "").strip()
    if not text or len(text) > 240:
        return False
    return not (_CODE_CHARS.search(text) or _ID_LIKE.search(text))


def stage_text(status, raw: Optional[str] = None) -> str:
    """The progress line for a job in this status."""
    status = getattr(status, "value", status) or ""
    raw = (raw or "").strip()
    if raw in _PASS_THROUGH:
        return raw
    if status in _OUTCOME_STATUSES:
        cleaned = _ERROR_LEAD.sub("", raw)
        if is_readable(cleaned):
            return cleaned[:1].upper() + cleaned[1:]
    return STAGE_TEXT.get(status, WORKING)


def friendly_error(raw: Optional[str]) -> Optional[str]:
    """A failure reason a user can act on; None when the job has no error."""
    if not raw:
        return None
    text = str(raw).strip()
    if text.startswith("{"):
        try:
            message = json.loads(text).get("message")
        except (ValueError, AttributeError):
            message = None
        return message if isinstance(message, str) and is_readable(message) else GENERIC_ERROR
    for marker, replacement in _KNOWN_ERRORS:
        if text.startswith(marker):
            return replacement
    return text if is_readable(text) else GENERIC_ERROR


def friendly_warning(raw: Optional[str]) -> Optional[str]:
    """Warnings are joined with ' | ' by the pipeline; keep the readable ones, soften the rest."""
    if not raw:
        return None
    parts = []
    for part in str(raw).split(" | "):
        part = part.strip()
        if not part:
            continue
        if not is_readable(part):
            failed = _FAILED_PREFIX.match(part)
            part = f"{failed.group(1)}." if failed else GENERIC_WARNING
        if part not in parts:
            parts.append(part)
    return " ".join(parts) or None
