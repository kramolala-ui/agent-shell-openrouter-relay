/**
 * Netlify Functions v2 relay: OpenCode -> Netlify (AWS egress) -> OpenRouter.
 * Mirrors worker_sw.js / main.py contract:
 *   POST/GET /api/v1/<path>  requires x-relay-auth: RELAY_SECRET
 *   /healthz                 returns health payload
 * Streams request/response bodies, never stores or logs keys.
 */

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

const STRIP_REQUEST_HEADERS = new Set([
  "host", "content-length", "connection", "keep-alive", "proxy-authorization",
  "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade",
  "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto",
  "x-forwarded-port", "x-real-ip", "true-client-ip", "x-relay-auth",
]);

const STRIP_RESPONSE_HEADERS = new Set([
  "content-length", "transfer-encoding", "connection", "keep-alive", "alt-svc",
]);

function constantTimeEqual(a, b) {
  const ab = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < Math.max(ab.length, bb.length); i++) {
    diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  }
  return diff === 0;
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export default async function handler(request) {
  const secret = String(process.env.RELAY_SECRET || "").trim();

  const url = new URL(request.url);
  if (url.pathname === "/healthz") {
    return json({ ok: true, service: "agent-shell-openrouter-relay-netlify", auth_configured: Boolean(secret) });
  }

  if (!url.pathname.startsWith("/api/v1/")) {
    return json({ error: "not found" }, 404);
  }

  if (!secret) {
    return json({ error: "relay is not configured" }, 503);
  }

  const provided = request.headers.get("x-relay-auth") || "";
  if (!constantTimeEqual(provided, secret)) {
    return json({ error: "unauthorized" }, 401);
  }

  const upstreamUrl = new URL(OPENROUTER_BASE_URL + url.pathname.slice("/api/v1".length));
  upstreamUrl.search = url.search;

  const headers = new Headers();
  for (const [k, v] of request.headers.entries()) {
    if (!STRIP_REQUEST_HEADERS.has(k.toLowerCase())) {
      headers.set(k, v);
    }
  }

  const upstreamRequest = new Request(upstreamUrl.toString(), {
    method: request.method,
    headers,
    body: request.method === "GET" || request.method === "HEAD" ? undefined : request.body,
    redirect: "manual",
    duplex: "half",
  });

  let upstreamResponse;
  try {
    upstreamResponse = await fetch(upstreamRequest);
  } catch {
    return json({ error: "upstream unavailable" }, 502);
  }

  const responseHeaders = new Headers();
  for (const [k, v] of upstreamResponse.headers.entries()) {
    if (!STRIP_RESPONSE_HEADERS.has(k.toLowerCase())) {
      responseHeaders.set(k, v);
    }
  }
  responseHeaders.set("cache-control", "no-store");

  return new Response(upstreamResponse.body, {
    status: upstreamResponse.status,
    statusText: upstreamResponse.statusText,
    headers: responseHeaders,
  });
}

export const config = {
  path: ["/api/v1/*", "/healthz"],
};
