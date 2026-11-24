# VidFusion — Rules for Claude Code

YouTube search, multi-video merge, summarisation, transcripts, chat and reels.
React (CRA) frontend in `src/`, FastAPI backend in `backend/`.

## Hard rules — never violate

1. **Prove a bug before fixing it.** Reproduce it first (test, script, or browser), fix, then re-run the same repro. No fixes for hypothetical issues.
2. **Authorization and limits live in code, not in prompts or the UI.** Auth, rights checks, source limits, budgets and retry caps are enforced in the backend (`backend/api/*`, `backend/services/rights_service.py`). A UI check alone is not enforcement.
3. **Summaries must be grounded in the transcript.** Never invent names, facts or quotes. Grounding checks (`backend/services/grounding_check.py`) are a constraint, not a suggestion.
4. **Never commit, push, deploy, or touch secrets.** `.env`, `cookies.txt` and API keys are never read casually, printed, or committed. Edit `.env.example` for new keys.
5. **Never touch uncommitted work you didn't write.** The working tree often has in-progress edits. Check `git status` first.

## Conventions

- Treat jobs, retries and background work as at-least-once. Name the idempotency key (see `backend/services/job_recovery.py`, `backend/core/redis_queue.py`).
- Every external call (YouTube, Gemini, Ollama, Whisper download, yt-dlp) needs a timeout.
- A failure the code survives is still logged. No empty `except: pass` or swallowed `.catch()` around real work.
- Model output that code depends on is parsed and validated, not trusted. Valid output is not correct output: check score and length distributions on real data.
- Mocked tests prove orchestration only. Say so, and report real-pipeline runs separately.
- New backend tests go in `backend/tests/`; frontend tests sit beside the code (`*.test.js`).
- Keep comments to non-obvious *why*. No history, no restating code. Don't create new `.md` reports unless asked.

## Engineering process

- Before significant work, read `.claude/engineering-context.md`. The code is the source of truth; docs here (`README.md`, `SEMANTIC_PIPELINE.md`, audit reports) may be stale.
- Smallest correct change. Reuse existing services before adding new ones.
- Frontend changes: verify in the browser, not only with unit tests.
- Report only what was actually run and its result; list what is unverified.

## QA scope

Test core features only: search, merge, summary, player, transcript, chat, reels. Skip peripheral pages.

## Repo hygiene

- Generated proof screenshots, audit JSONs and `scratch*.py` files in the repo root are throwaway. Don't add more; put new ones in `scratch/` or `test-artifacts/`.
- `legacy_archive/` is old code. Don't read, import from, or edit it unless asked.
