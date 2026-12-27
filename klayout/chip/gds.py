"""A chip's GDS as a file ZIRO's PCB editor opens, and its edits written back.

    gds.py open CHIP.gds BOARD.kicad_pcb     (re)write BOARD when the GDS changed since the last sync
    gds.py save CHIP.gds BOARD.kicad_pcb     apply what was edited in BOARD to the GDS

The GDS is the source. Metals sit on copper layers (so wires work), everything else on User.N, each placed
cell is one footprint. A save applies only the difference between BOARD and the copy made at the last sync:
what was not touched is never rewritten. What cannot be written back is refused, and then nothing is.
1 nm in the GDS is 1 nm in the editor; y points down there, so it is negated. 1 nm grid processes only.
"""

from __future__ import annotations

import hashlib
import os
import re
import sys
import uuid
import xml.etree.ElementTree as ET
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import klayout.db as db

LYP = Path(os.environ.get("ROCKET_LYP", Path.home() / ".local/share/pdk/sky130A/libs.tech/klayout/tech/sky130A.lyp"))
METAL = {(67, 20): (0, "F.Cu"), (68, 20): (4, "In1.Cu"), (69, 20): (6, "In2.Cu"),
         (70, 20): (8, "In3.Cu"), (71, 20): (10, "In4.Cu"), (72, 20): (2, "B.Cu")}  # sky130: li1, met1..5

Tree = list["str | Tree"]
Points = tuple[tuple[int, int], ...]


class Refused(Exception):
    """Something in the editor that cannot be written to the GDS."""


@dataclass(frozen=True)
class Shape:
    layer: str
    points: Points


@dataclass(frozen=True)
class Cell:
    name: str
    x: int
    y: int
    angle: float
    mirror: bool


# A hidden field still counts in the editor's zoom-to-fit: at KiCad's 1 mm text it dwarfs a chip.
TINY = "(effects (font (size 0.000001 0.000001)))"

def parse(text: str) -> Tree:
    stack: list[Tree] = [[]]
    for token in re.findall(r'"(?:\\.|[^"\\])*"|[()]|[^\s()"]+', text):
        if token == "(":
            stack.append([])
        elif token == ")":
            done = stack.pop()
            stack[-1].append(done)
        else:
            stack[-1].append(token[1:-1] if token[0] == '"' else token)
    return stack[0][0]  # type: ignore[return-value]


def child(node: Tree, name: str) -> Tree:
    return next((c for c in node[1:] if isinstance(c, list) and c and c[0] == name), [])


def nm(value: object) -> int:
    return round(float(str(value)) * 1e6)


def mm(value: int) -> str:
    return f"{value / 1e6:.6f}"


def layer_names() -> dict[tuple[int, int], str]:
    names: dict[tuple[int, int], str] = {}
    if LYP.is_file():
        for entry in ET.parse(LYP).getroot().iter("properties"):
            found = re.match(r"(\d+)/(\d+)", entry.findtext("source") or "")
            if found:
                names[int(found[1]), int(found[2])] = (entry.findtext("name") or "").strip()
    return names


def top_cell(layout: db.Layout) -> db.Cell:
    return max(layout.top_cells(), key=lambda c: c.bbox().area())


def read(path: Path) -> db.Layout:
    layout = db.Layout()
    layout.read(str(path))
    if abs(layout.dbu - 0.001) > 1e-12:
        raise Refused(f"this editor needs a 1 nm grid; the file's is {layout.dbu} um")
    return layout


def outline(shape: db.Shape) -> db.SimplePolygon | None:
    if shape.is_box() or shape.is_polygon() or shape.is_path():
        return shape.polygon.to_simple_polygon()
    return None  # labels and the like stay in the GDS, unseen


