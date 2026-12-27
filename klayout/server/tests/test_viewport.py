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
import urllib.request
from collections import Counter
from pathlib import Path

import klayout.db as db
import websockets

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import viewport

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
    def test_an_outside_change_loses_neither_side(self) -> None:
        import viewport

        root = Path(tempfile.mkdtemp(prefix="s1-outside-"))
        self.addCleanup(shutil.rmtree, root, True)
        shutil.copyfile(GDS, root / "chip.gds")
        project = viewport.Project(root)
        self.assertIsNone(project.open("chip.gds"))
        project.session.add_box("met1", 0, 0, 1, 1, "you")
        layout = db.Layout()
        layout.read(str(root / "chip.gds"))
        layout.create_cell("made_outside")
        layout.write(str(root / "chip.gds"))
        written = (root / "chip.gds").read_bytes()
        warning = project.open("chip.gds")  # a page opens again at every reconnect
        self.assertIn("changed on disk", warning or "")
        self.assertTrue(project.session.dirty)
        with self.assertRaisesRegex(viewport.demo.EditError, "changed on disk"):
            project.save()
        self.assertEqual((root / "chip.gds").read_bytes(), written)
        project.save("copy.gds")  # the edits can still be kept
        self.assertTrue((root / "copy.gds").is_file())

    def test_a_changed_file_is_reloaded_where_the_person_is(self) -> None:
        import viewport

        root = Path(tempfile.mkdtemp(prefix="s1-reload-"))
        self.addCleanup(shutil.rmtree, root, True)
        shutil.copyfile(GDS, root / "chip.gds")
        project = viewport.Project(root)
        project.open("chip.gds")
        session = project.session
        session.zoom_to((0.0, 0.0, 30.0, 20.0))
        dict((name, node) for (name, _), node in session.layer_nodes())["li1"].visible = False
        before = str(session.view.box())

        def build(name: str) -> None:
            layout = db.Layout()
            layout.read(str(root / "chip.gds"))
            top = layout.top_cell()
            cell = layout.create_cell(name)
            cell.shapes(layout.layer(68, 20)).insert(db.Box(0, 0, 1000, 1000))
            top.insert(db.CellInstArray(cell.cell_index(), db.Trans()))
            layout.write(str(root / "chip.gds"))

        self.assertIsNone(project.refresh())  # nothing changed
        build("by_a_script")
        self.assertIn("reloaded", project.refresh() or "")
        self.assertIsNotNone(session.layout.cell("by_a_script"))
        self.assertEqual(str(session.view.box()), before)  # same zoom
        shown = {name: node.visible for (name, _), node in session.layer_nodes()}
        self.assertFalse(shown["li1"])
        self.assertTrue(shown["met1"])
        self.assertFalse(session.dirty)

        session.add_box("met1", 2, 2, 3, 3, "you")
        project.save()
        self.assertIsNone(project.refresh())  # our own save says nothing
        session.add_box("met1", 4, 4, 5, 5, "you")
        build("while_editing")
        self.assertIn("unsaved edits are kept", project.refresh() or "")
        self.assertTrue(session.dirty)
        self.assertIsNone(session.layout.cell("while_editing"))

    def test_a_new_layout_appears_whatever_its_cell_and_size(self) -> None:
        import viewport

        root = Path(tempfile.mkdtemp(prefix="s1-new-"))
        self.addCleanup(shutil.rmtree, root, True)
        project = viewport.Project(root)

        def build(top: str, um: int) -> None:
            layout = db.Layout()
            layout.create_cell(top).shapes(layout.layer(68, 20)).insert(db.Box(0, 0, um * 1000, um * 1000))
            layout.write(str(root / "chip.gds"))

        with self.assertRaises(Exception):
            project.open("chip.gds")  # nothing built yet
        build("first", 10)
        self.assertIn("chip.gds", project.refresh() or "")
        self.assertEqual(project.session.top.name, "first")
        build("second", 500)
        self.assertIn("reloaded", project.refresh() or "")
        self.assertEqual(project.session.top.name, "second")
        box = project.session.view.box()
        self.assertTrue(box.left <= 0 and box.right >= 500 and box.top >= 500, str(box))  # all of it shown

    def test_old_results_are_never_shown_as_current(self) -> None:
        import hashlib

        import viewport

        root = Path(tempfile.mkdtemp(prefix="s1-results-"))
        self.addCleanup(shutil.rmtree, root, True)
        for folder in ("source", "source/bench", "netlist", "out", "layout"):
            (root / folder).mkdir()
        files = {"source/a.v": "module a;", "source/bench/tb.v": "module tb;", "netlist/chip.pnl.v": "net", "layout/chip.gds": "gds"}
        for name, text in files.items():
            (root / name).write_text(text)
        sha = {name: hashlib.sha256(text.encode()).hexdigest() for name, text in files.items()}
        source = {name: sha[name] for name in ("source/a.v", "source/bench/tb.v")}
        (root / "rocket.json").write_text('{"gds": "layout/chip.gds"}')
        (root / "out/stages.json").write_text('{"run": "r1", "stages": [{"name": "testbench", "state": "PASS"}]}')
        (root / "netlist/chip.built.json").write_text(json.dumps({"run": "r1", "inputs": source}))
        inputs = source | {"gds": sha["layout/chip.gds"], "netlist": sha["netlist/chip.pnl.v"]}
        (root / "out/check.json").write_text(json.dumps([{"check": "drc", "verdict": "PASS", "inputs": inputs}]))
        now = viewport.build_results(root)
        self.assertEqual(now["stages"][0]["state"], "PASS")
        self.assertNotIn("outdated", now["checks"][0])
        (root / "layout/chip.gds").write_text("edited")
        self.assertTrue(viewport.build_results(root)["checks"][0]["outdated"])
        (root / "layout/chip.gds").write_text("gds")
        (root / "source/a.v").write_text("module a2;")
        later = viewport.build_results(root)
        self.assertEqual(later["stages"][0]["state"], "outdated")
        self.assertTrue(later["checks"][0]["outdated"])

    def test_drc_looks_for_the_engine_in_the_repository(self) -> None:
        import viewport

        self.assertEqual(viewport.engine_root({}), HERE.parents[2] / "engine")
        self.assertEqual(viewport.engine_root({"ROCKET_ENGINE": "/elsewhere"}), Path("/elsewhere"))

    def test_the_endpoint_is_kwebs(self) -> None:
        from kweb.layout_server import LayoutViewServerEndpoint

        app = viewport.build_app(Path(tempfile.gettempdir()), PORT, [])
        route = app.app.routes[0]
        self.assertTrue(issubclass(route.endpoint, LayoutViewServerEndpoint), route.endpoint)

    def test_the_quick_png_holds_klayouts_pixels(self) -> None:
        import klayout.lay as lay
        from kweb.layout_server import quick_png

        view = lay.LayoutView(False)
        view.load_layout(str(GDS))
        view.add_missing_layers()
        view.max_hier()
        view.resize(301, 200)  # an odd width: rows are packed by hand
        view.zoom_fit()
        pixels = view.get_screenshot_pixels()
        ours = lay.PixelBuffer.from_png_data(quick_png(pixels))
        self.assertEqual((ours.width(), ours.height()), (301, 200))
        for x in range(0, 301, 7):
            for y in range(0, 200, 7):
                self.assertEqual(ours.pixel(x, y) & 0xFFFFFF, pixels.pixel(x, y) & 0xFFFFFF, (x, y))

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
                view.frame = b""  # a page that cleared its canvas asks again at the same size
                await view.command("resize", width=1400, height=800)
                self.assertTrue(view.frame.startswith(b"\x89PNG"), "no picture at an unchanged size")
                self.assertIn("met1", view.layers())
                if viewport.LYP.is_file():  # the process's own colours and fill patterns
                    met1_look = view.layers()["met1"]
                    self.assertEqual(met1_look["c"] & 0xFFFFFF, 0x0000FF)
                    self.assertGreater(met1_look["dp"], 5)
                    self.assertLess(len(view.state["layers"]), 60)
                met1_id = view.layers()["met1"]["id"]
                before_hide = view.frame

                self.assertTrue(view.layers()["met1"]["img"])  # the swatch with its fill pattern
                self.assertFalse(view.state["labelsShown"])  # the whole chip: no room for labels
                left, bottom, right, top = view.state["box"]
                await view.command("goto", box=[left, bottom, left + 20, bottom + 12])
                self.assertTrue(view.state["labelsShown"])
                await view.command("labels", value=False)
                self.assertFalse(view.state["labelsShown"])
                await view.command("labels", value=True)
                await view.command("zoom-f")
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
                self.assertTrue(view.state["dirty"])  # unsaved edits are not thrown away
                await view.command("redo")  # nothing left unsaved
                await view.command("open", file="moved.gds")
                self.assertFalse(view.state["dirty"])
                self.assertEqual(view.state["history"], [])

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


    async def test_every_drawing_tool_lands_in_the_gds(self) -> None:
        root = Path(tempfile.mkdtemp(prefix="s1-tools-"))
        shutil.copyfile(GDS, root / "chip.gds")
        server = subprocess.Popen(
            [sys.executable, str(HERE.parent / "viewport.py"), "--root", str(root), "--port", str(PORT + 1)],
            stdout=subprocess.PIPE, text=True,
        )
        try:
            assert server.stdout
            self.assertIn("ready", server.stdout.readline())
            for _ in range(100):
                with socket_module.socket() as probe:
                    if probe.connect_ex(("127.0.0.1", PORT + 1)) == 0:
                        break
                await asyncio.sleep(0.05)
            origin = f"http://127.0.0.1:{PORT + 1}"
            async with websockets.connect(f"ws://127.0.0.1:{PORT + 1}/ws", origin=origin, max_size=None) as socket:
                view = Viewport(socket)
                await view.command("resize", width=1000, height=800)
                await view.command("open", file="chip.gds")
                layout = db.Layout()
                layout.read(str(root / "chip.gds"))
                top = layout.top_cell()
                name = next(c.name for c in layout.each_cell() if c.cell_index() != top.cell_index())
                # an empty area right of the chip, 40 um wide
                x0 = top.dbbox().right + 10.0
                await view.command("goto", box=[x0, 0, x0 + 40, 32])
                await view.command("activeLayer", name="met1")
                await view.command("width", value=0.3)
                await view.command("grid", value=0.01)
                self.assertEqual((view.state["widthUm"], view.state["gridUm"]), (0.3, 0.01))

                async def draw(mode: str, *points: tuple[float, float], double: bool = False) -> None:
                    await view.command("mode_select", mode=mode)
                    for x, y in points:
                        await view.click(x0 + x, y)
                    if double:
                        left, bottom, right, high = view.state["box"]
                        wide, tall = view.state["size"]
                        x, y = points[-1]
                        await view.send(msg="mouse_dblclick", b=1, k=0,
                                        x=(x0 + x - left) / (right - left) * wide, y=(high - y) / (high - bottom) * tall)

                await draw("box", (4, 4), (10, 8))
                await draw("path", (14, 4), (20, 4), double=True)
                await draw("polygon", (24, 4), (30, 4), (27, 10), double=True)
                await view.command("labelText", value="OUT")
                await draw("text", (6, 20))
                await view.command("cellName", value=name)
                await draw("instance", (20, 20))
                await view.command("save", file="drawn.gds")

                new = shapes(root / "drawn.gds") - shapes(root / "chip.gds")
                self.assertFalse(shapes(root / "chip.gds") - shapes(root / "drawn.gds"))
                kinds = sorted(("cell" if "info" not in key and key[0] == top.name and key[1].startswith(name)
                                else key[1].split()[0]) for key in new.elements())
                self.assertEqual(kinds, ["box", "cell", "path", "simple_polygon", "text"], new)
                drawn = db.Layout()
                drawn.read(str(root / "drawn.gds"))
                met1 = drawn.find_layer(68, 20)
                widths = [s.path.width * drawn.dbu for s in drawn.top_cell().shapes(met1).each() if s.is_path()]
                self.assertIn(0.3, [round(w, 3) for w in widths])

                # rotate, mirror, delete act on what is selected
                await view.command("mode_select", mode="select")
                await view.click(x0 + 7, 6)
                before = view.state["selection"][0]["bbox_nm"]
                await view.command("rotate")
                after = view.state["selection"][0]["bbox_nm"]
                self.assertEqual((after[2] - after[0], after[3] - after[1]), (before[3] - before[1], before[2] - before[0]))
                await view.command("rotateCW")  # and back
                self.assertEqual(view.state["selection"][0]["bbox_nm"], before)
                await view.command("mirrorV")
                await view.command("mirror")
                await view.command("zoomSelection")
                self.assertLess(view.state["box"][2] - view.state["box"][0], 30)
                await view.command("delete")
                self.assertEqual(view.state["selection"], [])
                await view.command("goto", box=[x0, 0, x0 + 40, 32])
                await view.click(x0 + 20.5, 20.5)  # the placed cell can be picked
                self.assertEqual([s["layer"] for s in view.state["selection"]], [name])
                await view.command("delete")

                # look and navigate
                await view.command("depth", value=0)
                self.assertEqual(view.state["depth"], 0)
                outlines = view.frame
                await view.command("depth", value=99)
                self.assertNotEqual(view.frame, outlines)
                await view.command("fill", value=False)
                await view.command("labels", value=False)
                await view.command("save", file="drawn.gds")
                await view.command("goCell", value=name)
                self.assertEqual(view.state["cell"], name)
                await view.command("up")
                self.assertEqual(view.state["cell"], top.name)
        finally:
            server.terminate()
            server.wait()
            shutil.rmtree(root)


