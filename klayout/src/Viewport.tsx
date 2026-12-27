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
    // The page owns the view while it moves: the picture it has is shifted and scaled at once, and
    // KLayout is asked for a sharp one of the newest place only, one request at a time.
    type Box = ViewportState['box'];
    let shown: Box | null = null; // the area on screen, um
    let picture: { image: ImageBitmap; box: Box } | null = null;
    let unsent = false; // `shown` moved and the server has not been told
    let asked = 0; // when the request in flight went out, ms; 0: none
    let moving = 0; // until when pictures do not set the view, ms
    let settle: ReturnType<typeof setTimeout> | undefined;
    let painting = false;
    let panning: { x: number; y: number } | null = null;
    let arrived = 0;
    let drawn = 0; // the newest picture taken: never an older one after it
    let onScreen = true;
    // mounted but not looked at (another editor's frame): no pictures, and no say over the view's size
    const visible = () => stage.clientWidth > 1 && stage.checkVisibility({ visibilityProperty: true });
    const raw = /\/\/(127\.0\.0\.1|localhost)[:/]/.test(latest.current.url);

    const send = (msg: string, more: object = {}) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ msg, ...more }));
    };
    const wheelAt = (x: number, y: number, dy: number, more: object = {}) =>
      send('wheel', { x, y, dx: 0, dy, b: 0, k: 0, ...more });
    let following = () => {};
    const command = (name: string, arg?: unknown) => {
      if (!MODES.includes(name)) following();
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
    const paint = () => {
      painting = false;
      if (!picture || !shown) return;
      const [l, b, r, t] = shown;
      const [pl, pb, pr, pt] = picture.box;
      const sx = surface.width / (r - l);
      const sy = surface.height / (t - b);
      context.fillStyle = '#08080a';
      context.fillRect(0, 0, surface.width, surface.height);
      context.drawImage(picture.image, (pl - l) * sx, (t - pt) * sy, (pr - pl) * sx, (pt - pb) * sy);
      surface.dataset.view = shown.join(' '); // for tests
    };
    const schedule = () => {
      if (!painting) {
        painting = true;
        requestAnimationFrame(paint);
      }
    };
    /** Tell the server where the page is, if it is free to draw it. */
    const flush = (now = false) => {
      if (!unsent || !shown || (!now && asked && performance.now() - asked < 400)) return;
      unsent = false;
      asked = performance.now();
      send('view', { box: shown });
    };
    const moved_to = (box: Box) => {
      shown = box;
      unsent = true;
      moving = performance.now() + 250;
      surface.dataset.moves = String(Number(surface.dataset.moves ?? 0) + 1);
      schedule();
      flush();
      clearTimeout(settle);
      // still again: the newest place is drawn, and the state says where it is
      settle = setTimeout(() => {
        flush(true);
        if (shown) send('view', { box: shown, seq: ++seq });
      }, 200);
    };

    following = () => {
      unsent = false;
      moving = 0;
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
      if (width < 2 || height < 2 || !visible()) return onScreen ? watching(false) : undefined;
      if (!onScreen) watching(true);
      // setting a canvas size clears it, even to the size it has
      if (surface.width !== width || surface.height !== height) {
        surface.width = width;
        surface.height = height;
      }
      send('resize', { width, height });
      shown = null; // the next picture says what a window of this shape shows
    };
    const watching = (on: boolean) => {
      onScreen = on;
      send('frames', { raw, on });
    };

    const connect = () => {
      if (!latest.current.url) return setProblem(gone);
      const link = (socket = new WebSocket(latest.current.url));
      link.binaryType = 'arraybuffer';
      link.onopen = () => {
        asked = 0;
        watching(visible());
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
          const data = event.data as ArrayBuffer;
          if (data.byteLength < 48 || new DataView(data).getUint32(0) !== 0x4b4c4631) return; // not yet framed
          const order = ++arrived;
          const head = new DataView(data, 0, 48);
          const [isRaw, width, height] = [4, 8, 12].map((at) => head.getUint32(at, true)) as [number, number, number];
          const box = [16, 24, 32, 40].map((at) => head.getFloat64(at, true)) as Box;
          let source: Blob | ImageData;
          if (isRaw) {
            const words = new Uint32Array(data, 48); // blue, green, red, alpha -> red, green, blue
            for (let i = 0; i < words.length; i++) {
              const v = words[i]!;
              words[i] = 0xff000000 | (v & 0xff00) | ((v >>> 16) & 0xff) | ((v & 0xff) << 16);
            }
            source = new ImageData(new Uint8ClampedArray(data, 48), width, height);
          } else source = new Blob([new Uint8Array(data, 48)], { type: 'image/png' });
          const image = await createImageBitmap(source);
          if (order < drawn || closed) return image.close();
          drawn = order;
          picture?.image.close();
          picture = { image, box };
          asked = 0;
          if (!shown || (!unsent && !panning && performance.now() > moving)) shown = box;
          schedule();
          flush();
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
      if (event.button !== 0) {
        panning = at(event); // middle or right drag pans, as in KiCad
        return;
      }
      flush(true); // the click means what is on screen
      mouse('mouse_move', event, 0);
      mouse('mouse_pressed', event, 1);
    };
    const hover = (event: PointerEvent) => {
      const point = at(event);
      if (panning) {
        if (!shown) return;
        const [l, b, r, t] = shown;
        const dx = ((point.x - panning.x) * (r - l)) / surface.width;
        const dy = ((point.y - panning.y) * (t - b)) / surface.height;
        panning = point;
        moved_to([l - dx, b + dy, r - dx, t + dy]);
        return;
      }
      if (shown) {
        const [left, bottom, right, top] = shown;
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
        panning = null;
      } else {
        mouse('mouse_move', event, 1);
        mouse('mouse_released', event, 0);
      }
    };
    const double = (event: MouseEvent) => mouse('mouse_dblclick', event, 1); // ends a path or polygon
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (!shown) return;
      const point = at(event);
      const [l, b, r, t] = shown;
      const factor = event.deltaY > 0 ? 1.2 : 1 / 1.2;
      const [fx, fy] = [point.x / surface.width, point.y / surface.height];
      const [x, y] = [l + fx * (r - l), t - fy * (t - b)]; // under the pointer: it stays there
      const [w, h] = [(r - l) * factor, (t - b) * factor];
      moved_to([x - fx * w, y - (1 - fy) * h, x + (1 - fx) * w, y + fy * h]);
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
    const look = setInterval(() => visible() !== onScreen && resize(), 200);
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
    // The project watcher saw files change (server/watch_page.js): the server reloads if it draws one
    const changed = (event: Event) => {
      const { files } = (event as CustomEvent<{ files?: { name: string }[] }>).detail;
      if ((files ?? []).some((file) => file.name.toLowerCase().endsWith('.gds'))) send('changed');
    };
    window.addEventListener('rocket:files', changed);
    connect();
    return () => {
      window.removeEventListener('rocket:drc', drc);
      window.removeEventListener('rocket:zoom', go);
      window.removeEventListener('rocket:files', changed);
      closed = true;
      watcher.disconnect();
      clearInterval(look);
      surface.removeEventListener('pointerdown', down);
      surface.removeEventListener('pointermove', hover);
      surface.removeEventListener('pointerup', up);
      surface.removeEventListener('dblclick', double);
      surface.removeEventListener('wheel', wheel);
      surface.removeEventListener('contextmenu', noMenu);
      stage.removeEventListener('keydown', key);
      clearTimeout(settle);
      picture?.image.close();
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
