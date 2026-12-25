#!/usr/bin/env bash
# Debian's Node cannot run TypeScript itself, so the tests are bundled first.
set -euo pipefail
cd "$(dirname "$0")/.."
rm -rf .cache/tests
node_modules/.bin/rolldown tests/*.test.ts -d .cache/tests -p node -f esm --log-level warn
node --test "$@" '.cache/tests/*.test.js'
