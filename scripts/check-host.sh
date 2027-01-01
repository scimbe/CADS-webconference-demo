#!/usr/bin/env bash
# Is the service up? For cron on the host, every five minutes:
#   */5 * * * * /path/to/repo/scripts/check-host.sh https://<hostname> /path/to/backups
# Checks from outside, through the tunnel, that the page is there (the login gate has no part in that), that the bridge
# takes requests from Caddy, and that the login gate sends somebody without a login to the login page. Then the containers,
# free disk space, and that the newest backup is younger than two days (second argument, optional). A bridge that hangs is
# restarted, once until all is well again; one that still answers, with whatever, is not. It speaks only when something breaks and when it is
# fine again: cron mails that, and NOTIFY_CMD, if set, gets it on standard input, for example
#   NOTIFY_CMD='curl -s --data-binary @- https://ntfy.sh/<hard to guess name>'
# With WEBCONFERENCE_ADMIN_NOTICES=1 the bridge also tells the administrators' phones, in the family app. That needs a
# running bridge: if the bridge or its way out is what broke, only cron mail and NOTIFY_CMD are left.
# It runs on the host itself and so cannot report that the host is gone; an outside monitor of the same address can.
set -uo pipefail
URL=${1:?usage: $0 https://<hostname> [backup folder]}
BACKUPS=${2:-}
STATE=${XDG_STATE_HOME:-$HOME/.local/state}/webconference-check
mkdir -p "$(dirname "$STATE")"
before=$(cat "$STATE" 2>/dev/null || true)
problems='' news=''
# add <server|disk|backup> <text>: what is new since the last time also goes to the phones
add() {
  problems="$problems- $2"$'\n'
  case "$before" in *"- $2"*) ;; *) case " $news " in *" $1 "*) ;; *) news="$news $1" ;; esac ;; esac
}

# Two tries, ten seconds apart: a deployment or a short network fault is no alarm.
# get <expected status> <curl arguments>
get() {
  local want=$1; shift
  [ "$(curl -fsS --max-time 15 --retry 1 --retry-delay 10 --retry-all-errors -o /dev/null -w '%{http_code}' "$@" 2>/dev/null)" = "$want" ]
}
if ! get 200 "$URL/web-version.txt"; then add server "$URL does not answer"
else
  get 204 -X OPTIONS "$URL/api/play/status" || add server "the bridge does not take requests from the page"
  get 302 "$URL/api/whoami" || add server "the login gate does not answer as it should"
fi
# 7: no answer at all. Any other result, also a docker that fails, is no reason for a restart.
hangs() {
  docker exec "$1" node -e 'fetch("http://127.0.0.1:8791/healthz", { signal: AbortSignal.timeout(10000) }).then(() => process.exit(0), () => process.exit(7))' >/dev/null 2>&1
  [ $? -eq 7 ]
}
hung="bridge did not answer at all, it was told to restart once"
bridge=''
for s in origin bridge agent; do
  id=$(docker ps -q --filter "label=com.docker.compose.service=webconference-demo-$s" 2>/dev/null | head -1)
  [ "$s" != bridge ] || bridge=$id
  if [ -z "$id" ]; then add server "$s is not running"
  elif [ "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id")" = unhealthy ]; then
    if [ "$s" != bridge ]; then add server "$s is running but not healthy"
    else case "$before" in
      *"- $hung"*) add server "$hung" ;; # still the same trouble: no second restart
      *) if hangs "$id"; then
          docker restart "$id" >/dev/null 2>&1
          sleep 5 # it has to listen again for the notice below
          add server "$hung"
        else add server "$s is running but not healthy"; fi ;;
    esac; fi
  fi
done
root=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null)
used=$(df -P "${root:-/}" 2>/dev/null || df -P /)
used=$(printf '%s\n' "$used" | awk 'NR==2 { sub("%", "", $5); print $5 }')
[ "$used" -lt 90 ] || add disk "the disk is more than 90 % full"
if [ -n "$BACKUPS" ] && [ -z "$(find "$BACKUPS" -name 'bridge-state-*.tar.gz*' -mtime -2 2>/dev/null | head -1)" ]; then add backup "no backup in the last two days"; fi

[ "${problems%$'\n'}" != "$before" ] || exit 0
printf '%s' "$problems" > "$STATE"
if [ -n "$problems" ]; then text="Familienruf has a problem:"$'\n'"$problems"; else text="Familienruf is fine again."$'\n'; news=ok; fi
printf '%s' "$text"
if [ -n "${NOTIFY_CMD:-}" ]; then printf '%s' "$text" | sh -c "$NOTIFY_CMD" >/dev/null; fi
if [ -n "$bridge" ]; then
  for what in $news; do
    docker exec "$bridge" node -e 'fetch("http://127.0.0.1:8791/internal/notice/" + process.argv[1], { method: "POST", signal: AbortSignal.timeout(10000) }).catch(() => {})' "$what" >/dev/null 2>&1
  done
fi
exit 0
