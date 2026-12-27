// The whole MVP journey in a headless browser, one line per part: GREEN, or RED with what is missing and who owns it.
//   ROCKET_ENGINE=... node app/ziro/src/journey/journey.mjs            (starts its own app on 8580-8582, after --reset)
//   ROCKET_URL=http://127.0.0.1:8580/#codetoken=... node .../journey.mjs   (against a running one)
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
  const env = { ...process.env, ROCKET_PORT: '8580', ROCKET_LAYOUT_PORT: '8581', ROCKET_SIMS_PORT: '8582' };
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
    setTimeout(() => failed(new Error(`the app did not start: ${out.slice(-600)}`)), 180000).unref();
  });
}

const wait = (page, ms) => page.waitForTimeout(ms);
const want = (ok, missing) => {
  if (!ok) throw new Error(missing);
};
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const tool = async (page, name) => {
  await page.getByText(name, { exact: true }).first().click();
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
    const before = await pages(page);
    want(before >= 12, `the chip's hierarchy shows ${before} pages`);
    await shot('chip');
    await page.mouse.dblclick(760, 462); // inside the digital block at the opening zoom, clear of its note
    await wait(page, 8000);
    await shot('digital');
    want(/Schematic Editor/.test(await page.title()), `the double-click left the schematic: ${await page.title()}`);
    want((await pages(page)) > before, 'no sheets from Yosys inside digital (no new pages in the hierarchy)');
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
    await tool(page, 'IC Layout');
    await wait(page, 4000);
    await shot('layout');
    want((await page.locator('iframe').count()) === 0, "IC Layout is still our own web page in a frame, not KiCad's shell");
    await tool(page, 'Inspect');
    await page.getByText(/Design Rules Checker/).first().click();
    await wait(page, 1500);
    await page.getByRole('button', { name: /Run DRC/ }).first().click();
    await page.waitForFunction(() => /Engine DRC: (PASS|FAIL|ERROR)/.test(document.body.innerText), null, { timeout: 40000 });
    await shot('drc');
    want((await bodyText(page)).includes('Engine DRC: PASS'), 'the untouched demo layout does not pass the engine DRC');
    await page.keyboard.press('Escape');
    const lvs = button(page, 'Compare Layout with Schematic (LVS)');
    want((await lvs.count()) > 0, 'no LVS button in the layout (pcb-icm-2)');
    await lvs.click();
    await page.waitForFunction(() => /LVS:? (PASS|FAIL)/.test(document.body.innerText), null, { timeout: 40000 });
    await shot('lvs');
  }],
  ['plots and Simulator', 'pcb-icm-26', async (page, shot) => {
    await openSchematic(page);
    want((await page.locator('[data-tool-id="placePlot"]').count()) > 0, 'no Place Plot button (pcb-icm-2)');
    await tool(page, 'Inspect');
    await page.getByText(/^Simulator/).first().click();
    await wait(page, 5000);
    await shot('simulator');
    const run = button(page, 'Run Simulation');
    want((await run.count()) > 0, 'the Simulator did not open');
    await run.click();
    await wait(page, 30000);
    await shot('simulated');
    const text = await bodyText(page);
    want(!/__\w+|error|failed/i.test(text) && /V\(\/?v(out|filt)\)/i.test(text), "the chip's analog half does not simulate in KiCad's Simulator");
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

const url = await start();
const browser = await chromium.launch({ headless: true, executablePath: chrome });
const results = await Promise.all(
  PARTS.map(async ([name, owner, part], index) => {
    const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
    const shot = (step) => page.screenshot({ path: path.join(shots, `${index + 1}-${step}.png`) });
    const began = Date.now();
    let why = '';
    try {
      await page.goto(url);
      await page.getByText('Schematic Editor').first().waitFor({ timeout: 45000 });
      await wait(page, 1500);
      await Promise.race([part(page, shot), new Promise((_, no) => setTimeout(() => no(new Error('over 75 s')), 75000).unref())]);
    } catch (error) {
      why = error.message.split('\n')[0];
      await shot('red').catch(() => {});
    }
    await context.close().catch(() => {});
    return `${why ? 'RED  ' : 'GREEN'} ${name} (${Math.round((Date.now() - began) / 1000)} s)${why ? `: ${why}  [owner ${owner}]` : ''}`;
  }),
);
await browser.close();
if (app) process.kill(-app.pid);
const report = `${execFileSync('git', ['-C', repo, 'log', '-1', '--format=%h %s'], { encoding: 'utf8' })}${results.join('\n')}\n`;
fs.writeFileSync(path.join(shots, 'journey.txt'), report);
console.log(`${report}screenshots: ${shots}`);
process.exit(results.some((r) => r.startsWith('RED')) ? 1 : 0);
