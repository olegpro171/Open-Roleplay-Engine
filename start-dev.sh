#!/bin/bash
set -euo pipefail
umask 077
[ "$#" -eq 0 ] || { echo 'Usage: start-dev.sh (no arguments)' >&2; exit 1; }
ore_source=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
ore_home="$ore_source/ore-development"
[ ! -L "$ore_home" ] && [ ! -L "$ore_home/cache" ] || { echo 'ore-development must be a real directory, not a symbolic link.' >&2; exit 1; }
. "$ore_source/scripts/release/load-env.sh"
ore_load_checkout_settings "$ore_source"
command -v node >/dev/null && command -v npm >/dev/null || { echo 'ORE development requires system Node 22.14+ (22.x) or 24.x and npm.' >&2; exit 1; }
mkdir -p "$ore_home/cache"
mkdir "$ore_home/cache/build.lock" 2>/dev/null || { echo 'Another build or session owns cache/build.lock.' >&2; exit 75; }
trap 'rmdir "$ore_home/cache/build.lock"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP
[ ! -d "$ore_home/cache/checkout.lock" ] || { echo 'Another launcher owns cache/checkout.lock.' >&2; exit 75; }
node "$ore_source/scripts/start-development.mjs"
node "$ore_source/scripts/release/portable-launch.mjs" "$ore_home" "$ore_source" --working-tree
