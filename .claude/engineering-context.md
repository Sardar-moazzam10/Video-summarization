# VidFusion engineering context

Read before significant work. **The code is the source of truth; where docs
disagree with it, believe the code and say so.** Items marked (unverified) were
not checked when this file was written; confirm before citing.

## Stack facts (verified from repo files)

- Frontend: React 18 + react-scripts (CRA), `src/`, tests via `npm test`.
- Backend: single FastAPI app, `backend/main.py` (`uvicorn backend.main:app --reload --port 8000`). It replaced the older `auth_backend.py` / `transcript_backend.py` / merge backends in the repo root; those root files are legacy.
- Routers in `backend/api/`: auth, transcript, merge, search, chat, youtube, rights, reel.
- Pipeline logic in `backend/services/` (segmenting, concept extraction, coverage selection, summarisation, grounding check, rights, reels, job recovery, vector store).
- Storage/queue: MongoDB (`MONGODB_URI`), optional Redis queue (`REDIS_QUEUE_ENABLED`). Config in `backend/core/config.py`; keys listed in `.env.example`.
- Models: Gemini (`GEMINI_*`), local Ollama, Whisper, sentence-embedding model loaded once on cold start.

## Test layout traps

- `pytest.ini` sets `testpaths = tests` (root `tests/`), but backend tests live in `backend/tests/`. Run each path explicitly, e.g. `pytest backend/tests` and `pytest tests`.
- Many root `test_*.py` / `scratch*.py` files are ad-hoc scripts, not part of the suite.
- Frontend: `npm test -- --watchAll=false` (CRA otherwise watches).
- Some tests may need models, network or Redis (unverified which). Compare against a clean base-branch run before blaming a change.

## Known risk areas (check new work against these)

- Auth/rights holes: past commits fixed "auth holes" and a YouTube-search auth gap. Every new endpoint needs an explicit auth and rights decision.
- Stuck jobs: past fixes for stuck merges and result pages, and job loss on restart. Any new long-running job needs a terminal state on every path (success, failure, timeout, restart).
- Windows-specific: past failures with video handling and timeouts (yt-dlp, ffmpeg, paths). Test on Windows, not just reasoning.
- Invented content: summaries once contained invented names. Grounding is the guard; don't weaken it.
- Unencoded URLs / user text in links and queries caused a bug. Encode on output.
- Cost/time: Whisper and large-model calls are slow. Every external call needs a timeout and a bounded retry.

## AI lessons (why evals matter here)

- Valid output is not correct output. For summaries, rankers and scorers, look at distributions (identical scores, same length, copied prompt examples) across real videos, not just that parsing succeeded.
- Non-prompt text in a prompt file reaches the model. Keep prompts clean.
- Mocks prove orchestration only. Summary quality, coverage and multilingual behaviour are proven only by running real transcripts. Keep evidence separate: mock vs real run. `evaluate_summary.py` / `evaluation/` are the existing tools (unverified: check before relying on them).
- Hard limits (source count, duration, budget, retries, rights) live in code. The model may interpret content, never enforce limits.

## Summary/merge pipeline checklist

- Does each stage see the real transcript, or a truncated/translated version? Say which.
- Are source limits, duration profiles and coverage targets enforced in code before the model call?
- Failure path: what does the user see, and does the job reach a terminal state?
- Is every output claim traceable to a transcript segment (grounding check)?
- Golden cases: very short video, very long video, no captions (Whisper fallback), non-English/mixed language, unavailable/private video, duplicate sources, restart mid-job, duplicate submit.

## Release checklist

- Any failure on authorization, data integrity or grounding blocks release.
- Untrusted text (video titles, transcripts, comments) must not act as instructions to the model.
- Retries and background jobs are at-least-once: show the idempotency key.
- Unverified third-party behaviour (YouTube, yt-dlp, Gemini) needs a real run before rollout; mark mock-only evidence separately.
- Production changes need explicit approval plus a rollback plan. Don't read secrets as a casual debugging step.

## Verification commands

- Backend: `pytest backend/tests`, `pytest tests`
- Frontend: `npm test -- --watchAll=false`, `npm run build`
- Run: `uvicorn backend.main:app --reload --port 8000` and `npm start`; `restart_backends.ps1` exists for restarts (unverified).

## Environment traps

- The user tests locally unless they say otherwise.
- Working tree usually holds in-progress edits; never revert or reformat files you weren't asked to change.
- Never commit or push without asking.
