"""Account lifecycle against a throwaway local MongoDB (skipped when unreachable).

Covers: deleting an account removes the user's data, renaming keeps the library,
usernames are validated, refresh tokens rotate and can be revoked, and repeated
wrong passwords slow down further guesses without locking the real owner out.
"""
import uuid
from datetime import datetime

import pytest
import pytest_asyncio
from pydantic import ValidationError

from backend.core.security import verify_token
from backend.models.user import UserUpdate
from backend.services import auth_service as auth_service_module
from backend.services.auth_service import AuthService

MONGO_URI = "mongodb://127.0.0.1:27017"
PASSWORD = "CorrectHorse1"


@pytest_asyncio.fixture
async def db():
    from motor.motor_asyncio import AsyncIOMotorClient

    client = AsyncIOMotorClient(MONGO_URI, serverSelectionTimeoutMS=2000)
    try:
        await client.admin.command("ping")
    except Exception:
        client.close()
        pytest.skip("local MongoDB not reachable")
    name = f"vidfusion_test_{uuid.uuid4().hex[:10]}"
    yield client[name]
    await client.drop_database(name)
    client.close()


@pytest_asyncio.fixture
async def service(db):
    return AuthService(db)


async def make_user(service, username="sam", email="sam@example.com"):
    result = await service.create_user(
        {"email": email, "password": PASSWORD, "username": username, "firstName": "S"}
    )
    assert result["success"]
    return await service.users.find_one({"username": username})


# ---------- delete / rename ----------

@pytest.mark.asyncio
async def test_delete_user_removes_their_data_but_not_others(db, service):
    sam = await make_user(service)
    other = await make_user(service, "kim", "kim@example.com")
    for owner in (sam, other):
        await db["history"].insert_one({"username": owner["username"], "type": "search", "query": "q"})
        await db["jobs"].insert_one({"job_id": uuid.uuid4().hex, "user_id": owner["user_id"]})
        await db["reels"].insert_one({"reel_id": uuid.uuid4().hex, "user_id": owner["user_id"]})

    assert (await service.delete_user("sam"))["success"]

    assert await db["history"].count_documents({"username": "sam"}) == 0
    assert await db["jobs"].count_documents({"user_id": sam["user_id"]}) == 0
    assert await db["reels"].count_documents({"user_id": sam["user_id"]}) == 0
    assert await db["history"].count_documents({"username": "kim"}) == 1
    assert await db["jobs"].count_documents({"user_id": other["user_id"]}) == 1


@pytest.mark.asyncio
async def test_rename_keeps_library(db, service):
    await make_user(service)
    await db["history"].insert_one({"username": "sam", "type": "search", "query": "q", "timestamp": datetime.utcnow()})
    assert (await service.update_user("sam", {"username": "samuel"}))["success"]
    assert len(await service.get_history("samuel")) == 1
    assert await service.get_history("sam") == []


@pytest.mark.asyncio
async def test_admin_rename_keeps_library(db, service):
    await make_user(service)
    await db["history"].insert_one({"username": "sam", "type": "search", "query": "q", "timestamp": datetime.utcnow()})
    assert (await service.admin_update_user("sam", {"username": "samuel"}))["success"]
    assert len(await service.get_history("samuel")) == 1


@pytest.mark.parametrize("bad", ["ab", "x" * 31, "has space", "a/b", "../x", "a?b"])
def test_username_is_validated_on_update(bad):
    with pytest.raises(ValidationError):
        UserUpdate(username=bad)


def test_valid_username_accepted():
    assert UserUpdate(username="sam.k_1-x").username == "sam.k_1-x"


# ---------- refresh tokens ----------

@pytest.mark.asyncio
async def test_refresh_rotates_and_a_late_replay_revokes_the_chain(service, monkeypatch):
    monkeypatch.setattr(auth_service_module, "REFRESH_REUSE_LEEWAY_SECONDS", 0)
    await make_user(service)
    login = await service.login("sam", PASSWORD)
    first = login["refresh_token"]

    rotated = await service.refresh_session(first)
    assert rotated and rotated["refresh_token"] != first
    assert verify_token(rotated["access_token"])["type"] == "access"

    # Replaying a used refresh token well after rotation is theft: it fails and kills the chain.
    assert await service.refresh_session(first) is None
    assert await service.refresh_session(rotated["refresh_token"]) is None


