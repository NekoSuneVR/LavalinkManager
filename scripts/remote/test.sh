# Checks that the test node starts, answers and rejects a wrong password.
set -eu

status() {
  curl -s -o /dev/null -w '%{http_code}' --max-time 5 -H "@$1" "$base$2" || true
}

main() {
  dir="$HOME/lavalink-manager-test"
  if [ ! -f "$dir/.env" ]; then
    echo "FAIL: the test node is not deployed. Run 'pnpm remote deploy' first."
    return 1
  fi
  . "$dir/.env"
  base="http://127.0.0.1:$LM_TEST_PORT"

  # Headers go through files so the password never appears in the process list.
  umask 077
  headers=$(mktemp -d)
  trap 'rm -rf "$headers"' EXIT
  printf 'Authorization: %s\n' "$LM_TEST_PASSWORD" >"$headers/right"
  printf 'Authorization: wrong\n' >"$headers/wrong"

  attempts=${LM_TEST_ATTEMPTS:-45}
  while [ "$(status "$headers/right" /version)" != 200 ]; do
    attempts=$((attempts - 1))
    if [ "$attempts" -le 0 ]; then
      echo "FAIL: Lavalink did not become ready. Last log lines:"
      (cd "$dir" && docker compose logs --tail 40)
      return 1
    fi
    sleep 2
  done
  echo "PASS: Lavalink $(curl -s --max-time 5 -H "@$headers/right" "$base/version") is ready"

  failed=0
  if [ "$(status "$headers/right" /v4/info)" = 200 ]; then
    echo "PASS: /v4/info answers"
  else
    echo "FAIL: /v4/info did not return 200"
    failed=1
  fi
  code=$(status "$headers/wrong" /v4/info)
  case "$code" in
    401 | 403) echo "PASS: a wrong password is rejected ($code)" ;;
    *)
      echo "FAIL: a wrong password returned $code"
      failed=1
      ;;
  esac
  return "$failed"
}
main </dev/null
