#!/usr/bin/env bash
# Builds the page and the server into dist/. Needs node_modules (see README).
set -euo pipefail
cd "$(dirname "$0")/.."
node_modules/.bin/tsc --noEmit &
check=$!
node_modules/.bin/vite build --logLevel warn
node_modules/.bin/rolldown server/main.ts -o dist/server.js -p node -f esm --log-level warn >/dev/null
wait "$check"
