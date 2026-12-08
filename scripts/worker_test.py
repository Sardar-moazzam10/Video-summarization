"""Manual check of the Redis merge worker: does it take the jobs, how fast, how much memory.

Start the app with the worker first (scripts/start-all.ps1), then:

    $env:VF_LOGIN="..."; $env:VF_PASSWORD="..."
    .venv\\Scripts\\python.exe scripts\\worker_test.py              # alone, pair, long
    .venv\\Scripts\\python.exe scripts\\worker_test.py --tests alone

Tests
    alone   one 10-minute summary through the worker
    pair    two 10-minute summaries at the same time (different videos)
    long    one 30-minute summary (the biggest job)

Every job is checked in Redis to see whether the worker really ran it: without a
live worker the backend runs the job itself and it still "works". Results are
printed and appended to test-artifacts/worker-test.jsonl. It measures; it changes nothing.
"""
import argparse
import json
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import httpx
import psutil
import redis

sys.path.insert(0, str(Path(__file__).parent))
from duration_matrix import API, DONE, FAILED, FIXTURES, JOB_TIMEOUT_SECONDS, POLL_SECONDS, login, measure  # noqa: E402

REDIS_HOST = os.environ.get("REDIS_HOST", "127.0.0.1")
REDIS_PORT = int(os.environ.get("REDIS_PORT", "6381"))
HEALTH_KEY = "arq:queue:health-check"
# Same videos and lengths without the worker, measured on 2026-11-25.
WITHOUT_WORKER_SECONDS = {("single-title", 10): 223, ("multi-title", 10): 217, ("single-title", 30): 488}
TESTS = {
    "alone": [("single-title", 10)],
    "pair": [("single-title", 10), ("multi-title", 10)],
    "long": [("single-title", 30)],
}


class MemoryWatch:
    """Lowest free memory and highest worker memory while a test runs."""

    def __init__(self):
        self.lowest_free_mb = None
        self.worker_peak_mb = 0
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        while not self._stop.is_set():
            free = psutil.virtual_memory().available / 1048576
            self.lowest_free_mb = free if self.lowest_free_mb is None else min(self.lowest_free_mb, free)
            for proc in psutil.process_iter(["name", "cmdline", "memory_info"]):
                try:
                    if "merge_worker" in " ".join(proc.info["cmdline"] or []):
                        self.worker_peak_mb = max(self.worker_peak_mb, proc.info["memory_info"].rss / 1048576)
                except (psutil.Error, TypeError):
                    continue
            self._stop.wait(5)

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, *_):
        self._stop.set()
        self._thread.join(timeout=10)


def ran_in_worker(queue: redis.Redis, job_id: str) -> bool:
    """ARQ keeps a key per job it was given (queued, running, or finished within the hour)."""
    return any(queue.exists(f"arq:{kind}:{job_id}") for kind in ("job", "in-progress", "result"))


def run_job(token: str, queue: redis.Redis, label: str, minutes: int) -> dict:
    headers = {"Authorization": f"Bearer {token}"}
    body = {**FIXTURES[label], "target_duration_minutes": minutes, "generate_audio": False, "generate_video": True}
    row = {"type": label, "minutes": minutes}
    started = time.monotonic()
    with httpx.Client(timeout=60.0) as client:
        res = client.post(f"{API}/api/v1/merge", json=body, headers=headers)
        if res.status_code != 200:
            return {**row, "status": f"refused {res.status_code}", "reason": res.text[:200]}
        job_id = res.json()["job_id"]
        time.sleep(2)
        row.update({"job": job_id, "in_worker": ran_in_worker(queue, job_id)})
        status = {}
        while time.monotonic() - started < JOB_TIMEOUT_SECONDS:
            time.sleep(POLL_SECONDS)
            try:
                status = client.get(f"{API}/api/v1/merge/{job_id}", headers=headers).json()
            except httpx.HTTPError as exc:
                print(f"    poll failed ({exc}); retrying", flush=True)
                continue
            if status.get("status") in DONE | FAILED:
                break
        row.update({"status": status.get("status", "unknown"), "wall_seconds": round(time.monotonic() - started)})
        if status.get("status") in FAILED:
            return {**row, "reason": status.get("error")}
        if status.get("status") not in DONE:
            return {**row, "status": f"timeout while {status.get('status')}"}
        result = client.get(f"{API}/api/v1/merge/{job_id}/result", headers=headers).json()
        return {**row, **measure(result, status, minutes, body["video_ids"])}


def report(test: str, rows: list, watch: MemoryWatch) -> None:
    print(f"\n=== {test} ===")
    for row in rows:
        before = WITHOUT_WORKER_SECONDS.get((row["type"], row["minutes"]))
        where = "worker" if row.get("in_worker") else "BACKEND (worker did not take it)"
        print(f"  {row['type']} {row['minutes']} min: {row['status']}, {row.get('wall_seconds', '-')}s "
              f"(without worker: {before}s), length {row.get('length_pct')}%, ran in: {where}")
        if row.get("reason"):
            print(f"     reason: {row['reason']}")
    print(f"  lowest free memory: {watch.lowest_free_mb:.0f} MB, worker peak: {watch.worker_peak_mb:.0f} MB")
    if watch.lowest_free_mb < 700:
        print("  WARNING: free memory went under 700 MB. MongoDB crashed near this level before.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--tests", nargs="+", choices=list(TESTS), default=list(TESTS))
    parser.add_argument("--out", default="test-artifacts/worker-test.jsonl")
    args = parser.parse_args()

    queue = redis.Redis(host=REDIS_HOST, port=REDIS_PORT, socket_timeout=5)
    try:
        worker_alive = bool(queue.exists(HEALTH_KEY))
    except redis.RedisError as exc:
        sys.exit(f"Cannot reach Redis on {REDIS_HOST}:{REDIS_PORT} ({exc}). Run scripts/start-all.ps1 first.")
    if not worker_alive:
        sys.exit("Redis is up but no worker has reported in. Wait a minute after the worker window says "
                 "'ready and listening', then run this again.")
    print(f"Worker is alive on Redis {REDIS_HOST}:{REDIS_PORT}. "
          f"Free memory now: {psutil.virtual_memory().available / 1048576:.0f} MB")

    with httpx.Client(timeout=60.0) as client:
        token = login(client)

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    for test in args.tests:
        jobs = TESTS[test]
        print(f"\nrunning '{test}': {', '.join(f'{label} {minutes} min' for label, minutes in jobs)} ...", flush=True)
        with MemoryWatch() as watch, ThreadPoolExecutor(max_workers=len(jobs)) as pool:
            rows = list(pool.map(lambda job: run_job(token, queue, *job), jobs))
        report(test, rows, watch)
        with out.open("a", encoding="utf-8") as handle:
            for row in rows:
                handle.write(json.dumps({"test": test, **row, "lowest_free_mb": round(watch.lowest_free_mb),
                                         "worker_peak_mb": round(watch.worker_peak_mb)}) + "\n")
        with httpx.Client(timeout=60.0) as client:  # a long test can outlive the access token
            token = login(client)

    print("\nDone. Send me the lines above, or the file", out)


if __name__ == "__main__":
    main()
