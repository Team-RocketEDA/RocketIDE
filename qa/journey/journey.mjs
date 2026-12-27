// The whole journey in a headless browser, one line per part: GREEN, or RED with what is missing and who owns it.
//   node qa/journey/journey.mjs                                 (--reset, then one app on 8580-8583 for all parts)
//   ROCKET_URL='http://127.0.0.1:8580/?klayout=8583#codetoken=...' node qa/journey/journey.mjs   (a running one)
// The first page is loaded alone and timed (a slow first start is a finding); then the parts, three at a time, each
// in its own browser profile. A red that is still loading says LOADING. ROCKET_ENGINE and PCB_TOOLCHAIN as for ./run.
// Screenshots go to ~/.cache/ide-hourly/HHMM/. ROCKET_PLAYWRIGHT names a playwright-core folder, ROCKET_CHROME a browser.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../..');
const find = (root, rest) => (fs.existsSync(root) ? fs.readdirSync(root).map((name) => path.join(root, name, rest)) : []).filter((p) => fs.existsSync(p)).sort();
const core = process.env.ROCKET_PLAYWRIGHT ?? find(path.join(os.homedir(), '.npm/_npx'), 'node_modules/playwright-core').at(-1);
const chrome = process.env.ROCKET_CHROME ?? find(path.join(os.homedir(), '.cache/ms-playwright'), 'chrome-linux64/chrome').at(-1);
const { chromium } = createRequire(import.meta.url)(core);
const shots = path.join(os.homedir(), '.cache/ide-hourly', new Date().toTimeString().slice(0, 5).replace(':', ''));
fs.mkdirSync(shots, { recursive: true });

