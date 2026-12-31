#!/usr/bin/env bash
# Runs every test of this repository and the type check, in groups at the same time, as the pull request check does.
# Needs Node.js 22.18 or later with npm, git, ripgrep, flock (util-linux) and inotify-tools (the watch test); no Herdr.
# The root's packages (Rolldown, amaro, tsrs, Node's types) are installed here when they aren't, as are acp-view's bridge's when they aren't its
# lockfile's. herdr-explorer has stubs of its own to load first. The build tests run in copies of the checkout: this one's
# dist/ is never written.
# Don't run it as root: a test takes away the right to read a file, which root keeps.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1
unset GH_TOKEN GITHUB_TOKEN # a test checks logins without them

# npm ci empties node_modules first, so only when the lockfile is newer than what is installed.
[ node_modules/.package-lock.json -nt package-lock.json ] || npm ci --ignore-scripts --include=dev --no-audit --no-fund || exit 1

logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT

# The bridge's packages are made ready before any group starts: a group that reads this checkout (the
# install test of main) must not see them arrive.
packages=0
sh mods/acp-view/bridge/packages.sh >"$logs/packages" 2>&1 || packages=1

main() { node --test mods/{agent-usage,factory,issues,runs,subagents}/test/*.test.mjs tests/port-forward/*.test.mjs tests/shared/*.test.mjs; }
build() { node --test tests/build/*.test.mjs; }
explorer() { cd mods/herdr-explorer && node --import ./test/hooks.mjs --test test/*.test.mjs; }
types() { node typecheck.mjs; }
acp() {
  [ "$packages" = 0 ] || { cat "$logs/packages"; cat mods/acp-view/bridge/.packages/npm.log 2>/dev/null; return 1; }
  node --test mods/acp-view/test/*.test.mjs
}

groups=(main explorer acp build types) pids=() failed=0
for g in "${groups[@]}"; do ("$g") >"$logs/$g" 2>&1 & pids+=($!); done
for i in "${!groups[@]}"; do
  g="${groups[$i]}"
  if wait "${pids[$i]}"; then echo "ok      $g: $(grep -oE '((tests|pass) [0-9]+|type check passed)$' "$logs/$g" | paste -sd, -)"
  else failed=1; echo "FAILED  $g"; cat "$logs/$g"; fi
done
exit "$failed"
