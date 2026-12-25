#!/usr/bin/env bash
# Everything: types, unit tests, and the real window in a hidden browser. About a minute.
set -uo pipefail
cd "$(dirname "$0")/.."
scripts/build.sh || exit 1
scripts/unit.sh --test-timeout=20000 --test-reporter=dot & unit=$!
node e2e/run.mjs; window=$?
wait $unit; unit=$?
[ $unit = 0 ] && [ $window = 0 ] && echo 'ALL PASS' || { echo FAILED; exit 1; }
