#!/bin/sh
set -eu
command -v node >/dev/null 2>&1 || { echo 'Node.js 22 or later is required.' >&2; exit 1; }
node -e 'if(Number(process.versions.node.split(".")[0])<22)process.exit(1)' || { echo 'Node.js 22 or later is required.' >&2; exit 1; }
oz_source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
oz_install_dir=${1:-"$HOME/.local/share/oz-agent"}
oz_bin_dir=${OZ_AGENT_BIN_DIR:-"$HOME/.local/bin"}
mkdir -p "$oz_install_dir" "$oz_bin_dir"
oz_install_dir=$(CDPATH= cd -- "$oz_install_dir" && pwd)
[ "$oz_source_dir" != "$oz_install_dir" ] || { echo 'Choose a destination different from this extracted package.' >&2; exit 1; }
rm -rf -- "$oz_install_dir/catalog" "$oz_install_dir/qualification"
for oz_item in client catalog api docs qualification skills README.md SKILL.md AGENTS.md NOTICE.md config.example.json; do cp -R "$oz_source_dir/$oz_item" "$oz_install_dir/"; done
# Generate shell-safe argument quoting without evaluating the installation path.
node --input-type=module - "$oz_install_dir" "$oz_bin_dir/oz-agent" <<'NODE'
import {writeFileSync,chmodSync} from 'node:fs';
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
writeFileSync(process.argv[3],'#!/bin/sh\nexec node '+quote(process.argv[2]+'/client/oz.mjs')+' "$@"\n');chmodSync(process.argv[3],0o755);
NODE
printf 'Installed %s\nStart: %s up\nStatus: %s status\n' "$oz_install_dir" "$oz_bin_dir/oz-agent" "$oz_bin_dir/oz-agent"
