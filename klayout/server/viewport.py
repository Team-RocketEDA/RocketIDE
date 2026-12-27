# SPDX-License-Identifier: GPL-3.0-or-later
"""KLayout's drawing area for the app's layout editor: pictures out, input in.

The server is kweb's (kweb/src/kweb/layout_server.py): its endpoint streams the
view and handles layers, modes, rulers, mouse, wheel and markers. Added here is
one editing session (undo, redo, save) that every connection shares. No page and
no buttons: the editor's shell sends named messages. An agent edits the same
session through the MCP tools of agent.py at /mcp; rocket-engine (ROCKET_ENGINE)
gives it DRC verdicts. It serves 127.0.0.1 only and opens only .gds files inside
--root.

    python viewport.py --root FOLDER [--port 8274] [--page APP_PORT]
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import hashlib
import json
import os
import struct
import sys
import tempfile
import time
from collections.abc import AsyncIterator, Mapping
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent / "kweb/src"))

import klayout.db as db
import klayout.lay as lay
import klayout.rdb as rdb
import uvicorn
from kweb import layout_server as kweb_server
from kweb.layout_server import LayoutViewServerEndpoint
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.websockets import WebSocket

import agent
import chips
import rules
import session as demo

# A layout editor draws on every process layer, not only the demo's four.
demo.DRAW_LAYERS.update({name: key for key, (name, _) in demo.STYLES.items()})

MODES = ("select", "move", "box", "polygon", "path", "text", "instance", "ruler", "partial")
EVERY_LEVEL = 99
# The process's colours and fill patterns, read from the installed PDK (Apache-2.0, not copied here)
LYP = Path(os.environ.get("ROCKET_LYP", Path.home() / ".local/share/pdk/sky130A/libs.tech/klayout/tech/sky130A.lyp"))
DEFAULT_PORT = 8274
ENGINE_BRIDGE = Path(__file__).resolve().parents[2] / "engine/bridge/engine.py"
CANVAS = "#08080a"  # near black, as layout tools draw
LABEL_PX_PER_UM = 12  # further out than this, labels only overlap each other
MOUSE = {
    "mouse_pressed": ("press", "send_mouse_press_event"),
    "mouse_released": ("release", "send_mouse_release_event"),
    "mouse_dblclick": ("double", "send_mouse_double_clicked_event"),
}
# rotate counterclockwise and clockwise, mirror left-right and top-bottom
TURNS = {"rotate": db.Trans.R90, "rotateCW": db.Trans.R270, "mirror": db.Trans.M90, "mirrorV": db.Trans.M0}
QUIET = ("mouse_move", "mouse_enter", "mouse_leave", "view", "frames")  # change nothing to report
PAN_BUTTONS = 2 | 4  # right and middle drags go straight to KLayout


def engine_root(env: Mapping[str, str]) -> Path:
    """rocket-engine's folder: ROCKET_ENGINE, else the one in this repository, as the app's bridge has it."""
    return Path(env.get("ROCKET_ENGINE") or ENGINE_BRIDGE.parents[1])


def stamp(path: Path) -> tuple[Path, str]:
    """The file and what is in it: a new time on the same bytes is no change."""
    return (path, hashlib.sha256(path.read_bytes()).hexdigest())


class ChipSession(demo.Session):
    """The demo's session with every KLayout tool and no checks of its own."""

    def load(self) -> None:
        self.filled, self.grid_um, self.label = True, demo.GRID_UM, "label"
        self.labels = True
        self.place, self.parents = "", []
        self.patterns: dict[int, int] = {}  # node id -> the fill pattern it has when filled
        super().load()
        self.view.set_config("background-color", CANVAS)
        self.view.set_config("drawing-workers", "4")
        if LYP.is_file():
            self._process_look()
        self.view.set_config("text-visible", "true")
        for (name, _), node in self.layer_nodes():
            node.name = name  # what kweb's layer list calls it
            node.visible = True

    def reread(self) -> None:
        """The file as it is now, seen as before: same area, cell, tool, layers and settings."""
        box, cell, mode, layer = self.view.box(), self.top.name, self.mode, self.layer
        parents, filled, labels, grid = self.parents, self.filled, self.labels, self.grid_um
        keep = {key: self.view.get_config(key) for key in ("edit-path-width",)}
        depth = (self.view.min_hier_levels, self.view.max_hier_levels)
        looks = {(n.source_layer, n.source_datatype): (n.visible, n.fill_color, n.frame_color)
                 for _, n in self.layer_nodes()}
        self.load()
        self.filled, self.labels = filled, labels
        self.set_value("grid", grid)
        for key, value in keep.items():
            self.view.set_config(key, value)
        if cell != self.top.name and self.layout.cell(cell) is not None:
            self.go(cell)
            self.parents = parents
        for _, node in self.layer_nodes():
            if look := looks.get((node.source_layer, node.source_datatype)):
                node.visible, node.fill_color, node.frame_color = look
        self._style_layers()
        with contextlib.suppress(demo.EditError):
            self.set_layer(layer)
        self.set_mode(mode)
        self.view.min_hier_levels, self.view.max_hier_levels = depth
        self.view.zoom_box(box)
        self.fit_labels()

    def _process_look(self) -> None:
        """Take the layer file's look; keep the drawing layers and any layer that holds something."""
        self.view.load_layer_props(str(LYP))
        self.view.add_missing_layers()
        used = {(self.layout.get_info(i).layer, self.layout.get_info(i).datatype)
                for i in self.layout.layer_indexes()
                if any(not cell.shapes(i).is_empty() for cell in self.layout.each_cell())}
        unused = []
        iterator = self.view.begin_layers()
        while not iterator.at_end():
            node = iterator.current()
            key = (node.source_layer, node.source_datatype)
            if key not in used and key not in demo.STYLES:
                unused.append(iterator.dup())
            else:
                node.name = demo.STYLES[key][0] if key in demo.STYLES else ""
                if key not in demo.STYLES:
                    node.dither_pattern = demo.HOLLOW  # boundaries and markers must not cover the chip
                self.patterns[node.id()] = node.dither_pattern
            iterator.next()
        for entry in reversed(unused):
            self.view.delete_layer(entry)
        self.set_layer(self.layer)

    def _style_layers(self) -> None:
        """Every layer keeps its own look, whichever one is being drawn on."""
        for (_, colour), node in self.layer_nodes():
            if node.id() in self.patterns:
                node.dither_pattern = self.patterns[node.id()] if self.filled else demo.HOLLOW
            else:  # no process layer file: our own colours
                node.fill_color = node.frame_color = colour
                node.dither_pattern = demo.HATCH if self.filled else demo.HOLLOW
                node.transparent = False

    def _point(self, x: float, y: float) -> db.Point:
        dbu = self.layout.dbu
        grid = max(1, round(self.grid_um / dbu))
        return db.Point(round(x / dbu / grid) * grid, round(y / dbu / grid) * grid)

    def at(self, x: float, y: float) -> db.DPoint:
        """The layout point (um) under view pixel (x, y)."""
        return self.view.viewport_trans().inverted() * db.DPoint(x, self.view.viewport_height() - y)

    # ---------------------------------------------------- picking and editing

    def pick(self, x: float, y: float) -> bool:
        """Select the shape or label under the pointer, else the placed cell."""
        self.view.clear_selection()
        at, reach = self.at(x, y), 6 / self.view.viewport_trans().mag
        area = db.DBox(at.x - reach, at.y - reach, at.x + reach, at.y + reach).to_itype(self.layout.dbu)
        probe = db.Region(area)
        hits: list[tuple[bool, int, int, object]] = []
        for index in self.layout.layer_indexes():
            info = self.layout.get_info(index)
            style = demo.STYLES.get((info.layer, info.datatype))
            for shape in self.top.shapes(index).each_touching(area):
                if not shape.is_text():
                    outline = db.Region(shape.polygon)
                    if (outline & probe).is_empty():
                        continue
                hits.append((not style or style[0] != self.layer, shape.bbox().area(), index, shape))
        item = lay.ObjectInstPath()
        item.cv_index = self.view.active_cellview_index
        item.top = self.top.cell_index()
        if hits:
            _, _, item.layer, item.shape = min(hits, key=lambda hit: hit[:3])
        else:
            cells = [i for i in self.top.each_touching_inst(area)]
            if not cells:
                return False
            found = min(cells, key=lambda i: i.bbox().area())
            item.append_path(db.InstElement(found))
        self.view.select_object(item)
        return True

    def after_input(self) -> demo.Step | None:
        return self._record("you")  # placed cells move like anything else

    def add_at(self, x: float, y: float) -> None:
        """A label or a cell where the person clicked."""
        dbu_point = self._point(self.at(x, y).x, self.at(x, y).y)
        move = db.Trans(dbu_point.x, dbu_point.y)
        if self.mode == "text":
            index = self.layout.layer(*demo.DRAW_LAYERS[self.layer])
            with self._transaction("label"):
                self.top.shapes(index).insert(db.Text(self.label, move))
        else:
            cell = self.layout.cell(self.place)
            if cell is None or cell.cell_index() == self.top.cell_index():
                raise demo.EditError("choose a cell to place first")
            with self._transaction("place cell"):
                self.top.insert(db.CellInstArray(cell.cell_index(), move))
        self._record("you")

    def _picked(self) -> list[lay.ObjectInstPath]:
        items = [item.dup() for item in self.view.each_object_selected()]
        if not items:
            raise demo.EditError("select something first")
        return items

    def _box(self, items: list[lay.ObjectInstPath]) -> db.Box:
        box = db.Box()
        for item in items:
            box += item.inst().bbox() if item.is_cell_inst() else item.shape.bbox()
        return box

    def turn(self, how: db.Trans) -> None:
        """Rotate or mirror the selection about its own centre."""
        items = self._picked()
        centre = self._box(items).center()
        there = db.Trans(centre.x, centre.y)
        about = there * how * there.inverted()
        with self._transaction("turn"):
            for item in items:
                (item.inst() if item.is_cell_inst() else item.shape).transform(about)
        for item in items:
            self.view.select_object(item)
        self._record("you")

    def delete_selected(self) -> None:
        items = self._picked()
        with self._transaction("delete"):
            for item in items:
                if item.is_cell_inst():
                    item.inst().delete()
                else:
                    item.shape.delete()
        self._record("you")

    def zoom_selection(self) -> None:
        dbu = self.layout.dbu
        box = self._box(self._picked())
        area = db.DBox(box.left * dbu, box.bottom * dbu, box.right * dbu, box.top * dbu)
        area.enlarge(max(area.width() * 0.2, 1.0), max(area.height() * 0.2, 1.0))
        self.view.zoom_box(area)

    # ------------------------------------------------------------------- look

    def fit_labels(self) -> bool:
        """Show labels when they are wanted and there is room for them."""
        room = self.view.viewport_width() / self.view.box().width() >= LABEL_PX_PER_UM
        shown = self.labels and room
        if (self.view.get_config("text-visible") == "true") != shown:
            self.view.set_config("text-visible", "true" if shown else "false")
        return shown

    def set_value(self, name: str, value: object) -> None:
        if name == "width":
            width = float(value)  # type: ignore[arg-type]
            if width <= 0:
                raise demo.EditError("a wire needs a width")
            self.view.set_config("edit-path-width", str(width))
        elif name == "grid":
            grid = float(value)  # type: ignore[arg-type]
            if grid < self.layout.dbu:
                raise demo.EditError(f"the grid cannot be finer than {self.layout.dbu} um")
            self.grid_um = grid
            self.view.set_config("edit-grid", str(grid))
        elif name == "depth":
            self.view.min_hier_levels = 0
            if int(value) >= EVERY_LEVEL:  # type: ignore[call-overload]
                self.view.max_hier()
            else:
                self.view.max_hier_levels = max(0, int(value))  # type: ignore[call-overload]
        elif name == "fill":
            self.filled = bool(value)
            self._style_layers()
        elif name == "labels":
            self.labels = bool(value)
            self.fit_labels()
        elif name == "labelText":
            self.label = str(value)
        elif name == "cellName":
            self.place = str(value)

    def go(self, name: str | None) -> None:
        """Into a cell by name, or (None) back to where this one was entered from."""
        if self.dirty:
            raise demo.EditError("save or undo your changes first")
        if name is None:
            if not self.parents:
                return
            cell = self.layout.cell(self.parents.pop())
        else:
            cell = self.layout.cell(name)
            if cell is None:
                raise demo.EditError(f"no cell {name}")
            self.parents.append(self.top.name)
        self.cancel()
        self.view.clear_selection()
        self.view.active_cellview().cell = cell
        self.view.zoom_fit()
        self.history, self.cursor = [], 0
        self._current = self._saved = self.snapshot()

    def set_mode(self, mode: str) -> None:
        if mode not in MODES:
            raise demo.EditError(f"unknown tool {mode}")
        self.cancel()
        self.view.switch_mode(mode)
        self.mode = mode

    def run_check(self) -> list:
        return []  # DRC is the engine's; its boxes arrive as markers

    def layer_nodes(self):
        iterator = self.view.begin_layers()
        while not iterator.at_end():
            node = iterator.current()
            style = demo.STYLES.get((node.source_layer, node.source_datatype))
            if style:
                yield style, node
            iterator.next()

    def set_look(self, name: str, colour: object, opacity: object) -> None:
        for (found, base), node in self.layer_nodes():
            if found != name:
                continue
            if colour is not None or opacity is not None:
                rgb = int(str(colour).lstrip("#"), 16) if colour else base
                keep = 1.0 if opacity is None else max(0.05, min(1.0, float(opacity)))  # type: ignore[arg-type]
                node.fill_color = node.frame_color = demo._dim(rgb, keep)
            return
        raise demo.EditError(f"this chip has no {name} layer")

    def selection(self) -> list[dict[str, object]]:
        dbu_nm = self.layout.dbu * 1000
        found = []
        for item in self.view.each_object_selected():
            if item.is_cell_inst():
                name, box = item.inst().cell.name, item.inst().bbox()
            else:
                info = self.layout.get_info(item.layer)
                style = demo.STYLES.get((info.layer, info.datatype))
                name, box = (style[0] if style else str(info)), item.shape.bbox()
            found.append({"layer": name, "bbox_nm": [
                round(v * dbu_nm) for v in (box.left, box.bottom, box.right, box.top)]})
        return found


