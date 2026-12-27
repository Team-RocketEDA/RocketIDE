# SPDX-License-Identifier: GPL-3.0-or-later
"""Plain `./run` opens the chip's layout in KLayout, with no flag; a board does not.

    uv run --project klayout/server python klayout/server/tests/test_run.py

It starts the app itself (--web, on ports of its own). ROCKET_CHROME names the
browser when Playwright's own is not installed.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import socket
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.request
from pathlib import Path

import klayout.db as db
from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parents[3]
PORTS = {"ROCKET_PORT": "8590", "ROCKET_LAYOUT_PORT": "8591", "ROCKET_SIMS_PORT": "8592"}
VIEWPORT = "[data-testid=klayout-viewport]"
DRAWN = f"() => [...document.querySelectorAll('{VIEWPORT} canvas')].some(c => +c.dataset.frames > 0)"


def listening(port: int) -> bool:
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) == 0


class RunTest(unittest.TestCase):
    def setUp(self, keep: tuple[str, ...] = (), more: dict[str, str] | None = None) -> None:
        drop = {"ROCKET_PROJECT", "ROCKET_VIEW_PORT"} - set(keep)
        env = {k: v for k, v in os.environ.items() if k not in drop}
        self.app = subprocess.Popen(
            [str(REPO / "run"), "--web"], env=env | PORTS | (more or {}), stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, text=True, start_new_session=True,
        )
        self.addCleanup(self.stop)
        limit = threading.Timer(240, self.stop)
        limit.start()
        said = []
        for line in self.app.stdout:  # type: ignore[union-attr]
            said.append(line)
            found = re.search(r"open (http\S+)", line)
            if found:
                self.url = found.group(1)
                break
        else:
            self.fail("run did not start:\n" + "".join(said[-15:]))
        limit.cancel()

    def stop(self) -> None:
        if self.app.poll() is None:
            os.killpg(self.app.pid, signal.SIGTERM)
            self.app.wait(timeout=20)
        for _ in range(100):  # its servers let go of the ports a moment after it
            if not any(listening(int(port)) for port in PORTS.values()):
                return
            time.sleep(0.2)

    def viewport_servers(self) -> list[int]:
        found = subprocess.run(["pgrep", "-f", f"viewport.py --root {REPO}/work/chip"], capture_output=True, text=True)
        return [int(pid) for pid in found.stdout.split()]

    def test_chip_opens_in_klayout_without_a_flag(self) -> None:
        self.assertNotIn("klayout=", self.url)
        self.assertEqual(len(self.viewport_servers()), 1)
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get("ROCKET_CHROME") or None)
            page = browser.new_page(viewport={"width": 1600, "height": 900})
            page.goto(self.url)
            page.get_by_text("IC Layout", exact=True).first.click()
            page.wait_for_function(DRAWN, timeout=90000)

            # no server: the window says so, and never shows an empty canvas as the chip
            for pid in self.viewport_servers():
                os.kill(pid, signal.SIGTERM)
            page.get_by_text("layout server is not running").filter(visible=True).first.wait_for(timeout=15000)

            # a board keeps KiCad's own canvas
            page.goto(self.url)
            page.get_by_text("File", exact=True).first.click()
            page.get_by_text("Open Recent").first.hover()
            page.wait_for_timeout(800)
            page.get_by_text("example-board").last.click()
            page.wait_for_timeout(4000)
            page.get_by_text("PCB Editor", exact=True).first.click()
            try:
                page.wait_for_function("() => /example-board.*PCB Editor/.test(document.title)", timeout=40000)
            finally:
                page.screenshot(path=os.environ.get("ROCKET_BOARD_PNG") or os.devnull, type="png")
            page.wait_for_timeout(3000)
            self.assertEqual(page.locator(VIEWPORT).count(), 0)
            browser.close()
        self.stop()
        self.assertEqual(self.viewport_servers(), [])


class RefusedSaveTest(RunTest):
    """A save over a file that changed outside is never silent."""

    test_chip_opens_in_klayout_without_a_flag = None  # type: ignore[assignment]

    def setUp(self) -> None:
        folder = Path(tempfile.mkdtemp(prefix="s1-save-"))
        self.addCleanup(shutil.rmtree, folder, True)
        shutil.copytree(REPO / "examples/chip", folder / "chip")
        self.gds = folder / "chip" / json.loads((folder / "chip/rocket.json").read_text())["gds"]
        os.environ["ROCKET_PROJECT"] = str(folder / "chip")
        self.addCleanup(os.environ.pop, "ROCKET_PROJECT", None)
        super().setUp(keep=("ROCKET_PROJECT",), more={"ROCKET_VIEW_PORT": "8593"})

    def agent(self, tool: str, **arguments: object) -> None:
        body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": arguments}}
        request = urllib.request.Request("http://127.0.0.1:8593/mcp", json.dumps(body).encode(),
            {"content-type": "application/json", "accept": "application/json, text/event-stream"})
        with urllib.request.urlopen(request, timeout=60) as response:
            self.assertFalse(json.load(response)["result"].get("isError"))

    def change_outside(self) -> bytes:
        layout = db.Layout()
        layout.read(str(self.gds))
        layout.create_cell(f"outside_{layout.cells()}")
        layout.write(str(self.gds))
        return self.gds.read_bytes()

    def test_a_refused_save_is_shown(self) -> None:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get("ROCKET_CHROME") or None)
            page = browser.new_page(viewport={"width": 1600, "height": 900})
            page.set_default_timeout(20000)
            page.goto(self.url)
            page.get_by_text("IC Layout", exact=True).first.click()
            page.wait_for_function(DRAWN, timeout=90000)
            canvas = page.locator(f"{VIEWPORT} canvas:visible")
            self.agent("add_box", layer="met1", x1=0, y1=0, x2=1, y2=1)
            written = self.change_outside()

            def save() -> None:
                canvas.click(position={"x": 40, "y": 40})
                page.keyboard.press("Control+s")

            dialog = page.get_by_role("dialog").filter(has_text="changed on disk")
            save()
            dialog.wait_for()
            if shot := os.environ.get("ROCKET_DIALOG_PNG"):
                page.screenshot(path=shot)
            dialog.get_by_role("button", name="Cancel").click()
            dialog.wait_for(state="hidden")
            self.assertEqual(canvas.get_attribute("data-dirty"), "true")
            self.assertIn("*", page.title())
            self.assertEqual(self.gds.read_bytes(), written)
            save()
            dialog.get_by_role("button", name="Save as a copy").click()
            copy = self.gds.with_name(f"{self.gds.stem}-copy.gds")
            page.get_by_text(copy.name).first.wait_for()
            self.assertTrue(copy.is_file())
            self.assertEqual(self.gds.read_bytes(), written)
            self.assertEqual(canvas.get_attribute("data-dirty"), "true")
            save()
            dialog.get_by_role("button", name="Reload from disk").click()
            page.wait_for_function(f"() => [...document.querySelectorAll('{VIEWPORT} canvas')].some(c => c.checkVisibility({{visibilityProperty: true}}) && c.dataset.dirty === 'false')")
            self.assertEqual(self.gds.read_bytes(), written)
            browser.close()

    def test_the_page_moves_and_a_box_lands_under_the_pointer(self) -> None:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get("ROCKET_CHROME") or None)
            page = browser.new_page(viewport={"width": 1600, "height": 900},
                                    device_scale_factor=float(os.environ.get("ROCKET_DPR", "1")))
            page.set_default_timeout(20000)
            page.goto(self.url)
            page.get_by_text("IC Layout", exact=True).first.click()
            page.wait_for_function(DRAWN, timeout=90000)
            page.wait_for_timeout(3000)
            canvas = page.locator(f"{VIEWPORT} canvas:visible")
            area = canvas.bounding_box()
            assert area

            def view() -> list[float]:
                return [float(v) for v in (canvas.get_attribute("data-view") or "").split()]

            def um(x: float, y: float) -> tuple[float, float]:
                left, bottom, right, top = view()
                return (left + x / area["width"] * (right - left), top - y / area["height"] * (top - bottom))

            x, y = area["x"] + 300, area["y"] + 300
            before = view()
            page.mouse.move(x, y)
            page.mouse.down(button="middle")
            page.mouse.move(x + 100, y + 50)
            page.mouse.move(x + 200, y + 100)
            page.mouse.up(button="middle")
            per_px = (before[2] - before[0]) / area["width"]
            for now, was, shift in zip(view(), before, (-200, 100, -200, 100)):
                self.assertAlmostEqual(now, was + shift * per_px, delta=2 * per_px)
            page.wait_for_timeout(2000)
            for now, was, shift in zip(view(), before, (-200, 100, -200, 100)):
                self.assertAlmostEqual(now, was + shift * per_px, delta=2 * per_px)
            # zoom in on the pointer: what was under it stays there
            under = um(500, 400)  # where the drag left the pointer
            for _ in range(12):
                page.mouse.wheel(0, -120)
                page.wait_for_timeout(30)
            page.wait_for_timeout(2000)
            span = view()[2] - view()[0]
            self.assertLess(span, (before[2] - before[0]) / 5)
            for now, was in zip(um(500, 400), under):
                self.assertAlmostEqual(now, was, delta=span / 100)
            # draw a box right after a move, without waiting for the sharp picture
            page.get_by_role("button", name=re.compile("Box|Rectangle", re.I)).filter(visible=True).first.click()
            page.mouse.move(x, y)
            page.mouse.down(button="middle")
            page.mouse.move(x + 60, y + 40)
            page.mouse.up(button="middle")
            first, second = um(400, 300), um(500, 380)
            canvas.click(position={"x": 400, "y": 300})
            canvas.click(position={"x": 500, "y": 380})
            page.wait_for_timeout(2500)
            body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "look", "arguments": {
                "x": (first[0] + second[0]) / 2, "y": (first[1] + second[1]) / 2, "half_width": span / 4}}}
            request = urllib.request.Request("http://127.0.0.1:8593/mcp", json.dumps(body).encode(),
                {"content-type": "application/json", "accept": "application/json, text/event-stream"})
            with urllib.request.urlopen(request, timeout=60) as response:
                said = json.loads(json.load(response)["result"]["content"][0]["text"])
            if shot := os.environ.get("ROCKET_MOVE_PNG"):
                page.screenshot(path=shot)
            wanted = [first[0], second[1], second[0], first[1]]  # left, bottom, right, top
            self.assertTrue(
                [s for s in said["editable_shapes"]
                 if all(abs(a - b) <= max(0.02, 2 * span / area["width"]) for a, b in zip(s["bbox_um"], wanted))],
                f"no box at {wanted}: {said}",
            )
            browser.close()

    def test_a_file_change_reaches_the_window(self) -> None:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get("ROCKET_CHROME") or None)
            page = browser.new_page(viewport={"width": 1600, "height": 900})
            page.set_default_timeout(20000)
            page.goto(self.url)
            page.get_by_text("IC Layout", exact=True).first.click()
            page.wait_for_function(DRAWN, timeout=90000)
            self.change_outside()  # the app's own watcher says so: nothing is sent by the test
            page.get_by_text("changed on disk and was reloaded").filter(visible=True).first.wait_for()
            browser.close()


class EmptyJobTest(RunTest):
    """A chip job with no layout shows none, and the build's file opens by itself."""

    test_chip_opens_in_klayout_without_a_flag = None  # type: ignore[assignment]

    def setUp(self) -> None:
        folder = Path(tempfile.mkdtemp(prefix="s1-empty-"))
        self.addCleanup(shutil.rmtree, folder, True)
        shutil.copytree(REPO / "examples/chip", folder / "chip")
        shutil.rmtree(folder / "chip/layout")
        self.job = folder / "chip"
        os.environ["ROCKET_PROJECT"] = str(self.job)
        self.addCleanup(os.environ.pop, "ROCKET_PROJECT", None)
        super().setUp(keep=("ROCKET_PROJECT",), more={"ROCKET_VIEW_PORT": "8593"})

    def test_an_empty_job_stays_empty_until_built(self) -> None:
        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=os.environ.get("ROCKET_CHROME") or None)
            page = browser.new_page(viewport={"width": 1600, "height": 900})
            page.set_default_timeout(30000)
            page.goto(self.url)
            page.get_by_text("IC Layout", exact=True).first.click()
            page.get_by_text("No layout yet: build the chip").filter(visible=True).first.wait_for()
            page.wait_for_timeout(5000)
            self.assertEqual(page.get_by_text("Load PCB").filter(visible=True).count(), 0, "a load dialog stayed up")
            if shot := os.environ.get("ROCKET_EMPTY_PNG"):
                page.screenshot(path=shot)
            self.assertEqual(list(self.job.glob("layout/*")) + list(self.job.glob("*.kicad_pcb")), [])
            (self.job / "layout").mkdir()  # as ./build does
            shutil.copyfile(REPO / "examples/chip/layout/waveform_gen.gds", self.job / "layout/waveform_gen.gds")
            page.wait_for_function(DRAWN, timeout=60000)
            browser.close()


if __name__ == "__main__":
    unittest.main()
