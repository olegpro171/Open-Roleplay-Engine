#!/bin/bash
set -euo pipefail
umask 077
source_root=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
. "$source_root/scripts/release/source-launch.sh"
ore_source_launch "$@"