def file_hash(path: Path) -> str | None:
    try:
        return hashlib.sha256(path.read_bytes()).hexdigest()
    except OSError:
        return None


def build_results(root: Path) -> dict[str, list[dict[str, Any]]]:
    """out/stages.json and out/check.json; what was made from other files than today's says 'outdated'."""
    stages: list[dict[str, Any]] = []
    checks: list[dict[str, Any]] = []
    run = None
    with contextlib.suppress(OSError, ValueError, KeyError):
        told = json.loads((root / "out/stages.json").read_text())
        run, stages = told.get("run"), told["stages"]
    # testbenches included, as build.py and ./check record them
    verilog = [*(root / "source").glob("*.v"), *(root / "source/bench").glob("*.v")]
    source = {f.relative_to(root).as_posix(): file_hash(f) for f in sorted(verilog)}
    for record in (root / "netlist").glob("*.built.json"):
        with contextlib.suppress(OSError, ValueError, KeyError):
            built = json.loads(record.read_text())
            if built["run"] == run and built["inputs"] != source:
                stages = [stage | {"state": "outdated"} for stage in stages]
    with contextlib.suppress(OSError, ValueError):
        newer = root / "out/stages.json"
        if (root / "out/check.json").stat().st_mtime >= (newer.stat().st_mtime if newer.is_file() else 0):
            checks = json.loads((root / "out/check.json").read_text())
    gds = netlist = None
    with contextlib.suppress(OSError, ValueError, KeyError):
        named = root / json.loads((root / "rocket.json").read_text())["gds"]
        gds, netlist = file_hash(named), file_hash(root / "netlist" / f"{named.stem}.pnl.v")
    for check in checks:
        inputs = check.get("inputs") or {}
        then = {key: value for key, value in inputs.items() if key.startswith("source/")}
        if inputs and (inputs.get("gds") != gds or inputs.get("netlist") != netlist or (then and then != source)):
            check["outdated"] = True
    return {"stages": stages, "checks": checks}


