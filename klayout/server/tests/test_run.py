# SPDX-License-Identifier: GPL-3.0-or-later
"""Plain `./run` opens the chip's layout in KLayout, with no flag; a board does not.

    uv run --project klayout/server python klayout/server/tests/test_run.py

It starts the app itself (--web, on ports of its own). ROCKET_CHROME names the
browser when Playwright's own is not installed.
"""

from __future__ import annotations

import os
import re
import signal
import subprocess
import threading
import unittest
from pathlib import Path

from playwright.sync_api import sync_playwright

REPO = Path(__file__).resolve().parents[3]
PORTS = {"ROCKET_PORT": "8590", "ROCKET_LAYOUT_PORT": "8591", "ROCKET_SIMS_PORT": "8592"}
VIEWPORT = "[data-testid=klayout-viewport]"
DRAWN = f"() => +document.querySelector('{VIEWPORT} canvas')?.dataset.frames > 0"


class RunTest(unittest.TestCase):
    def setUp(self) -> None:
        env = {k: v for k, v in os.environ.items() if k not in ("ROCKET_PROJECT", "ROCKET_VIEW_PORT")}
        self.app = subprocess.Popen(
            [str(REPO / "run"), "--web"], env=env | PORTS, stdout=subprocess.PIPE,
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


if __name__ == "__main__":
    unittest.main()
