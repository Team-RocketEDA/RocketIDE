"""The agent's tools: a small MCP server on the chip the person has open.

There is no tool that sets or clears a check result: the check is computed
from the layout after every change, whoever made it.
"""

from __future__ import annotations

from typing import Literal

from mcp.server.fastmcp import FastMCP, Image

import rules
from hub import Hub
from session import EditError, Step

Layer = Literal["li1", "met1", "met2", "met3"]

INSTRUCTIONS = f"""You are editing a real sky130 chip layout together with a person
who is watching it in their browser. Coordinates are micrometres, y points up.
Start with `status` to see what they are looking at. Use `look` and `picture`
before editing. Only top-level wires and shapes can be changed; standard cells
are locked. Every change is checked at once against {rules.LABEL}:
met1 width >= {rules.MIN_WIDTH_UM} um, spacing >= {rules.MIN_SPACE_UM} um,
area >= {rules.MIN_AREA_UM2} um2. Never say the layout is clean or signed off:
say what these three rules report. Keep answers short."""


def build(hub: Hub, actor: str = "agent") -> FastMCP:
    server = FastMCP(
        "chip",
        instructions=INSTRUCTIONS,
        stateless_http=True,
        json_response=True,
    )

    def result(step: Step) -> dict[str, object]:
        return hub.after_agent_step(step)

    @server.tool()
    def status() -> dict[str, object]:
        """The open chip, the area on the person's screen, what they selected,
        the recent changes and the current check result."""
        hub.log("status")
        return hub.status()

    @server.tool()
    def look(x: float, y: float, half_width: float = 3.0) -> dict[str, object]:
        """Shapes around the point (x, y): editable shapes with their ids, and
        locked standard-cell met1 that you must keep clear of."""
        hub.log("look", x=x, y=y, half_width=half_width)
        hub.note(f"looking around ({x:.1f}, {y:.1f})")
        return hub.edit.look(
            (x - half_width, y - half_width, x + half_width, y + half_width)
        )

    @server.tool()
    def picture(x: float, y: float, half_width: float = 3.0) -> Image:
        """A picture of the layout around (x, y). met1 is blue, li1 violet,
        met2 pink."""
        hub.log("picture", x=x, y=y, half_width=half_width)
        hub.note(f"taking a picture at ({x:.1f}, {y:.1f})")
        window = (x - half_width, y - half_width, x + half_width, y + half_width)
        return Image(data=hub.edit.picture(window), format="png")

    @server.tool()
    def add_box(
        layer: Layer, x1: float, y1: float, x2: float, y2: float
    ) -> dict[str, object]:
        """Draw a rectangle between two opposite corners."""
        hub.log("add_box", layer=layer, x1=x1, y1=y1, x2=x2, y2=y2)
        return result(hub.edit.add_box(layer, x1, y1, x2, y2, actor))

    @server.tool()
    def add_path(
        layer: Layer, points: list[tuple[float, float]], width: float = 0.14
    ) -> dict[str, object]:
        """Draw a wire through the points. Use horizontal and vertical legs.
        The wire ends flush at the first and last point."""
        hub.log("add_path", layer=layer, points=points, width=width)
        return result(hub.edit.add_path(layer, points, width, actor))

    @server.tool()
    def move(shape_id: str, dx: float, dy: float) -> dict[str, object]:
        """Move one shape (id from `look`) by dx, dy."""
        hub.log("move", shape_id=shape_id, dx=dx, dy=dy)
        return result(hub.edit.move_shape(shape_id, dx, dy, actor))

    @server.tool()
    def delete(shape_id: str) -> dict[str, object]:
        """Delete one shape (id from `look`)."""
        hub.log("delete", shape_id=shape_id)
        return result(hub.edit.delete_shape(shape_id, actor))

    @server.tool()
    def undo() -> dict[str, object]:
        """Take back your own last change. The person's changes are theirs."""
        hub.log("undo")
        step = hub.edit.undo(actor)
        hub.note(f"undid: {step.text}")
        return {"undone": step.text, "check": hub.check_report()}

    @server.tool()
    def check() -> dict[str, object]:
        """Run the three-rule met1 check and show the result on screen."""
        hub.log("check")
        hub.show_check()
        return hub.check_report()

    if hasattr(hub, "drc"):

        @server.tool()
        async def drc() -> dict[str, object]:
            """rocket-engine's full DRC of the layout as it is now, saved or not.
            Its verdict is the one to report; the violations are marked on screen."""
            hub.log("drc")
            return await hub.drc()

    return server


__all__ = ["EditError", "build"]
