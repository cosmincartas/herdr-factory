#!/bin/sh
# Saves the clipboard's image to a file and prints its path, for a paste into
# the acp-view composer: Herdr's mod API reads only text from the clipboard.
# Wayland: wl-paste. X11: xclip. macOS: osascript.
# On failure, the reason is on stderr: exit 1, or 2 when there is no image.
set -u
umask 077
fail() { echo "$2" >&2; exit "$1"; }

dir="${XDG_STATE_HOME:-$HOME/.local/state}/herdr-acp-view/pasted"
mkdir -p "$dir" || fail 1 "Could not create $dir"
# A picture is read when its message is sent, so older ones aren't needed.
find "$dir" -type f -name 'pasted-*' -mtime +1 -exec rm -f {} + 2>/dev/null
base="$dir/pasted-$(date +%Y%m%d-%H%M%S)-$$"

# The first type Claude accepts among those on stdin, one per line.
choose() {
  types="$(cat)"
  for m in image/png image/jpeg image/webp image/gif; do
    if printf '%s\n' "$types" | grep -qx "$m"; then echo "$m"; return; fi
  done
}

if [ "$(uname -s)" = Darwin ]; then
  out="$base.png"
  osascript - "$out" >/dev/null 2>&1 <<'APPLESCRIPT' || { rm -f "$out"; fail 2 "The clipboard has no image"; }
on run argv
  set img to the clipboard as «class PNGf»
  set f to open for access (POSIX file (item 1 of argv)) with write permission
  try
    write img to f
    close access f
  on error e
    close access f
    error e
  end try
end run
APPLESCRIPT
else
  if [ -n "${WAYLAND_DISPLAY-}" ] && command -v wl-paste >/dev/null; then
    type="$(wl-paste --list-types 2>/dev/null | choose)"
    get() { wl-paste --no-newline --type "$type"; }
  elif [ -n "${DISPLAY-}" ] && command -v xclip >/dev/null; then
    type="$(xclip -selection clipboard -t TARGETS -o 2>/dev/null | choose)"
    get() { xclip -selection clipboard -t "$type" -o; }
  elif [ -n "${WAYLAND_DISPLAY-}" ]; then
    fail 1 "Install wl-clipboard to paste images"
  else
    fail 1 "Install xclip to paste images"
  fi
  [ -n "$type" ] || fail 2 "The clipboard has no PNG, JPEG, WebP or GIF image"
  out="$base.${type#image/}"
  get >"$out" 2>/dev/null || { rm -f "$out"; fail 1 "Could not read the clipboard's image"; }
fi
[ -s "$out" ] || { rm -f "$out"; fail 1 "The clipboard's image is empty"; }
echo "$out"
