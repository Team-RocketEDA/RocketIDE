#!/bin/sh
# new-job.sh <folder>: an empty chip job — the example chip's schematic, no Verilog, layout or netlist.
set -eu
app="$(cd "$(dirname "$0")/.." && pwd)"
job="$1"
[ ! -e "$job" ] || { echo "new-job: $job exists" >&2; exit 1; }
mkdir -p "$job/source/bench" "$job/layout" "$job/netlist" "$job/out"
(cd "$app/examples/chip" && for f in *; do
    case "$f" in source | layout | netlist) ;; *) cp -r "$f" "$job/" ;; esac
done)
cp "$app/chipflow/job/AGENTS.md" "$app/chipflow/job/CLAUDE.md" "$job/"
printf '#!/bin/sh\nexec python3 "%s/chipflow/build.py" "$(dirname "$0")"\n' "$app" > "$job/build"
printf '#!/bin/sh\nexec node "%s/chipflow/check.mjs" "$(dirname "$0")"\n' "$app" > "$job/check"
chmod +x "$job/build" "$job/check"
