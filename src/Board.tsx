import { useEffect, useRef, useState } from 'react';
import { api, flushers } from './api';

// 캔버스: 글상자·이미지·도형·펜 필기를 자유롭게 놓는 판. 노트마다 <날짜>.board.json 으로 저장된다.
export type BItem = {
  id: string;
  type: 'text' | 'image' | 'note' | 'rect' | 'ellipse' | 'line' | 'arrow' | 'ink';
  x: number; y: number; w: number; h: number;
  text?: string; src?: string; color?: string; fill?: string; size?: number;
  flip?: boolean; rev?: boolean; hl?: boolean;
  pts?: number[]; bw?: number; bh?: number;
};
type Tool = 'select' | 'text' | 'pen' | 'hl' | 'eraser' | 'rect' | 'ellipse' | 'line' | 'arrow';
type View = { x: number; y: number; k: number };

const COLORS = ['#1f2937', '#ef4444', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6'];
const FILLS = ['', '#fef3c7', '#dcfce7', '#dbeafe', '#fce7f3', '#ffffff'];
const FONT = [14, 18, 26, 38];
const STROKE = [2, 3, 6, 10];
const TOOLS: [Tool, string, string][] = [
  ['select', '↖', 'Select (V)'], ['text', 'T', 'Text box (T)'], ['pen', '✎', 'Pen (P)'], ['hl', '▍', 'Highlighter (H)'], ['eraser', '⌫', 'Eraser (E)'],
  ['rect', '▭', 'Rectangle (R)'], ['ellipse', '◯', 'Ellipse (O)'], ['line', '╱', 'Line (L)'], ['arrow', '→', 'Arrow (A)'],
];
const KEYS: Record<string, Tool> = { v: 'select', t: 'text', p: 'pen', h: 'hl', e: 'eraser', r: 'rect', o: 'ellipse', l: 'line', a: 'arrow' };
const uid = () => Math.random().toString(36).slice(2, 10);
const r1 = (n: number) => Math.round(n * 10) / 10;
const isVec = (t: string) => t === 'ink' || t === 'line' || t === 'arrow';
const autoH = (t: string) => t === 'text' || t === 'note';

function inkPath(it: BItem): string {
  const p = it.pts || [];
  const sx = it.w / (it.bw || it.w || 1), sy = it.h / (it.bh || it.h || 1);
  if (p.length < 4) return `M${(p[0] || 0) * sx},${(p[1] || 0) * sy} l0.1,0.1`;
  let d = `M${p[0] * sx},${p[1] * sy}`;
  for (let i = 2; i < p.length - 2; i += 2) d += ` Q${p[i] * sx},${p[i + 1] * sy} ${((p[i] + p[i + 2]) / 2) * sx},${((p[i + 1] + p[i + 3]) / 2) * sy}`;
  return d + ` L${p[p.length - 2] * sx},${p[p.length - 1] * sy}`;
}

function EditText({ it, onDone }: { it: BItem; onDone: (text: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.innerText = it.text || '';
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(r);
  }, []);
  return <div ref={ref} className="b-edit" contentEditable suppressContentEditableWarning onBlur={(e) => onDone(e.currentTarget.innerText.replace(/\n+$/, ''))} onKeyDown={(e) => e.key === 'Escape' && e.currentTarget.blur()} />;
}

export function Board({ slug, date, noteHtml, wide, onWide, onEditNote }: { slug: string; date: string; noteHtml: string; wide: boolean; onWide: () => void; onEditNote: () => void }) {
  const [items, setItems] = useState<BItem[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [sel, setSel] = useState<string[]>([]);
  const [tool, setTool] = useState<Tool>('select');
  const [color, setColor] = useState(COLORS[0]);
  const [sz, setSz] = useState(1);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [editing, setEditing] = useState('');
  const [draft, setDraft] = useState<BItem | null>(null);
  const [marq, setMarq] = useState<null | { x: number; y: number; w: number; h: number }>(null);
  const [err, setErr] = useState('');
  const el = useRef<HTMLDivElement>(null);
  const fileIn = useRef<HTMLInputElement>(null);
  const g = useRef<any>(null);
  const R = useRef({ items, view, sel, tool, editing, color, sz });
  R.current = { items, view, sel, tool, editing, color, sz };
  const hist = useRef<{ past: string[]; future: string[] }>({ past: [], future: [] });
  const saveT = useRef<number | undefined>(undefined);
  const dirty = useRef(false);
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const penSeen = useRef(false);
  const space = useRef(false);
  const clip = useRef<BItem[]>([]);

  // 캔버스를 실제로 불러온 뒤에만 저장한다(읽기 실패를 빈 캔버스로 덮어쓰지 않게).
  const canSave = useRef(false);
  const save = () => {
    window.clearTimeout(saveT.current);
    if (!dirty.current || !canSave.current) return;
    dirty.current = false;
    return api.saveBoard(slug, date, R.current.items).then(() => setErr('')).catch((e: any) => {
      dirty.current = true;
      // 항목이 너무 많아 거절된 저장은 다시 보내도 같으므로, 이유를 보여 주고 다음 변경 때 다시 시도한다.
      if (e?.status === 413) return setErr(e.message);
      setErr('Couldn’t save the canvas. Retrying…');
      saveT.current = window.setTimeout(save, 4000);
    });
  };
  const touch = () => { dirty.current = true; window.clearTimeout(saveT.current); saveT.current = window.setTimeout(save, 600); };
  const record = (before = JSON.stringify(R.current.items)) => { hist.current.past.push(before); if (hist.current.past.length > 100) hist.current.past.shift(); hist.current.future = []; };
  // 기록에 남기고 바꾼다.
  const commit = (next: BItem[]) => { record(); setItems(next); touch(); };
  const patchSel = (p: Partial<BItem>, only?: (it: BItem) => boolean) => {
    if (!sel.length) return;
    commit(items.map((it) => (sel.includes(it.id) && (!only || only(it)) ? { ...it, ...p } : it)));
  };
  const undo = (dir: 1 | -1) => {
    const from = dir === 1 ? hist.current.past : hist.current.future;
    const to = dir === 1 ? hist.current.future : hist.current.past;
    const s = from.pop();
    if (s == null) return;
    to.push(JSON.stringify(R.current.items));
    setItems(JSON.parse(s)); setSel([]); touch();
  };

  useEffect(() => {
    let alive = true;
    api.board(slug, date).then((b) => {
      if (!alive) return;
      // 처음 여는 캔버스에는 노트 본문 카드를 하나 놓는다.
      setItems(b.exists ? b.items : [{ id: uid(), type: 'note', x: 40, y: 40, w: 680, h: 200 }]);
      canSave.current = true;
      setLoaded(true);
    }).catch((e) => setErr(e.message + ' The canvas is not shown, and nothing will be saved over it.'));
    const flush = () => save();
    window.addEventListener('beforeunload', flush);
    flushers.add(flush);
    return () => { alive = false; window.removeEventListener('beforeunload', flush); flushers.delete(flush); save(); };
  }, []);

  const toWorld = (e: { clientX: number; clientY: number }) => {
    const r = el.current!.getBoundingClientRect();
    const v = R.current.view;
    return { x: (e.clientX - r.left - v.x) / v.k, y: (e.clientY - r.top - v.y) / v.k };
  };
  const zoomAt = (cx: number, cy: number, k: number) => setView((v) => {
    const nk = Math.min(4, Math.max(0.2, k));
    return { k: nk, x: cx - ((cx - v.x) / v.k) * nk, y: cy - ((cy - v.y) / v.k) * nk };
  });
  const center = () => { const r = el.current!.getBoundingClientRect(); return { cx: r.width / 2, cy: r.height / 2 }; };
  const boxOf = (id: string) => {
    const n = el.current?.querySelector(`[data-id="${id}"]`);
    if (!n) return null;
    const b = n.getBoundingClientRect();
    const a = toWorld({ clientX: b.left, clientY: b.top });
    return { x: a.x, y: a.y, w: b.width / R.current.view.k, h: b.height / R.current.view.k };
  };
  const fit = () => {
    const bs = R.current.items.map((it) => boxOf(it.id)).filter(Boolean) as { x: number; y: number; w: number; h: number }[];
    if (!bs.length) return setView({ x: 0, y: 0, k: 1 });
    const x0 = Math.min(...bs.map((b) => b.x)), y0 = Math.min(...bs.map((b) => b.y));
    const x1 = Math.max(...bs.map((b) => b.x + b.w)), y1 = Math.max(...bs.map((b) => b.y + b.h));
    const r = el.current!.getBoundingClientRect();
    const k = Math.min(1.5, Math.max(0.2, Math.min((r.width - 80) / (x1 - x0), (r.height - 120) / (y1 - y0))));
    setView({ k, x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: Math.max(70, (r.height - (y1 - y0) * k) / 2) - y0 * k });
  };

  async function addImages(files: File[], at?: { x: number; y: number }) {
    const { cx, cy } = center();
    const p = at || toWorld({ clientX: el.current!.getBoundingClientRect().left + cx, clientY: el.current!.getBoundingClientRect().top + cy });
    const added: BItem[] = [];
    try {
      for (const f of files.filter((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type))) {
        const bmp = await createImageBitmap(f).catch(() => null);
        const up = await api.uploadNoteImage(slug, f);
        const w = Math.min(420, bmp?.width || 420);
        const h = bmp ? (w * bmp.height) / bmp.width : 280;
        added.push({ id: uid(), type: 'image', src: up.name, x: p.x - w / 2 + added.length * 24, y: p.y - h / 2 + added.length * 24, w, h });
      }
    } catch (e: any) { setErr(e.message || 'Couldn’t insert the image.'); }
    if (!added.length) return;
    commit([...R.current.items, ...added]);
    setSel(added.map((a) => a.id)); setTool('select');
  }

  const eraseAt = (p: { x: number; y: number }) => {
    const rad = 10 / R.current.view.k;
    const next = R.current.items.filter((it) => {
      if (it.type !== 'ink' || !it.pts) return true;
      if (p.x < it.x - rad || p.y < it.y - rad || p.x > it.x + it.w + rad || p.y > it.y + it.h + rad) return true;
      const sx = it.w / (it.bw || 1), sy = it.h / (it.bh || 1);
      for (let i = 0; i < it.pts.length; i += 2) if (Math.hypot(it.x + it.pts[i] * sx - p.x, it.y + it.pts[i + 1] * sy - p.y) < rad + (it.size || 3)) return false;
      return true;
    });
    if (next.length !== R.current.items.length) { g.current.changed = true; R.current.items = next; setItems(next); }
  };

  function down(e: React.PointerEvent) {
    const t = e.target as HTMLElement;
    if (t.closest('.b-edit, .b-tools, .b-zoom')) return;
    if (e.pointerType === 'pen') penSeen.current = true;
    if (e.pointerType === 'touch') {
      touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.current.size === 2) {
        const [a, b] = [...touches.current.values()];
        if (g.current?.before && g.current.changed) { setItems(JSON.parse(g.current.before)); }
        g.current = { kind: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, view: R.current.view };
        setDraft(null); setMarq(null);
        return;
      }
    }
    if (R.current.editing) (document.activeElement as HTMLElement)?.blur();
    el.current!.setPointerCapture(e.pointerId);
    const p = toWorld(e);
    const before = JSON.stringify(R.current.items);
    const pan = () => { g.current = { kind: 'pan', sx: e.clientX, sy: e.clientY, view: R.current.view }; };
    if (e.button === 1 || space.current) return pan();
    // 펜을 쓰는 기기에서는 손가락은 화면 이동만 한다.
    if (e.pointerType === 'touch' && penSeen.current && tool !== 'select') return pan();
    if (tool === 'select') {
      const hd = t.dataset.h;
      const id = (t.closest('[data-id]') as HTMLElement | null)?.dataset.id;
      const it = items.find((x) => x.id === id);
      if (hd && it) { g.current = { kind: 'resize', id, hd, o: { ...it, ...(autoH(it.type) ? { h: boxOf(it.id)?.h || it.h } : {}) }, before }; return; }
      if (it) {
        const ns = e.shiftKey ? (sel.includes(it.id) ? sel.filter((x) => x !== it.id) : [...sel, it.id]) : sel.includes(it.id) ? sel : [it.id];
        setSel(ns);
        g.current = { kind: 'move', p, ids: ns, o: Object.fromEntries(items.filter((x) => ns.includes(x.id)).map((x) => [x.id, { x: x.x, y: x.y }])), before };
        return;
      }
      if (e.pointerType === 'touch') { setSel([]); return pan(); }
      if (!e.shiftKey) setSel([]);
      g.current = { kind: 'marquee', p, keep: e.shiftKey ? sel : [] };
      return;
    }
    if (tool === 'text') {
      const it: BItem = { id: uid(), type: 'text', x: p.x, y: p.y - 12, w: 240, h: 30, text: '', color, size: FONT[sz] };
      commit([...items, it]); setSel([it.id]); setEditing(it.id); setTool('select');
      e.preventDefault();
      return;
    }
    if (tool === 'eraser') { g.current = { kind: 'erase', before, changed: false }; eraseAt(p); return; }
    if (tool === 'pen' || tool === 'hl') { g.current = { kind: 'draw', pts: [p.x, p.y] }; setDraft({ id: 'draft', type: 'ink', x: 0, y: 0, w: 1, h: 1, bw: 1, bh: 1, pts: [p.x, p.y], color, size: tool === 'hl' ? STROKE[sz] * 5 : STROKE[sz], hl: tool === 'hl' }); return; }
    g.current = { kind: 'shape', p };
  }

  function move(e: React.PointerEvent) {
    const G = g.current;
    if (e.pointerType === 'touch' && touches.current.has(e.pointerId)) touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!G) return;
    if (G.kind === 'pinch') {
      if (touches.current.size < 2) return;
      const [a, b] = [...touches.current.values()];
      const r = el.current!.getBoundingClientRect();
      const k = Math.min(4, Math.max(0.2, (G.view.k * Math.hypot(a.x - b.x, a.y - b.y)) / G.d));
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      setView({ k, x: mx - r.left - ((G.mx - r.left - G.view.x) / G.view.k) * k, y: my - r.top - ((G.my - r.top - G.view.y) / G.view.k) * k });
      return;
    }
    if (G.kind === 'pan') return setView({ ...G.view, x: G.view.x + e.clientX - G.sx, y: G.view.y + e.clientY - G.sy });
    const p = toWorld(e);
    if (G.kind === 'move') {
      const dx = p.x - G.p.x, dy = p.y - G.p.y;
      if (!G.changed && Math.hypot(dx, dy) * view.k < 3) return;
      G.changed = true;
      setItems(R.current.items.map((it) => (G.o[it.id] ? { ...it, x: G.o[it.id].x + dx, y: G.o[it.id].y + dy } : it)));
    } else if (G.kind === 'resize') {
      const o: BItem = G.o;
      const fx = G.hd.includes('w') ? o.x + o.w : o.x, fy = G.hd.includes('n') ? o.y + o.h : o.y;
      let w = Math.max(16, Math.abs(p.x - fx)), h = Math.max(16, Math.abs(p.y - fy));
      if (o.type === 'image' || e.shiftKey) { const ratio = o.w / o.h; if (w / h > ratio) h = w / ratio; else w = h * ratio; }
      G.changed = true;
      setItems(R.current.items.map((it) => it.id !== o.id ? it : autoH(o.type)
        ? { ...it, w: Math.max(80, w), x: G.hd.includes('w') ? fx - Math.max(80, w) : o.x }
        : { ...it, w, h, x: G.hd.includes('w') ? fx - w : fx, y: G.hd.includes('n') ? fy - h : fy }));
    } else if (G.kind === 'draw') {
      const evs = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() || [];
      for (const ev of evs.length ? evs : [e.nativeEvent]) { const q = toWorld(ev); const n = G.pts.length; if (Math.hypot(q.x - G.pts[n - 2], q.y - G.pts[n - 1]) * view.k > 1.2) G.pts.push(q.x, q.y); }
      setDraft((d) => d && { ...d, pts: [...G.pts] });
    } else if (G.kind === 'shape') {
      const type = tool as BItem['type'];
      const x = Math.min(G.p.x, p.x), y = Math.min(G.p.y, p.y), w = Math.abs(p.x - G.p.x), h = Math.abs(p.y - G.p.y);
      G.it = { id: 'draft', type, x, y, w: Math.max(1, w), h: Math.max(1, h), color, size: STROKE[sz], flip: (p.x - G.p.x) * (p.y - G.p.y) < 0, rev: p.x < G.p.x || (p.x === G.p.x && p.y < G.p.y) };
      setDraft(G.it);
    } else if (G.kind === 'marquee') {
      setMarq({ x: Math.min(G.p.x, p.x), y: Math.min(G.p.y, p.y), w: Math.abs(p.x - G.p.x), h: Math.abs(p.y - G.p.y) });
    } else if (G.kind === 'erase') eraseAt(p);
  }

  function up(e: React.PointerEvent) {
    touches.current.delete(e.pointerId);
    const G = g.current;
    if (!G) return;
    if (G.kind === 'pinch') { if (touches.current.size === 0) g.current = null; return; }
    g.current = null;
    if ((G.kind === 'move' || G.kind === 'resize' || G.kind === 'erase') && G.changed) { record(G.before); touch(); }
    if (G.kind === 'draw') {
      const pts: number[] = G.pts;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let i = 0; i < pts.length; i += 2) { x0 = Math.min(x0, pts[i]); y0 = Math.min(y0, pts[i + 1]); x1 = Math.max(x1, pts[i]); y1 = Math.max(y1, pts[i + 1]); }
      const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
      commit([...R.current.items, { id: uid(), type: 'ink', x: x0, y: y0, w, h, bw: w, bh: h, pts: pts.map((v, i) => r1(v - (i % 2 ? y0 : x0))), color, size: tool === 'hl' ? STROKE[sz] * 5 : STROKE[sz], hl: tool === 'hl' }]);
      setDraft(null);
    }
    if (G.kind === 'shape') {
      const d: BItem = G.it && (G.it.w > 4 || G.it.h > 4) ? G.it : { id: '', type: tool as BItem['type'], x: G.p.x, y: G.p.y, w: 160, h: tool === 'line' || tool === 'arrow' ? 1 : 100, color, size: STROKE[sz] };
      const it = { ...d, id: uid() };
      commit([...R.current.items, it]); setSel([it.id]); setTool('select'); setDraft(null);
    }
    if (G.kind === 'marquee') {
      const m = marq;
      setMarq(null);
      if (m && (m.w > 3 || m.h > 3)) setSel([...new Set([...G.keep, ...R.current.items.filter((it) => { const b = boxOf(it.id); return b && b.x < m.x + m.w && b.x + b.w > m.x && b.y < m.y + m.h && b.y + b.h > m.y; }).map((it) => it.id)])]);
    }
  }

  // 휠: 이동, Ctrl+휠: 확대·축소
  useEffect(() => {
    const n = el.current!;
    const wheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement).closest('.b-tools')) return;
      e.preventDefault();
      const r = n.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(e.clientX - r.left, e.clientY - r.top, R.current.view.k * Math.exp(-e.deltaY * 0.0025));
      else setView((v) => ({ ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) }));
    };
    n.addEventListener('wheel', wheel, { passive: false });
    const typing = (e: Event) => { const t = e.target as HTMLElement; return t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName); };
    const key = (e: KeyboardEvent) => {
      if (typing(e)) return;
      const { items, sel } = R.current;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();
      if (e.key === ' ') { space.current = true; e.preventDefault(); return; }
      if (mod && k === 'z') { e.preventDefault(); return undo(e.shiftKey ? -1 : 1); }
      if (mod && k === 'y') { e.preventDefault(); return undo(-1); }
      if (mod && k === 'a') { e.preventDefault(); return setSel(items.map((i) => i.id)); }
      if (mod && k === 'c') { clip.current = items.filter((i) => sel.includes(i.id)); return; }
      if (mod && k === 'd' && sel.length) { e.preventDefault(); const c = items.filter((i) => sel.includes(i.id)).map((i) => ({ ...i, id: uid(), x: i.x + 20, y: i.y + 20 })); commit([...items, ...c]); return setSel(c.map((i) => i.id)); }
      if (mod) return;
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel.length) { e.preventDefault(); commit(items.filter((i) => !sel.includes(i.id))); return setSel([]); }
      if (e.key === 'Escape') { setSel([]); return setTool('select'); }
      if (e.key.startsWith('Arrow') && sel.length) {
        e.preventDefault();
        const s = e.shiftKey ? 10 : 1, dx = e.key === 'ArrowLeft' ? -s : e.key === 'ArrowRight' ? s : 0, dy = e.key === 'ArrowUp' ? -s : e.key === 'ArrowDown' ? s : 0;
        return commit(items.map((i) => (sel.includes(i.id) ? { ...i, x: i.x + dx, y: i.y + dy } : i)));
      }
      if (KEYS[k]) setTool(KEYS[k]);
    };
    const keyup = (e: KeyboardEvent) => { if (e.key === ' ') space.current = false; };
    const paste = (e: ClipboardEvent) => {
      if (typing(e)) return;
      const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
      if (files.length) { e.preventDefault(); return void addImages(files); }
      if (clip.current.length) { const c = clip.current.map((i) => ({ ...i, id: uid(), x: i.x + 24, y: i.y + 24 })); clip.current = c; commit([...R.current.items, ...c]); setSel(c.map((i) => i.id)); }
    };
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', keyup);
    window.addEventListener('paste', paste);
    return () => { n.removeEventListener('wheel', wheel); window.removeEventListener('keydown', key); window.removeEventListener('keyup', keyup); window.removeEventListener('paste', paste); };
  }, []);

  const order = (front: boolean) => {
    const s = items.filter((i) => sel.includes(i.id)), o = items.filter((i) => !sel.includes(i.id));
    commit(front ? [...o, ...s] : [...s, ...o]);
  };
  const selItems = items.filter((i) => sel.includes(i.id));
  const canFill = selItems.some((i) => i.type === 'text' || i.type === 'rect' || i.type === 'ellipse');

  const body = (it: BItem) => {
    const sw = it.size || 3;
    if (it.type === 'text') return editing === it.id
      ? <EditText it={it} onDone={(text) => { setEditing(''); if (!text.trim()) { setItems(R.current.items.filter((x) => x.id !== it.id)); setSel([]); touch(); } else if (text !== it.text) commit(R.current.items.map((x) => (x.id === it.id ? { ...x, text } : x))); }} />
      : <div className="b-text">{it.text}</div>;
    if (it.type === 'image') return <img draggable={false} src={`/api/note-img/${encodeURIComponent(slug)}/${it.src}`} alt="" />;
    if (it.type === 'note') return <div className="md-view b-note" dangerouslySetInnerHTML={{ __html: noteHtml || '<p style="color:#9aa3ad">This note is empty. Double-click to write.</p>' }} />;
    if (it.type === 'rect' || it.type === 'ellipse') return <div className="b-shape" style={{ border: `${sw}px solid ${it.color}`, background: it.fill || 'transparent', borderRadius: it.type === 'ellipse' ? '50%' : 6 }} />;
    if (it.type === 'ink') return (
      <svg width={it.w} height={it.h} style={{ overflow: 'visible' }}>
        <path d={inkPath(it)} fill="none" stroke="transparent" strokeWidth={Math.max(14, sw + 8)} style={{ pointerEvents: 'stroke' }} />
        <path d={inkPath(it)} fill="none" stroke={it.color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" opacity={it.hl ? 0.35 : 1} />
      </svg>
    );
    // 선·화살표
    let a = it.flip ? [0, it.h] : [0, 0], b = it.flip ? [it.w, 0] : [it.w, it.h];
    if (it.rev) [a, b] = [b, a];
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]), hl = 8 + sw * 2.5;
    const head = it.type === 'arrow' ? `M${b[0] - hl * Math.cos(ang - 0.45)},${b[1] - hl * Math.sin(ang - 0.45)} L${b[0]},${b[1]} L${b[0] - hl * Math.cos(ang + 0.45)},${b[1] - hl * Math.sin(ang + 0.45)}` : '';
    const d = `M${a[0]},${a[1]} L${b[0]},${b[1]} ${head}`;
    return (
      <svg width={it.w} height={it.h} style={{ overflow: 'visible' }}>
        <path d={d} fill="none" stroke="transparent" strokeWidth={Math.max(16, sw + 10)} style={{ pointerEvents: 'stroke' }} />
        <path d={d} fill="none" stroke={it.color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  };

  const render = (it: BItem, isDraft = false) => {
    const on = !isDraft && sel.includes(it.id);
    const style: React.CSSProperties = { left: it.x, top: it.y, width: it.w, ...(autoH(it.type) ? {} : { height: it.h }) };
    if (it.type === 'text') Object.assign(style, { color: it.color, fontSize: it.size || 18, background: it.fill || 'transparent', padding: it.fill ? '10px 12px' : '2px 4px', borderRadius: 6, minHeight: (it.size || 18) * 1.5 });
    return (
      <div
        key={it.id}
        data-id={isDraft ? undefined : it.id}
        className={`b-item b-${it.type}` + (on ? ' sel' : '') + (isVec(it.type) ? ' vec' : '') + (isDraft ? ' draft' : '')}
        style={style}
        onDoubleClick={() => { if (tool !== 'select') return; if (it.type === 'text') setEditing(it.id); if (it.type === 'note') onEditNote(); }}
      >
        {body(it)}
        {on && sel.length === 1 && editing !== it.id && ['nw', 'ne', 'sw', 'se'].map((h) => <i key={h} data-h={h} className={'b-h ' + h} />)}
      </div>
    );
  };

  return (
    <div
      ref={el}
      className={'board tool-' + tool}
      style={{ backgroundPosition: `${view.x}px ${view.y}px`, backgroundSize: `${24 * view.k}px ${24 * view.k}px` }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={(e) => {
        if (tool !== 'select' || (e.target as HTMLElement).closest('[data-id], .b-tools, .b-zoom')) return;
        const p = toWorld(e);
        const it: BItem = { id: uid(), type: 'text', x: p.x, y: p.y - 12, w: 240, h: 30, text: '', color, size: FONT[sz] };
        commit([...items, it]); setSel([it.id]); setEditing(it.id);
      }}
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
      onDrop={(e) => { const f = [...e.dataTransfer.files]; if (!f.length) return; e.preventDefault(); addImages(f, toWorld(e)); }}
    >
      <div className="b-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, ['--k' as any]: view.k }}>
        {loaded && items.map((it) => render(it))}
        {draft && render(draft, true)}
        {marq && <div className="b-marq" style={{ left: marq.x, top: marq.y, width: marq.w, height: marq.h }} />}
      </div>

      <div className="b-tools">
        {TOOLS.map(([t, icon, label]) => <button key={t} title={label} className={tool === t ? 'on' : ''} onClick={() => setTool(t)}>{icon}</button>)}
        <button title="Insert image" onClick={() => fileIn.current?.click()}>🖼</button>
        <input ref={fileIn} type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden onChange={(e) => { addImages([...(e.target.files || [])]); e.target.value = ''; }} />
        <span className="sep" />
        {COLORS.map((c) => <button key={c} title="Color" className={'sw' + (color === c ? ' on' : '')} onClick={() => { setColor(c); patchSel({ color: c }, (i) => i.type !== 'image' && i.type !== 'note'); }}><i style={{ background: c }} /></button>)}
        <span className="sep" />
        {['S', 'M', 'L', 'XL'].map((s, i) => <button key={s} title="Text size · stroke width" className={'txt' + (sz === i ? ' on' : '')} onClick={() => { setSz(i); if (sel.length) commit(items.map((it) => !sel.includes(it.id) || it.type === 'image' || it.type === 'note' ? it : { ...it, size: it.type === 'text' ? FONT[i] : it.hl ? STROKE[i] * 5 : STROKE[i] })); }}>{s}</button>)}
        {canFill && <>
          <span className="sep" />
          {FILLS.map((c) => <button key={c || 'none'} title={c ? 'Fill color' : 'No fill'} className="sw" onClick={() => patchSel({ fill: c }, (i) => i.type === 'text' || i.type === 'rect' || i.type === 'ellipse')}><i className={c ? '' : 'none'} style={{ background: c || '#fff' }} /></button>)}
        </>}
        {sel.length > 0 && <>
          <span className="sep" />
          <button className="txt" title="Bring to front" onClick={() => order(true)}>Front</button>
          <button className="txt" title="Send to back" onClick={() => order(false)}>Back</button>
          <button className="txt" title="Delete (Delete)" onClick={() => { commit(items.filter((i) => !sel.includes(i.id))); setSel([]); }}>Delete</button>
        </>}
        <span className="sep" />
        <button title="Undo (Ctrl+Z)" onClick={() => undo(1)}>↶</button>
        <button title="Redo (Ctrl+Shift+Z)" onClick={() => undo(-1)}>↷</button>
      </div>

      <div className="b-zoom">
        <button onClick={() => { const { cx, cy } = center(); zoomAt(cx, cy, view.k / 1.25); }}>−</button>
        <button className="txt" title="Zoom to 100%" onClick={() => { const { cx, cy } = center(); zoomAt(cx, cy, 1); }}>{Math.round(view.k * 100)}%</button>
        <button onClick={() => { const { cx, cy } = center(); zoomAt(cx, cy, view.k * 1.25); }}>+</button>
        <button className="txt" title="Zoom to fit" onClick={fit}>Fit</button>
        <button className="txt" title="Hide the list for a wider view" onClick={onWide}>{wide ? 'Narrow' : 'Wide'}</button>
      </div>
      {err && <div className="notice error b-err" onClick={() => setErr('')}>{err}</div>}
    </div>
  );
}
