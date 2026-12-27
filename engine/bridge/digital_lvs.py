"""Keep hierarchical powered-Verilog comparisons in Rocket's Netgen operation."""
import re
import subprocess
from pathlib import Path

from rocket_engine.adapters.lvs_netgen import (
    NetgenLvsAdapter,
    _parse_mismatches,
    netgen_env,
    resolve_netgen,
)
from rocket_engine.adapters.errors import AdapterError

COMPARE = """\
set layout [readnet spice $::env(ROCKET_LVS_LAYOUT)]
set reference [readnet verilog /dev/null]
readnet spice $::env(ROCKET_LVS_LIBRARY) $reference
foreach library [lsort [glob -directory [file dirname $::env(ROCKET_LVS_LIBRARY)] sky130_ef_sc_hd__*.spice]] {
    readnet spice $library $reference
}
readnet verilog $::env(ROCKET_LVS_SCHEMATIC) $reference
set top $::env(ROCKET_LVS_CELL)
lvs "$layout $top" "$reference $top" $::env(ROCKET_LVS_SETUP) powered-lvs.rpt -blackbox
"""
FINAL = re.compile(r"^Final result: (.*)$", re.M)
MATCH = {"Circuits match uniquely.", "Netlists match uniquely."}
MISMATCH = {"Netlists do not match.", "Top level cell failed pin matching."}


class PoweredNetgen(NetgenLvsAdapter):
    def execute(self, job):
        if Path(job["schematic_spice"]).suffix.lower() != ".v":
            return super().execute(job)

        checked = self.preflight(job)
        workdir = Path(job["workdir"])
        netgen = resolve_netgen()
        if not netgen:
            raise AdapterError("missing_dependency", "LVS Netgen is not on PATH.")
        script = workdir / "powered-lvs.tcl"
        script.write_text(COMPARE)
        report = workdir / "powered-lvs.rpt"
        env = {
            **netgen_env(),
            "ROCKET_LVS_LAYOUT": checked["layout_spice"],
            "ROCKET_LVS_SCHEMATIC": checked["schematic_spice"],
            "ROCKET_LVS_CELL": checked["cell"],
            "ROCKET_LVS_SETUP": checked["setup_file"],
            "ROCKET_LVS_LIBRARY": job["library_spice"],
        }
        try:
            proc = subprocess.run([netgen, "-batch", "source", str(script)], cwd=workdir,
                                  env=env, capture_output=True, timeout=checked["timeout_s"])
        except (OSError, subprocess.TimeoutExpired) as error:
            raise AdapterError("runner_unavailable", str(error)) from error
        if proc.returncode != 0 or not report.is_file():
            raise AdapterError("runner_unavailable",
                               proc.stderr.decode(errors="replace")[-500:] or "Netgen produced no report.")
        return {"powered_report": report.read_text(errors="replace")}

    def parse(self, native_output):
        report = native_output.get("powered_report")
        if report is None:
            return super().parse(native_output)
        _, _, top = report.rpartition("Subcircuit summary:")
        verdicts = FINAL.findall(top)
        if len(verdicts) != 1:
            raise AdapterError("runner_unavailable", "Netgen gave no final top-level LVS verdict.")
        verdict = verdicts[0].strip()
        if verdict in MATCH:
            return {"match": True, "total": 0, "violations": []}
        if verdict in MISMATCH:
            findings = _parse_mismatches(top)
            if not findings:
                findings = [{"rule": "lvs_mismatch", "message": verdict, "severity": "error"}]
            return {"match": False, "total": len(findings), "violations": findings}
        raise AdapterError("runner_unavailable", f"Netgen: {verdict}")
