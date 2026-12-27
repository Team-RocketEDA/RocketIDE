"""Serves the editor on 127.0.0.1 only, for the browser and the agent."""

from __future__ import annotations

import argparse
import asyncio
import contextlib
import json
import socket
from collections.abc import AsyncIterator
from pathlib import Path

import uvicorn
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse
from starlette.routing import Mount, Route, WebSocketRoute
from starlette.staticfiles import StaticFiles
from starlette.types import ASGIApp, Receive, Scope, Send
from starlette.websockets import WebSocket, WebSocketDisconnect

import agent
import chips
from hub import Client, Hub

STATIC = Path(__file__).resolve().parent / "static"
THEME = Path(__file__).resolve().parents[2] / "app/ziro/src/theme.css"  # the app's one colour file
DEFAULT_PORT = 8170
CIRCUIT_PORT = 8171
# An empty patch of the edit chip just above a real met1 wire (left, bottom,
# right, top in um): where the presenter draws.
PRACTICE = (20.5, 17.6, 28.5, 22.4)


class LocalOnly:
    """Refuse other hosts (DNS rebinding) and other web pages (cross origin).

    A browser always sends Origin on a websocket or a cross-site POST; the
    agent and curl send none.
    """

    def __init__(self, app: ASGIApp, port: int) -> None:
        self.app = app
        self.hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        self.origins = {f"http://{host}" for host in self.hosts}

    def allowed(self, headers: dict[bytes, bytes], websocket: bool) -> bool:
        if headers.get(b"host", b"").decode("latin-1") not in self.hosts:
            return False
        origin = headers.get(b"origin")
        if origin is None:
            return not websocket
        return origin.decode("latin-1") in self.origins

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        kind = scope["type"]
        if kind in ("http", "websocket") and not self.allowed(
            dict(scope["headers"]), kind == "websocket"
        ):
            if kind == "websocket":
                await send({"type": "websocket.close", "code": 1008})
                return
            await JSONResponse({"error": "local use only"}, 403)(scope, receive, send)
            return
        await self.app(scope, receive, send)


class Fresh(StaticFiles):
    """A webview keeps an old script otherwise, and with it an old verdict rule."""

    def file_response(self, *args, **kwargs):
        response = super().file_response(*args, **kwargs)
        response.headers["cache-control"] = "no-cache"
        return response


def circuit_up() -> bool:
    with contextlib.suppress(OSError):
        with socket.create_connection(("127.0.0.1", CIRCUIT_PORT), timeout=0.1):
            return True
    return False


def build_app(hub: Hub, port: int) -> ASGIApp:
    mcp = agent.build(hub)
    mcp_app = mcp.streamable_http_app()  # serves POST /mcp

    async def index(request: Request) -> FileResponse:
        return FileResponse(STATIC / "index.html", headers={"cache-control": "no-store"})

    async def info(request: Request) -> JSONResponse:
        return JSONResponse(
            {
                "circuit": f"http://127.0.0.1:{CIRCUIT_PORT}/" if circuit_up() else None,
                "mcp": f"http://127.0.0.1:{port}/mcp",
                "practice": list(PRACTICE),
                "unsaved": [s.chip.filename for s in hub.sessions.values() if s.dirty],
                "checking": not all(s.checked for s in hub.sessions.values()),
            }
        )

    async def reset(request: Request) -> JSONResponse:
        chips.reset()
        for session in hub.sessions.values():
            session.load()
        hub.agent_note = ""
        hub.watch()
        for key in hub.sessions:
            hub.publish(key, json.dumps({"type": "reload"}))
        return JSONResponse({"reset": True})

    replays: set[asyncio.Task[None]] = set()

    async def recorded(request: Request) -> JSONResponse:
        task = asyncio.create_task(hub.replay())
        replays.add(task)
        task.add_done_callback(replays.discard)
        return JSONResponse({"playing": True})

    async def socket_endpoint(websocket: WebSocket) -> None:
        key = websocket.query_params.get("chip", "edit")
        if key not in hub.sessions:
            await websocket.close(1008)
            return
        await websocket.accept()
        client = Client(key)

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
        hub.join(client)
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
        hub.watch()
        renderer = asyncio.create_task(hub.render_forever())
        async with mcp.session_manager.run():
            try:
                yield
            finally:
                renderer.cancel()

    async def theme(request: Request) -> FileResponse:
        return FileResponse(THEME, headers={"cache-control": "no-store"})

    app = Starlette(
        routes=[
            Route("/", index),
            Route("/theme.css", theme),
            Route("/api/info", info),
            Route("/api/reset", reset, methods=["POST"]),
            Route("/api/recorded", recorded, methods=["POST"]),
            WebSocketRoute("/ws", socket_endpoint),
            Mount("/static", Fresh(directory=STATIC)),
            Mount("/", mcp_app),
        ],
        lifespan=lifespan,
    )
    return LocalOnly(app, port)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    args = parser.parse_args()
    print("opening the chips ...", flush=True)
    app = build_app(Hub(), args.port)
    print(f"ready: http://127.0.0.1:{args.port}/", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
