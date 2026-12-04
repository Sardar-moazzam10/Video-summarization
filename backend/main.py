import os
# Suppress HuggingFace Hub "unauthenticated requests" warning — models are cached locally
os.environ.setdefault("HF_HUB_DISABLE_IMPLICIT_TOKEN", "1")
os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
os.environ.setdefault("HF_HUB_VERBOSITY", "error")

"""
VidFusion API - FastAPI Main Application

Single unified backend replacing:
- auth_backend.py (port 5000)
- transcript_backend.py (port 5001)
- merge_backend.py (port 5002)

Now all in ONE clean FastAPI app.

Run with:
    uvicorn backend.main:app --reload --port 8000
"""
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from contextlib import asynccontextmanager
from collections import defaultdict
import time

from typing import Optional

from .core.config import get_settings
from .core.client_ip import resolve_client_ip
from .core.security import verify_token
from .core.database import close_database
from .core.redis_queue import init_redis_pool, close_redis_pool
from .api import auth, transcript, merge, search, chat, youtube, rights, reel

settings = get_settings()

# Simple in-memory rate limiter
rate_limit_store: dict = defaultdict(list)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Startup and shutdown events"""
    # Startup
    print(f"[OK] {settings.APP_NAME} starting...")
    # Pre-load AI models to eliminate cold start on first merge
    try:
        from .services.summarization_service import _get_pipeline
        _get_pipeline()
        print("[OK] BART summarization model pre-loaded")
    except Exception as e:
        print(f"[WARN] Could not pre-load summarization model: {e}")
    try:
        from .services.fusion_engine import get_sentence_transformer
        get_sentence_transformer()
        print("[OK] Sentence-BERT embedding model pre-loaded")
    except Exception as e:
        print(f"[WARN] Could not pre-load embedding model: {e}")

    # FAISS dimension guard: clear index if it contains an unrecognised embedding dimension.
    # VectorStore._load_or_create() also checks this at runtime, but this guard runs first.
    try:
        import pickle as _pickle, shutil as _shutil
        from pathlib import Path as _Path
        _faiss_dir = _Path("faiss_index")
        if _faiss_dir.exists():
            _meta_path = _faiss_dir / "metadata.pkl"
            if _meta_path.exists():
                _meta = _pickle.load(open(_meta_path, "rb"))
                # embedding_dim is stored in metadata; 384 is correct for MiniLM
                _stored_dim = _meta.get("embedding_dim", 384)
                # Accept 384 (MiniLM), 768 (BGE), and 0 (legacy, no dim saved)
                if _stored_dim not in (384, 768, 0):
                    _shutil.rmtree(_faiss_dir)
                    print(f"[WARN] FAISS index cleared: unexpected embedding_dim={_stored_dim}")
    except Exception as e:
        print(f"[WARN] FAISS dimension check failed: {e}")

    # Audio energy scorer uses ffmpeg + librosa — no model download, no pre-load needed.
    # Source rights compound index initialization (user_id, source_type, source_id)
    try:
        from .services.rights_service import ensure_rights_indexes
        await ensure_rights_indexes()
        print("[OK] Source rights MongoDB compound indexes verified")
    except Exception as e:
        print(f"[WARN] Could not initialize source rights indexes: {e}")

    # ACQ-M1A shadow-observability indexes. Failure is visible but fail-open:
    # acquisition telemetry must never prevent the legacy product from starting.
    try:
        from .services.acquisition_service import ensure_acquisition_indexes
        await ensure_acquisition_indexes()
        print("[OK] Acquisition shadow-observability indexes verified")
    except Exception as e:
        print(f"[WARN] Could not initialize acquisition indexes: {e}")

    try:
        from .core.database import get_database
        from .services.output_task_queue import (
            ensure_output_task_indexes,
            recover_expired_output_tasks,
            recover_prepared_output_dispatches,
        )
        db = await get_database()
        await ensure_output_task_indexes(db)
        recovered_dispatches = await recover_prepared_output_dispatches(db)
        recovered_tasks = await recover_expired_output_tasks(db)
        print(
            "[OK] Durable output-task indexes verified; "
            f"dispatches={recovered_dispatches}; leases={recovered_tasks}"
        )
    except Exception as e:
        print(f"[WARN] Could not initialize output-task indexes: {e}")

    # Process-local jobs are failed only after durable task ownership has been
    # recovered. Manifest-first jobs explicitly owned by output workers are
    # excluded by recover_orphaned_jobs.
    try:
        from .core.database import get_database
        from .services.job_recovery import recover_orphaned_jobs
        db = await get_database()
        recovery = await recover_orphaned_jobs(db["jobs"])
        print(f"[OK] Orphan recovery: {recovery}")
    except Exception as e:
        print(f"[WARN] Could not recover orphaned merge jobs: {e}")

    # Storage hygiene check on boot
    try:
        from .services.storage_hygiene import run_storage_hygiene
        import asyncio
        hygiene_report = await asyncio.to_thread(run_storage_hygiene)
        print(f"[OK] Storage hygiene on boot: {hygiene_report}")
    except Exception as e:
        print(f"[WARN] Storage hygiene initialization error: {e}")

    # Periodic background hygiene worker
    async def _periodic_hygiene():
        while True:
            try:
                await asyncio.sleep(3600)  # Every 1 hour
                from .services.storage_hygiene import run_storage_hygiene
                await asyncio.to_thread(run_storage_hygiene)
            except asyncio.CancelledError:
                break
            except Exception as e:
                print(f"[WARN] Periodic storage hygiene error: {e}")

    hygiene_task = asyncio.create_task(_periodic_hygiene())

    # A job whose worker died mid-run (crash, OOM, a failed terminal write)
    # would otherwise stay "in progress" until the next API restart.
    async def _periodic_stall_sweep():
        from .core.database import get_database
        from .services.job_recovery import STALL_SWEEP_SECONDS, fail_stalled_jobs
        while True:
            try:
                await asyncio.sleep(STALL_SWEEP_SECONDS)
                db = await get_database()
                result = await fail_stalled_jobs(db["jobs"])
                if any(result.values()):
                    print(f"[WARN] Stalled jobs resolved: {result}")
            except asyncio.CancelledError:
                break
            except Exception as e:
                print(f"[WARN] Stalled-job sweep error: {e}")

    stall_task = asyncio.create_task(_periodic_stall_sweep())

    # Redis Queue pool initialization for async worker processing
    try:
        await init_redis_pool()
    except Exception as e:
        print(f"[WARN] Redis Queue initialization error: {e}")

    yield
    # Shutdown
    hygiene_task.cancel()
    stall_task.cancel()
    await close_redis_pool()
    await close_database()
    print("[OK] Shutdown complete")


app = FastAPI(
    title=settings.APP_NAME,
    description="AI-powered YouTube video summarization API",
    version="2.0.0",
    lifespan=lifespan,
    docs_url="/docs",
    redoc_url="/redoc"
)

# CORS - explicit origins + regex to cover any localhost/127.0.0.1 port
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.ALLOWED_ORIGINS,
    allow_origin_regex=r"http://(localhost|127\.0\.0\.1)(:\d+)?",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Retry-After"],  # lets the frontend say how long to wait
)


# Credential endpoints get their own, stricter bucket: login/signup/reset are the
# brute-force targets, and a separate bucket means ordinary traffic cannot lock a
# user out of logging in.
_AUTH_RATE_LIMITED_PATHS = frozenset({
    "/api/v1/auth/login",
    "/api/v1/auth/signup",
    "/api/v1/auth/send-verification-code",
    "/api/v1/auth/verify-code",
    "/api/v1/auth/reset-password",
})
# GETs under /merge/ that start work (yt-dlp probes, transcript fetches) rather than
# reading job state; these must be rate limited like any other expensive call.
_MERGE_EXPENSIVE_GET_SUFFIXES = ("/video-durations", "/preflight")


_RATE_LIMIT_PRUNE_AT = 1000


def is_auth_rate_limited(path: str, method: str) -> bool:
    return method == "POST" and path.rstrip("/") in _AUTH_RATE_LIMITED_PATHS


def request_counts_toward_rate_limit(path: str, method: str) -> bool:
    """Only cheap state reads are exempt. Anything that creates a job or starts
    upstream work (POST/PUT/DELETE under /merge/, preflight, duration probes)
    counts, or an anonymous caller could drive unlimited yt-dlp/Whisper work."""
    if method == "OPTIONS":
        return False
    if path.startswith("/api/v1/transcript/"):
        return False
    if path.startswith("/api/v1/merge/") and method == "GET":
        return path.rstrip("/").endswith(_MERGE_EXPENSIVE_GET_SUFFIXES)
    return True


def general_rate_limit_key(authorization: Optional[str], client_ip: str) -> str:
    """Bucket for ordinary traffic: the signed-in user when the token verifies, else the IP.

    Per-IP alone starves real users: an office behind one NAT (or every user, behind a
    reverse proxy) shares a single 60/min allowance. The token's signature is checked,
    so a caller cannot mint fresh buckets with made-up tokens; those fall back to the IP.
    Sign-in endpoints keep their own per-IP bucket (brute-force protection).
    """
    scheme, _, token = (authorization or "").partition(" ")
    if scheme.lower() == "bearer" and token:
        payload = verify_token(token.strip())
        if payload and payload.get("type") == "access":
            subject = payload.get("user_id") or payload.get("sub") or payload.get("username")
            if subject:
                return f"user:{subject}"
    return client_ip


def _rate_limited_response(request: Request, message: str, retry_after: int = 60) -> JSONResponse:
    origin = request.headers.get("origin", "*")
    return JSONResponse(
        status_code=429,
        content={"detail": message, "retry_after": retry_after},
        headers={
            "Access-Control-Allow-Origin": origin,
            "Access-Control-Allow-Credentials": "true",
            "Access-Control-Expose-Headers": "Retry-After",
            "Retry-After": str(retry_after),
        },
    )


# Rate limiting middleware
@app.middleware("http")
async def rate_limit_middleware(request: Request, call_next):
    """Per-IP, in-memory sliding window (process-local: resets on restart and is
    not shared across instances; see the Redis note in the launch checklist)."""
    client_ip = resolve_client_ip(
        request.client.host if request.client else None,
        request.headers.get("x-forwarded-for"),
        settings.TRUSTED_PROXY_IPS,
    )
    current_time = time.time()
    window_start = current_time - 60  # 1 minute window

    if is_auth_rate_limited(request.url.path, request.method):
        key, limit, message = f"auth:{client_ip}", settings.AUTH_RATE_LIMIT_PER_MINUTE, "Too many sign-in attempts. Please wait a minute."
        counted = True
    else:
        key = general_rate_limit_key(request.headers.get("authorization"), client_ip)
        limit, message = settings.RATE_LIMIT_PER_MINUTE, "Too many requests. Please wait a minute."
        counted = request_counts_toward_rate_limit(request.url.path, request.method)

    if counted:
        hits = [t for t in rate_limit_store.get(key, []) if t > window_start]
        if len(hits) >= limit:
            rate_limit_store[key] = hits
            retry_after = max(1, int(hits[0] + 60 - current_time) + 1)
            return _rate_limited_response(request, message, retry_after)
        hits.append(current_time)
        rate_limit_store[key] = hits

    if len(rate_limit_store) > _RATE_LIMIT_PRUNE_AT:
        for stale in [k for k, v in rate_limit_store.items() if not v or v[-1] <= window_start]:
            del rate_limit_store[stale]  # don't keep an entry per IP ever seen

    try:
        return await call_next(request)
    except BaseException as e:
        import asyncio
        if isinstance(e, asyncio.CancelledError):
            return JSONResponse(status_code=499, content={"detail": "Client Closed Request"})
        raise


# Include routers
app.include_router(auth.router)
app.include_router(transcript.router)
app.include_router(merge.router)
app.include_router(search.router)  # FAISS semantic search
app.include_router(chat.router)  # Chat with video (FAISS + Ollama)
app.include_router(youtube.router)  # Video-title/topic search (signed-in users)
app.include_router(rights.router)  # Rights-aware provenance and gating
app.include_router(reel.router)  # 9:16 Shorts & Reels Studio


@app.api_route("/health", methods=["GET", "HEAD"])
async def health():
    """Health check"""
    return {"status": "healthy"}


# =====================================================
# SINGLE-PORT PRODUCTION SERVING (React SPA)
# =====================================================
from pathlib import Path
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse

def safe_frontend_asset(root: Path, requested: str):
    """Return the file for ``requested`` only if it stays inside ``root``.

    "//etc/passwd", "../.env" or an absolute Windows path make pathlib drop
    or escape the base directory; resolving and checking containment stops
    the SPA fallback from serving arbitrary files.
    """
    root = root.resolve()
    candidate = (root / requested).resolve()
    if candidate.is_relative_to(root) and candidate.is_file():
        return candidate
    return None


_frontend_dir = None
for _candidate in [Path("build"), Path("static")]:
    if _candidate.is_dir() and (_candidate / "index.html").is_file():
        _frontend_dir = _candidate
        break

if _frontend_dir:
    _static_dir = _frontend_dir / "static"
    if _static_dir.is_dir():
        app.mount("/static", StaticFiles(directory=str(_static_dir)), name="static_assets")

    _frontend_root = _frontend_dir.resolve()

    @app.api_route("/", methods=["GET", "HEAD"], include_in_schema=False)
    async def serve_spa_root():
        return FileResponse(str(_frontend_dir / "index.html"))

    @app.api_route("/{full_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def serve_spa_fallback(full_path: str):
        # Do not intercept API, health, docs, or schema routes
        if full_path.startswith("api/") or full_path in ("docs", "redoc", "openapi.json", "health"):
            return JSONResponse(status_code=404, content={"detail": "Not Found"})

        # Serve static assets located in the root of the build folder (e.g. favicon.ico, manifest.json)
        asset_file = safe_frontend_asset(_frontend_root, full_path)
        if asset_file is not None:
            return FileResponse(str(asset_file))

        # Client-side routing fallback (SearchPage, MergedPlayer, History, etc.)
        return FileResponse(str(_frontend_dir / "index.html"))
else:
    @app.get("/")
    async def root():
        """API root endpoint (fallback when frontend build is not present)"""
        return {
            "name": settings.APP_NAME,
            "version": "2.0.0",
            "docs": "/docs",
            "status": "running"
        }


# ===== Run directly =====
if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "backend.main:app",
        host="127.0.0.1",
        port=8000,
        reload=True
    )