def to_pcb(path: Path) -> str:
    layout = read(path)
    top = top_cell(layout)
    names = layer_names()
    used = sorted({(i.layer, i.datatype) for i in (layout.get_info(x) for x in layout.layer_indexes())} - set(METAL))
    if len(used) > 45:
        raise Refused(f"{len(used)} layers besides the metals; the editor has room for 45")
    canonical = {key: name for key, (_, name) in METAL.items()}
    canonical.update({key: f"User.{n + 1}" for n, key in enumerate(used)})
    count = 0

    def ident() -> str:
        nonlocal count
        count += 1
        return str(uuid.uuid5(uuid.NAMESPACE_URL, f"rocket:{count}"))

    def drawn(cell: db.Cell, trans: db.ICplxTrans, kind: str) -> Iterator[str]:
        for index in layout.layer_indexes():
            info = layout.get_info(index)
            for shape in cell.shapes(index).each():
                poly = outline(shape)
                if poly is None:
                    continue
                points = "".join(f"(xy {mm(p.x)} {mm(-p.y)})" for p in poly.transformed(trans).each_point())
                yield (f'({kind} (pts {points}) (stroke (width 0) (type solid)) (fill yes) '
                       f'(layer "{canonical[info.layer, info.datatype]}") (uuid "{ident()}"))')

    def inside(cell: db.Cell, trans: db.ICplxTrans) -> Iterator[str]:
        yield from drawn(cell, trans, "fp_poly")
        for inst in cell.each_inst():
            for step in inst.cell_inst.each_cplx_trans():
                yield from inside(layout.cell(inst.cell_index), trans * step)

    def label(key: tuple[int, int]) -> str:
        return names.get(key) or f"{key[0]}/{key[1]} - {key[0]}/{key[1]}"

    layers = [f'({number} "{name}" signal "{label(key)}")' for key, (number, name) in METAL.items()]
    layers += ['(25 "Edge.Cuts" user)', '(35 "F.Fab" user)']
    layers += [f'({39 + 2 * n} "User.{n + 1}" user "{label(key)}")' for n, key in enumerate(used)]

    body = list(drawn(top, db.ICplxTrans(), "gr_poly"))
    refs = 0
    for inst in top.each_inst():
        cell = layout.cell(inst.cell_index)
        for trans in inst.cell_inst.each_cplx_trans():
            refs += 1
            local = db.ICplxTrans(trans.mag, trans.angle, trans.is_mirror(), db.Vector(0, 0))
            body.append(
                f'(footprint "cell:{cell.name}" (layer "F.Cu") (uuid "{ident()}") (at {mm(trans.disp.x)} {mm(-trans.disp.y)})\n'
                f'(property "Reference" "X{refs}" (at 0 0) (layer "F.Fab") (hide yes) {TINY})\n'
                f'(property "Value" "" (at 0 0) (layer "F.Fab") (hide yes) {TINY})\n'
                f'(property "Datasheet" "" (at 0 0) (layer "F.Fab") (hide yes) {TINY})\n'
                f'(property "Description" "" (at 0 0) (layer "F.Fab") (hide yes) {TINY})\n'
                f'(property "gds" "{cell.name}|{trans.angle:g}|{int(trans.is_mirror())}" (at 0 0) (layer "F.Fab") (hide yes) {TINY})\n'
                + "\n".join(inside(cell, local)) + ")")
    return ('(kicad_pcb (version 20241229) (generator "rocket") (general (thickness 0.001)) (paper "A4")\n'
            f"(layers {' '.join(layers)})\n(net 0 \"\")\n" + "\n".join(body) + "\n)\n")


def items(text: str) -> tuple[dict[str, Shape | Cell | str], dict[str, tuple[int, int]]]:
    """The editor file's drawn things by their id, and its layer names as GDS numbers."""
    tree = parse(text)
    layers: dict[str, tuple[int, int]] = {}
    for row in child(tree, "layers")[1:]:
        if isinstance(row, list) and len(row) > 3:
            found = re.search(r"(\d+)/(\d+)$", str(row[3]))
            if found:
                layers[str(row[1])] = int(found[1]), int(found[2])
    things: dict[str, Shape | Cell | str] = {}
    for node in tree[1:]:
        if not isinstance(node, list) or not child(node, "uuid"):
            continue
        kind, key = str(node[0]), str(child(node, "uuid")[1])
        layer = str(child(node, "layer")[1]) if child(node, "layer") else ""

        def point(name: str) -> tuple[int, int]:
            at = child(node, name)
            return nm(at[1]), -nm(at[2])

        if kind == "gr_poly":
            things[key] = Shape(layer, tuple((nm(p[1]), -nm(p[2])) for p in child(node, "pts")[1:]))  # type: ignore[index]
        elif kind == "gr_rect":
            (x0, y0), (x1, y1) = point("start"), point("end")
            things[key] = Shape(layer, ((x0, y0), (x0, y1), (x1, y1), (x1, y0)))
        elif kind in ("segment", "gr_line"):
            width = child(node, "width") or child(child(node, "stroke"), "width")
            path = db.Path([db.Point(*point("start")), db.Point(*point("end"))], nm(width[1]))
            things[key] = Shape(layer, tuple((p.x, p.y) for p in path.simple_polygon().each_point()))
        elif kind == "footprint":
            gds = next((str(c[2]) for c in node if isinstance(c, list) and c[:2] == ["property", "gds"]), None)
            if gds is None:
                things[key] = f"a footprint that is no cell of the chip ({node[1]})"
                continue
            name, angle, mirror = gds.rsplit("|", 2)
            at = child(node, "at")
            turned = float(str(at[3])) if len(at) > 3 else 0.0
            things[key] = Cell(name, nm(at[1]), -nm(at[2]), (float(angle) + turned) % 360, mirror == "1")
        elif kind != "group":
            things[key] = f"{kind} ({layer})"
    return things, layers


