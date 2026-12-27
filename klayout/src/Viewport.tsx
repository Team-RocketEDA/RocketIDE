// SPDX-License-Identifier: GPL-3.0-or-later
// The viewport contract drawn by KLayout: pictures from server.py on a canvas, input back to it.
// No bar, menu or button here: KiCad's shell sends the commands (action() takes KiCad's tool ids).
import { useEffect, useRef, useState } from 'react';

export interface ViewportLayer {
  name: string;
  visible: boolean;
  colour: string;
  active: boolean;
}
export interface ViewportState {
  file: string;
  box: [number, number, number, number]; // um: left, bottom, right, top
  size: [number, number];
  mode: string;
  dirty: boolean;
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
  /** One of KiCad's toolbar ids; false when this viewport has no such thing. */
  action(id: string): boolean;
}

// KiCad's toolbar ids -> KLayout
const ACTIONS: Record<string, string> = {
  selectSetRect: 'select',
  selectSetLasso: 'select',
  moveTool: 'move',
  editPoints: 'partial',
  drawRectangle: 'box',
  drawPolygon: 'polygon',
  drawLine: 'path',
  routeSingleTrack: 'path',
  measureTool: 'ruler',
  deleteTool: 'delete',
  undo: 'undo',
  redo: 'redo',
  save: 'save',
  zoomIn: 'zoomIn',
  zoomOut: 'zoomOut',
  zoomFit: 'zoomFit',
  zoomFitObjects: 'zoomFit',
};
const KEYS: Record<string, string> = {
  Escape: 'escape',
  Delete: 'delete',
  Backspace: 'delete',
  m: 'move',
  Home: 'zoomFit',
};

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
  const marks = useRef<SVGSVGElement>(null);
  const latest = useRef(props);
  latest.current = props;
  // Said over the drawing area until there is a picture to trust: never an empty canvas as the chip.
  const [problem, setProblem] = useState('Opening the layout...');

  useEffect(() => {
    const stage = host.current!;
    const surface = canvas.current!;
    const context = surface.getContext('2d')!;
    let socket: WebSocket;
    let state: ViewportState | null = null;
    let closed = false;
    const gone = "KLayout's layout server is not running, so this layout cannot be shown or edited. See rocket-view.log in the temporary folder, then start the app again.";
    let seq = 0;
    // One view change in flight: wheel and drag events that arrive meanwhile are added up.
    let waiting = 0;
    let zoom: { x: number; y: number; factor: number } | null = null;
    let pan: { dx: number; dy: number } | null = null;
    let panFrom: { x: number; y: number } | null = null;

    const send = (message: object) => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
    };
    const command = (name: string, arg?: unknown) => send({ type: 'cmd', name, arg });
    const move = () => {
      if (waiting) return;
      if (zoom) {
        send({ type: 'zoom', ...zoom, seq: (waiting = ++seq) });
        zoom = null;
      } else if (pan) {
        send({ type: 'pan', ...pan, seq: (waiting = ++seq) });
        pan = null;
      }
    };

    const drawMarks = () => {
      const svg = marks.current!;
      svg.replaceChildren();
      if (!state) return;
      const [left, bottom, right, top] = state.box;
      const sx = stage.clientWidth / (right - left);
      const sy = stage.clientHeight / (top - bottom);
      for (const [x0, y0, x1, y1] of state.markers) {
        const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        const width = Math.max(10, ((x1! - x0!) / 1000) * sx);
        const height = Math.max(10, ((y1! - y0!) / 1000) * sy);
        rect.setAttribute('x', String(((x0! + x1!) / 2000 - left) * sx - width / 2));
        rect.setAttribute('y', String((top - (y0! + y1!) / 2000) * sy - height / 2));
        rect.setAttribute('width', String(width));
        rect.setAttribute('height', String(height));
        rect.setAttribute('fill', 'none');
        rect.setAttribute('stroke', '#ff4040');
        rect.setAttribute('stroke-width', '2');
        svg.append(rect);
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
      surface.width = width;
      surface.height = height;
      send({ type: 'resize', w: width, h: height });
    };

    const connect = () => {
      if (!latest.current.url) return setProblem(gone);
      socket = new WebSocket(latest.current.url);
      socket.binaryType = 'blob';
      socket.onopen = () => {
        waiting = 0;
        resize();
        command('open', latest.current.gds);
        latest.current.onReady?.(api);
      };
      socket.onclose = () => {
        state = null;
        if (closed) return;
        setProblem(gone);
        setTimeout(connect, 1000);
      };
      socket.onmessage = async (event) => {
        if (typeof event.data !== 'string') {
          const image = await createImageBitmap(event.data);
          context.drawImage(image, 0, 0, surface.width, surface.height);
          image.close();
          surface.dataset.frames = String(Number(surface.dataset.frames ?? 0) + 1);
          return;
        }
        const message = JSON.parse(event.data);
        if (message.type === 'toast') {
          latest.current.onMessage?.(message.text);
          if (!state) setProblem(message.text); // it could not open the file
        }
        if (message.type !== 'state') return;
        state = message as ViewportState;
        setProblem('');
        surface.dataset.selected = state.selection.map((s) => s.layer).join(' '); // for tests
        surface.dataset.dirty = String(state.dirty);
        drawMarks();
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
    const mouse = (action: string, event: MouseEvent, buttons: number) =>
      send({ type: 'mouse', action, ...at(event), buttons, keys: bits(event) });

    let moved = 0; // the last hover sent, ms: KLayout needs the position, not every step of it
    const down = (event: PointerEvent) => {
      stage.focus();
      surface.setPointerCapture(event.pointerId);
      if (event.button === 0) {
        mouse('move', event, 0);
        mouse('press', event, 1);
      } else panFrom = at(event); // middle or right drag pans, as in KiCad
    };
    const hover = (event: PointerEvent) => {
      const point = at(event);
      if (panFrom) {
        pan = { dx: (pan?.dx ?? 0) + point.x - panFrom.x, dy: (pan?.dy ?? 0) + point.y - panFrom.y };
        panFrom = point;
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
      mouse('move', event, event.buttons & 1);
    };
    const up = (event: PointerEvent) => {
      if (panFrom) panFrom = null;
      else {
        mouse('move', event, 1);
        mouse('release', event, 0);
      }
    };
    const double = (event: MouseEvent) => mouse('double', event, 1); // ends a path or polygon
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = event.deltaY > 0 ? 1.25 : 0.8;
      zoom = { ...at(event), factor: (zoom?.factor ?? 1) * factor };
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
    connect();
    return () => {
      window.removeEventListener('rocket:drc', drc);
      closed = true;
      watcher.disconnect();
      surface.removeEventListener('pointerdown', down);
      surface.removeEventListener('pointermove', hover);
      surface.removeEventListener('pointerup', up);
      surface.removeEventListener('dblclick', double);
      surface.removeEventListener('wheel', wheel);
      surface.removeEventListener('contextmenu', noMenu);
      stage.removeEventListener('keydown', key);
      socket.close();
    };
  }, [props.url, props.gds]);

  return (
    <div
      ref={host}
      tabIndex={0}
      data-testid="klayout-viewport"
      style={{ position: 'absolute', inset: 0, zIndex: 5, outline: 'none', background: '#001023' }}
    >
      <canvas ref={canvas} style={{ width: '100%', height: '100%', display: 'block', cursor: 'crosshair' }} />
      <svg ref={marks} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
      {problem && (
        <div role="alert" style={{ position: 'absolute', inset: 0, display: 'grid', placeContent: 'center', padding: 24, textAlign: 'center', background: '#001023', color: '#e8e8e8' }}>
          {problem}
        </div>
      )}
    </div>
  );
}
