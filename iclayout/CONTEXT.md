# iclayout/ — the IC layout editor

A copy of the PCB editor (pcbnew/, first commit e6497cb), edited for chips. KLayout draws the layout (klayout/).

- `pcb_edit_frame_ui.tsx` the page: frame, strips, status bar. The frame's tools are still pcbnew's `pcb_edit_frame.ts`.
- `toolbars_pcb_editor.ts`, `menubar_pcb_editor.ts`: which buttons and menus there are.
- Everything not here is imported from `@ziroeda/pcbnew`. To change such a file, copy it here; never change pcbnew/ for the chip.
