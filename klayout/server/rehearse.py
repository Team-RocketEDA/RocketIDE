"""Play the whole presenter script against a running demo, with the real agent.

    demo/run --no-open          # in one terminal
    .venv/bin/python rehearse.py [--record DIR]

Exits non-zero on the first thing the audience would notice. Needs the dev
dependencies and a Chromium that Playwright can find.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import Page, sync_playwright

RUN = Path(__file__).resolve().parents[1] / "run"
URL = "http://127.0.0.1:8170/"
PROMPTS = (
    "Add two met1 pads, each 0.6 by 0.5 um, in the free space in the middle of my "
    "screen, about 1 um apart, and join them with a 0.14 um wire. Keep the check "
    "clean.",
    "Now, on purpose, add one more met1 wire that runs 0.1 um above that joining "
    "wire, so I can watch the check catch it.",
)


def chromium() -> str | None:
    found = sorted(Path.home().glob(".cache/ms-playwright/chromium-*/chrome*/chrome"))
    return str(found[-1]) if found else None


def expect(page: Page, selector: str, text: str, what: str) -> None:
    for _ in range(40):
        if text in page.inner_text(selector):
            print(f"ok    {what}")
            return
        page.wait_for_timeout(150)
    raise SystemExit(f"FAIL  {what}: {page.inner_text(selector)!r}")


def ask(page: Page, prompt: str, again: bool) -> None:
    """One request to the real agent; the page keeps painting while it works."""
    started = time.monotonic()
    command = [str(RUN), "agent", "-p", prompt] + (["--continue"] if again else [])
    with subprocess.Popen(
        command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, text=True
    ) as agent:
        while agent.poll() is None:
            page.wait_for_timeout(250)
            if time.monotonic() - started > 120:
                agent.kill()
                raise SystemExit("FAIL  the agent took more than 120 s")
        assert agent.stdout
        answer = agent.stdout.read().strip()
    if agent.returncode:
        raise SystemExit(f"FAIL  agent exit {agent.returncode}: {answer}")
    print(f"agent ({time.monotonic() - started:.0f} s): {answer[:200]}")


def play(page: Page) -> None:
    pause = page.wait_for_timeout
    page.goto(URL + "#big")
    expect(page, "#chipname", "mac_array.gds", "big chip is open")
    pause(2500)
    page.mouse.move(800, 500)
    for _ in range(20):
        page.mouse.wheel(0, -120)
        pause(60)
    pause(1500)
    page.click("[data-cmd=fit]")
    pause(1200)

    page.click("[data-chip=edit]")
    expect(page, "#verdict strong", "Clean", "edit chip starts clean")
    pause(1200)
    page.click("[data-cmd=practice]")
    pause(1500)
    canvas = page.locator("#canvas").bounding_box()
    assert canvas
    per_um = canvas["width"] / 8.0
    x = canvas["x"] + canvas["width"] * 0.62
    y = canvas["y"] + canvas["height"] * 0.33

    def box(left: float, top: float, width: float, height: float) -> None:
        page.mouse.move(left, top, steps=10)
        page.mouse.click(left, top)
        page.mouse.move(left + width, top + height, steps=15)
        page.mouse.click(left + width, top + height)
        pause(700)

    page.click("[data-mode=box]")
    box(x, y, 0.55 * per_um, 0.45 * per_um)
    expect(page, "#history", "added met1 box", "a box drawn by hand is listed")
    expect(page, "#verdict strong", "Clean", "it breaks no rule")
    page.click("[data-cmd=undo]")
    pause(900)
    page.click("[data-cmd=redo]")
    pause(900)
    page.click("[data-cmd=save]")
    expect(page, "#chipname", "saved", "saved")
    pause(900)
    box(x + 0.95 * per_um, y, 0.08 * per_um, 0.8 * per_um)
    expect(page, "#verdict strong", "1 error", "a hair-thin box is flagged")
    expect(page, "#violations", "m1.1", "as a width error")
    pause(2000)
    page.click("[data-cmd=undo]")
    expect(page, "#verdict strong", "Clean", "undo clears it")

    ask(page, PROMPTS[0], again=False)
    expect(page, "#history", "AGENT", "the agent's edit is on screen")
    expect(page, "#verdict strong", "Clean", "and clean")
    pause(2500)
    ask(page, PROMPTS[1], again=True)
    expect(page, "#verdict strong", "error", "the planted mistake is flagged")
    expect(page, "#violations", "m1.2", "as a spacing error")
    pause(3000)
    page.click("[data-cmd=undo]")
    expect(page, "#verdict strong", "Clean", "the person undoes the agent's edit")
    pause(2000)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", type=Path, help="save a video in this folder")
    args = parser.parse_args()
    subprocess.run([str(RUN), "--reset"], check=True)
    size = {"width": 1920, "height": 1080}
    started = time.monotonic()
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(executable_path=chromium())
        context = browser.new_context(
            viewport=size,
            record_video_dir=str(args.record) if args.record else None,
            record_video_size=size if args.record else None,
        )
        page = context.new_page()
        errors: list[str] = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        try:
            play(page)
        finally:
            context.close()
            browser.close()
    if errors:
        sys.exit(f"FAIL  page errors: {errors}")
    print(f"PASS  whole script in {time.monotonic() - started:.0f} s")
    subprocess.run([str(RUN), "--reset"], check=True)


if __name__ == "__main__":
    main()
