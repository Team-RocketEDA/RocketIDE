"""The example board's circuit run: start-up and load step of its regulator.

board.py SOURCE    folder holding demo.json and linear.cir; prints a list of runs

The spec and the example limits are the demo's own (examples/demo-regulator/sim),
run through scripts/sim/circuit.py. Circuit only: nothing thermal. Needs the PCB
toolchain's Python, because the demo's runner imports the thermal code.
"""

from __future__ import annotations

import json
import sys
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(REPO / "examples/demo-regulator/sim"), str(REPO / "scripts/sim")]
sys.dont_write_bytecode = True
import circuit  # noqa: E402
import run_demo  # noqa: E402

LOAD = "@bload[i]"
NOTICE = (
    "Simplified behavioural model with illustrative values. It is NOT the AP2112K maker's "
    "model and no manufacturer data was used."
)


def main(source: Path) -> list[dict[str, object]]:
    demo = json.loads((source / "demo.json").read_text())
    rules = run_demo.limits(demo, [])
    spec = run_demo.circuit_spec(demo, demo["concepts"][0], rules)
    spec["signals"].append({"name": "iload", "unit": "A", "expr": LOAD})
    body = (source / "linear.cir").read_text() + f"\n.save all {LOAD}\n"
    rated = {name for rule in spec["limits"] for name in rule["corners"]}
    shown = f"load{demo['rated_load_mA']}"
    with tempfile.TemporaryDirectory(prefix="rocketeda-board-") as made:
        results = {
            corner["name"]: circuit.run_corner(spec, body, corner, Path(made) / corner["name"])
            for corner in spec["corners"]
            if corner["name"] in rated
        }
    # a measurement that is missing is a verdict; anything else means the run did not work
    broken = [
        f"{name}: {error}"
        for name, result in results.items()
        for error in sorted(result["errors"], key=lambda e: not e.lower().startswith("error"))
        if not error.startswith("measurement ")
    ]
    if broken:
        raise RuntimeError(broken[0])
    nominal = results[shown]
    if nominal["waveforms"] is None:
        raise RuntimeError(f"no waveforms from ngspice: {'; '.join(nominal['errors'])}")
    time_ms = [t * 1e3 for t in nominal["waveforms"]["time_s"]]
    values = {signal["name"]: signal["values"] for signal in nominal["waveforms"]["signals"]}
    measured = {name: m["value"] for name, m in nominal["measurements"].items()}
    failed = sorted(name for name, result in results.items() if result["status"] != "PASS")
    load_mA = [i * 1e3 for i in values["iload"]]
    # v(node) signals are nodes of the deck; the load is a device's current and has no node
    node = {s["name"]: s["expr"][2:-1] for s in spec["signals"] if s["expr"].startswith("v(")}
    run: dict[str, object] = {
        "title": "Simplified model: regulator start-up and load step, 5 V in, 3.3 V out",
        "source": "Run on this computer (examples/demo-regulator, scripts/sim/circuit.py, ngspice).",
        "parts": NOTICE + " Circuit only: heat is not simulated.",
        "corner": f"shown: {demo['vin_nominal_V']} V in, load stepping from 10 % to "
        f"{demo['rated_load_mA']} mA; judged: {len(results)} input and load cases",
        "limit": "Example limits, not a specification: VOUT 3.3 V ±3 %, never above 3.465 V, "
        "at 2.97 V within 2 ms, not below 3.135 V in the load step.",
        "summary": f"Outside the example limits, simplified model: {', '.join(failed)}."
        if failed
        else "Within the example limits, simplified model.",
        "measured": f"Settled {measured.get('vout_ss', float('nan')):.3f} V, peak "
        f"{measured.get('vout_peak', float('nan')):.3f} V, lowest in the step "
        f"{measured.get('vout_step_min', float('nan')):.3f} V.",
        "plots": [
            {"x": "time, ms", "y": "VOUT, volts",
             "series": [{"name": "VOUT", "net": node["vout"], "points": list(zip(time_ms, values["vout"]))}]},
            {"x": "time, ms", "y": "load, mA",
             "series": [{"name": "load", "points": list(zip(time_ms, load_mA))}]},
        ],
    }
    if failed:
        run["status"] = "fail"  # like the other simplified decks: no badge for passing
    return [run]


if __name__ == "__main__":
    print(json.dumps(main(Path(sys.argv[1]))))