class ChangedOnDisk(demo.EditError):
    """The file is not the one that was read: the person chooses what happens."""


class Project:
    """What every connection to one project folder shares: the open chip."""

    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self.session: ChipSession | None = None
        self.wanted: object = None
        self.read: tuple[Path, str] | None = None  # the open file as it was read or written
        self.size: tuple[int, int] | None = None
        self.marks: list[list[float]] = []
        self.editors: set[Editor] = set()
        self.tasks: set[asyncio.Task[None]] = set()

    async def publish(self) -> None:
        for editor in list(self.editors):
            with contextlib.suppress(RuntimeError):  # one that is just leaving
                await editor.tell(editor.socket, editor.state())

    async def say(self, message: dict[str, Any]) -> None:
        for editor in list(self.editors):
            with contextlib.suppress(RuntimeError):
                await editor.tell(editor.socket, message)
        await self.publish()

    def later(self, message: dict[str, Any]) -> None:
        """Tell the pages from code that cannot wait."""
        task = asyncio.get_running_loop().create_task(self.say(message))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    def gds(self, name: object, must_exist: bool) -> Path:
        path = (self.root / str(name)).resolve()
        if not path.is_relative_to(self.root) or path.suffix.lower() != ".gds":
            raise demo.EditError("only .gds files of this project")
        if must_exist and not path.is_file():
            raise demo.EditError(f"no such file: {name}")
        return path

    def open(self, name: object) -> str | None:
        """Show this file. Returns a warning when unsaved edits are kept instead of reading it."""
        self.wanted = name  # asked for before it is built: refresh opens it when it appears
        if not (self.root / str(name)).is_file() and str(name).lower().endswith(".gds"):
            raise demo.EditError("No layout yet: build the chip")
        path = self.gds(name, must_exist=True)
        # The same file again keeps the unsaved edits and the history, unless it changed on disk.
        found = stamp(path)
        warning = None
        if self.session is None or (found != self.read and not self.session.dirty):
            chip = chips.Chip("edit", path.stem, path.name, "", editable=True)
            self.session = ChipSession(chip, path)
            self.marks = []
            self.read = found
        elif found != self.read:
            warning = (f"{path.name} changed on disk. Your unsaved edits are kept and the new file is not shown: "
                       "undo them and Refresh to see it.")
        self.fit()
        return warning

    def save(self, name: object = None) -> Path:
        assert self.session
        target = self.gds(name, must_exist=False) if name else self.session.path
        if self.read and target == self.read[0] and target.is_file() and stamp(target) != self.read:
            raise ChangedOnDisk(f"{target.name} changed on disk since it was read, so nothing was written. "
                                 "Save under another name, or undo your edits and Refresh.")
        self.session.path = target
        saved = self.session.save()
        self.read = stamp(saved)
        return saved

    def refresh(self) -> str | None:
        """Read the open file again if somebody else wrote it. Returns what to tell the person."""
        if self.session is None:
            if self.wanted is None:
                return None
            try:
                db.Layout().read(str(self.gds(self.wanted, must_exist=True)))
                self.open(self.wanted)
            except (demo.EditError, RuntimeError):  # not there yet, or half written
                return None
            return f"{self.session.path.name} is built and shown"
        if self.read is None or not self.read[0].is_file():
            return None
        path = self.read[0]
        found = stamp(path)
        if found == self.read:  # our own save, or only touched
            return None
        if self.session.dirty:
            return f"{path.name} changed on disk. Your unsaved edits are kept and the new file is not shown."
        try:
            db.Layout().read(str(path))  # half written: the next event brings the rest
        except RuntimeError:
            return None
        size = self.session.view.viewport_width(), self.session.view.viewport_height()
        name, was = self.session.top.name, self.session.top.dbbox()
        self.session.reread()
        self.session.view.resize(*(self.size or size))
        now = self.session.top.dbbox()
        # another design (top cell or size): its whole is shown; the same one keeps the zoom
        if self.session.top.name != name or any(abs(a - b) > 0.25 * max(b, 1) for a, b in
                                                ((now.width(), was.width()), (now.height(), was.height()))):
            self.session.view.zoom_fit()
        self.read, self.marks = found, []
        return f"{path.name} changed on disk and was reloaded"

    def save_copy(self) -> Path:
        """The drawing beside its file, under a free name; the file and the session stay as they are."""
        assert self.session
        path = self.session.path
        target, n = path.with_name(f"{path.stem}-copy.gds"), 1
        while target.exists():
            n += 1
            target = path.with_name(f"{path.stem}-copy{n}.gds")
        partial = target.with_name(f".{target.stem}.saving.gds")
        self.session.layout.write(str(partial))
        os.replace(partial, target)
        return target

    def fit(self) -> None:
        if self.session and self.size:
            self.session.view.resize(*self.size)
            self.session.view.zoom_fit()


