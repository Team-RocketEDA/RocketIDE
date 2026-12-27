# Where these files come from

The waveform generator of Team-RocketEDA (MIT, see LICENSE), commit d9b67793c0b959ee713ff7b3aa2adec516add2c9.
Not edited here.

- `waveform_gen.v`, `sine_rom.v`: copies of `design/digital/`.
- `pdk_dac_sweep.py`: copy of `scripts/`. Only its supply values are read (vref, vpwr, vgnd).
- `r2r_dac8_pdk.spice`: the netlist xschem writes for `design/analog/xschem/r2r_dac8_pdk.sch`, the one
  that script simulates. Made with
  `xschem -x -q --rcfile $PDK_ROOT/sky130A/libs.tech/xschem/xschemrc -n -s -o <folder>/ r2r_dac8_pdk.sch`,
  with the one line naming the file's local path removed.
- `../layout/waveform_gen.gds`: copy of `exports/`, sha256 434d2bfdc54bebec579cf1aeef95294f8303e5afdcb6ee060204111f4976ed29.
- `../netlist/waveform_gen.pnl.v`: the powered place-and-route netlist of that GDS (`runs/wave2/final/pnl/`), for LVS.