let app = null;
async function start() {
  if (process.env.ROCKET_URL) return process.env.ROCKET_URL;
  const env = { ...process.env, ROCKET_PORT: '8580', ROCKET_LAYOUT_PORT: '8581', ROCKET_SIMS_PORT: '8582', ROCKET_VIEW_PORT: '8583' };
  execFileSync(path.join(repo, 'run'), ['--reset'], { env, stdio: 'ignore' });
  app = spawn(path.join(repo, 'run'), ['--web'], { env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((done, failed) => {
    let out = '';
    const read = (data) => {
      out += data;
      const url = out.match(/open (http\S+)/);
      if (url) done(url[1]);
    };
    app.stdout.on('data', read);
    app.stderr.on('data', read);
    app.on('exit', (code) => failed(new Error(`the app stopped (${code}): ${out.slice(-600)}`)));
    setTimeout(() => failed(new Error(`the app did not start: ${out.slice(-600)}`)), 600000).unref();
  });
}

const wait = (page, ms) => page.waitForTimeout(ms);
const want = (ok, missing) => {
  if (!ok) throw new Error(missing);
};
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const seen = (found) => found.filter({ visible: true }).first();
const tool = async (page, name) => {
  await seen(page.getByText(name, { exact: true })).click(); // hidden windows keep their menus
  await wait(page, 5000);
};
const openSchematic = (page) => tool(page, 'Schematic Editor');
const pages = async (page) => ((await bodyText(page)).match(/\(page \d+\)/g) ?? []).length;
// a toolbar button says what it is in its tooltip, label or title
const button = (page, name) => page.locator(`[aria-label="${name}"], [title^="${name}"], [data-tooltip="${name}"]`).first();

const PARTS = [
  ['schematic and drill down', 'pcb-icm-4', async (page, shot) => {
    await openSchematic(page);
    await page.waitForFunction(() => (document.body.innerText.match(/\(page \d+\)/g) ?? []).length >= 12, null, { timeout: 20000 }).catch(() => {});
    want((await pages(page)) >= 12, `the chip's hierarchy shows ${await pages(page)} pages`);
    await shot('chip');
    await page.mouse.dblclick(760, 462); // inside the digital block at the opening zoom, clear of its note
    await wait(page, 8000);
    await shot('digital');
    want(/^digital /.test(await page.title()), `the double-click did not enter digital: ${await page.title()}`);
    want((await bodyText(page)).includes('u_sine_rom (page'), 'digital has no sheets made from the Verilog');
  }],
  ['code Run: engine lint and testbench', 'pcb-icm-2', async (page, shot) => {
    await tool(page, 'Code Editor');
    await page.getByText('waveform_gen.v', { exact: true }).first().click();
    await wait(page, 1000);
    await page.getByRole('button', { name: /Run/ }).first().click();
    await page.waitForFunction(() => /(PASS|FAIL|ERROR) testbench \(rocket-engine\)/.test(document.body.innerText), null, { timeout: 30000 });
    await shot('run');
    const text = await bodyText(page);
    want(text.includes('PASS lint (rocket-engine)') && text.includes('PASS testbench (rocket-engine)'), 'engine lint or testbench did not pass');
  }],
  ['layout, DRC, LVS', 'pcb-icm-20', async (page, shot) => {
    await tool(page, 'IC Layout'); // its own home tile and window (docs/IDE-SHELL.md rule 2)
    await wait(page, 4000);
    await shot('layout');
    want((await page.locator('iframe:visible').count()) === 0, "IC Layout is still our own web page in a frame, not KiCad's shell");
    want(/IC Layout/.test(await page.title()), `the tile did not open an IC Layout window: ${await page.title()}`);
    const board = await page.evaluate(() => {
      const names = /\b(footprint|zone|via size|track width|diff pair|length tun|3d viewer|gerber|board setup|ratsnest|drill|update pcb|route single)/i;
      const found = [...document.querySelectorAll('button, [role=button], [role=menuitem], [data-tool-id], option, input')]
        .filter((e) => e.checkVisibility?.() !== false && e.getClientRects().length)
        .map((e) => e.getAttribute('title') || e.getAttribute('aria-label') || e.getAttribute('data-tooltip') || e.textContent.trim())
        .filter((name) => names.test(name) || /^(Track|Via):|^Override locks/.test(name));
      return [...new Set(found)];
    });
    want(board.length === 0, `board-only controls on the IC Layout page: ${board.slice(0, 6).join(', ')}`);
    // and no board wording anywhere on it: status bar, panels, messages
    const words = (await bodyText(page)).match(/\b(footprints?|zones?|ratsnest|gerbers?|vias? size|track width|pads)\b/gi) ?? [];
    want(words.length === 0, `board text on the IC Layout page: ${[...new Set(words)].slice(0, 6).join(', ')}`);
    await tool(page, 'Verify'); // the IC menu bar: File, Edit, View, Draw, Verify
    await seen(page.getByText('DRC', { exact: true })).click();
    await wait(page, 1500);
    await seen(page.getByRole('button', { name: /Run DRC/ })).click();
    await page.waitForFunction(() => /Engine DRC: (PASS|FAIL|ERROR)/.test(document.body.innerText), null, { timeout: 40000 });
    await shot('drc');
    want((await bodyText(page)).includes('Engine DRC: PASS'), 'the untouched demo layout does not pass the engine DRC');
    await page.keyboard.press('Escape');
    await tool(page, 'Verify');
    await seen(page.getByText('LVS', { exact: true })).click();
    await seen(page.getByRole('button', { name: 'Run LVS' })).click();
    // a first extraction of the layout takes a minute or two
    await page.waitForFunction(() => /LVS:?\s*(PASS|FAIL|ERROR)/.test(document.body.innerText), null, { timeout: 300000 });
    await shot('lvs');
    want(/LVS:?\s*PASS/.test(await bodyText(page)), 'the untouched demo layout does not pass LVS against its netlist');
  }],
  ['plots and Simulator', 'pcb-icm-26', async (page, shot) => {
    await openSchematic(page);
    want((await page.locator('[data-tool-id="placePlot"]').count()) > 0, 'no Place Plot button (pcb-icm-2)');
    await tool(page, 'Inspect');
    await seen(page.getByText(/^Simulator/)).click();
    await wait(page, 5000);
    await shot('simulator');
    const run = button(page, 'Run Simulation');
    want((await run.count()) > 0, 'the Simulator did not open');
    await run.click();
    await wait(page, 30000);
    await shot('simulated');
    // ngspice's own output is in a text box, which innerText leaves out
    const text = `${await bodyText(page)}\n${(await page.locator('textarea').evaluateAll((all) => all.map((t) => t.value))).join('\n')}`;
    // not /__\w+/: the DAC's own nets are /R-2R_DAC__sky130_/..., from the sheet's name
    want(/No\. of Data Rows\s*:\s*[1-9]/.test(text) && !/\berror\b|\bfailed\b|aborted/i.test(text) && /V\(\/?v(out|filt)\)/i.test(text), "the chip's analog half does not simulate in KiCad's Simulator");
    // the example's workbook (waveform_generator.wbk) plots vout in red and vfilt in blue, with no signal ticked
    const drawn = await page.locator('.ze-mpwindow canvas:visible').evaluateAll((all) => {
      const count = [0, 0];
      for (const canvas of all) {
        // the legend, top left, has the same colours and does not count
        const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
        for (let i = 0; i < data.length; i += 4) {
          if ((i / 4) % canvas.width < 300 && i / 4 / canvas.width < 100) continue;
          [[220, 20, 60], [0, 114, 255]].forEach((colour, n) => {
            if (colour.every((c, k) => Math.abs(data[i + k] - c) < 30)) count[n]++;
          });
        }
      }
      return count;
    });
    // the RC filter is fast, so vfilt covers most of vout
    want(drawn[0] > 30 && drawn[1] > 200, `the Simulator does not draw both curves: ${drawn[0]} vout and ${drawn[1]} vfilt pixels`);
  }],
  ['chip, board, chip', 'pcb-icm-4', async (page, shot) => {
    const recent = async (name) => {
      await page.getByText('File', { exact: true }).first().click();
      await page.getByText('Open Recent').first().hover();
      await wait(page, 800);
      await page.getByText(name).last().click();
      await wait(page, 4000);
    };
    await recent('example-board');
    want((await bodyText(page)).includes('example-board'), 'the board project did not open');
    await tool(page, 'PCB Editor');
    await shot('board');
    await wait(page, 3000);
    want(/PCB Editor/.test(await bodyText(page)), 'the PCB editor did not open');
    await page.goto(page.url().replace(/\/pcb.*$/, ''));
    await wait(page, 5000);
    await recent('waveform_generator');
    await openSchematic(page);
    await shot('chip-again');
    want((await page.title()).includes('waveform_generator') && (await pages(page)) >= 12, 'the chip did not come back');
  }],
];

// Parts that change the project: one at a time, after the others, and never on a running app of the user's.
const LAST = [
  ['a pin typed in the Code Editor is on the saved top sheet', 'pcb-icm-2', async (page, shot) => {
    const sheet = path.join(repo, 'work/chip/waveform_generator.kicad_sch');
    const pin = () => fs.readFileSync(sheet, 'utf8').includes('(pin "busy_o" output');
    want(!pin(), 'the top sheet has busy_o before it was typed');
    // every pin of the digital block on the top sheet, however the file is laid out
    const pins = () => {
      const text = fs.readFileSync(sheet, 'utf8');
      const at = text.lastIndexOf('(sheet', text.indexOf('"digital.kicad_sch"'));
      let depth = 0;
      let end = at;
      do depth += text[end] === '(' ? 1 : text[end] === ')' ? -1 : 0;
      while (++end < text.length && depth);
      return [...text.slice(at, end).matchAll(/\(pin\s+"([^"]+)"/g)].map((m) => m[1]).sort().join(' ');
    };
    const wanted = [...pins().split(' '), 'busy_o'].sort().join(' ');
    const whole = (when) => want(pins() === wanted, `${when}, the digital block's pins are "${pins()}", not "${wanted}"`);
    const home = () => page.getByRole('toolbar', { name: 'Open windows' }).getByRole('button').first().click();
    await openSchematic(page); // the pins go onto the open schematic
    await home();
    await tool(page, 'Code Editor');
    await page.getByText('waveform_gen.v', { exact: true }).first().click();
    await wait(page, 2000);
    const line = (text) => seen(page.locator('.view-line').filter({ hasText: text }));
    await line(/output\s+wire.*phase_out/).click();
    await page.keyboard.press('Home');
    await page.keyboard.type('output wire busy_o,\n');
    await page.keyboard.press('Control+End');
    await wait(page, 500);
    await line(/^\s*endmodule/).click();
    await page.keyboard.press('Home');
    await page.keyboard.type('assign busy_o = en;\n');
    await wait(page, 5000); // the pins follow a pause in the typing
    await page.getByRole('button', { name: /Run/ }).first().click();
    await page.waitForFunction(() => /No board simulation|FAILED to run/.test(document.body.innerText), null, { timeout: 180000 });
    await shot('pin-run');
    const said = await bodyText(page);
    want(!/ModuleNotFoundError|FAILED to run/.test(said), `Run failed after the pin: ${said.match(/.*(ModuleNotFoundError|FAILED to run).*/)?.[0]}`);
    const inside = () => fs.readFileSync(path.join(repo, 'work/chip/digital.kicad_sch'), 'utf8').includes('busy_o');
    for (let i = 0; i < 40 && !(pin() && inside()); i++) await wait(page, 500);
    want(pin() && inside(), `after Run alone busy_o is on disk: top sheet ${pin()}, inside sheet ${inside()}`);
    whole('after Run');
    const asked = () => page.getByRole('button', { name: /^(Yes|No|OK)$/ }).filter({ visible: true }).count();
    want((await asked()) === 0, 'Run asked a question');
    const unsaved = () => page.evaluate(() => window.rocketUnsaved?.().schematic ?? []);
    want((await unsaved()).length === 0, `after Run these are unsaved: ${(await unsaved()).join(', ')}`);
    await page.getByRole('button', { name: /Run/ }).first().click();
    await wait(page, 8000);
    await home();
    await openSchematic(page);
    await page.keyboard.press('Control+s');
    await wait(page, 5000);
    await shot('pin-sheet');
    want((await asked()) === 0, `Save after two Runs said: ${(await bodyText(page)).match(/NOT SAVED.*/)?.[0]}`);
    want(pin() && inside(), 'busy_o was lost from the sheets after the second Run and Save');
    const copied = fs.readdirSync(path.join(repo, 'work/chip')).filter((f) => f.includes('.kept'));
    whole('after the second Run and Save');
    want(copied.length === 0, `copies were kept of sheets nobody touched by hand: ${copied.join(', ')}`);
  }],
];

const FIRST_LOAD = 600000;
const AT_ONCE = 3;
const seconds = (since) => Math.round((Date.now() - since) / 100) / 10;
/** A page of its own profile, which knows what it is still fetching. */
async function open(browser) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const page = await context.newPage();
  const pending = new Set();
  page.on('request', (r) => pending.add(r));
  page.on('requestfinished', (r) => pending.delete(r));
  page.on('requestfailed', (r) => pending.delete(r));
  return { context, page, pending };
}
async function load(page, url, limit) {
  await page.goto(url, { timeout: limit, waitUntil: 'load' });
  await page.getByText('Schematic Editor').first().waitFor({ timeout: limit });
}

const startedAt = Date.now();
let browser;
let report = execFileSync('git', ['-C', repo, 'log', '-1', '--format=%h %s'], { encoding: 'utf8' });
let red = false;
try {
  const url = await start();
  if (app) report += `server answered after ${seconds(startedAt)} s\n`;
  browser = await chromium.launch({ headless: true, executablePath: chrome });
  const first = await open(browser);
  const began = Date.now();
  await load(first.page, url, FIRST_LOAD).catch((error) => {
    throw new Error(`LOADING: the first page did not finish in ${seconds(began)} s (${first.pending.size} requests open): ${error.message.split('\n')[0]}`);
  });
  report += `first page loaded after ${seconds(began)} s\n`;
  await first.context.close();

  const run = async ([name, owner, part], index) => {
    const { context, page, pending } = await open(browser);
    page.setDefaultTimeout(30000);
    const shot = (step) => page.screenshot({ path: path.join(shots, `${index + 1}-${step}.png`) });
    const began = Date.now();
    let why = '';
    let loaded = false;
    try {
      await load(page, url, 180000);
      loaded = true;
      await wait(page, 1500);
      await Promise.race([part(page, shot), new Promise((_, no) => setTimeout(() => no(new Error('over 420 s')), 420000).unref())]);
    } catch (error) {
      const loading = !loaded || pending.size > 0;
      why = `${loading ? `LOADING, not yet a broken feature (${pending.size} requests open): ` : ''}${error.message.split('\n')[0]}`;
      await shot('red').catch(() => {});
    }
    await context.close().catch(() => {});
    return `${why ? 'RED  ' : 'GREEN'} ${name} (${seconds(began)} s)${why ? `: ${why}  [owner ${owner}]` : ''}`;
  };
  const results = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (next < PARTS.length) {
        const index = next++;
        results[index] = await run(PARTS[index], index);
      }
    }),
  );
  if (app) for (const [i, part] of LAST.entries()) results.push(await run(part, PARTS.length + i));
  red = results.some((r) => r.startsWith('RED'));
  report += `${results.join('\n')}\n`;
} catch (error) {
  red = true;
  report += `RED  ${error.message}\n`;
} finally {
  await browser?.close();
  if (app && app.exitCode === null) process.kill(-app.pid);
}
fs.writeFileSync(path.join(shots, 'journey.txt'), report);
console.log(`${report}screenshots: ${shots}`);
process.exit(red ? 1 : 0);
