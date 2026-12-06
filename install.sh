#!/bin/sh
set -eu
command -v node >/dev/null 2>&1 || { echo 'Node.js 22 or later is required.' >&2; exit 1; }
oz_source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec node "$oz_source_dir/scripts/install.mjs" "$@"
