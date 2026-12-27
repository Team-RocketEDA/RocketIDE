# code_editor/: the Code window
| I want to change... | File | Test |
|---|---|---|
| The window, Run, Save, the terminal pane | `code_editor/CodeWindow.tsx` | `node --test code_editor/test.mjs` |
| What the Python terminal offers | `code_editor/console.py` | `node --test code_editor/test.mjs` |
| The server side: files, terminal | `code_editor/server.mjs`, `code_editor/pty_bridge.py` | `node --test code_editor/test.mjs` |
| Which block is at which line | `code_editor/blocks.ts`, `code_editor/opens.ts` | `node --test code_editor/test.mjs` |
| The Yosys netlist | `code_editor/design.mjs` | `node --test code_editor/test.mjs` |
| Design view (to be replaced by sheets, see `eeschema/yosys/`) | `code_editor/DesignView.tsx` | |

Run on Verilog asks the engine for lint and testbench; testbenches sit in a `bench/` folder beside the source.
