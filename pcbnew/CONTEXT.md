# pcbnew/ : the board engine (board and footprint model, DRC, router, zones, file I/O)

Board, footprint, pad and zone object model, DRC, the push-and-shove router, autorouter, zone fill, teardrops and KiCad file I/O. The editor windows are in `designer/src/editors/pcb/` and `designer/src/editors/footprint/`.

| I want to change | file or subfolder | test to run |
|---|---|---|
| Board editor frame | pcbnew/pcb_edit_frame.ts, pcbnew/pcb_base_edit_frame.ts | qa/unittests/pcbnew/pcb_edit_frame_ui_conditions.test.ts |
| Footprint editor frame | pcbnew/footprint_edit_frame.ts | qa/unittests/pcbnew/footprint_edit_frame.test.ts |
| DRC engine | pcbnew/drc/drc_engine.ts | qa/unittests/pcbnew/drc_engine_core.test.ts |
| DRC rules and rule parser | pcbnew/drc/drc_rules_engine.ts, pcbnew/drc/drc_rule_parser.ts | qa/unittests/pcbnew/drc_rules_engine.test.ts |
| One DRC check (provider) | pcbnew/drc/drc_test_provider_*.ts | qa/unittests/pcbnew/drc/drc_providers.test.ts |
| Interactive router tool | pcbnew/router/router_tool.ts | qa/unittests/pcbnew/router/router_tool.test.ts |
| Push-and-shove routing engine | pcbnew/router/pns_router.ts, pcbnew/router/pns_shove.ts | qa/unittests/pcbnew/pns_router.test.ts |
| Headless routing | pcbnew/router/route_headless.ts | qa/unittests/pcbnew/route_headless.test.ts |
| Autorouter and autoplacer | pcbnew/autorouter/ | qa/unittests/pcbnew/ar_autoplacer.test.ts |
| Zone fill | pcbnew/zone_filler.ts, pcbnew/zone.ts | qa/unittests/pcbnew/zone_fill_live_behaviour.test.ts |
| Teardrops | pcbnew/teardrop/ | qa/unittests/pcbnew/teardrop_manager.test.ts |
| Board and footprint file read/write | pcbnew/pcb_io/ | qa/unittests/pcbnew/pcb_io_kicad_sexpr_footprint_library.test.ts |

Run: `pnpm -C qa test` (all suites, from qa/package.json). One file: `pnpm -C qa exec vitest run unittests/pcbnew/<name>.test.ts`.
