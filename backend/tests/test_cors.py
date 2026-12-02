"""The CORS headers the browser UI depends on being able to read.

A header missing from ``expose_headers`` is invisible to the site's JavaScript
on a cross-origin response, with no error anywhere — it just reads as null.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import CORS_ORIGINS
from app.main import app

client = TestClient(app)


def exposed() -> set[str]:
    response = client.get("/health", headers={"Origin": CORS_ORIGINS[0]})
    raw = response.headers.get("access-control-expose-headers", "")
    return {name.strip().lower() for name in raw.split(",") if name.strip()}


def test_content_encoding_is_exposed() -> None:
    # Traefik gzips small responses and keeps Content-Length as the compressed
    # size. Without seeing Content-Encoding, the UI's truncation check rejects
    # every such download as cut off (frontend/lib/api.ts).
    assert "content-encoding" in exposed()


def test_download_metadata_is_exposed() -> None:
    assert {
        "content-disposition",
        "x-original-size",
        "x-result-size",
        "x-file-stats",
        "x-processed-on",
    } <= exposed()
