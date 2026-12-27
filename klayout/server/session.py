"""One open chip that a person and an agent edit together.

Both go through the same KLayout view and the same undo stack. KLayout's view
is not thread safe: call everything here from one thread (the server's loop).
"""

from __future__ import annotations

import hashlib
import os
from collections import Counter
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path

import klayout.db as db
import klayout.lay as lay

import rules
from chips import Chip

# Layers a viewer can see: (layer, datatype) -> (name, colour). Colours are
# tuned for a dark background on a projector. The layer being drawn on is solid
# and bright, the other metals are dimmed, so an edit stands out.
SOLID, HOLLOW, DOTS, HATCH = 0, 1, 2, 5
BACKGROUND = 0x0B0E13
STYLES: dict[tuple[int, int], tuple[str, int]] = {
    (64, 20): ("nwell", 0x46566E),
    (65, 20): ("diff", 0x2E7D4F),
    (66, 20): ("poly", 0xC4574E),
    (66, 44): ("licon", 0x9AA4B2),
    (67, 20): ("li1", 0x8B6FD1),
    (67, 44): ("mcon", 0xD7DCE5),
    (68, 20): ("met1", 0x35A7FF),
    (68, 44): ("via", 0xD7DCE5),
    (69, 20): ("met2", 0xE26FD0),
    (69, 44): ("via2", 0xD7DCE5),
    (70, 20): ("met3", 0xF2A93B),
    (70, 44): ("via3", 0xD7DCE5),
    (71, 20): ("met4", 0x5BD08C),
    (71, 44): ("via4", 0xD7DCE5),
    (72, 20): ("met5", 0xC9CCD6),
}
DEVICE_LAYERS = {"nwell", "diff", "poly", "licon"}
CUT_LAYERS = {"mcon", "via", "via2", "via3", "via4"}


def _dim(colour: int, keep: float) -> int:
    """Blend a colour towards the background."""
    mixed = 0
    for shift in (16, 8, 0):
        top, bottom = (colour >> shift) & 255, (BACKGROUND >> shift) & 255
        mixed |= round(bottom + (top - bottom) * keep) << shift
    return mixed


DRAW_LAYERS = {"li1": (67, 20), "met1": (68, 20), "met2": (69, 20), "met3": (70, 20)}
MODES = ("select", "move", "box", "path")
PATH_WIDTH_UM = 0.14
GRID_UM = 0.005

Shapes = Counter[tuple[str, str]]  # (layer name or "cell", geometry) -> count


class EditError(Exception):
    """A change that was refused, with a message fit to show."""


@dataclass
class Step:
    actor: str
    text: str
    before: Shapes
    after: Shapes
    box: tuple[float, float, float, float] | None

    def as_dict(self) -> dict[str, object]:
        return {
            "actor": self.actor,
            "text": self.text,
            "box": list(self.box) if self.box else None,
        }