def agent(port: int, tool: str, **arguments: object) -> dict:
    """One MCP tool call, as an agent makes it; the tool's answer."""
    call = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": arguments}}
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}/mcp", json.dumps(call).encode(),
        {"content-type": "application/json", "accept": "application/json, text/event-stream"},
    )
    with urllib.request.urlopen(request, timeout=200) as response:
        result = json.load(response)["result"]
    text = result["content"][0]["text"]
    assert not result["isError"], text
    return json.loads(text)


ENGINE = Path(os.environ.get("ROCKET_ENGINE", Path.home() / "github/rocketEDA/RocketIDE/rocket-engine"))
EXAMPLE = HERE.parents[2] / "examples/chip"


@unittest.skipUnless((ENGINE / ".venv/bin/python").is_file(), "rocket-engine is not here")
class AgentTest(unittest.IsolatedAsyncioTestCase):
    async def test_the_agent_edits_the_persons_chip_and_drc_sees_it(self) -> None:
        root = Path(tempfile.mkdtemp(prefix="s1-agent-"))
        shutil.copytree(EXAMPLE, root, dirs_exist_ok=True)
        gds = json.loads((root / "rocket.json").read_text())["gds"]
        server = subprocess.Popen(
            [sys.executable, str(HERE.parent / "viewport.py"), "--root", str(root), "--port", str(PORT + 2)],
            stdout=subprocess.PIPE, text=True, env=os.environ | {"ROCKET_ENGINE": str(ENGINE)},
        )
        try:
            assert server.stdout
            self.assertIn("ready", server.stdout.readline())
            for _ in range(100):
                with socket_module.socket() as probe:
                    if probe.connect_ex(("127.0.0.1", PORT + 2)) == 0:
                        break
                await asyncio.sleep(0.05)
            port = PORT + 2
            call = lambda tool, **args: asyncio.to_thread(agent, port, tool, **args)
            async with websockets.connect(f"ws://127.0.0.1:{port}/ws", origin=f"http://127.0.0.1:{port}", max_size=None) as socket:
                view = Viewport(socket)
                await view.command("resize", width=1000, height=800)
                await view.command("open", file=gds)

                async def page(until) -> None:
                    """Read what the page is sent, without asking, until it shows the change."""
                    while not until(view.state):
                        data = await asyncio.wait_for(socket.recv(), 20)
                        if isinstance(data, str) and (message := json.loads(data))["msg"] == "state":
                            view.state = message

                layout = db.Layout()
                layout.read(str(root / gds))
                x = layout.top_cell().dbbox().right + 10.0  # empty space beside the chip
                await call("add_box", layer="met1", x1=x, y1=10, x2=x + 0.05, y2=15)  # too thin
                await page(lambda state: state["history"])
                self.assertEqual(view.state["history"][-1]["actor"], "agent")
                self.assertTrue(view.state["dirty"])
                found = await call("drc")
                self.assertEqual(found["verdict"], "FAIL", found)
                self.assertIn("m1.1", " ".join(f["message"] for f in found["findings"]))
                await page(lambda state: state["markers"])

                (thin,) = (await call("look", x=x, y=12, half_width=1))["editable_shapes"]
                await call("delete", shape_id=thin["id"])
                await call("add_box", layer="met1", x1=x, y1=10, x2=x + 0.5, y2=15)
                found = await call("drc")
                self.assertEqual(found["verdict"], "PASS", found)
                await page(lambda state: len(state["history"]) == 3 and not state["markers"])

                await view.command("undo")  # the person takes back the agent's last change
                self.assertEqual(len(view.state["history"]), 2)
                self.assertEqual((await call("look", x=x, y=12, half_width=1))["editable_shapes"], [])
        finally:
            server.terminate()
            server.wait()
            shutil.rmtree(root)


if __name__ == "__main__":
    unittest.main()
