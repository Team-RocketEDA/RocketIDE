// SPDX-License-Identifier: MIT
// theme.css for the desktop's own process: the dialog's stylesheet, and the colour a window has before its page.
"use strict";

const css = require("node:fs").readFileSync(require("node:path").join(__dirname, "theme.css"), "utf8");

module.exports = { css, background: /** @type {RegExpMatchArray} */ (css.match(/--bg:\s*(#\w+)/))[1] };
