"""Reproduced in QA: an AttributeError on the settings object printed its
repr, which held the JWT signing key, mail password and YouTube API key, into
the test output. Any log line or error message that includes the settings
object would do the same."""
from backend.core.config import Settings

SECRET_FIELDS = {
    "SECRET_KEY": "jwt-signing-key-sentinel",
    "MAIL_PASSWORD": "mail-password-sentinel",
    "REDIS_PASSWORD": "redis-password-sentinel",
    "REDIS_URL": "redis://:redis-url-sentinel@host:6379/0",
    "MONGODB_URI": "mongodb://user:mongo-uri-sentinel@host:27017/",
    "REACT_APP_YOUTUBE_API_KEY": "youtube-key-sentinel",
    "YOUTUBE_PROXY_URL": "http://user:proxy-sentinel@host:8080",
    "HF_TOKEN": "hf-token-sentinel",
}


def test_secrets_are_not_in_the_settings_repr(monkeypatch):
    for name, value in SECRET_FIELDS.items():
        monkeypatch.setenv(name, value)
    settings = Settings(_env_file=None)
    text = f"{settings!r} {settings!s}"
    leaked = [name for name, value in SECRET_FIELDS.items() if "sentinel" in value and value.split("sentinel")[0][-8:] + "sentinel" in text]
    assert leaked == []
    assert settings.SECRET_KEY == SECRET_FIELDS["SECRET_KEY"]  # still usable
