// The real desktop window, headless, opens its page for each type of project.
//   node --test desktop/open.test.mjs     (needs ./setup)
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const electron = createRequire(import.meta.url)('electron');
const pause = (ms) => new Promise((done) => setTimeout(done, ms));

for (const type of ['chip', 'board']) {
  test(`the window loads its page for a ${type} project`, { timeout: 60000 }, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'rocket-open-'));
    cpSync(join(repo, 'examples', type), join(dir, 'project'), { recursive: true });
    let asked = 0;
    const server = createServer((request, response) => {
      if (request.url === '/page') asked++;
      response.end('<title>opened</title>');
    });
    await new Promise((done) => server.listen(0, '127.0.0.1', done));
    const env = { ...process.env, ROCKET_PROJECT: join(dir, 'project'), ROCKET_URL: `http://127.0.0.1:${server.address().port}/page` };
    delete env.DISPLAY;
    delete env.WAYLAND_DISPLAY;
    delete env.ELECTRON_RUN_AS_NODE;
    const app = spawn(electron, ['--ozone-platform=headless', '--disable-gpu', `--user-data-dir=${join(dir, 'window')}`, join(repo, 'desktop')], { env, stdio: 'ignore' });
    t.after(async () => {
      app.kill('SIGKILL');
      server.close();
      await pause(300);
      rmSync(dir, { recursive: true, force: true });
    });
    for (let tries = 0; tries < 150 && !asked; tries++) await pause(200);
    assert.ok(asked, 'the window never asked for its page: it stays blank');
  });
}
