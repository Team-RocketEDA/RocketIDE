#!/usr/bin/env python3
"""The simulations' server for the plots and Run: app/sims, unchanged, over its own copy of the design.

sims.py --project app/work/ziro/chip --design app/work/ziro/sims [--port 8272]

The project's Verilog is linked into that copy, so what is edited in the app is
what "Run again" simulates, and an edit marks the shown results as older than it.
The analog decks and the testbench stay the design repository's own.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

APP = Path(__file__).resolve().parent
sys.path.insert(0, str(APP))
import prepare  # noqa: E402

VERILOG = ("waveform_gen.v", "sine_rom.v")


def make(project: Path, design: Path) -> list[str]:
    """Fill `design` and link the project's Verilog into it; the names that were linked."""
    prepare.DESIGN = design
    # An earlier project's links go first: its Verilog is not this one's, and copy_sources would write
    # through a dangling one into that project.
    for name in VERILOG:
        target = design / "source/design/digital" / name
        if target.is_symlink():
            target.unlink()
    commit = prepare.copy_sources()
    (design / "design.json").write_text(json.dumps({"source_commit": commit}) + "\n")
    linked: list[str] = []
    for name in VERILOG:
        mine = project / "source" / name
        if not mine.is_file():
            continue
        target = design / "source/design/digital" / name
        target.unlink(missing_ok=True)
        target.symlink_to(mine.resolve())
        linked.append(name)
    return linked


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", type=Path, required=True)
    parser.add_argument("--design", type=Path, required=True)
    parser.add_argument("--port", type=int, default=8272)
    args = parser.parse_args()
    design = args.design.resolve()
    project = args.project.resolve()
    linked = make(project, design)
    # the decks and testbench are the example's: a chip job, or a project without its Verilog, has none
    if (project / "AGENTS.md").is_file() or len(linked) < len(VERILOG):
        os.environ["ROCKETEDA_NO_CHIP_DECK"] = "1"
    print(f"simulating the project's {', '.join(linked) or 'no Verilog'}", flush=True)
    serve = str(APP / "board/serve")
    os.execv(sys.executable, [sys.executable, serve, "--design", str(design), "--port", str(args.port)])


if __name__ == "__main__":
    main()
