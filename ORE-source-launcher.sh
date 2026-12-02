#!/bin/bash
set -euo pipefail
umask 077
source_root=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
launcher="$source_root/scripts/release/source-launch.sh"
if [ ! -s "$launcher" ] || [ ! -f "$launcher" ] || [ -L "$launcher" ] || ! /bin/bash -n "$launcher" || ! . "$launcher" || ! declare -F ore_source_launch >/dev/null; then
  case "${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}}" in
    ru*) echo "Восстановите файл $launcher из этой версии ORE." >&2 ;;
    *) echo "Restore $launcher from this ORE revision." >&2 ;;
  esac
  exit 1
fi
ore_source_launch "$@"
