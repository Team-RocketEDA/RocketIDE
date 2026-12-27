// SPDX-License-Identifier: GPL-3.0-or-later
// The Code window: the schematic's blocks, a Monaco editor, Run, and a Python terminal. It talks to
// codeMiddleware (server.mjs) with the token the app was started with.
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import 'monaco-editor/esm/vs/basic-languages/python/python.contribution';
import 'monaco-editor/esm/vs/basic-languages/systemverilog/systemverilog.contribution';
import 'monaco-editor/esm/vs/editor/editor.all.js';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import { useCallback, useEffect, useRef, useState } from 'react';
import { reportUnsaved } from '../agent/approve/unsaved.js';
import { lastRequest, onOpenRequest, openRocketWindow, type OpenRequest } from '../designer/src/rocket/windows.js';
import { cone } from './cone.js';
import DesignView, { type Design, type DesignBlock } from './DesignView.js';
import { verilogChecks } from '../engine/bridge/checks.js';
import { applyPorts, differs, missing, type Port } from './livepins.js';

type Block = { name: string; level: number; sheet: string; source: string | null; module: string | null; kind: string };
type Project = { name: string; top: string | null; blocks: Block[]; sources: string[] };

(globalThis as { MonacoEnvironment?: unknown }).MonacoEnvironment = { getWorker: () => new EditorWorker() };

// The app is loaded with #codetoken=…; the server's page script keeps it for this window (server.mjs).
const token = () => sessionStorage.getItem('codetoken') ?? '';

async function call<T>(route: string, body?: unknown): Promise<T> {
  const response = await fetch(route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'x-code-token': token(), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `${response.status}`);
  return data as T;
}

type Ports = { ok: true; modules: Record<string, Port[]> } | { ok: false; line: number; message: string };

/** A file open in the editor: its text model, what is on disk, and the ports of its last good reading. */
type Open = { model: monaco.editor.ITextModel; disk: string; ports: Record<string, Port[]> };

type DesignAnswer = { ok: true; view: Design; files: Record<string, string> } | { ok: false; line: number; message: string };
/** The design on screen; `old` says why it no longer follows the code. */
type Shown = { view: Design; files: Record<string, string>; old: string | null };

/** One of theme.css's colours, for Monaco and xterm, which take no CSS variables. */
const themeColour = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();
const monacoTheme = () => {
  monaco.editor.defineTheme('rocket', {
    base: 'vs-dark',
    inherit: true,
    rules: [],
    colors: {
      'editor.background': themeColour('bg'),
      'editor.foreground': themeColour('text'),
      'editorLineNumber.foreground': themeColour('muted'),
      'editorLineNumber.activeForeground': themeColour('text'),
      'editorCursor.foreground': themeColour('accent'),
      'editor.selectionBackground': `${themeColour('accent')}24`, // 24 = 14 %
      'editor.lineHighlightBorder': themeColour('border'),
      'editorWidget.background': themeColour('raised'),
      'editorWidget.border': themeColour('border'),
    },
  });
  return 'rocket';
};
const terminalTheme = () => ({
  background: themeColour('bg'),
  foreground: themeColour('text'),
  cursor: themeColour('accent'),
  selectionBackground: `${themeColour('accent')}24`,
  red: themeColour('red'),
  green: themeColour('green'),
  yellow: themeColour('amber'),
});

