#!/usr/bin/env python3
"""Make the working copy of the design the simulation pages read: app/work/design/.

Only what exists is listed. A pane with nothing to show carries a note that says
so; nothing stands in for it.
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
from pathlib import Path

APP = Path(__file__).resolve().parent
REPO = APP.parents[1]
DESIGN = REPO / "work/sims"
SOURCE = Path(os.environ.get("ROCKETEDA_SOURCE", APP.parents[1] / "examples/waveform-generator"))
# Read only: files are taken from the source repository's HEAD, never its working tree.
FILES = (
    "design/analog/r2r_dac8.spice",
    "design/analog/rc_filter.spice",
    "design/analog/wave_top.spice",
    "design/digital/waveform_gen.v",
    "design/digital/sine_rom.v",
    "tests/tb_waveform_gen.v",
    "scripts/pdk_dac_sweep.py",
    "design/analog/xschem/r2r_dac8_pdk.sch",
    "design/analog/xschem/r2r_dac8_pdk.sym",
    "scripts/gen_spice_tb.py",
    "scripts/check_waveform.py",
)
# recorded results, shown as recorded: path in the repository -> name in the design
RECORDED = {
    "exports/tb_replay_sine.png": "recorded/tb_replay_sine.png",
    "results/pdk_dnl_inl.txt": "recorded/pdk_dnl_inl.txt",
    "results/pdk_dc.txt": "recorded/pdk_dc.txt",
}


# the example board's deck, from this repository
BOARD_FILES = ("demo.json", "linear.cir")
# shown and edited in the code pane as well; nothing is built from the copy
BOARD_ATO = "main.ato"


def git(*args: str) -> bytes:
    return subprocess.run(["git", "-C", str(SOURCE), *args], check=True, capture_output=True).stdout


def copy_sources() -> str:
    wanted = {name: f"source/{name}" for name in FILES} | RECORDED
    for name, place in wanted.items():
        target = DESIGN / place
        if target.is_file():
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(git("show", f"HEAD:{name}"))
    # what the recorded results belong to, taken from the commit, not from the working copy
    made = DESIGN / "recorded/inputs.json"
    if not made.is_file():
        hashes = {name: hashlib.sha256(git("show", f"HEAD:{name}")).hexdigest() for name in FILES}
        made.write_text(json.dumps(hashes, indent=1) + "\n")
    for name in BOARD_FILES:
        target = DESIGN / "source-board" / name
        if not target.is_file():
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes((REPO / "examples/demo-regulator/sim" / name).read_bytes())
    ato = DESIGN / "source-board" / BOARD_ATO
    if not ato.is_file():
        ato.write_bytes((REPO / "examples/demo-regulator/design" / BOARD_ATO).read_bytes())
    return git("rev-parse", "HEAD").decode().strip()


def pane(url: str | None, note: str, files: list[Path] | None = None, **more: str) -> dict[str, object]:
    made: dict[str, object] = dict(more)
    if url:
        made["url"] = url
    else:
        made["note"] = note
    if files:
        made["files"] = [os.path.relpath(path, DESIGN) for path in files]
    return made


def sims(tab: str) -> dict[str, object]:
    results = [DESIGN / f"sims/{tab}.json"]
    if tab == "chip":
        results += [DESIGN / place for place in RECORDED.values()]
    else:
        results += [DESIGN / "source-board" / name for name in BOARD_FILES]
    return pane(f"http://127.0.0.1:8174/?tab={tab}", "", results, dirty=f"http://127.0.0.1:8174/info?tab={tab}")


def code(*names: str) -> dict[str, object]:
    """The design's own source files, for the code pane."""
    files = [DESIGN / name for name in names]
    return pane(None, "No source files.", files)


def drawing(doc: str, view: str, *paths: str) -> dict[str, object]:
    """A schematic or board page of the editor, with the files it can change."""
    files = [DESIGN / "schematic" / path for path in paths]
    return pane(f"http://127.0.0.1:8172/?doc={doc}{view}", "", files, turn="yes")


def manifest(commit: str) -> dict[str, object]:
    layout = REPO / "klayout/server/work/waveform_gen.gds"
    chip = {
        "id": "chip",
        "title": "Chip",
        "schematic": drawing("waveform_generator", "", "chip"),
        "layout": pane(
            "http://127.0.0.1:8170/?embed=1#edit",
            "",
            [layout],
            dirty="http://127.0.0.1:8170/api/info",
            label="digital half only",
        ),
        "sims": sims("chip"),
        # the Verilog first: it is what opens
        "code": code(*(f"source/{name}" for name in sorted(FILES, key=lambda n: not n.endswith(".v"))
                       if not name.startswith("scripts/"))),
        "open": [
            "No simulation here is extracted from the layout.",
            "In the schematic the digital gates are named blocks, and the wires from them to the converter are in no source file.",
            "The analog layout misses its switch band.",
            "The sine replay is above its error bound (recorded result).",
            "The digital and analog halves are not one chip yet.",
        ],
    }
    board = {
        "id": "board",
        "title": "Board (example)",
        "schematic": drawing("example-board", "", "board"),
        "layout": drawing(
            "example-board", "&view=pcb",
            "board/example-board.kicad_pcb", "board/example-board.kicad_pro",
        ),
        "sims": sims("board"),
        "code": code(*(f"source-board/{name}" for name in (BOARD_ATO, "linear.cir", "demo.json"))),
        "open": ["This is an example regulator board, not reviewed, and not yet a carrier for this chip."],
    }
    return {"name": "Waveform generator", "source_commit": commit, "tabs": [chip, board]}


def main() -> None:
    commit = copy_sources()
    (DESIGN / "design.json").write_text(json.dumps(manifest(commit), indent=2) + "\n")


if __name__ == "__main__":
    main()
