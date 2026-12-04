#!/usr/bin/env bash
set -euo pipefail
project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_root"
source scripts/local_process.sh
# Import only KEY=VALUE assignments; never execute .env contents.
if [[ -f .env ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    if [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      name="${BASH_REMATCH[1]}"; value="${BASH_REMATCH[2]}"
      value="${value#\"}"; value="${value%\"}"; value="${value#\'}"; value="${value%\'}"
      if [[ -n "$value" && -z "${!name:-}" ]]; then export "$name=$value"; fi
    fi
  done < .env
fi
if [[ "${1:-}" == '--install' ]]; then
  [[ -x .venv/bin/python ]] || python3 -m venv .venv
  .venv/bin/python -m pip install -r requirements.lock
  npm ci
fi
python_bin="$(command -v python3)"
[[ ! -x .venv/bin/python ]] || python_bin="$project_root/.venv/bin/python"
[[ -f node_modules/vite/bin/vite.js ]] || { echo 'Run bash scripts/start.sh --install first.'; exit 1; }
"$python_bin" -c 'import socket; sockets=[socket.socket() for _ in range(2)]; [s.bind(("127.0.0.1",p)) for s,p in zip(sockets,(8000,3000))]; [s.close() for s in sockets]'
"$python_bin" database/migrate.py
"$python_bin" scripts/seed_demo.py
mkdir -p .cache/logs
pids=()
cleanup_failed_start() { for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done; }
trap cleanup_failed_start EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
nohup "$python_bin" -m uvicorn apps.api.main:app --host 127.0.0.1 --port 8000 --no-access-log >.cache/logs/api.log 2>.cache/logs/api.err.log < /dev/null &
pids+=("$!")
nohup "$python_bin" -m apps.worker.main >.cache/logs/worker.log 2>.cache/logs/worker.err.log < /dev/null &
pids+=("$!")
nohup node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 3000 --strictPort >.cache/logs/web.log 2>.cache/logs/web.err.log < /dev/null &
pids+=("$!")
"$python_bin" scripts/wait_local_ready.py
for pid in "${pids[@]}"; do kill -0 "$pid"; done
receipt="$(mktemp .cache/processes.pid.XXXXXX)"
for pid in "${pids[@]}"; do
  identity="$(process_identity "$pid")"
  printf '%s|%s\n' "$pid" "$identity"
done > "$receipt"
mv "$receipt" .cache/processes.pid
trap - EXIT INT TERM
printf '%s\n' 'Predas started: http://localhost:3000' 'Logs: .cache/logs. Stop with bash scripts/stop.sh.'
