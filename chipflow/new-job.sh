#!/bin/sh
# new-job.sh <folder>: an empty chip job — the example chip's schematic, no Verilog, layout or netlist.
set -eu
app="$(cd "$(dirname "$0")/.." && pwd)"
job="$(realpath -m -- "$1")" # absolute: the copy below runs from another folder
[ ! -e "$job" ] || { echo "new-job: $job exists" >&2; exit 1; }
mkdir -p "$job/source/bench" "$job/layout" "$job/netlist" "$job/out"
(cd "$app/examples/chip" && for f in *; do
    # none of the example's digital drawing: only the analog sheets and the top
    case "$f" in source | layout | netlist | digital.kicad_sch | sine_rom.kicad_sch) ;; *) cp -r "$f" "$job/" ;; esac
done)
cp "$app/chipflow/job/AGENTS.md" "$app/chipflow/job/CLAUDE.md" "$app/chipflow/job/digital.kicad_sch" "$job/"
printf '#!/bin/sh\nexec python3 "%s/chipflow/build.py" "$(dirname "$0")"\n' "$app" > "$job/build"
printf '#!/bin/sh\nexec node "%s/chipflow/check.mjs" "$(dirname "$0")"\n' "$app" > "$job/check"
chmod +x "$job/build" "$job/check"
