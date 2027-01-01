#!/bin/sh
# Rebuilds the landing page's dune. The .wasm is committed: CI has no Blood.
# Needs a wasm-ld that runs on this machine, e.g. from a Rust toolchain.
set -e
cd "$(dirname "$0")"
: "${BLOOD_WASM_LD:?path to wasm-ld}"
export BLOOD_WASM_LD
blood build dune --cdylib --target wasm32-unknown-unknown --opt 3 \
  -o ../src/components/landing/dune/dune.wasm
