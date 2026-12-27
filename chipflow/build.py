#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""build.py <job folder>: testbench, schematic sheets, place and route. A thin wrapper on the tools.

The job's layout and netlist are replaced only when the flow exits 0 and every error count it reports
is there and zero. out/stages.json says how far it is; netlist/<top>.built.json records the sha256
of the Verilog the layout was made from.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
MUST_BE_ZERO = (
    "route__drc_errors", "magic__drc_error__count", "klayout__drc_error__count",
    "design__lvs_error__count", "timing__setup_vio__count", "timing__hold_vio__count",
)
FLOW_STAGES = {  # the flow's numbered folders that the person is told about
    "yosys-synthesis": "synthesis", "openroad-floorplan": "floorplan",
    "openroad-globalplacement": "placement", "openroad-cts": "clock tree",
    "openroad-globalrouting": "routing", "magic-streamout": "writing the layout",
    "magic-drc": "the flow's DRC", "netgen-lvs": "the flow's LVS",
}


class Stages:
    def __init__(self, job: Path, run: str) -> None:
        self.file = job / "out" / "stages.json"
        self.run = run
        self.inputs: dict[str, str] = {}  # what this run read, so a later edit marks its results old
        self.stages: list[dict[str, object]] = []
        self.began: dict[str, float] = {}

    def start(self, name: str) -> None:
        self.began[name] = time.monotonic()
        self.stages.append({"name": name, "state": "running", "seconds": 0, "detail": ""})
        self.write()
        print(f"STAGE {name}: running", flush=True)

    def end(self, state: str, detail: str = "", name: str | None = None) -> None:
        """End this stage; without a name the latest still running. A failure ends every running stage."""
        running = [s for s in self.stages if s["state"] == "running" and name in (None, s["name"])]
        for stage in reversed(running if state == "FAIL" else running[-1:]):
            took = round(time.monotonic() - self.began[str(stage["name"])])
            stage.update(state=state, seconds=took, detail=detail[:400])
            print(f"STAGE {stage['name']}: {state} ({took} s) {detail}", flush=True)
        self.write()

    def write(self) -> None:
        part = self.file.with_suffix(".part")
        part.write_text(json.dumps({"run": self.run, "inputs": self.inputs, "stages": self.stages}) + "\n")
        part.replace(self.file)


class Failed(Exception):
    pass


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verilog(job: Path) -> list[Path]:
    return sorted((job / "source").glob("*.v"))


def inputs(job: Path) -> dict[str, str]:
    """The sha256 of every Verilog file a run reads, testbenches included."""
    files = [*verilog(job), *sorted((job / "source" / "bench").glob("*.v"))]
    return {p.relative_to(job).as_posix(): sha(p) for p in files}


def testbench(job: Path) -> str:
    benches = sorted((job / "source" / "bench").glob("tb_*.v"))
    if not benches:
        raise Failed("no testbench: write source/bench/tb_waveform_gen.v")
    sim = job / "out" / "tb.vvp"
    compiled = subprocess.run(
        ["iverilog", "-g2012", "-o", str(sim), *map(str, verilog(job)), *map(str, benches)],
        capture_output=True, text=True, timeout=120,
    )
    if compiled.returncode:
        raise Failed("the Verilog does not compile:\n" + compiled.stderr[-1500:])
    ran = subprocess.run(["vvp", "-n", str(sim)], cwd=job / "out", capture_output=True, text=True, timeout=300)
    said = ran.stdout + ran.stderr
    (job / "out" / "testbench.log").write_text(said)
    if ran.returncode or "TB_PASS" not in said or "TB_FAIL" in said:
        raise Failed("the testbench did not pass:\n" + said[-1500:])
    return "the job's own testbench printed TB_PASS"


def sheets(job: Path) -> str:
    code = (f"import({json.dumps((APP / 'eeschema/yosys/server.mjs').as_uri())})"
            ".then(m => m.drawDigital(process.argv[1])).then(f => console.log(f.length))")
    done = subprocess.run(["node", "-e", code, str(job)], capture_output=True, text=True, timeout=300)
    if done.returncode:
        raise Failed(done.stderr[-600:])
    return f"{done.stdout.strip().splitlines()[-1]} sheet files drawn"


