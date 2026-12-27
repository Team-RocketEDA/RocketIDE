# RocketEDA

One app to design a chip and the board that carries it: KiCad's workflow in the browser or a desktop window, with a chip
layout drawn by KLayout and checks run by rocket-engine. Early prototype.

## Run it
```bash
./setup        # once: packages
./run --web    # pages at the printed address; ./run opens the window
```
Needs Linux, Node 24, pnpm, uv; KLayout, Yosys and Icarus Verilog for layout, drawing and testbenches.
## Without the sky130 files
The chip's process files (SkyWater sky130, about 12 GB) are not in this repository.

- **Work without them:** schematics and digital sheets, the code editor, lint and testbenches, the layout on screen, boards.
- **Do not:** DRC, LVS and the chip's analog simulation. Each says "sky130 files not installed, run engine/setup"; none says PASS.
  The plots show results recorded earlier, marked as recorded.

To get them (these three lines are not yet tried on a fresh machine; needs [ciel](https://github.com/fossi-foundation/ciel)):

```bash
python3 -m pip install --user ciel
ciel enable --pdk-family sky130 --pdk-root ~/.local/share/pdk 5f09001e4b975ba35d27d99a10ecdf45054a9bd5
engine/setup   # after ./setup; copies them into the engine
```

## Find your way
[CONTEXT.md](CONTEXT.md) says which folder to change. [docs/IDE-SHELL.md](docs/IDE-SHELL.md) is the one rule for the screen.

## Licence
GPL-3.0-or-later for the app ([LICENSE](LICENSE)). Sources and other notices: [NOTICE.md](NOTICE.md), [docs/UPSTREAM.md](docs/UPSTREAM.md).

Based on ZiroEDA (GPL-3.0-or-later). Not affiliated with or endorsed by the KiCad project.
