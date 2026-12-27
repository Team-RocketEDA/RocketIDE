# RocketEDA

One app to design a chip and the board that carries it: KiCad's workflow in the browser or a desktop window, with a chip
layout drawn by KLayout and checks run by rocket-engine. Early prototype.

## Run it
```bash
./setup        # once: packages
./run --web    # pages at the printed address; ./run opens the window
```
Needs Linux, Node 24, pnpm, uv; KLayout, Yosys and Icarus Verilog for layout, drawing and testbenches.
For DRC, LVS, lint and testbenches set up the engine once: `engine/setup`, then `bash engine/scripts/install.sh --pdk-only`
(needs the sky130 PDK in `~/.local/share/pdk/sky130A`, about 12 GB). Without it they report an error.

## Find your way
[CONTEXT.md](CONTEXT.md) says which folder to change. [docs/IDE-SHELL.md](docs/IDE-SHELL.md) is the one rule for the screen.

## Licence
GPL-3.0-or-later for the app ([LICENSE](LICENSE)). Sources and other notices: [NOTICE.md](NOTICE.md), [docs/UPSTREAM.md](docs/UPSTREAM.md).

Based on ZiroEDA (GPL-3.0-or-later). Not affiliated with or endorsed by the KiCad project.