def place_and_route(job: Path, run: str, stages: Stages) -> Path:
    config = json.loads((APP / "chipflow" / "config.json").read_text())
    config["VERILOG_FILES"] = [f"dir::../source/{p.name}" for p in verilog(job)]
    fixed = job / "out" / "librelane_config.json"
    fixed.write_text(json.dumps(config, indent=1) + "\n")
    env = dict(os.environ, PYTHONNOUSERSITE="1")
    env.setdefault("PDK_ROOT", str(Path.home() / ".local/share/pdk"))
    if extra := env.get("ROCKET_FLOW_PATH"):
        env["PATH"] = f"{extra}{os.pathsep}{env['PATH']}"
    tool = env.get("ROCKET_LIBRELANE") or shutil.which("librelane", path=env["PATH"])
    if not tool:
        raise Failed("librelane is not installed or ROCKET_FLOW_PATH is not set")
    log = job / "out" / "flow.log"
    command = [tool, str(fixed), "--manual-pdk", "--pdk-root", env["PDK_ROOT"], "-p", "sky130A",
               "-s", "sky130_fd_sc_hd", "--condensed", "--run-tag", run]
    folder = fixed.parent / "runs" / run
    told: list[str] = []

    def look() -> None:
        for step in sorted(folder.glob("[0-9]*"), key=lambda p: int(p.name.split("-")[0])):
            name = FLOW_STAGES.get(step.name.split("-", 1)[1])
            if name and name not in told:
                if told:
                    stages.end("done", name=told[-1])
                told.append(name)
                stages.start(name)

    with log.open("w") as out:
        flow = subprocess.Popen(command, env=env, cwd=fixed.parent, stdout=out, stderr=subprocess.STDOUT)
        limit = threading.Timer(1800, flow.kill)
        limit.start()
        while flow.poll() is None:
            look()
            time.sleep(1)
        limit.cancel()
    look()  # steps made since the last look
    if told and not flow.returncode:
        stages.end("done", name=told[-1])
    if flow.returncode:
        raise Failed(f"the flow stopped with exit {flow.returncode}:\n" + log.read_text(errors="replace")[-1500:])
    return folder / "final"


def take(job: Path, run: str, final: Path, before: dict[str, str]) -> str:
    metrics = json.loads((final / "metrics.json").read_text())
    bad = [f"{name}={metrics.get(name, 'missing')}" for name in MUST_BE_ZERO if metrics.get(name) != 0]
    if bad:
        raise Failed("the flow's own report is not clean: " + ", ".join(bad))
    top = "waveform_gen"
    gds, netlist = final / "gds" / f"{top}.gds", final / "pnl" / f"{top}.pnl.v"
    if not gds.is_file() or not netlist.is_file():
        raise Failed("the flow left no layout or netlist")
    if inputs(job) != before:
        raise Failed("the Verilog changed while the flow ran; build again")
    named = json.loads((job / "rocket.json").read_text())["gds"]
    for source, target in ((netlist, job / "netlist" / f"{top}.pnl.v"), (gds, job / named)):
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_name(target.name + ".part")
        shutil.copyfile(source, part)
        part.replace(target)
    box = [float(v) for v in str(metrics["design__die__bbox"]).split()]
    record = {
        "run": run, "inputs": before, "gds": sha(job / named), "netlist": sha(job / "netlist" / f"{top}.pnl.v"),
        "testbench": "PASS", "cells": metrics.get("design__instance__count__stdcell"),
        "width_um": round(box[2] - box[0], 1), "height_um": round(box[3] - box[1], 1),
        "clock_ns": 20.0, "setup_slack_ns": metrics.get("timing__setup__ws"),
        "corners": "tt 25C 1.80V, ss 100C 1.60V, ff -40C 1.95V",
    }
    (job / "netlist" / f"{top}.built.json").write_text(json.dumps(record, indent=1) + "\n")
    return (f"{record['width_um']} x {record['height_um']} um, {record['cells']} cells, "
            f"50 MHz clock met, worst setup slack {record['setup_slack_ns']:.2f} ns")


def main() -> int:
    job = Path(sys.argv[1] if len(sys.argv) > 1 else ".").resolve()
    (job / "out").mkdir(exist_ok=True)
    run = time.strftime("run-%Y%m%d-%H%M%S")
    stages = Stages(job, run)
    try:
        stages.start("Verilog")
        before = stages.inputs = inputs(job)
        if not verilog(job):
            raise Failed("source/ has no Verilog yet")
        stages.end("done", ", ".join(before))
        stages.start("testbench")
        stages.end("PASS", testbench(job))
        stages.start("schematic sheets")
        stages.end("done", sheets(job))
        stages.start("place and route")
        final = place_and_route(job, run, stages)
        stages.end("done", name="place and route")
        stages.start("built")
        stages.end("done", take(job, run, final, before))
    except (Failed, OSError, ValueError, KeyError, subprocess.TimeoutExpired) as error:
        stages.end("FAIL", str(error))
        print("BUILD FAILED. The layout in layout/ was not replaced.", flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
