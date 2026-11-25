from backend.core.client_ip import resolve_client_ip


def test_forwarded_header_ignored_without_trusted_proxy():
    # A direct caller can put anything in X-Forwarded-For; trusting it would dodge the limit.
    assert resolve_client_ip("9.9.9.9", "1.2.3.4", trusted=()) == "9.9.9.9"


def test_forwarded_header_used_when_peer_is_trusted_proxy():
    assert resolve_client_ip("10.0.0.1", "203.0.113.7", trusted=("10.0.0.1",)) == "203.0.113.7"


def test_spoofed_leftmost_entry_is_skipped():
    # Client sent "6.6.6.6"; the proxy appended the real address on the right.
    assert resolve_client_ip("10.0.0.1", "6.6.6.6, 203.0.113.7", trusted=("10.0.0.1",)) == "203.0.113.7"


def test_chain_of_trusted_proxies():
    assert resolve_client_ip("10.0.0.1", "203.0.113.7, 10.0.0.2", trusted=("10.0.0.1", "10.0.0.2")) == "203.0.113.7"


def test_untrusted_peer_with_header_uses_peer():
    assert resolve_client_ip("8.8.8.8", "203.0.113.7", trusted=("10.0.0.1",)) == "8.8.8.8"


def test_missing_peer():
    assert resolve_client_ip(None, None, trusted=()) == "unknown"
