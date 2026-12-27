# Upstream

kweb, https://github.com/gdsfactory/kweb, commit b4c1e2c0dcb613aebd374931d247c302d88465af (MIT, see LICENSE), archived June 2026. Ours from here on. Our additions are the modules beside this folder.

## Our changes

This copy is ours and is edited directly. `src/kweb/layout_server.py` is the app's
running drawing endpoint (`../viewport.py` subclasses it for editing): origin check,
a connection may open its file later, `announce` split out of `connection`, one
frame timer that stops on disconnect and serves a shared view, locked sends, and
markers keep some room around them.
Frames are encoded by `quick_png` (fast zlib) instead of KLayout's slower encoder.