class Editor(LayoutViewServerEndpoint, root=Path("."), editable=True):
    """kweb's endpoint on the project's editing session."""

    project: Project
    framed: str | None = None  # "raw" or "png": each picture then says which area it shows
    hidden = False  # a page that is not on screen is sent no pictures

    def wants_pictures(self) -> bool:
        return not self.hidden

    def picture(self, view: lay.LayoutView) -> bytes:
        if self.framed is None:
            return super().picture(view)
        box = view.box()
        raw = self.framed == "raw"
        pixels = view.get_screenshot_pixels()
        body = pixels.to_bytes()[8:] if raw else kweb_server.quick_png(pixels)
        head = struct.pack("<4sIII4d", b"KLF1", int(raw), pixels.width(), pixels.height(),
                           box.left, box.bottom, box.right, box.top)
        return head + body

    async def connection(self, websocket: WebSocket, path: str | None = None) -> None:
        self.socket, self.ack = websocket, 0
        self.project.editors.add(self)
        if self.project.session:
            await self.show()
            await self.project.publish()
        self.start_timer(websocket)

    async def on_disconnect(self, websocket: WebSocket, close_code: int) -> None:
        self.project.editors.discard(self)
        await super().on_disconnect(websocket, close_code)

    async def show(self) -> None:
        """Point this connection at the open chip and send kweb's description of it."""
        assert self.project.session
        self.layout_view = self.project.session.view
        async with self.sending:
            await self.announce(self.socket)

    def state(self) -> dict[str, object]:
        session = self.project.session
        if session is None:
            return {"msg": "empty", "ack": self.ack}
        self.layout_view = view = session.view
        return {
            "msg": "state",
            "file": str(session.path.relative_to(self.project.root)),
            "box": list(session.view_box()),
            "size": [view.viewport_width(), view.viewport_height()],
            "mode": session.mode,
            "dirty": session.dirty,
            "history": [step.as_dict() for step in session.history[: session.cursor]],
            "layer": session.layer,
            "cell": session.top.name,
            "widthUm": float(view.get_config("edit-path-width")),
            "gridUm": session.grid_um,
            "depth": view.max_hier_levels,
            "labelsShown": session.fit_labels(),
            "layers": self.layer_dump(),  # with each layer's swatch ("img")
            "selection": session.selection(),
            "markers": self.project.marks,
            "ack": self.ack,
        }

    async def reader(self, websocket: WebSocket, data: str) -> None:
        js = json.loads(data)
        try:
            await self.edit(websocket, data, js)
        except (demo.EditError, RuntimeError, KeyError, ValueError, TypeError) as error:
            await self.tell(websocket, {"msg": "error", "details": str(error)})
        finally:
            if "seq" in js:  # answer every edit, also one that changed nothing
                self.ack = int(js["seq"])
            if "seq" in js or js.get("msg") not in QUIET:
                await self.project.publish()

    async def toast(self, text: str) -> None:
        await self.tell(self.socket, {"msg": "toast", "text": text})

    async def edit(self, websocket: WebSocket, data: str, js: dict[str, Any]) -> None:
        """Our messages; kweb's reader does the rest."""
        msg = js["msg"]
        project, session = self.project, self.project.session
        if msg == "changed":  # the app saw a file change in the project
            if said := project.refresh():
                self.marker_group.clear()
                for editor in list(project.editors):
                    await editor.show()
                await self.toast(said)
            return
        if msg == "open":
            warning = project.open(js["file"])
            self.marker_group.clear()
            for editor in list(project.editors):
                await editor.show()
            if warning:
                await self.tell(websocket, {"msg": "error", "details": warning})
            return
        if msg == "resize":
            project.size = (max(200, min(3840, int(js["width"]))), max(150, min(2160, int(js["height"]))))
            if session:
                session.view.resize(*project.size)
                if id(session.view) in self.drawn:  # a picture even at an unchanged size
                    self.drawn[id(session.view)] += 1
            return
        if msg == "frames":
            # how this page wants its pictures, and whether it is looking
            self.framed = "raw" if js["raw"] else "png"
            self.hidden = not js["on"]
            if session and not self.hidden and id(session.view) in self.drawn:
                self.drawn[id(session.view)] += 1
            return
        if session is None:
            return
        self.layout_view = view = session.view
        if msg == "view":  # the page has already moved there: draw it
            left, bottom, right, top = (float(v) for v in js["box"])
            session.zoom_to((left, bottom, right, top))
            return
        if msg in MOUSE:
            self.mouse(session, msg, js)
        elif msg in ("mode_select", "select-mode"):
            session.set_mode(str(js.get("mode", js.get("value"))))
        elif msg == "keydown" and js["k"] == 27:
            session.cancel()
            view.clear_selection()
        elif msg == "undo":
            await self.toast(f"Undone: {session.undo().text}")
        elif msg == "redo":
            await self.toast(f"Redone: {session.redo().text}")
        elif msg == "delete":
            session.delete_selected()
        elif msg in TURNS:
            session.turn(TURNS[msg])
        elif msg == "zoomSelection":
            session.zoom_selection()
        elif msg in ("width", "grid", "depth", "fill", "labels", "labelText", "cellName"):
            session.set_value(msg, js["value"])
        elif msg in ("goCell", "up"):
            session.go(str(js["value"]) if msg == "goCell" else None)
        elif msg == "save":
            try:
                saved = project.save(js.get("file"))
            except ChangedOnDisk:
                await self.tell(websocket, {"msg": "changedOnDisk", "file": session.path.name})
                return
            await self.toast(f"Saved {saved.name}")
        elif msg == "saveCopy":
            await self.toast(f"Copy saved as {project.save_copy().name}; {session.path.name} is unchanged")
        elif msg == "loadDisk":
            # the person's choice in the dialog: their edits go, the file on disk is shown
            project.session = None
            project.open(str(session.path))
            self.marker_group.clear()
            for editor in list(project.editors):
                await editor.show()
        elif msg == "goto":
            left, bottom, right, top = (float(v) for v in js["box"])
            session.zoom_to((left, bottom, right, top))
        elif msg == "setLayer":
            session.set_look(str(js["name"]), js.get("colour"), js.get("opacity"))
        elif msg == "activeLayer":
            session.set_layer(str(js["name"]))
        elif msg == "markers":
            await self.mark(js["boxes"])
        elif msg in ("ci-s", "cell-s", "reload"):
            # another cell or a fresh read starts a new history
            if session.dirty:
                raise demo.EditError("save or undo your changes first")
            if msg == "reload":
                session.load()
                project.read = stamp(session.path)
                project.fit()
                await self.show()
            else:
                async with self.sending:
                    await super().reader(websocket, data)
                session.view.clear_selection()
                session.history, session.cursor = [], 0
                session._current = session._saved = session.snapshot()
        else:
            async with self.sending:
                await super().reader(websocket, data)

    def mouse(self, session: ChipSession, msg: str, js: dict[str, Any]) -> None:
        """KLayout's tools get the mouse; picking and carrying respect locked cells."""
        action, event = MOUSE[msg]
        send = getattr(session.view, event)
        if js["b"] & PAN_BUTTONS:
            self.mouse_event(send, js)
            return
        if session.mode == "select":
            if action == "press":
                session.pick(js["x"], js["y"])
            return
        if session.mode in ("text", "instance"):
            if action == "press":
                session.add_at(js["x"], js["y"])
            return
        if session.mode == "move" and not session.carrying(js["x"], js["y"], action):
            return
        self.mouse_event(send, js)
        if action != "press":
            session.after_input()

    async def mark(self, boxes: list[list[float]]) -> None:
        """The engine's findings (nm) as KLayout markers, drawn and shown by kweb."""
        self.project.marks = [[float(v) for v in box] for box in boxes]
        self.db = rdb.ReportDatabase("drc")
        category = self.db.create_category("drc").rdb_id()
        cell = self.db.create_cell("chip").rdb_id()
        self.rdb_items = {}
        for index, box in enumerate(self.project.marks):
            item = self.db.create_item(cell, category)
            item.add_value(rdb.RdbItemValue(db.DBox(*(v / 1000 for v in box))))
            self.rdb_items[index] = item
        for editor in self.project.editors:
            editor.marker_group.clear()
        await self.draw_items(dict.fromkeys(self.rdb_items, True))


