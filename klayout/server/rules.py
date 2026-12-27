"""Three met1 rules of sky130, as a live check. This is NOT the sign-off deck.

Numbers and rule names are copied from the PDK's own KLayout deck,
sky130A/libs.tech/klayout/drc/sky130A_mr.drc (open_pdks 1.0.617,
commit 5f09001e4b975ba35d27d99a10ecdf45054a9bd5):

    line 150   m1_wildcard = "68/20"
    line 980   m1.width(0.14, euclidian)     m1.1  min. m1 width   0.14um
    line 986   non_huge_m1.space(0.14, ...)  m1.2  min. m1 spacing 0.14um
    line 1035  m1.with_area(0..0.083)        m1.6  min. m1 area    0.083um^2

Left out on purpose: the wider 0.28 um spacing next to metal over 3 um wide
(m1.3ab), every via and enclosure rule, density, and every other layer.
"""

from __future__ import annotations

from dataclasses import dataclass

import klayout.db as db

LAYER = (68, 20)
MIN_WIDTH_UM = 0.14
MIN_SPACE_UM = 0.14
MIN_AREA_UM2 = 0.083
LABEL = "3 rules on met1, not the full sign-off check"


@dataclass(frozen=True)
class Violation:
    rule: str
    message: str
    box: tuple[float, float, float, float]  # left, bottom, right, top in um

    def as_dict(self) -> dict[str, object]:
        return {"rule": self.rule, "message": self.message, "box": list(self.box)}


def _box(box: db.Box, dbu: float) -> tuple[float, float, float, float]:
    return (
        round(box.left * dbu, 3),
        round(box.bottom * dbu, 3),
        round(box.right * dbu, 3),
        round(box.top * dbu, 3),
    )


def check(layout: db.Layout, top: db.Cell) -> list[Violation]:
    """Check all met1 under `top`, flattened and merged."""
    index = layout.find_layer(*LAYER)
    if index is None:
        return []
    dbu = layout.dbu
    metal = db.Region(top.begin_shapes_rec(index))
    metal.merge()
    found: list[Violation] = []

    edge_checks = (
        ("m1.1", "met1 too narrow", MIN_WIDTH_UM, metal.width_check),
        ("m1.2", "met1 too close", MIN_SPACE_UM, metal.space_check),
    )
    for rule, what, limit, run in edge_checks:
        pairs = run(round(limit / dbu), False, db.Metrics.Euclidian)
        for pair in pairs.each():
            found.append(
                Violation(
                    rule,
                    f"{what}: {pair.distance() * dbu:.3f} um, minimum {limit} um",
                    _box(pair.bbox(), dbu),
                )
            )

    for polygon in metal.with_area(0, round(MIN_AREA_UM2 / dbu**2), False).each():
        found.append(
            Violation(
                "m1.6",
                f"met1 piece too small: {polygon.area() * dbu**2:.3f} um2, "
                f"minimum {MIN_AREA_UM2} um2",
                _box(polygon.bbox(), dbu),
            )
        )
    return sorted(found, key=lambda v: (v.rule, v.box))
