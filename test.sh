#!/usr/bin/env bash
# Runs every test of this repository, in groups at the same time, as the pull request check does.
# Needs Node.js 22.15 or later, git and ripgrep; no Herdr. herdr-explorer has stubs of its own to load
# first, and acp-view's bridge needs its packages (installed here when they aren't its lockfile's).
# Don't run it as root: a test takes away the right to read a file, which root keeps.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1
unset GH_TOKEN GITHUB_TOKEN # a test checks logins without them

logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT

# The bridge's packages are made ready before any group starts: a group that reads this checkout (the
# install test of main) must not see them arrive.
packages=0
sh mods/acp-view/bridge/packages.sh >"$logs/packages" 2>&1 || packages=1

main() { node --test mods/{agent-usage,factory,issues,runs,subagents}/test/*.test.mjs tests/port-forward/*.test.mjs; }
explorer() { cd mods/herdr-explorer && node --import ./test/hooks.mjs --test test/*.test.mjs; }
acp() {
  [ "$packages" = 0 ] || { cat "$logs/packages"; cat mods/acp-view/bridge/.packages/npm.log 2>/dev/null; return 1; }
  node --test mods/acp-view/test/*.test.mjs
}

groups=(main explorer acp) pids=() failed=0
for g in "${groups[@]}"; do ("$g") >"$logs/$g" 2>&1 & pids+=($!); done
for i in "${!groups[@]}"; do
  g="${groups[$i]}"
  if wait "${pids[$i]}"; then echo "ok      $g: $(grep -oE '(tests|pass) [0-9]+$' "$logs/$g" | paste -sd, -)"
  else failed=1; echo "FAILED  $g"; cat "$logs/$g"; fi
done
exit "$failed"
