/**
 * Cloudflare Worker (service-worker format): private OpenRouter reverse proxy
 * for Agent Shell 3.0 / OpenCode. Same contract as main.py.
 * Secret: RELAY_SECRET (Worker Settings -> Variables -> Secret).
 */

// Upstream can be OpenRouter directly (blocked by OpenRouter for Cloudflare IPs)
// or the Render relay (which has its own US egress and reaches OpenRouter).
const OPENROUTER_BASE_URL = "https://agent-shell-openrouter-relay.onrender.com/api/v1";

const STRIP_REQUEST_HEADERS = new Set([
  "host", "content-length", "connection", "keep-alive", "proxy-authorization",
  "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade",
  "cf-connecting-ip", "cf-ipcountry", "cf-ray", "cf-visitor", "cf-worker",
  "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto",
  "x-forwarded-port", "x-real-ip", "true-client-ip", "x-worker-auth",
]);

const STRIP_RESPONSE_HEADERS = new Set([
  "content-length", "transfer-encoding", "connection", "keep-alive", "alt-svc",
]);

function constantTimeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) {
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

function getSecret() {
  try {
    if (typeof RELAY_SECRET !== "undefined" && RELAY_SECRET) return String(RELAY_SECRET);
  } catch {}
  try {
    if (globalThis.RELAY_SECRET) return String(globalThis.RELAY_SECRET);
  } catch {}
  return "";
}

async function handleRequest(request) {
  const secret = getSecret().trim();
  const health = { ok: true, service: "agent-shell-openrouter-relay", auth_configured: Boolean(secret) };

  const url = new URL(request.url);
  if (url.pathname === "/" || url.pathname === "/healthz") {
    return json(health);
  }

  if (!url.pathname.startsWith("/api/v1/")) {
    return json({ error: "not found" }, 404);
  }

  if (!secret) {
    return json({ error: "relay is not configured" }, 503);
  }

  const provided = request.headers.get("x-worker-auth") || "";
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

addEventListener("fetch", (event) => {
  event.respondWith(handleRequest(event.request));
});
