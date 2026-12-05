"""The name a summary goes by in the Library and the reel source list."""
import re
from typing import Dict, Iterable

# What an entry is called before anything better is known.
PLACEHOLDER = re.compile(r"^Summary of \d+ videos?$")


def summary_title(video_ids: Iterable[str], titles: Dict[str, str]) -> str:
    ids = list(dict.fromkeys(video_ids))
    names = [titles[v] for v in ids if titles.get(v)]
    if not names:
        return f"Summary of {len(ids)} video{'s' if len(ids) != 1 else ''}"
    return names[0] if len(names) == 1 else f"{names[0]} + {len(names) - 1} more"


def source_titles(job: dict) -> Dict[str, str]:
    """video_id -> title from the job's rights snapshot ({"sources": [{"source_id", "title"}]})."""
    titles: Dict[str, str] = {}
    for src in ((job.get("rights_snapshot") or {}).get("sources") or []):
        if isinstance(src, dict) and src.get("source_id") and src.get("title"):
            titles[src["source_id"]] = src["title"]
    return titles
