#!/bin/sh
# Render-budget check for one scenario.
#
#   sh test/budget.sh SCENARIO
#
# Bundles test/budget/SCENARIO.js (it subclasses Explorer from main.ts and seeds the state of its parts) with the
# repository's Rolldown into main.js in a temp folder, puts link.js, mod.json and the icons beside it, then
# runs `herdr-app check` on that folder: Herdr loads only JavaScript. It needs the root's packages
# (npm ci) and never writes dist/. Prints what check printed and exits with its status: the
# host's uncatchable interrupt is the oracle, so exit 1 with "interrupted" means the seeded work
# is over the render/init budget. The temp folder is removed; ~/.config/herdr-app is not touched.
set -u

scenario="${1:-}"
if [ -z "$scenario" ]; then
  echo "usage: sh test/budget.sh SCENARIO" >&2
  exit 2
fi

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
mod=$(CDPATH= cd -- "$here/.." && pwd)
script="$here/budget/$scenario.js"
if [ ! -f "$script" ]; then
  echo "budget: no scenario test/budget/$scenario.js" >&2
  exit 2
fi
if ! command -v herdr-app >/dev/null 2>&1; then
  echo "budget: herdr-app is not on PATH" >&2
  exit 2
fi

tmp=$(mktemp -d "${TMPDIR:-/tmp}/herdr-explorer-budget.XXXXXX") || exit 2
trap 'rm -rf "$tmp"' EXIT HUP INT TERM

rolldown="$mod/../../node_modules/.bin/rolldown"
if [ ! -x "$rolldown" ]; then
  echo "budget: no Rolldown: run npm ci --ignore-scripts --include=dev in the repository" >&2
  exit 2
fi
# mod.json declares link_handlers, so check wants a link.js too.
for pair in "$script:main" "$mod/link.ts:link"; do
  if ! output=$("$rolldown" "${pair%:*}" --file "$tmp/${pair##*:}.js" --format esm --platform neutral \
    --external herdr,gpui-kit,gpui-base,websocket 2>&1); then
    printf '%s\n' "$output" >&2
    exit 2
  fi
done
cp "$mod/mod.json" "$mod"/*.svg "$tmp" || exit 2

if output=$(herdr-app check "$tmp" 2>&1); then
  status=0
else
  status=$?
fi
printf '%s\n' "$output"
exit "$status"
