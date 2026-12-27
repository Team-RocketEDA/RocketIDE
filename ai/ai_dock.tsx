/**
 * The AI pane belongs to the window, not to an editor: main.tsx mounts it once, beside App, and it
 * is never unmounted - closing only hides it, so the conversation and a running reply live on. It is
 * docked on the right, the way KiCad docks Properties: a 5px AUI sash on its inner edge to resize it,
 * the editors shrinking to make room (html.ze-ai-open) while the title bar still spans the window.
 * Its button sits at the right end of that title bar, the same spot in every window; Ctrl+Shift+A too.
 */
import { DockSash } from '@ziroeda/wx/wx_aui_sash.js';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AiChatPane } from './chat_pane.js';
import { DocViewer } from './doc_viewer.js';

/** [ours] KiCad has no such pane; a width that fits a chat and a tool line. */
const DEFAULT_WIDTH = 380;
const MIN_WIDTH = 280;
const WIDTH_KEY = 'ziroeda.ai.paneWidth';
const OPEN_KEY = 'ziroeda.ai.paneOpen';

function storedWidth(): number {
  try {
    const v = Number(localStorage.getItem(WIDTH_KEY));
    return v >= MIN_WIDTH ? v : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

/** Open on the very first start; after that, as the person left it. */
function storedOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) !== '0';
  } catch {
    return true;
  }
}

export function AiDock(): JSX.Element {
  const [open, setOpen] = useState(storedOpen);
  const [width, setWidth] = useState(storedWidth);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('ze-ai-open', open);
    root.style.setProperty('--ai-pane-width', `${width}px`);
    try {
      localStorage.setItem(WIDTH_KEY, String(width));
      localStorage.setItem(OPEN_KEY, open ? '1' : '0');
    } catch {
      // private window: the pane is just not remembered
    }
    // Canvases size themselves from resize events.
    window.dispatchEvent(new Event('resize'));
  }, [open, width]);

  // The frame's status bar spans the window under the pane, as the title bar
  // does over it; its height is the frame's own (--statusbar-height differs
  // per frame), so the pane's bottom follows the bar on screen.
  useEffect(() => {
    if (!open) return;
    let last = -1;
    const fit = () => {
      const bar = [...document.querySelectorAll<HTMLElement>('#root .ze-statusbar')].find(
        (e) => e.offsetParent !== null,
      );
      const h = bar ? bar.getBoundingClientRect().height : 0;
      if (h !== last) {
        last = h;
        document.documentElement.style.setProperty('--ai-dock-bottom', `${h}px`);
      }
    };
    fit();
    const id = setInterval(fit, 500);
    return () => clearInterval(id);
  }, [open]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    // capture: an editor's canvas may stop the key before it reaches the window
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // Opens the pane, and closes it again.
  const toggle = (
    <button
      type="button"
      data-tbx=""
      className={`ze-ai-toggle${open ? ' on' : ''}`}
      title={open ? 'Close the AI Assistant (Ctrl+Shift+A)' : 'AI Assistant (Ctrl+Shift+A)'}
      aria-label={open ? 'Close the AI Assistant' : 'Open the AI Assistant'}
      aria-pressed={open}
      onClick={() => setOpen((o) => !o)}
    >
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
        <path
          fill="currentColor"
          d="M8 1l1.6 4.4L14 7l-4.4 1.6L8 13l-1.6-4.4L2 7l4.4-1.6zM13 11l.6 1.4L15 13l-1.4.6L13 15l-.6-1.4L11 13l1.4-.6z"
        />
      </svg>
    </button>
  );

  return (
    <>
      {createPortal(toggle, document.body)}
      {createPortal(
        <>
          <DocViewer />
          <div className="ze-app ze-ai-dock" style={open ? undefined : { display: 'none' }}>
            <DockSash
              edge="left"
              width={width}
              min={MIN_WIDTH}
              max={Math.max(MIN_WIDTH, Math.round(window.innerWidth * 0.6))}
              onResize={setWidth}
            />
            <AiChatPane />
          </div>
        </>,
        document.body,
      )}
    </>
  );
}
