#!/usr/bin/env bash
set -euo pipefail

# Run the test suite with a private TMPDIR, so every temp file and
# directory the tests (and the processes they spawn) create is
# removed when the run ends -- pass, fail, or Ctrl-C.

cd "$(dirname "$0")/.."
PATH="$PWD/node_modules/.bin:$PATH"

SOURCES=()
if [ "$#" -gt 0 ]; then
    SOURCES=("$@")
else
    for file in test/*.test.ts; do
        [ -e "$file" ] && SOURCES+=("$file")
    done
fi

if [ "${#SOURCES[@]}" -eq 0 ]; then
    echo "no test files in test/"
    exit 0
fi

RUN_TMP=$(mktemp -d "${TMPDIR:-/tmp}/microtask-testrun-XXXXXX")

cleanup () {
    # Stop suites still running (Ctrl-C, or an early exit)
    local running
    running=$(jobs -p)
    if [ -n "$running" ]; then
        kill $running 2>/dev/null || true
        wait 2>/dev/null || true
    fi
    rm -rf "$RUN_TMP" || true
}
trap cleanup EXIT
trap 'exit 130' INT TERM

export TMPDIR="$RUN_TMP"

# Hide the machine's global and system git config, as on a CI runner
# with no identity. useConfigOnly stops git from guessing one from
# the user name and hostname, so a test repo that does not set
# user.name and user.email fails here, not only in CI.
GIT_CONFIG_GLOBAL="$RUN_TMP/gitconfig"
printf '[user]\n\tuseConfigOnly = true\n' > "$GIT_CONFIG_GLOBAL"
export GIT_CONFIG_GLOBAL
export GIT_CONFIG_NOSYSTEM=1

esbuild "${SOURCES[@]}" --format=esm --bundle --platform=node \
    --packages=external --outdir=dist/test --sourcemap

# The built CLI as a real process, from the current source. A separate
# call, so esbuild's common base folder stays src/ and the bundles land
# in dist/test/cli/.
esbuild src/microtask.ts src/minitask.ts --format=esm --bundle \
    --platform=node --packages=external --keep-names \
    --tsconfig=tsconfig.build.json --outdir=dist/test/cli --sourcemap

# Each suite is a separate process with its own temp dirs, so they
# all run at once. Each one's output goes to its own file and is
# printed in order as it ends.
LOGS="$RUN_TMP/logs"
mkdir -p "$LOGS"
NAMES=()
PIDS=()
for file in "${SOURCES[@]}"; do
    name=$(basename "$file" .test.ts)
    node "dist/test/$name.test.js" > "$LOGS/${#NAMES[@]}.log" 2>&1 &
    NAMES+=("$name")
    PIDS+=($!)
done

FAILURES=0
FAILED=""
for i in "${!NAMES[@]}"; do
    status=0
    wait "${PIDS[$i]}" || status=$?
    echo "# suite: ${NAMES[$i]}"
    cat "$LOGS/$i.log"
    if [ "$status" -ne 0 ]; then
        FAILURES=$((FAILURES + 1))
        FAILED="$FAILED
    ${NAMES[$i]}"
    fi
done

if [ "$FAILURES" -ne 0 ]; then
    echo "failed suites:$FAILED" >&2
    exit 1
fi
