# Shared by backup.sh and restore.sh: where the bridge's state is, and how to run a command in it.
# The bridge is found by its compose label, so neither script has to read .env.selfservice.
die() { echo "$*" >&2; exit 1; }
sum() { if command -v sha256sum >/dev/null; then sha256sum "$@"; else shasum -a 256 "$@"; fi; }

find_bridge() {
  BRIDGE=$(docker ps -aq --filter label=com.docker.compose.service=webconference-demo-bridge \
    --filter label=com.docker.compose.oneoff=False)
  [ -n "$BRIDGE" ] || die "no bridge container on this host (create it first: docker compose ... up -d)"
  [ "$(printf '%s\n' "$BRIDGE" | wc -l)" -eq 1 ] || die "more than one bridge container on this host, name the state folder with -s"
}

# in_state <shell command>: runs it in the state folder. For the container the bridge's own image and user are used, in a
# container of its own without network, so it works while the bridge runs and while it is stopped.
in_state() {
  if [ -n "$STATE_DIR" ]; then (cd "$STATE_DIR" && sh -c "$1"); else
    docker run --rm -i --network none --volumes-from "$BRIDGE" -w /srv/data --entrypoint sh \
      "$(docker inspect -f '{{.Image}}' "$BRIDGE")" -c "$1"
  fi
}
