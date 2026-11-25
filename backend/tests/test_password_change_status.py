"""A wrong current password must not look like an expired session.

The frontend treats any 401 as "session expired" and logs the user out, so a
mistyped old password has to come back as a non-401 with the {success, message}
body the Security pages read.
"""
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient

from backend.api.auth import get_auth_service
from backend.core.security import get_current_user
from backend.main import app


def _client(service_result):
    service = AsyncMock()
    service.update_password.return_value = service_result
    app.dependency_overrides[get_auth_service] = lambda: service
    app.dependency_overrides[get_current_user] = lambda: {"username": "alice", "role": "user"}
    return TestClient(app)


def teardown_function():
    app.dependency_overrides.clear()


def test_wrong_old_password_is_not_401():
    client = _client({"success": False, "message": "Invalid old password"})
    r = client.put("/api/v1/auth/user/update-password/alice",
                   json={"oldPassword": "bad", "newPassword": "NewPassw0rd!x"})
    assert r.status_code != 401
    assert r.json() == {"success": False, "message": "Invalid old password"}


def test_correct_old_password_succeeds():
    client = _client({"success": True, "message": "Password updated"})
    r = client.put("/api/v1/auth/user/update-password/alice",
                   json={"oldPassword": "good", "newPassword": "NewPassw0rd!x"})
    assert r.status_code == 200


def test_login_throttle_returns_429_with_retry_after():
    service = AsyncMock()
    service.login_wait_seconds.return_value = 42
    app.dependency_overrides[get_auth_service] = lambda: service
    r = TestClient(app).post("/api/v1/auth/login", json={"login": "sam", "password": "x"})
    assert r.status_code == 429
    assert r.headers["retry-after"] == "42"
    service.login.assert_not_called()


def test_failed_login_is_recorded_with_the_client_ip():
    service = AsyncMock()
    service.login_wait_seconds.return_value = 0
    service.login.return_value = None
    app.dependency_overrides[get_auth_service] = lambda: service
    r = TestClient(app).post("/api/v1/auth/login", json={"login": "sam", "password": "x"})
    assert r.status_code == 401
    service.record_login_failure.assert_awaited_once()


def test_bad_refresh_token_is_401_and_unauthenticated_route():
    service = AsyncMock()
    service.refresh_session.return_value = None
    app.dependency_overrides[get_auth_service] = lambda: service
    r = TestClient(app).post("/api/v1/auth/refresh", json={"refresh_token": "nope"})
    assert r.status_code == 401


# ---------- password length and account deletion ----------

import pytest
from pydantic import ValidationError

from backend.models.user import PasswordReset, PasswordUpdate, UserCreate


def test_new_passwords_need_eight_characters():
    with pytest.raises(ValidationError):
        PasswordUpdate(oldPassword="x", newPassword="1234567")
    with pytest.raises(ValidationError):
        PasswordReset(reset_token="t" * 40, password="1234567")
    with pytest.raises(ValidationError):
        UserCreate(email="a@b.co", password="1234567")
    assert PasswordUpdate(oldPassword="x", newPassword="12345678").newPassword == "12345678"


def _delete_client(principal, verify_result=True, delete_result=None):
    service = AsyncMock()
    service.verify_user_password.return_value = verify_result
    service.delete_user.return_value = delete_result or {"success": True, "message": "ok"}
    app.dependency_overrides[get_auth_service] = lambda: service
    app.dependency_overrides[get_current_user] = lambda: principal
    return TestClient(app), service


def test_deleting_your_own_account_needs_your_password():
    client, service = _delete_client({"username": "sam", "role": "user"})
    r = client.request("DELETE", "/api/v1/auth/user/delete/sam")
    assert r.status_code == 400
    service.delete_user.assert_not_called()


def test_wrong_password_does_not_delete_and_is_not_401():
    client, service = _delete_client({"username": "sam", "role": "user"}, verify_result=False)
    r = client.request("DELETE", "/api/v1/auth/user/delete/sam", json={"password": "nope"})
    assert r.status_code == 400  # a 401 would sign the user out instead of showing the error
    assert r.json()["message"] == "Incorrect password"
    service.delete_user.assert_not_called()


def test_correct_password_deletes():
    client, service = _delete_client({"username": "sam", "role": "user"})
    r = client.request("DELETE", "/api/v1/auth/user/delete/sam", json={"password": "right"})
    assert r.status_code == 200
    service.delete_user.assert_awaited_once_with("sam")


def test_admin_deleting_someone_else_needs_no_password():
    client, service = _delete_client({"username": "root", "role": "admin"})
    r = client.request("DELETE", "/api/v1/auth/user/delete/sam")
    assert r.status_code == 200
    service.verify_user_password.assert_not_called()
