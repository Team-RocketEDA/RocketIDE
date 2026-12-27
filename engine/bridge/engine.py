"""One long-lived rocket-engine behind the app: a request a line on stdin, its answer a line on stdout.

Run by rocket-engine's own Python (server.mjs). Only glue: the engine decides every verdict.
"""

import hashlib
import json
import os
import re
import shutil
import sys
import tempfile
from collections import OrderedDict
from pathlib import Path

# the answers own stdout: whatever the engine or a tool prints goes to the log
ANSWERS = os.fdopen(os.dup(1), "w")
os.dup2(2, 1)

ROOT = Path(os.environ["ROCKET_ENGINE"])
os.environ.setdefault("ROCKETEDA_HOME", str(ROOT / ".stores" / "rocketeda"))
# KLayout's Python module, which rocket-engine does not install: the layout editor's copy, last on the path
# so that the engine's own packages come first
_VERSION = f"python{sys.version_info.major}.{sys.version_info.minor}"
_LAYOUT = Path(__file__).resolve().parents[2] / "klayout" / "server" / ".venv" / "lib" / _VERSION / "site-packages"
sys.path.append(os.environ.get("ROCKET_KLAYOUT_SITE") or str(_LAYOUT))

from rocket_engine.composition import Engine  # noqa: E402
from rocket_engine.interfaces.pdks import list_pdks, resolve_deck  # noqa: E402
from digital_lvs import PoweredNetgen  # noqa: E402

ENGINE = Engine("app", "user")
# The current Rocket composition has no public solver registration hook.
ENGINE._solvers["run_lvs"]["netgen"] = PoweredNetgen()
DRC_DECK = "libs.tech/klayout/drc/sky130A.lydrc"
LVS_SETUP = "libs.tech/netgen/sky130A_setup.tcl"
EXTRACTED: OrderedDict[tuple[str, str, str], bytes] = OrderedDict()
LOCATION = re.compile(r"^(?P<file>[^\s:%][^:]*\.s?vh?):(?P<line>\d+):(?:\d+:)?\s*(?P<message>.*)$", re.M)


def sky130(relative):
    missing = "sky130 files not installed, run engine/setup"
    try:
        entries = sorted((e for e in list_pdks() if "sky130" in str(e.get("id", "")).lower()), key=lambda e: e["revision"])
        hit = resolve_deck(entries[0]["id"], entries[0]["revision"], relative)
    except Exception as error:  # no store, an empty one, or one without this file
        raise RuntimeError(missing) from error
    return str(hit["path"] if isinstance(hit, dict) else hit)


def extract_layout(layout, cell, workdir):
    suffix = layout.suffix.lower()
    tech = sky130("libs.tech/magic/sky130A.tech")
    if not cell or Path(cell).name != cell or cell in (".", ".."):
        raise ValueError("the layout cell must be a cell name")
    spice = Path(workdir) / f"{cell}.spice"
    key = None
    if suffix != ".mag":
        # Hash the same snapshot Magic reads, even if the editor saves during a check.
        snapshot = Path(workdir) / f"layout{suffix}"
        shutil.copyfile(layout, snapshot)
        with snapshot.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        layout = snapshot
        key = (digest, cell, tech)
        if key in EXTRACTED:
            EXTRACTED.move_to_end(key)
            spice.write_bytes(EXTRACTED[key])
            return spice, True
    extracted = ENGINE.run({
        "project_id": "app",
        "operation": "run_extraction",
        "arguments": {
            "cell": cell,
            "cell_file" if suffix == ".mag" else "gds_file": str(layout),
            "tech_file": tech,
            "workdir": workdir,
            "deck": {"tool": "magic"},
        },
    })
    if (extracted.get("verdict") or {}).get("status") != "PASS":
        raise RuntimeError(f"Magic extraction: {extracted.get('verdict')}")
    # Magic can leave a portless top outside its leaf subcircuits.
    leaves, marker, body = spice.read_text().partition(f"* Top level circuit {cell}\n")
    if marker and re.search(r"^\.subckt\s", leaves, re.M | re.I):
        body = re.sub(r"\n[ \t]*\+[ \t]*", " ", body)
        body = re.sub(r"^\.end\s*$", "", body, flags=re.M | re.I)
        spice.write_text(f"{leaves}{marker}.subckt {cell}\n{body.rstrip()}\n.ends\n.end\n")
    if key is not None:
        EXTRACTED[key] = spice.read_bytes()
        if len(EXTRACTED) > 8:
            EXTRACTED.popitem(last=False)
        return spice, False
    return spice, None


