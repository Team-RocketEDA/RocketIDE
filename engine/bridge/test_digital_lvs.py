"""engine/.venv/bin/python -B engine/bridge/test_digital_lvs.py : LVS never passes what differs (needs netgen, sky130)."""

import os
import shutil
import tempfile
import unittest
from pathlib import Path

from digital_lvs import PoweredNetgen

os.environ.pop("DISPLAY", None)  # netgen opens a window otherwise, and its identity probe then times out

PDK = Path(os.environ.get("PDK_ROOT", Path.home() / ".local/share/pdk")) / "sky130A"
SETUP = PDK / "libs.tech/netgen/sky130A_setup.tcl"


def inverter(out: str, inp: str, width: str = "0.65") -> str:
    return (f"XN{out} {out} {inp} VGND VGND sky130_fd_pr__nfet_01v8 w={width} l=0.15\n"
            f"XP{out} {out} {inp} VPWR VPWR sky130_fd_pr__pfet_01v8_hvt w=1 l=0.15\n")


def two(first: str, second: str) -> str:
    return f".subckt top A B Y Z VPWR VGND\n{first}{second}.ends\n"


REFERENCE = two(inverter("Y", "A"), inverter("Z", "B"))


@unittest.skipUnless(shutil.which("netgen") and SETUP.is_file(), "needs netgen and the sky130 PDK")
class NeverAFalsePass(unittest.TestCase):
    def lvs(self, layout: str, reference: str = REFERENCE) -> dict:
        with tempfile.TemporaryDirectory() as made:
            (Path(made) / "layout.spice").write_text(layout)
            (Path(made) / "reference.spice").write_text(reference)
            adapter = PoweredNetgen()
            return adapter.parse(adapter.execute({
                "operation": "run_lvs", "workdir": made, "setup_file": str(SETUP),
                "layout_spice": f"{made}/layout.spice", "schematic_spice": f"{made}/reference.spice"}))

    def test_the_same_circuit_passes(self) -> None:
        self.assertTrue(self.lvs(REFERENCE)["match"])

    def test_swapped_output_pins_fail(self) -> None:
        self.assertFalse(self.lvs(two(inverter("Z", "A"), inverter("Y", "B")))["match"])

    def test_a_wrong_transistor_width_fails(self) -> None:
        found = self.lvs(two(inverter("Y", "A", "0.13"), inverter("Z", "B")))
        self.assertFalse(found["match"])
        self.assertTrue(found["violations"])

    def test_a_netlist_without_pins_is_never_a_pass(self) -> None:
        with self.assertRaisesRegex(Exception, "subckt"):
            self.lvs(inverter("Y", "A"), inverter("Y", "A"))


if __name__ == "__main__":
    unittest.main()
