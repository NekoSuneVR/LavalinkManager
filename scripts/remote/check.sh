# Read-only: reports what the test server is and what already runs on it.
main() {
  echo "== System"
  # Sourcing a missing file would end the whole script in POSIX sh.
  if [ -r /etc/os-release ]; then . /etc/os-release; fi
  echo "OS:            ${PRETTY_NAME:-unknown}"
  echo "Architecture:  $(uname -m)"
  echo "CPU cores:     $(nproc 2>/dev/null || echo unknown)"
  awk '/^MemTotal|^MemAvailable/ {printf "%-14s %d MB\n", $1, $2 / 1024}' /proc/meminfo 2>/dev/null
  df -hP / | awk 'NR == 2 {print "Disk free:     " $4 " of " $2}'

  echo
  echo "== Docker"
  if ! command -v docker >/dev/null 2>&1; then
    echo "FAIL: Docker is not installed on this server."
    return 1
  fi
  if ! api=$(docker version --format '{{.Server.APIVersion}}' 2>&1); then
    echo "FAIL: this user cannot reach the Docker Engine:"
    echo "$api"
    return 1
  fi
  echo "Engine:        $(docker version --format '{{.Server.Version}}')"
  echo "API:           $api"
  echo "Compose:       $(docker compose version --short 2>/dev/null || echo missing)"

  failed=0
  major=${api%%.*}
  minor=${api#*.}
  if [ "$major" -eq 1 ] && [ "$minor" -lt 44 ]; then
    echo "FAIL: Docker Engine 25 (API 1.44) or newer is required."
    failed=1
  fi
  if ! docker compose version >/dev/null 2>&1; then
    echo "FAIL: the Docker Compose plugin is missing."
    failed=1
  fi
  for tool in curl base64 od; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      echo "FAIL: $tool is missing."
      failed=1
    fi
  done

  echo
  echo "== Containers already on this server"
  docker ps -a --format '{{.Names}} | {{.Image}} | {{.Status}}'
  echo "(end of list)"
  return "$failed"
}
main </dev/null
