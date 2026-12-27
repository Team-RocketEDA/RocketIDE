# klayout/: the chip layout editor
| I want to change... | File | Test |
|---|---|---|
| GDS to the editor's board file and back | `klayout/chip/gds.py` | `klayout/chip/test_gds.py` (Python) |
| Which project is a chip, DRC from the layout | `klayout/chip/chip.ts` | `node --test klayout/chip/findings.test.mjs` |
| Engine findings to DRC markers | `klayout/chip/findings.ts` | `node --test klayout/chip/findings.test.mjs` |
| Serving a chip's layout | `klayout/chip/server.mjs` | `node --test klayout/chip/server.test.mjs` |
| The layout window, the drawing inside the PCB editor | `klayout/src/IcLayoutWindow.tsx`, `klayout/src/Viewport.tsx` | `klayout/server/tests/test_run.py` (plain run opens it) |
| Chip toolbars | `klayout/src/shell.ts` | |
| The drawing server behind the viewport | `klayout/server/viewport.py` (kweb, our base: `klayout/server/kweb/`) | `klayout/server/tests/test_viewport.py` |
| The KLayout server: session, undo, save | `klayout/server/` | `klayout/server/tests/` (pytest) |
