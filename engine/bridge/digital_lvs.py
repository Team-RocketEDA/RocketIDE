"""Our Netgen comparison for Rocket's LVS operation: powered Verilog or SPICE as the reference.

The engine's own adapter drops the .subckt line, so pins are never compared, and no verdict here may
rest on its "match" alone: property errors (sizes) are a FAIL, and a match without pins is an ERROR.
"""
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
# pins are kept: each side is compared as its top subcircuit
COMPARE_SPICE = """\
set layout [readnet spice $::env(ROCKET_LVS_LAYOUT)]
set reference [readnet spice $::env(ROCKET_LVS_SCHEMATIC)]
lvs [string trim "$layout $::env(ROCKET_LVS_CELL)"] [string trim "$reference $::env(ROCKET_LVS_TOP)"] $::env(ROCKET_LVS_SETUP) powered-lvs.rpt
"""
PROPERTY = re.compile(r"had property errors|[Pp]roperty errors were found|There were property errors")
PROPERTY_LINE = re.compile(r"^\s*(\S+\s+circuit1:.*circuit2:.*?)\s*$", re.M)


def top_cell(path, wanted=None):
    """The subcircuit to compare: the wanted one, else the only one nothing else places; "" for a bare netlist."""
    text = re.sub(r"\n\s*\+", " ", Path(path).read_text(encoding="utf-8"))
    cells = re.findall(r"(?im)^\s*\.subckt\s+(\S+)", text)
    if wanted in cells:
        return wanted
    placed = {word for line in re.findall(r"(?im)^\s*x.*$", text) for word in line.split()[1:]}
    tops = [cell for cell in cells if cell not in placed]
    if len(tops) > 1:
        raise AdapterError("invalid_command", f"{Path(path).name} has several top subcircuits; name the cell.")
    return tops[0] if tops else ""


FINAL = re.compile(r"^Final result: (.*)$", re.M)
MATCH = {"Circuits match uniquely.", "Netlists match uniquely."}
MISMATCH = {"Netlists do not match.", "Top level cell failed pin matching."}


class PoweredNetgen(NetgenLvsAdapter):
    def execute(self, job):
        checked = self.preflight(job)
        workdir = Path(job["workdir"])
        netgen = resolve_netgen()
        if not netgen:
            raise AdapterError("missing_dependency", "LVS Netgen is not on PATH.")
        powered = Path(checked["schematic_spice"]).suffix.lower() == ".v"
        script = workdir / "powered-lvs.tcl"
        script.write_text(COMPARE if powered else COMPARE_SPICE)
        report = workdir / "powered-lvs.rpt"
        report.unlink(missing_ok=True)
        cell = checked.get("cell")
        layout_top = cell if powered else top_cell(checked["layout_spice"], cell)
        reference_top = "" if powered else top_cell(checked["schematic_spice"], cell)
        env = {
            **netgen_env(),
            "ROCKET_LVS_LAYOUT": checked["layout_spice"],
            "ROCKET_LVS_SCHEMATIC": checked["schematic_spice"],
            "ROCKET_LVS_CELL": layout_top,
            "ROCKET_LVS_TOP": reference_top,
            "ROCKET_LVS_SETUP": checked["setup_file"],
            "ROCKET_LVS_LIBRARY": job.get("library_spice", ""),
        }
        try:
            proc = subprocess.run([netgen, "-batch", "source", str(script)], cwd=workdir,
                                  env=env, capture_output=True, timeout=checked["timeout_s"])
        except (OSError, subprocess.TimeoutExpired) as error:
            raise AdapterError("runner_unavailable", str(error)) from error
        if proc.returncode != 0 or not report.is_file():
            raise AdapterError("runner_unavailable",
                               proc.stderr.decode(errors="replace")[-500:] or "Netgen produced no report.")
        return {"powered_report": report.read_text(errors="replace"),
                "pinned": powered or bool(layout_top and reference_top)}

    def parse(self, native_output):
        report = native_output["powered_report"]
        _, _, top = report.rpartition("Subcircuit summary:")
        verdicts = FINAL.findall(top)
        if len(verdicts) != 1:
            raise AdapterError("runner_unavailable", "Netgen gave no final top-level LVS verdict.")
        verdict = verdicts[0].strip()
        if PROPERTY.search(report):
            findings = [{"rule": "lvs_property_mismatch", "message": line, "severity": "error"}
                        for line in dict.fromkeys(PROPERTY_LINE.findall(report))]
            findings = findings or [{"rule": "lvs_property_mismatch", "message": "Device sizes differ (see the log).",
                                     "severity": "error"}]
            return {"match": False, "total": len(findings), "violations": findings}
        if verdict in MATCH and native_output["pinned"] and "no pins" not in top:
            return {"match": True, "total": 0, "violations": []}
        if verdict in MATCH:
            raise AdapterError("invalid_command",
                               "The circuits match but their pins could not be compared: give both netlists a "
                               ".subckt line with ports.")
        if verdict in MISMATCH:
            findings = _parse_mismatches(top)
            if not findings:
                findings = [{"rule": "lvs_mismatch", "message": verdict, "severity": "error"}]
            return {"match": False, "total": len(findings), "violations": findings}
        raise AdapterError("runner_unavailable", f"Netgen: {verdict}")
