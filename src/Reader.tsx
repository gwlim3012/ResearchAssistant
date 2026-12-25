import { useCallback, useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
// @ts-ignore pdf.js 뷰어 모듈
import { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, cached, flushers, Backlink, Highlight, Paper, Quote, Rect, STATUS, today, Topic } from './api';
import { toast as notify } from './toast';
import { Chat } from './Chat';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

const SUMMARY_PROMPT = "이 논문을 아래 포맷에 맞게 핵심 내용만 간략히 한국어로 정리해 주세요.\nMotivation과 Method 부분은 이해하기 쉽고 명확하게 적어 주세요. 이해하기 어려운 부분은 조금 자세히 적어도 좋습니다.\n논문에 없는 내용은 지어내지 말고, 수치는 논문에 적힌 값만 쓰세요. 머리말이나 맺음말 없이 아래 포맷만 마크다운으로 출력하세요.\n\n# 제목 / 학회 년도\n**keywords**: 분야 / 세부 분야\n\n## 1. Motivation & Problem Statement (연구 배경 및 문제 정의)\n- 저자들이 해결하고자 하는 핵심 문제\n- 기존 연구(Baseline)의 한계점은 무엇이며, 왜 새로운 접근 방식이 필요한지\n- background에 대한 내용과 motivation을 자세히 이해하기 쉽게 설명\n\n## 2. Method & Key Results (제안 방법론 및 핵심 결과)\n- 저자들이 제안하는 방법론(Methodology)이나 이론적 프레임워크\n- 주요 실험 결과(Quantitative Results)\n\n## 3. Conclusion & Impact (결론 및 시사점)\n- 논문의 최종 결론\n- 이 연구가 해당 분야(학계 또는 산업계)에 미치는 영향이나 시사점\n\n## 4. Strengths / Weaknesses\n- 이 논문의 강점 및 약점 (논문을 리뷰하는 측면에서)";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

const COLORS = ['#ffe066', '#a8e6a1', '#a5d2ff', '#ffb3c7', '#b4c2d3'];
const ENGINES: [string, string][] = [['google', 'Google Translate'], ['cc', 'Claude (subscription)'], ['claude', 'Claude (API)'], ['openai', 'GPT']];
const LANGS: [string, string][] = [['ko', 'Korean'], ['en', 'English'], ['ja', 'Japanese'], ['zh-CN', 'Chinese']];

// 선택 영역의 조각난 사각형을 줄 단위로 합친다.
function mergeRects(rs: Rect[]): Rect[] {
  const out: Rect[] = [];
  rs.sort((a, b) => a.y - b.y || a.x - b.x);
  for (const r of rs) {
    const m = out.find(
      (o) => Math.abs(o.y - r.y) < Math.min(o.h, r.h) * 0.6 && r.x <= o.x + o.w + 0.01 && r.x + r.w >= o.x - 0.01,
    );
    if (m) {
      const x2 = Math.max(m.x + m.w, r.x + r.w);
      const y2 = Math.max(m.y + m.h, r.y + r.h);
      m.x = Math.min(m.x, r.x);
      m.y = Math.min(m.y, r.y);
      m.w = x2 - m.x;
      m.h = y2 - m.y;
    } else out.push({ ...r });
  }
  return out;
}

// PDF에서 복사한 텍스트의 줄바꿈과 하이픈 분리를 정리한다.
const cleanText = (s: string) => s.replace(/-\s*\n\s*/g, '').replace(/\s*\n\s*/g, ' ').replace(/\s+/g, ' ').trim();

type Popup = {
  x: number; y: number; text: string; page: number; rects: Rect[];
  translation: string; loading: boolean; error: string;
};

export function Reader({ id, hl }: { id: string; hl?: string }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<any>(null);
  const hlsRef = useRef<Highlight[]>([]);
  const activeRef = useRef<string | null>(null);
  const trToken = useRef(0);
  const pdfDocRef = useRef<any>(null);
  const paperTextRef = useRef<Promise<string> | null>(null);

  const [paper, setPaper] = useState<Paper | null>(null);
  const [hls, setHls] = useState<Highlight[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const [popup, setPopup] = useState<Popup | null>(null);
  const [tab, setTab] = useState<'memo' | 'chat' | 'info'>('memo');
  const [chatQuote, setChatQuote] = useState<Quote | null>(null);
  const [explainReq, setExplainReq] = useState<{ id: number; text: string; quote: Quote } | null>(null);
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [engine, setEngine] = useState(() => localStorage.getItem('rw.trEngine') || 'google');
  const [pageNo, setPageNo] = useState(1);
  const [pages, setPages] = useState(0);
  const [auto, setAuto] = useState(() => localStorage.getItem('rw.autoTranslate') !== '0');
  const [lang, setLang] = useState(() => localStorage.getItem('rw.lang') || 'ko');
  const [topics, setTopics] = useState<Topic[]>(cached.topics || []);
  const [backlinks, setBacklinks] = useState<Backlink[]>([]);
  const [summary, setSummary] = useState({ content: '', model: '', at: '' });
  const [sumBusy, setSumBusy] = useState(false);
  const [sumError, setSumError] = useState('');
  const sumAbort = useRef<AbortController | null>(null);
  useEffect(() => {
    api.summary(id).then(setSummary).catch(() => {});
    return () => sumAbort.current?.abort();
  }, [id]);
  const [citeFor, setCiteFor] = useState<string | null>(null);
  const [toast, setToast] = useState('');

  hlsRef.current = hls;
  activeRef.current = active;

  const flash = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2500);
  };

  // ----- 하이라이트 그리기 -----
  const drawPage = useCallback((n: number) => {
    const pageDiv = containerRef.current?.querySelector<HTMLElement>(`.page[data-page-number="${n}"]`);
    if (!pageDiv) return;
    pageDiv.querySelector('.hl-layer')?.remove();
    const list = hlsRef.current.filter((h) => h.page === n);
    if (!list.length) return;
    const layer = document.createElement('div');
    layer.className = 'hl-layer';
    for (const h of list) {
      for (const r of h.rects) {
        const d = document.createElement('div');
        d.className = 'hl' + (h.id === activeRef.current ? ' active' : '');
        d.dataset.hl = h.id;
        d.style.cssText = `left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%;background:${h.color}`;
        layer.appendChild(d);
      }
    }
    pageDiv.appendChild(layer);
  }, []);

  const drawAll = useCallback(() => {
    containerRef.current?.querySelectorAll<HTMLElement>('.page').forEach((p) => drawPage(Number(p.dataset.pageNumber)));
  }, [drawPage]);

  useEffect(() => {
    drawAll();
  }, [hls, active, drawAll]);

  // ----- PDF 열기 -----
  useEffect(() => {
    const container = containerRef.current!;
    const eventBus = new EventBus();
    const linkService = new PDFLinkService({ eventBus });
    const viewer = new PDFViewer({ container, viewer: container.firstElementChild, eventBus, linkService });
    linkService.setViewer(viewer);
    viewerRef.current = viewer;
    eventBus.on('pagesinit', () => {
      viewer.currentScaleValue = 'page-width';
      setPages(viewer.pagesCount);
      setReady(true);
    });
    eventBus.on('pagerendered', (e: any) => drawPage(e.pageNumber));
    eventBus.on('pagechanging', (e: any) => setPageNo(e.pageNumber));

    const task = pdfjsLib.getDocument({ url: `/api/papers/${id}/file` });
    task.promise.then(
      (pdf) => {
        pdfDocRef.current = pdf;
        viewer.setDocument(pdf);
        linkService.setDocument(pdf, null);
      },
      (e) => {
        if (e?.name !== 'AbortException') setError('Couldn’t open the PDF. Check that file sync has finished.');
      },
    );
    api.paper(id).then(setPaper).catch((e) => setError(e.message));
    api.annotations(id).then((list) => {
      setHls(list);
      setLoaded(true);
    }).catch((e) => setError(e.message));
    api.topics().then(setTopics);
    api.backlinks(id).then(setBacklinks);

    const onResize = () => {
      if (viewer.currentScaleValue === 'page-width') viewer.currentScaleValue = 'page-width';
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      task.destroy();
    };
  }, [id, drawPage]);

  // 처음 읽기 시작하면 상태를 "읽는 중"으로 바꾼다.
  useEffect(() => {
    if (paper?.status === 'unread') api.updatePaper(id, { status: 'reading' }).then(setPaper);
  }, [paper?.status, id]);

  // 챗봇에 보낼 논문 전문. 처음 질문할 때 한 번만 추출한다.
  const getPaperText = useCallback(() => {
    if (!paperTextRef.current) {
      paperTextRef.current = (async () => {
        // PDF 가 아직 열리는 중이면 기다린다. 끝내 못 열면 빈 본문을 기억해 두지 않고 오류로 알린다.
        let pdf = pdfDocRef.current;
        for (let i = 0; !pdf && i < 100; i++) {
          await new Promise((r) => setTimeout(r, 200));
          pdf = pdfDocRef.current;
        }
        if (!pdf) {
          paperTextRef.current = null;
          throw new Error('The PDF is still loading. Try again in a moment.');
        }
        const parts: string[] = [];
        for (let n = 1; n <= pdf.numPages; n++) {
          const tc = await (await pdf.getPage(n)).getTextContent();
          const text = tc.items.map((it: any) => (it.str || '') + (it.hasEOL ? '\n' : '')).join('');
          parts.push(`[${n}쪽]\n${text}`);
        }
        return parts.join('\n\n');
      })();
    }
    return paperTextRef.current;
  }, []);

  // 하이라이트·주석 변경 기록 (Ctrl+Z / Ctrl+Y). 논문을 연 동안만 유지한다.
  const undoStack = useRef<Highlight[][]>([]);
  const redoStack = useRef<Highlight[][]>([]);
  const [, bumpHistory] = useState(0);
  useEffect(() => {
    undoStack.current = [];
    redoStack.current = [];
    bumpHistory((n) => n + 1);
  }, [id]);

  // 이 화면이 닫힌 뒤에 끝난 작업(번역 등)이 예전 목록으로 저장하지 못하게 한다.
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  // 저장은 한 번에 하나씩 보낸다. 보내는 동안 쌓인 변경은 가장 최근 목록 하나로 합쳐 다음에 보낸다(순서가 뒤바뀌어 옛 목록이 남는 일이 없다).
  const queued = useRef<Highlight[] | null>(null);
  const sending = useRef<Promise<void> | null>(null);
  const pump = () => {
    if (sending.current) return sending.current;
    sending.current = (async () => {
      while (queued.current) {
        const list = queued.current;
        queued.current = null;
        try {
          await api.saveAnnotations(id, list);
        } catch (e) {
          // 더 새로운 목록이 기다리고 있으면 그것을 보내고, 아니면 알린다(다음 변경 때 전체가 다시 저장된다).
          if (!queued.current) flash('Highlight save failed: ' + (e as Error).message);
        }
      }
      sending.current = null;
    })();
    return sending.current;
  };
  useEffect(() => {
    const flush = () => sending.current || undefined;
    flushers.add(flush);
    return () => void flushers.delete(flush);
  }, []);

  const save = (next: Highlight[], record = true) => {
    if (!alive.current) return;
    // 하이라이트를 불러오기 전에는 저장하지 않는다(읽기 실패를 빈 목록으로 덮어쓰지 않게).
    if (!loaded) return flash('Highlights haven’t loaded yet, so this wasn’t saved. Reload and try again.');
    if (record) {
      undoStack.current = [...undoStack.current.slice(-99), hlsRef.current];
      redoStack.current = [];
      bumpHistory((n) => n + 1);
    }
    hlsRef.current = next;
    setHls(next);
    queued.current = next;
    pump();
  };
  const stepHistory = (dir: 'undo' | 'redo') => {
    const from = dir === 'undo' ? undoStack : redoStack;
    const to = dir === 'undo' ? redoStack : undoStack;
    const target = from.current[from.current.length - 1];
    if (!target || !loaded) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, hlsRef.current];
    bumpHistory((n) => n + 1);
    save(target, false);
    flash(dir === 'undo' ? 'Undone.' : 'Redone.');
  };
  const stepRef = useRef(stepHistory);
  stepRef.current = stepHistory;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k !== 'z' && k !== 'y') return;
      // 글을 입력하는 중에는 입력칸 자체의 되돌리기가 동작하게 둔다.
      const t = e.target as HTMLElement | null;
      if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
      e.preventDefault();
      stepRef.current(k === 'y' || e.shiftKey ? 'redo' : 'undo');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const jumpTo = useCallback((hid: string) => {
    const h = hlsRef.current.find((x) => x.id === hid);
    const viewer = viewerRef.current;
    if (!h || !viewer) return;
    setActive(hid);
    setTab('memo');
    viewer.scrollPageIntoView({ pageNumber: h.page });
    let tries = 0;
    const center = () => {
      const el = containerRef.current?.querySelector(`.hl[data-hl="${hid}"]`);
      if (el) el.scrollIntoView({ block: 'center' });
      else if (tries++ < 20) setTimeout(center, 150);
    };
    setTimeout(center, 50);
    document.querySelector(`.memo[data-hl="${hid}"]`)?.scrollIntoView({ block: 'nearest' });
  }, []);

  // 노트의 인용 링크(#/paper/ID?hl=...)로 들어온 경우 그 위치로 이동
  useEffect(() => {
    if (hl && ready && loaded) jumpTo(hl);
  }, [hl, ready, loaded, jumpTo]);

  // ----- 드래그 선택 → 번역 팝업 -----
  const translate = useCallback(async (text: string, to: string, eng: string) => {
    const token = ++trToken.current;
    setPopup((p) => p && { ...p, loading: true, error: '' });
    try {
      const r = await api.translate(text, to, eng);
      if (token === trToken.current) setPopup((p) => p && { ...p, translation: r.text, loading: false });
    } catch (e) {
      if (token === trToken.current) setPopup((p) => p && { ...p, loading: false, error: (e as Error).message });
    }
  }, []);

  const onMouseUp = (ev: React.MouseEvent) => {
    const sel = window.getSelection();
    const container = containerRef.current!;
    if (!sel || sel.isCollapsed || !sel.rangeCount) {
      // 선택 없이 클릭: 하이라이트를 눌렀는지 확인
      const pageDiv = (ev.target as Element).closest<HTMLElement>('.page');
      const base = pageDiv?.querySelector('.textLayer') || pageDiv;
      if (!pageDiv || !base) return;
      const br = base.getBoundingClientRect();
      const x = (ev.clientX - br.left) / br.width;
      const y = (ev.clientY - br.top) / br.height;
      const n = Number(pageDiv.dataset.pageNumber);
      const hit = hlsRef.current.find(
        (h) => h.page === n && h.rects.some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h),
      );
      setActive(hit ? hit.id : null);
      if (hit) {
        setTab('memo');
        setTimeout(() => document.querySelector(`.memo[data-hl="${hit.id}"]`)?.scrollIntoView({ block: 'nearest' }), 0);
      }
      return;
    }
    const text = cleanText(sel.toString());
    if (!text) return;
    const range = sel.getRangeAt(0);
    const startNode = range.startContainer;
    const startEl = (startNode.nodeType === 1 ? startNode : startNode.parentElement) as Element | null;
    const pageDiv = startEl?.closest<HTMLElement>('.page');
    if (!pageDiv || !container.contains(pageDiv)) return;
    const base = pageDiv.querySelector('.textLayer') || pageDiv;
    const br = base.getBoundingClientRect();
    const clientRects = [...range.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
    if (!clientRects.length) return;
    const rects = mergeRects(
      clientRects
        .map((r) => ({ x: (r.left - br.left) / br.width, y: (r.top - br.top) / br.height, w: r.width / br.width, h: r.height / br.height }))
        // 페이지 밖으로 나간 조각과 페이지 전체를 덮는 조각은 버린다.
        .filter((r) => r.y >= -0.01 && r.y + r.h <= 1.01 && r.x >= -0.01 && r.x + r.w <= 1.01 && r.h < 0.12),
    );
    if (!rects.length) return;
    const last = clientRects[clientRects.length - 1];
    const x = Math.max(8, Math.min(last.left, window.innerWidth - 400));
    const y = Math.min(last.bottom + 8, window.innerHeight - 230);
    setPopup({ x, y, text, page: Number(pageDiv.dataset.pageNumber), rects, translation: '', loading: false, error: '' });
    if (auto) translate(text, lang, engine);
  };

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (popupRef.current?.contains(e.target as Node)) return;
      trToken.current++;
      setPopup(null);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && setPopup(null);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', key);
    };
  }, []);

  useEffect(() => {
    if (!popup) setNoteDraft(null);
  }, [popup]);

  const addHighlight = (color: string, withTranslation: boolean, note = '') => {
    if (!popup) return;
    const h: Highlight = {
      id: 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      page: popup.page,
      rects: popup.rects,
      text: popup.text,
      color,
      note,
      translation: withTranslation && popup.translation ? popup.translation : undefined,
      createdAt: new Date().toISOString(),
    };
    save([...hlsRef.current, h]);
    setActive(h.id);
    setTab('memo');
    setPopup(null);
    window.getSelection()?.removeAllRanges();
    setTimeout(() => document.querySelector(`.memo[data-hl="${h.id}"]`)?.scrollIntoView({ block: 'nearest' }), 50);
  };

  // 고른 구절을 바로 설명해 달라고 챗봇에 보낸다.
  const explain = () => {
    if (!popup) return;
    setExplainReq({ id: Date.now(), text: '이 구절을 논문의 맥락에 맞춰 쉽게 설명해 주세요. 어려운 용어와 개념도 함께 풀어 주세요.', quote: { text: popup.text, page: popup.page, rects: popup.rects } });
    setTab('chat');
    setPopup(null);
    window.getSelection()?.removeAllRanges();
  };
  // 고른 구절에 주석을 달아 하이라이트로 저장한다.
  const saveNote = () => {
    if (!noteDraft?.trim()) return;
    addHighlight(COLORS[0], false, noteDraft.trim());
  };

  const askAbout = () => {
    if (!popup) return;
    setChatQuote({ text: popup.text, page: popup.page, rects: popup.rects });
    setTab('chat');
    setPopup(null);
  };

  // 챗봇 답변을 인용 구절의 하이라이트 메모로 저장한다.
  const saveAnswerAsMemo = (q: Quote, answer: string) => {
    const h: Highlight = {
      id: 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      page: q.page,
      rects: q.rects,
      text: q.text,
      color: COLORS[2],
      note: answer,
      createdAt: new Date().toISOString(),
    };
    save([...hlsRef.current, h]);
    setActive(h.id);
    setTab('memo');
    flash('Saved the answer as a highlight note.');
  };

  const patchHl = (hid: string, p: Partial<Highlight>) => save(hlsRef.current.map((h) => (h.id === hid ? { ...h, ...p } : h)));
  const removeHl = (hid: string) => {
    const before = hlsRef.current;
    if (!before.some((h) => h.id === hid)) return;
    const at = before.findIndex((h) => h.id === hid);
    const removed = before[at];
    save(before.filter((h) => h.id !== hid));
    // 되돌리기는 지운 것 하나만 원래 자리에 다시 넣는다(그 뒤에 추가하거나 고친 것은 그대로 둔다).
    notify('Highlight deleted.', {
      action: {
        label: 'Undo',
        run: () => {
          const cur = hlsRef.current;
          if (cur.some((h) => h.id === hid)) return;
          save([...cur.slice(0, at), removed, ...cur.slice(at)]);
        },
      },
    });
  };

  const [translating, setTranslating] = useState<string | null>(null);
  const translateHl = async (h: Highlight) => {
    setTranslating(h.id);
    try {
      const r = await api.translate(h.text, lang, engine);
      patchHl(h.id, { translation: r.text });
    } catch (e) {
      flash('Translation failed: ' + (e as Error).message);
    }
    setTranslating(null);
  };

  const cite = async (h: Highlight, slug: string) => {
    const safe = (s: string) => s.replace(/</g, '&lt;').replace(/\[/g, '(').replace(/\]/g, ')');
    const lines = [`> ${safe(h.text)}`];
    if (h.note) lines.push('>', `> 메모: ${safe(h.note)}`);
    lines.push('>', `> — [${safe(paper?.title || '논문')}, ${h.page}쪽](#/paper/${id}?hl=${h.id})`);
    try {
      await api.appendNote(slug, today(), lines.join('\n'), id);
      setCiteFor(null);
      flash('Added the quote to today’s research note.');
      api.backlinks(id).then(setBacklinks);
    } catch (e) {
      flash((e as Error).message);
    }
  };

  const zoom = (f: number) => {
    const v = viewerRef.current;
    if (v) v.currentScale = Math.max(0.4, Math.min(4, v.currentScale * f));
  };
  const fit = () => {
    if (viewerRef.current) viewerRef.current.currentScaleValue = 'page-width';
  };

  const patchPaper = (p: Partial<Paper>) => api.updatePaper(id, p).then(setPaper);

  // 논문 요약: 챗봇에서 고른 모델(없으면 쓸 수 있는 첫 모델)로 정해진 포맷의 요약을 만든다.
  async function summarize() {
    if (sumBusy) return sumAbort.current?.abort();
    setTab('info');
    setSumError('');
    setSumBusy(true);
    const before = summary;
    const ac = new AbortController();
    sumAbort.current = ac;
    try {
      let model = localStorage.getItem('rw.chatModel') || '';
      if (!model) {
        const m = await api.models();
        model = [...m.subscription.map((x) => `cc:${x}`), ...m.claude.map((x) => `claude:${x}`), ...m.openai.map((x) => `openai:${x}`)][0] || '';
      }
      if (!model) throw new Error('No AI model available. Connect your Claude subscription or an API key in Option.');
      const meta = paper ? `제목: ${paper.title}\n저자: ${paper.authors}\n연도: ${paper.year}\n태그: ${paper.tags.join(', ')}\n\n` : '';
      let text = '';
      setSummary({ content: '', model, at: '' });
      await api.chat(id, { model, messages: [{ role: 'user', content: meta + SUMMARY_PROMPT }], paperText: await getPaperText() }, (t) => { text += t; setSummary({ content: text, model, at: '' }); }, ac.signal);
      if (!text.trim()) throw new Error('The summary came back empty.');
      setSummary(await api.saveSummary(id, text.trim(), model));
    } catch (e) {
      setSummary(before);
      if (!ac.signal.aborted) setSumError((e as Error).message);
    } finally {
      setSumBusy(false);
    }
  }
  const sorted = [...hls].sort((a, b) => a.page - b.page || (a.rects[0]?.y || 0) - (b.rects[0]?.y || 0));

  return (
    <div className="reader">
      <div className="reader-bar">
        <a href="#/papers" className="back" title="Back to the paper list">
          <svg viewBox="0 0 10 16" width="8" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M8 2L2 8l6 6" /></svg>
          Library
        </a>
        <div className="rtitle" title={paper?.title}>{paper?.title || '…'}</div>
        <span className="pageno">{pages ? `${pageNo} / ${pages}` : ''}</span>
        <div className="zoomgrp">
          <button onClick={() => zoom(1 / 1.15)} title="Zoom out" aria-label="Zoom out">−</button>
          <button onClick={fit} title="Fit the page to the width">Fit</button>
          <button onClick={() => zoom(1.15)} title="Zoom in" aria-label="Zoom in">+</button>
        </div>
        <button className="icon" title="Undo highlight change (Ctrl+Z)" disabled={!undoStack.current.length} onClick={() => stepHistory('undo')}>↶</button>
        <button className="icon" title="Redo highlight change (Ctrl+Y)" disabled={!redoStack.current.length} onClick={() => stepHistory('redo')}>↷</button>
        <span className="sep" />
        <label className="chk">
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => {
              setAuto(e.target.checked);
              localStorage.setItem('rw.autoTranslate', e.target.checked ? '1' : '0');
            }}
          />
          Translate on select
        </label>
        <select
          value={engine}
          title="Translation engine"
          onChange={(e) => {
            setEngine(e.target.value);
            localStorage.setItem('rw.trEngine', e.target.value);
          }}
        >
          {ENGINES.map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
        <select
          value={lang}
          title="Target language"
          onChange={(e) => {
            setLang(e.target.value);
            localStorage.setItem('rw.lang', e.target.value);
          }}
        >
          {LANGS.map(([k, v]) => (
            <option key={k} value={k}>{v}</option>
          ))}
        </select>
        <button className="sum-btn" onClick={summarize}>{sumBusy ? 'Stop summary' : 'Summarize'}</button>
      </div>

      <div className="reader-body">
        <div className="pdf-wrap">
          <div className="pdf-container" ref={containerRef} onMouseUp={onMouseUp}>
            <div className="pdfViewer" />
          </div>
          {error && <div className="pdf-error">{error}</div>}
        </div>

        <aside className="panel">
          <div className="tabs">
            <button className={tab === 'memo' ? 'on' : ''} onClick={() => setTab('memo')}>Highlights{hls.length > 0 && <i>{hls.length}</i>}</button>
            <button className={tab === 'chat' ? 'on' : ''} onClick={() => setTab('chat')}>Chat</button>
            <button className={tab === 'info' ? 'on' : ''} onClick={() => setTab('info')}>Info</button>
          </div>

          {tab === 'memo' && (
            <div className="panel-body">
              {sorted.length === 0 && (
                <div className="empty small">
                  <p>Select text in the PDF to open the popup. Click a color to highlight, "Note" to annotate, "Ask" to question it, or "Explain" for an instant explanation.</p>
                </div>
              )}
              {sorted.map((h) => (
                <div key={h.id} data-hl={h.id} className={'memo' + (active === h.id ? ' active' : '')} style={{ borderLeftColor: h.color }}>
                  <div className="memo-head">
                    <button className="link" onClick={() => jumpTo(h.id)}>p. {h.page}</button>
                    <span className="swatches">
                      {COLORS.map((c) => (
                        <button key={c} className={'sw' + (c === h.color ? ' on' : '')} style={{ background: c }} title="Change color" onClick={() => patchHl(h.id, { color: c })} />
                      ))}
                    </span>
                    <button className="icon" title="Delete highlight" onClick={() => removeHl(h.id)}>✕</button>
                  </div>
                  <blockquote onClick={() => jumpTo(h.id)}>{h.text}</blockquote>
                  {h.translation && <div className="memo-tr">{h.translation}</div>}
                  <textarea
                    key={h.id + ':' + h.note}
                    placeholder="Note"
                    defaultValue={h.note}
                    rows={h.note ? Math.min(6, h.note.split('\n').length + 1) : 1}
                    onBlur={(e) => e.target.value !== h.note && patchHl(h.id, { note: e.target.value })}
                  />
                  <div className="memo-actions">
                    {!h.translation && <button className="link" disabled={translating === h.id} onClick={() => translateHl(h)}>{translating === h.id ? 'Translating…' : 'Add translation'}</button>}
                    {h.translation && <button className="link" onClick={() => patchHl(h.id, { translation: undefined })}>Remove translation</button>}
                    <button className="link" onClick={() => setCiteFor(citeFor === h.id ? null : h.id)}>Quote in notes</button>
                  </div>
                  {citeFor === h.id && (
                    <div className="cite">
                      {topics.length === 0 ? (
                        <span>Create a topic in <a href="#/notes">Notes</a> first.</span>
                      ) : (
                        <>
                          <span>Add to today’s entry in:</span>
                          {topics.map((t) => (
                            <button key={t.slug} className="chip" onClick={() => cite(h, t.slug)}>
                              <i style={{ background: t.color }} />
                              {t.name}
                            </button>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* 답변을 받는 중에 다른 탭으로 가도 끊기지 않도록 챗봇은 항상 유지하고 숨기기만 한다. */}
          <div className="chat-wrap" style={{ display: tab === 'chat' ? 'flex' : 'none' }}>
            <Chat
              paperId={id}
              paperTitle={paper?.title || '논문'}
              getPaperText={getPaperText}
              quote={chatQuote}
              auto={explainReq}
              clearQuote={() => setChatQuote(null)}
              topics={topics}
              onSaveMemo={saveAnswerAsMemo}
              onNoteAdded={() => api.backlinks(id).then(setBacklinks)}
              flash={flash}
            />
          </div>

          {tab === 'info' && paper && (
            <div className="panel-body info">
              <div className="sum-head">
                <h4>Summary</h4>
                {summary.at && !sumBusy && <span className="muted">{summary.model.replace(/^[a-z]+:/, '')} · {summary.at.slice(0, 10)}</span>}
                <button onClick={summarize}>{sumBusy ? 'Stop' : summary.content ? 'Summarize again' : 'Summarize'}</button>
              </div>
              {sumError && <div className="notice error">{sumError}</div>}
              {sumBusy && !summary.content && <p className="hint pulse">Reading and summarizing the paper…</p>}
              {summary.content && <div className={'md-view summary' + (sumBusy ? ' busy' : '')} dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(marked.parse(summary.content, { async: false, breaks: true }) as string) }} />}
              <h4>Details</h4>
              <label>Title<textarea key={paper.title} defaultValue={paper.title} rows={3} onBlur={(e) => e.target.value !== paper.title && patchPaper({ title: e.target.value })} /></label>
              <label>Authors<input key={paper.authors} defaultValue={paper.authors} onBlur={(e) => e.target.value !== paper.authors && patchPaper({ authors: e.target.value })} /></label>
              <div className="two">
                <label>Year<input key={paper.year} defaultValue={paper.year} onBlur={(e) => e.target.value !== paper.year && patchPaper({ year: e.target.value })} /></label>
                <label>Status
                  <select value={paper.status} onChange={(e) => patchPaper({ status: e.target.value })}>
                    {Object.entries(STATUS).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </label>
              </div>
              <label>Category<input key={paper.category} defaultValue={paper.category} onBlur={(e) => e.target.value.trim() !== paper.category && patchPaper({ category: e.target.value.trim() })} /></label>
              <label>Tags (comma-separated)
                <input
                  key={paper.tags.join(',')}
                  defaultValue={paper.tags.join(', ')}
                  onBlur={(e) => patchPaper({ tags: e.target.value.split(',').map((s) => s.trim()).filter(Boolean) })}
                />
              </label>
              {paper.source && <p className="src"><a href={paper.source} target="_blank" rel="noreferrer">{paper.source}</a></p>}
              <h4>Linked notes</h4>
              {backlinks.length === 0 && <p className="hint">None yet.</p>}
              {backlinks.map((b) => (
                <a key={b.slug + b.date} className="backlink" href={`#/notes/${encodeURIComponent(b.slug)}/${b.date}`}>
                  <b>{b.name}</b> <span>{b.date}</span>
                </a>
              ))}
            </div>
          )}
        </aside>
      </div>

      {popup && (
        <div className="sel-popup" ref={popupRef} style={{ left: popup.x, top: popup.y }}>
          <div className="tr">
            {popup.loading && <span className="muted">Translating…</span>}
            {popup.error && <span className="err">{popup.error}</span>}
            {!popup.loading && !popup.error && popup.translation}
            {!popup.loading && !popup.error && !popup.translation && <span className="muted">Click a color to highlight, or click Translate.</span>}
          </div>
          {noteDraft !== null && (
            <div className="sel-note">
              <textarea
                autoFocus
                rows={2}
                placeholder="Write a note for this passage (Enter to save, Shift+Enter for a new line)"
                value={noteDraft}
                onChange={(e) => setNoteDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    saveNote();
                  }
                }}
              />
              <button className="primary" disabled={!noteDraft.trim()} onClick={saveNote}>Save</button>
            </div>
          )}
          <div className="row">
            {COLORS.map((c) => (
              <button key={c} className="sw big" style={{ background: c }} title="Highlight in this color" onClick={() => addHighlight(c, false, noteDraft?.trim() || '')} />
            ))}
            <span className="grow" />
            <button className={noteDraft !== null ? 'on' : ''} title="Highlight this passage with a note" onClick={() => setNoteDraft(noteDraft === null ? '' : null)}>Note</button>
            <button title="Quote this passage and type your own question" onClick={askAbout}>Ask</button>
            <button title="Ask AI to explain this passage right away" onClick={explain}>Explain</button>
            {!popup.translation && !popup.loading && <button onClick={() => translate(popup.text, lang, engine)}>Translate</button>}
            {popup.translation && <button onClick={() => addHighlight(COLORS[0], true)}>Save with translation</button>}
          </div>
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
