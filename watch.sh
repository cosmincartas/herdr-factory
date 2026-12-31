#!/usr/bin/env bash
# Live reload for the linked layout and mods. A change in mods/<name>/ rebuilds dist/mods/<name>/ (build.mjs); a change in
# shared/ rebuilds every mod, and only the mods that import the file come out changed. Then the link in Herdr's home is
# touched, because Herdr doesn't see changes inside a symlinked folder. A save that changes nothing in dist/ (a README, a
# test, a comment) reloads nothing. A layout is linked as it is, and touched. A source error is printed and the last build
# stays; the next good save builds. Only layouts/, mods/ and shared/ count. inotifywait -r can miss a folder made right
# after its parent, so after a burst that made one it is started again, and every mod is built once more.
# Leave it running while editing (Ctrl+C stops it). Needs Node.js, bash 5, inotify-tools and flock (util-linux).
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"

command -v inotifywait >/dev/null || { echo "watch.sh needs inotifywait (inotify-tools)" >&2; exit 1; }
command -v flock >/dev/null || { echo "watch.sh needs flock (util-linux)" >&2; exit 1; }
command -v node >/dev/null || { echo "watch.sh needs Node.js 22.12 or later" >&2; exit 1; }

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


# The repository is watched as a whole, so that a folder that a checkout removes and brings back is watched again; not
# dist/, which the build writes. Events arrive on fd 3 as "EVENTS|path".
fixed="$(printf %s "$repo" | sed 's/[][\.*^$(){}?+|/]/\\&/g')"
err="$(mktemp)"
pid=""
trap 'exit 143' TERM
trap 'exit 130' INT
trap '[ -z "$pid" ] || kill "$pid" 2>/dev/null; rm -f "$err"' EXIT
# Starts inotifywait (the last one is ended) and returns when it watches everything.
watch() {
  [ -z "$pid" ] || kill "$pid" 2>/dev/null
  exec 3< <(exec inotifywait -mr -e close_write,moved_to,moved_from,create,delete \
    --exclude "/(node_modules|\.git|\.packages)(/|\$)|^$fixed/dist(/|\$)" --format '%e|%w%f' "$repo" 2>"$err")
  pid=$!
  until grep -q 'Watches established' "$err"; do
    kill -0 "$pid" 2>/dev/null || { cat "$err" >&2; echo "inotifywait ended" >&2; exit 1; }
    sleep 0.05
  done
  echo "Watching $repo (layouts, mods, shared) -> $home"
}
# What one event of layouts/, mods/ or shared/ asks for; fails for any other event.
note() {
  local ev="${1%%|*}" rel="${1#*|}"
  rel="${rel#"$repo"/}"
  case "$rel" in
    mods/*)    name="${rel#mods/}"; mods["${name%%/*}"]=1 ;;
    mods|shared|shared/*) all=1 ;;
    layouts/*) if [ -L "$home/$rel" ]; then reload "$rel"; fi ;;
    layouts)   ;;
    *) return 1 ;;
  esac
  case "$ev" in *ISDIR*) case "$ev" in *CREATE*|*MOVED_TO*) fresh=1 ;; esac ;; esac
}
now() { echo "${EPOCHREALTIME//[.,]/}"; }
# Every mod, named, so that one broken mod fails alone; those of this burst that are gone stay named (their built files go).
every() { local d; for d in "$repo"/mods/*/; do mods["$(basename "$d")"]=1; done; }

watch
build
while :; do
  IFS= read -r -u 3 line || { echo "inotifywait ended" >&2; exit 1; }
  declare -A mods=()
  all=0 fresh=0
  note "$line" || continue
  # A burst of saves (a git checkout) is one build: it ends 0.2 s after the last event that counts.
  end=$(( $(now) + 200000 ))
  while left=$(( end - $(now) )); [ "$left" -gt 0 ]; do
    printf -v wait '%d.%06d' $((left / 1000000)) $((left % 1000000))
    status=0; IFS= read -r -t "$wait" -u 3 line || status=$?
    [ "$status" -le 128 ] || continue
    [ "$status" -eq 0 ] || { echo "inotifywait ended" >&2; exit 1; }
    ! note "$line" || end=$(( $(now) + 200000 ))
  done
  # Started anew before the build, which then takes what was saved in a new folder before it was watched.
  if [ "$fresh" -eq 1 ]; then watch; all=1; fi
  [ "$all" -eq 0 ] || every
  [ "${#mods[@]}" -eq 0 ] || build "${!mods[@]}"
done