const language = (path: string) => (path.endsWith('.py') ? 'python' : 'systemverilog');
const style = {
  root: { display: 'flex', flexDirection: 'column', height: '100%', width: '100%', background: 'var(--bg)', color: 'var(--text)', font: '13px system-ui, sans-serif', overflow: 'hidden' },
  bar: { display: 'flex', gap: 8, alignItems: 'center', padding: '4px 8px', background: 'var(--surface)', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap' },
  button: { background: 'var(--raised)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: 3, padding: '2px 12px', cursor: 'pointer' },
} as const;

export default function CodeWindow({ active }: { active: boolean }): JSX.Element {
  const [project, setProject] = useState<Project | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [status, setStatus] = useState('');
  const [bad, setBad] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const termHost = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const files = useRef(new Map<string, Open>());
  const current = useRef<string | null>(null);
  const projectRef = useRef<Project | null>(null);
  const terminalId = useRef<string | null>(null);
  /** Ports that were typed here and put on the sheet: an undone one comes back with the next reading. */
  const typed = useRef(new Set<string>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [chosen, setChosen] = useState<string | null>(null);

  const [shown, setShown] = useState<Shown | null>(null);
  const shownRef = useRef<Shown | null>(null);
  shownRef.current = shown;
  const [lit, setLit] = useState<ReadonlySet<string>>(new Set());
  const [zoom, setZoom] = useState(1);
  /** Set by − and +: a resize then leaves the zoom alone until Fit. */
  const ownZoom = useRef(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  /** The block a click picked: what the two cone buttons start from. */
  const [picked, setPicked] = useState<string | null>(null);
  const [taken, setTaken] = useState<ReadonlySet<string> | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  const marks = useRef<monaco.editor.IEditorDecorationsCollection | null>(null);

  // what Approve refuses on, and what closing the window offers to save
  useEffect(() => {
    const dirty = () => [...files.current].filter(([, o]) => o.model.getValue() !== o.disk);
    return reportUnsaved(
      'code',
      () => dirty().map(([file]) => file),
      async () => {
        for (const [file, open] of dirty()) {
          const text = open.model.getValue();
          // one refused (changed on disk) must not stop the others
          await call('/code/file', { path: file, text, base: open.disk })
            .then(() => (open.disk = text))
            .catch((e: Error) => say(e.message, true));
        }
      },
    );
  }, []);

  const say = useCallback((text: string, failed = false) => {
    setStatus(text);
    setBad(failed);
  }, []);

  /** The zoom that shows the whole drawing in its pane, down to what is still readable. */
  const fit = useCallback(() => {
    const box = pane.current;
    const view = shownRef.current?.view;
    if (!box?.clientWidth || !view || ownZoom.current) return;
    const whole = Math.min((box.clientWidth - 4) / (view.width + 16), (box.clientHeight - 4) / (view.height + 16));
    setZoom(Math.max(0.7, Math.min(2, whole)));
  }, []);

  // Fit again when the drawing or the size of its pane changes.
  useEffect(() => {
    if (!pane.current) return;
    const watch = new ResizeObserver(fit);
    watch.observe(pane.current);
    fit();
    return () => watch.disconnect();
  }, [shown?.view, fit]);

  const scale = (by: number) => {
    ownZoom.current = true;
    setZoom((z) => z * by);
  };

  /** Draws a module from Yosys; a text that does not read keeps the last drawing and says it is old. */
  const draw = useCallback(
    async (module: string, file?: string) => {
      const text = file ? files.current.get(file)?.model.getValue() : undefined;
      const answer = await call<DesignAnswer>('/code/design', { module, path: file, text });
      if (answer.ok) {
        if (shownRef.current?.view.module !== answer.view.module) ownZoom.current = false;
        setShown({ view: answer.view, files: answer.files, old: null });
        setLit(new Set());
        setTaken(null);
        setPicked(null);
        marks.current?.clear();
        return true;
      }
      const why = `line ${answer.line}: ${answer.message}`;
      setShown((now) => now && { ...now, old: why });
      say(`Yosys, ${why}`, true);
      return false;
    },
    [say],
  );

  /** Reads the text with Yosys; on success the block's pins follow what changed in its ports. */
  const read = useCallback(
    async (file: string) => {
      const open = files.current.get(file);
      if (!open || file.endsWith('.py')) return;
      const version = open.model.getVersionId();
      const result = await call<Ports>('/code/ports', { path: file, text: open.model.getValue() });
      if (open.model.getVersionId() !== version) return; // typed on: the next pause reads it
      const onScreen = shownRef.current;
      // The drawing follows the code of any file it was read from.
      if (onScreen && Object.values(onScreen.files).includes(file)) void draw(onScreen.view.module, file).catch((e: Error) => say(e.message, true));
      if (!result.ok) {
        const line = Math.min(Math.max(result.line, 1), open.model.getLineCount());
        monaco.editor.setModelMarkers(open.model, 'yosys', [
          { severity: monaco.MarkerSeverity.Error, message: result.message, startLineNumber: line, endLineNumber: line, startColumn: 1, endColumn: open.model.getLineMaxColumn(line) },
        ]);
        say(`Yosys, line ${line}: ${result.message} (schematic unchanged)`, true);
        return;
      }
      monaco.editor.setModelMarkers(open.model, 'yosys', []);
      const notes: string[] = [];
      for (const block of projectRef.current?.blocks ?? []) {
        const module = block.source === file ? block.module : null;
        const before = module ? open.ports[module] : undefined;
        const after = module ? result.modules[module] : undefined;
        if (!before || !after) continue;
        for (const port of after) if (!before.some((p) => p.name === port.name)) typed.current.add(port.name);
        const again = missing(block.name, after, typed.current);
        if (!differs(before, after) && !again.length) continue;
        const changes = await applyPorts(block.name, before, after, again);
        if (changes.length) notes.push(`${block.name}: ${changes.join(', ')}`);
      }
      open.ports = { ...open.ports, ...result.modules };
      say(notes.length ? `Schematic updated. ${notes.join('; ')}` : 'Yosys reads it: OK');
    },
    [draw, say],
  );

  const show = useCallback(
    async (file: string, line?: number) => {
      let open = files.current.get(file);
      if (!open) {
        const { text } = await call<{ text: string }>(`/code/file?path=${encodeURIComponent(file)}`);
        const ports = file.endsWith('.py') ? null : await call<Ports>('/code/ports', { path: file, text });
        const model = monaco.editor.createModel(text, language(file));
        open = { model, disk: text, ports: ports?.ok ? ports.modules : {} };
        files.current.set(file, open);
        let pause: number | undefined;
        model.onDidChangeContent(() => {
          window.clearTimeout(pause);
          pause = window.setTimeout(() => {
            queue.current = queue.current.then(() => read(file)).catch((e: Error) => say(e.message, true));
          }, 700);
        });
      }
      current.current = file;
      setPath(file);
      editor.current?.setModel(open.model);
      if (line) {
        editor.current?.revealLineInCenter(line);
        editor.current?.setPosition({ lineNumber: line, column: 1 });
        editor.current?.focus();
      }
    },
    [read, say],
  );

  // A file changed on disk by someone else is read again, unless it holds unsaved typing.
  useEffect(() => {
    const changed = async (event: Event) => {
      for (const { name, version } of (event as CustomEvent<{ files: { name: string; version: string | null }[] }>).detail.files) {
        const open = files.current.get(name);
        if (!open || !version) continue;
        const { text } = await call<{ text: string }>(`/code/file?path=${encodeURIComponent(name)}`);
        if (text === open.disk) continue; // our own save
        if (open.model.getValue() !== open.disk) {
          window.dispatchEvent(new CustomEvent('rocket:note', { detail: `${name} changed on disk. Your unsaved edits are kept.` }));
          continue;
        }
        open.disk = text;
        const view = editor.current?.getModel() === open.model ? editor.current?.saveViewState() : null;
        open.model.setValue(text);
        if (view) editor.current?.restoreViewState(view);
      }
    };
    const listen = (event: Event) => void changed(event).catch((e: Error) => say(e.message, true));
    window.addEventListener('rocket:files', listen);
    return () => window.removeEventListener('rocket:files', listen);
  }, [say]);

  /** Lights blocks, and their lines in the file on screen. */
  const light = useCallback((blocks: DesignBlock[], files: Record<string, string>) => {
    setLit(new Set(blocks.map((b) => b.id)));
    setTaken(null);
    setPicked(blocks.length === 1 ? blocks[0]!.id : null);
    const lines = blocks.flatMap((b) => b.lines).filter((l) => files[l.file] === current.current);
    marks.current?.set(lines.map((l) => ({ range: new monaco.Range(l.start, 1, l.end, 1), options: { isWholeLine: true, className: 'rk-lit', linesDecorationsClassName: 'rk-lit-edge' } })));
  }, []);

  const pick = useCallback(
    async (id: string | null) => {
      const now = shownRef.current;
      if (!now) return;
      const block = now.view.blocks.find((b) => b.id === id);
      if (!block) return light([], now.files);
      const first = block.lines[0]; // the smallest range
      if (first && now.files[first.file] && now.files[first.file] !== current.current) await show(now.files[first.file]!);
      light([block], now.files);
      if (first) editor.current?.revealLineInCenterIfOutsideViewport(first.start);
      say(first ? `${block.label}: line ${first.start}${first.end > first.start ? ` to ${first.end}` : ''}` : `${block.label}: Yosys gives no line for this one`);
    },
    [light, say, show],
  );

  /** Lights what feeds the picked block, or what it drives, up to the registers. */
  const walk = (way: 'feeds' | 'drives') => {
    const now = shownRef.current;
    const start = now?.view.blocks.find((b) => b.id === picked);
    if (!now || !start) return;
    const { nodes, wires } = cone(now.view, start.id, way);
    const blocks = now.view.blocks.filter((b) => nodes.has(b.id));
    light(blocks, now.files);
    setLit(nodes);
    setTaken(wires);
    setPicked(start.id); // the other button starts from the same block
    const others = blocks.length - 1;
    say(`${way === 'feeds' ? 'What feeds' : 'What'} ${start.label}${way === 'drives' ? ' drives' : ''}: ${others} block${others === 1 ? '' : 's'}, stopping at registers`);
  };

  const openBlock = useCallback(
    async (block: DesignBlock) => {
      const now = shownRef.current;
      if (!now) return;
      if (block.goesDown && block.sub) return void (await draw(block.sub));
      // A sub-block with nothing to go into opens its own code; any other block, its line.
      if (block.sub) {
        const { at } = await call<{ at: { path: string; line: number } | null }>(`/code/locate?name=${encodeURIComponent(block.sub)}`);
        if (at) return show(at.path, at.line);
      }
      const first = block.lines[0];
      if (first && now.files[first.file]) await show(now.files[first.file]!, first.start);
      else say(`${block.label}: Yosys gives no line for this one`);
    },
    [draw, say, show],
  );

  const save = useCallback(async () => {
    const file = current.current;
    const open = file ? files.current.get(file) : undefined;
    if (!file || !open) return;
    const text = open.model.getValue();
    if (text !== open.disk) await call('/code/file', { path: file, text, base: open.disk });
    open.disk = text;
    say(`Saved ${file}`);
  }, [say]);

  const screen = useRef<Terminal | null>(null);
  const run = useCallback(async () => {
    setTerminalOpen(true);
    try {
      await save();
      const file = current.current;
      const verilog = !!file && /\.s?v$/.test(file);
      if (verilog) {
        // Verilog is checked by rocket-engine (lint, testbench), printed here under the terminal
        say(`Checking ${file}...`);
        const lines = await verilogChecks(file);
        screen.current?.write(`\r\n${lines.join('\r\n')}\r\n`);
        say(`Checked ${file}`);
      }
      if (terminalId.current) {
        const script = file && !verilog ? `run(${JSON.stringify(file)}); ` : '';
        await call('/code/terminal/input', { id: terminalId.current, data: `${script}sims()\r` });
      }
    } catch (e) {
      say((e as Error).message, true);
    }
  }, [save, say]);

  useEffect(() => {
    const made = monaco.editor.create(host.current!, { theme: monacoTheme(), automaticLayout: true, minimap: { enabled: false }, fontSize: 13, model: null });
    editor.current = made;
    marks.current = made.createDecorationsCollection();
    // The other way round: the cursor on a line lights the blocks that came from it.
    const moved = made.onDidChangeCursorPosition((e) => {
      const now = shownRef.current;
      if (!now || e.reason !== monaco.editor.CursorChangeReason.Explicit) return;
      const hit = now.view.blocks.filter((b) => b.lines.some((l) => now.files[l.file] === current.current && l.start <= e.position.lineNumber && e.position.lineNumber <= l.end));
      light(hit, now.files);
      say(`line ${e.position.lineNumber}: ${hit.map((b) => b.label).join(', ') || 'no block came from it'}`);
    });
    made.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save().catch((e: Error) => say(e.message, true)));
    const load = () =>
      call<Project>('/code/project').then((loaded) => {
        projectRef.current = loaded;
        setProject(loaded);
        return loaded;
      });
    // Another window asks for a block's source: {block} or {module} by name, or {path, line}.
    const open = async (request: OpenRequest | undefined): Promise<boolean> => {
      const detail = request?.detail as { block?: string; module?: string; design?: string; path?: string; line?: number } | undefined;
      if (detail?.design) {
        const { at } = await call<{ at: { path: string; line: number } | null }>(`/code/locate?name=${encodeURIComponent(detail.design)}`);
        if (at) await show(at.path, at.line);
        await draw(detail.design);
        return true;
      }
      const name = detail?.block ?? detail?.module;
      if (detail?.path) await show(detail.path, detail.line);
      else if (name) {
        const { at } = await call<{ at: { path: string; line: number } | null }>(`/code/locate?name=${encodeURIComponent(name)}`);
        if (at) await show(at.path, at.line);
        else say(`${name}: no source file for this block yet`);
      } else return false;
      return true;
    };
    const stopListening = onOpenRequest((request) => {
      if (request.kind === 'code') void open(request).catch((e: Error) => say(e.message, true));
    });
    load()
      .then(async (loaded) => {
        if (await open(lastRequest('code'))) return;
        const first = loaded.blocks.find((b) => b.kind === 'digital')?.source ?? loaded.sources[0];
        if (first) await show(first);
      })
      .catch((e: Error) => say(`Code server not connected: ${e.message}`, true));
    const saved = () => void load().catch(() => undefined);
    window.addEventListener('rocket:saved', saved);
    // Sources someone else added or removed: the list follows, and the first one opens if none is.
    const listed = (event: Event) => {
      const { files: changed } = (event as CustomEvent<{ files: { name: string; version: string | null }[] }>).detail;
      if (!changed.some((f) => /\.(s?v|py)$/.test(f.name) && (!f.version || !projectRef.current?.sources.includes(f.name)))) return;
      load()
        .then(async (loaded) => {
          if (!current.current && loaded.sources[0]) await show(loaded.sources[0]);
        })
        .catch((e: Error) => say(e.message, true));
    };
    window.addEventListener('rocket:files', listed);
    return () => {
      stopListening();
      moved.dispose();
      window.removeEventListener('rocket:saved', saved);
      window.removeEventListener('rocket:files', listed);
      made.dispose();
      for (const one of files.current.values()) one.model.dispose();
      files.current.clear();
    };
  }, [draw, light, save, say, show]);

  useEffect(() => {
    if (active) editor.current?.layout();
  }, [active]);

  const startTerminal = useCallback(() => {
    const term = new Terminal({ fontSize: 13, theme: terminalTheme(), cursorBlink: true });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(termHost.current!);
    screen.current = term;
    fit.fit();
    // the line sims() ends with opens the plot tab
    term.registerLinkProvider({
      provideLinks(y, found) {
        const at = term.buffer.active.getLine(y - 1)?.translateToString(true).indexOf('Open plots') ?? -1;
        found(at < 0 ? undefined : [{ text: 'Open plots', range: { start: { x: at + 1, y }, end: { x: at + 10, y } }, activate: () => openRocketWindow({ kind: 'plots' }) }]);
      },
    });
    const stop = new AbortController();
    const send = (route: string, body: object) => {
      if (terminalId.current) void call(route, { id: terminalId.current, ...body }).catch(() => undefined);
    };
    let typing: Promise<unknown> = Promise.resolve();
    // One request at a time, so keys arrive in the order they were typed.
    term.onData((data) => {
      typing = typing.then(() => call('/code/terminal/input', { id: terminalId.current, data })).catch(() => undefined);
    });
    term.onResize(({ cols, rows }) => send('/code/terminal/size', { cols, rows }));
    const watch = new ResizeObserver(() => {
      if (termHost.current?.clientHeight) fit.fit();
    });
    watch.observe(termHost.current!);
    void (async () => {
      const response = await fetch('/code/terminal', {
        method: 'POST',
        headers: { 'x-code-token': token() },
        body: JSON.stringify({ cols: term.cols, rows: term.rows }),
        signal: stop.signal,
      });
      if (!response.ok || !response.body) return term.write('Terminal not connected.\r\n');
      terminalId.current = response.headers.get('x-terminal-id');
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        term.write(value);
      }
      term.write('\r\n[session ended]\r\n');
    })().catch(() => undefined);
    return () => {
      stop.abort();
      watch.disconnect();
      term.dispose();
      terminalId.current = null;
    };
  }, []);

  // One tick late: React's development double mount would otherwise dispose a terminal xterm is still opening.
  useEffect(() => {
    let end: (() => void) | undefined;
    const soon = window.setTimeout(() => (end = startTerminal()), 0);
    return () => {
      window.clearTimeout(soon);
      end?.();
    };
  }, [startTerminal]);

  /** A click selects. A double-click goes down into a block with blocks inside, else opens its source. */
  const row = (key: string, label: string, indent: number, hint: string, dim: boolean, go: () => void) => (
    <div
      key={key}
      title={hint}
      onClick={() => setChosen(key)}
      onDoubleClick={go}
      style={{ padding: '2px 6px', paddingLeft: 8 + indent * 12, cursor: 'default', userSelect: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', opacity: dim ? 0.45 : 1, background: key === chosen ? 'var(--accent-soft)' : undefined }}
    >
      {label}
    </div>
  );
  const openSource = (file: string, name?: string) => {
    const go = name
      ? call<{ at: { path: string; line: number } | null }>(`/code/locate?name=${encodeURIComponent(name)}`).then(({ at }) => show(at?.path ?? file, at?.line))
      : show(file);
    void go.catch((e: Error) => say(e.message, true));
  };

  return (
    // Keys typed here are for the code and the terminal, not the schematic's hotkeys.
    <div style={style.root} data-rocketeda="code" onKeyDown={(e) => e.stopPropagation()} onKeyUp={(e) => e.stopPropagation()}>
      <div style={style.bar}>
        <button type="button" style={style.button} onClick={() => void run()}>▶ Run</button>
        <button type="button" style={style.button} onClick={() => void save().catch((e: Error) => say(e.message, true))}>Save</button>
        <b>{path ?? 'no file'}</b>
        <span style={{ color: bad ? 'var(--red)' : 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{status}</span>
      </div>
          {shown && (
            <div style={{ flex: 5, minHeight: 0, display: 'flex', flexDirection: 'column', borderBottom: '1px solid var(--border)' }}>
              <div style={{ ...style.bar, gap: 5, overflowX: 'auto', flex: 'none' }}>
                <b>Design: {shown.view.module}</b>
                <span>{shown.view.blocks.length} blocks</span>
                {(['feeds', 'drives'] as const).map((way) => (
                  <button key={way} type="button" style={{ ...style.button, padding: '2px 8px', opacity: picked ? 1 : 0.45 }} disabled={!picked} title={picked ? 'stops at registers' : 'click a block first'} onClick={() => walk(way)}>
                    {way === 'feeds' ? 'What feeds it' : 'What it drives'}
                  </button>
                ))}
                <button type="button" style={style.button} onClick={() => scale(0.8)}>−</button>
                <button type="button" style={style.button} onClick={() => scale(1.25)}>+</button>
                <button type="button" style={style.button} onClick={() => { ownZoom.current = false; fit(); }}>Fit</button>
                <button type="button" style={style.button} onClick={() => setShown(null)} title="close the drawing">✕</button>
                {shown.old && <span style={{ color: 'var(--amber)' }}>old drawing: {shown.old}</span>}
              </div>
              <div ref={pane} style={{ flex: 1, overflow: 'auto', opacity: shown.old ? 0.55 : 1 }}>
                <DesignView design={shown.view} lit={lit} taken={taken} zoom={zoom} onPick={(id) => void pick(id)} onOpen={(b) => void openBlock(b)} />
              </div>
            </div>
          )}
      <div style={{ display: 'flex', flex: 3, minHeight: 0 }}>
        <div style={{ width: 170, flex: 'none', overflow: 'auto', background: 'var(--surface)', borderRight: '1px solid var(--border)' }}>
          <div style={{ padding: '4px 8px', opacity: 0.6 }}>BLOCKS</div>
          {project?.blocks.map((b, i) => {
            // What is inside a Verilog module comes from Yosys (the NETLIST list), not from drawn boxes.
            if (b.level && project.blocks.slice(0, i).findLast((a) => a.level < b.level)?.module) return null;
            const goesDown = (project.blocks[i + 1]?.level ?? 0) > b.level;
            const hint = goesDown ? 'double-click to go down' : (b.source ?? 'no source yet');
            // A digital block with a module goes down into its Design view, not to hand-grouped boxes.
            if (goesDown && b.module && b.source)
              return row(`${b.sheet}:${b.name}`, `▸ ${b.name}`, b.level, 'double-click: Design view from Yosys', false, () => {
                const source = b.source!;
                void show(source).then(() => draw(b.module!)).catch((e: Error) => say(e.message, true));
              });
            return row(`${b.sheet}:${b.name}`, goesDown ? `▸ ${b.name}` : b.name, b.level, hint, !goesDown && !b.source, () => {
              if (goesDown) openRocketWindow({ kind: 'schematic', beside: 'code', detail: { block: b.name } });
              else if (b.source) openSource(b.source, b.name);
              else say(`${b.name}: no source file for this block yet`);
            });
          })}
          {shown && (
            <>
              <div style={{ padding: '8px 8px 4px', opacity: 0.6 }}>NETLIST: {shown.view.module} ({shown.view.blocks.length})</div>
              {shown.view.blocks.map((b) => (
                <div key={b.id} onClick={() => void pick(b.id)} onDoubleClick={() => void openBlock(b)} style={{ padding: '2px 6px 2px 20px', cursor: 'default', userSelect: 'none', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', background: lit.has(b.id) ? 'var(--amber-soft)' : undefined }}>
                  {b.label}
                </div>
              ))}
            </>
          )}
          <div style={{ padding: '8px 8px 4px', opacity: 0.6 }}>FILES</div>
          {project?.sources.map((f) => row(f, f.split('/').pop()!, 0, f, false, () => openSource(f)))}
        </div>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
          <style>{'.rk-lit{background:var(--amber-soft)}.rk-lit-edge{background:var(--amber);width:4px!important}'}</style>
          <div ref={host} style={{ flex: 1, minHeight: 0 }} />
        </div>
      </div>
      <div style={{ ...style.bar, cursor: 'pointer', userSelect: 'none', borderTop: '1px solid var(--border)', flex: 'none' }} onClick={() => setTerminalOpen((open) => !open)}>
        {terminalOpen ? '▾' : '▸'} Terminal
      </div>
      {/* Closed, it keeps its size out of sight: xterm cannot open in a box without one. */}
      <div style={{ flex: terminalOpen ? 2 : 'none', height: terminalOpen ? undefined : 0, minHeight: 0, overflow: 'hidden', background: 'var(--bg)' }}>
        <div ref={termHost} style={{ height: '100%', minHeight: 120, padding: 4, boxSizing: 'border-box' }} />
      </div>
    </div>
  );
}
