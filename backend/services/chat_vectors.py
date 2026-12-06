"""Stored chat passage vectors, one document per video.

Encoding a transcript's passages took 20-45 s on our CPU (75 s to 3 min while a
summary was being made), and it used to happen on the user's first chat
question. Vectors are now encoded once per video, by the worker after a job
completes, and read back here.

The document id is the video, the model and a hash of the passage texts, so a
changed transcript, passage size or model never reuses old vectors, and writing
the same document twice (a retried job) is harmless.
"""
import asyncio
import hashlib
import logging
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List

import numpy as np
from bson import Binary

logger = logging.getLogger(__name__)

COLLECTION = "chat_passage_vectors"


def vectors_id(video_id: str, model_name: str, texts: List[str]) -> str:
    digest = hashlib.sha256("\x1f".join(texts).encode("utf-8")).hexdigest()[:32]
    return f"{video_id}:{model_name}:{digest}"


async def passage_vectors(
    collection: Any,
    model_name: str,
    passages: List[Dict[str, Any]],
    encode: Callable[[List[str]], Any],
) -> np.ndarray:
    """Vectors for `passages` in their order; stored vectors are reused, missing ones encoded and stored.

    `encode` is a blocking function (it runs in a thread). A failed read or write
    is logged and the vectors are encoded instead: chat still answers, only slower.
    """
    by_video: Dict[str, List[int]] = {}
    for i, passage in enumerate(passages):
        by_video.setdefault(passage["video_id"], []).append(i)

    parts: Dict[str, np.ndarray] = {}
    for video_id, rows in by_video.items():
        texts = [passages[i]["text"] for i in rows]
        doc_id = vectors_id(video_id, model_name, texts)
        stored = None
        try:
            stored = await collection.find_one({"_id": doc_id})
        except Exception as exc:
            logger.warning("Chat vectors for %s could not be read (%s); encoding them", video_id, exc)
        if stored and stored.get("count") == len(texts):
            parts[video_id] = np.frombuffer(stored["vectors"], dtype=np.float32).reshape(len(texts), stored["dim"])
            continue
        vectors = np.asarray(await asyncio.to_thread(encode, texts), dtype=np.float32)
        parts[video_id] = vectors
        try:
            await collection.replace_one({"_id": doc_id}, {
                "_id": doc_id, "video_id": video_id, "model": model_name,
                "count": len(texts), "dim": int(vectors.shape[1]),
                "vectors": Binary(vectors.tobytes()),
                "created_at": datetime.now(timezone.utc),
            }, upsert=True)
        except Exception as exc:
            logger.warning("Chat vectors for %s could not be stored (%s)", video_id, exc)

    dim = next(iter(parts.values())).shape[1] if parts else 0
    out = np.empty((len(passages), dim), dtype=np.float32)
    for video_id, rows in by_video.items():
        out[rows] = parts[video_id]
    return out
