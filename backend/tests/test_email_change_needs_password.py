"""The email is where password resets go, so changing it is taking over the
account. Reproduced 2026-12-05: PUT /auth/user/update/qa_release_u1 with only an
access token and {"email": "attacker-owned@example.com"} returned 200."""
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from backend.api.auth import get_auth_service
from backend.core.security import get_current_user
from backend.main import app

URL = "/api/v1/auth/user/update/alice"


def _client(principal, password_ok=True):
    service = AsyncMock()
    service.get_user.return_value = {"username": "alice", "email": "alice@example.com"}
    service.verify_user_password.return_value = password_ok
    service.update_user.return_value = {"success": True, "message": "User updated successfully", "newUsername": "alice"}
    app.dependency_overrides[get_auth_service] = lambda: service
    app.dependency_overrides[get_current_user] = lambda: principal
    return TestClient(app), service


def teardown_function():
    app.dependency_overrides.clear()


ALICE = {"username": "alice", "role": "user"}


def test_own_email_change_without_password_is_refused():
    client, service = _client(ALICE)
    r = client.put(URL, json={"email": "attacker@example.com"})
    assert r.status_code == 400
    assert "password" in r.json()["message"].lower()
    service.update_user.assert_not_called()


def test_own_email_change_with_wrong_password_is_refused():
    client, service = _client(ALICE, password_ok=False)
    r = client.put(URL, json={"email": "attacker@example.com", "currentPassword": "guess"})
    assert r.status_code == 400
    service.update_user.assert_not_called()


def test_own_email_change_with_password_saves_without_storing_the_password():
    client, service = _client(ALICE)
    r = client.put(URL, json={"email": "new@example.com", "currentPassword": "right"})
    assert r.status_code == 200
    saved = service.update_user.call_args.args[1]
    assert saved == {"email": "new@example.com"}


def test_name_change_or_unchanged_email_needs_no_password():
    client, service = _client(ALICE)
    r = client.put(URL, json={"firstName": "Al", "email": "Alice@Example.com "})
    assert r.status_code == 200
    service.verify_user_password.assert_not_called()


def test_admin_changing_someone_elses_email_needs_no_password():
    client, service = _client({"username": "root", "role": "admin"})
    r = client.put(URL, json={"email": "fixed@example.com"})
    assert r.status_code == 200
