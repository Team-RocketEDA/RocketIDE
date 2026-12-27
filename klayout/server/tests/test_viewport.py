# SPDX-License-Identifier: GPL-3.0-or-later
"""The KLayout viewport behind its contract, on the waveform generator.

    uv run --project klayout/server python klayout/server/tests/test_viewport.py
"""

from __future__ import annotations

import asyncio
import json
import os
import shutil
import socket as socket_module
import statistics
import subprocess
import sys
import tempfile
import time
import unittest
from collections import Counter
from pathlib import Path

import klayout.db as db
import websockets

HERE = Path(__file__).resolve().parent
GDS = Path(os.environ.get("ROCKET_TEST_GDS", HERE.parent / "work/waveform_gen.gds"))
PORT = int(os.environ.get("S1_TEST_PORT", "8377"))


def shapes(path: Path) -> Counter[tuple[str, str]]:
    layout = db.Layout()
    layout.read(str(path))
    found: Counter[tuple[str, str]] = Counter()
    for cell in layout.each_cell():
        for index in layout.layer_indexes():
            for shape in cell.shapes(index).each():
                found[(f"{cell.name} {layout.get_info(index)}", str(shape))] += 1
        for inst in cell.each_inst():
            found[(cell.name, f"{inst.cell.name} {inst.trans}")] += 1
    return found


class Viewport:
    def __init__(self, socket) -> None:
        self.socket = socket
        self.state: dict = {}
        self.loaded: dict = {}
        self.frame = b""
        self.seq = 0

    async def send(self, **message: object) -> None:
        """Send and wait for the state and picture that answer it."""
        self.seq += 1
        await self.socket.send(json.dumps(message | {"seq": self.seq}))
        answered = False
        while True:
            try:
                data = await asyncio.wait_for(self.socket.recv(), 0.4 if answered else 20)
            except TimeoutError:
                if not answered:
                    raise
                return
            if isinstance(data, bytes):
                self.frame = data
                if answered:
                    return
            else:
                reply = json.loads(data)
                if reply["msg"] == "loaded":
                    self.loaded = reply
                if reply["msg"] == "empty" and reply["ack"] >= self.seq:
                    return  # no chip open yet: no picture either
                if reply["msg"] == "state":
                    self.state = reply
                    answered = reply["ack"] >= self.seq

    async def command(self, msg: str, **more: object) -> None:
        await self.send(msg=msg, **more)

    def layers(self) -> dict[str, dict]:
        return {layer["name"]: layer for layer in self.state["layers"] if layer["name"]}

    async def click(self, x_um: float, y_um: float) -> None:
        left, bottom, right, top = self.state["box"]
        width, height = self.state["size"]
        x, y = (x_um - left) / (right - left) * width, (top - y_um) / (top - bottom) * height
        await self.send(msg="mouse_move", x=x, y=y, b=0, k=0)
        await self.send(msg="mouse_pressed", x=x, y=y, b=1, k=0)
        await self.send(msg="mouse_released", x=x, y=y, b=0, k=0)