def apply(path: Path, base: str, edited: str) -> None:
    """Write to the GDS at `path` what differs between `base` (as last synced) and `edited`."""
    before, _ = items(base)
    after, layers = items(edited)
    changed = [key for key in before.keys() | after.keys() if before.get(key) != after.get(key)]
    if not changed:
        return
    for key in changed:
        for thing in (before.get(key), after.get(key)):
            if isinstance(thing, str):
                raise Refused(f"cannot write this to GDS yet: {thing}")
            if isinstance(thing, Shape) and (thing.layer not in layers or len(thing.points) < 3):
                raise Refused(f"cannot write a shape on {thing.layer or 'no layer'} to GDS")
    layout = read(path)
    top = top_cell(layout)

    gone_shapes: dict[tuple[tuple[int, int], Points], int] = {}
    gone_cells: dict[Cell, int] = {}
    for key in changed:
        old = before.get(key)
        if isinstance(old, Shape):
            want = layers[old.layer], same(old.points)
            gone_shapes[want] = gone_shapes.get(want, 0) + 1
        elif isinstance(old, Cell):
            gone_cells[old] = gone_cells.get(old, 0) + 1

    for index in layout.layer_indexes():
        info = layout.get_info(index)
        wanted = [k for k in gone_shapes if k[0] == (info.layer, info.datatype)]
        if not wanted:
            continue
        found = []
        for shape in top.shapes(index).each():
            poly = outline(shape)
            if poly is None:
                continue
            here = (info.layer, info.datatype), same(tuple((p.x, p.y) for p in poly.each_point()))
            if gone_shapes.get(here):
                gone_shapes[here] -= 1
                found.append(shape.dup())
        for shape in found:
            top.shapes(index).erase(shape)

    for inst in list(top.each_inst()):
        name = layout.cell(inst.cell_index).name
        steps = list(inst.cell_inst.each_cplx_trans())
        keep = []
        for step in steps:
            here = Cell(name, step.disp.x, step.disp.y, step.angle % 360, step.is_mirror())
            if gone_cells.get(here):
                gone_cells[here] -= 1
            else:
                keep.append(step)
        if len(keep) != len(steps):  # an array with one moved member becomes single placements
            index = inst.cell_index
            inst.delete()
            for step in keep:
                top.insert(db.CellInstArray(index, step))
    if any(gone_shapes.values()) or any(gone_cells.values()):
        raise Refused("the GDS changed since the editor read it; reload the layout")

    for key in changed:
        new = after.get(key)
        if isinstance(new, Shape):
            polygon = db.SimplePolygon([db.Point(x, y) for x, y in new.points], True)
            top.shapes(layout.layer(*layers[new.layer])).insert(polygon)
        elif isinstance(new, Cell):
            cell = layout.cell(new.name)
            if cell is None:
                raise Refused(f"no cell named {new.name}")
            trans = db.ICplxTrans(1.0, new.angle, new.mirror, db.Vector(new.x, new.y))
            top.insert(db.CellInstArray(cell.cell_index(), trans))
    part = path.with_name(f"{path.stem}.part{path.suffix}")
    layout.write(str(part))
    part.replace(path)


def same(points: Points) -> Points:
    """One outline written from any corner, either way round, is the same outline."""
    def turned(p: Points) -> Points:
        start = p.index(min(p))
        return p[start:] + p[:start]

    return min(turned(points), turned(points[::-1]))


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    action, chip, board = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])
    base = chip.with_name(f".{chip.stem}.synced.kicad_pcb")
    stamp = chip.with_name(f".{chip.stem}.synced")
    if action == "open":
        if board.is_file() and base.is_file() and stamp.is_file() and stamp.read_text() == digest(chip):
            return
        text = to_pcb(chip)
        board.write_text(text)
        base.write_text(text)
    elif action == "save":
        text = board.read_text() if board.is_file() else ""
        # Every save of the project comes here. Nothing drawn on the board file (a schematic sheet, say):
        # the GDS is not ours to write, and the layout editor may have saved it since.
        if not text or (base.is_file() and text == base.read_text()):
            return
        if stamp.read_text() != digest(chip):
            raise Refused("the GDS changed on disk since the editor read it; reload the layout")
        apply(chip, base.read_text(), text)
        base.write_text(text)
    else:
        raise SystemExit(__doc__)
    stamp.write_text(digest(chip))


if __name__ == "__main__":
    try:
        main()
    except Refused as why:
        print(why, file=sys.stderr)
        raise SystemExit(2) from None
