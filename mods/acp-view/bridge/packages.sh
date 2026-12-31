#!/bin/sh
# The bridge's packages: makes node_modules here the packages of package-lock.json.
# When they already are, it runs one cmp and neither npm nor node.
# Exit 0: ready, nothing on stdout. Exit 1: not ready, and stderr says why.
#
# node_modules is a link to .packages/<time>-<pid>/node_modules, a folder per install, so a bridge
# that runs goes on reading the folder it started from (Node keeps the real path of what it loads).
cd "$(dirname "$0")" || exit 1
store=.packages lock=$store/lock gate=$store/lock.takeover stamp=node_modules/.lock-installed
polls=1080 # of 0.5 s: 9 minutes, less than the limit of prepare() in link.js

ready() { cmp -s package-lock.json "$stamp" 2>/dev/null; }
# A run of this script, not another process with a pid that was used again.
alive() { ps -p "$1" -o args= 2>/dev/null | grep -q 'packages\.sh'; }
fail() { echo "$*" >&2; exit 1; }
release() { [ "$(readlink "$lock" 2>/dev/null)" = "pid-$$" ] && rm -f "$lock"; }

# Removes the folders nobody uses: not the one node_modules points to, not one that a start is
# installing into, not one in the command line of a process (each bridge's Claude adapter).
sweep() {
  now=$(readlink node_modules 2>/dev/null) || return 0
  procs=$(ps -A -ww -o args= 2>/dev/null) && [ -n "$procs" ] || return 0
  for d in "$store"/*/; do
    d=${d%/}
    [ -d "$d" ] && [ "$d/node_modules" != "$now" ] || continue
    alive "${d##*-}" && continue
    case "$procs" in *"/$d/"*) continue ;; esac
    rm -rf "$d"
  done
  rm -f "$store"/link-*
}

if ready; then
  set -- "$store"/*/
  [ $# -gt 1 ] || exit 0 # the usual start ends here; with a folder too many it goes on, to sweep
fi

mkdir -p "$store" || fail "The bridge's packages: can't write in $(pwd -P)"
n=0 waited=
# ln -s makes the lock and names its owner in one step, and fails when there is one.
until ln -s "pid-$$" "$lock" 2>/dev/null; do
  n=$((n + 1))
  [ "$n" -le "$polls" ] || fail "Another start is still installing the bridge's packages ($(pwd -P)/$lock); this one tries again."
  owner=$(readlink "$lock" 2>/dev/null) || { sleep 0.1; continue; }
  if [ "$owner" != "pid-$$" ] && alive "${owner#pid-}"; then
    ready && exit 0
    waited=1; sleep 0.5
  # Its owner is gone. Only the holder of the gate removes a lock, and only the one it saw:
  # a waiter that saw the same owner earlier finds another lock, or none, and leaves it.
  elif ln -s "pid-$$" "$gate" 2>/dev/null; then
    [ "$(readlink "$lock" 2>/dev/null)" = "$owner" ] && rm -f "$lock"
    rm -f "$gate"
  else
    g=$(readlink "$gate" 2>/dev/null) && ! alive "${g#pid-}" && rm -f "$gate" # a take-over that was cut off
    sleep 0.1
  fi
done
trap release EXIT
trap 'exit 1' HUP INT TERM
if ready; then sweep; exit 0; fi
# The start this one waited for failed: the same reason, without a second try in a row.
if [ -n "$waited" ] && [ -f "$store/failed" ]; then cat "$store/failed" >&2; exit 1; fi
rm -f "$store/failed"

command -v npm >/dev/null 2>&1 || fail "The bridge's packages aren't installed, and npm isn't on PATH to install them."
new=$store/$(date +%Y%m%d-%H%M%S)-$$
mkdir "$new" && cp package.json package-lock.json "$new/" || fail "The bridge's packages: can't write in $(pwd -P)/$store"
(cd "$new" && npm ci --ignore-scripts --no-audit --no-fund --no-progress --no-update-notifier --loglevel=error) >"$store/npm.log" 2>&1
status=$?
if [ "$status" -ne 0 ]; then
  why=$(grep -E '^npm (error|ERR!) +[^ ]' "$store/npm.log" | grep -v -E '^npm (error|ERR!) +(at |A complete log)' | head -n 4 | sed -E 's/^npm (error|ERR!) +//' | tr '\n' ' ')
  [ -n "$why" ] || why=$(tail -n 3 "$store/npm.log" | tr '\n' ' ')
  [ -n "$why" ] || why="it ended with status $status and said nothing"
  rm -rf "$new"
  echo "The bridge's packages can't be installed (npm ci): $(printf %s "$why" | cut -c 1-400). All of it: $(pwd -P)/$store/npm.log" >"$store/failed"
  cat "$store/failed" >&2
  exit 1
fi
mkdir -p "$new/node_modules" && cp "$new/package-lock.json" "$new/node_modules/.lock-installed" || fail "The bridge's packages: can't write in $(pwd -P)/$new"
sync # the files are on the disk before anything points to them

ln -s "$new/node_modules" "$store/link-$$" || fail "The bridge's packages: can't write in $(pwd -P)/$store"
# A folder from before this script, or from npm by hand: out of the way, once.
if [ ! -L node_modules ] && [ -e node_modules ]; then mv node_modules "$store/before-$$" || fail "The bridge's packages: can't move $(pwd -P)/node_modules"; fi
# rename(2) puts the new link in the old one's place in one step; mv would follow the old link.
node -e 'require("node:fs").renameSync(process.argv[1], "node_modules")' "$store/link-$$" || fail "The bridge's packages: can't link $(pwd -P)/node_modules"
rm -rf "$store/before-$$"
sweep
exit 0
