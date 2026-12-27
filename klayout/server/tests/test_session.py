"""The hand edits of the demo, on the real chip."""

import chips
import pytest
import session

# Free space just above a real met1 wire, the "practice spot".
X, Y = 24.0, 20.0


def test_the_untouched_chip_is_clean(edit: session.Session) -> None:
    assert edit.violations == []
    assert not edit.dirty


@pytest.mark.parametrize(
    ("rule", "box"),
    [
        ("m1.1", (X, Y, X + 0.10, Y + 1.0)),  # too narrow
        ("m1.6", (X, Y, X + 0.20, Y + 0.20)),  # too small
    ],
)
def test_a_planted_error_is_found_and_undone(
    edit: session.Session, rule: str, box: tuple[float, float, float, float]
) -> None:
    edit.add_box("met1", *box, actor="you")
    assert [v.rule for v in edit.violations] == [rule]
    edit.undo()
    assert edit.violations == []
    edit.redo()
    assert [v.rule for v in edit.violations] == [rule]


def test_two_shapes_too_close(edit: session.Session) -> None:
    edit.add_box("met1", X, Y, X + 0.5, Y + 0.5, "you")
    edit.add_box("met1", X + 0.6, Y, X + 1.1, Y + 0.5, "agent")
    assert {v.rule for v in edit.violations} == {"m1.2"}
    assert [step.actor for step in edit.history] == ["you", "agent"]


def test_move_delete_save_and_reload(edit: session.Session) -> None:
    before = sum(edit.snapshot().values())
    edit.add_box("met1", X, Y, X + 0.5, Y + 0.5, "you")
    (shape,) = edit.look((X, Y, X + 0.5, Y + 0.5))["editable_shapes"]
    edit.move_shape(shape["id"], 1.0, 0.0, "you")
    edit.save()
    reopened = session.Session(chips.EDIT, edit.path)
    (moved,) = reopened.look((X + 1, Y, X + 1.5, Y + 0.5))["editable_shapes"]
    assert moved["bbox_um"] == [X + 1, Y, X + 1.5, Y + 0.5]
    reopened.delete_shape(moved["id"], "you")
    assert sum(reopened.snapshot().values()) == before


def test_click_picks_the_wire_not_the_cell_under_it(edit: session.Session) -> None:
    edit.add_path("met1", [(X, Y), (X + 1.0, Y)], 0.14, "you")
    edit.view.resize(1500, 900)
    edit.zoom_to((X - 3, Y - 2, X + 4, Y + 2))
    at = edit.view.viewport_trans()
    point = at * session.db.DPoint(X + 0.5, Y)
    assert edit.pick(point.x, edit.view.viewport_height() - point.y)
    edit.delete_selected()
    assert edit.history[-1].text == "deleted met1 path"


def test_the_agent_cannot_undo_the_persons_change(edit: session.Session) -> None:
    edit.add_box("met1", X, Y, X + 0.5, Y + 0.5, "you")
    with pytest.raises(session.EditError):
        edit.undo("agent")
