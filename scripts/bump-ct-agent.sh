#!/usr/bin/env bash
# Moves every ct-agent pin of this repository to one release: the native agent (version and checksum in Agent.Dockerfile)
# and the browser half (commit, build-wasm.sh). Both speak the same protocol and must never move apart.
#   scripts/bump-ct-agent.sh <tag> <commit> <sha256 of ct-agent-linux-x86_64>
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "${1:-}" =~ ^v[0-9.]+$ && "${2:-}" =~ ^[0-9a-f]{40}$ && "${3:-}" =~ ^[0-9a-f]{64}$ ]] || { echo "usage: $0 <tag> <commit> <sha256>" >&2; exit 2; }
sed -i.bak -E "s/^ARG CT_AGENT_VERSION=.*/ARG CT_AGENT_VERSION=$1/; s/^ARG CT_AGENT_REF=.*/ARG CT_AGENT_REF=$2/; s/^ARG CT_AGENT_SHA256=.*/ARG CT_AGENT_SHA256=$3/" Agent.Dockerfile
sed -i.bak -E "s/CT_AGENT_REF:-[0-9a-f]{40}/CT_AGENT_REF:-$2/" build-wasm.sh compose.webconference-demo.yml compose.webconference-demo.selfservice.yml
rm -f Agent.Dockerfile.bak build-wasm.sh.bak compose.webconference-demo.yml.bak compose.webconference-demo.selfservice.yml.bak
