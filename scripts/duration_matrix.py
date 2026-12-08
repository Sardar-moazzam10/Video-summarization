"""Run every summary length against every job type on the real pipeline and record the result.

This is the answer to "do all the options still work?": 5 lengths x 4 job types
(single/multiple videos, by title or by keyword), one real job each, run one after
another against a running backend. It measures; it asserts nothing.

    VF_LOGIN=... VF_PASSWORD=... python scripts/duration_matrix.py
    python scripts/duration_matrix.py --types multi-keyword --minutes 5 30

Results are appended to a JSONL file (default test-artifacts/duration-matrix.jsonl), one
line per job. A combination already in the file is skipped, so an interrupted run
can simply be started again. Use --fresh to ignore earlier lines.

The fixtures are videos whose transcript and source video are already cached locally,
so a run does not depend on YouTube answering. Change FIXTURES for another machine.
"""
import argparse
import json
import os
import sys
import time
from datetime import datetime
from pathlib import Path

import httpx

API = os.environ.get("VF_API", "http://127.0.0.1:8000").rstrip("/")
MINUTES = [5, 10, 15, 20, 30]
POLL_SECONDS = 6
JOB_TIMEOUT_SECONDS = 40 * 60
DONE = {"completed", "partial_success"}
FAILED = {"error", "cancelled"}

# 51-minute lecture; three TED talks, 52 minutes together.
SINGLE = ["h0e2HAPTGF4"]
MULTI = ["iCvmsMzlF7o", "iG9CE55wbtY", "fLJsdqxnZb0"]
FIXTURES = {
    "single-title": {"video_ids": SINGLE, "summary_scope": "overall", "source_scope": "single", "origin": "search"},
    "multi-title": {"video_ids": MULTI, "summary_scope": "overall", "source_scope": "multi", "origin": "search"},
    "single-keyword": {
        "video_ids": SINGLE, "summary_scope": "keyword", "source_scope": "single", "origin": "keyword",
        "summary_query": "sensitivity", "selected_keywords": ["sensitivity"], "style": "educational",
    },
    "multi-keyword": {
        "video_ids": MULTI, "summary_scope": "keyword", "source_scope": "multi", "origin": "keyword",
        "summary_query": "brain", "selected_keywords": ["brain"], "style": "educational",
    },
}


def login(client: httpx.Client) -> str:
    user, password = os.environ.get("VF_LOGIN"), os.environ.get("VF_PASSWORD")
    if not user or not password:
        sys.exit("Set VF_LOGIN and VF_PASSWORD (a normal user account) in the environment.")
    res = client.post(f"{API}/api/v1/auth/login", json={"login": user, "password": password})
    res.raise_for_status()
    return res.json()["access_token"]


def measure(result: dict, status: dict, minutes: int, requested_ids: list) -> dict:
    clips = result.get("highlight_segments") or []
    clip_seconds = sum(float(c.get("end_time", 0)) - float(c.get("start_time", 0)) for c in clips)
    rich = result.get("rich_output") or {}
    timings = status.get("stage_timings_seconds") or {}
    keywords = result.get("selected_keywords") or []
    return {
        "video_seconds": round(clip_seconds, 1),
        "length_pct": round(100 * clip_seconds / (minutes * 60), 1) if clip_seconds else None,
        "clips": len(clips),
        "sources_used": len({c.get("video_id") for c in clips if c.get("video_id")}),
        "sources_requested": len(requested_ids),
        "clips_on_keyword": sum(1 for c in clips if c.get("keyword_matches")) if keywords else None,
        "summary_words": (result.get("metadata") or {}).get("output_words"),
        "takeaways": len(rich.get("key_takeaways") or []),
        "chapters": len(rich.get("chapters") or []),
        "quotes": len(rich.get("best_quotes") or []),
        "summary_unavailable": bool(result.get("summary_unavailable")),
        "has_video": bool(result.get("video_url")),
        "seconds_transcripts": round(timings.get("transcript_acquisition", 0)),
        "seconds_video": round(timings.get("concat_render", 0)),
        "seconds_summary": round(timings.get("bart_summarization", 0)),
        "seconds_enrichment": round(timings.get("total_enrichment", 0)),
    }


