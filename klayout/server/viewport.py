# SPDX-License-Identifier: GPL-3.0-or-later
"""KLayout's drawing area for the app's layout editor: pictures out, input in.

No page and no buttons of its own: KiCad's shell sends named commands.
It reuses the demo's Session (KLayout's LayoutView) and Hub (input and frames),
serves 127.0.0.1 only and opens only .gds files inside --root.

    python server.py --root FOLDER [--port 8274] [--page APP_PORT]
"""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
from collections.abc import AsyncIterator
from pathlib import Path

import uvicorn
from starlette.applications import Starlette
from starlette.routing import WebSocketRoute
from starlette.websockets import WebSocket, WebSocketDisconnect

import chips
import session as demo
from hub import Client, Hub

KEY = "edit"  # one open chip per server
MODES = ("select", "move", "box", "polygon", "path", "ruler", "partial")
DEFAULT_PORT = 8274
CANVAS = "#001023"  # KiCad's board canvas, so the drawing area looks like the shell's


class ChipSession(demo.Session):
    """The demo's session with every KLayout tool and no checks of its own."""

    def load(self) -> None:
        super().load()
        self.view.set_config("background-color", CANVAS)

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

    def layers(self) -> list[dict[str, object]]:
        return [
            {"name": name, "layer": node.source_layer, "datatype": node.source_datatype,
             "visible": node.visible, "colour": f"#{node.fill_color & 0xFFFFFF:06x}",
             "active": name == self.layer}
            for (name, _), node in self.layer_nodes()
        ]

    def set_look(self, name: str, visible: object, colour: object, opacity: object) -> None:
        for (found, base), node in self.layer_nodes():
            if found != name:
                continue
            if visible is not None:
                node.visible = bool(visible)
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


class Viewport(Hub):
    def __init__(self, root: Path) -> None:
        super().__init__(sessions={})
        self.root = root.resolve()
        self.marks: list[list[float]] = []
        self.size: tuple[int, int] | None = None
        self.read: tuple[Path, int] | None = None  # the open file and when it was written

    def _gds(self, name: object, must_exist: bool) -> Path:
        path = (self.root / str(name)).resolve()
        if not path.is_relative_to(self.root) or path.suffix.lower() != ".gds":
            raise demo.EditError("only .gds files of this project")
        if must_exist and not path.is_file():
            raise demo.EditError(f"no such file: {name}")
        return path

    def open(self, name: object) -> None:
        path = self._gds(name, must_exist=True)
        # The same file again keeps the unsaved edits and the history, unless it changed on disk.
        stamp = (path, path.stat().st_mtime_ns)
        if KEY not in self.sessions or stamp != self.read:
            chip = chips.Chip(KEY, path.stem, path.name, "", editable=True)
            self.sessions[KEY] = ChipSession(chip, path)
            self.marks = []
            self.read = stamp
        self._fit()
        self.watch()

    def _fit(self) -> None:
        if self.size and KEY in self.sessions:
            self.sessions[KEY].view.resize(*self.size)
            self.sessions[KEY].view.zoom_fit()

    def state(self, key: str) -> dict[str, object]:
        session: ChipSession = self.sessions[key]  # type: ignore[assignment]
        view = session.view
        return {
            "type": "state",
            "file": str(session.path.relative_to(self.root)),
            "box": list(session.view_box()),
            "size": [view.viewport_width(), view.viewport_height()],
            "mode": session.mode,
            "dirty": session.dirty,
            "history": [step.as_dict() for step in session.history[: session.cursor]],
            "layers": session.layers(),
            "selection": session.selection(),
            "markers": self.marks,
        }

    def tell(self, client: Client, message: dict[str, object]) -> None:
        client.outbox.put_nowait(json.dumps(message))
        client.wake.set()

    def handle(self, client: Client, message: dict[str, object]) -> None:
        if message.get("type") == "resize":
            self.size = (max(200, min(3840, int(message["w"]))), max(150, min(2160, int(message["h"]))))  # type: ignore[call-overload]
        opening = message.get("type") == "cmd" and message.get("name") == "open"
        if KEY in self.sessions and not opening:
            super().handle(client, message)
            return
        try:
            if opening:
                self.open(message.get("arg"))
        except (demo.EditError, RuntimeError) as error:
            self.tell(client, {"type": "toast", "text": str(error)})
        finally:
            client.ack = int(message.get("seq", client.ack))  # type: ignore[call-overload]
            if KEY in self.sessions:
                self.publish(KEY)
            else:
                self.tell(client, {"type": "empty", "ack": client.ack})

    def _command(self, key: str, session: demo.Session, name: str, arg: object) -> None:
        assert isinstance(session, ChipSession)
        view = session.view
        if name in MODES:
            session.set_mode(name)
        elif name == "zoomFit":
            view.zoom_fit()
        elif name == "zoomIn":
            view.zoom_in()
        elif name == "zoomOut":
            view.zoom_out()
        elif name == "setLayer":
            look = dict(arg)  # type: ignore[call-overload]
            session.set_look(str(look["name"]), look.get("visible"), look.get("colour"), look.get("opacity"))
        elif name == "activeLayer":
            session.set_layer(str(arg))
        elif name == "markers":
            self.marks = [[float(v) for v in box] for box in arg]  # type: ignore[union-attr]
        elif name == "save":
            if arg:
                session.path = self._gds(arg, must_exist=False)
            saved = session.save()
            self.read = (saved, saved.stat().st_mtime_ns)
            self.toast(key, f"Saved {saved.name}")
        else:
            super()._command(key, session, name, arg)


def build_app(hub: Viewport, port: int, pages: list[int]) -> Starlette:
    # the app's pages (and a client of this port itself); no other web page may edit
    origins = {f"http://{host}:{p}" for host in ("127.0.0.1", "localhost") for p in (port, *pages)}

    async def socket_endpoint(websocket: WebSocket) -> None:
        if websocket.headers.get("origin") not in origins:
            await websocket.close(1008)
            return
        await websocket.accept()
        client = Client(KEY)

        async def send() -> None:
            while True:
                await client.wake.wait()
                client.wake.clear()
                while not client.outbox.empty():
                    await websocket.send_text(client.outbox.get_nowait())
                frame, client.frame = client.frame, None
                if frame:
                    await websocket.send_bytes(frame)

        sender = asyncio.create_task(send())
        hub.clients.add(client)
        if KEY in hub.sessions:
            hub.publish(KEY)
        try:
            while True:
                hub.handle(client, json.loads(await websocket.receive_text()))
        except WebSocketDisconnect:
            pass
        finally:
            hub.leave(client)
            sender.cancel()

    @contextlib.asynccontextmanager
    async def lifespan(app: Starlette) -> AsyncIterator[None]:
        renderer = asyncio.create_task(hub.render_forever())
        try:
            yield
        finally:
            renderer.cancel()

    return Starlette(routes=[WebSocketRoute("/ws", socket_endpoint)], lifespan=lifespan)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--page", type=int, action="append", default=[], help="port of the app's pages")
    args = parser.parse_args()
    app = build_app(Viewport(args.root), args.port, args.page)
    print(f"ready: ws://127.0.0.1:{args.port}/ws", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
