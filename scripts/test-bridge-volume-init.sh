#!/usr/bin/env bash
# Test for the bridge state volume's one-time ownership change (service webconference-demo-bridge-init) against an
# OLD, root-owned volume holding existing state. Needs docker; touches only its own throwaway project/volume.
#   scripts/test-bridge-volume-init.sh [compose-file ...]      (default: both compose files)
set -euo pipefail
cd "$(dirname "$0")/.."
FILES=("$@"); [ ${#FILES[@]} -gt 0 ] || FILES=(compose.webconference-demo.yml compose.webconference-demo.selfservice.yml)
IMG=node:22-bookworm-slim
# interpolation placeholders only -- the init service never uses them
export WEBCONFERENCE_AGENT_CP_URL=http://127.0.0.1:1 WEBCONFERENCE_OPERATOR_KEY=00 WEBCONFERENCE_EDGE_WS=127.0.0.1:1 \
  CT_CHANNEL_OPERATOR_KEY=00 WEBCONFERENCE_TUNNEL_ID=x WEBCONFERENCE_CERT_DIR=/tmp WEBCONFERENCE_AGENT_EDGE=x WEBCONFERENCE_JOIN_TOKEN=x \
  CT_AGENT_CP_URL=x CT_AGENT_HOSTNAME=x WEBCONFERENCE_TURN_SHARED_SECRET=x CT_AGENT_TOKEN=x CT_AGENT_EDGE=x CT_AGENT_EDGE_CERT_URL=x CT_AGENT_JOIN_TOKEN=x
fail=0
for F in "${FILES[@]}"; do
  P="wcvolinit$$"; VOL="${P}_webconference_demo_access_requests"
  # `compose run` creates the project network (the selfservice file gives it a fixed name): remove it only if it was
  # not there before, so a real deployment's network on the same host is never touched.
  NETS_BEFORE=$(docker network ls --format '{{.Name}}')
  cleanup() {
    docker volume rm -f "$VOL" >/dev/null 2>&1 || true
    for n in "${P}_default" webconference-demo-selfservice_default; do
      if ! grep -qx "$n" <<<"$NETS_BEFORE"; then docker network rm "$n" >/dev/null 2>&1 || true; fi
    done
  }
  trap cleanup EXIT
  docker volume create "$VOL" >/dev/null
  # the state an older (root-running) image left behind, plus a private folder only its owner may enter
  docker run --rm --user 0:0 -v "$VOL":/srv/data "$IMG" sh -c 'echo "[{\"email\":\"old@example.test\"}]" > /srv/data/access-requests.json; mkdir /srv/data/mailbox; chown -R 0:0 /srv/data; chmod 755 /srv/data; chown 1000:1000 /srv/data/mailbox; chmod 700 /srv/data/mailbox'
  can_write() { docker run --rm --user 1000:1000 -v "$VOL":/srv/data "$IMG" sh -c 'touch /srv/data/.probe && rm /srv/data/.probe'; }
  if can_write 2>/dev/null; then echo "FAIL[$F]: old volume unexpectedly writable before the init step"; fail=1; continue; fi
  for run in 1 2; do
    docker compose -p "$P" -f "$F" run --rm webconference-demo-bridge-init >/dev/null
    can_write || { echo "FAIL[$F]: still not writable by uid 1000 after init run $run"; fail=1; continue 2; }
    docker run --rm --user 1000:1000 -v "$VOL":/srv/data "$IMG" grep -q old@example.test /srv/data/access-requests.json \
      || { echo "FAIL[$F]: existing state lost on run $run"; fail=1; continue 2; }
  done
  echo "ok[$F]: root-owned old volume fixed, state kept, second run is a no-op"
  cleanup
done
exit $fail
