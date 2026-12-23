#!/bin/sh
set -eu
ragekit=${RAGEKIT_DIR:-../ragekit}
sdk=${EMSDK_DIR:-$ragekit/build/emsdk}
archives=${RAGEKIT_WASM_DIR:-$ragekit/build/wasm32}
sdk=$(cd "$sdk" && pwd)
export EM_CONFIG="$sdk/.emscripten"
export EM_CACHE="${EM_CACHE:-$PWD/node_modules/.cache/ragekit-emscripten}"
if [ ! -d "$EM_CACHE/sysroot" ]; then
  mkdir -p "$EM_CACHE"
  cp -R "$sdk/upstream/emscripten/cache/." "$EM_CACHE/"
fi
mkdir -p public/wasm
"$sdk/upstream/emscripten/em++" -std=c++20 -O2 -pthread -fwasm-exceptions \
  -I"$ragekit/include" native/binding.cpp \
  "$archives/libragekit_render.a" "$archives/libragekit.a" \
  --no-entry -lembind -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=worker \
  -sALLOW_MEMORY_GROWTH=1 -o public/wasm/ragekit.mjs
