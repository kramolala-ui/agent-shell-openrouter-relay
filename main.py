"""Minimal OpenRouter reverse proxy for Agent Shell 3.0.

The relay forwards /api/v1/<path> to https://openrouter.ai/api/v1/<path>,
strips transport/provenance headers and requires x-relay-auth when RELAY_SECRET
is configured. It never stores or logs API keys or request bodies.
"""

from __future__ import annotations

import os
import secrets
from typing import Any

import httpx
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, StreamingResponse

OPENROUTER_BASE_URL = os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1").rstrip("/")
RELAY_SECRET = os.environ.get("RELAY_SECRET", "").strip()

STRIP_REQUEST_HEADERS = {
    "host",
    "content-length",
    "connection",
    "keep-alive",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "cf-connecting-ip",
    "cf-ipcountry",
    "cf-ray",
    "cf-visitor",
    "cf-worker",
    "forwarded",
    "x-forwarded-for",
    "x-forwarded-host",
    "x-forwarded-proto",
    "x-forwarded-port",
    "x-real-ip",
    "true-client-ip",
    "x-relay-auth",
}
STRIP_RESPONSE_HEADERS = {
    "content-length",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "alt-svc",
}

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
_client = httpx.AsyncClient(
    timeout=httpx.Timeout(120.0, connect=20.0),
    follow_redirects=False,
)


def _health_payload() -> dict[str, Any]:
    return {
        "ok": True,
        "service": "agent-shell-openrouter-relay",
        "auth_configured": bool(RELAY_SECRET),
    }


@app.get("/")
async def health() -> dict[str, Any]:
    return _health_payload()


@app.get("/healthz")
async def healthz() -> dict[str, Any]:
    return _health_payload()


@app.api_route("/api/v1/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def relay(path: str, request: Request) -> Any:
    if not RELAY_SECRET:
        return JSONResponse({"error": "relay is not configured"}, status_code=503)
    provided = request.headers.get("x-relay-auth", "")
    if not secrets.compare_digest(provided, RELAY_SECRET):
        return JSONResponse({"error": "unauthorized"}, status_code=401)

    url = f"{OPENROUTER_BASE_URL}/{path}"
    headers = {
        k: v
        for k, v in request.headers.items()
        if k.lower() not in STRIP_REQUEST_HEADERS
    }
    body = await request.body()

    upstream_request = _client.build_request(
        request.method,
        url,
        params=request.query_params,
        headers=headers,
        content=body,
    )
    try:
        upstream_response = await _client.send(upstream_request, stream=True)
    except httpx.HTTPError:
        return JSONResponse({"error": "upstream unavailable"}, status_code=502)

    response_headers = {
        k: v
        for k, v in upstream_response.headers.items()
        if k.lower() not in STRIP_RESPONSE_HEADERS
    }
    return StreamingResponse(
        upstream_response.aiter_raw(),
        status_code=upstream_response.status_code,
        headers=response_headers,
        background=upstream_response.aclose,
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8000")))
