#!/bin/sh
# The bridge's packages: makes node_modules here the packages of package-lock.json.
# When they already are, it runs one cmp and neither npm nor node.
# Exit 0: ready, nothing on stdout. Exit 1: not ready, and stderr says why.
#
# node_modules is a link to .packages/<time>-<pid>/node_modules, a folder per install, so a bridge
# that runs goes on reading the folder it started from (Node keeps the real path of what it loads).
cd "$(dirname "$0")" || exit 1
store=.packages lock=$store/lock gate=$store/lock.takeover stamp=node_modules/.lock-installed
polls=1080 # of 0.5 s: 9 minutes, less than the limit of prepare() in link.ts

ready() { cmp -s package-lock.json "$stamp" 2>/dev/null; }
# A run of this script, not another process with a pid that was used again.
alive() { ps -p "$1" -o args= 2>/dev/null | grep -q 'packages\.sh'; }
fail() { echo "$*" >&2; exit 1; }
release() { [ "$(readlink "$lock" 2>/dev/null)" = "pid-$$" ] && rm -f "$lock"; }

# Removes what nobody uses: the folders (not the one node_modules points to, not one that a start is
# installing into, not one in the command line of a process: each bridge's Claude adapter), and the
# links and logs of a start that ended. What a start that runs owns stays, whoever sweeps.
sweep() {
  [ -L node_modules ] || return 0
  procs=$(ps -A -ww -o args= 2>/dev/null) && [ -n "$procs" ] || return 0
  for d in "$store"/*/; do
    d=${d%/}
    [ -d "$d" ] || continue
    alive "${d##*-}" && continue
    case "$procs" in *"/$d/"*) continue ;; esac
    # Where node_modules points is read last, after the checks that take time: an install that ended while this
    # sweep ran has moved the link to its folder, and the folder it ended is not unused.
    # When it can't be read, nothing is known about what is in use: nothing is removed.
    cur=$(readlink node_modules 2>/dev/null) && [ -n "$cur" ] || return 0
    [ "$cur" = "$d/node_modules" ] && continue
    rm -rf "$d"
  done
  for f in "$store"/link-*; do
    [ -L "$f" ] && ! alive "${f##*-}" && rm -f "$f"
  done
  for f in "$store"/npm.*.log; do
    [ -f "$f" ] || continue
    p=${f%.log}
    alive "${p##*.}" || rm -f "$f"
  done
}

# The owner of the lock is gone. Only the holder of the gate removes a lock, and only the one it saw:
# a waiter that saw the same owner earlier finds another lock, or none, and leaves it.
takeover() {
  if ln -s "pid-$$" "$gate" 2>/dev/null; then
    [ "$(readlink "$lock" 2>/dev/null)" = "$1" ] && rm -f "$lock"
    rm -f "$gate"
  else
    # A take-over that was cut off leaves its gate. Two waiters can read that dead gate together; the
    # second then removes the first's new gate, and both take the lock. Two installs at once: each is
    # in a folder of its own and sweep leaves what a live start owns, so neither breaks the other.
    g=$(readlink "$gate" 2>/dev/null) && ! alive "${g#pid-}" && rm -f "$gate"
    sleep 0.1
  fi
}

have=
if ready; then
  set -- "$store"/*/
  # The usual start ends here: one folder and no lock. With a folder too many, or a lock (of a start that
  # was cut off, or one that runs), it goes on: to take the lock over and sweep.
  [ $# -gt 1 ] || [ -L "$lock" ] || exit 0
  # The packages are right, so a lock that a live start has, a gate that one holds, or a store that can't be
  # written, only means that nobody sweeps now: no waiting. A lock whose owner is gone is taken over once.
  if ln -s probe "$store/link-$$" 2>/dev/null && rm -f "$store/link-$$"; then
    if ln -s "pid-$$" "$lock" 2>/dev/null; then have=1
    else
      owner=$(readlink "$lock" 2>/dev/null) && ! alive "${owner#pid-}" && takeover "$owner" && ln -s "pid-$$" "$lock" 2>/dev/null && have=1
    fi
  fi
  if [ -n "$have" ]; then
    trap release EXIT
    trap 'exit 1' HUP INT TERM
    sweep
  fi
  # The lockfile may have changed since the first check: ready now, or the start goes on to install.
  ready && exit 0
fi

mkdir -p "$store" 2>/dev/null && ln -s probe "$store/link-$$" 2>/dev/null && rm -f "$store/link-$$" || fail "The bridge's packages: can't write in $(pwd -P)/$store"
n=0 waited=
# ln -s makes the lock and names its owner in one step, and fails when there is one. A start that got it
# above, with the packages right a moment ago, has it still.
until [ -n "$have" ] || ln -s "pid-$$" "$lock" 2>/dev/null; do
  n=$((n + 1))
  [ "$n" -le "$polls" ] || fail "Another start is still installing the bridge's packages ($(pwd -P)/$lock); this one tries again."
  owner=$(readlink "$lock" 2>/dev/null) || { sleep 0.1; continue; }
  if [ "$owner" != "pid-$$" ] && alive "${owner#pid-}"; then
    ready && exit 0
    waited=1; sleep 0.5
  else
    takeover "$owner"
  fi
done
trap release EXIT
trap 'exit 1' HUP INT TERM
# The start this one waited for failed: the same reason, without a second try in a row.
if ! ready && [ -n "$waited" ] && [ -f "$store/failed" ]; then cat "$store/failed" >&2; exit 1; fi
rm -f "$store/failed"

tries=0
while ! ready; do
  tries=$((tries + 1))
  [ "$tries" -le 3 ] || fail "The bridge's packages: package-lock.json changed again and again while npm ran. Start again."
  command -v npm >/dev/null 2>&1 || fail "The bridge's packages aren't installed, and npm isn't on PATH to install them."
  command -v node >/dev/null 2>&1 || fail "The bridge's packages are installed by npm, but node isn't on PATH to check them."
  # A folder for each try, the number of the try before the pid (the pid last: alive needs it), so that a try
  # never meets the folder that an earlier try of this start linked. A log for each start: an npm that
  # outlives its start writes to its own.
  new=$store/$(date +%Y%m%d-%H%M%S)-$tries-$$ log=$store/npm.$$.log
  mkdir "$new" && cp package.json package-lock.json "$new/" || fail "The bridge's packages: can't write in $(pwd -P)/$store"
  (cd "$new" && npm ci --ignore-scripts --no-audit --no-fund --no-progress --no-update-notifier --loglevel=error) >"$log" 2>&1
  status=$?
  if [ "$status" -eq 0 ]; then
    # npm leaves out a platform's native part of a package when it can't get it, and succeeds; the bridge needs it at its start.
    # Node looks in the folders above this one too, and finds the packages of the install before: every file that
    # the require loaded must be in this folder (its real path), or the part is missing.
    # Only what @resvg/resvg-js itself loaded counts (its entry in require.cache, and the modules under it), not what
    # a --require of the user loaded before. The text names the package first and the path after, so that a cut keeps the name.
    check=$(cd "$new" && node -e '
      const root = require("node:fs").realpathSync(process.cwd()) + require("node:path").sep;
      let entry;
      try { entry = require.resolve("@resvg/resvg-js"); require(entry) } catch (e) { console.error(String(e.message).split("\n")[0]); process.exit(1) }
      const seen = new Set(), todo = [require.cache[entry]];
      for (const m of todo) {
        if (!m || seen.has(m)) continue;
        seen.add(m);
        todo.push(...m.children);
        if (m.filename.startsWith(root)) continue;
        const k = m.filename.match(/.*node_modules\/((?:@[^\/]+\/)?[^\/]+)\//);
        console.error((k ? k[1] : m.filename) + " is not in the new packages; it was loaded from " + m.filename);
        process.exit(1);
      }
    ' 2>&1) || {
      status=1
      printf 'npm error The packages came without what the bridge needs: %s\n' "$check" >>"$log"
    }
  fi
  if [ "$status" -ne 0 ]; then
    why=$(grep -E '^npm (error|ERR!) +[^ ]' "$log" | grep -v -E '^npm (error|ERR!) +(at |A complete log)' | head -n 4 | sed -E 's/^npm (error|ERR!) +//' | tr '\n' ' ')
    [ -n "$why" ] || why=$(tail -n 3 "$log" | tr '\n' ' ')
    [ -n "$why" ] || why="it ended with status $status and said nothing"
    mv -f "$log" "$store/npm.log"
    rm -rf "$new"
    echo "The bridge's packages can't be installed (npm ci): $(printf %s "$why" | cut -c 1-400). All of it: $(pwd -P)/$store/npm.log" >"$store/failed"
    cat "$store/failed" >&2
    exit 1
  fi
  mv -f "$log" "$store/npm.log"
  # The lockfile changed while npm ran: these packages are the old ones; the loop prepares again.
  cmp -s package-lock.json "$new/package-lock.json" || { rm -rf "$new"; continue; }
  mkdir -p "$new/node_modules" && cp "$new/package-lock.json" "$new/node_modules/.lock-installed" || fail "The bridge's packages: can't write in $(pwd -P)/$new"
  sync # the files are on the disk before anything points to them

  ln -s "$new/node_modules" "$store/link-$$" || fail "The bridge's packages: can't write in $(pwd -P)/$store"
  # A folder from before this script, or from npm by hand: out of the way, once.
  if [ ! -L node_modules ] && [ -e node_modules ]; then mv node_modules "$store/before-$$" || fail "The bridge's packages: can't move $(pwd -P)/node_modules"; fi
  # rename(2) puts the new link in the old one's place in one step; mv would follow the old link.
  node -e 'require("node:fs").renameSync(process.argv[1], "node_modules")' "$store/link-$$" || fail "The bridge's packages: can't link $(pwd -P)/node_modules"
  rm -rf "$store/before-$$"
done
sweep
exit 0
