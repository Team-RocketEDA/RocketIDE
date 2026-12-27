// SPDX-License-Identifier: MIT
// The agent server ZIRO's chat pane talks to (ai/protocol.ts is the wire format), served by
// the app's own server under /agent. It runs the person's Claude Code with no tools but the
// window's: the model calls a tool here (MCP), the call goes down the chat reply to the page,
// the page runs it in the open editor and posts the result back.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createChecks, line } from './checks.mjs';

// The tools are the page's (ai/tools.ts) and come with each turn. The IC layout's are not here:
// they are the layout server's own (klayout/server/viewport.py), added to the turn as "chip".
const toolList = (tools) =>
  (Array.isArray(tools) ? tools : [])
    .filter((t) => /^[a-z_0-9]{1,64}$/.test(t?.name) && typeof t.description === 'string' && t.inputSchema?.type === 'object')
    .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));

const system = (project, chip, chipName) => `You are the assistant of RocketEDA, an app to design chips and circuit boards, docked at the side of its window. The open project is ${project ? `"${project}"` : 'none'}. The person may be new to electronics: answer briefly, in plain words.
Your tools act on what is open in their window. window_state says which project and editor are up, open_editor switches, read_checks reads the checks.${chip ? ' For the chip layout, first open_editor ic_layout so the person sees your work, then use the chip tools (look, add, delete, ...). Draw at once, without asking back: pick sensible places and sizes and say them. When you have changed the chip, the app itself runs DRC, LVS and simulation after your answer: do not run them yourself and do not claim their result. run_checks is for when the person asks for a check.' : chipName ? ` You edit only the open project: the chip layout tools belong to "${chipName}" and are here only while it is open. If asked to change it, ask the person to open "${chipName}" first.` : ''}
Change things only when asked, then say what you changed. Every edit is visible and the person can undo it. Never invent component values, pin numbers or datasheet facts: if you do not know, say so. You cannot save files; the person saves with Ctrl+S.`;

const RUN_CHECKS = {
  name: 'run_checks',
  description: 'Run DRC, LVS and simulation together on the chip drawing as it is on screen.',
  inputSchema: { type: 'object', properties: {} },
};

// A chip job (a folder with AGENTS.md): ordinary Claude Code in it with its ordinary tools, held by
// its own sandbox. No network, writes only in the job, the home folder unreadable but for the tools.
// Project settings are not read: they could turn the sandbox off.
export function agentArgs(job) {
  const user = os.homedir();
  const readable = [job, path.resolve(import.meta.dirname, '../..'), ...[process.env.PDK_ROOT || path.join(user, '.local/share/pdk'),
    process.env.ROCKET_ENGINE, process.env.ROCKET_WORKSPACE, path.join(user, 'tools/oss-cad-suite'), ...(process.env.ROCKET_SANDBOX_READ ?? '').split(':')].filter(Boolean)];
  const settings = {
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      allowUnsandboxedCommands: false,
      autoAllowBashIfSandboxed: true,
      filesystem: { denyRead: [user], allowRead: readable },
    },
    permissions: {
      allow: ['Bash', `Read(/${job}/**)`, `Edit(/${job}/**)`, 'mcp__rocket', 'mcp__chip'],
      deny: [`Edit(/${job}/.claude/**)`, `Edit(/${job}/.mcp.json)`, `Edit(/${job}/build)`, `Edit(/${job}/check)`, 'WebFetch', 'WebSearch'],
    },
  };
  return ['--settings', JSON.stringify(settings), '--tools', 'Bash,Read,Edit,Write,Glob,Grep',
    '--append-system-prompt', fs.readFileSync(path.join(job, 'AGENTS.md'), 'utf8') +
      (process.env.ROCKET_WORKSPACE ? `\nThe design workspace with stages and standards is ${process.env.ROCKET_WORKSPACE} (read only); its AGENTS.md starts it.` : '')];
}

// What ./build says about itself (out/stages.json), told to the page as each step changes.
function watchStages(job, turn) {
  const file = path.join(job, 'out', 'stages.json');
  const told = new Map();
  let run = null;
  const since = Date.now();
  const look = () => {
    let got;
    try {
      if (fs.statSync(file).mtimeMs < since) return; // an earlier build's steps are not this turn's
      got = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return;
    }
    if (got.run !== run) told.clear();
    run = got.run;
    for (const stage of got.stages) {
      if (told.get(stage.name) === stage.state) continue;
      told.set(stage.name, stage.state);
      turn.send({ type: 'stage', run, ...stage });
      const took = stage.state === 'running' ? 'running...' : `${stage.state}, ${stage.seconds} s${stage.detail ? `. ${stage.detail.split('\n')[0]}` : ''}`;
      turn.send({ type: 'text', text: `\n- ${stage.name}: ${took}\n` });
    }
  };
  const timer = setInterval(look, 1000);
  return () => {
    clearInterval(timer);
    look();
  };
}

