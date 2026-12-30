# Nobar Signaling Server

Lightweight Rust + Axum WebSocket signaling server for Nobar watch parties.

## Environment Variables

- `NOBAR_BIND_ADDR`: TCP bind address (default: `0.0.0.0:8787`).
- `NOBAR_ICE_SERVERS_JSON`: Optional JSON array of `IceServerConfig` objects sent to joining clients. Defaults to public Google & Cloudflare STUN servers if omitted or invalid.
- `RUST_LOG`: Tracing filter (default: `nobar_signaling_server=info,tower_http=info`).

## Endpoints

- `GET /health` — returns `{ status, rooms, serverTimeMs }`.
- `GET /ws` — WebSocket endpoint using JSON frames defined in `crates/protocol`.

## Local Run

```powershell
cargo run -p nobar-signaling-server
```

## Self-Host with coturn (Docker Compose)

1. Copy/edit `deploy/turnserver.conf.example` and replace `CHANGE_ME_STRONG_SECRET` (and `external-ip` if behind NAT).
2. Update `NOBAR_ICE_SERVERS_JSON` in `deploy/docker-compose.yml` to match your domain/IP and credentials.
3. Start services:

```bash
docker compose -f deploy/docker-compose.yml up -d --build
```