class Session:
    def __init__(self, chip: Chip, path: Path | None = None) -> None:
        self.chip = chip
        self.path = path or chip.working
        self.load()

    # ---------------------------------------------------------------- setup

    def load(self) -> None:
        """(Re)open the working file and forget the history."""
        self.manager = db.Manager()
        self.view = lay.LayoutView(self.chip.editable, self.manager)
        self.view.load_layout(str(self.path))
        for key, value in {
            "background-color": "#0b0e13",
            "grid-visible": "false",
            "text-visible": "false",
            "edit-grid": str(GRID_UM),
            "edit-connect-angle-mode": "manhattan",
            "edit-move-angle-mode": "any",
            "edit-path-width": str(PATH_WIDTH_UM),
            "edit-top-level-selection": "true",
        }.items():
            self.view.set_config(key, value)
        self.view.add_missing_layers()
        self.view.max_hier()
        self.layer = "met1"
        self.devices = False
        self._style_layers()
        self.view.resize(1280, 720)
        self.view.zoom_fit()
        self.history: list[Step] = []
        self.cursor = 0
        self.lifted = False
        self.mode = "select"
        if self.chip.editable:
            self.set_layer("met1")
            self.set_mode("select")
        self._current = self.snapshot()
        self._saved = self._current
        self.violations: list[rules.Violation] = []
        self._checked: Shapes | None = None
        if self.chip.editable:
            self._check()

    def _style_layers(self) -> None:
        """Draw the current layer solid; dim everything else."""
        iterator = self.view.begin_layers()
        while not iterator.at_end():
            node = iterator.current()
            style = STYLES.get((node.source_layer, node.source_datatype))
            if style is None:
                node.visible = False
            else:
                name, colour = style
                node.visible = self.devices or name not in DEVICE_LAYERS
                if not self.chip.editable:
                    fill, frame = _dim(colour, 0.75), _dim(colour, 0.6)
                    dither = HOLLOW if name in CUT_LAYERS else SOLID
                elif name == self.layer:
                    fill, frame, dither = colour, colour, SOLID
                else:
                    # Below the drawing layer: a faint texture. Above it: an
                    # outline, so nothing covers what is being edited.
                    above = node.source_layer > DRAW_LAYERS[self.layer][0]
                    fill, frame = _dim(colour, 0.4), _dim(colour, 0.55)
                    outline = above or name in CUT_LAYERS | DEVICE_LAYERS
                    dither = HOLLOW if outline else DOTS
                node.fill_color = fill
                node.frame_color = frame
                node.dither_pattern = dither
                node.transparent = False
            iterator.next()

    def show_devices(self, shown: bool) -> None:
        self.devices = shown
        self._style_layers()

    @property
    def layout(self) -> db.Layout:
        return self.view.active_cellview().layout()

    @property
    def top(self) -> db.Cell:
        return self.view.active_cellview().cell

    def set_layer(self, name: str) -> None:
        if name not in DRAW_LAYERS:
            raise EditError(f"layer must be one of {', '.join(DRAW_LAYERS)}")
        layer, datatype = DRAW_LAYERS[name]
        iterator = self.view.begin_layers()
        while not iterator.at_end():
            node = iterator.current()
            if (node.source_layer, node.source_datatype) == (layer, datatype):
                self.view.current_layer = iterator
                self.layer = name
                self._style_layers()
                return
            iterator.next()
        raise EditError(f"this chip has no {name} layer")

    def pick(self, x: float, y: float) -> bool:
        """Select the wire or shape under view pixel (x, y).

        KLayout's own picker may take the standard cell underneath, which is
        locked, so only top-level drawing shapes are candidates here.
        """
        self.view.clear_selection()
        view = self.view
        flipped = db.DPoint(x, view.viewport_height() - y)
        at = view.viewport_trans().inverted() * flipped
        reach = 6 / view.viewport_trans().mag
        dbu = self.layout.dbu
        area = db.DBox(
            at.x - reach, at.y - reach, at.x + reach, at.y + reach
        ).to_itype(dbu)
        probe = db.Region(area)
        hits: list[tuple[bool, int, int, db.Shape]] = []
        for name, key in DRAW_LAYERS.items():
            index = self.layout.find_layer(*key)
            if index is None:
                continue
            for shape in self.top.shapes(index).each_touching(area):
                if shape.is_text() or (db.Region(shape.polygon) & probe).is_empty():
                    continue
                hits.append((name != self.layer, shape.bbox().area(), index, shape))
        if not hits:
            return False
        _, _, index, shape = min(hits, key=lambda hit: hit[:3])
        item = lay.ObjectInstPath()
        item.cv_index = view.active_cellview_index
        item.top = self.top.cell_index()
        item.layer = index
        item.shape = shape
        view.select_object(item)
        return True

    def carrying(self, x: float, y: float, action: str) -> bool:
        """Move tool: pick a shape on one click, drop it on the next.

        Returns whether the event should reach KLayout.
        """
        if action != "press":
            return True
        self.lifted = False if self.lifted else self.pick(x, y)
        # True after picking up; a drop leaves the selection in place.
        return self.lifted or self.view.has_selection()

    def cancel(self) -> None:
        """Forget a half-drawn shape or a shape being carried."""
        self.view.cancel()
        self.lifted = False

    def set_mode(self, mode: str) -> None:
        if mode not in MODES:
            raise EditError(f"unknown tool {mode}")
        self.cancel()
        self.view.switch_mode(mode)
        self.mode = mode

    # ---------------------------------------------------------------- state

    def snapshot(self) -> Shapes:
        """Everything that can be edited: the top cell's shapes and cells."""
        shapes: Shapes = Counter()
        if not self.chip.editable:
            return shapes
        layout, top = self.layout, self.top
        for index in layout.layer_indexes():
            info = layout.get_info(index)
            style = STYLES.get((info.layer, info.datatype))
            name = style[0] if style else f"{info.layer}/{info.datatype}"
            for shape in top.shapes(index).each():
                shapes[(name, str(shape))] += 1
        for instance in top.each_inst():
            shapes[("cell", f"{instance.cell.name} {instance.trans}")] += 1
        return shapes

    def run_check(self) -> list[rules.Violation]:
        return rules.check(self.layout, self.top)

    def _check(self) -> None:
        self.violations = self.run_check()
        self._checked = self._current

    @property
    def checked(self) -> bool:
        """False while `violations` does not belong to the drawing as it is now."""
        return not self.chip.editable or self._checked == self._current

    @property
    def dirty(self) -> bool:
        return self._current != self._saved

    def _changed_box(
        self, before: Shapes, after: Shapes
    ) -> tuple[float, float, float, float] | None:
        box = db.Box()
        for _, text in (after - before) + (before - after):
            shape_box = _box_of(text)
            if shape_box:
                box += shape_box
        if box.empty():
            return None
        dbu = self.layout.dbu
        return (box.left * dbu, box.bottom * dbu, box.right * dbu, box.top * dbu)

    def _record(self, actor: str, text: str | None = None) -> Step | None:
        """Turn whatever changed since the last step into a history entry."""
        before, after = self._current, self.snapshot()
        if before == after:
            return None
        step = Step(
            actor,
            text or _describe(before, after, self.layout.dbu),
            before,
            after,
            self._changed_box(before, after),
        )
        del self.history[self.cursor :]
        self.history.append(step)
        self.cursor += 1
        self._current = after
        self._check()
        return step

    def after_input(self) -> Step | None:
        """Call after a person's mouse input: records what the tools did."""
        if not self.chip.editable:
            return None
        after = self.snapshot()
        moved_cells = any(
            key[0] == "cell"
            for key in (after - self._current) + (self._current - after)
        )
        if moved_cells:
            self.cancel()
            self.view.clear_selection()
            self.manager.undo()
            raise EditError("Standard cells are locked. Edit the metal shapes.")
        return self._record("you")

    # ---------------------------------------------------------------- edits

    @contextmanager
    def _transaction(self, title: str) -> Iterator[None]:
        if not self.chip.editable:
            raise EditError("this chip is view only")
        self.cancel()
        self.view.clear_selection()
        self.manager.transaction(title)
        try:
            yield
        finally:
            self.manager.commit()

    def undo(self, actor: str = "you") -> Step:
        if self.cursor == 0:
            raise EditError("nothing to undo")
        step = self.history[self.cursor - 1]
        if actor != "you" and step.actor == "you":
            raise EditError("the last change is the person's: not yours to undo")
        self.cancel()
        self.view.clear_selection()
        while self.manager.has_undo() and self.snapshot() != step.before:
            self.manager.undo()
        self.cursor -= 1
        self._current = self.snapshot()
        self._check()
        return step

    def redo(self) -> Step:
        if self.cursor == len(self.history):
            raise EditError("nothing to redo")
        step = self.history[self.cursor]
        self.cancel()
        self.view.clear_selection()
        while self.manager.has_redo() and self.snapshot() != step.after:
            self.manager.redo()
        self.cursor += 1
        self._current = self.snapshot()
        self._check()
        return step

    def _selected_shapes(self) -> list[db.Shape]:
        return [
            item.shape
            for item in self.view.each_object_selected()
            if not item.is_cell_inst()
        ]

    def delete_selected(self) -> Step:
        shapes = self._selected_shapes()
        if not shapes:
            raise EditError("select a shape first, then delete")
        targets = [(shape.shapes(), shape) for shape in shapes]
        with self._transaction("delete"):
            for container, shape in targets:
                container.erase(shape)
        step = self._record("you")
        assert step
        return step

    def save(self) -> Path:
        if not self.chip.editable:
            raise EditError("this chip is view only")
        partial = self.path.with_name(f".{self.path.stem}.saving.gds")
        self.layout.write(str(partial))
        os.replace(partial, self.path)
        self._saved = self._current
        return self.path

    # ---------------------------------------------- shapes by id (the agent)

    def _layer_index(self, name: str) -> int:
        if name not in DRAW_LAYERS:
            raise EditError(f"layer must be one of {', '.join(DRAW_LAYERS)}")
        return self.layout.layer(*DRAW_LAYERS[name])

    def _editable_shapes(self) -> Iterator[tuple[str, str, db.Shape]]:
        """(id, layer name, shape) for every top-level drawing-layer shape."""
        for name, key in DRAW_LAYERS.items():
            index = self.layout.find_layer(*key)
            if index is None:
                continue
            for shape in self.top.shapes(index).each():
                if shape.is_text():
                    continue
                digest = hashlib.sha1(f"{name} {shape}".encode()).hexdigest()[:8]
                yield f"{name}-{digest}", name, shape

    def describe_shape(
        self, shape_id: str, layer: str, shape: db.Shape
    ) -> dict[str, object]:
        dbu = self.layout.dbu
        box = shape.bbox()
        info: dict[str, object] = {
            "id": shape_id,
            "layer": layer,
            "bbox_um": [
                round(value * dbu, 3)
                for value in (box.left, box.bottom, box.right, box.top)
            ],
        }
        if shape.is_box():
            info["kind"] = "box"
        elif shape.is_path():
            path = shape.path
            info["kind"] = "path"
            info["width_um"] = round(path.width * dbu, 3)
            info["points_um"] = [
                [round(p.x * dbu, 3), round(p.y * dbu, 3)] for p in path.each_point()
            ]
        else:
            info["kind"] = "polygon"
        return info

    def look(
        self, window: tuple[float, float, float, float], limit: int = 60
    ) -> dict[str, object]:
        area = self._dbox(window)
        near = [
            self.describe_shape(shape_id, layer, shape)
            for shape_id, layer, shape in self._editable_shapes()
            if shape.bbox().touches(area)
        ]
        selected = {str(shape) for shape in self._selected_shapes()}
        return {
            "window_um": list(window),
            "editable_shapes": near[:limit],
            "editable_shapes_not_listed": max(0, len(near) - limit),
            "selected_by_the_person": [
                self.describe_shape(shape_id, layer, shape)
                for shape_id, layer, shape in self._editable_shapes()
                if str(shape) in selected
            ],
            "locked_cell_metal_um": self._cell_metal(area),
        }

    def _cell_metal(self, area: db.Box, limit: int = 40) -> list[list[float]]:
        """met1 that belongs to standard cells: an obstacle, not editable."""
        index = self.layout.find_layer(*rules.LAYER)
        if index is None:
            return []
        inside = db.Region(self.top.begin_shapes_rec_touching(index, area))
        inside -= db.Region(self.top.shapes(index))
        dbu = self.layout.dbu
        boxes: list[list[float]] = []
        for polygon in (inside & db.Region(area)).each():
            box = polygon.bbox()
            boxes.append(
                [
                    round(value * dbu, 3)
                    for value in (box.left, box.bottom, box.right, box.top)
                ]
            )
            if len(boxes) == limit:
                break
        return boxes

    def _dbox(self, window: tuple[float, float, float, float]) -> db.Box:
        dbu = self.layout.dbu
        return db.Box(*(round(value / dbu) for value in window))

    def _point(self, x: float, y: float) -> db.Point:
        dbu = self.layout.dbu
        grid = round(GRID_UM / dbu)
        return db.Point(round(x / dbu / grid) * grid, round(y / dbu / grid) * grid)

    def _find(self, shape_id: str) -> tuple[str, db.Shape]:
        for found, layer, shape in self._editable_shapes():
            if found == shape_id:
                return layer, shape
        raise EditError(f"no shape {shape_id}: it changed, look again")

    def _finish(self, actor: str) -> Step:
        step = self._record(actor)
        if step is None:
            raise EditError("that changed nothing")
        return step

    def add_box(
        self, layer: str, x1: float, y1: float, x2: float, y2: float, actor: str
    ) -> Step:
        index = self._layer_index(layer)
        box = db.Box(self._point(x1, y1), self._point(x2, y2))
        if box.width() <= 0 or box.height() <= 0:
            raise EditError("a box needs a width and a height")
        with self._transaction("add box"):
            self.top.shapes(index).insert(box)
        return self._finish(actor)

    def add_path(
        self,
        layer: str,
        points: list[tuple[float, float]],
        width: float,
        actor: str,
    ) -> Step:
        index = self._layer_index(layer)
        corners = [self._point(x, y) for x, y in points]
        if len(corners) < 2:
            raise EditError("a path needs at least two points")
        if not 0 < width <= 10:
            raise EditError("path width must be between 0 and 10 um")
        half = round(width / self.layout.dbu / 2)
        with self._transaction("add path"):
            self.top.shapes(index).insert(db.Path(corners, 2 * half, 0, 0))
        return self._finish(actor)

    def move_shape(self, shape_id: str, dx: float, dy: float, actor: str) -> Step:
        _, shape = self._find(shape_id)
        shift = self._point(dx, dy)
        with self._transaction("move"):
            shape.transform(db.Trans(shift.x, shift.y))
        return self._finish(actor)

    def delete_shape(self, shape_id: str, actor: str) -> Step:
        _, shape = self._find(shape_id)
        container = shape.shapes()
        with self._transaction("delete"):
            container.erase(shape)
        return self._finish(actor)

    # ---------------------------------------------------------------- picture

    def view_box(self) -> tuple[float, float, float, float]:
        box = self.view.box()
        return (box.left, box.bottom, box.right, box.top)

    def zoom_to(self, window: tuple[float, float, float, float]) -> None:
        self.view.zoom_box(db.DBox(*window))

    def picture(
        self, window: tuple[float, float, float, float], width: int = 900
    ) -> bytes:
        left, bottom, right, top = window
        height = max(100, min(1600, round(width * (top - bottom) / (right - left))))
        pixels = self.view.get_pixels_with_options(
            width, height, 1, 1, 1.0, db.DBox(*window)
        )
        return pixels.to_png_data()


