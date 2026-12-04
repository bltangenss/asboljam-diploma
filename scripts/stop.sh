#!/usr/bin/env bash
set -euo pipefail
project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$project_root"
source scripts/local_process.sh
[[ -f .cache/processes.pid ]] || { echo 'No saved AsBoljam processes.'; exit 0; }
failed=0
stopping=()
while IFS='|' read -r pid started; do
  [[ "$pid" =~ ^[0-9]+$ ]] || continue
  if saved_process_matches "$pid" "$started"; then
    if kill "$pid" 2>/dev/null; then
      stopping+=("$pid|$started")
    elif saved_process_matches "$pid" "$started"; then
      printf 'Could not stop process %s.\n' "$pid" >&2
      failed=1
    fi
  elif process_identity "$pid" >/dev/null; then
    printf 'Process %s has a different identity. It was left running.\n' "$pid" >&2
    failed=1
  fi
done < .cache/processes.pid
deadline=$((SECONDS + 30))
for entry in "${stopping[@]}"; do
  pid="${entry%%|*}"
  while saved_process_matches "$pid" "${entry#*|}"; do
    if (( SECONDS >= deadline )); then
      printf 'Process %s is still stopping. See .cache/logs.\n' "$pid" >&2
      failed=1
      break
    fi
    sleep 0.2
  done
done
if (( failed == 0 )); then printf 'Local Predas services stopped.\n'; fi
exit "$failed"
