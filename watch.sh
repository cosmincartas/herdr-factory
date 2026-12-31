#!/usr/bin/env bash
# Live reload for the linked layout and mods. A change in mods/<name>/ rebuilds dist/mods/<name>/ (build.mjs); then the
# link in Herdr's home is touched, because Herdr doesn't see changes inside a symlinked folder. A save that changes
# nothing in dist/ (a README, a test, a comment) reloads nothing. A layout is linked as it is, and touched. A source
# error is printed and the last build stays; the next good save builds. Leave it running while editing (Ctrl+C stops it).
# Needs Node.js, inotify-tools and flock (util-linux).
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"

command -v inotifywait >/dev/null || { echo "watch.sh needs inotifywait (inotify-tools)" >&2; exit 1; }
command -v flock >/dev/null || { echo "watch.sh needs flock (util-linux)" >&2; exit 1; }
command -v node >/dev/null || { echo "watch.sh needs Node.js 22.12 or later" >&2; exit 1; }
echo "Watching $repo/{layouts,mods} -> $home"

# Builds the named mods (all without a name) and touches the link of each one whose files in dist/ changed.
# One build at a time with install.sh and the Factory button: build.mjs itself doesn't lock.
build() {
  local out name
  out="$(flock "$repo" node "$repo/build.mjs" "$@")" || { echo "$(date +%T) not built: fix it and save again"; return 0; }
  while read -r _ name; do
    [ -n "$name" ] || continue
    if [ -L "$home/mods/$name" ]; then touch -h "$home/mods/$name"; echo "$(date +%T) reload mods/$name"
    else echo "$(date +%T) built  mods/$name (not linked: ./install.sh)"; fi
  done <<<"$out"
}
build

inotifywait -mrq -e close_write,moved_to,moved_from,create,delete \
  --exclude '/(node_modules|\.git)/' --format '%w%f' "$repo/layouts" "$repo/mods" |
while read -r path; do
  declare -A mods=()
  while :; do
    rel="${path#"$repo"/}"
    case "$rel" in
      mods/*)    name="${rel#mods/}"; mods["${name%%/*}"]=1 ;;
      layouts/*) if [ -L "$home/$rel" ]; then touch -h "$home/$rel"; echo "$(date +%T) reload $rel"; fi ;;
    esac
    read -r -t 0.2 path || break # a burst of saves (a git checkout) is one build
  done
  [ "${#mods[@]}" -eq 0 ] || build "${!mods[@]}"
done
