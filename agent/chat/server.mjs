// SPDX-License-Identifier: MIT
// The agent server ZIRO's chat pane talks to (ai/protocol.ts is the wire format), served by
// the app's own server under /agent. It runs the person's Claude Code with no tools but the
// schematic ones: the model calls a tool here (MCP), the call goes down the chat reply to the
// page, the page runs it in the open editor and posts the result back.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const text = (description) => ({ type: 'string', description });
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required });

const ZSCH = `Edit the schematic on screen. All lines of one call are ONE undo step, so put everything one request needs into a single call. Lines (";" starts a comment; positions in mm on a 1.27 mm grid):
sym REF Lib:Part [@x,y] [r0|r90|r180|r270] [mx|my] [val="..."] [fp=Lib:Name]   add a part, or edit the part that already has REF (e.g. sym R1 Device:R val="4k7"); "R?" numbers itself
net NAME REF.PIN ...        connect pins
nc REF.PIN ...              mark pins not connected
del REF ...                 delete parts
del label NAME [@x,y]       delete a label
del strays                  delete wires and labels connected to nothing
note "TEXT" @x,y            add a text note
in "SHEET" | in root        following lines edit that sheet (path like "Power/Reg")
Read the schematic first; use the library names it shows.`;

const TOOLS = [
  ['read_schematic', 'The open schematic as text, with its sheet hierarchy.', schema({ sheet: text('sheet name, "root", or a path like "Power/Reg"; default the one on screen') })],
  ['apply_zsch', ZSCH, schema({ zsch: text('the lines') }, ['zsch'])],
  ['run_erc', "The editor's electrical rules check on the schematic as it stands.", schema()],
  ['view_schematic', 'A picture of the sheet on screen.', schema()],
  ['undo_schematic', 'Undo the last edit.', schema()],
  ['search_symbols', 'Search the symbol libraries; the best hits list their pins.', schema({ query: text('what to look for') }, ['query'])],
  ['search_footprints', 'Search the footprint libraries.', schema({ query: text('what to look for') }, ['query'])],
].map(([name, description, inputSchema]) => ({ name, description, inputSchema }));

const SYSTEM = `You are the assistant docked beside a KiCad schematic editor. The person may be new to electronics: answer briefly, in plain words. Your only tools act on the schematic that is open in their window. Change it only when they ask, make the whole change in one apply_zsch call, and then say what you changed. Never invent component values, pin numbers or datasheet facts: if you do not know, say so. You cannot save files; the person saves with Ctrl+S.`;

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

  // Claude Code's side: MCP over plain HTTP. Only the process we started knows the key.
  async function mcp(req, res, key) {
    const turn = turns.get(key);
    if (!turn || req.headers.origin) return json(res, 404);
    if (req.method !== 'POST') return json(res, 405);
    const { id, method, params } = await body(req);
    if (id === undefined) return json(res, 202);
    const reply = (result) => json(res, 200, { jsonrpc: '2.0', id, result });
    if (method === 'initialize')
      return reply({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'schematic', version: '0.1' } });
    if (method === 'ping') return reply({});
    if (method === 'tools/list') return reply({ tools: TOOLS });
    if (method === 'tools/call') {
      if (!TOOLS.some((t) => t.name === params.name)) return reply({ content: [{ type: 'text', text: 'no such tool' }], isError: true });
      const call = randomUUID();
      const answer = new Promise((resolve) => waiting.set(call, resolve));
      turn.calls.add(call);
      turn.send({ type: 'tool', id: call, name: params.name, args: params.arguments ?? {} });
      const out = await answer;
      turn.calls.delete(call);
      const content = [{ type: 'text', text: String(out.text ?? '') }];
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
    const turn = { send, calls: new Set(), child: null };
    turns.set(key, turn);

    const args = [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--mcp-config', JSON.stringify({ mcpServers: { schematic: { type: 'http', url: `http://127.0.0.1:${port}/agent/mcp/${key}` } } }),
      '--strict-mcp-config', '--setting-sources', '', '--tools', '', '--allowedTools', 'mcp__schematic',
      '--permission-mode', 'dontAsk', '--system-prompt', SYSTEM,
    ];
    const model = ask.model || process.env.ROCKET_CHAT_MODEL;
    if (model && /^[\w.[\]-]+$/.test(model)) args.push('--model', model);
    if (ask.sessionId && /^[\w-]+$/.test(ask.sessionId)) args.push('--resume', ask.sessionId);

    const env = { ...process.env };
    delete env.CLAUDECODE;
    delete env.CLAUDE_CODE_ENTRYPOINT;
    const child = spawn('claude', args, { cwd: home, env, stdio: ['pipe', 'pipe', 'pipe'] });
    turn.child = child;

    let buffer = '';
    let errors = '';
    let ended = false;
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
        else if (s.type === 'content_block_start' && s.content_block.type === 'tool_use') send({ type: 'status', text: 'writing a tool call' });
        else if (s.type === 'content_block_delta' && s.delta.type === 'text_delta') send({ type: 'text', text: s.delta.text });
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
    const finish = (problem) => {
      if (!turns.delete(key)) return;
      for (const id of turn.calls) waiting.get(id)?.({ text: 'the chat turn ended', isError: true });
      if (problem) send({ type: 'error', message: problem });
      send({ type: 'done' });
      res.end();
    };
    child.on('error', (error) => finish(`Claude Code did not start: ${error.message}`));
    child.on('close', (code) => finish(ended ? null : `Claude Code stopped (${code}). ${errors.trim()}`));
    res.on('close', () => child.kill()); // the person pressed stop, or closed the window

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
        (key ? mcp(req, res, key) : page(req, res)).catch((error) => {
          if (!res.headersSent) json(res, 400, { error: error.message });
          else res.end();
        });
      });
    },
  };
}
