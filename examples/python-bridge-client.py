"""Minimal Python 3 client for @nextstudio/zalo-personal-bridge (stdlib only)."""

import hashlib
import hmac
import json
import os
import urllib.request

BRIDGE_URL = os.environ.get("ZALO_BRIDGE_URL", "http://127.0.0.1:8787").rstrip("/")
BRIDGE_TOKEN = os.environ.get("ZALO_BRIDGE_TOKEN", "")
WEBHOOK_SECRET = os.environ.get("ZALO_WEBHOOK_SECRET", "")


def verify_webhook_signature(payload: bytes, signature_header: str, secret: str) -> bool:
    """Verify X-Zalo-Signature (HMAC-SHA256 hex or sha256=<hex>) in constant time."""
    received = signature_header.removeprefix("sha256=").strip().lower()
    expected = hmac.new(secret.encode("utf-8"), payload, hashlib.sha256).hexdigest()
    return bool(secret) and hmac.compare_digest(expected, received)


def send_text(account_id: str, to_id: str, text: str) -> dict:
    """Send a text message through @nextstudio/zalo-personal-bridge."""
    body = json.dumps({"accountId": account_id, "toId": to_id, "text": text}).encode("utf-8")
    req = urllib.request.Request(
        f"{BRIDGE_URL}/v1/messages/text",
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {BRIDGE_TOKEN}",
            "Content-Type": "application/json",
        },
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.loads(resp.read().decode("utf-8"))


if __name__ == "__main__":
    sample = b'{"event":"message","accountId":"shop-1"}'
    sample_sig = "sha256=" + hmac.new(b"demo-secret", sample, hashlib.sha256).hexdigest()
    assert verify_webhook_signature(sample, sample_sig, "demo-secret")
    print("HMAC-SHA256 webhook verification OK.")

    to_id = os.environ.get("ZALO_TO_ID")
    if BRIDGE_TOKEN and to_id:
        account_id = os.environ.get("ZALO_ACCOUNT_ID", "shop-1")
        result = send_text(account_id, to_id, "Hello from Python via zalo-personal-bridge!")
        print("Sent:", result)
