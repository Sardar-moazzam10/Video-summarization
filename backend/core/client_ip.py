"""Client address for rate limiting.

X-Forwarded-For is honoured only when the direct peer is a configured trusted
proxy; otherwise any caller could set it to dodge per-IP limits.
"""
from typing import Optional, Sequence


def resolve_client_ip(peer: Optional[str], forwarded_for: Optional[str], trusted: Sequence[str]) -> str:
    if not peer:
        return "unknown"
    trusted_set = {t.strip() for t in trusted if t and t.strip()}
    if peer not in trusted_set or not forwarded_for:
        return peer
    # Each proxy appends the address it saw, so the real client is the rightmost
    # entry that is not one of our own proxies; anything to its left is client-supplied.
    for hop in reversed([h.strip() for h in forwarded_for.split(",") if h.strip()]):
        if hop not in trusted_set:
            return hop
    return peer
