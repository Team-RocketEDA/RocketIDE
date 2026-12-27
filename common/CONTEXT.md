# common/ : shared EDA classes (tools, settings, canvas, shapes, text, base frames)

Code shared by all editors: the tool and action framework, settings files, the GAL canvas, shapes and text, drawing sheet, and the base window classes.

| I want to change | file or subfolder | test to run |
|---|---|---|
| Tool and action framework | common/tool/tool_manager.ts, common/tool/tool_base.ts | qa/unittests/common/tool_framework.test.ts |
| Action dispatch | common/tool/tool_dispatcher.ts | qa/unittests/common/tool_dispatcher.test.ts |
| Selection and properties tools | common/tool/selection_tool.ts, common/tool/properties_tool.ts | qa/unittests/common/properties_tool.test.ts |
| Menus | common/tool/action_menu.ts, common/tool/action_menu_popup.tsx | qa/unittests/common/action_menu.test.ts |
| Settings files | common/settings/ | qa/unittests/common/settings_manager.test.ts |
| Canvas (GAL) renderers | common/gal/, common/draw_panel_gal.ts | qa/unittests/common/opengl_gal.test.ts, qa/unittests/common/cairo_gal.test.ts |
| Text and shapes | common/eda_text.ts, common/eda_shape.ts | qa/unittests/common/eda_text.test.ts, qa/unittests/common/eda_shape.test.ts |
| Drawing sheet | common/drawing_sheet/ | qa/unittests/common/drawing_sheet_hittest.test.ts |
| Base windows | common/eda_base_frame.ts, common/eda_draw_frame.ts | none found in qa/unittests/common/ |

Run: `pnpm -C qa test` (all suites, from qa/package.json). One file: `pnpm -C qa exec vitest run unittests/common/<name>.test.ts`.
