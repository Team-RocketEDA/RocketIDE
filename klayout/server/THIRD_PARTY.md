# Third-party code and data

## kweb (MIT)

How a browser drives a windowless KLayout view (streaming its screenshot, and
passing mouse events and button bits into it) follows
[gdsfactory/kweb](https://github.com/gdsfactory/kweb), `src/kweb/layout_server.py`
and `static/viewer.js`, commit `b4c1e2c0dcb613aebd374931d247c302d88465af`
(archived June 2026). The code here is rewritten; the notice is kept.

```
MIT License

Copyright (c) 2023 gdsfactory

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## KLayout (GPL-3.0)

Used as a pinned dependency (`klayout==0.30.14`, see `uv.lock`), not copied
here. An app distributed together with it falls under the GPL as a whole; our
own code is meant to be MIT.

## SkyWater sky130 PDK

`rules.py` repeats three rule numbers from the PDK's KLayout deck and cites the
lines. No PDK file is copied.

## The two chips

`mac_array.gds` and `waveform_gen.gds` belong to the RocketEDA project. They are
copied from `examples/` or the folder `DEMO_CHIP_ROOT` names at first start and are not in
Git.
