from unittest.mock import patch

import numpy as np

from backend.services import semantic_segmenter as seg


class FakeCollection:
    def __init__(self):
        self.docs = {}

    def find_one(self, query):
        return self.docs.get(query["_id"])

    def replace_one(self, query, doc, upsert=False):
        self.docs[query["_id"]] = doc


class CountingEmbedder:
    def __init__(self):
        self.calls = 0

    def encode(self, texts, **kwargs):
        self.calls += 1
        rng = np.random.default_rng(len(texts))
        return rng.normal(size=(len(texts), 8)).astype(np.float32)


def lines(n=40):
    return [{"text": f"Sentence number {i} talks about topic {i // 10} in detail.", "start": i * 4.0, "duration": 4.0}
            for i in range(n)]


def run(collection, embedder):
    with patch("backend.core.database.get_sync_database", return_value={seg.SEGMENT_STORE_COLLECTION: collection}):
        return seg.build_semantic_segments(lines(), "vid", 20.0, 90.0, embedder)


def test_a_second_process_reads_stored_segments_instead_of_segmenting():
    collection, first, second = FakeCollection(), CountingEmbedder(), CountingEmbedder()
    seg.enable_segment_store()
    try:
        made = run(collection, first)
        seg.clear_segment_cache()  # a different process has its own memory
        read = run(collection, second)
    finally:
        seg.enable_segment_store(False)
    assert first.calls > 0 and second.calls == 0
    assert [(s.start_time, s.end_time, s.text) for s in read] == [(s.start_time, s.end_time, s.text) for s in made]
    for a, b in zip(made, read):
        np.testing.assert_array_equal(a.embedding, b.embedding)
        assert a.embedding.dtype == b.embedding.dtype
        assert [x.text for x in a.sentences] == [x.text for x in b.sentences]


def test_store_is_off_unless_enabled():
    collection = FakeCollection()
    seg.clear_segment_cache()
    run(collection, CountingEmbedder())
    assert collection.docs == {}


def test_an_unreadable_store_still_segments():
    class Broken(FakeCollection):
        def find_one(self, query):
            raise RuntimeError("mongo down")
    embedder = CountingEmbedder()
    seg.clear_segment_cache()
    seg.enable_segment_store()
    try:
        out = run(Broken(), embedder)
    finally:
        seg.enable_segment_store(False)
    assert out and embedder.calls > 0
