# The simulations' server

`sims.py` starts `app/sims`'s server over its own copy of the design (`app/work/ziro/sims`) with the
project's `source/*.v` linked in, so an edit in the app marks the results as old and a new run simulates
the edited Verilog. The analog decks and the testbench are the design repository's
(`examples/waveform-generator`, or `ROCKETEDA_SOURCE`), not what is drawn in the schematic. Results are kept between
starts. The app shows them as plots (`../plot/`); `sims()` in the Code window's terminal redoes them.