def _box_of(text: str) -> db.Box | None:
    """Bounding box out of a shape or instance description, in database units."""
    body = text.partition(" ")[2]
    if not body.startswith("("):
        return None
    pairs: list[tuple[int, int]] = []
    for chunk in body.replace("(", " ").replace(")", " ").replace(";", " ").split():
        x, comma, y = chunk.partition(",")
        if comma and x.lstrip("-").isdigit() and y.lstrip("-").isdigit():
            pairs.append((int(x), int(y)))
    if not pairs:
        return None
    xs, ys = zip(*pairs)
    return db.Box(min(xs), min(ys), max(xs), max(ys))


def _describe(before: Shapes, after: Shapes, dbu: float) -> str:
    """One readable line for the history list."""
    added, removed = after - before, before - after
    layers = sorted({layer for layer, _ in added} | {layer for layer, _ in removed})
    where = "/".join(layers)
    plus, minus = sum(added.values()), sum(removed.values())
    if plus and plus == minus:
        verb = "moved" if plus == 1 else f"moved {plus} shapes on"
        return f"{verb} {where}"
    shapes, verb = (added, "added") if plus else (removed, "deleted")
    if sum(shapes.values()) == 1:
        text = next(iter(shapes))[1]
        kind = text.partition(" ")[0]
        box = _box_of(text)
        if box and kind == "box":
            size = f"{box.width() * dbu:.2f} x {box.height() * dbu:.2f} um"
            return f"{verb} {where} box, {size}"
        return f"{verb} {where} {kind if kind in ('path', 'polygon') else 'shape'}"
    return f"{verb} {sum(shapes.values())} shapes on {where}"
