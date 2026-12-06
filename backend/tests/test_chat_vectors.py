import asyncio

import numpy as np

from backend.services.chat_vectors import passage_vectors, vectors_id


class FakeCollection:
    def __init__(self, fail_reads=False):
        self.docs, self.fail_reads = {}, fail_reads

    async def find_one(self, query):
        if self.fail_reads:
            raise RuntimeError("mongo down")
        return self.docs.get(query["_id"])

    async def replace_one(self, query, doc, upsert=False):
        self.docs[query["_id"]] = doc


class CountingEncoder:
    def __init__(self):
        self.calls = []

    def __call__(self, texts):
        self.calls.append(list(texts))
        return np.array([[len(t), i, 1.0] for i, t in enumerate(texts)], dtype=np.float32)


def passages(*items):
    return [{"video_id": v, "text": t} for v, t in items]


def run(coro):
    return asyncio.run(coro)


def test_second_request_reads_stored_vectors_without_encoding():
    col, enc = FakeCollection(), CountingEncoder()
    ps = passages(("a", "one two"), ("a", "three"))
    first = run(passage_vectors(col, "m", ps, enc))
    second = run(passage_vectors(col, "m", ps, enc))
    assert len(enc.calls) == 1
    np.testing.assert_array_equal(first, second)


def test_vectors_come_back_in_passage_order_across_videos():
    col, enc = FakeCollection(), CountingEncoder()
    ps = passages(("a", "aa"), ("b", "bbbb"), ("a", "aaa"))
    run(passage_vectors(col, "m", ps, enc))
    out = run(passage_vectors(col, "m", ps, enc))
    assert out[:, 0].tolist() == [2, 4, 3]


def test_only_the_video_without_stored_vectors_is_encoded():
    col, enc = FakeCollection(), CountingEncoder()
    run(passage_vectors(col, "m", passages(("a", "x y")), enc))
    run(passage_vectors(col, "m", passages(("a", "x y"), ("b", "z")), enc))
    assert enc.calls == [["x y"], ["z"]]


def test_changed_transcript_or_model_never_reuses_old_vectors():
    assert vectors_id("a", "m", ["x"]) != vectors_id("a", "m", ["x", "y"])
    assert vectors_id("a", "m", ["x"]) != vectors_id("a", "other", ["x"])
    col, enc = FakeCollection(), CountingEncoder()
    run(passage_vectors(col, "m", passages(("a", "x")), enc))
    run(passage_vectors(col, "m", passages(("a", "x changed")), enc))
    assert len(enc.calls) == 2


def test_unreadable_store_still_answers_by_encoding():
    enc = CountingEncoder()
    out = run(passage_vectors(FakeCollection(fail_reads=True), "m", passages(("a", "x")), enc))
    assert out.shape == (1, 3) and len(enc.calls) == 1
