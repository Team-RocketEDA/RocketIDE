# SPDX-License-Identifier: GPL-3.0-or-later
"""KLayout's drawing area for the app's layout editor: pictures out, input in.

The server is kweb's (kweb/src/kweb/layout_server.py): its endpoint streams the
view and handles layers, modes, rulers, mouse, wheel and markers. Added here is
one editing session (undo, redo, save) that every connection shares. No page and
no buttons: the editor's shell sends named messages. It serves 127.0.0.1 only and
opens only .gds files inside --root.

    python viewport.py --root FOLDER [--port 8274] [--page APP_PORT]
"""

from __future__ import annotations

import argparse
import contextlib
import json
import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent / "kweb/src"))

import klayout.db as db
import klayout.rdb as rdb
import uvicorn
from kweb.layout_server import LayoutViewServerEndpoint
from starlette.applications import Starlette
from starlette.routing import WebSocketRoute
from starlette.websockets import WebSocket

import chips
import session as demo

MODES = ("select", "move", "box", "polygon", "path", "ruler", "partial")
DEFAULT_PORT = 8274
CANVAS = "#001023"  # KiCad's board canvas, so the drawing area looks like the shell's
MOUSE = {
    "mouse_pressed": ("press", "send_mouse_press_event"),
    "mouse_released": ("release", "send_mouse_release_event"),
    "mouse_dblclick": ("double", "send_mouse_double_clicked_event"),
}
QUIET = ("mouse_move", "mouse_enter", "mouse_leave")  # change nothing to report
PAN_BUTTONS = 2 | 4  # right and middle drags go straight to KLayout


class ChipSession(demo.Session):
    """The demo's session with every KLayout tool and no checks of its own."""

    def load(self) -> None:
        super().load()
        self.view.set_config("background-color", CANVAS)
        for (name, _), node in self.layer_nodes():
            node.name = name  # what kweb's layer list calls it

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


class Project:
    """What every connection to one project folder shares: the open chip."""

    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self.session: ChipSession | None = None
        self.read: tuple[Path, int] | None = None  # the open file and when it was written
        self.size: tuple[int, int] | None = None
        self.marks: list[list[float]] = []
        self.editors: set[Editor] = set()

    def gds(self, name: object, must_exist: bool) -> Path:
        path = (self.root / str(name)).resolve()
        if not path.is_relative_to(self.root) or path.suffix.lower() != ".gds":
            raise demo.EditError("only .gds files of this project")
        if must_exist and not path.is_file():
            raise demo.EditError(f"no such file: {name}")
        return path

    def open(self, name: object) -> None:
        path = self.gds(name, must_exist=True)
        # The same file again keeps the unsaved edits and the history, unless it changed on disk.
        stamp = (path, path.stat().st_mtime_ns)
        if self.session is None or stamp != self.read:
            chip = chips.Chip("edit", path.stem, path.name, "", editable=True)
            self.session = ChipSession(chip, path)
            self.marks = []
            self.read = stamp
        self.fit()

    def fit(self) -> None:
        if self.session and self.size:
            self.session.view.resize(*self.size)
            self.session.view.zoom_fit()


class Editor(LayoutViewServerEndpoint, root=Path("."), editable=True):
    """kweb's endpoint on the project's editing session."""

    project: Project

    async def connection(self, websocket: WebSocket, path: str | None = None) -> None:
        self.socket, self.ack = websocket, 0
        self.project.editors.add(self)
        if self.project.session:
            await self.show()
            await self.publish()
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
            "layers": [{k: v for k, v in layer.items() if k != "img"} for layer in self.layer_dump()],
            "selection": session.selection(),
            "markers": self.project.marks,
            "ack": self.ack,
        }

    async def publish(self) -> None:
        for editor in list(self.project.editors):
            with contextlib.suppress(RuntimeError):  # one that is just leaving
                await editor.tell(editor.socket, editor.state())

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
                await self.publish()

    async def toast(self, text: str) -> None:
        await self.tell(self.socket, {"msg": "toast", "text": text})

    async def edit(self, websocket: WebSocket, data: str, js: dict[str, Any]) -> None:
        """Our messages; kweb's reader does the rest."""
        msg = js["msg"]
        project, session = self.project, self.project.session
        if msg == "open":
            project.open(js["file"])
            self.marker_group.clear()
            for editor in list(project.editors):
                await editor.show()
            return
        if msg == "resize":
            project.size = (max(200, min(3840, int(js["width"]))), max(150, min(2160, int(js["height"]))))
            if session:
                session.view.resize(*project.size)
            return
        if session is None:
            return
        self.layout_view = view = session.view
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
        elif msg == "save":
            if js.get("file"):
                session.path = project.gds(js["file"], must_exist=False)
            saved = session.save()
            project.read = (saved, saved.stat().st_mtime_ns)
            await self.toast(f"Saved {saved.name}")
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


def build_app(root: Path, port: int, pages: list[int]) -> Starlette:
    shared = Project(root)

    class Endpoint(Editor, root=shared.root, editable=True):
        project = shared
        # the app's pages (and a client of this port itself); no other web page may edit
        origins = {f"http://{host}:{p}" for host in ("127.0.0.1", "localhost") for p in (port, *pages)}

    return Starlette(routes=[WebSocketRoute("/ws", Endpoint)])


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--page", type=int, action="append", default=[], help="port of the app's pages")
    args = parser.parse_args()
    app = build_app(args.root, args.port, args.page)
    print(f"ready: ws://127.0.0.1:{args.port}/ws", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
