# Router: find the folder, then read its CONTEXT.md

One app for chip and board design. ZIRO's tree (a KiCad port in TypeScript) is the root; our parts are folders beside it.
Read [docs/IDE-SHELL.md](docs/IDE-SHELL.md) before adding any button, panel or window. ZIRO's own layout: [STRUCTURE.md](STRUCTURE.md).

| I want to change... | Folder | Router |
|---|---|---|
| Schematic editor | `eeschema/` | [eeschema/CONTEXT.md](eeschema/CONTEXT.md) |
| Board editor (also the shell of the chip layout) | `pcbnew/` | [pcbnew/CONTEXT.md](pcbnew/CONTEXT.md) |
| Home page, windows, app wiring | `designer/` | [designer/CONTEXT.md](designer/CONTEXT.md) |
| Shared shapes, text, units | `common/` | [common/CONTEXT.md](common/CONTEXT.md) |
| Digital blocks drawn as sheets from Verilog | `eeschema/yosys/` | [eeschema/yosys/CONTEXT.md](eeschema/yosys/CONTEXT.md) |
| Chip layout drawing, GDS, KLayout | `klayout/` | [klayout/CONTEXT.md](klayout/CONTEXT.md) |
| DRC, LVS, lint, testbench | `engine/` | [engine/CONTEXT.md](engine/CONTEXT.md) |
| Code window, Python terminal, Run | `code_editor/` | [code_editor/CONTEXT.md](code_editor/CONTEXT.md) |
| Chat and Approve | `agent/` | [agent/CONTEXT.md](agent/CONTEXT.md) |
| Plots on the schematic, simulations | `plots/` | [plots/CONTEXT.md](plots/CONTEXT.md) |
| The local server, opening and saving files | `server/` | [server/CONTEXT.md](server/CONTEXT.md) |
| The desktop window | `desktop/` | [desktop/CONTEXT.md](desktop/CONTEXT.md) |
| Demo chip and board | `examples/` | [examples/CONTEXT.md](examples/CONTEXT.md) |

Start the app: `./setup`, then `./run --web` (pages) or `./run` (window). Checks by the engine need `ROCKET_ENGINE`.
Where the code came from and its licences: [docs/UPSTREAM.md](docs/UPSTREAM.md), [NOTICE.md](NOTICE.md).
