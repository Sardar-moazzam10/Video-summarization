import pytest
from backend.main import rate_limit_store

@pytest.fixture(autouse=True)
def reset_rate_limit_store():
    """Ensure in-memory rate limiting does not leak state across test cases."""
    rate_limit_store.clear()
    yield
    rate_limit_store.clear()



@pytest.fixture(autouse=True)
def no_segment_store():
    """Segments are stored in Mongo only by the running app; a test that runs the
    app's startup must not leave that on for the tests after it."""
    from backend.services.semantic_segmenter import enable_segment_store
    enable_segment_store(False)
    yield
    enable_segment_store(False)
