"""The verdict belongs to the drawing it judges, in a real browser."""

import json
import os
import socket
import threading
import time
import urllib.request
from pathlib import Path

import pytest
import session
import uvicorn
from hub import Hub
from server import build_app

sync_api = pytest.importorskip("playwright.sync_api")


def cached_browser() -> str | None:
    """Any headless Chromium already on this computer; the test downloads none."""
    cache = Path(os.environ.get("PLAYWRIGHT_BROWSERS_PATH", Path.home() / ".cache/ms-playwright"))
    found = sorted(cache.glob("chromium_headless_shell-*/*/chrome-headless-shell"))
    return str(found[-1]) if found else None


def test_no_old_clean_while_an_edit_is_unanswered(edit: session.Session) -> None:
    if not cached_browser():
        pytest.skip("no headless Chromium here: playwright install chromium")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    server = uvicorn.Server(
        uvicorn.Config(build_app(Hub({"edit": edit}), port), port=port, log_level="error")
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    url = f"http://127.0.0.1:{port}"
    held: list[str | bytes] = []
    holding = False

    def relay(ws) -> None:  # holds back the server's answers while `holding`
        server_side = ws.connect_to_server()
        relay.send = ws.send
        server_side.on_message(lambda data: held.append(data) if holding else ws.send(data))

    def info() -> dict:
        with urllib.request.urlopen(f"{url}/api/info", timeout=5) as answer:
            return json.load(answer)

    try:
        with sync_api.sync_playwright() as playwright:
            browser = playwright.chromium.launch(executable_path=cached_browser())
            page = browser.new_page(viewport={"width": 1920, "height": 1080})
            page.route_web_socket(f"ws://127.0.0.1:{port}/ws*", relay)
            for _ in range(100):
                if server.started:
                    break
                time.sleep(0.05)
            page.goto(f"{url}/?embed=1#edit")
            verdict = page.locator("#verdict strong")
            sync_api.expect(verdict).to_have_text("Clean", timeout=20000)
            sync_api.expect(page.locator("header nav")).to_be_hidden()
            assert info()["unsaved"] == [] and info()["checking"] is False
            warns = """() => { const leave = new Event("beforeunload", { cancelable: true });
                window.dispatchEvent(leave); return leave.defaultPrevented; }"""
            assert page.evaluate(warns) is False
            page.click("[data-cmd=practice]")
            page.click("[data-mode=box]")
            sync_api.expect(page.locator("[data-mode=box]")).to_have_class("on")
            page.wait_for_timeout(500)

            # the practice spot is mid-canvas and zoomed with it, whatever the toolbar's height
            box = page.locator("#canvas").bounding_box()
            x, y = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
            k = box["height"] / 986  # the offsets below were taken on a 986 px canvas
            holding = True
            page.mouse.move(x + 185 * k, y - 87 * k)
            page.mouse.down()
            page.mouse.move(x + 195 * k, y - 27 * k)
            page.mouse.move(x + 205 * k, y + 87 * k)
            page.mouse.up()
            page.wait_for_timeout(800)
            assert verdict.inner_text() == "Checking"

            holding = False
            for data in held:
                relay.send(data)
            sync_api.expect(verdict).to_have_text("1 error", timeout=5000)
            assert info()["unsaved"] == [edit.chip.filename]
            assert page.evaluate(warns) is True
            browser.close()
    finally:
        server.should_exit = True
        thread.join(timeout=10)
