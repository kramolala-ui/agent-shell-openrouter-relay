# agent-shell-openrouter-relay

Private OpenRouter reverse proxy for **Agent Shell 3.0**.

The relay forwards `/api/v1/<path>` to `https://openrouter.ai/api/v1/<path>` and
strips transport/provenance headers (`cf-*`, `x-forwarded-*`, `x-real-ip`, etc.)
so OpenRouter sees the hosting provider's IP, not the client's Russian IP.

## Security

- `RELAY_SECRET` is required; every `/api/v1/*` request must send
  `x-relay-auth: <RELAY_SECRET>`. Without it `/api/v1/*` answers `503` (not
  configured) or `401` (wrong/missing secret).
- The OpenRouter key is passed through in `Authorization: Bearer ...` and is
  never stored or logged by the relay.
- No request bodies are logged. Uvicorn access log is disabled in the start
  command.

## Deploy on Render

1. Create a **New → Blueprint** service from this repository.
2. Set `RELAY_SECRET` to a long random value (Render asks for it because the
   value is `sync: false` in `render.yaml`).
3. After deploy, check `GET /` — it should return
   `{"ok": true, "service": "agent-shell-openrouter-relay", "auth_configured": true}`.

Free Render services sleep after ~15 minutes idle; the first request after a
pause may take 20–60 seconds.

## Agent Shell settings

- Relay URL: `https://<service>.onrender.com`
- Relay secret: the same value as `RELAY_SECRET`
- Enable relay in Agent Shell → OpenRouter settings.
