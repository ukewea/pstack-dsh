#!/usr/bin/env bash
# Run typecheck and the test suite against DSH 0.2.2-rc.5, the older of the two
# supported lines. The repo's own devDependencies track DSH 0.3.0, so this copies
# the repo to a temporary directory, points the copy at 0.2.2-rc.5, installs a fresh
# tree there and runs the checks. The repo, its node_modules and any live DSH install
# are never touched.
#
#   scripts/test-dsh-0.2.2.sh            # typecheck + tests
#   KEEP=1 scripts/test-dsh-0.2.2.sh     # keep the temporary copy for debugging
#   DSH_022_VERSION=0.2.2 scripts/...    # try another 0.2.2 release
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
VERSION="${DSH_022_VERSION:-0.2.2-rc.5}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pstack-dsh-022.XXXXXX")"
cleanup() {
  if [ "${KEEP:-0}" = "1" ]; then echo "kept $WORK"; else rm -rf -- "$WORK"; fi
}
trap cleanup EXIT

echo "copying $REPO to $WORK"
tar -C "$REPO" --exclude=./node_modules --exclude=./.git -cf - . | tar -C "$WORK" -xf -
rm -f -- "$WORK/pnpm-lock.yaml"

# DSH 0.2.2 ships cordis 4.1 and React 18. Pin the copy to the same so one cordis
# and one React load, as in a real 0.2.2 install.
VERSION="$VERSION" node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs"
const file = process.argv[1]
const pkg = JSON.parse(readFileSync(file, "utf8"))
const dev = pkg.devDependencies
for (const name of Object.keys(dev)) {
  if (name.startsWith("@deepseek-ai/dsh")) dev[name] = process.env.VERSION
}
dev["@deepseek-ai/dsh-agent-loop-testkit"] = process.env.VERSION
dev["@deepseek-ai/cordis"] = "~4.1.0"
dev["react"] = "^18.2.0"
dev["@types/react"] = "~18.3.1"
writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n")
' "$WORK/package.json"

cd "$WORK"
echo "installing DSH $VERSION"
pnpm install --no-frozen-lockfile

# The vendored testkit is the 0.3.0 one. Swap in the testkit published with this release.
KIT="$WORK/tests/support/agent-loop-testkit"
rm -rf -- "$KIT/lib"
cp -R "$WORK/node_modules/@deepseek-ai/dsh-agent-loop-testkit/lib" "$KIT/lib"
[ -f "$KIT/lib/index.d.ts" ] || echo "export * from './types/index.js'" > "$KIT/lib/index.d.ts"

echo "typecheck on DSH $VERSION"
pnpm run typecheck
echo "tests on DSH $VERSION"
pnpm run test
