# eeschema/ : the schematic engine (document model, connectivity, ERC, netlists)

Schematic document model, KiCad file read/write, nets, ERC, netlist export, simulator models and the interactive edit tools. The editor windows are in `designer/src/editors/`.

| I want to change | file or subfolder | test to run |
|---|---|---|
| Schematic editor frame (sheet, commands) | eeschema/sch_edit_frame.ts, eeschema/sch_base_frame.ts | qa/unittests/eeschema/sch_edit_frame_tools.test.ts |
| Wire, label, symbol, move edit tools | eeschema/tools/ | qa/unittests/eeschema/sch_edit_tool_live.test.ts |
| Nets and connectivity | eeschema/connectivity/, eeschema/connection_graph.ts | qa/unittests/eeschema/connection_graph_live.test.ts |
| Electrical rules check (ERC) | eeschema/erc/ | qa/unittests/eeschema/erc/erc_oracle.test.ts |
| Netlist export | eeschema/netlist_exporters/ | qa/unittests/eeschema/netlist_exporter_kicad.test.ts |
| KiCad schematic read/write | eeschema/sch_io/ | qa/unittests/eeschema/sch_io_kicad_sexpr_oracle.test.ts |
| Simulator models | eeschema/sim/ | qa/unittests/eeschema/dialog_sim_model.test.ts |
| Symbol editor frame | eeschema/symbol_editor/symbol_edit_frame.ts | qa/unittests/eeschema/symbol_edit_frame_live.test.ts |
| Schematic dialogs (fields, properties) | eeschema/dialogs/ | qa/unittests/eeschema/dialog_field_properties_live.test.ts |

Run: `pnpm -C qa test` (all suites, from qa/package.json). One file: `pnpm -C qa exec vitest run unittests/eeschema/<name>.test.ts`.
