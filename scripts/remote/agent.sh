# Runs the operations of the agent on the real Docker Engine, inside a labelled container.
# scripts/remote.mjs puts the bundled test in place of the marker below.
set -eu

write_test() {
  base64 -d >"$1" <<'END'
@LIVE_TEST@
END
}

main() {
  if ! command -v ss >/dev/null 2>&1; then
    echo "FAIL: ss is missing, so free ports cannot be checked. Nothing was changed."
    return 1
  fi
  if [ -n "$(ss -Hltn "sport = :23331")" ]; then
    echo "FAIL: port 23331 is in use. Nothing was changed."
    return 1
  fi

  folder=$(mktemp -d)
  trap 'rm -rf "$folder"' EXIT
  write_test "$folder/live-test.mjs"
  # Root without privileges cannot read the private files of another user. Nothing here is secret.
  chmod 755 "$folder"
  chmod 644 "$folder/live-test.mjs"
  docker run --rm --name lavalink-manager-test-agent \
    --label lavalink-manager.test=true \
    --network host --read-only --tmpfs /tmp \
    --cap-drop ALL --security-opt no-new-privileges \
    --memory 512m --cpus 1 --pids-limit 100 \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$folder:/test:ro" \
    node:24-alpine node /test/live-test.mjs
}
main </dev/null
