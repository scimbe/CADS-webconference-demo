#!/usr/bin/env bash
# Is the service up? For cron on the host, every five minutes:
#   */5 * * * * /path/to/repo/scripts/check-host.sh https://<hostname> /path/to/backups
# Checks the public page (through tunnel and login gate, as a phone sees it), the containers, free disk space, and that the
# newest backup is younger than two days (second argument, optional). It speaks only when something breaks and when it is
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
curl -fsS --max-time 15 --retry 1 --retry-delay 10 --retry-all-errors -o /dev/null "$URL/web-version.txt" 2>/dev/null || add server "$URL does not answer"
bridge=''
for s in origin bridge agent; do
  id=$(docker ps -q --filter "label=com.docker.compose.service=webconference-demo-$s" 2>/dev/null | head -1)
  [ "$s" != bridge ] || bridge=$id
  if [ -z "$id" ]; then add server "$s is not running"
  elif [ "$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id")" = unhealthy ]; then add server "$s is running but not healthy"; fi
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