const found = () => {
  try {
    execFileSync('claude', ['--version'], { stdio: 'ignore', timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
};

const body = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 32e6) req.destroy(new Error('too large'));
      else chunks.push(c);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (error) {
        reject(error);
      }
    });
    req.on('error', reject);
  });

const json = (res, status, value) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(value === undefined ? '' : JSON.stringify(value));
};

export function chatVitePlugin({ port, hosts }) {
  const turns = new Map(); // secret key in the MCP address -> the chat reply in progress
  const waiting = new Map(); // tool call id -> resolve
  const engine = found();
  // Claude Code starts in an empty folder of its own, so it reads no project's instructions.
  // Always the same one: it files conversations by folder, and a chat is resumed after a restart.
  const home = path.join(os.homedir(), '.cache', 'rocket-chat');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  process.on('exit', () => {
    for (const turn of turns.values()) turn.child?.kill();
  });

  const view = Number(process.env.ROCKET_VIEW_PORT) || 0; // the layout server, on the person's shared session

  const checks = createChecks({ view, sims: Number(process.env.ROCKET_SIMS_PORT) || 8272 });

  // Only the open project is edited: the layout server draws one, and its tools work only while the
  // page says that one is on screen. Asked again at every call, so a switch in mid-turn counts.
  async function served() {
    try {
      const got = await fetch(`http://127.0.0.1:${view}/api/info`, { signal: AbortSignal.timeout(2000) });
      return (await got.json()).project;
    } catch {
      return null;
    }
  }

  async function ask_page(turn, event) {
    const id = randomUUID();
    const answer = new Promise((resolve) => waiting.set(id, resolve));
    turn.calls.add(id);
    turn.send({ ...event, id });
    const out = await answer;
    turn.calls.delete(id);
    return out;
  }

  const onScreen = async (turn) => String((await ask_page(turn, { type: 'whereami' })).text ?? '');

  // The layout server's MCP, passed on. Listing is free; a call needs its project on screen.
  async function chipMcp(req, res, key) {
    const turn = turns.get(key);
    if (!turn || req.headers.origin) return json(res, 404);
    if (req.method !== 'POST') return json(res, 405);
    const message = await body(req);
    if (message.method === 'tools/call') {
      const [name, open] = [await served(), await onScreen(turn)];
      if (name !== open) {
        const text = `Nothing done: the open project is "${open}", and these tools edit only the chip project "${name}". Ask the person to open "${name}" first.`;
        return json(res, 200, { jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text }], isError: true } });
      }
    }
    if (message.id === undefined) return json(res, 202);
    const passed = await fetch(`http://127.0.0.1:${view}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify(message),
      signal: AbortSignal.timeout(200_000),
    });
    return json(res, passed.status, await passed.json());
  }

  async function drc() {
    try {
      const response = await fetch(`http://127.0.0.1:${view}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'drc', arguments: {} } }),
        signal: AbortSignal.timeout(180_000),
      });
      return `IC layout DRC: ${(await response.json()).result.content[0].text}`;
    } catch {
      return 'IC layout DRC: this project has no IC layout open.';
    }
  }

  // All three checks, told to the page as they end. One event each for the pane's block, and a line
  // of text so that the result is read even without it.
  async function check(turn) {
    turn.send({ type: 'status', text: 'running DRC, LVS and simulation' });
    turn.send({ type: 'text', text: '\n\n**Checks**\n' });
    const results = await checks.run((event) => {
      turn.send({ type: 'check', ...event });
      if (event.state === 'done') turn.send({ type: 'text', text: `\n- ${line(event)}` });
    }, turn.stop.signal);
    turn.checked = results[0].revision;
    return results;
  }

  // Claude Code's side: MCP over plain HTTP. Only the process we started knows the key.
  async function mcp(req, res, key) {
    const turn = turns.get(key);
    if (!turn || req.headers.origin) return json(res, 404);
    if (req.method !== 'POST') return json(res, 405);
    const { id, method, params } = await body(req);
    if (id === undefined) return json(res, 202);
    const reply = (result) => json(res, 200, { jsonrpc: '2.0', id, result });
    if (method === 'initialize')
      return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'rocket', version: '0.1' } });
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: turn.chip ? [...turn.tools, RUN_CHECKS] : turn.tools });
    if (method === 'tools/call' && params.name === RUN_CHECKS.name && turn.chip) {
      const results = await check(turn);
      return reply({ content: [{ type: 'text', text: results.map(line).join('\n') }] });
    }
    if (method === 'tools/call') {
      if (!turn.tools.some((t) => t.name === params.name)) return reply({ content: [{ type: 'text', text: 'no such tool' }], isError: true });
      const call = randomUUID();
      const answer = new Promise((resolve) => waiting.set(call, resolve));
      turn.calls.add(call);
      turn.send({ type: 'tool', id: call, name: params.name, args: params.arguments ?? {} });
      const out = await answer;
      turn.calls.delete(call);
      let said = String(out.text ?? '');
      if (params.name === 'read_checks' && view) {
        const name = await served();
        if (name && name === (await onScreen(turn))) said += `\n${await drc()}`;
      }
      const content = [{ type: 'text', text: said }];
      if (out.imagePng) content.push({ type: 'image', data: out.imagePng, mimeType: 'image/png' });
      return reply({ content, isError: !!out.isError });
    }
    return json(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `no method ${method}` } });
  }

  // The page's side: one turn of the chat, answered as one JSON event per line.
  async function chat(req, res) {
    const ask = await body(req);
    res.setHeader('Content-Type', 'application/x-ndjson');
    res.setHeader('Cache-Control', 'no-store');
    res.flushHeaders();
    const send = (event) => res.writableEnded || res.write(`${JSON.stringify(event)}\n`);
    const key = randomUUID();
    const turn = { send, calls: new Set(), child: null, tools: toolList(ask.tools), chip: false, checked: null, stop: new AbortController() };
    turns.set(key, turn);

    const project = String(ask.project ?? '').replace(/[^\w .()-]/g, '').slice(0, 80);
    const mcpServers = { rocket: { type: 'http', url: `http://127.0.0.1:${port}/agent/mcp/${key}` } };
    const chipName = view ? await served() : null;
    const chipOpen = !!chipName && chipName === String(ask.project ?? '');
    turn.chip = chipOpen;
    const before = chipOpen ? await checks.revision() : null;
    if (chipOpen) mcpServers.chip = { type: 'http', url: `http://127.0.0.1:${port}/agent/chip/${key}` };

    const args = [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--mcp-config', JSON.stringify({ mcpServers }),
      '--strict-mcp-config', '--setting-sources', '', '--permission-mode', 'dontAsk',
    ];
    const root = chipOpen ? (await checks.state()).root : null;
    const job = root && fs.existsSync(path.join(root, 'AGENTS.md')) ? root : null;
    if (job) args.push(...agentArgs(job));
    else args.push('--tools', '', '--allowedTools', 'mcp__rocket,mcp__chip', '--system-prompt', system(project, chipOpen, chipName));
    const model = ask.model || process.env.ROCKET_CHAT_MODEL;
    if (model && /^[\w.[\]-]+$/.test(model)) args.push('--model', model);
    if (ask.sessionId && /^[\w-]+$/.test(ask.sessionId)) args.push('--resume', ask.sessionId);

    const env = { ...process.env };
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    if (job) {
      env.BASH_DEFAULT_TIMEOUT_MS = env.BASH_MAX_TIMEOUT_MS = '1800000';
      env.ROCKET_APP = path.resolve(import.meta.dirname, '../..');
    }
    const child = spawn('claude', args, { cwd: job ?? home, env, stdio: ['pipe', 'pipe', 'pipe'] });
    const unwatch = job ? watchStages(job, turn) : () => {};
    turn.child = child;

    let buffer = '';
    let errors = '';
    let ended = false;
    let shown = false;
    let said = false;
    let call = null; // tokens of the model call in progress
    const usage = (u = {}) => ({
      input: u.input_tokens ?? 0,
      output: u.output_tokens ?? 0,
      cacheRead: u.cache_read_input_tokens ?? 0,
      cacheWrite: u.cache_creation_input_tokens ?? 0,
    });
    const read = (line) => {
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        return;
      }
      if (e.type === 'system' && e.subtype === 'init') send({ type: 'session', sessionId: e.session_id, model: e.model });
      else if (e.type === 'stream_event') {
        const s = e.event;
        if (s.type === 'message_start') call = usage(s.message?.usage);
        else if (s.type === 'content_block_start' && s.content_block.type === 'thinking') send({ type: 'status', text: 'thinking' });
        else if (s.type === 'content_block_start' && s.content_block.type === 'tool_use') {
          if (!shown && s.content_block.name?.startsWith('mcp__chip__')) {
            shown = true;
            send({ type: 'show', editor: 'ic_layout' });
          }
          send({ type: 'status', text: 'writing a tool call' });
        }
        else if (s.type === 'content_block_start' && s.content_block.type === 'text') {
          if (said) send({ type: 'text', text: '\n\n' });
        }
        else if (s.type === 'content_block_delta' && s.delta.type === 'text_delta') {
          said = true;
          send({ type: 'text', text: s.delta.text });
        }
        else if (s.type === 'message_delta' && call) call.output = s.usage?.output_tokens ?? call.output;
        else if (s.type === 'message_stop' && call) send({ type: 'usage-live', ...call });
      } else if (e.type === 'result') {
        ended = true;
        send({ type: 'usage', ...usage(e.usage), costUsd: e.total_cost_usd ?? 0 });
        if (e.is_error) send({ type: 'error', message: e.result || e.errors?.join('; ') || e.subtype });
      }
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      for (let n = buffer.indexOf('\n'); n >= 0; n = buffer.indexOf('\n')) {
        read(buffer.slice(0, n));
        buffer = buffer.slice(n + 1);
      }
    });
    child.stderr.on('data', (chunk) => (errors = (errors + chunk).slice(-2000)));
    const finish = async (problem) => {
      if (!turns.delete(key)) return;
      unwatch();
      for (const id of turn.calls) waiting.get(id)?.({ text: 'the chat turn ended', isError: true });
      if (problem) send({ type: 'error', message: problem });
      // the chip changed in this turn and these shapes were not checked yet: check them now
      const after = chipOpen && !turn.stop.signal.aborted ? await checks.revision() : null;
      if (after && after !== before && after !== turn.checked) await check(turn).catch((e) => send({ type: 'error', message: `checks did not run: ${e.message}` }));
      send({ type: 'done' });
      res.end();
    };
    child.on('error', (error) => finish(`Claude Code did not start: ${error.message}`));
    child.on('close', (code) => finish(ended ? null : `Claude Code stopped (${code}). ${errors.trim()}`));
    res.on('close', () => {
      // the person pressed stop, or closed the window: nothing keeps running
      turn.stop.abort();
      child.kill();
    });

    child.stdin.on('error', () => {});
    const pictures = (ask.images ?? []).map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } }));
    const content = [...pictures, { type: 'text', text: String(ask.message ?? '') }];
    child.stdin.end(`${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
  }

  async function page(req, res) {
    // Loopback is not enough: any web page open on this computer can reach it. Only ours may.
    const { host, origin } = req.headers;
    const site = req.headers['sec-fetch-site'];
    const ours = hosts.includes(host) && (origin ? origin === `http://${host}` : req.method === 'GET') && (!site || site === 'same-origin');
    if (!ours) return json(res, 403, { error: 'not this app' });
    if (req.url === '/health') return json(res, 200, { ok: engine, engine: engine ? 'claude-code' : null });
    if (req.url === '/link') {
      // the pane's standing line, for tools called from outside the chat: none yet
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(': open\n\n');
      return;
    }
    if (req.method === 'POST' && req.headers['content-type']?.startsWith('application/json')) {
      if (req.url === '/chat') return chat(req, res);
      if (req.url === '/tool-result') {
        const result = await body(req);
        const resolve = waiting.get(result.id);
        waiting.delete(result.id);
        resolve?.(result);
        return json(res, resolve ? 200 : 404, {});
      }
    }
    return json(res, 404);
  }

  return {
    name: 'rocket-chat',
    configureServer(server) {
      server.middlewares.use('/agent', (req, res) => {
        const key = /^\/mcp\/([\w-]+)$/.exec(req.url)?.[1];
        const chip = /^\/chip\/([\w-]+)$/.exec(req.url)?.[1];
        (key ? mcp(req, res, key) : chip ? chipMcp(req, res, chip) : page(req, res)).catch((error) => {
          if (!res.headersSent) json(res, 400, { error: error.message });
          else res.end();
        });
      });
    },
  };
}