class ViewportTest(unittest.IsolatedAsyncioTestCase):
    def test_the_endpoint_is_kwebs(self) -> None:
        sys.path.insert(0, str(HERE.parent))
        import viewport
        from kweb.layout_server import LayoutViewServerEndpoint

        app = viewport.build_app(Path(tempfile.gettempdir()), PORT, [])
        (route,) = app.routes
        self.assertTrue(issubclass(route.endpoint, LayoutViewServerEndpoint), route.endpoint)

    async def test_contract_on_the_waveform_generator(self) -> None:
        root = Path(tempfile.mkdtemp(prefix="s1-viewport-"))
        shutil.copyfile(GDS, root / "chip.gds")
        server = subprocess.Popen(
            [sys.executable, str(HERE.parent / "viewport.py"), "--root", str(root), "--port", str(PORT)],
            stdout=subprocess.PIPE, text=True,
        )
        try:
            assert server.stdout
            self.assertIn("ready", server.stdout.readline())
            for _ in range(100):  # the line comes just before the port opens
                with socket_module.socket() as probe:
                    if probe.connect_ex(("127.0.0.1", PORT)) == 0:
                        break
                await asyncio.sleep(0.05)
            origin = f"http://127.0.0.1:{PORT}"
            async with websockets.connect(f"ws://127.0.0.1:{PORT}/ws", origin=origin, max_size=None) as socket:
                view = Viewport(socket)
                await view.command("resize", width=1400, height=800)
                await view.command("open", file="chip.gds")
                # kweb's own greeting: its modes, rulers and cell hierarchy
                self.assertIn("ruler", view.loaded["modes"])
                self.assertTrue(view.loaded["hierarchy"][0]["children"])
                self.assertEqual(view.state["file"], "chip.gds")
                self.assertTrue(view.frame.startswith(b"\x89PNG"))
                self.assertIn("met1", view.layers())
                met1_id = view.layers()["met1"]["id"]
                before_hide = view.frame

                await view.command("layer-v", id=met1_id, value=False)
                self.assertFalse(view.layers()["met1"]["v"])
                self.assertNotEqual(view.frame, before_hide)
                await view.command("layer-v", id=met1_id, value=True)

                # select a top-level wire, move it, undo, redo, save
                layout = db.Layout()
                layout.read(str(root / "chip.gds"))
                met1 = layout.find_layer(68, 20)
                wire = max((s for s in layout.top_cell().shapes(met1).each() if not s.is_text()),
                           key=lambda s: s.bbox().area())
                parts = db.Region(wire.polygon).decompose_trapezoids()  # keep it alive while read
                inside = next(parts.each()).bbox().center()
                x, y = inside.x * layout.dbu, inside.y * layout.dbu
                await view.command("goto", box=[x - 3, y - 2, x + 3, y + 2])
                await view.command("mode_select", mode="select")
                await view.click(x, y)
                self.assertEqual([s["layer"] for s in view.state["selection"]], ["met1"])
                await view.command("mode_select", mode="move")
                await view.click(x, y)
                await view.click(x + 0.5, y + 0.3)
                self.assertTrue(view.state["dirty"], view.state["history"])
                await view.command("undo")
                self.assertFalse(view.state["dirty"])
                await view.command("redo")
                self.assertTrue(view.state["dirty"])
                await view.command("save", file="moved.gds")
                gone = shapes(root / "chip.gds") - shapes(root / "moved.gds")
                new = shapes(root / "moved.gds") - shapes(root / "chip.gds")
                self.assertEqual((sum(gone.values()), sum(new.values())), (1, 1), (gone, new))

                await view.command("mode_select", mode="ruler")
                plain = view.frame
                await view.click(x - 1, y - 1)
                await view.click(x + 1, y + 1)
                self.assertNotEqual(view.frame, plain)  # a ruler is drawn
                self.assertEqual(view.state["mode"], "ruler")
                await view.command("clear-annotations")

                # KLayout itself draws the markers and shows them
                await view.command("zoom-f")
                whole, plain = view.state["box"], view.frame
                await view.command("markers", boxes=[[0, 0, 1000, 1000]])
                self.assertEqual(view.state["markers"], [[0, 0, 1000, 1000]])
                self.assertLess(view.state["box"][2] - view.state["box"][0], whole[2] - whole[0])
                marked = view.frame
                await view.command("markers", boxes=[])
                self.assertNotEqual(view.frame, marked)
                await view.command("open", file="../../etc/passwd")
                self.assertEqual(view.state["file"], "moved.gds")  # refused: nothing changes

                # a file replaced on disk is read again, not shown from memory with its old edits
                await view.command("undo")
                self.assertTrue(view.state["dirty"])
                shutil.copyfile(root / "chip.gds", root / "moved.gds")
                await view.command("open", file="moved.gds")
                self.assertFalse(view.state["dirty"])

                await view.command("zoom-f")
                times = []
                wheel = {"msg": "wheel", "x": 700, "y": 400, "dx": 0, "dy": -120, "b": 0, "k": 0}
                drag = [(700, 400), (900, 550), (500, 250)]
                steps: list[list[dict]] = [[wheel]] * 5
                steps += [[{"msg": "mouse_pressed", "x": 700, "y": 400, "b": 4, "k": 0},
                           {"msg": "mouse_move", "x": x1, "y": y1, "b": 4, "k": 0},
                           {"msg": "mouse_released", "x": x1, "y": y1, "b": 4, "k": 0}] for x1, y1 in drag[1:]]
                for step in steps:
                    start = time.monotonic()
                    old, view.frame, box = view.frame, b"", view.state["box"]
                    view.seq += 1
                    for message in step:
                        await socket.send(json.dumps(message | {"seq": view.seq}))
                    acked = 0
                    while not (acked >= len(step) and view.frame and view.frame != old):
                        data = await asyncio.wait_for(socket.recv(), 20)
                        if isinstance(data, bytes):
                            view.frame = data
                        elif (reply := json.loads(data)).get("ack") == view.seq:
                            acked += 1
                            view.state = reply
                    times.append(time.monotonic() - start)
                    self.assertNotEqual(view.state["box"], box, step)
                print(f"\nzoom/pan step: median {statistics.median(times) * 1000:.0f} ms,"
                      f" worst {max(times) * 1000:.0f} ms at 1400x800", flush=True)
                self.assertLess(statistics.median(times), 0.2)
            with self.assertRaises(websockets.InvalidStatus):
                await websockets.connect(f"ws://127.0.0.1:{PORT}/ws", origin="http://evil.example")
        finally:
            server.terminate()
            server.wait()
            shutil.rmtree(root)


if __name__ == "__main__":
    unittest.main()
