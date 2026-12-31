#!/usr/bin/env bash
# Live reload for the linked layout and mods. A change in mods/<name>/ rebuilds dist/mods/<name>/ (build.mjs); a change in
# shared/ rebuilds every mod, and only the mods that import the file come out changed. Then the link in Herdr's home is
# touched, because Herdr doesn't see changes inside a symlinked folder. A save that changes
# nothing in dist/ (a README, a test, a comment) reloads nothing. A layout is linked as it is, and touched. A source
# error is printed and the last build stays; the next good save builds. Leave it running while editing (Ctrl+C stops it).
# Needs Node.js, inotify-tools and flock (util-linux).
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"

command -v inotifywait >/dev/null || { echo "watch.sh needs inotifywait (inotify-tools)" >&2; exit 1; }
command -v flock >/dev/null || { echo "watch.sh needs flock (util-linux)" >&2; exit 1; }
command -v node >/dev/null || { echo "watch.sh needs Node.js 22.12 or later" >&2; exit 1; }
echo "Watching $repo (layouts, mods, shared) -> $home"

# Touches a link of Herdr's home so Herdr reloads what it leads to; a link it can't touch is said, and watching goes on.
reload() {
  if touch -h "$home/$1" 2>/dev/null; then echo "$(date +%T) reload $1"
  else echo "$(date +%T) couldn't touch $home/$1: Herdr won't reload it"; fi
}

# Builds the named mods (all without a name) and touches the link of each one whose files in dist/ changed; fails when
# the build does. One build at a time with install.sh and the Factory button: build.mjs itself doesn't lock.
try_build() {
  local out name
  out="$(flock "$repo" node "$repo/build.mjs" "$@")" || return 1
  while read -r _ name; do
    [ -n "$name" ] || continue
    if [ -L "$home/mods/$name" ]; then reload "mods/$name"
    else echo "$(date +%T) built  mods/$name (not linked: ./install.sh)"; fi
  done <<<"$out"
}
# One broken mod fails the whole build, so the mods saved with it are built one by one: the good ones arrive.
build() {
  local name
  try_build "$@" && return 0
  if [ "$#" -gt 1 ]; then
    for name in "$@"; do try_build "$name" || echo "$(date +%T) not built: mods/$name, fix it and save again"; done
  else
    echo "$(date +%T) not built: fix it and save again"
  fi
}
build

# The whole repository is watched, so that a folder that a checkout removes and brings back (shared/) is watched again.
# Not dist/: this script writes there.
dist="$(printf %s "$repo/dist" | sed 's/[][\.*^$(){}?+|/]/\\&/g')"
inotifywait -mrq -e close_write,moved_to,moved_from,create,delete \
  --exclude "/(node_modules|\.git|\.packages)(/|\$)|^$dist(/|\$)" --format '%w%f' "$repo" |
while read -r path; do
  declare -A mods=()
  all=0
  while :; do
    rel="${path#"$repo"/}"
    # What an install makes, the folders themselves included, isn't a change of the mod.
    case "$rel/" in
      */node_modules/*|*/.packages/*|*/.git/*) ;;
      mods/*)    name="${rel#mods/}"; mods["${name%%/*}"]=1 ;;
      shared/*)  all=1 ;;
      layouts/*) if [ -L "$home/$rel" ]; then reload "$rel"; fi ;;
    esac
    read -r -t 0.2 path || break # a burst of saves (a git checkout) is one build
  done
  # A shared file is built into the mods that import it: every mod is named, with those of this burst that are gone (their
  # built files go). Naming them, rather than none, lets one broken mod fail alone.
  if [ "$all" -eq 1 ]; then for d in "$repo"/mods/*/; do mods["$(basename "$d")"]=1; done; fi
  [ "${#mods[@]}" -eq 0 ] || build "${!mods[@]}"
done
