#!/usr/bin/env bash
# Keep the local demo API reachable through a Cloudflare quick tunnel.
#
# Usage:
#   ./scripts/tunnel-sync.sh                 # ensure tunnel is healthy, repair if needed
#   ./scripts/tunnel-sync.sh --check         # exit 1 if the current tunnel is unhealthy
#   ./scripts/tunnel-sync.sh --sync-vercel   # also update Vercel Production env + redeploy
#   ./scripts/tunnel-sync.sh --watch --sync-vercel
#
# The script never prints secrets. It updates only PUBLIC_API_DOCS_URL in .env
# and (optionally) the public API URL variables in Vercel Production.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env"
TUNNEL_DIR="$ROOT/.tunnel"
TUNNEL_LOG="$TUNNEL_DIR/cloudflared.log"
TUNNEL_PID="$TUNNEL_DIR/cloudflared.pid"
TUNNELMOLE_LOG="$TUNNEL_DIR/tunnelmole.log"
TUNNELMOLE_PID="$TUNNEL_DIR/tunnelmole.pid"
LOCAL_API="${LOCAL_API:-http://localhost:8000}"
VERCEL_BIN="${VERCEL_BIN:-$(command -v vercel || true)}"
if [[ -z "$VERCEL_BIN" && -x /opt/homebrew/bin/vercel ]]; then
  VERCEL_BIN=/opt/homebrew/bin/vercel
fi
CHECK_ONLY=0
SYNC_VERCEL=0
WATCH=0
for arg in "$@"; do
  case "$arg" in
    --check) CHECK_ONLY=1 ;;
    --sync-vercel) SYNC_VERCEL=1 ;;
    --watch) WATCH=1 ;;
    -h|--help) sed -n '1,12p' "$0"; exit 0 ;;
    *) echo "Unknown argument: $arg" >&2; exit 2 ;;
  esac
done

mkdir -p "$TUNNEL_DIR"

read_env() {
  python3 - "$ENV_FILE" "$1" <<'PY'
import sys
path, name = sys.argv[1], sys.argv[2]
try:
    lines = open(path, encoding="utf-8").read().splitlines()
except FileNotFoundError:
    sys.exit(0)
for line in lines:
    if line.startswith(name + "="):
        print(line.split("=", 1)[1].strip().strip('"').strip("'"))
        break
PY
}

set_env_value() {
  python3 - "$ENV_FILE" "$1" "$2" <<'PY'
import sys
path, name, value = sys.argv[1], sys.argv[2], sys.argv[3]
with open(path, encoding="utf-8") as handle:
    lines = handle.read().splitlines()
updated = False
for index, line in enumerate(lines):
    if line.startswith(name + "="):
        lines[index] = f"{name}={value}"
        updated = True
        break
if not updated:
    lines.append(f"{name}={value}")
with open(path, "w", encoding="utf-8") as handle:
    handle.write("\n".join(lines) + "\n")
PY
}

current_base_url() {
  local docs
  docs="$(read_env PUBLIC_API_DOCS_URL || true)"
  printf '%s' "${docs%/docs}"
}

healthy() {
  local base="$1"
  [[ -n "$base" ]] || return 1
  if curl -fsS --max-time 8 "$base/health/ready" >/dev/null 2>&1; then
    return 0
  fi
  # Local/router DNS can cache NXDOMAIN for a fresh quick-tunnel hostname.
  # Check through DNS-over-HTTPS so a healthy public tunnel is not rejected.
  curl -fsS --max-time 10 --doh-url https://cloudflare-dns.com/dns-query \
    "$base/health/ready" >/dev/null 2>&1
}

stop_owned_tunnel() {
  local pid_file pid
  for pid_file in "$TUNNEL_PID" "$TUNNELMOLE_PID"; do
    if [[ -f "$pid_file" ]]; then
      pid="$(cat "$pid_file" || true)"
      if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
        kill "$pid" 2>/dev/null || true
      fi
      rm -f "$pid_file"
    fi
  done
  sleep 1
}

spawn_detached() {
  local log="$1"
  shift
  python3 - "$log" "$@" <<'PY'
import subprocess
import sys

log_path = sys.argv[1]
command = sys.argv[2:]
with open(log_path, "ab") as output:
    process = subprocess.Popen(
        command,
        stdin=subprocess.DEVNULL,
        stdout=output,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
print(process.pid)
PY
}

start_cloudflared_tunnel() {
  if ! command -v cloudflared >/dev/null 2>&1; then
    echo "cloudflared is not installed." >&2
    return 1
  fi
  : >"$TUNNEL_LOG"
  # Force HTTP/2: QUIC can be blocked on some networks, which leaves the
  # trycloudflare hostname unresolved. HTTP/2 registers the tunnel reliably.
  spawn_detached "$TUNNEL_LOG" cloudflared tunnel --url "$LOCAL_API" --protocol http2 --no-autoupdate >"$TUNNEL_PID"
  local url=""
  for _ in $(seq 1 60); do
    url="$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$TUNNEL_LOG" | head -n 1 || true)"
    if [[ -n "$url" ]]; then
      break
    fi
    sleep 1
  done
  if [[ -z "$url" ]]; then
    echo "cloudflared did not print a tunnel URL." >&2
    return 1
  fi
  for _ in $(seq 1 30); do
    if healthy "$url"; then
      printf '%s' "$url"
      return 0
    fi
    sleep 1
  done
  echo "Cloudflare tunnel URL did not become healthy (DNS or edge issue)." >&2
  return 1
}

