// SPDX-License-Identifier: GPL-3.0-or-later
// The viewport contract drawn by KLayout: pictures from viewport.py (kweb's server) on a canvas,
// input back to it. No bar, menu or button here: the editor's shell sends the commands.
import { useEffect, useRef, useState } from 'react';
import { DialogShim } from '../../common/dialog_shim.js';

export interface ViewportLayer {
  name: string;
  layer: number;
  datatype: number;
  visible: boolean;
  colour: string;
  active: boolean;
  swatch: string; // a picture of the colour and fill pattern, as a data: address
}
export interface ViewportCell {
  name: string;
  id: number;
  children: ViewportCell[];
}
export interface ViewportState {
  file: string;
  box: [number, number, number, number]; // um: left, bottom, right, top
  size: [number, number];
  mode: string;
  dirty: boolean;
  cell: string;
  cells: ViewportCell[];
  layer: string;
  widthUm: number;
  gridUm: number;
  depth: number;
  layers: ViewportLayer[];
  selection: { layer: string; bbox_nm: number[] }[];
  markers: number[][]; // nm
}
export interface ViewportApi {
  open(gds: string): void;
  save(gds?: string): void;
  command(name: string, arg?: unknown): void;
  layers(): ViewportLayer[];
  setLayer(name: string, look: { visible?: boolean; colour?: string; opacity?: number }): void;
  markers(boxesNm: number[][]): void;
  /** A toolbar button's id; false when this viewport has no such thing. */
  action(id: string): boolean;
}

// Toolbar ids -> commands. The KiCad ids are the ones ZIRO's buttons already carry.
const ACTIONS: Record<string, string> = {
  select: 'select',
  selectSetRect: 'select',
  selectSetLasso: 'select',
  move: 'move',
  moveTool: 'move',
  stretch: 'partial',
  editPoints: 'partial',
  box: 'box',
  drawRectangle: 'box',
  polygon: 'polygon',
  drawPolygon: 'polygon',
  wire: 'path',
  drawLine: 'path',
  routeSingleTrack: 'path',
  label: 'text',
  placeCell: 'instance',
  ruler: 'ruler',
  measureTool: 'ruler',
  delete: 'delete',
  deleteTool: 'delete',
  undo: 'undo',
  redo: 'redo',
  save: 'save',
  refresh: 'refresh',
  rotate: 'rotate',
  rotateCCW: 'rotate',
  rotateCW: 'rotateCW',
  mirror: 'mirror',
  mirrorH: 'mirror',
  mirrorV: 'mirrorV',
  placeText: 'text',
  placeFootprint: 'instance',
  zoomTool: 'zoomSelection',
  zoomRedraw: 'redraw',
  zoomIn: 'zoomIn',
  zoomOut: 'zoomOut',
  zoomFit: 'zoomFit',
  zoomFitObjects: 'zoomFit',
  zoomSelection: 'zoomSelection',
};
// Tools are KLayout's modes, chosen through kweb
const MODES = ['select', 'move', 'partial', 'box', 'polygon', 'path', 'text', 'instance', 'ruler'];
const KEYS: Record<string, string> = {
  Escape: 'escape',
  Delete: 'delete',
  Backspace: 'delete',
  m: 'move',
  Home: 'zoomFit',
};

// What the server sends: kweb's layer list and our session's state
interface WireLayer {
  id: number;
  name: string;
  s: string; // "68/20@1"
  v: boolean;
  c: number;
  img: string;
}
type Wire = Omit<ViewportState, 'layers' | 'cells'> & { msg: string; ack: number; layers: WireLayer[] };

interface Props {
  url: string; // ws://127.0.0.1:<port>/ws
  gds: string; // relative to the server's project folder
  onReady?: (api: ViewportApi) => void;
  onState?: (state: ViewportState) => void; // selection, layers, dirty: the "changed" events
  onCursor?: (xNm: number, yNm: number) => void;
  onMessage?: (text: string) => void;
}

