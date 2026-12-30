#!/usr/bin/env bash
# Links this repo's layout, themes and mods into Herdr's home, so Herdr reads them
# from here, herdr-explorer's Helix helper into ~/.local/bin, and the runbooks
# skill into ~/.agents/skills, with a link to that in ~/.claude/skills. Safe to run
# again. A link that points elsewhere is replaced; anything else already there
# is moved to <home>/.pre-herdr-factory/<time>/ (outside mods/, so Herdr
# doesn't load the backup as a mod).
#
#   ./install.sh             links what isn't linked yet
#   ./install.sh --dry-run   changes nothing, and prints a line per link it would make ("link") or
#                            thing it would replace ("replace" a link, "move" anything else)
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

for f in "$repo"/layouts/*; do link "$f" "$home/layouts/$(basename "$f")" "layouts/$(basename "$f")"; done
for f in "$repo"/themes/*.json; do link "$f" "$home/themes/$(basename "$f")" "themes/$(basename "$f")"; done
for d in "$repo"/mods/*/; do
  name="$(basename "$d")"
  link "$repo/mods/$name" "$home/mods/$name" "mods/$name"
done
link "$repo/mods/herdr-explorer/bin/herdr-explorer" "$bin/herdr-explorer" "bin/herdr-explorer"
link "$repo/skills/runbooks" "$HOME/.agents/skills/runbooks" "agents/skills/runbooks"
# Where ~/.claude/skills is ~/.agents/skills, the link above is the one, and a second would point to itself.
if ! [ "$HOME/.claude/skills" -ef "$HOME/.agents/skills" ]; then
  link "$HOME/.agents/skills/runbooks" "$HOME/.claude/skills/runbooks" "claude/skills/runbooks"
fi

[ -z "$dry" ] || exit 0
echo
echo "Switch to it: herdr-app do layout.switch '{\"name\":\"herdr-factory\"}'  (or ctrl-shift-l)"
