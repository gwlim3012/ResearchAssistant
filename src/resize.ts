// 왼쪽 목록(.side, .entries)의 오른쪽 가장자리를 끌어 너비를 바꾼다. 너비는 이 브라우저에 기억한다.
const PANES: { sel: string; v: string; min: number; max: number }[] = [
  { sel: '.side', v: '--side-w', min: 160, max: 480 },
  { sel: '.entries', v: '--entries-w', min: 200, max: 520 },
];
const root = document.documentElement;
for (const p of PANES) {
  const w = Number(localStorage.getItem('rw' + p.v));
  if (w >= p.min && w <= p.max) root.style.setProperty(p.v, w + 'px');
}
const hit = (e: PointerEvent) => {
  for (const p of PANES) {
    for (const el of document.querySelectorAll<HTMLElement>(p.sel)) {
      const r = el.getBoundingClientRect();
      if (r.width && Math.abs(e.clientX - r.right) <= 4 && e.clientY >= r.top && e.clientY <= r.bottom) return { p, el, r };
    }
  }
  return null;
};
let drag: null | { p: (typeof PANES)[number]; left: number } = null;
let hover = false;
document.addEventListener('pointermove', (e) => {
  if (drag) {
    const w = Math.round(Math.min(drag.p.max, Math.max(drag.p.min, e.clientX - drag.left)));
    root.style.setProperty(drag.p.v, w + 'px');
    localStorage.setItem('rw' + drag.p.v, String(w));
    return;
  }
  const h = !!hit(e);
  if (h !== hover) { hover = h; root.classList.toggle('resize-hover', h); }
});
document.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  const h = hit(e);
  if (!h) return;
  e.preventDefault();
  e.stopPropagation();
  drag = { p: h.p, left: h.r.left };
  root.classList.add('resizing');
}, true);
const end = () => { if (drag) { drag = null; root.classList.remove('resizing'); } };
document.addEventListener('pointerup', end);
document.addEventListener('pointercancel', end);
// 가장자리를 두 번 누르면 원래 너비로
document.addEventListener('dblclick', (e) => {
  const h = hit(e as PointerEvent);
  if (!h) return;
  root.style.removeProperty(h.p.v);
  localStorage.removeItem('rw' + h.p.v);
}, true);
