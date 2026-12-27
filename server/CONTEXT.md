# server/: the one local server
| I want to change... | File | Test |
|---|---|---|
| What starts, ports, page rules | `server/serve.mjs` | `node --test server/test.mjs` |
| Reading and saving project files | `server/files.mjs`, `server/writes.ts` | `node --test server/test.mjs` |
| Ports and reset | `server/serve.mjs` | `server/ports.test.cjs`, `server/reset.test.cjs` |

It answers only on 127.0.0.1.

A file changed on disk: `server/watch.mjs` (the one watcher, `node --test server/test_watch.mjs`) sends it to the page, `server/watch_page.js` makes it the window event `rocket:files`. Editors listen; none watches by itself.