class AgentSide:
    """What agent.py's tools work on: the person's chip, changes marked as the agent's."""

    def __init__(self, project: Project) -> None:
        self.project = project

    @property
    def edit(self) -> ChipSession:
        if self.project.session is None:  # no page has opened it yet: the project names its chip
            told = json.loads((self.project.root / "rocket.json").read_text())
            self.project.open(told["gds"])
        assert self.project.session
        return self.project.session

    def log(self, tool: str, **arguments: object) -> None:
        """Keep the calls of an agent run."""
        chips.WORK.mkdir(exist_ok=True)
        with (chips.WORK / "agent-log.jsonl").open("a") as handle:
            handle.write(json.dumps({"at": round(time.time(), 1), "tool": tool, "args": arguments}) + "\n")

    def note(self, text: str) -> None:
        self.project.later({"msg": "agent", "text": text})

    def check_report(self) -> dict[str, object]:
        found = rules.check(self.edit.layout, self.edit.top)
        return {
            "rules_checked": rules.LABEL,
            "errors": len(found),
            "violations": [v.as_dict() for v in found[:20]],
        }

    def show(self, box: tuple[float, float, float, float], margin: float) -> None:
        left, bottom, right, top = box
        grow = max(margin, (right - left) * 0.5, (top - bottom) * 0.5)
        self.edit.zoom_to((left - grow, bottom - grow, right + grow, top + grow))

    def show_check(self) -> None:
        found = rules.check(self.edit.layout, self.edit.top)
        if found:
            self.show(found[0].box, 1.5)
        self.note(f"quick check: {len(found)} errors ({rules.LABEL})")

    def after_agent_step(self, step: demo.Step) -> dict[str, object]:
        """Make the change visible on the person's screen and report on it."""
        if step.box:
            view = self.edit.view.box()
            left, bottom, right, top = step.box
            visible = view.contains(db.DPoint(left, bottom)) and view.contains(db.DPoint(right, top))
            if not (visible and max(right - left, top - bottom) > view.width() / 60):
                self.show(step.box, 2.0)
        self.note(step.text)
        return {"done": step.text, "changed_area_um": step.as_dict()["box"], "check": self.check_report()}

    def status(self) -> dict[str, object]:
        session = self.edit
        window = tuple(round(v, 2) for v in session.view_box())
        size = session.top.dbbox()
        return {
            "chip": session.path.name,
            "chip_size_um": [round(size.width(), 2), round(size.height(), 2)],
            "on_screen_um": list(window),
            "selected_by_the_person": session.look(window)["selected_by_the_person"],  # type: ignore[arg-type]
            "recent_changes": [
                f"{step.actor}: {step.text} at {step.as_dict()['box']}"
                for step in session.history[: session.cursor][-5:]
            ],
            "check": self.check_report(),
        }

    async def drc(self) -> dict[str, object]:
        """rocket-engine's DRC of the drawing as it is now, saved or not."""
        root = engine_root(os.environ)
        python = root / ".venv/bin/python"
        if not python.is_file():
            return {"verdict": "ERROR", "findings": [], "log": f"rocket-engine is not set up in {root}"}
        session = self.edit
        env = {k: v for k, v in os.environ.items() if k not in ("DISPLAY", "WAYLAND_DISPLAY")}
        with tempfile.TemporaryDirectory(prefix="rocket-drc-") as folder:
            target = Path(folder) / session.path.name  # a copy: the person's file stays as they saved it
            session.layout.write(str(target))
            run = await asyncio.create_subprocess_exec(
                str(python), str(ENGINE_BRIDGE),
                env=env | {"ROCKET_ENGINE": str(root), "PYTHONDONTWRITEBYTECODE": "1"},
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            )
            request = {"id": 1, "op": "drc", "target": str(target), "options": {}}
            out, errors = await run.communicate((json.dumps(request) + "\n").encode())
        lines = out.splitlines()
        if not lines:
            return {"verdict": "ERROR", "findings": [], "log": errors.decode(errors="replace")[-2000:]}
        result = json.loads(lines[-1])
        if result["verdict"] in ("PASS", "FAIL"):
            boxes = [box for finding in result["findings"] for box in finding["boxes"]]
            editor = next(iter(self.project.editors), None)
            if editor:
                editor.layout_view = self.edit.view
                await editor.mark(boxes)
            else:
                self.project.marks = boxes
        await self.project.say({"msg": "agent", "text": f"DRC: {result['verdict']}"})
        return {"verdict": result["verdict"], "findings": result["findings"][:20],
                "log": result["log"][-2000:] if result["verdict"] == "ERROR" else ""}


