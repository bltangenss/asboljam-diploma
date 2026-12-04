# Process identity for the local bash launchers. Linux start ticks survive wall-clock corrections.
process_identity() {
  local pid="$1" stat boot started
  local -a fields
  if [[ -r "/proc/$pid/stat" && -r /proc/sys/kernel/random/boot_id ]]; then
    IFS= read -r stat < "/proc/$pid/stat" || return 1
    IFS= read -r boot < /proc/sys/kernel/random/boot_id || return 1
    read -r -a fields <<< "${stat##*) }"
    [[ "${fields[0]:-Z}" != Z && "${fields[19]:-}" =~ ^[0-9]+$ && -n "$boot" ]] || return 1
    printf 'linux:%s:%s' "$boot" "${fields[19]}"
  else
    started="$(LC_ALL=C TZ=UTC ps -p "$pid" -o lstart= 2>/dev/null)" || return 1
    [[ -n "$started" ]] || return 1
    printf 'ps-utc:%s' "$started"
  fi
}

saved_process_matches() {
  local pid="$1" saved="$2" current
  case "$saved" in
    linux:*|ps-utc:*) current="$(process_identity "$pid")" || return 1 ;;
    # Receipts written by older releases used the host's locale and timezone.
    *) process_identity "$pid" >/dev/null || return 1
       current="$(ps -p "$pid" -o lstart= 2>/dev/null)" || return 1 ;;
  esac
  [[ -n "$current" && "$saved" == "$current" ]]
}
