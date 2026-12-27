# eeschema/yosys/: digital blocks as KiCad sheets
The Verilog is the source; the sheets are made from Yosys's netlist and are not edited by hand.
| I want to change... | File | Test |
|---|---|---|
| Netlist to sheets, symbols, wires | `eeschema/yosys/sheets.mjs` | `node --test eeschema/yosys/test.mjs` |
| Serving the sheets | `eeschema/yosys/server.mjs` | `node --test eeschema/yosys/test.mjs` |
| Double-click into a block | `eeschema/yosys/open.ts` | |
