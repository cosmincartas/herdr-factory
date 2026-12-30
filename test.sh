#!/usr/bin/env bash
# Runs every test of this repository, in groups at the same time, as the pull request check does.
# Needs Node.js 22.15 or later, git and ripgrep; no Herdr. herdr-explorer has stubs of its own to load
# first, and acp-view's bridge needs its packages (installed here when they aren't).
# Don't run it as root: a test takes away the right to read a file, which root keeps.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1
unset GH_TOKEN GITHUB_TOKEN # a test checks logins without them

logs="$(mktemp -d)"
trap 'rm -rf "$logs"' EXIT

main() { node --test mods/{agent-usage,factory,issues,runs,subagents}/test/*.test.mjs tests/port-forward/*.test.mjs; }
explorer() { cd mods/herdr-explorer && node --import ./test/hooks.mjs --test test/*.test.mjs; }
acp() {
  [ -d mods/acp-view/bridge/node_modules ] || npm ci --ignore-scripts --no-audit --no-fund --prefix mods/acp-view/bridge || return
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
