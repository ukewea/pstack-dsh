#!/usr/bin/env bash
# Run typecheck and the test suite against an older supported DSH line. The repo's own
# devDependencies track the newest line (DSH 0.4.0), so this copies the repo to a
# temporary directory, points the copy at the given version, installs a fresh tree there
# and runs the checks. The repo, its node_modules and any live DSH install are never
# touched, so several versions can run at the same time.
#
#   scripts/test-dsh.sh 0.2.2-rc.5
#   scripts/test-dsh.sh 0.3.0-rc.2
#   KEEP=1 scripts/test-dsh.sh 0.3.0-rc.2     # keep the temporary copy for debugging
set -euo pipefail

VERSION="${1:-}"
# One cordis and one React must load, as in a real install: pin what that DSH line ships.
case "$VERSION" in
  0.2.2 | 0.2.2-*) CORDIS="~4.1.0" REACT="^18.2.0" REACT_TYPES="~18.3.1" ;;
  0.3.0 | 0.3.0-*) CORDIS="~4.2.0" REACT="^19.3.1" REACT_TYPES="~19.3.0" ;;
  0.4.0 | 0.4.0-*) CORDIS="~4.3.0" REACT="^19.3.1" REACT_TYPES="~19.3.0" ;;
  *) echo "usage: $0 <DSH version: 0.2.2-rc.5, 0.3.0-rc.2, ...>" >&2; exit 2 ;;
esac

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/pstack-dsh-$VERSION.XXXXXX")"
cleanup() {
  if [ "${KEEP:-0}" = "1" ]; then echo "kept $WORK"; else rm -rf -- "$WORK"; fi
}
trap cleanup EXIT

echo "copying $REPO to $WORK"
tar -C "$REPO" --exclude=./node_modules --exclude=./.git -cf - . | tar -C "$WORK" -xf -
rm -f -- "$WORK/pnpm-lock.yaml"

VERSION="$VERSION" CORDIS="$CORDIS" REACT="$REACT" REACT_TYPES="$REACT_TYPES" node --input-type=module -e '
import { readFileSync, writeFileSync } from "node:fs"
const file = process.argv[1]
const pkg = JSON.parse(readFileSync(file, "utf8"))
const dev = pkg.devDependencies
for (const name of Object.keys(dev)) {
  if (name.startsWith("@deepseek-ai/dsh")) dev[name] = process.env.VERSION
}
dev["@deepseek-ai/dsh-agent-loop-testkit"] = process.env.VERSION
dev["@deepseek-ai/cordis"] = process.env.CORDIS
dev["react"] = process.env.REACT
dev["@types/react"] = process.env.REACT_TYPES
writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n")
' "$WORK/package.json"

cd "$WORK"
echo "installing DSH $VERSION"
pnpm install --no-frozen-lockfile

# The vendored testkit is the 0.4.0 one. Swap in the testkit published with this release.
KIT="$WORK/tests/support/agent-loop-testkit"
rm -rf -- "$KIT/lib"
cp -R "$WORK/node_modules/@deepseek-ai/dsh-agent-loop-testkit/lib" "$KIT/lib"
[ -f "$KIT/lib/index.d.ts" ] || echo "export * from './types/index.js'" > "$KIT/lib/index.d.ts"

echo "typecheck on DSH $VERSION"
pnpm run typecheck
echo "tests on DSH $VERSION"
pnpm run test
