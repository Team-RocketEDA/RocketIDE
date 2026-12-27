# SPDX-License-Identifier: MIT
"""The terminal's start-up: a plain Python session with the open project's names already there.

rocket-engine's console is not used: it records command envelopes and does not start a worker.
"""

import builtins
import json
import os
import pydoc
import readline
import rlcompleter
import shutil
import subprocess
import time
import urllib.request
from pathlib import Path

project = Path(os.environ["ROCKETEDA_PROJECT"])
schematic = Path(os.environ["ROCKETEDA_TOP"]) if os.environ.get("ROCKETEDA_TOP") else None
# bench: testbenches, run by the engine; netlist: place-and-route output, not a source
_skip = {"node_modules", ".git", "build", "__pycache__", "bench", "netlist"}
sources = sorted(
    p for p in project.rglob("*") if p.suffix in {".v", ".sv", ".py"} and not _skip & set(p.parts)
)

try:
    import gdsfactory as gf
except ImportError:
    gf = None


def _source(name: str | Path) -> Path:
    path = Path(name)
    if not path.is_absolute():
        path = project / path
    if not path.is_file():
        matches = [s for s in sources if s.name == str(name)]
        if not matches:
            raise FileNotFoundError(f"no source file {name}; see `sources`")
        path = matches[0]
    return path


def synth(name: str | Path) -> None:
    """Yosys synthesis of a Verilog file (with the other Verilog files), then cell counts."""
    path = _source(name)
    others = [s for s in sources if s.suffix in {".v", ".sv"} and s != path]
    files = " ".join(f'"{f}"' for f in [path, *others])
    yosys = os.environ.get("YOSYS", "yosys")
    done = subprocess.run(
        [yosys, "-q", "-p", f"read_verilog -sv {files}; synth -auto-top; tee -o /dev/stdout stat"], check=False
    )
    print("synthesis OK" if done.returncode == 0 else "synthesis FAILED (see the message above)")


def run(name: str | Path) -> None:
    """Run a source file: Python runs here; Verilog is synthesised (no testbench is connected)."""
    path = _source(name)
    if path.suffix == ".py":
        subprocess.run(["python3", str(path)], cwd=path.parent, check=False)
    else:
        synth(path)


def _check(run: dict) -> str:
    """One run as one line, in the simulation's own words; no badge there is "not judged" here."""
    badge = {"pass": "PASS", "fail": "FAIL"}.get(run.get("status", ""), "not judged")
    old = run["title"].startswith("Recorded") or run.get("source", "").startswith("Recorded")
    limit = f" Limit: {run['limit']}" if run.get("limit") else ""
    return f"{badge:<10} {'[recorded] ' if old else ''}{run['title']}. {run.get('summary', '')}{limit}"


def sims() -> None:
    """Run the simulations and print one line per check. The plots are in the plot tab."""
    port = os.environ.get("ROCKET_SIMS_PORT", "8272")
    direct = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    for tab in ("chip", "board"):
        print(f"simulating the {tab} ...", flush=True)
        try:
            ask = urllib.request.Request(f"http://127.0.0.1:{port}/run?tab={tab}", data=b"", method="POST")
            with direct.open(ask, timeout=600) as answer:
                results = json.load(answer)
            # "nothing": the runs of a start or a reset are still going; read until there is something
            waited = time.monotonic()
            if results.get("nothing"):
                print("simulations are still running, waiting ...", flush=True)
            while results.get("nothing") and time.monotonic() - waited < 600:
                time.sleep(float(os.environ.get("ROCKETEDA_WAIT_S", "2")))
                with direct.open(f"http://127.0.0.1:{port}/data?tab={tab}", timeout=60) as answer:
                    results = json.load(answer)
        except (OSError, ValueError) as error:
            print(f"not run: the simulation server does not answer ({error})")
            continue
        if results.get("absent"):
            print(results["absent"])
        if results.get("nothing"):
            print(f"no result yet: {results['nothing']}")
        if results.get("error"):
            print(f"FAILED to run: {results['error']}")
        for each in [*results.get("runs", []), *results.get("recorded", [])]:
            print(_check(each))
            if each.get("image"):
                print(f"{'':<10} its picture: http://127.0.0.1:{port}/recorded/{each['image']}")
    print("\033[4mOpen plots\033[0m  (click)")


def _kicad(*args: str) -> None:
    if schematic is None:
        print("no schematic in this project")
    elif not shutil.which("kicad-cli"):
        print("kicad-cli is not on PATH")
    else:
        subprocess.run(["kicad-cli", *args, str(schematic)], check=False)


def erc() -> None:
    """KiCad's ERC on the saved top schematic; the report goes to /tmp."""
    _kicad("sch", "erc", "--severity-all", "-o", f"/tmp/{project.name}-erc.rpt")


def netlist(out: str = "/tmp/netlist.net") -> None:
    """Export the saved schematic's netlist with KiCad."""
    _kicad("sch", "export", "netlist", "-o", out)


class _Help:
    def __call__(self, topic: object = None) -> None:
        if topic is not None:
            pydoc.help(topic)
            return
        print(
            "Project\n"
            f"  project    {project}\n"
            f"  schematic  {schematic.relative_to(project) if schematic else 'none'}\n"
            f"  sources    {len(sources)} files: {', '.join(s.name for s in sources)}\n"
            f"  gf         {'gdsfactory ' + gf.__version__ if gf else 'gdsfactory is not installed'}\n"
            "Commands\n"
            "  run(file)    Python runs; Verilog is synthesised\n"
            "  synth(file)  Yosys synthesis and cell counts\n"
            "  sims()       run the simulations: one line per check\n"
            "  erc()        KiCad ERC on the saved schematic\n"
            "  netlist()    export the netlist with KiCad\n"
            "  help(x)      help on any Python object\n"
            "Tab completes names."
        )

    def __repr__(self) -> str:
        self()
        return ""


help = get_help = _Help()
builtins.help = help
readline.set_completer(rlcompleter.Completer(globals()).complete)
readline.parse_and_bind("tab: complete")
os.chdir(project)
print(f"RocketEDA Python console: {project.name}. Type help for what is loaded.")
