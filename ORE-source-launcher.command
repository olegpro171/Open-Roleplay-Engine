#!/bin/bash
entry="$(dirname -- "$0")/ORE-source-launcher.sh"
if [ ! -f "$entry" ] || [ ! -s "$entry" ] || ! /bin/bash -n "$entry"; then
  case "${LC_ALL:-${LC_MESSAGES:-${LANG:-en}}}" in
    ru*) echo "Восстановите файл $entry из этой версии ORE." >&2 ;;
    *) echo "Restore $entry from this ORE revision." >&2 ;;
  esac
  exit 1
fi
exec /bin/bash "$entry" "$@"
