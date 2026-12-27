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
import subprocess
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path

import klayout.db as db
from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parents[3]
PORTS = {"ROCKET_PORT": "8590", "ROCKET_LAYOUT_PORT": "8591", "ROCKET_SIMS_PORT": "8592"}
VIEWPORT = "[data-testid=klayout-viewport]"
DRAWN = f"() => +document.querySelector('{VIEWPORT} canvas')?.dataset.frames > 0"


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
            page.get_by_text("layout server is not running").wait_for(timeout=15000)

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
            page.wait_for_function(f"() => document.querySelector('{VIEWPORT} canvas').dataset.dirty === 'false'")
            self.assertEqual(self.gds.read_bytes(), written)
            browser.close()


if __name__ == "__main__":
    unittest.main()
