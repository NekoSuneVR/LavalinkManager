# Starts the labelled test node. LM_COMPOSE_B64 is set by scripts/remote.mjs.
set -eu

port_in_use() {
  if command -v ss >/dev/null 2>&1; then
    [ -n "$(ss -Hltn "sport = :$1")" ]
  else
    echo "Cannot check ports: ss is missing." >&2
    return 0
  fi
}

main() {
  dir="$HOME/lavalink-manager-test"
  port=23330
  umask 077

  if [ -e "$dir" ] && [ ! -f "$dir/.lavalink-manager-test" ]; then
    echo "FAIL: $dir exists but was not created by this script. Nothing was changed."
    return 1
  fi
  if [ -z "$(docker ps -q --filter label=lavalink-manager.test=true)" ] && port_in_use "$port"; then
    echo "FAIL: port $port is in use or could not be checked. Nothing was changed."
    return 1
  fi

  mkdir -p "$dir"
  : >"$dir/.lavalink-manager-test"
  printf %s "$LM_COMPOSE_B64" | base64 -d >"$dir/compose.yml"
  if [ ! -f "$dir/.env" ]; then
    password=$(od -An -N24 -tx1 /dev/urandom | tr -d ' \n')
    printf 'LM_TEST_PORT=%s\nLM_TEST_PASSWORD=%s\n' "$port" "$password" >"$dir/.env"
  fi

  cd "$dir"
  docker compose up -d
  echo "Started. Run 'pnpm remote test' next."
}
main </dev/null
