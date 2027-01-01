#!/usr/bin/env bash
# Backs up the bridge's state (contacts, chat history, device passes, waiting messages) while it runs. Every state file is
# replaced in one step by the bridge, so each one is complete in the copy.
#   scripts/backup.sh [-k key-file] [-s state-folder] <target folder>
# -k encrypts. A file with age recipients (age1... or ssh-...) uses age: this host then cannot read its own backups, keep
#    the private key elsewhere. Any other file is the passphrase for openssl; keep a copy of it elsewhere.
# -s backs up a folder instead of the bridge container's volume.
# The 14 newest backups stay. The target should not be on this machine's disk, or should be copied away from it.
# Not included: .env.selfservice and the agent's identity (docs/SICHERHEIT.md).
set -euo pipefail
umask 077
. "$(dirname "$0")/state-lib.sh"
KEEP=14 KEY='' STATE_DIR=''
while getopts k:s: o; do case $o in k) KEY=$OPTARG ;; s) STATE_DIR=$OPTARG ;; *) exit 2 ;; esac; done
shift $((OPTIND - 1))
[ $# -eq 1 ] || die "usage: $0 [-k key-file] [-s state-folder] <target folder>"
TARGET=$1
[ -d "$TARGET" ] || die "target folder missing: $TARGET (not mounted?)"
[ -z "$KEY" ] || [ -s "$KEY" ] || die "key file missing or empty: $KEY"
[ -n "$KEY" ] || echo "warning: not encrypted (no -k): contacts, file names and times can be read in this backup" >&2
[ -n "$STATE_DIR" ] || find_bridge

TMP=$(mktemp -d "${TMPDIR:-/var/tmp}/bridge-backup.XXXXXX")
NAME=bridge-state-$(date -u +%Y%m%dT%H%M%SZ).tar.gz
trap 'rm -rf "$TMP"; rm -f "$TARGET"/.bridge-state-*.partial' EXIT

# tar ends with 1 when a file changed or went away while it read: normal on a running bridge (reports, delivered mail).
in_state 'tar --exclude="./before-restore-*" -cf - . || [ $? -eq 1 ]' | gzip > "$TMP/state"
tar -tzf "$TMP/state" > "$TMP/list" || die "the archive cannot be read back, nothing was saved"
grep -q '[^/]$' "$TMP/list" || die "the state is empty, nothing was saved"

if [ -n "$KEY" ]; then
  if grep -qE '^(age1|ssh-)' "$KEY"; then
    NAME=$NAME.age; age -R "$KEY" -o "$TMP/out" "$TMP/state"
  else
    NAME=$NAME.enc; openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass "file:$KEY" -in "$TMP/state" -out "$TMP/out"
    openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass "file:$KEY" -in "$TMP/out" | cmp - "$TMP/state" || die "decrypting gave something else, nothing was saved"
  fi
  mv "$TMP/out" "$TMP/state"
fi

# The target may be a network folder: copy, compare, and only then give it its name.
cp "$TMP/state" "$TARGET/.$NAME.partial"
cmp "$TMP/state" "$TARGET/.$NAME.partial" || die "the copy in $TARGET is damaged"
mv "$TARGET/.$NAME.partial" "$TARGET/$NAME"
(cd "$TARGET" && sum "$NAME" > "$NAME.sha256")

ls -1 "$TARGET" | grep -E '^bridge-state-[0-9TZ]+\.tar\.gz(\.age|\.enc)?$' | sort -r | tail -n +$((KEEP + 1)) | while read -r old; do
  rm -f "$TARGET/$old" "$TARGET/$old.sha256"
done
echo "saved $TARGET/$NAME ($(grep -c '[^/]$' "$TMP/list") files)"
