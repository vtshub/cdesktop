import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { create, useModal } from '@ebay/nice-modal-react';
import { makeLocalApiRequest } from '@/shared/lib/localApiTransport';
import { defineModal } from '@/shared/lib/modals';
import {
  RemoveImageButton,
  type ChatImageActions,
} from '@vibe/ui/components/ChatImages';
import { useChatImageActions } from '@/shared/hooks/useChatImageActions';

// Pictures the agent opened with Read, shown under the tool line the way the Claude app shows them.
const IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;

export function imagePaths(paths: (string | undefined | null)[]): string[] {
  return paths.filter((p): p is string => !!p && IMAGE_RE.test(p.trim()));
}

function Thumb({
  workspaceId,
  path,
  chatImages,
}: {
  workspaceId: string;
  path: string;
  chatImages: ChatImageActions | null;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let url: string | null = null;
    let alive = true;
    makeLocalApiRequest(
      `/api/workspaces/${workspaceId}/integration/files/image?path=${encodeURIComponent(path)}`
    )
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        url = URL.createObjectURL(await r.blob());
        if (alive) setSrc(url);
      })
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [workspaceId, path]);

  const [open, setOpen] = useState(false);
  const name = path.split(/[\\/]/).pop();
  if (failed) return null;
  return (
    <>
      {open && src && (
        <ImageViewer
          src={src}
          name={name ?? ''}
          path={path}
          onClose={() => setOpen(false)}
        />
      )}
      <span className="group relative block shrink-0">
        {src && chatImages && (
          <RemoveImageButton onRemove={() => chatImages.remove(path)} />
        )}
        <button
          type="button"
          title={`${path}\nClick to open full size`}
          className="block shrink-0 overflow-hidden rounded-sm border border-border bg-secondary hover:border-low"
          onClick={() => src && setOpen(true)}
        >
          {src ? (
            <img
              src={src}
              alt={name}
              className="block max-h-[180px] max-w-[320px] object-contain"
            />
          ) : (
            <div className="h-[60px] w-[90px] animate-pulse" />
          )}
        </button>
      </span>
    </>
  );
}

// Full-size view over the chat, like the ChatGPT image view: the wheel zooms at the cursor, the hand drags,
// and the panel on the right marks the picture (box, pencil, arrow) and sends it back to this chat with a note.
// Double-click fits again, Esc closes.
type Pt = { x: number; y: number };
type Shape =
  | { kind: 'rect'; a: Pt; b: Pt }
  | { kind: 'arrow'; a: Pt; b: Pt }
  | { kind: 'pen'; pts: Pt[] };
type Tool = 'move' | 'rect' | 'pen' | 'arrow';
const INK = '#ff3b30';

function arrowHead(a: Pt, b: Pt, size: number): string {
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const p1 = {
    x: b.x - size * Math.cos(ang - 0.45),
    y: b.y - size * Math.sin(ang - 0.45),
  };
  const p2 = {
    x: b.x - size * Math.cos(ang + 0.45),
    y: b.y - size * Math.sin(ang + 0.45),
  };
  return `${p1.x},${p1.y} ${b.x},${b.y} ${p2.x},${p2.y}`;
}