def lvs_arguments(target, options, workdir):
    schematic = Path(options["schematic"])
    if not schematic.is_file():
        raise ValueError(f"no schematic netlist: {schematic}")
    setup = options.get("setup") or sky130(LVS_SETUP)
    layout = Path(target)
    cell = options.get("cell")
    powered = schematic.suffix.lower() == ".v"
    if powered:
        # Reject unreadable input before extraction or Netgen's permissive Verilog reader.
        schematic.read_text(encoding="utf-8")
    cache_hit = None
    if layout.suffix.lower() in (".gds", ".gdsii", ".mag"):
        layout, cache_hit = extract_layout(layout, cell or layout.stem, workdir)
        cell = None  # Extracted layout and schematic SPICE may have differently named tops.
    args = {"layout_spice": str(layout), "schematic_spice": str(schematic), "setup_file": setup,
            "workdir": workdir, "deck": {"tool": "netgen"}}
    if cell:
        args["cell"] = cell
    if powered:
        args["cell"] = cell or layout.stem
        args["library_spice"] = sky130("libs.ref/sky130_fd_sc_hd/spice/sky130_fd_sc_hd.spice")
    return args, cache_hit


def arguments(op, target, options, workdir):
    if op == "drc":
        deck = options.get("deck") or sky130(DRC_DECK)
        return "run_drc", {"gds_file": target, "cell": options.get("cell"), "workdir": workdir,
                           "deck": {"tool": "klayout", "path": deck}}
    sources = options.get("sources") or [target]
    if op == "lint":
        return "run_syntax", {"sources": sources, "workdir": workdir}
    if op == "hdl_test":
        return "run_hdl_test", {"sources": sources, "workdir": workdir, "deck": {"tool": "icarus"}}
    raise ValueError(f"no such operation: {op}")


def finding(violation):
    at = violation.get("location") if isinstance(violation.get("location"), dict) else {}
    box = violation.get("bbox_um") or at.get("bbox_um")
    message = str(violation.get("message") or violation.get("rule") or "")
    where = LOCATION.search(message)
    return {
        "rule": str(violation.get("rule") or ""),
        "message": message,
        "layer": str(violation.get("layer") or at.get("layer") or ""),
        "boxes": [[round(v * 1000) for v in box]] if box else [],
        "file": violation.get("file") or at.get("file") or (where["file"] if where else ""),
        "line": violation.get("line") or at.get("line") or (int(where["line"]) if where else 0),
    }


def answer(request):
    with tempfile.TemporaryDirectory(prefix="rocket-engine-") as workdir:
        op, target, options = request["op"], request["target"], request.get("options") or {}
        cache_hit = None
        if op == "lvs":
            operation = "run_lvs"
            args, cache_hit = lvs_arguments(target, options, workdir)
        else:
            operation, args = arguments(op, target, options, workdir)
        done = ENGINE.run({"project_id": "app", "operation": operation, "arguments": args})
    if cache_hit is not None:
        done["extraction_cache_hit"] = cache_hit
    verdict = done.get("verdict")
    status = verdict.get("status") if isinstance(verdict, dict) else verdict
    # the completion carries only counts; the findings are read back a page at a time
    findings, cursor = [], None
    while status == "FAIL" and len(findings) < 2000:
        page = ENGINE.findings(done["run_id"], limit=200, cursor=cursor)
        findings += page.get("findings") or []
        cursor = page.get("next_cursor")
        if not cursor:
            break
    return {
        "verdict": status if status in ("PASS", "FAIL") else "ERROR",
        "findings": [finding(v) for v in findings],
        "log": json.dumps(done, default=str),
    }


for line in sys.stdin:
    request = json.loads(line)
    try:
        result = answer(request)
    except Exception as error:  # an engine or tool failure is an answer too, and never a PASS
        result = {"verdict": "ERROR", "findings": [], "log": f"{type(error).__name__}: {error}"}
    ANSWERS.write(json.dumps({"id": request["id"], **result}) + "\n")
    ANSWERS.flush()
