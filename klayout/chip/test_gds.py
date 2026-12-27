"""GDS <-> PCB editor file.  demo/layout/.venv/bin/python -B app/ziro/src/layout/test_gds.py"""

from __future__ import annotations

import collections
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import klayout.db as db

import gds

GDS = Path(os.environ.get("ROCKET_TEST_GDS", Path(__file__).resolve().parents[2] / "examples/chip/layout/waveform_gen.gds"))


def contents(path: Path) -> collections.Counter[tuple[object, ...]]:
    """Everything in the file, so two files can be compared object by object."""
    layout = db.Layout()
    layout.read(str(path))
    found: collections.Counter[tuple[object, ...]] = collections.Counter()
    for cell in layout.each_cell():
        for index in layout.layer_indexes():
            info = layout.get_info(index)
            for shape in cell.shapes(index).each():
                found[(cell.name, info.layer, info.datatype, str(shape))] += 1
        for inst in cell.each_inst():
            for trans in inst.cell_inst.each_cplx_trans():
                found[(cell.name, "inst", layout.cell(inst.cell_index).name, str(trans))] += 1
    return found


class Layout(unittest.TestCase):
    def setUp(self) -> None:
        self.folder = tempfile.TemporaryDirectory()
        self.gds = Path(self.folder.name) / "chip.gds"
        self.gds.write_bytes(GDS.read_bytes())
        self.pcb = gds.to_pcb(self.gds)
        self.before = contents(self.gds)

    def tearDown(self) -> None:
        self.folder.cleanup()

    def difference(self) -> tuple[list[tuple[object, ...]], list[tuple[object, ...]]]:
        after = contents(self.gds)
        return list((self.before - after).elements()), list((after - self.before).elements())

    def test_layer_names_and_shape_count(self) -> None:
        for copper, name in (("F.Cu", "li1"), ("In1.Cu", "met1"), ("In4.Cu", "met4"), ("B.Cu", "met5")):
            self.assertRegex(self.pcb, rf'"{copper}" signal "{name}\.drawing')
        layout = db.Layout()
        layout.read(str(self.gds))
        top = layout.top_cell()
        drawn = sum(1 for i in layout.layer_indexes() for s in top.shapes(i).each() if not s.is_text())
        self.assertEqual(self.pcb.count("(gr_poly"), drawn)
        self.assertEqual(self.pcb.count("(footprint "), sum(i.size() for i in top.each_inst()))

    def test_saving_unchanged_changes_nothing(self) -> None:
        gds.apply(self.gds, self.pcb, self.pcb)
        self.assertEqual(self.difference(), ([], []))

    def test_a_sheet_save_after_the_layout_editor_saved_is_not_refused(self) -> None:
        board = self.gds.with_suffix(".kicad_pcb")
        def run(action: str) -> subprocess.CompletedProcess[str]:
            return subprocess.run(
                [sys.executable, "-B", gds.__file__, action, str(self.gds), str(board)], capture_output=True, text=True)
        self.assertEqual(run("open").returncode, 0)
        layout = db.Layout()  # KLayout saves the GDS itself
        layout.read(str(self.gds))
        layout.top_cell().shapes(layout.layer(68, 20)).insert(db.Box(0, 0, 1000, 1000))
        layout.write(str(self.gds))
        written = self.gds.read_bytes()
        answer = run("save")  # the project's save of a schematic sheet: the board did not change
        self.assertEqual(answer.returncode, 0, answer.stderr)
        self.assertEqual(self.gds.read_bytes(), written)
        board.write_text(board.read_text().replace("(gr_poly", "(gr_poly ", 1))  # a changed board still may not
        self.assertEqual(run("save").returncode, 2)

    def test_move_one_shape(self) -> None:
        line = next(l for l in self.pcb.splitlines() if l.startswith("(gr_poly") and '"In1.Cu"' in l)
        moved = re.sub(r"\(xy ([-\d.]+) ", lambda m: f"(xy {float(m[1]) + 0.001:.6f} ", line)
        gds.apply(self.gds, self.pcb, self.pcb.replace(line, moved, 1))
        gone, new = self.difference()
        self.assertEqual((len(gone), len(new)), (1, 1), (gone, new))
        self.assertEqual(gone[0][1:3], (68, 20))

    def test_move_one_cell(self) -> None:
        line = next(l for l in self.pcb.splitlines() if l.startswith("(footprint "))
        moved = re.sub(r"\(at ([-\d.]+) ", lambda m: f"(at {float(m[1]) + 0.002:.6f} ", line, count=1)
        gds.apply(self.gds, self.pcb, self.pcb.replace(line, moved, 1))
        gone, new = self.difference()
        self.assertEqual((len(gone), len(new)), (1, 1), (gone, new))
        self.assertEqual(gone[0][1], "inst")

    def test_draw_and_delete_and_save_twice(self) -> None:
        rect = '(gr_rect (start 0.010 -0.011) (end 0.012 -0.010) (stroke (width 0) (type default)) (fill yes) (layer "In1.Cu") (uuid "u1"))'
        first = self.pcb.rstrip()[:-1] + rect + "\n)\n"
        gds.apply(self.gds, self.pcb, first)
        gone, new = self.difference()
        self.assertEqual((gone, len(new)), ([], 1))
        self.assertEqual(new[0][1:3], (68, 20))
        gds.apply(self.gds, first, self.pcb)  # undone and saved again
        self.assertEqual(self.difference(), ([], []))

    def test_what_cannot_be_saved_is_refused(self) -> None:
        text = self.pcb.rstrip()[:-1] + '(gr_text "x" (at 0 0) (layer "In1.Cu") (uuid "u2"))\n)\n'
        with self.assertRaises(gds.Refused):
            gds.apply(self.gds, self.pcb, text)
        self.assertEqual(self.difference(), ([], []))


if __name__ == "__main__":
    unittest.main()
