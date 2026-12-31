#!/usr/bin/env bash
# Puts a backup of scripts/backup.sh back. The bridge is stopped meanwhile (about a minute without calls) and started again.
#   scripts/restore.sh [-k key-file] [-s state-folder] <backup file>
# -k the age identity (AGE-SECRET-KEY-...) for .age, the passphrase file for .enc
# -s restores into a folder instead of the bridge container's volume
# What was there is not deleted but moved to before-restore-<time> next to the restored files; remove that when all is well.
set -euo pipefail
umask 077
. "$(dirname "$0")/state-lib.sh"
KEY='' STATE_DIR=''
while getopts k:s: o; do case $o in k) KEY=$OPTARG ;; s) STATE_DIR=$OPTARG ;; *) exit 2 ;; esac; done
shift $((OPTIND - 1))
[ $# -eq 1 ] || die "usage: $0 [-k key-file] [-s state-folder] <backup file>"
FILE=$1
[ -f "$FILE" ] || die "no such file: $FILE"
[ -z "$STATE_DIR" ] || [ -d "$STATE_DIR" ] || die "no such folder: $STATE_DIR"
[ -n "$STATE_DIR" ] || find_bridge

TMP=$(mktemp -d "${TMPDIR:-/var/tmp}/bridge-restore.XXXXXX")
trap 'rm -rf "$TMP"' EXIT

# Everything is checked before anything is touched.
if [ -f "$FILE.sha256" ]; then (cd "$(dirname "$FILE")" && sum -c "$(basename "$FILE").sha256" >/dev/null) || die "the backup is damaged (checksum)"; fi
case $FILE in
  *.age) [ -n "$KEY" ] || die "encrypted: -k <age identity file> needed"; age -d -i "$KEY" -o "$TMP/state" "$FILE" ;;
  *.enc) [ -n "$KEY" ] || die "encrypted: -k <passphrase file> needed"
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$KEY" -in "$FILE" -out "$TMP/state" 2>/dev/null || die "wrong key file" ;;
  *) cp "$FILE" "$TMP/state" ;;
esac
tar -tzf "$TMP/state" >/dev/null 2>&1 || die "not a readable backup (wrong key file?)"

if [ -z "$STATE_DIR" ]; then
  # started again even if something below fails: the old state is then still, or in part, in place
  trap 'rm -rf "$TMP"; docker start "$BRIDGE" >/dev/null' EXIT
  docker stop "$BRIDGE" >/dev/null
fi
OLD=before-restore-$(date -u +%Y%m%dT%H%M%SZ)
# Unpacked next to the old state first: if the disk is full, that fails before anything has been moved.
gunzip < "$TMP/state" | in_state "set -e; mkdir $OLD $OLD/new; tar -xf - -C $OLD/new || { rm -rf $OLD; exit 1; }
  for f in * .[!.]*; do case \$f in before-restore-*) ;; *) [ ! -e \"\$f\" ] || mv \"\$f\" $OLD/ ;; esac; done
  for f in $OLD/new/* $OLD/new/.[!.]*; do [ ! -e \"\$f\" ] || mv \"\$f\" .; done
  rmdir $OLD/new
  # rows may be missing now: every device compares its chats with the bridge once (bridge/sync-store.js)
  for f in sync-store.json.d/*.json; do [ ! -e \"\$f\" ] || : > \"\${f%.json}.unsaved\"; done"
echo "restored $(basename "$FILE"); the previous state is in $OLD"
