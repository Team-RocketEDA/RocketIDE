# klayout/: the chip layout editor
| I want to change... | File | Test |
|---|---|---|
| GDS to the editor's board file and back | `klayout/chip/gds.py` | `klayout/chip/test_gds.py` (Python) |
| Which project is a chip, DRC from the layout | `klayout/chip/chip.ts` | `node --test klayout/chip/findings.test.mjs` |
| Engine findings to DRC markers | `klayout/chip/findings.ts` | `node --test klayout/chip/findings.test.mjs` |
| Serving a chip's layout | `klayout/chip/server.mjs` | `node --test klayout/chip/server.test.mjs` |
| The drawing area in the app (canvas, input, command names) | `klayout/src/Viewport.tsx` | `klayout/server/tests/test_run.py` (plain run opens it) |
| Chip toolbars | `klayout/src/shell.ts` | |
| The drawing server: kweb's endpoint | `klayout/server/kweb/src/kweb/layout_server.py` (ours, see `UPSTREAM.md`) | `klayout/server/tests/test_viewport.py` |
| IC layout tools, undo, save, layer look | `klayout/server/viewport.py`, `klayout/server/session.py` | `klayout/server/tests/test_viewport.py` |
| The old demo page and its agent tools (not the app's drawing area) | `klayout/server/server.py`, `hub.py`, `agent.py`, `static/` | `klayout/server/tests/` (pytest) |
| The old iframe window | `klayout/src/IcLayoutWindow.tsx` | |
