#!/usr/bin/env bash
# Install + pre-warm the embed model runner (consensus 2026-12-06 step 2).
#
# Pre-warming matters: the model downloads from HuggingFace on FIRST use.
# Running it here (off-production, as sanctioned) means the later cutover
# never waits on a network fetch - the seam's spawn hits a warm ./models.
set -u
cd "$(dirname "$0")"
echo "== npm install (isolated; the backend stays zero-dep)"
npm install --no-audit --no-fund
echo "== pre-warm: first real embedding downloads + caches the model"
echo "warmup text for model cache" | node runner.mjs > ./.warmup.out
DIM=$(node -e "const v=JSON.parse(require('fs').readFileSync('./.warmup.out','utf8'));console.log(v.length)")
echo "== warmup output dims: $DIM (want 384)"
[ "$DIM" = "384" ] || { echo "FAIL: runner contract broken"; exit 1; }
echo "== runner ready. Cutover config (flag stays OFF until the soak closes):"
echo "   ANGELAGENT_EMBEDDER=model"
echo "   ANGELAGENT_EMBEDDER_BIN=node"
echo "   ANGELAGENT_EMBEDDER_ARGS=$PWD/runner.mjs"
echo "   ANGELAGENT_EMBEDDER_TIMEOUT_MS=8000"
