#!/usr/bin/env bash
# Builds ct-agent-wasm (the browser Agent-Fabric channel primitives -- channel-join,
# Noise_IK handshake, WebRTC signaling protocol) for the browser
# (wasm-bindgen --target web) into ./pkg -- generated build output (gitignored),
# not source. ct-agent-wasm is "ct-agent for the browser" -- it lives in
# scimbe/ct-agent's own `wasm/` workspace member (moved there from CADS-Tunnel so
# native ct-agent and the browser build share one ct-common pin); this clones the
# pinned commit and builds straight from that checkout, so this demo repo carries
# no ct-agent source of its own. Hermetic: runs entirely inside a throwaway
# container.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# The commit of the release in Agent.Dockerfile. The native agent speaks the same wire protocol, so all ct-agent
# pins move together, through scripts/bump-ct-agent.sh; test/pins.test.mjs checks that they agree (issue #29).
CT_AGENT_REF="${CT_AGENT_REF:-09ac2eefb9500ee0122d7afb7ff7321bd8b4c3a6}"
OUT_DIR="$REPO_ROOT/pkg"
WASM_BINDGEN_VERSION=0.2.126
mkdir -p "$OUT_DIR"

# The container runs downloaded build scripts as root, so it sees pkg/ and nothing else: .env.selfservice with the
# production secrets lies in this directory. No volume over /usr/local/rustup, it would hide the pinned toolchain.
docker run --rm -m 2g --cpus 2 \
  -e CT_AGENT_REF="$CT_AGENT_REF" -e WASM_BINDGEN_VERSION="$WASM_BINDGEN_VERSION" \
  -v "$OUT_DIR":/out \
  -v ct-webconference-agent-src:/agent-src \
  -v ct-webconference-target:/cargo-target \
  -v ct-webconference-cargo-registry:/usr/local/cargo/registry \
  -v ct-webconference-wasm-bindgen-cli:/usr/local/cargo/bin-wbg \
  rust:1.99.1-slim-bookworm@sha256:f2c004e3d2d8b547e8cf7ffbc29205385f4e71d23e53e4e383065db5e9f822cd bash -c '
set -euo pipefail
export PATH=/usr/local/cargo/bin-wbg/bin:$PATH
export CARGO_TARGET_DIR=/cargo-target
apt-get update -qq >/dev/null && apt-get install -y -qq git >/dev/null

if [ ! -d /agent-src/.git ]; then
  git clone https://github.com/scimbe/ct-agent /agent-src
fi
git -C /agent-src fetch origin
git -C /agent-src checkout "$CT_AGENT_REF"

cd /agent-src
rustup target add wasm32-unknown-unknown >/dev/null 2>&1
cargo build --locked -p ct-agent-wasm --release --target wasm32-unknown-unknown
if [ "$(wasm-bindgen --version 2>/dev/null)" != "wasm-bindgen $WASM_BINDGEN_VERSION" ]; then
  cargo install --locked --force wasm-bindgen-cli --version "$WASM_BINDGEN_VERSION" --root /usr/local/cargo/bin-wbg
fi
wasm-bindgen --target web --out-dir /out \
  /cargo-target/wasm32-unknown-unknown/release/ct_agent_wasm.wasm
'

echo "built: $OUT_DIR (from ct-agent@$CT_AGENT_REF)"
