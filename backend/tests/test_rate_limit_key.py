"""Ordinary traffic is limited per signed-in user, not per IP.

Reproduced with a load test first: 10 users behind one IP making 8 requests each
had 20 of 80 rejected with 429 under the per-IP limit.
"""
from datetime import timedelta

from backend.core.security import create_access_token, create_refresh_token
from backend.main import general_rate_limit_key, is_auth_rate_limited

IP = "203.0.113.7"


def bearer(token: str) -> str:
    return f"Bearer {token}"


def test_two_users_behind_one_ip_get_separate_buckets():
    a = create_access_token({"sub": "user-a", "user_id": "user-a"})
    b = create_access_token({"sub": "user-b", "user_id": "user-b"})
    assert general_rate_limit_key(bearer(a), IP) == "user:user-a"
    assert general_rate_limit_key(bearer(b), IP) == "user:user-b"


def test_one_user_keeps_one_bucket_across_ips_and_tokens():
    first = create_access_token({"sub": "user-a", "user_id": "user-a"})
    second = create_access_token({"sub": "user-a", "user_id": "user-a"}, expires_delta=timedelta(minutes=5))
    assert general_rate_limit_key(bearer(first), IP) == general_rate_limit_key(bearer(second), "198.51.100.9")


def test_anonymous_forged_and_expired_tokens_fall_back_to_the_ip():
    expired = create_access_token({"sub": "user-a", "user_id": "user-a"}, expires_delta=timedelta(seconds=-5))
    for header in (None, "", "Bearer", "Bearer not.a.token", "Basic abc", bearer(expired),
                   bearer("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.forged")):
        assert general_rate_limit_key(header, IP) == IP


def test_refresh_tokens_do_not_earn_a_user_bucket():
    refresh = create_refresh_token({"sub": "user-a", "user_id": "user-a"})
    assert general_rate_limit_key(bearer(refresh), IP) == IP


def test_sign_in_attempts_stay_on_the_per_ip_bucket():
    assert is_auth_rate_limited("/api/v1/auth/login", "POST")
    assert not is_auth_rate_limited("/api/v1/auth/user-history", "POST")


def test_rate_limited_response_tells_the_client_how_long_to_wait(monkeypatch):
    from fastapi.testclient import TestClient
    from backend import main

    monkeypatch.setattr(main.settings, "RATE_LIMIT_PER_MINUTE", 1)
    main.rate_limit_store.clear()
    client = TestClient(main.app)
    client.get("/api/v1/auth/users")
    r = client.get("/api/v1/auth/users")
    main.rate_limit_store.clear()
    assert r.status_code == 429
    assert 1 <= int(r.headers["retry-after"]) <= 61
    assert r.json()["retry_after"] == int(r.headers["retry-after"])
