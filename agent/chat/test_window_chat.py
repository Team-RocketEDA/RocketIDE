# SPDX-License-Identifier: GPL-3.0-or-later
"""The chat belongs to the window: one pane, the same place everywhere, and it can fix the layout from Home.

    ROCKET_ENGINE=... uv run --with playwright --project klayout/server python agent/chat/test_window_chat.py

The reply is recorded: a stand-in `claude` on PATH makes the tool calls a model made, through the
same chat server and MCP address, and costs nothing. ROCKET_REAL_CHAT=1 asks the real one instead.
ROCKET_CHROME names a Chromium to use; ROCKET_CHAT_PNG saves a picture of the window.
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from typing import Any, Callable

import klayout.db as db
from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parents[2]
PORTS = {"ROCKET_PORT": "8690", "ROCKET_LAYOUT_PORT": "8691", "ROCKET_SIMS_PORT": "8692", "ROCKET_VIEW_PORT": "8693"}
VIEWPORT = "[data-testid=klayout-viewport]"
REAL = os.environ.get("ROCKET_REAL_CHAT") == "1"

# What the model did, replayed: check, look where the finding is, delete what is there, check again.
RECORDED = """
import base64, json, sys, time, urllib.request
if "--version" in sys.argv:
    print("recorded"); raise SystemExit
servers = json.loads(sys.argv[sys.argv.index("--mcp-config") + 1])["mcpServers"]

def say(event):
    print(json.dumps(event), flush=True)

def text(words):
    say({"type": "stream_event", "event": {"type": "content_block_delta", "delta": {"type": "text_delta", "text": words}}})

def rpc(server, method, params):
    body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
    request = urllib.request.Request(servers[server]["url"], json.dumps(body).encode(),
        {"content-type": "application/json", "accept": "application/json, text/event-stream"})
    with urllib.request.urlopen(request, timeout=200) as response:
        return json.load(response)["result"]

def call(server, tool, **arguments):
    return rpc(server, "tools/call", {"name": tool, "arguments": arguments})

def chip(tool, **arguments):
    return json.loads(call("chip", tool, **arguments)["content"][0]["text"])

message = sys.stdin.read()
say({"type": "system", "subtype": "init", "session_id": "recorded", "model": "recorded"})
if "draw on the chip" in message:
    if "switch first" in message:
        time.sleep(20)  # the person opens another project meanwhile
    out = {"offered": "chip" in servers}
    if "chip" in servers:
        done = call("chip", "add_box", layer="met1", x1=0, y1=0, x2=1, y2=1)
        out["draw"] = [bool(done.get("isError")), done["content"][0]["text"][:400]]
    out["checks"] = call("rocket", "read_checks")["content"][0]["text"]
    text("OUT " + base64.b64encode(json.dumps(out).encode()).decode() + " END")
elif "slow reply" in message:
    text("First half. ")
    time.sleep(45)
    text("Second half, the end.")
else:
    names = [t["name"] for t in rpc("rocket", "tools/list", {})["tools"]]
    missing = {"read_schematic", "open_editor", "window_state", "read_checks"} - set(names)
    opened = call("rocket", "open_editor", editor="ic_layout")
    if missing or opened.get("isError"):
        text(f"cannot: missing {missing}; {opened}")
    else:
        for box in (b for f in chip("drc")["findings"] for b in f["boxes"]):
            x, y = (box[0] + box[2]) / 2000, (box[1] + box[3]) / 2000
            for shape in chip("look", x=x, y=y, half_width=0.2)["editable_shapes"]:
                chip("delete", shape_id=shape["id"])
        text("I removed the wire that was too thin. DRC " + chip("drc")["verdict"] + ". Save if you want to keep it.")
