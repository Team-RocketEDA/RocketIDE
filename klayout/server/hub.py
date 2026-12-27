"""The open chips and the browsers looking at them."""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import dataclass, field
from pathlib import Path

import klayout.db as db
import klayout.lay as lay

import chips
import rules
from session import EditError, Session, Step

Window = tuple[float, float, float, float]
RECORDED = Path(__file__).resolve().parent / "recorded" / "agent-run.json"

_BUTTON_BITS = (
    (1, lay.ButtonState.LeftButton),
    (2, lay.ButtonState.RightButton),
    (4, lay.ButtonState.MidButton),
)
_KEY_BITS = (
    (1, lay.ButtonState.ShiftKey),
    (2, lay.ButtonState.ControlKey),
    (4, lay.ButtonState.AltKey),
)


@dataclass(eq=False)
class Client:
    chip: str
    outbox: asyncio.Queue[str] = field(default_factory=asyncio.Queue)
    frame: bytes | None = None
    wake: asyncio.Event = field(default_factory=asyncio.Event)
    ack: int = 0  # the last edit of this browser that the state includes


class Hub:
    def __init__(self, sessions: dict[str, Session] | None = None) -> None:
        if sessions is None:
            for chip in chips.CHIPS:
                chips.prepare(chip)
            sessions = {chip.key: Session(chip) for chip in chips.CHIPS}
        self.sessions = sessions
        self.clients: set[Client] = set()
        self.agent_note = ""
        self.agent_note_at = 0.0
        self.recorded_running = False
        self.shown = 0  # bumped to make browsers jump to the first violation
        self._stale: set[str] = set()
        self._watched: dict[str, object] = {}

    @property
    def edit(self) -> Session:
        return self.sessions["edit"]

    # --------------------------------------------------------------- browsers

    def join(self, client: Client) -> None:
        self.clients.add(client)
        self.publish(client.chip)

    def leave(self, client: Client) -> None:
        self.clients.discard(client)

    def state(self, key: str) -> dict[str, object]:
        session = self.sessions[key]
        chip = session.chip
        view = session.view
        return {
            "type": "state",
            "chip": key,
            "title": chip.title,
            "file": chip.filename,
            "editable": chip.editable,
            "box": list(session.view_box()),
            "size": [view.viewport_width(), view.viewport_height()],
            "mode": session.mode,
            "layer": session.layer,
            "devices": session.devices,
            "dirty": session.dirty,
            "history": [step.as_dict() for step in session.history],
            "cursor": session.cursor,
            "violations": [v.as_dict() for v in session.violations],
            "checked": session.checked,
            "rules": rules.LABEL,
            "agent": {
                "note": self.agent_note,
                "age": round(time.monotonic() - self.agent_note_at, 1),
                "recorded": self.recorded_running,
            },
            "shown": self.shown,
        }

    def publish(self, key: str, message: str | None = None) -> None:
        """Send the state (or a message) to every browser on this chip."""
        state = self.state(key) if message is None else None
        for client in self.clients:
            if client.chip == key:
                text = message if state is None else json.dumps(state | {"ack": client.ack})
                client.outbox.put_nowait(text)
                client.wake.set()
        self._stale.add(key)

    def toast(self, key: str, text: str) -> None:
        self.publish(key, json.dumps({"type": "toast", "text": text}))

    # ----------------------------------------------------------------- frames

    def watch(self) -> None:
        for key, session in self.sessions.items():
            self._watch_view(key, session)

    def _watch_view(self, key: str, session: Session) -> None:
        if self._watched.get(key) is session.view:
            return
        session.view.on_image_updated_event = lambda k=key: self._stale.add(k)
        self._watched[key] = session.view
        self._stale.add(key)

    async def render_forever(self) -> None:
        while True:
            for key, session in self.sessions.items():
                self._watch_view(key, session)
                session.view.timer()
                if key not in self._stale:
                    continue
                watching = [c for c in self.clients if c.chip == key]
                if not watching:
                    continue
                self._stale.discard(key)
                png = session.view.get_screenshot_pixels().to_png_data()
                for client in watching:
                    client.frame = png
                    client.wake.set()
            await asyncio.sleep(0.03)

    # ------------------------------------------------------------------ input

    def handle(self, client: Client, message: dict[str, object]) -> None:
        key = client.chip
        session = self.sessions[key]
        kind = message.get("type")
        try:
            if kind == "resize":
                width = max(200, min(3840, int(message["w"])))
                height = max(150, min(2160, int(message["h"])))
                session.view.resize(width, height)
                self.publish(key)
            elif kind == "mouse":
                self._mouse(key, session, message)
            elif kind == "zoom":
                self._zoom(session, message)
                self.publish(key)
            elif kind == "pan":
                self._pan(session, float(message["dx"]), float(message["dy"]))
                self.publish(key)
            elif kind == "cmd":
                self._command(key, session, str(message["name"]), message.get("arg"))
                self.publish(key)
        except EditError as error:
            self.toast(key, str(error))
            self.publish(key)
        finally:
            if "seq" in message:  # answer every edit, also one that changed nothing
                client.ack = int(message["seq"])  # type: ignore[call-overload]
                self.publish(key)

    def _mouse(
        self, key: str, session: Session, message: dict[str, object]
    ) -> None:
        action = message["action"]
        point = db.DPoint(float(message["x"]), float(message["y"]))
        buttons = 0
        for bit, flag in _BUTTON_BITS:
            if int(message.get("buttons", 0)) & bit:
                buttons |= flag
        for bit, flag in _KEY_BITS:
            if int(message.get("keys", 0)) & bit:
                buttons |= flag
        view = session.view
        if action == "move":
            view.send_mouse_move_event(point, buttons)
            return
        if session.mode == "select":
            if action == "press":
                session.pick(point.x, point.y)
                self.publish(key)
            return
        if session.mode == "move" and not session.carrying(point.x, point.y, action):
            return
        send = {
            "press": view.send_mouse_press_event,
            "release": view.send_mouse_release_event,
            "double": view.send_mouse_double_clicked_event,
        }[str(action)]
        send(point, buttons)
        if action != "press":
            session.after_input()
            self.publish(key)

    def _zoom(self, session: Session, message: dict[str, object]) -> None:
        factor = max(0.2, min(5.0, float(message["factor"])))
        box = session.view.box()
        width, height = session.view.viewport_width(), session.view.viewport_height()
        fx = float(message["x"]) / width
        fy = float(message["y"]) / height
        x = box.left + fx * box.width()
        y = box.top - fy * box.height()
        new_width = max(0.5, min(3000.0, box.width() * factor))
        new_height = new_width * box.height() / box.width()
        session.view.zoom_box(
            db.DBox(
                x - fx * new_width,
                y - (1 - fy) * new_height,
                x + (1 - fx) * new_width,
                y + fy * new_height,
            )
        )

    def _pan(self, session: Session, dx: float, dy: float) -> None:
        box = session.view.box()
        scale = box.width() / session.view.viewport_width()
        session.view.zoom_box(box.moved(db.DVector(-dx * scale, dy * scale)))

    def _command(
        self, key: str, session: Session, name: str, arg: object
    ) -> None:
        if name == "fit":
            session.view.zoom_fit()
        elif name == "goto":
            left, bottom, right, top = (float(v) for v in arg)  # type: ignore[union-attr]
            session.zoom_to((left, bottom, right, top))
        elif name == "devices":
            session.show_devices(not session.devices)
        elif not session.chip.editable:
            raise EditError("this chip is view only")
        elif name == "mode":
            session.set_mode(str(arg))
        elif name == "layer":
            session.set_layer(str(arg))
        elif name == "undo":
            self.toast(key, f"Undone: {session.undo().text}")
        elif name == "redo":
            self.toast(key, f"Redone: {session.redo().text}")
        elif name == "delete":
            session.delete_selected()
        elif name == "escape":
            session.cancel()
            session.view.clear_selection()
        elif name == "save":
            path = session.save()
            self.toast(key, f"Saved the demo copy: {path.name}")
        elif name == "check":
            self.show_check()
        else:
            raise EditError(f"unknown command {name}")

    # ------------------------------------------------------------------ agent

    def log(self, tool: str, **arguments: object) -> None:
        """Keep the calls of a real agent run (work/agent-log.jsonl)."""
        line = {"at": round(time.time(), 1), "tool": tool, "args": arguments}
        chips.WORK.mkdir(exist_ok=True)
        with (chips.WORK / "agent-log.jsonl").open("a") as handle:
            handle.write(json.dumps(line) + "\n")

    async def replay(self, path: Path = RECORDED) -> None:
        """Play a recorded agent run on the open chip, labelled as recorded."""
        if self.recorded_running:
            return
        self.recorded_running = True
        actor = "recorded"
        try:
            for step in json.loads(path.read_text())["steps"]:
                await asyncio.sleep(float(step["after_s"]))
                tool, args = step["tool"], step["args"]
                if tool == "add_box":
                    self.after_agent_step(self.edit.add_box(**args, actor=actor))
                elif tool == "add_path":
                    self.after_agent_step(self.edit.add_path(**args, actor=actor))
                elif tool == "move":
                    self.after_agent_step(self.edit.move_shape(**args, actor=actor))
                elif tool == "check":
                    self.show_check()
                else:
                    self.note(f"{tool.replace('_', ' ')} ...")
        except EditError as error:
            self.toast("edit", f"Recorded run stopped: {error}")
        finally:
            self.recorded_running = False
            self.publish("edit")

    def note(self, text: str) -> None:
        self.agent_note = text
        self.agent_note_at = time.monotonic()
        self.publish("edit")

    def show_check(self) -> None:
        count = len(self.edit.violations)
        if count:
            self.shown += 1
            self.zoom_around(self.edit.violations[0].box, margin=1.5)
        self.toast(
            "edit",
            f"Check: {count} error{'s' if count != 1 else ''}"
            if count
            else f"Check: clean ({rules.LABEL})",
        )
        self.publish("edit")

    def zoom_around(self, box: Window, margin: float = 1.0) -> None:
        """Show `box` with room around it."""
        left, bottom, right, top = box
        grow = max(margin, (right - left) * 0.5, (top - bottom) * 0.5)
        self.edit.zoom_to((left - grow, bottom - grow, right + grow, top + grow))

    def check_report(self) -> dict[str, object]:
        found = self.edit.violations
        return {
            "rules_checked": rules.LABEL,
            "errors": len(found),
            "violations": [v.as_dict() for v in found[:20]],
        }

    def status(self) -> dict[str, object]:
        session = self.edit
        window = tuple(round(v, 2) for v in session.view_box())
        selected = session.look(window)["selected_by_the_person"]  # type: ignore[arg-type]
        return {
            "chip": f"{session.chip.title} ({session.chip.filename})",
            "chip_size_um": [
                round(session.top.dbbox().width(), 2),
                round(session.top.dbbox().height(), 2),
            ],
            "on_screen_um": list(window),
            "selected_by_the_person": selected,
            "recent_changes": [
                f"{step.actor}: {step.text} at {step.as_dict()['box']}"
                for step in session.history[: session.cursor][-5:]
            ],
            "check": self.check_report(),
        }

    def after_agent_step(self, step: Step) -> dict[str, object]:
        """Make the change visible on the person's screen and report on it."""
        if step.box:
            view = self.edit.view.box()
            left, bottom, right, top = step.box
            visible = view.contains(db.DPoint(left, bottom)) and view.contains(
                db.DPoint(right, top)
            )
            readable = max(right - left, top - bottom) > view.width() / 60
            if not (visible and readable):
                self.zoom_around(step.box, margin=2.0)
        self.note(step.text)
        return {
            "done": step.text,
            "changed_area_um": step.as_dict()["box"],
            "check": self.check_report(),
        }