export default function KLayoutViewport(props: Props) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef(props);
  latest.current = props;
  // Said over the drawing area until there is a picture to trust: never an empty canvas as the chip.
  const [problem, setProblem] = useState('Opening the layout...');
  // What the server said, on the drawing: a save or an error is never silent
  const [notice, setNotice] = useState('');
  const [refused, setRefused] = useState(''); // the file a save was refused for
  const commands = useRef<(name: string) => void>(() => {});

  useEffect(() => {
    const stage = host.current!;
    const surface = canvas.current!;
    const context = surface.getContext('2d')!;
    let socket: WebSocket | undefined;
    let state: ViewportState | null = null;
    let cells: ViewportCell[] = [];
    const ids = new Map<string, number>(); // layer name -> kweb's layer id
    let closed = false;
    const gone = "KLayout's layout server is not running, so this layout cannot be shown or edited. See rocket-view.log in the temporary folder, then start the app again.";
    let seq = 0;
    // One view change in flight: wheel and drag events that arrive meanwhile are added up.
    let waiting = 0;
    let zoom: { x: number; y: number; dy: number } | null = null;
    let pan: { x: number; y: number } | null = null;
    let panning = false;

    const send = (msg: string, more: object = {}) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ msg, ...more }));
    };
    const wheelAt = (x: number, y: number, dy: number, more: object = {}) =>
      send('wheel', { x, y, dx: 0, dy, b: 0, k: 0, ...more });
    const command = (name: string, arg?: unknown) => {
      if (MODES.includes(name)) return send('mode_select', { mode: name });
      switch (name) {
        case 'open':
        case 'save':
          return send(name, { file: arg });
        case 'redraw':
          return send('resize', { width: surface.width, height: surface.height });
        case 'escape':
          return send('keydown', { k: 27 });
        case 'refresh':
          return send('reload');
        case 'zoomFit':
          return send('zoom-f');
        case 'zoomIn':
        case 'zoomOut':
          return wheelAt(surface.width / 2, surface.height / 2, name === 'zoomIn' ? -120 : 120);
        case 'goto':
          return send(name, { box: arg });
        case 'markers':
          return send(name, { boxes: arg });
        case 'activeLayer':
          return send(name, { name: arg });
        case 'setLayer': {
          const look = arg as { name: string; visible?: boolean; colour?: string; opacity?: number };
          if (look.visible !== undefined) send('layer-v', { id: ids.get(look.name), value: look.visible });
          if (look.colour !== undefined || look.opacity !== undefined) send(name, look);
          return;
        }
        default:
          return send(name, { value: arg });
      }
    };
    commands.current = command;
    const say = (text: string) => {
      setNotice(text);
      latest.current.onMessage?.(text);
    };
    const move = () => {
      if (waiting) return;
      if (zoom) {
        wheelAt(zoom.x, zoom.y, zoom.dy, { seq: (waiting = ++seq) });
        zoom = null;
      } else if (pan) {
        send('mouse_move', { ...pan, b: 4, k: 0, seq: (waiting = ++seq) });
        pan = null;
      }
    };

    const api: ViewportApi = {
      open: (gds) => command('open', gds),
      save: (gds) => command('save', gds),
      command,
      layers: () => state?.layers ?? [],
      setLayer: (name, look) => command('setLayer', { name, ...look }),
      markers: (boxes) => command('markers', boxes),
      action: (id) => {
        const name = ACTIONS[id];
        if (name) command(name);
        return Boolean(name);
      },
    };

    const resize = () => {
      const width = Math.round(stage.clientWidth * devicePixelRatio);
      const height = Math.round(stage.clientHeight * devicePixelRatio);
      if (width < 2 || height < 2) return;
      // setting a canvas size clears it, even to the size it has
      if (surface.width !== width || surface.height !== height) {
        surface.width = width;
        surface.height = height;
      }
      send('resize', { width, height });
    };

    const connect = () => {
      if (!latest.current.url) return setProblem(gone);
      const link = (socket = new WebSocket(latest.current.url));
      link.binaryType = 'blob';
      link.onopen = () => {
        waiting = 0;
        resize();
        command('open', latest.current.gds);
        latest.current.onReady?.(api);
      };
      link.onclose = () => {
        state = null;
        if (closed) return;
        setProblem(gone);
        setTimeout(connect, 1000);
      };
      link.onmessage = async (event) => {
        if (typeof event.data !== 'string') {
          const image = await createImageBitmap(event.data);
          context.drawImage(image, 0, 0, surface.width, surface.height);
          image.close();
          surface.dataset.frames = String(Number(surface.dataset.frames ?? 0) + 1);
          return;
        }
        const message = JSON.parse(event.data);
        if (message.msg === 'loaded' || message.msg === 'reloaded') cells = message.hierarchy;
        if (message.msg === 'changedOnDisk') setRefused(message.file);
        if (message.msg === 'toast') say(message.text);
        if (message.msg === 'agent') say(`Agent: ${message.text}`);
        if (message.msg === 'error') {
          say(message.details);
          if (!state) setProblem(message.details); // it could not open the file
        }
        if (message.msg !== 'state') return;
        const wire = message as Wire;
        for (const layer of wire.layers) ids.set(layer.name, layer.id);
        state = {
          ...wire,
          cells,
          layers: wire.layers
            .filter((layer) => layer.name)
            .map((layer) => {
              const [number = 0, datatype = 0] = layer.s.split('@')[0]!.split('/').map(Number);
              return {
                name: layer.name,
                layer: number,
                datatype,
                visible: layer.v,
                colour: `#${(layer.c & 0xffffff).toString(16).padStart(6, '0')}`,
                active: layer.name === wire.layer,
                swatch: `data:image/png;base64,${layer.img}`,
              };
            }),
        };
        setProblem('');
        surface.dataset.selected = state.selection.map((s) => s.layer).join(' '); // for tests
        surface.dataset.dirty = String(state.dirty);
        latest.current.onState?.(state);
        if (waiting && message.ack >= waiting) {
          waiting = 0;
          move();
        }
      };
    };

    const at = (event: MouseEvent) => {
      const rect = surface.getBoundingClientRect();
      return {
        x: (event.clientX - rect.left) * devicePixelRatio,
        y: (event.clientY - rect.top) * devicePixelRatio,
      };
    };
    const bits = (event: MouseEvent) =>
      (event.shiftKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.altKey ? 4 : 0);
    const mouse = (msg: string, event: MouseEvent, buttons: number) =>
      send(msg, { ...at(event), b: buttons, k: bits(event) });

    let moved = 0; // the last hover sent, ms: KLayout needs the position, not every step of it
    const down = (event: PointerEvent) => {
      stage.focus();
      surface.setPointerCapture(event.pointerId);
      panning = event.button !== 0; // middle or right drag pans, as in KiCad: KLayout's middle drag
      mouse('mouse_move', event, 0);
      mouse('mouse_pressed', event, panning ? 4 : 1);
    };
    const hover = (event: PointerEvent) => {
      const point = at(event);
      if (panning) {
        pan = point;
        move();
        return;
      }
      if (state) {
        const [left, bottom, right, top] = state.box;
        latest.current.onCursor?.(
          Math.round((left + (point.x / surface.width) * (right - left)) * 1000),
          Math.round((top - (point.y / surface.height) * (top - bottom)) * 1000),
        );
      }
      if (performance.now() - moved < 40) return;
      moved = performance.now();
      mouse('mouse_move', event, event.buttons & 1);
    };
    const up = (event: PointerEvent) => {
      if (panning) {
        panning = false;
        pan = null;
        mouse('mouse_move', event, 4);
        mouse('mouse_released', event, 4);
      } else {
        mouse('mouse_move', event, 1);
        mouse('mouse_released', event, 0);
      }
    };
    const double = (event: MouseEvent) => mouse('mouse_dblclick', event, 1); // ends a path or polygon
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const dy = event.deltaY > 0 ? 120 : -120;
      zoom = { ...at(event), dy: Math.max(-480, Math.min(480, (zoom?.dy ?? 0) + dy)) };
      move();
    };
    const key = (event: KeyboardEvent) => {
      const ctrl = event.ctrlKey || event.metaKey;
      const name = ctrl
        ? { z: 'undo', y: 'redo', s: 'save' }[event.key.toLowerCase()]
        : KEYS[event.key];
      if (!name) return;
      event.preventDefault();
      event.stopPropagation(); // KiCad's board behind must not act on it too
      command(name);
    };
    const noMenu = (event: Event) => event.preventDefault();

    surface.addEventListener('pointerdown', down);
    surface.addEventListener('pointermove', hover);
    surface.addEventListener('pointerup', up);
    surface.addEventListener('dblclick', double);
    surface.addEventListener('wheel', wheel, { passive: false });
    surface.addEventListener('contextmenu', noMenu);
    stage.addEventListener('keydown', key);
    const watcher = new ResizeObserver(resize);
    watcher.observe(stage);
    // The engine's findings, in nm as in the GDS (the shell's DRC dialog lists the same ones)
    const drc = (event: Event) => {
      const { findings } = (event as CustomEvent<{ findings?: { boxes?: number[][] }[] }>).detail;
      api.markers((findings ?? []).flatMap((finding) => finding.boxes ?? []));
    };
    window.addEventListener('rocket:drc', drc);
    // A line clicked in the DRC or LVS dialog: [x0, y0, x1, y1] in nm
    const go = (event: Event) => {
      const [x0, y0, x1, y1] = (event as CustomEvent<number[]>).detail.map((v) => v / 1000);
      command('goto', [x0! - 1, y0! - 1, x1! + 1, y1! + 1]);
    };
    window.addEventListener('rocket:zoom', go);
    connect();
    return () => {
      window.removeEventListener('rocket:drc', drc);
      window.removeEventListener('rocket:zoom', go);
      closed = true;
      watcher.disconnect();
      surface.removeEventListener('pointerdown', down);
      surface.removeEventListener('pointermove', hover);
      surface.removeEventListener('pointerup', up);
      surface.removeEventListener('dblclick', double);
      surface.removeEventListener('wheel', wheel);
      surface.removeEventListener('contextmenu', noMenu);
      stage.removeEventListener('keydown', key);
      socket?.close(); // none was opened when there is no server to reach
    };
  }, [props.url, props.gds]);

  useEffect(() => {
    if (!notice) return;
    const gone = setTimeout(() => setNotice(''), 8000);
    return () => clearTimeout(gone);
  }, [notice]);

  const answer = (command: string | null) => {
    setRefused('');
    if (command) commands.current(command);
  };

  return (
    <div
      ref={host}
      tabIndex={0}
      data-testid="klayout-viewport"
      style={{ position: 'absolute', inset: 0, zIndex: 5, outline: 'none', background: '#08080a' }}
    >
      <canvas ref={canvas} style={{ width: '100%', height: '100%', display: 'block', cursor: 'crosshair' }} />
      {notice && !problem && (
        <div role="status" style={{ position: 'absolute', left: 8, bottom: 8, maxWidth: '90%', padding: '4px 8px', background: '#202028', color: '#e8e8e8', pointerEvents: 'none' }}>
          {notice}
        </div>
      )}
      {refused && (
        <DialogShim title="File changed on disk" resizable={false} onClose={() => answer(null)}>
          <div className="ze-msgdlg-body">
            <div className="ze-msgdlg-text">
              <div className="ze-msgdlg-message">{refused} changed on disk since it was opened. Nothing was saved.</div>
              <div className="ze-msgdlg-extended">
                Reload from disk drops your unsaved edits. Save as a copy keeps them in a new file beside it.
              </div>
            </div>
          </div>
          <div className="ze-msgdlg-buttons">
            <button type="button" className="ze-btn" onClick={() => answer('loadDisk')}>Reload from disk</button>
            <button type="button" className="ze-btn" onClick={() => answer('saveCopy')}>Save as a copy</button>
            <button type="button" className="ze-btn primary" onClick={() => answer(null)}>Cancel</button>
          </div>
        </DialogShim>
      )}
      {problem && (
        <div role="alert" style={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', padding: 24, textAlign: 'center', background: '#08080a', color: '#e8e8e8' }}>
          {problem}
        </div>
      )}
    </div>
  );
}
