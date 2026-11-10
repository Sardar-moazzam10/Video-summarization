"""VidFusion backend package.

Every entry point (``uvicorn backend.main``, ``python -m backend.workers.merge_worker``
and the ``backend.services.whisper_recovery`` subprocess) imports this package
first, so stdio is made UTF-8-safe here once.

Why: on Windows, when stdout/stderr go to a file or pipe (a service, a log
redirect, a background process) Python encodes them as cp1252. Many pipeline
log lines contain characters such as "→" or "❌", and a single such print()
raised UnicodeEncodeError inside semantic selection, which failed the whole
merged-video output. Encoding errors in a log line must never break a job.
"""
import sys


def _make_stdio_utf8_safe() -> None:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is None:
            continue
        try:
            reconfigure(encoding="utf-8", errors="backslashreplace")
        except (ValueError, OSError):
            # Stream already detached/closed or not reconfigurable; leave it.
            pass


_make_stdio_utf8_safe()
