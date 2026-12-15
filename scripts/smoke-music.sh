#!/bin/sh
# Checks a running deploy/music: the password, and that all plugins loaded. It plays nothing.
# Needs LAVALINK_PASSWORD, curl and jq.
set -eu

url="http://127.0.0.1:${LAVALINK_PORT:-2333}"
tries=0
until info=$(curl -fsS -H "Authorization: $LAVALINK_PASSWORD" "$url/v4/info" 2>/dev/null); do
  tries=$((tries + 1))
  if [ "$tries" -ge 120 ]; then
    echo "FAIL: Lavalink did not start."
    exit 1
  fi
  sleep 1
done

echo "$info" | jq '{version: .version.semver, sourceManagers, plugins}'
for plugin in youtube lavasrc soundy; do
  if ! echo "$info" | jq -e --arg name "$plugin" '[.plugins[].name | ascii_downcase | contains($name)] | any' >/dev/null; then
    echo "FAIL: the plugin $plugin is missing."
    exit 1
  fi
done
for source in youtube soundcloud applemusic bandcamp; do
  if ! echo "$info" | jq -e --arg name "$source" '.sourceManagers | index($name)' >/dev/null; then
    echo "FAIL: the source $source is missing."
    exit 1
  fi
done
echo "Everything loaded."
