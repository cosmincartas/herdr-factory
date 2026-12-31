#!/usr/bin/env bash
# Builds the mods into dist/ (installing the root's packages first when node_modules isn't what the lockfile says),
# then links this repo's layout, themes and built mods into Herdr's home, so Herdr reads them from here,
# herdr-explorer's Helix helper into ~/.local/bin, and the runbooks skill into ~/.agents/skills, with a link to
# that in ~/.claude/skills. Safe to run again. A link that points elsewhere is replaced (so a link into mods/ moves
# to dist/mods/); anything else already there is moved to <home>/.pre-herdr-factory/<time>/ (outside mods/, so Herdr
# doesn't load the backup as a mod). A build that fails ends it before any link is touched.
#
#   ./install.sh             builds, and links what isn't linked yet
#   ./install.sh --dry-run   changes nothing (no build, no Node needed), and prints a line per link it would make
#                            ("link") or thing it would replace ("replace" a link, "move" anything else)
set -euo pipefail

dry=
case "${1-}" in
  "") ;;
  --dry-run) dry=1 ;;
  *) echo "usage: install.sh [--dry-run]" >&2; exit 2 ;;
esac

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
bin="$HOME/.local/bin"
stamp="$(date +%Y%m%d-%H%M%S)"
backup="$home/.pre-herdr-factory/$stamp"

# link <source> <destination> <label>
link() {
  local src="$1" dst="$2" label="$3"
  [ -n "$dry" ] || mkdir -p "$(dirname "$dst")"
  if [ -L "$dst" ] && [ "$(readlink "$dst")" = "$src" ]; then
    [ -n "$dry" ] || echo "ok      $label"
    return
  fi
  if [ -n "$dry" ]; then
    if [ -L "$dst" ]; then echo "replace $label"
    elif [ -e "$dst" ]; then echo "move    $label"
    else echo "link    $label"; fi
    return
  fi
  if [ -L "$dst" ]; then
    rm "$dst"
  elif [ -e "$dst" ]; then
    mkdir -p "$backup/$(dirname "$label")"
    mv "$dst" "$backup/$label"
    echo "moved   $label -> $backup/$label"
  fi
  ln -s "$src" "$dst"
  echo "linked  $label"
}

if [ -z "$dry" ]; then
  how="Install Node.js 22.12 or later with npm, then run ./install.sh in a terminal."
  command -v node >/dev/null && command -v npm >/dev/null || { echo "install.sh: node or npm isn't on PATH. $how" >&2; exit 1; }
  node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 12) ? 0 : 1)' ||
    { echo "install.sh: Node.js $(node -v) is too old for the build. $how" >&2; exit 1; }
  # One install or build at a time (the Factory button, watch.sh, a terminal): npm ci twice in one folder breaks node_modules.
  # The kernel drops the lock when this ends, however it ends. Only this layer locks: build.mjs doesn't.
  exec 9<"$repo"; flock 9
  # npm's own record of what is installed against the lockfile, and the packages' folders being there, so a second run
  # needs no network.
  packages_ok() {
    node -e '
      const fs = require("fs"), read = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")).packages; } catch {} };
      const dir = process.argv[1], here = (k) => fs.existsSync(dir + "/" + k);
      const want = read(dir + "/package-lock.json"), got = read(dir + "/node_modules/.package-lock.json") ?? {};
      process.exit(want && Object.entries(want).every(([k, p]) => !k || p.optional || (got[k]?.version === p.version && here(k)))
        && Object.entries(got).every(([k, p]) => want[k]?.version === p.version && here(k)) ? 0 : 1)' "$repo"
  }
  if ! packages_ok; then
    # --include=dev: Rolldown is a dev dependency, which a shell with NODE_ENV=production would leave out.
    ( cd "$repo" && npm ci --ignore-scripts --include=dev --no-audit --no-fund >&2 ) ||
      { echo "install.sh: npm ci failed (no network?). The mods stay as they were built last." >&2; exit 1; }
  fi
  node "$repo/build.mjs"
  exec 9<&- # the links need no lock
fi

for f in "$repo"/layouts/*; do link "$f" "$home/layouts/$(basename "$f")" "layouts/$(basename "$f")"; done
for f in "$repo"/themes/*.json; do link "$f" "$home/themes/$(basename "$f")" "themes/$(basename "$f")"; done
for d in "$repo"/mods/*/; do
  name="$(basename "$d")"
  link "$repo/dist/mods/$name" "$home/mods/$name" "mods/$name"
done
link "$repo/dist/mods/herdr-explorer/bin/herdr-explorer" "$bin/herdr-explorer" "bin/herdr-explorer"
link "$repo/skills/runbooks" "$HOME/.agents/skills/runbooks" "agents/skills/runbooks"
# Where ~/.claude/skills is ~/.agents/skills, the link above is the one, and a second would point to itself.
if ! [ "$HOME/.claude/skills" -ef "$HOME/.agents/skills" ]; then
  link "$HOME/.agents/skills/runbooks" "$HOME/.claude/skills/runbooks" "claude/skills/runbooks"
fi

[ -z "$dry" ] || exit 0
echo
echo "Switch to it: herdr-app do layout.switch '{\"name\":\"herdr-factory\"}'  (or ctrl-shift-l)"