export function ImageViewer({
  src,
  name,
  path,
  onClose,
}: {
  src: string;
  name: string;
  path: string;
  onClose: () => void;
}) {
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const [tool, setTool] = useState<Tool>('move');
  const [shapes, setShapes] = useState<Shape[]>([]);
  const [draft, setDraft] = useState<Shape | null>(null);
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [nat, setNat] = useState({ w: 1, h: 1 });
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{
    x: number;
    y: number;
    vx: number;
    vy: number;
    moved: boolean;
  } | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const stroke = Math.max(2, Math.round(Math.max(nat.w, nat.h) / 250));

  const fit = useCallback(() => setView({ scale: 1, x: 0, y: 0 }), []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.tagName === 'TEXTAREA';
      if (e.key === 'Escape') onClose();
      if (typing) return;
      if (e.key === '0') fit();
      if ((e.ctrlKey || e.metaKey) && e.key === 'z')
        setShapes((s) => s.slice(0, -1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose, fit]);

  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const cx = e.clientX - r.left - r.width / 2;
      const cy = e.clientY - r.top - r.height / 2;
      setView((v) => {
        const scale = Math.min(
          40,
          Math.max(0.1, v.scale * Math.exp(-e.deltaY * 0.0015))
        );
        const k = scale / v.scale;
        return { scale, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
      });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const toImage = (e: { clientX: number; clientY: number }): Pt => {
    const r = imgRef.current!.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * nat.w,
      y: ((e.clientY - r.top) / r.height) * nat.h,
    };
  };

  const down = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    if (tool === 'move') {
      drag.current = {
        x: e.clientX,
        y: e.clientY,
        vx: view.x,
        vy: view.y,
        moved: false,
      };
      setDragging(true);
      return;
    }
    const p = toImage(e);
    setDraft(
      tool === 'pen' ? { kind: 'pen', pts: [p] } : { kind: tool, a: p, b: p }
    );
  };
  const move = (e: React.MouseEvent) => {
    const d = drag.current;
    if (d) {
      const dx = e.clientX - d.x,
        dy = e.clientY - d.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
      setView((v) => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
      return;
    }
    if (!draft) return;
    const p = toImage(e);
    setDraft(
      draft.kind === 'pen'
        ? { ...draft, pts: [...draft.pts, p] }
        : { ...draft, b: p }
    );
  };
  const up = (e: React.MouseEvent) => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (
      d &&
      !d.moved &&
      e.target === e.currentTarget &&
      shapes.length === 0 &&
      !note
    )
      onClose();
    if (draft) {
      const big =
        draft.kind === 'pen'
          ? draft.pts.length > 2
          : Math.hypot(draft.b.x - draft.a.x, draft.b.y - draft.a.y) > 4;
      if (big) setShapes((s) => [...s, draft]);
      setDraft(null);
    }
  };

  const drawSvg = (sh: Shape, i: number) => {
    const common = {
      stroke: INK,
      strokeWidth: stroke,
      fill: 'none',
      strokeLinecap: 'round' as const,
      strokeLinejoin: 'round' as const,
    };
    if (sh.kind === 'rect')
      return (
        <rect
          key={i}
          {...common}
          x={Math.min(sh.a.x, sh.b.x)}
          y={Math.min(sh.a.y, sh.b.y)}
          width={Math.abs(sh.b.x - sh.a.x)}
          height={Math.abs(sh.b.y - sh.a.y)}
        />
      );
    if (sh.kind === 'arrow')
      return (
        <g key={i}>
          <line {...common} x1={sh.a.x} y1={sh.a.y} x2={sh.b.x} y2={sh.b.y} />
          <polyline {...common} points={arrowHead(sh.a, sh.b, stroke * 6)} />
        </g>
      );
    return (
      <polyline
        key={i}
        {...common}
        points={sh.pts.map((p) => `${p.x},${p.y}`).join(' ')}
      />
    );
  };

  const exportPng = async (): Promise<Blob | null> => {
    const img = imgRef.current;
    if (!img) return null;
    const c = document.createElement('canvas');
    c.width = nat.w;
    c.height = nat.h;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    g.strokeStyle = INK;
    g.lineWidth = stroke;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const sh of shapes) {
      g.beginPath();
      if (sh.kind === 'rect')
        g.rect(
          Math.min(sh.a.x, sh.b.x),
          Math.min(sh.a.y, sh.b.y),
          Math.abs(sh.b.x - sh.a.x),
          Math.abs(sh.b.y - sh.a.y)
        );
      else if (sh.kind === 'pen')
        sh.pts.forEach((p, k) => (k ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      else {
        g.moveTo(sh.a.x, sh.a.y);
        g.lineTo(sh.b.x, sh.b.y);
        const pts = arrowHead(sh.a, sh.b, stroke * 6)
          .split(' ')
          .map((t) => t.split(',').map(Number));
        g.moveTo(pts[0][0], pts[0][1]);
        g.lineTo(pts[1][0], pts[1][1]);
        g.lineTo(pts[2][0], pts[2][1]);
      }
      g.stroke();
    }
    return new Promise((res) => c.toBlob(res, 'image/png'));
  };

  const sendBack = async () => {
    if (!note.trim() && shapes.length === 0) return;
    setSending(true);
    const blob = shapes.length ? await exportPng() : null;
    window.dispatchEvent(
      new CustomEvent('cdt-send-image-note', {
        detail: { path, name, note: note.trim(), blob },
      })
    );
    setSending(false);
    onClose();
  };

  const toolBtn = (t: Tool, label: string, hint: string) => (
    <button
      type="button"
      title={hint}
      onClick={() => setTool(t)}
      className={`rounded px-2 py-1.5 text-left text-xs ${tool === t ? 'bg-white/20 text-white' : 'text-white/70 hover:bg-white/10'}`}
    >
      {label}
    </button>
  );

  const cursor =
    tool === 'move' ? (dragging ? 'grabbing' : 'grab') : 'crosshair';
  return createPortal(
    <div className="fixed inset-0 z-[1000] flex bg-black/85 select-none">
      <div
        ref={area}
        className="relative min-w-0 flex-1 overflow-hidden"
        style={{ cursor }}
        onMouseDown={down}
        onMouseMove={move}
        onMouseUp={up}
        onMouseLeave={(e) => drag.current && up(e)}
        onDoubleClick={tool === 'move' ? fit : undefined}
      >
        <div
          className="pointer-events-none absolute left-1/2 top-1/2"
          style={{
            transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
        >
          <img
            ref={imgRef}
            src={src}
            alt={name}
            draggable={false}
            onLoad={(e) =>
              setNat({
                w: e.currentTarget.naturalWidth,
                h: e.currentTarget.naturalHeight,
              })
            }
            className="block max-h-[92vh] max-w-[calc(92vw-260px)] object-contain"
            style={{ imageRendering: view.scale > 2 ? 'pixelated' : 'auto' }}
          />
          <svg
            className="absolute inset-0 h-full w-full"
            viewBox={`0 0 ${nat.w} ${nat.h}`}
            preserveAspectRatio="none"
          >
            {shapes.map(drawSvg)}
            {draft && drawSvg(draft, -1)}
          </svg>
        </div>
        <div className="pointer-events-none absolute left-3 top-3 rounded bg-black/60 px-2 py-1 text-xs text-white/80">
          {path} · {Math.round(view.scale * 100)}%
        </div>
        <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded bg-black/60 px-2 py-1 text-xs text-white/60">
          Wheel to zoom · drag with the hand · double-click to fit · Esc to
          close
        </div>
      </div>
      <div className="flex w-[260px] shrink-0 flex-col gap-2 border-l border-white/10 bg-[#141518] p-3 text-white">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">Mark up</span>
          <button
            type="button"
            onClick={onClose}
            className="text-white/60 hover:text-white"
            title="Close (Esc)"
          >
            ✕
          </button>
        </div>
        <div className="flex flex-col gap-0.5">
          {toolBtn('move', '✋  Move', 'Drag the picture')}
          {toolBtn('rect', '▭  Box', 'Draw a box around an area')}
          {toolBtn('pen', '✎  Pencil', 'Circle or mark freely')}
          {toolBtn('arrow', '↗  Arrow', 'Point at something')}
        </div>
        <div className="flex gap-1">
          <button
            type="button"
            className="flex-1 rounded px-2 py-1 text-xs text-white/70 hover:bg-white/10 disabled:opacity-30"
            disabled={!shapes.length}
            onClick={() => setShapes((s) => s.slice(0, -1))}
            title="Ctrl+Z"
          >
            Undo
          </button>
          <button
            type="button"
            className="flex-1 rounded px-2 py-1 text-xs text-white/70 hover:bg-white/10 disabled:opacity-30"
            disabled={!shapes.length}
            onClick={() => setShapes([])}
          >
            Clear
          </button>
        </div>
        <div className="mt-auto flex flex-col gap-2">
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) sendBack();
            }}
            placeholder="What should change? The marks go with it."
            className="h-32 w-full resize-none rounded border border-white/15 bg-black/30 p-2 text-sm text-white outline-none focus:border-white/40"
          />
          <button
            type="button"
            disabled={sending || (!note.trim() && !shapes.length)}
            onClick={sendBack}
            className="rounded bg-white px-3 py-1.5 text-sm font-medium text-black disabled:opacity-40"
            title="Ctrl+Enter"
          >
            Send to this chat
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

export function ReadImagePreviews({
  workspaceId,
  sessionId,
  paths,
}: {
  workspaceId?: string | null;
  sessionId?: string | null;
  paths: string[];
}) {
  const chatImages = useChatImageActions(sessionId);
  const shown = chatImages
    ? paths.filter((p) => !chatImages.isHidden(p))
    : paths;
  if (!workspaceId || shown.length === 0) return null;
  return (
    <div className="ml-6 mt-half mb-base flex flex-wrap gap-half">
      {shown.map((p) => (
        <Thumb
          key={p}
          workspaceId={workspaceId}
          path={p}
          chatImages={chatImages}
        />
      ))}
    </div>
  );
}

// The same viewer opened from anywhere (pictures in a reply, attachments): zoom, drag, mark up, send back.
const ImageViewerModalImpl = create<{
  src: string;
  name: string;
  path: string;
}>((props) => {
  const modal = useModal();
  if (!modal.visible) return null;
  return (
    <ImageViewer
      {...props}
      onClose={() => {
        modal.hide();
        modal.remove();
      }}
    />
  );
});

export const ImageViewerModal = defineModal<
  { src: string; name: string; path: string },
  void
>(ImageViewerModalImpl);