@pytest.mark.asyncio
async def test_replay_within_the_leeway_is_concurrent_use_not_theft(service):
    """Two browser tabs (or a retry after a lost response) can present the same token at
    nearly the same moment. That must not sign the user out everywhere."""
    await make_user(service)
    first = (await service.login("sam", PASSWORD))["refresh_token"]

    a = await service.refresh_session(first)
    b = await service.refresh_session(first)  # immediately after, same token

    assert a and b and a["refresh_token"] != b["refresh_token"]
    # Neither tab was logged out: both new tokens still work.
    assert await service.refresh_session(a["refresh_token"])
    assert await service.refresh_session(b["refresh_token"])


@pytest.mark.asyncio
async def test_leeway_does_not_revive_a_revoked_chain(service):
    await make_user(service)
    first = (await service.login("sam", PASSWORD))["refresh_token"]
    await service.refresh_session(first)
    await service.logout(first)
    assert await service.refresh_session(first) is None


@pytest.mark.asyncio
async def test_logout_revokes_refresh_chain(service):
    await make_user(service)
    token = (await service.login("sam", PASSWORD))["refresh_token"]
    await service.logout(token)
    assert await service.refresh_session(token) is None


@pytest.mark.asyncio
async def test_password_change_invalidates_refresh(service):
    await make_user(service)
    token = (await service.login("sam", PASSWORD))["refresh_token"]
    assert (await service.update_password("sam", PASSWORD, "AnotherPass9"))["success"]
    assert await service.refresh_session(token) is None


@pytest.mark.asyncio
async def test_deactivated_user_cannot_refresh(service):
    await make_user(service)
    token = (await service.login("sam", PASSWORD))["refresh_token"]
    await service.toggle_user_status("sam")
    assert await service.refresh_session(token) is None


@pytest.mark.asyncio
async def test_access_token_cannot_be_used_to_refresh(service):
    await make_user(service)
    login = await service.login("sam", PASSWORD)
    assert await service.refresh_session(login["access_token"]) is None


# ---------- login throttle ----------

@pytest.mark.asyncio
async def test_repeated_failures_trigger_a_wait_for_that_account_and_ip_only(service):
    await make_user(service)
    for _ in range(5):
        assert await service.login_wait_seconds("sam", "1.1.1.1") == 0
        await service.record_login_failure("sam", "1.1.1.1")
    assert await service.login_wait_seconds("sam", "1.1.1.1") > 0
    # The real owner on another address is not locked out by the attacker.
    assert await service.login_wait_seconds("sam", "2.2.2.2") == 0
    # Another account from the same address is unaffected too.
    assert await service.login_wait_seconds("kim", "1.1.1.1") == 0


@pytest.mark.asyncio
async def test_success_clears_the_throttle(service):
    await make_user(service)
    for _ in range(6):
        await service.record_login_failure("sam", "1.1.1.1")
    await service.clear_login_failures("sam", "1.1.1.1")
    assert await service.login_wait_seconds("sam", "1.1.1.1") == 0


@pytest.mark.asyncio
async def test_admin_created_password_needs_eight_characters(service):
    r = await service.admin_create_user(
        {"email": "n@example.com", "username": "newbie", "password": "1234567"})
    assert not r["success"]


@pytest.mark.asyncio
async def test_verify_user_password(service):
    await make_user(service)
    assert await service.verify_user_password("sam", PASSWORD)
    assert not await service.verify_user_password("sam", "wrong-pass")
    assert not await service.verify_user_password("ghost", PASSWORD)


def test_access_token_is_short_lived_and_refresh_token_long_lived():
    from backend.core.security import create_token_response
    out = create_token_response({"user_id": "u1", "username": "sam", "email": "s@e.co"})
    access, refresh = verify_token(out["access_token"]), verify_token(out["refresh_token"])
    assert access["exp"] - access["iat"] == 3600
    assert out["expires_in"] == 3600
    assert refresh["exp"] - refresh["iat"] >= 6 * 24 * 3600
