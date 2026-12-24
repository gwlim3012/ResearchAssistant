import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Library } from './Library';
const loadReader = () => import('./Reader');
const Reader = lazy(() => loadReader().then((m) => ({ default: m.Reader })));
import { Notes } from './Notes';
import { Settings } from './Settings';
import { Search } from './Search';
import { Assistant } from './Assistant';
import { Dialogs } from './dialog';
import { CalendarPage } from './CalendarPage';
import { api, Config, go } from './api';
import { Toasts, toast } from './toast';

type Route = { parts: string[]; query: URLSearchParams };

function parseHash(): Route {
  const raw = location.hash.replace(/^#\/?/, '');
  const [p, q] = raw.split('?');
  return { parts: p.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(q || '') };
}

export function App() {
  const [route, setRoute] = useState(parseHash);
  useEffect(() => {
    // 화면(탭)이 바뀔 때는 부드럽게 넘긴다. 같은 화면 안의 이동은 바로 바꾼다.
    const ORDER: Record<string, number> = { papers: 0, paper: 0.5, notes: 1, calendar: 1.2, assistant: 1.3, search: 1.5, settings: 2 };
    let cur = parseHash().parts[0] || 'papers';
    const on = () => {
      const next = parseHash();
      const page = next.parts[0] || 'papers';
      const vt = (document as any).startViewTransition;
      if (page === cur || !vt || matchMedia('(prefers-reduced-motion: reduce)').matches) { cur = page; return setRoute(next); }
      document.documentElement.dataset.nav = (ORDER[page] ?? 1) >= (ORDER[cur] ?? 1) ? 'forward' : 'back';
      cur = page;
      vt.call(document, () => flushSync(() => setRoute(next)));
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  // 연구 폴더가 Google Drive 안에 있는지 위쪽에 항상 보여준다.
  const [cfg, setCfg] = useState<Config | null>(null);
  useEffect(() => {
    const load = () => api.config().then(setCfg).catch(() => {});
    load();
    window.addEventListener('rw-config', load);
    return () => window.removeEventListener('rw-config', load);
  }, []);

  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const t = setTimeout(() => loadReader().catch(() => {}), 1500);
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);
      if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') || (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearTimeout(t);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const [page = 'papers', a, b] = route.parts;
  // Sync: 열려 있는 화면이 연구 폴더의 최신 내용을 다시 읽는다(다른 PC 에서 바뀐 것이 Drive 로 내려온 뒤 반영).
  const [syncing, setSyncing] = useState(false);
  const sync = async () => {
    if (syncing) return;
    setSyncing(true);
    window.dispatchEvent(new Event('rw-sync'));
    try {
      const [c, papers] = await Promise.all([api.config(), api.papers(), new Promise((r) => setTimeout(r, 600))]);
      setCfg(c);
      toast(`Synced: ${papers.length} papers read from the research folder.`);
    } catch (e) {
      toast((e as Error).message, { error: true });
    }
    setSyncing(false);
  };
  const assistOpened = useRef(false);
  if (page === 'assistant') assistOpened.current = true;
  const tab = page === 'paper' ? 'papers' : page;

  return (
    <div className="app">
      <header className="topbar">
        <a
          className="brand"
          href="#/papers"
          title="Back to the start screen"
          onClick={() => {
            // 처음 화면: 전체 논문 목록, 필터 없음, 맨 위.
            sessionStorage.removeItem('rw.libraryView');
            window.dispatchEvent(new Event('rw-home'));
          }}
        >
          Workspace
        </a>
        <nav>
          <a href="#/papers" className={tab === 'papers' ? 'on' : ''}>Papers</a>
          <a href="#/notes" className={tab === 'notes' ? 'on' : ''}>Notes</a>
          <a href="#/calendar" className={tab === 'calendar' ? 'on' : ''}>Calendar</a>
          <a href="#/assistant" className={tab === 'assistant' ? 'on' : ''}>Assistant</a>
        </nav>
        <input
          key={page === 'search' ? 'in-search' : 'idle'}
          ref={searchRef}
          className="top-search"
          type="search"
          placeholder="Search  (Ctrl+K)"
          defaultValue={page === 'search' ? route.query.get('q') || '' : ''}
          onKeyDown={(e) => {
            const v = (e.target as HTMLInputElement).value.trim();
            if (e.key === 'Enter' && v) go(`#/search?q=${encodeURIComponent(v)}`);
          }}
        />
        <button
          className={'sync-btn' + (syncing ? ' spin' : '')}
          title="Sync: read the latest papers and notes from the research folder"
          aria-label="Sync"
          onClick={sync}
        >
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a9 9 0 0 1-15.5 6.2L3 16" /><path d="M3 21v-5h5" /><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8" /><path d="M21 3v5h-5" />
          </svg>
          Sync
        </button>
        {cfg && (
          <a href="#/settings" className={'sync' + (cfg.inDrive ? ' ok' : '')} title={cfg.dataDir}>
            <i />
            {cfg.inDrive ? 'Saved to Google Drive sync folder' : 'Saved on this PC only · Switch to a Drive folder'}
          </a>
        )}
        <a href="#/settings" className={'gear' + (tab === 'settings' ? ' on' : '') + (cfg ? '' : ' alone')} title="Option" aria-label="Option">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3.2" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.7 1.7 0 0 0 .34-1.87 1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.56-1.11 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34h.01a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87v.01a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1.03z" />
          </svg>
        </a>
      </header>
      <Toasts />
      <Dialogs />
      <main className="main">
        {/* 모르는 주소는 빈 화면 대신 논문 목록을 보여 준다. */}
        {(page === 'papers' || !['paper', 'notes', 'calendar', 'assistant', 'search', 'settings'].includes(page)) && <Library />}
        {page === 'paper' && a && (
          <Suspense fallback={<div className="empty"><p className="pulse">Opening the paper…</p></div>}>
            <Reader key={a} id={a} hl={route.query.get('hl') || undefined} />
          </Suspense>
        )}
        {page === 'notes' && <Notes slug={a} date={b} />}
        {page === 'search' && <Search q={route.query.get('q') || ''} />}
        {/* 한 번 연 뒤에는 숨기기만 한다: 다른 탭에 다녀와도 대화와 진행 중인 답변이 이어진다. */}
        {(page === 'assistant' || assistOpened.current) && (
          <div className="keep" style={{ display: page === 'assistant' ? 'block' : 'none' }}>
            <Assistant active={page === 'assistant'} />
          </div>
        )}
        {page === 'calendar' && <CalendarPage />}
        {page === 'settings' && <Settings />}
      </main>
    </div>
  );
}
