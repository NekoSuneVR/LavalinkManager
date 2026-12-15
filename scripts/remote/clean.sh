# Removes only resources labelled lavalink-manager.test=true, and the test folder.
set -eu

main() {
  label=label=lavalink-manager.test=true
  dir="$HOME/lavalink-manager-test"

  for id in $(docker ps -aq --filter "$label"); do docker rm -f "$id"; done
  for id in $(docker network ls -q --filter "$label"); do docker network rm "$id"; done
  for id in $(docker volume ls -q --filter "$label"); do docker volume rm "$id"; done

  if [ -f "$dir/.lavalink-manager-test" ]; then
    rm -f "$dir/compose.yml" "$dir/.env" "$dir/.lavalink-manager-test"
    rmdir "$dir" || echo "Left $dir in place because it contains other files."
  fi
  echo "Clean. Downloaded images are kept."
}
main </dev/null