def run_one(client: httpx.Client, headers: dict, label: str, minutes: int) -> dict:
    body = {**FIXTURES[label], "target_duration_minutes": minutes, "generate_audio": False, "generate_video": True}
    row = {"type": label, "minutes": minutes, "at": datetime.utcnow().isoformat(timespec="seconds")}
    started = time.monotonic()
    res = client.post(f"{API}/api/v1/merge", json=body, headers=headers)
    if res.status_code != 200:
        detail = res.json().get("detail") if res.headers.get("content-type", "").startswith("application/json") else res.text
        message = detail.get("message") if isinstance(detail, dict) else detail
        return {**row, "status": f"refused {res.status_code}", "reason": str(message)[:200]}
    job_id = res.json()["job_id"]
    status = {}
    while time.monotonic() - started < JOB_TIMEOUT_SECONDS:
        time.sleep(POLL_SECONDS)
        try:
            status = client.get(f"{API}/api/v1/merge/{job_id}", headers=headers).json()
        except httpx.HTTPError as exc:
            # One failed poll is not a failed job; say so and keep waiting.
            print(f"    poll failed ({exc}); retrying", flush=True)
            continue
        if status.get("status") in DONE | FAILED:
            break
    row.update({"job": job_id, "status": status.get("status", "unknown"), "wall_seconds": round(time.monotonic() - started)})
    if status.get("status") not in DONE | FAILED:
        return {**row, "status": f"timeout while {status.get('status')}"}
    if status.get("status") in FAILED:
        return {**row, "reason": status.get("error")}
    result = client.get(f"{API}/api/v1/merge/{job_id}/result", headers=headers).json()
    return {**row, "warning": status.get("warning"), **measure(result, status, minutes, body["video_ids"])}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--types", nargs="+", choices=list(FIXTURES), default=list(FIXTURES))
    parser.add_argument("--minutes", nargs="+", type=int, choices=MINUTES, default=MINUTES)
    parser.add_argument("--out", default="test-artifacts/duration-matrix.jsonl")
    parser.add_argument("--fresh", action="store_true", help="run combinations even if the output file already has them")
    args = parser.parse_args()

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    done = set()
    if out.exists() and not args.fresh:
        for line in out.read_text(encoding="utf-8").splitlines():
            if line.strip():
                row = json.loads(line)
                done.add((row["type"], row["minutes"]))

    with httpx.Client(timeout=60.0) as client:
        token = login(client)
        # Shortest first, so the cheap answers arrive early and a crash costs the least.
        for minutes in sorted(args.minutes):
            for label in args.types:
                if (label, minutes) in done:
                    print(f"skip  {label:15} {minutes:>2} min (already recorded)", flush=True)
                    continue
                print(f"run   {label:15} {minutes:>2} min ...", flush=True)
                try:
                    row = run_one(client, {"Authorization": f"Bearer {token}"}, label, minutes)
                except httpx.HTTPStatusError as exc:
                    if exc.response.status_code != 401:
                        raise
                    token = login(client)  # the access token expired mid-run
                    row = run_one(client, {"Authorization": f"Bearer {token}"}, label, minutes)
                if str(row.get("status", "")).startswith("refused 401"):
                    token = login(client)
                    row = run_one(client, {"Authorization": f"Bearer {token}"}, label, minutes)
                with out.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps(row) + "\n")
                print(f"      -> {row['status']} in {row.get('wall_seconds', 0)}s, "
                      f"video {row.get('video_seconds')}s ({row.get('length_pct')}%), "
                      f"sources {row.get('sources_used')}/{row.get('sources_requested')}", flush=True)


if __name__ == "__main__":
    main()
