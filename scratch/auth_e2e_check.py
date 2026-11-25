"""Real-backend check of sessions, throttle and account deletion (throwaway database).

Run the API with MONGODB_DATABASE=vf_authcheck_tmp on port 8011, then:
    .venv/Scripts/python.exe scratch/auth_e2e_check.py
"""
import sys
import time
import httpx

BASE = "http://127.0.0.1:8011/api/v1/auth"
PW = "CorrectHorse1"
results = []


def check(name, ok, detail=""):
    ok = bool(ok)
    results.append(ok)
    print(("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail and not ok else ""))


c = httpx.Client(timeout=15)

r = c.post(f"{BASE}/signup", json={"email": "e2e@example.com", "password": "short12", "username": "e2euser"})
check("7-char password rejected at signup", r.status_code == 422, r.text[:120])
r = c.post(f"{BASE}/signup", json={"email": "e2e@example.com", "password": PW, "username": "e2euser"})
check("signup", r.status_code == 200, r.text[:120])

r = c.post(f"{BASE}/login", json={"login": "e2euser", "password": PW})
tok = r.json()
check("login returns both tokens", r.status_code == 200 and tok.get("refresh_token") and tok.get("access_token"))
auth = {"Authorization": f"Bearer {tok['access_token']}"}
check("access token works", c.get(f"{BASE}/user/e2euser", headers=auth).status_code == 200)

r = c.post(f"{BASE}/refresh", json={"refresh_token": tok["refresh_token"]})
new = r.json()
check("refresh rotates", r.status_code == 200 and new["refresh_token"] != tok["refresh_token"])
check("new access token works", c.get(f"{BASE}/user/e2euser", headers={"Authorization": f"Bearer {new['access_token']}"}).status_code == 200)
r = c.post(f"{BASE}/refresh", json={"refresh_token": tok["refresh_token"]})
check("replay within the leeway is tolerated (two tabs)", r.status_code == 200)
time.sleep(11)  # past the reuse leeway
r = c.post(f"{BASE}/refresh", json={"refresh_token": tok["refresh_token"]})
check("replayed refresh token rejected after the leeway", r.status_code == 401)
r = c.post(f"{BASE}/refresh", json={"refresh_token": new["refresh_token"]})
check("replay revoked the whole chain", r.status_code == 401)

tok = c.post(f"{BASE}/login", json={"login": "e2euser", "password": PW}).json()
c.post(f"{BASE}/logout", json={"refresh_token": tok["refresh_token"]})
check("logout revokes refresh token", c.post(f"{BASE}/refresh", json={"refresh_token": tok["refresh_token"]}).status_code == 401)

tok = c.post(f"{BASE}/login", json={"login": "e2euser", "password": PW}).json()
auth = {"Authorization": f"Bearer {tok['access_token']}"}
r = c.put(f"{BASE}/user/update-password/e2euser", headers=auth, json={"oldPassword": "nope-nope", "newPassword": "AnotherPass9"})
check("wrong old password is 400 with message (not 401)", r.status_code == 400 and r.json().get("message") == "Invalid old password", r.text[:100])
check("still signed in afterwards", c.get(f"{BASE}/user/e2euser", headers=auth).status_code == 200)

r = c.request("DELETE", f"{BASE}/user/delete/e2euser", headers=auth)
check("delete without password refused", r.status_code == 400)
r = c.request("DELETE", f"{BASE}/user/delete/e2euser", headers=auth, json={"password": "wrong-pass1"})
check("delete with wrong password refused (400)", r.status_code == 400 and r.json().get("message") == "Incorrect password")

# Throttle: separate account, after the per-IP sign-in window (10/min) has cleared, so we
# measure the per-account throttle and not the IP limit.
time.sleep(62)
c.post(f"{BASE}/signup", json={"email": "victim@example.com", "password": PW, "username": "victim"})
codes = [c.post(f"{BASE}/login", json={"login": "victim", "password": "bad-pass-1"}).status_code for _ in range(5)]
r = c.post(f"{BASE}/login", json={"login": "victim", "password": "bad-pass-1"})
check("5 free misses then the account throttle (not the IP limit)", codes == [401] * 5 and r.status_code == 429 and "failed attempts" in r.text, f"{codes} then {r.status_code} {r.text[:80]}")
check("429 carries Retry-After", int(r.headers.get("retry-after", "0")) > 0)
r = c.post(f"{BASE}/login", json={"login": "victim", "password": PW})
check("correct password is also held back during the wait", r.status_code == 429)

r = c.request("DELETE", f"{BASE}/user/delete/e2euser", headers=auth, json={"password": PW})
check("delete with right password succeeds", r.status_code == 200, r.text[:100])
check("deleted account's token no longer works", c.get(f"{BASE}/user/e2euser", headers=auth).status_code == 401)
check("deleted account cannot refresh", c.post(f"{BASE}/refresh", json={"refresh_token": tok["refresh_token"]}).status_code == 401)

print(f"\n{sum(results)}/{len(results)} checks passed")
sys.exit(0 if all(results) else 1)
