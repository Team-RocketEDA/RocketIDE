# Code window (prototype)

A Monaco editor, a tree of the schematic's blocks, Run, and a Python terminal, beside ZIRO's schematic.

```
app/ziro/run            # or app/ziro/run --web, then open the printed address (it carries the token)
node --test app/ziro/src/code/test.mjs
```

- **Blocks** come from the schematic's sheets. A sheet's Verilog is the module that has more than half of
  its pins as ports; else a Python file named after the sheet file; else "no source yet".
- **Live pins:** 0.7 s after typing stops, Yosys reads the module. A change of ports goes onto the sheet
  symbol and the labels inside it as one undo step. A rename keeps the pin and its wire; a removed port
  takes its pin away and leaves the wire. Undo and Redo (Ctrl+Z, Ctrl+Y) work on it, and the next edit of
  the code also puts an undone pin back. A new pin goes half a step under the last one; when the block has
  to grow, its "File:" line moves above the name. A file that does not parse changes nothing and shows Yosys's
  message on its line. Press Save in the schematic to write it.
- **Terminal:** a plain Python session with the project loaded (`help`). rocket-engine's console is not
  used: it records commands and does not run them. It runs with your own rights, so the server listens on
  127.0.0.1 and every request needs the token made for that start.
- **Run:** a Python file runs; a Verilog file is synthesised by Yosys. No testbench is connected.

Not there: a language server (completion is Monaco's words in the file), layout Python for the analog
blocks, drawing of the logic inside a block.

## Opening a block

On the schematic the same double-click works on the named blocks (`blocks.ts`, `patches/0003`).

A click selects. A double-click on a block with blocks inside goes down into it; on any other it opens
its source at the line. Another window asks with
`openRocketWindow({kind: 'code', beside: 'schematic', detail: {block: <name>}})` (or `{path, line}`).
The blocks inside `digital` are not sheets: `code-map.json`, written by hand, says where each one is.

## Design view (F-84.30, first slice)

To be replaced: digital blocks become KiCad sheets and this view leaves the Code window
([one KiCad shell](../../../../docs/IDE-SHELL.md), F-84.49).

Double-clicking a sheet that is a Verilog module (`digital`), on the schematic or in the tree, draws the
module from Yosys's netlist above the code: blocks, wires, names and code lines all come from the JSON,
nothing is hand-grouped. Click a block to light it, its wires and its lines; put the cursor on a line to
light its blocks. "What feeds it" and "What it drives" light the path from the picked block, up to the
registers. It redraws as the code changes; code that does not read keeps the old drawing and says so.
Placement is `elkjs` 0.12.2 (`GPL-3.0-or-later OR EPL-2.0`, used under the GPL). Needs patch 0003.

Not here yet: ZIRO's own canvas, gates view, folding of big modules.