say({"type": "result", "usage": {}, "total_cost_usd": 0})
"""

TOGGLE = ".ze-ai-toggle"
PANE = "[data-testid=ai-pane]"


def listening(port: int) -> bool:
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) == 0


class Window(unittest.TestCase):
    seeded = True  # a temp copy of the chip with the error in it; else run's own two projects

    def setUp(self) -> None:
        folder = Path(tempfile.mkdtemp(prefix="s1-chat-"))
        self.addCleanup(shutil.rmtree, folder, True)
        env = os.environ | PORTS
        env.pop("ROCKET_PROJECT", None)
        if self.seeded:
            project = folder / "chip"
            shutil.copytree(REPO / "examples/chip", project)
            self.gds = project / json.loads((project / "rocket.json").read_text())["gds"]
            layout = db.Layout()  # the error to find: a met1 wire too thin, beside the chip
            layout.read(str(self.gds))
            x = layout.top_cell().bbox().right + round(10 / layout.dbu)
            layout.top_cell().shapes(layout.layer(68, 20)).insert(db.Box(x, 10000, x + 50, 15000))
            layout.write(str(self.gds))
            env["ROCKET_PROJECT"] = str(project)
        if not (REAL and self.seeded):
            (folder / "bin").mkdir()
            (folder / "bin/claude").write_text(f"#!{sys.executable}\n{RECORDED}")
            (folder / "bin/claude").chmod(0o755)
            env["PATH"] = f"{folder / 'bin'}{os.pathsep}{env['PATH']}"
        self.app = subprocess.Popen(
            [str(REPO / "run"), "--web"], env=env, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True, start_new_session=True,
        )
        self.addCleanup(self.stop)
        limit = threading.Timer(240, self.stop)
        limit.start()
        said = []
        for line in self.app.stdout:  # type: ignore[union-attr]
            said.append(line)
            if found := re.search(r"open (http\S+)", line):
                self.url = found.group(1)
                break
        else:
            self.fail("run did not start:\n" + "".join(said[-15:]))
        limit.cancel()
        self.playwright = sync_playwright().start()
        self.addCleanup(self.playwright.stop)
        browser = self.playwright.chromium.launch(executable_path=os.environ.get("ROCKET_CHROME") or None)
        self.addCleanup(browser.close)
        self.page = browser.new_page(viewport={"width": 1600, "height": 900})
        self.page.set_default_timeout(60000)
        self.page.goto(self.url)

    def stop(self) -> None:
        if self.app.poll() is None:
            os.killpg(self.app.pid, signal.SIGTERM)
            self.app.wait(timeout=20)
        for _ in range(100):  # its servers let go of the ports a moment after it
            if not any(listening(int(port)) for port in PORTS.values()):
                return
            time.sleep(0.2)

    def send(self, words: str) -> None:
        box = self.page.get_by_placeholder(re.compile("^Ask"))
        box.fill(words)
        box.press("Enter")

    def frames(self) -> None:
        self.page.wait_for_function(f"() => [...document.querySelectorAll('{VIEWPORT} canvas')].some(c => c.offsetParent && +c.dataset.frames > 0)", timeout=90000)

    def home(self) -> None:
        """The Project Manager, where the app may or may not already be."""
        if self.page.url.split("#")[0].rstrip("/").count("/") > 2:
            self.page.goto(self.url)
        self.page.get_by_text("IC Layout", exact=True).first.wait_for()

    def shot(self, name: str) -> None:
        if folder := os.environ.get("ROCKET_CHAT_PNG"):
            self.page.screenshot(path=f"{folder}/{name}.png")


class FromHomeTest(Window):
    def drc(self) -> str:
        body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "drc", "arguments": {}}}
        request = urllib.request.Request(
            f"http://127.0.0.1:{PORTS['ROCKET_VIEW_PORT']}/mcp", json.dumps(body).encode(),
            {"content-type": "application/json", "accept": "application/json, text/event-stream"},
        )
        with urllib.request.urlopen(request, timeout=200) as response:
            return json.loads(json.load(response)["result"]["content"][0]["text"])["verdict"]

    def test_fix_the_layout_error(self) -> None:
        saved = self.gds.read_bytes()
        page = self.page
        self.home()
        self.shot("home")
        self.assertEqual(self.drc(), "FAIL")
        with page.expect_response(lambda r: r.url.endswith("/agent/chat"), timeout=60000) as reply:
            self.send("fix the layout error")
        reply.value.finished()  # the whole turn, tools included
        page.wait_for_timeout(1500)
        said = page.locator(".ze-ai-list").inner_text()
        print(f"\nthe pane says:\n{said[-900:]}\ncost shown: {page.locator('.ze-ai-cost').inner_text()}", flush=True)
        self.shot("after")
        self.frames()  # IC Layout is on screen
        self.assertEqual(self.drc(), "PASS", said)
        # the person sees it as unsaved and decides: nothing was written
        canvas = page.locator(f"{VIEWPORT} canvas:visible")
        self.assertEqual(canvas.get_attribute("data-dirty"), "true")
        self.assertEqual(self.gds.read_bytes(), saved)
        for _ in range(8):  # the person's own undo takes the agent's edit back
            canvas.click(position={"x": 40, "y": 40})
            page.keyboard.press("Escape")
            page.keyboard.press("Control+z")
            page.wait_for_timeout(1000)
            if self.drc() == "FAIL":
                break
        self.assertEqual(self.drc(), "FAIL")
        self.assertEqual(self.gds.read_bytes(), saved)


class OpenProjectOnlyTest(Window):
    """The assistant edits only the project that is open."""

    seeded = False

    def turn(self, words: str, meanwhile: Callable[[], None] = lambda: None) -> dict[str, Any]:
        with self.page.expect_response(lambda r: r.url.endswith("/agent/chat"), timeout=90000) as reply:
            self.send(words)
        meanwhile()
        reply.value.finished()
        self.page.wait_for_timeout(1500)
        said = self.page.locator(".ze-ai-list").inner_text()
        return json.loads(base64.b64decode(said.rsplit("OUT ", 1)[1].split(" END", 1)[0]))

    def info(self) -> dict[str, Any]:
        with urllib.request.urlopen(f"http://127.0.0.1:{PORTS['ROCKET_VIEW_PORT']}/api/info", timeout=10) as r:
            return json.load(r)

    def open_board(self) -> None:
        page = self.page
        page.get_by_text("File", exact=True).filter(visible=True).first.click()
        page.get_by_text("Open Recent").first.hover()
        page.wait_for_timeout(800)
        page.get_by_text("example-board").last.click()
        page.wait_for_timeout(3000)

    def test_only_the_open_project(self) -> None:
        self.home()
        self.page.locator(PANE).wait_for()
        chip = self.info()["project"]
        # another project opens in the middle of a turn: the chip's tools stop
        out = self.turn("switch first, then draw on the chip", self.open_board)
        self.assertTrue(out["offered"])
        self.assertTrue(out["draw"][0], out)
        self.assertIn(chip, out["draw"][1])
        self.assertNotIn("IC layout DRC", out["checks"])
        self.assertEqual(self.info()["unsaved"], [])
        # another project is on screen at the start: no chip tools, no chip DRC
        out = self.turn("draw on the chip")
        self.assertFalse(out["offered"], out)
        self.assertNotIn("IC layout DRC", out["checks"])
        self.assertEqual(self.info()["unsaved"], [])
        # the chip project on screen: both are there
        self.page.goto(self.url)
        self.home()
        out = self.turn("draw on the chip")
        self.assertTrue(out["offered"], out)
        self.assertFalse(out["draw"][0], out)
        self.assertIn("IC layout DRC", out["checks"])
        self.assertNotEqual(self.info()["unsaved"], [])


class OnePaneTest(Window):
    seeded = False

    def button(self) -> tuple[float, float]:
        self.assertEqual(self.page.locator(TOGGLE).count(), 1)
        self.assertEqual(self.page.locator(PANE).count(), 1)
        box = self.page.locator(TOGGLE).bounding_box()
        assert box
        return box["x"], box["y"]

    def test_the_pane_outlives_the_editors(self) -> None:
        page = self.page
        self.home()
        page.locator(PANE).wait_for()  # open on the very first start
        places = {"home": self.button()}
        page.get_by_text("Schematic Editor", exact=True).first.click()
        page.locator(".ze-titlebar:visible", has_text="Schematic").first.wait_for()
        page.wait_for_timeout(3000)
        places["schematic"] = self.button()
        self.send("a slow reply please")
        page.get_by_text("First half.").wait_for()
        page.evaluate("() => window.dispatchEvent(new CustomEvent('rocket:open-window', { detail: { kind: 'pcb' } }))")
        self.frames()
        places["ic layout"] = self.button()
        self.shot("ic")
        page.locator(TOGGLE).click()
        page.locator(PANE).wait_for(state="hidden")
        self.assertEqual(self.button(), places["home"])
        page.keyboard.press("Control+Shift+A")
        page.locator(PANE).wait_for(state="visible")
        page.locator(".ze-toolbar:visible").first.wait_for()
        for kind in ("code", "plots"):
            page.evaluate(f"() => window.dispatchEvent(new CustomEvent('rocket:open-window', {{ detail: {{ kind: '{kind}' }} }}))")
            page.wait_for_timeout(2000)
            places[kind] = self.button()
        page.evaluate("() => window.dispatchEvent(new CustomEvent('rocket:open-window', { detail: { kind: 'schematic' } }))")
        page.wait_for_timeout(1000)
        page.locator(".ze-windock-btn").first.click()  # the dock's first button: the Project Manager
        page.wait_for_timeout(1500)
        page.get_by_text("File", exact=True).filter(visible=True).first.click()
        page.get_by_text("Open Recent").first.hover()
        page.wait_for_timeout(800)
        page.get_by_text("example-board").last.click()
        page.wait_for_timeout(3000)
        page.get_by_text("Schematic Editor", exact=True).first.click()
        page.get_by_text("Now in: example-board").wait_for()
        places["board"] = self.button()
        page.get_by_text("Second half, the end.").wait_for()
        said = page.locator(".ze-ai-list").inner_text()
        self.assertIn("a slow reply please", said)
        self.assertIn("First half. Second half, the end.", said)
        self.shot("board")
        self.assertEqual(len(set(places.values())), 1, places)


if __name__ == "__main__":
    unittest.main()