start_tunnelmole_tunnel() {
  if ! command -v tunnelmole >/dev/null 2>&1; then
    echo "tunnelmole is not installed." >&2
    return 1
  fi
  local port="${LOCAL_API##*:}"
  port="${port%%/*}"
  : >"$TUNNELMOLE_LOG"
  spawn_detached "$TUNNELMOLE_LOG" tunnelmole "$port" >"$TUNNELMOLE_PID"
  local url=""
  for _ in $(seq 1 60); do
    url="$(grep -Eo 'https://[a-z0-9-]+\.tunnelmole\.net' "$TUNNELMOLE_LOG" | head -n 1 || true)"
    if [[ -n "$url" ]]; then
      break
    fi
    sleep 1
  done
  if [[ -z "$url" ]]; then
    echo "tunnelmole did not print a tunnel URL." >&2
    return 1
  fi
  for _ in $(seq 1 30); do
    if healthy "$url"; then
      printf '%s' "$url"
      return 0
    fi
    sleep 1
  done
  echo "Tunnelmole URL did not become healthy through $LOCAL_API." >&2
  return 1
}

start_tunnel() {
  if ! curl -fsS --max-time 5 "$LOCAL_API/health/ready" >/dev/null 2>&1; then
    echo "Local API is not ready at $LOCAL_API. Start it with: docker compose up -d" >&2
    return 1
  fi
  stop_owned_tunnel
  if start_cloudflared_tunnel; then
    return 0
  fi
  stop_owned_tunnel
  echo "Falling back to tunnelmole..." >&2
  if start_tunnelmole_tunnel; then
    return 0
  fi
  stop_owned_tunnel
  echo "No tunnel provider became healthy." >&2
  return 1
}

sync_env() {
  local url="$1"
  local old_docs new_docs
  old_docs="$(read_env PUBLIC_API_DOCS_URL || true)"
  new_docs="$url/docs"
  if [[ "$old_docs" != "$new_docs" ]]; then
    set_env_value PUBLIC_API_DOCS_URL "$new_docs"
    echo "Updated PUBLIC_API_DOCS_URL in .env"
    if command -v docker >/dev/null 2>&1; then
      (cd "$ROOT" && docker compose up -d api >/dev/null 2>&1) || true
    fi
  fi
}

sync_vercel() {
  local url="$1"
  if [[ -z "$VERCEL_BIN" ]]; then
    echo "Vercel CLI not found; set VERCEL_BIN or install vercel." >&2
    return 1
  fi
  echo "Updating Vercel Production API URLs and redeploying…"
  (
    cd "$ROOT/frontend"
    "$VERCEL_BIN" env rm NEXT_PUBLIC_API_URL production --yes >/dev/null 2>&1 || true
    printf '%s\n' "$url" | "$VERCEL_BIN" env add NEXT_PUBLIC_API_URL production --type config >/dev/null
    "$VERCEL_BIN" env rm MODELGATE_API_URL production --yes >/dev/null 2>&1 || true
    printf '%s\n' "$url" | "$VERCEL_BIN" env add MODELGATE_API_URL production --type config >/dev/null
    "$VERCEL_BIN" --prod --yes
  )
}

ensure_tunnel() {
  local url changed=0
  url="$(current_base_url || true)"
  if healthy "$url"; then
    echo "Tunnel is healthy: $url"
    return 0
  fi
  if [[ "$CHECK_ONLY" -eq 1 ]]; then
    echo "Tunnel is unhealthy or missing: ${url:-not set}" >&2
    return 1
  fi
  echo "Tunnel is down. Starting a replacement quick tunnel…"
  local new_url
  new_url="$(start_tunnel)"
  if [[ "$new_url" != "$url" ]]; then
    changed=1
    sync_env "$new_url"
  fi
  echo "Tunnel is healthy: $new_url"
  if [[ "$SYNC_VERCEL" -eq 1 ]]; then
    sync_vercel "$new_url"
  elif [[ "$changed" -eq 1 ]]; then
    echo "Tunnel URL changed. Run with --sync-vercel to update the dashboard env and redeploy."
  fi
}

if [[ "$WATCH" -eq 1 ]]; then
  echo "Watching tunnel health every ${TUNNEL_WATCH_SECONDS:-30}s. Press Ctrl+C to stop."
  while true; do
    ensure_tunnel || true
    sleep "${TUNNEL_WATCH_SECONDS:-30}"
  done
else
  ensure_tunnel
fi
