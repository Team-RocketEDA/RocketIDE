"""The server: local only, and an agent edit reaches the browser."""

import asyncio
import json
from pathlib import Path

import chips
import session
from hub import RECORDED, Hub
from server import build_app
from starlette.testclient import TestClient

PORT = 8170
HOST = f"127.0.0.1:{PORT}"
BASE = f"http://{HOST}"
MCP_HEADERS = {"accept": "application/json, text/event-stream"}


def client(edit: session.Session) -> TestClient:
    chips.prepare(chips.EDIT)
    return TestClient(build_app(Hub({"edit": edit}), PORT), base_url=BASE)


def test_other_hosts_and_pages_are_refused(edit: session.Session) -> None:
    with client(edit) as web:
        assert web.get("/").status_code == 200
        assert web.get("/", headers={"host": "evil.example"}).status_code == 403
        cross = {"origin": "http://evil.example"}
        assert web.post("/api/reset", headers=cross).status_code == 403


def test_the_page_takes_its_colours_from_the_apps_theme(edit: session.Session) -> None:
    theme = Path(__file__).resolve().parents[3] / "app/ziro/src/theme.css"
    with client(edit) as web:
        answer = web.get("/theme.css")
    assert answer.headers["content-type"].startswith("text/css")
    assert answer.content == theme.read_bytes()


def test_an_agent_edit_appears_in_the_browser(edit: session.Session) -> None:
    with client(edit) as web:
        with web.websocket_connect(
            f"ws://{HOST}/ws?chip=edit", headers={"origin": BASE}
        ) as browser:
            call = {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "add_box",
                    "arguments": {
                        "layer": "met1",
                        "x1": 24,
                        "y1": 20,
                        "x2": 24.1,
                        "y2": 21,
                    },
                },
            }
            answer = web.post("/mcp", json=call, headers=MCP_HEADERS).json()
            assert answer["result"]["isError"] is False
            state: dict = {}
            while not state.get("history"):
                message = browser.receive()
                if "text" in message:
                    state = json.loads(message["text"])
            assert state["history"][0]["actor"] == "agent"
            assert [v["rule"] for v in state["violations"]] == ["m1.1"]


def test_the_recorded_run_still_replays(edit: session.Session) -> None:
    """Every recorded call applies to the starting chip and ends clean."""
    hub = Hub({"edit": edit})
    steps = json.loads(RECORDED.read_text())["steps"]
    for step in steps:
        step["after_s"] = 0
    path = edit.path.with_suffix(".json")
    path.write_text(json.dumps({"steps": steps}))
    asyncio.run(hub.replay(path))
    assert [s.actor for s in edit.history] == ["recorded"] * 5
    assert edit.violations == []
