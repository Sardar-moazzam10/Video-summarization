"""/api/v1/search answered every signed-in user from the one shared vector
index, and /search/stats listed every video anyone had summarized, so one user
could see what others worked on. Nothing in the app called it; it is removed.
Chat still uses the index, scoped to the videos of the user's own job."""
from fastapi.testclient import TestClient

from backend.core.security import get_current_user
from backend.main import app


def test_the_cross_user_search_endpoints_do_not_exist():
    app.dependency_overrides[get_current_user] = lambda: {"sub": "u2", "role": "user", "username": "u2"}
    try:
        client = TestClient(app)
        assert client.get("/api/v1/search", params={"q": "creativity"}).status_code == 404
        assert client.get("/api/v1/search/stats").status_code == 404
    finally:
        app.dependency_overrides.clear()
