# engine/: checks by rocket-engine
The app asks `POST /engine/run {op, target, options}` and shows the answer: `{verdict: PASS|FAIL|ERROR, findings, log}`.
Operations: `drc` (GDS), `lvs`, `lint` and `hdl_test` (Verilog). `GET /engine/ready` says what works on this computer.

| I want to change... | File | Test (needs `ROCKET_ENGINE`) |
|---|---|---|
| The endpoint: who may call it, which files, benches found | `engine/bridge/server.mjs` | `node --test engine/bridge/test.mjs` |
| How an operation is passed to rocket-engine | `engine/bridge/engine.py` | `node --test engine/bridge/test.mjs` |
| The lines Run prints for Verilog | `engine/bridge/checks.ts` | `node --test engine/bridge/checks.test.mjs` |
| LVS in the layout | `engine/bridge/lvs.ts`, `engine/bridge/LvsDialog.tsx` | `node --test engine/bridge/lvs.test.mjs` |
| LVS verdicts (powered Verilog or SPICE); never a PASS on sizes or unmatched pins | `engine/bridge/digital_lvs.py` | `engine/.venv/bin/python -B engine/bridge/test_digital_lvs.py` |

The rest of `engine/` is a copy of rocket-engine 21fdb52. Set it up once: `engine/setup` (Python), then `bash engine/scripts/install.sh --pdk-only` (sky130, from `~/.local/share/pdk/sky130A`; about 12 GB, kept inside `engine/` and ignored by git).

Boxes are in nm, as in the GDS. The engine tools run without a screen (netgen opens a window otherwise).
