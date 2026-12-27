# One KiCad shell (rule for everyone working on the app)

Decided by the user on 27 Dec 2026. Read this before adding any button, panel or window to the app.
Do not reopen it; only the user changes it.

## The rule

1. **KiCad's shell is our shell.** A drawing editor has KiCad's menu bar, top toolbar, left strip (view
   options), right strip (drawing tools), Appearance panel, Properties panel, message panel and status bar.
   A new feature becomes a button, menu entry or panel in one of those places.
   Never a bar, floating button or side panel of our own.
2. **IC Layout is its own editor, made from a copy of the PCB editor** (user, 27 Dec, replaces "the PCB
   editor with substitutions"). Its own window, home tile and dock icon, in KiCad's frame and with
   KiCad-style icons. It has no board-only buttons: IC drawing tools stand in their place, and KLayout draws.
   A chip project shows no PCB Editor, a board project no IC Layout. See "Method" below.
3. **The project type picks the features.** A project is a `board` or a `chip`. One table lists what each
   type loads. This is composition: editors are assembled from lists. No chip subclass of the board editor,
   and no `if (chip)` scattered through the code.
4. **Icons are KiCad's.** Use the existing icon if there is one. Draw a new one only when there is none, in
   KiCad's style, grid and sizes, for light and dark, in `bitmaps_png/sources/`.
5. **Editors switch from the same toolbar slot**, as KiCad does between schematic and PCB.

Before building anything ask: does KiCad have a place for this? If yes, it goes there.

## Method

The user, 27 Dec: "Im only telling you to copy paste the pcb editor IN the repo and edit it to be the IC editor. Record this."

1. Copy the PCB editor inside the repository, into `iclayout/` beside `pcbnew/`. Commit the plain copy first, naming the files and
   the commit they came from.
2. Edit the copy: delete what is for boards, put the IC tools in, KLayout as the drawing area. Small commits; the app starts after
   each one.
3. A file that is not changed stays imported from `pcbnew/`. One that must change is copied first. `pcbnew/` is never changed for
   the chip.

Nothing is designed from scratch.

## What takes the place of what

| PCB editor | IC layout editor |
|---|---|
| Copper layers | Metals of the process, e.g. li1 and met1 to met5 on sky130 |
| Mask, silkscreen, courtyard and other layers | Silicon layers: wells, diffusion, poly, implants, labels |
| Colours and names from KiCad's board layers | Colours and names from the process (its `.lyp` file) |
| Track | Metal wire |
| Via | Contact or via between two metals |
| Footprint | Placed cell |
| Net, net highlight | The same |
| Open and save `.kicad_pcb` | Open and save GDS |
| Plot Gerbers and drill files | Export GDS |
| Board setup | Process and its rules |
| Update PCB from Schematic | Compare layout with schematic (LVS), later update from it |
| DRC button, dialog and markers | Same button, dialog and markers; the process's rules run behind them |
| Millimetres, mils | Micrometres, nanometres |

| Board layer list, Appearance | Layers panel (the process's colours and fill patterns) and Cells panel (the cell tree) |

Drawing tools, right strip: select, move, stretch edges, box, wire, polygon, label, place cell, delete, ruler.
Gone from this page: track width, via size, layer pairs, override locks, board setup, footprints, zones, ratsnest, router, length
tuning, drill origin, 3D viewer, update from schematic, Gerbers, millimetres and mils. A tool that does not work yet is not shown:
no dead buttons.

KLayout stays behind the screen: it reads and writes GDS and runs layout checks. The user never sees its
interface, or our earlier web page around it (`klayout/server/static`), which goes away.

## The switch button

| Where you are | Board project | Chip project |
|---|---|---|
| Schematic | Open PCB (KiCad's button) | Open IC Layout, same slot |
| PCB or IC layout | Open Schematic (KiCad's button) | The same |

A future project with both a chip and a board lists both buttons. Nothing else changes.

## Digital blocks open in the schematic editor

Decided by the user on 27 Dec 2026. There is one schematic viewer: KiCad's. A digital block is a KiCad sheet.

- Double click a digital block: the same schematic canvas goes into it and shows what Yosys read from the
  Verilog, drawn with KiCad's own symbols, wires, buses and sheets.
- A Verilog module inside that module is again a sheet. Double click goes further down, as deep as the code goes.
- Double click a block with nothing inside, e.g. an adder or a register: its Verilog opens at that line.
- Going back up, the hierarchy panel, find, zoom, net highlight and print are KiCad's own.
- The Verilog is the source. The drawing is made from it again when the code changes, and is not edited by hand.
- "What feeds it" and "What it drives" become entries in the schematic's right-click menu.
- The separate Design view in the Code window goes away. The Code window is for code.

| From Yosys | In the schematic |
|---|---|
| Module instance | Sheet with sheet pins |
| Register, adder, mux, compare, ... | Symbol, KiCad style |
| One-bit signal, multi-bit signal | Wire, bus |
| Module port | Hierarchical label |

## How it is composed

ZIRO already builds each toolbar from a plain list (`pcbnew/toolbars_pcb_editor.ts`), and the footprint
editor reuses the PCB base with its own lists (`toolbars_footprint_editor.ts`). We extend that pattern:

```ts
// The only place that knows about project types.
const FEATURES = {
  board: { editors: ['schematic', 'pcb', ...], layout: PCB_PROFILE },
  chip:  { editors: ['schematic', 'icLayout', 'code', ...], layout: IC_PROFILE },
};
// A profile is data plus a few functions, handed to the one layout editor.
type LayoutProfile = { toolbars; menus; layers; units; open; save; runChecks };
```

- The IC layout editor's own files are the copies in `iclayout/` (see "Method").
- A button that is not in the list is not there. Its code is not loaded where that is practical.
- The project type is stored once, in the project, and read once.

## Home-made parts to move into the shell

| Today | Goes to |
|---|---|
| IC layout top bar (Select, Move, Box, Wire, Delete, layers) | Right strip and Appearance panel |
| IC layout side panel (Clean, errors, who did what) | DRC dialog, message panel |
| Floating Approve button | Top toolbar |
| Floating chat button | Top toolbar toggle and a docked panel, like Appearance |
| Design view and its bar | The schematic editor itself; see "Digital blocks" |
| Code window bar (Run, Save) | KiCad toolbar component and icons |
| Plot tab | Waveform viewer inside the same shell |

## To prove, not assume

- **Size.** KiCad's canvas is made for boards. Measure it with our demo chips.
- **Layers.** KiCad has 128 layer numbers: 32 copper and 45 user layers among them. Metals go on copper
  numbers, so wires, vias and nets work, and the rest on user numbers. Count what the demo chips use.
- **Cells inside cells.** A footprint cannot contain a footprint. Plan: a placed cell is one object;
  double click opens the cell, as in the schematic.
- **Saving.** GDS is the source. Anything the user did not touch must come out of a save unchanged.
- KiCad's drawing unit is 1 nm, as is the database unit of sky130 GDS (its manufacturing grid is 5 nm). Check this for every other process.
