# designer/ : the RocketEDA app shell (Vite + React)

Launcher, menus and toolbars, editor frames (`designer/src/editors/`), preferences, sign-in and cloud sync. Engine logic lives in `eeschema/`, `pcbnew/`, `common/`.

| I want to change | file or subfolder | test to run |
|---|---|---|
| Launcher, home page, project list | designer/src/home/ (HomePage.tsx, launcher_tiles.tsx) | qa/unittests/designer/home_cloud_list_wiring.test.ts |
| Menus and hotkey inventory | designer/src/ui/hotkeys_inventory.ts, designer/src/ui/action_catalogue.ts | qa/unittests/designer/menu_hotkeys.test.ts |
| Toolbar entries | designer/src/ui/useToolbarEntries.ts | qa/unittests/designer/pcb_toolbars.test.ts |
| Schematic editor app and toolbars | designer/src/editors/schematic/eeschema_app.tsx | qa/unittests/designer/sch_toolbars.test.ts |
| PCB editor app | designer/src/editors/pcb/pcbnew_app.tsx | qa/unittests/designer/pcb_menubar.test.ts |
| Symbol editor app | designer/src/editors/symbol/symbol_edit_frame_app.tsx | qa/unittests/designer/symbol_empty_frame.test.ts |
| Footprint editor app and toolbar groups | designer/src/editors/footprint/footprint_edit_frame_app.tsx | qa/unittests/designer/footprint_toolbar_groups.test.ts |
| Preferences dialog and pages | designer/src/dialogs/PreferencesDialog.tsx, designer/src/prefs/ | qa/unittests/designer/prefs_registry.test.ts |
| Sign-in, accounts, keys | designer/src/auth/ | qa/unittests/designer/auth_keys_wiring.test.ts |
| Cloud project sync transport | designer/src/sync/ | qa/unittests/designer/project_sync_transport.test.ts |
| Shared library chooser widgets | designer/src/widgets/ | qa/unittests/designer/lib_tree_model.test.ts |

Run: `pnpm -C qa test` (all suites, from qa/package.json). One file: `pnpm -C qa exec vitest run unittests/designer/<name>.test.ts`.