class LocalOnly:
    """The agent's HTTP door: no other host (DNS rebinding) and no web page but this server's own."""

    def __init__(self, app: ASGIApp, port: int, pages: list[int] | None = None) -> None:
        self.app = app
        self.hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        # the app's own pages, which may read the result files and nothing else over HTTP
        self.pages = {f"{h}:{p}" for h in ("127.0.0.1", "localhost") for p in pages or []}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http":
            headers = dict(scope["headers"])
            origin = headers.get(b"origin")
            if headers.get(b"host", b"").decode("latin-1") not in self.hosts or (
                origin is not None
                and origin.decode("latin-1").removeprefix("http://") not in self.hosts
                and not (scope["method"] == "GET" and scope["path"] == "/api/results"
                         and origin.decode("latin-1").removeprefix("http://") in self.pages)
            ):
                await JSONResponse({"error": "local use only"}, 403)(scope, receive, send)
                return
        await self.app(scope, receive, send)


def build_app(root: Path, port: int, pages: list[int]) -> ASGIApp:
    shared = Project(root)

    class Endpoint(Editor, root=shared.root, editable=True):
        project = shared
        # the app's pages (and a client of this port itself); no other web page may edit
        origins = {f"http://{host}:{p}" for host in ("127.0.0.1", "localhost") for p in (port, *pages)}

    mcp = agent.build(AgentSide(shared))

    @contextlib.asynccontextmanager
    async def lifespan(app: Starlette) -> AsyncIterator[None]:
        async with mcp.session_manager.run():
            yield

    named = next(shared.root.glob("*.kicad_pro"), shared.root).stem  # as the app names the project

    async def info(request: Request) -> JSONResponse:
        """Which project this is, and what is only on screen: nothing closes or approves over it."""
        session = shared.session
        dirty = session is not None and session.dirty and shared.read is not None
        unsaved = [str(shared.read[0])] if dirty else []
        return JSONResponse({"project": named, "unsaved": unsaved, "checking": False})

    def drawn() -> tuple[ChipSession, str]:
        """The drawing on screen, saved or not, and a name for exactly these shapes."""
        session = AgentSide(shared).edit
        if shared.read and not session.dirty and stamp(shared.read[0]) != shared.read:  # a build replaced it
            shared.open(str(shared.read[0]))
            session = AgentSide(shared).edit
        options = db.SaveLayoutOptions()  # every cell, and no time stamps: the same drawing, the same name
        options.format = "GDS2"
        options.gds2_write_timestamps = False
        return session, hashlib.sha1(session.layout.write_bytes(options)).hexdigest()[:10]

    async def revision(request: Request) -> JSONResponse:
        try:
            name = drawn()[1]
        except (OSError, ValueError, KeyError, demo.EditError):  # no layout built yet
            name = None
        return JSONResponse({"revision": name, "root": str(shared.root)})

    async def snapshot(request: Request) -> JSONResponse:
        """A copy of the drawing for the checks, outside the project; the caller deletes the folder."""
        try:
            session, name = drawn()
        except (OSError, ValueError, KeyError, demo.EditError):
            return JSONResponse({"error": "there is no layout yet"})
        folder = Path(tempfile.mkdtemp(prefix="rocket-check-"))
        target = folder / session.path.name
        session.layout.write(str(target))
        return JSONResponse({"file": str(target), "folder": str(folder), "root": str(shared.root),
                             "stem": session.path.stem, "revision": name})

    tools = mcp.streamable_http_app()  # serves POST /mcp
    async def results(request: Request) -> JSONResponse:
        """The build's own result files, each marked if it no longer belongs to the files here."""
        found = {"project": named, **build_results(shared.root)}
        origin = request.headers.get("origin")
        return JSONResponse(found, headers={"access-control-allow-origin": origin} if origin else {})

    routes = [WebSocketRoute("/ws", Endpoint), Route("/api/results", results), Route("/api/info", info),
              Route("/api/revision", revision), Route("/api/snapshot", snapshot), Mount("/", tools)]
    app = Starlette(routes=routes, lifespan=lifespan)
    return LocalOnly(app, port, pages)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--page", type=int, action="append", default=[], help="port of the app's pages")
    args = parser.parse_args()
    app = build_app(args.root, args.port, args.page)
    print(f"ready: ws://127.0.0.1:{args.port}/ws", flush=True)
    print(f"agent tools (MCP): http://127.0.0.1:{args.port}/mcp", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
