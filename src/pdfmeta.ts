// PDF 에서 제목·저자·연도를 알아낸다.
// PDF 안에 적힌 정보(Title, Author)는 비어 있거나 첫 저자만 들어 있는 일이 흔해서,
// 첫 쪽에 실제로 찍힌 글자(가장 큰 글씨 = 제목, 그 아래 = 저자)를 함께 읽는다.

export type TextItem = { str: string; transform: number[]; width: number };
export type PdfInfo = { Title?: string; Author?: string; CreationDate?: string };
export type Meta = { title: string; authors: string; year: string };

type Piece = { s: string; x: number; y: number; w: number; size: number };
type Line = { y: number; size: number; pieces: Piece[]; text: string };

const letters = (s: string) => (s.match(/\p{L}/gu) || []).length;
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const isUpper = (s: string) => letters(s) > 0 && s === s.toUpperCase() && s !== s.toLowerCase();
const SMALL = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'for', 'to', 'with', 'via', 'at', 'by', 'from', 'as', 'is', 'not', 'vs']);

// "HOW LINEAR ATTENTION REMEMBERS" → "How Linear Attention Remembers"
function titleCase(s: string, name = false) {
  return s
    .toLowerCase()
    .split(' ')
    .map((w, i) => (!name && i > 0 && SMALL.has(w) ? w : w.replace(/(^|[-'’.])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase())))
    .join(' ');
}

// 같은 줄에 놓인 글자 조각을 한 줄로 묶는다. 위첨자(소속 번호)는 버리고,
// 같은 줄의 더 작은 글씨(이름 옆 소속)는 탭으로 갈라 놓는다. 작은 대문자(small caps)는 이어 붙인다.
function toLines(items: TextItem[]): Line[] {
  const pieces: Piece[] = [];
  for (const it of items) {
    const t = it.transform;
    if (!it.str || !it.str.trim() || !t) continue;
    if (Math.abs(t[1]) > 0.01 || Math.abs(t[2]) > 0.01) continue; // 세로로 찍힌 arXiv 표시 등
    const size = Math.hypot(t[2], t[3]);
    if (!size) continue;
    pieces.push({ s: it.str, x: t[4], y: t[5], w: it.width || 0, size });
  }
  pieces.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const p of pieces) {
    const line = lines.slice(-4).find((l) => Math.abs(p.y - l.y) <= 0.45 * Math.max(p.size, l.size));
    if (!line) lines.push({ y: p.y, size: p.size, pieces: [p], text: '' });
    else {
      line.pieces.push(p);
      if (p.size > line.size + 0.05) { line.size = p.size; line.y = p.y; }
    }
  }
  for (const l of lines) {
    l.pieces.sort((a, b) => a.x - b.x);
    let out = '';
    let end = -Infinity;
    let prevMain = false;
    for (const p of l.pieces) {
      const small = p.size < 0.9 * l.size;
      const gap = p.x - end;
      if (small && Math.abs(p.y - l.y) > 0.12 * l.size && p.s.trim().length <= 6) continue; // 위·아래 첨자
      const caps = small && prevMain && gap < 0.3 * l.size && isUpper(p.s) && p.size > 0.7 * l.size;
      if (small && !caps) { out += '\t'; end = p.x + p.w; prevMain = false; continue; }
      if (out && end > -Infinity) {
        if (gap > 0.6 * l.size) out += '\t'; // 낱말 사이보다 넓게 떨어져 있으면 다른 칸(다른 저자)
        else if (gap > 0.18 * p.size && !/\s$/.test(out) && !/^\s/.test(p.s)) out += ' ';
      }
      out += p.s;
      end = p.x + p.w;
      prevMain = true;
    }
    l.text = out.replace(/[ \u00a0]+/g, ' ').replace(/ ?\t[\t ]*/g, '\t').trim();
  }
  return lines.filter((l) => l.text);
}

const BANNER = /\b(journal|transactions|proceedings|conference|symposium|workshop|preprint|arxiv|vol\.|issn|doi|copyright|license[ds]?|under review|submitted|published)\b|https?:|©/i;

function pageTitle(lines: Line[], pageHeight: number): { title: string; bottom: number } | null {
  const cands = lines.filter((l) => l.y > pageHeight * 0.35 && letters(l.text) >= 4 && !BANNER.test(l.text));
  const big = cands.filter((l) => letters(l.text) >= 8 || l.text.trim().split(/\s+/).length >= 2);
  if (!big.length) return null;
  const max = Math.max(...big.map((l) => l.size));
  const first = cands.findIndex((l) => l.size >= 0.93 * max && letters(l.text) >= 3);
  if (first < 0) return null;
  const run = [cands[first]];
  for (let i = first + 1; i < cands.length && run.length < 6; i++) {
    const prev = run[run.length - 1];
    if (cands[i].size < 0.93 * max || prev.y - cands[i].y > 1.9 * max) break;
    run.push(cands[i]);
  }
  let title = '';
  for (const l of run) {
    const t = l.text.replace(/\t/g, ' ');
    title += title && !title.endsWith('-') ? ' ' + t : t;
  }
  title = title.replace(/\s+/g, ' ').replace(/[*†‡§¶∗⋆]+$/u, '').trim();
  if (title.length < 6 || title.length > 300) return null;
  if (isUpper(title)) title = titleCase(title);
  return { title, bottom: run[run.length - 1].y };
}

const AFFIL = /universit|institut|school|college|depart|dept|laborator|\blabs?\b|research|cent(er|re)\b|academy|faculty|hospital|\binc\b|corp|\bltd\b|\bllc\b|gmbh|electronics|technolog|engineering|science|google|microsoft|\bmeta\b|samsung|nvidia|amazon|huawei|alibaba|tencent|\bibm\b|intel\b|qualcomm|kaist|postech|unist|\bmit\b|\beth\b|korea|china|\busa\b|japan|germany|sweden|canada|india|singapore|kingdom|states|france|italy|spain|switzerland|australia|netherlands|taiwan|hong kong|brazil|israel|seoul|beijing|shanghai|equal|contribut|correspond|author|anonymous/i;
const PARTICLE = /^(van|von|de|der|del|della|da|di|la|le|bin|ibn|al|dos|das|den|ten|ter|el|y|e)$/;
const WORD = /^\p{Lu}[\p{L}'’.-]*$/u;

function asName(raw: string): string {
  const s = raw.replace(/[*†‡§¶∗⋆#⋄◦•∥♠♣♥♦✉]+|\d+/gu, ' ').replace(/^\s*(and|&)\s+/i, '').replace(/\s+/g, ' ').replace(/^[\s.,;]+|[\s,;]+$/g, '');
  if (s.length < 4 || s.length > 40 || AFFIL.test(s)) return '';
  const words = s.split(' ');
  if (words.length < 2 || words.length > 5) return '';
  if (!WORD.test(words[0]) || !WORD.test(words[words.length - 1])) return '';
  if (!words.every((w) => WORD.test(w) || PARTICLE.test(w))) return '';
  if (words.every((w) => w.length <= 2)) return '';
  return isUpper(s) ? titleCase(s, true) : s;
}

function namesIn(text: string): string[] {
  if (text.includes('@')) return [];
  // 쉼표로 나열된 줄은 쉼표로만 가른다(양쪽 맞춤으로 낱말 사이가 벌어진 줄을 잘못 가르지 않도록).
  const listed = /,|;|\band\b/.test(text);
  return (listed ? text.replace(/\t/g, ' ') : text).split(/\t|,|;|·|\band\b|&/).map(asName).filter(Boolean);
}

function pageAuthors(lines: Line[], bottom: number, pageHeight: number): string[] {
  const below = lines.filter((l) => l.y < bottom - 0.5 && l.y > pageHeight * 0.25);
  const names: string[] = [];
  let size = 0;
  let miss = 0;
  for (const l of below.slice(0, 40)) {
    const flat = l.text.replace(/\t/g, ' ').replace(/\s+/g, '');
    if (/^(\d+\.?)?(abstract|introduction|keywords|indexterms|ccsconcepts)/i.test(flat)) break;
    if (size && Math.abs(l.size - size) > 0.07 * size) { if (++miss > 4) break; continue; }
    const found = namesIn(l.text);
    // 저자는 제목 가까이에 있다. 멀리 떨어진 그림 속 글자 등을 저자로 잡지 않는다.
    if (!size && bottom - l.y > pageHeight * 0.15) break;
    if (!found.length) {
      // 저자 줄이 끝나고 본문이 시작된 것으로 본다.
      if (size && l.text.length > 70 && !AFFIL.test(l.text)) break;
      if (size && ++miss > 4) break;
      continue;
    }
    if (!size) size = l.size;
    miss = 0;
    for (const n of found) if (!names.some((x) => x.toLowerCase() === n.toLowerCase())) names.push(n);
    if (names.length >= 60) break;
  }
  return names;
}

// "Lee, Kichang; Shin, Yujin" 이나 "A; B and C" 를 이름 목록으로 바꾼다.
export function splitAuthors(raw: string): string[] {
  const s = (raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return [];
  let parts: string[];
  if (s.includes(';')) {
    parts = s.split(';').map((p) => {
      const m = /^([^,]+),\s*([^,]+)$/.exec(p.trim());
      return m ? `${m[2]} ${m[1]}` : p;
    });
  } else parts = s.split(/,|\band\b|&/);
  return parts.map((p) => p.replace(/^\s*(and|&)\s+/i, '').trim()).filter(Boolean);
}

// PDF 에 적힌 제목이 첫 쪽의 어느 줄에 찍혀 있는지 찾는다(저자는 그 아래에 있다).
function findTitle(lines: Line[], embedded: string, pageHeight: number): { bottom: number } | null {
  const target = norm(embedded);
  if (target.length < 8) return null;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].y < pageHeight * 0.35) continue;
    let acc = '';
    for (let j = i; j < Math.min(i + 6, lines.length); j++) {
      acc += norm(lines[j].text);
      if (!target.startsWith(acc)) break;
      if (acc.length >= target.length * 0.85) return { bottom: lines[j].y };
    }
  }
  return null;
}

// 두 제목이 낱말을 얼마나 함께 쓰는지(0~1)
function overlap(a: string, b: string) {
  const A = new Set(a.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const B = new Set(b.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const both = [...A].filter((w) => B.has(w)).length;
  return both / Math.max(1, A.size + B.size - both);
}

const BAD_TITLE = /^(untitled|microsoft word|title|paper title|manuscript|main|paper|template|document\d*|draft|submission|camera[- ]?ready|arxiv)\b|\.(pdf|docx?|tex|dvi|ps|indd)$|^[\w-]+$/i;
export function guessMeta(input: { info?: PdfInfo; items?: TextItem[]; pageHeight?: number; fileName: string }): Meta {
  const info = input.info || {};
  const fallback = input.fileName.replace(/\.pdf$/i, '');
  const lines = input.items?.length ? toLines(input.items) : [];
  const height = input.pageHeight || 792;
  const page = lines.length ? pageTitle(lines, height) : null;

  const embedded = (info.Title || '').replace(/\s+/g, ' ').trim();
  const embeddedOk = embedded.length > 3 && !BAD_TITLE.test(embedded);
  const anchor = embeddedOk && lines.length ? findTitle(lines, embedded, height) : null;
  let title = fallback;
  let below = page?.bottom;
  if (anchor) {
    title = embedded; // 적힌 제목이 첫 쪽에 그대로 찍혀 있다.
    below = anchor.bottom;
  } else if (embeddedOk && page) {
    // 거의 같으면 실제로 찍힌 쪽을(적힌 제목에 군더더기가 낀 경우), 전혀 다르면 적힌 쪽을 쓴다(큰 글씨가 학술지 이름인 경우).
    const same = norm(embedded) === norm(page.title);
    const close = overlap(embedded, page.title) >= 0.6;
    title = !same && (close || embedded.split(' ').length < 4) ? page.title : embedded;
    if (!same && !close && title === embedded) below = undefined;
  } else if (embeddedOk) {
    title = embedded;
  } else if (page) title = page.title;

  const fromInfo = splitAuthors(info.Author || '').filter((n) => letters(n) >= 2 && n.length <= 60);
  const fromPage = below !== undefined ? pageAuthors(lines, below, height) : [];
  let authors = fromInfo;
  if (fromInfo.length < 2 && fromPage.length > fromInfo.length) authors = fromPage;
  else if (fromInfo.length === 1 && !asName(fromInfo[0]) && fromPage.length) authors = fromPage;
  else if (fromInfo.length === 1 && !asName(fromInfo[0])) authors = [];

  const all = (input.items || []).map((i) => i.str).join(' ');
  // arXiv 번호(YYMM.nnnnn)는 처음 올린 해를 알려 준다. 파일을 만든 날짜는 나중에 다시 만든 날일 수 있다.
  const arxiv = /arXiv:\s?(\d{2})(0[1-9]|1[0-2])\.\d{4,5}(?:v\d+)?\s*\[/.exec(all)?.[1];
  const year =
    (arxiv ? `20${arxiv}` : '') ||
    /D:(\d{4})/.exec(info.CreationDate || '')?.[1] ||
    /(?:©|\(c\)|copyright)\s*((?:19|20)\d{2})/i.exec(all)?.[1] ||
    '';

  return { title: title.slice(0, 500), authors: authors.join(', ').slice(0, 500), year };
}
