"""Production allowed any http://localhost:<port> origin with credentials: the
development convenience regex was applied in every environment."""
from backend.main import cors_origin_regex


def test_production_trusts_only_the_configured_origins():
    assert cors_origin_regex("production") is None


def test_development_accepts_any_local_port():
    import re
    pattern = cors_origin_regex("development")
    assert re.fullmatch(pattern, "http://localhost:5173")
    assert re.fullmatch(pattern, "http://127.0.0.1:3001")
    assert not re.fullmatch(pattern, "http://evil.example")
