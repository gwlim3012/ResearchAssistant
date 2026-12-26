import { useEffect, useMemo, useRef, useState } from 'react';
import { api, cached, Folder, go, Paper, STATUS } from './api';
import { guessMeta, type PdfInfo, type TextItem } from './pdfmeta';
import { ask } from './dialog';
import { toast } from './toast';

// 리더에 갔다가 돌아와도 보던 자리 그대로 이어지도록, 고른 폴더·필터·스크롤 위치를 이 창에서 기억한다.
const VIEW_KEY = 'rw.libraryView';
const savedView = (): { cat: string | null; folder: string | null; status: string; q: string; top: number } => {
  try {
    return { cat: null, folder: null, status: '', q: '', top: 0, ...JSON.parse(sessionStorage.getItem(VIEW_KEY) || '{}') };
  } catch {
    return { cat: null, folder: null, status: '', q: '', top: 0 };
  }
};

const NONE = '\u0000none';

// PDF 에 적힌 정보와 첫 쪽에 찍힌 글자로 제목·저자·연도를 알아낸다. 못 읽으면 파일 이름을 쓴다.
async function readMeta(data: ArrayBuffer, fileName: string): Promise<Partial<Paper>> {
  try {
    const [pdfjsLib, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
    pdfjsLib.GlobalWorkerOptions.workerSrc = worker.default;
    const pdf = await pdfjsLib.getDocument({ data: data.slice(0) }).promise;
    try {
      const info = ((await pdf.getMetadata()).info || {}) as PdfInfo;
      let items: TextItem[] = [];
      let pageHeight = 0;
      try {
        const page = await pdf.getPage(1);
        pageHeight = page.view[3] - page.view[1];
        items = (await page.getTextContent()).items as unknown as TextItem[];
      } catch {
        /* 첫 쪽 글자를 못 읽으면 적힌 정보만 쓴다 */
      }
      return guessMeta({ info, items, pageHeight, fileName });
    } finally {
      await pdf.destroy();
    }
  } catch {
    return guessMeta({ fileName });
  }
}

// 사이드바의 작은 선 아이콘(이모지 대신 글자색을 따라가는 선 그림).
function Glyph({ name }: { name: 'folder' | 'stack' | 'tray' }) {
  const d = {
    folder: 'M2.5 5.2c0-.9.7-1.6 1.6-1.6h3l1.5 1.6h5.3c.9 0 1.6.7 1.6 1.6v5.4c0 .9-.7 1.6-1.6 1.6H4.1c-.9 0-1.6-.7-1.6-1.6V5.2z',
    stack: 'M4.2 2.8h7.6c.8 0 1.4.6 1.4 1.4v9.6c0 .8-.6 1.4-1.4 1.4H4.2c-.8 0-1.4-.6-1.4-1.4V4.2c0-.8.6-1.4 1.4-1.4zM5.6 6.4h4.8M5.6 9h4.8M5.6 11.600h2.800',
    tray: 'M2.6 10.200l1.900-5.600c.2-.6.7-1 1.400-1h4.200c.6 0 1.200.4 1.400 1l1.900 5.600v2.200c0 .8-.6 1.400-1.400 1.400H4c-.8 0-1.400-.6-1.400-1.400v-2.200zM2.800 10.200h3.100c.2.900 1 1.500 2.100 1.500s1.900-.6 2.100-1.500h3.100',
  }[name];
  return (
    <svg className="glyph" viewBox="0 0 16 17" width="16" height="17" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

export function Library() {
  const [papers, setPapers] = useState<Paper[]>(cached.papers || []);
  const [loaded, setLoaded] = useState(!!cached.papers);
  const view0 = useRef(savedView()).current;
  const contentRef = useRef<HTMLElement>(null);
  const [cat, setCat] = useState<string | null>(view0.cat);
  // 고른 태그(여러 개). 고른 태그를 모두 가진 논문만 보인다. 예전에 저장된 보기(tag 하나)도 읽는다.
  const [tags, setTags] = useState<string[]>(() => {
    const v = view0 as any;
    return Array.isArray(v.tags) ? v.tags.filter((t: unknown) => typeof t === 'string') : typeof v.tag === 'string' ? [v.tag] : [];
  });
  const toggleTag = (t: string) => setTags((l) => (l.includes(t) ? l.filter((x) => x !== t) : [...l, t]));
  // 사이드바 묶음 접기(다음에 열어도 유지)
  const [closed, setClosed] = useState<Record<string, boolean>>(() => { try { return JSON.parse(localStorage.getItem('rw.sideClosed') || '{}'); } catch { return {}; } });
  const toggle = (k: string) => setClosed((c) => { const n = { ...c, [k]: !c[k] }; localStorage.setItem('rw.sideClosed', JSON.stringify(n)); return n; });
  const [allTags, setAllTags] = useState(false);
  const [folders, setFolders] = useState<Folder[]>(cached.folders || []);
  const [folder, setFolder] = useState<string | null>(view0.folder); // null: 전체, NONE: 폴더 없음
  const [dropOn, setDropOn] = useState<string | null>(null);
  // 행은 어디를 눌러도 열리고, 꾹 누르면(0.3초) 폴더로 끌어 옮길 수 있게 된다.
  const [armed, setArmed] = useState<string | null>(null);
  const press = useRef<{ timer: number; long: boolean }>({ timer: 0, long: false });
  const endPress = () => {
    clearTimeout(press.current.timer);
    setArmed(null);
  };
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const openMenu = (e: React.MouseEvent, items: MenuItem[]) => {
    e.preventDefault();
    e.stopPropagation();
    setMenu({ x: e.clientX, y: e.clientY, items });
  };
  const [status, setStatus] = useState(view0.status);
  const [q, setQ] = useState(view0.q);
  const viewRef = useRef(view0);
  viewRef.current = { cat, folder, status, q, tags, top: viewRef.current.top } as typeof view0;
  useEffect(() => {
    const el = contentRef.current;
    const onScroll = () => { if (el) viewRef.current.top = el.scrollTop; };
    el?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      el?.removeEventListener('scroll', onScroll);
      sessionStorage.setItem(VIEW_KEY, JSON.stringify(viewRef.current));
    };
  }, []);
  useEffect(() => {
    const home = () => {
      setCat(null);
      setTags([]);
      setFolder(null);
      setStatus('');
      setQ('');
      viewRef.current.top = 0;
      contentRef.current?.scrollTo({ top: 0 });
    };
    window.addEventListener('rw-home', home);
    return () => window.removeEventListener('rw-home', home);
  }, []);
  // 목록이 그려진 뒤 보던 위치로 돌아간다.
  useEffect(() => {
    if (loaded && view0.top && contentRef.current) contentRef.current.scrollTo({ top: view0.top, behavior: 'instant' as ScrollBehavior });
  }, [loaded]);
  const [sort, setSort] = useState(() => localStorage.getItem('rw-sort') || 'added');
  const [busy, setBusy] = useState('');
  // AI 정리 결과를 직접 고치는 창
  const [editing, setEditing] = useState<{ id: string; category: string; folder: string; tags: string } | null>(null);
  async function saveEditing() {
    if (!editing) return;
    const tags = [...new Set(editing.tags.split(',').map((t) => t.trim()).filter(Boolean))];
    await patch(editing.id, { category: editing.category.trim(), folder: editing.folder, tags });
    setEditing(null);
  }
  // 우클릭 → AI가 이 논문의 카테고리를 기존 목록에서 고르거나 새로 짓는다.
  async function categorize(p: Paper) {
    setError('');
    setBusy(`Organizing "${p.title.slice(0, 50)}"`);
    try {
      let model = localStorage.getItem('rw.chatModel') || '';
      if (!model) {
        const m = await api.models();
        model = [...m.subscription.map((x) => `cc:${x}`), ...m.claude.map((x) => `claude:${x}`), ...m.openai.map((x) => `openai:${x}`)][0] || '';
      }
      if (!model) throw new Error('No AI model is available. Connect a Claude subscription or an API key in Option.');
      const r = await api.categorize(p.id, model);
      const how = r.basis === 'title' ? ' (from the title only: no abstract or summary yet)' : '';
      // 비어 있던 칸은 바로 채우고, 이미 있던 카테고리·폴더를 바꾸는 것은 확인을 받는다. 태그는 덧붙이기만 한다.
      const next: Partial<Paper> = {};
      const done: string[] = [];
      const asks: string[] = [];
      if (r.category !== r.previous) {
        if (r.previous) asks.push(`Category:  ${r.previous}  →  ${r.category}${r.isNew ? ' (new)' : ''}`);
        else { next.category = r.category; done.push(`category "${r.category}"${r.isNew ? ' (new)' : ''}`); }
      }
      if (r.folder && r.folder !== r.previousFolder) {
        if (r.previousFolder) asks.push(`Folder:  ${r.previousFolder}  →  ${r.folder}`);
        else { next.folder = r.folder; done.push(`folder "${r.folder}"`); }
      }
      if (r.tags.length) { next.tags = [...p.tags, ...r.tags]; done.push(`tags +${r.tags.join(', ')}`); }
      if (asks.length && confirm(`Move "${p.title}"?\n\n${asks.join('\n')}${how}`)) {
        if (r.previous && r.category !== r.previous) { next.category = r.category; done.push(`category "${r.category}"`); }
        if (r.previousFolder && r.folder && r.folder !== r.previousFolder) { next.folder = r.folder; done.push(`folder "${r.folder}"`); }
      }
      if (!Object.keys(next).length) {
        toast(`Nothing to change${how}.`);
      } else {
        const before: Partial<Paper> = { category: p.category, folder: p.folder || '', tags: p.tags };
        await patch(p.id, next);
        // 누를 때까지 남아 있는 알림: 확인 / 되돌리기 / 직접 수정
        toast(`Organized "${p.title.slice(0, 40)}${p.title.length > 40 ? '…' : ''}": ${done.join(' · ')}${how}`, {
          sticky: true,
          actions: [
            { label: 'OK', primary: true, run: () => {} },
            { label: 'Undo', run: () => patch(p.id, before) },
            { label: 'Edit', run: () => setEditing({ id: p.id, category: next.category ?? p.category ?? '', folder: next.folder ?? p.folder ?? '', tags: (next.tags ?? p.tags).join(', ') }) },
          ],
        });
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy('');
  }
  const [error, setError] = useState('');
  const [arxiv, setArxiv] = useState('');
  const [dragging, setDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = () => {
    api.papers().then(setPapers).catch((e) => setError(e.message)).finally(() => setLoaded(true));
    api.folders().then(setFolders).catch(() => {});
  };
  useEffect(() => {
    load();
    // Sync 버튼: 연구 폴더에서 목록을 다시 읽는다.
    window.addEventListener('rw-sync', load);
    return () => window.removeEventListener('rw-sync', load);
  }, []);

  const cats = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of papers) if (p.category) m.set(p.category, (m.get(p.category) || 0) + 1);
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [papers]);
  const uncategorized = papers.filter((p) => !p.category).length;
  // 태그: 많이 쓰는 순. 학회·연도 태그(예: "MobiSys 2025")는 뒤로 보낸다.
  const tagList = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of papers) for (const t of p.tags) m.set(t, (m.get(t) || 0) + 1);
    const venue = (t: string) => (/\b(19|20)\d{2}\b/.test(t) ? 1 : 0);
    return [...m.entries()].sort((a, b) => venue(a[0]) - venue(b[0]) || b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [papers]);

  const inFolder = (name: string) => papers.filter((p) => (p.folder || '') === name).length;
  const currentFolder = folder && folder !== NONE ? folder : '';

  const currentDesc = folders.find((f) => f.name === currentFolder)?.description || '';

  // 저장 실패를 조용히 넘기지 않는다: 알리고, 화면을 실제 상태로 되돌린다.
  const guard = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      toast((e as Error).message || 'That didn’t work.', { error: true });
      load();
    }
  };
  const paperMenu = (p: Paper): MenuItem[] => [
    { label: 'Open', run: () => go(`#/paper/${p.id}`) },
    ...folders.filter((f) => f.name !== (p.folder || '')).map((f) => ({ label: `Move to "${f.name}"`, run: () => patch(p.id, { folder: f.name }) })),
    { label: 'Organize with AI', run: () => categorize(p) },
    ...(p.folder ? [{ label: 'Remove from folder', run: () => patch(p.id, { folder: '' }) }] : []),
    { label: 'Remove from list', danger: true, run: () => remove(p) },
  ];
  const folderMenu = (f: string): MenuItem[] => [
    { label: 'Rename', run: () => guard(() => renameFolder(f)) },
    { label: 'Edit description', run: () => guard(() => describeFolder(f)) },
    { label: 'Delete folder', danger: true, run: () => guard(() => deleteFolder(f)) },
  ];
  async function newFolder() {
    const name = (await ask('New folder name', '', { ok: 'Create' }))?.trim();
    if (!name) return;
    const description = (await ask(`Description for "${name}" (optional)`, '', { placeholder: 'One sentence about what goes in this folder' }))?.trim() || '';
    await api.addFolder(name, description);
    setFolder(name);
    load();
  }
  async function renameFolder(from: string) {
    const to = (await ask('Rename folder', from))?.trim();
    if (!to || to === from) return;
    await api.renameFolder(from, to);
    if (folder === from) setFolder(to);
    load();
  }
  async function deleteFolder(name: string) {
    if (!confirm(`Delete the folder "${name}"? Its papers are kept and moved out of the folder.`)) return;
    await api.deleteFolder(name);
    if (folder === name) setFolder(null);
    load();
  }
  async function describeFolder(name: string) {
    const cur = folders.find((f) => f.name === name)?.description || '';
    const description = await ask(`Description for "${name}"`, cur, { placeholder: 'One sentence about what goes in this folder' });
    if (description === null || description.trim() === cur) return;
    await api.describeFolder(name, description.trim());
    load();
  }
  async function renameCategory(from: string) {
    const to = (await ask('Rename category', from))?.trim();
    if (!to || to === from) return;
    await Promise.all(papers.filter((p) => p.category === from).map((p) => api.updatePaper(p.id, { category: to })));
    if (cat === from) setCat(to);
    load();
  }
  // 논문 행을 폴더에 끌어다 놓으면 그 폴더로 옮긴다.
  const dropProps = (target: string) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes('application/x-paper')) return;
      e.preventDefault();
      e.stopPropagation();
      setDropOn(target);
    },
    onDragLeave: () => setDropOn((d) => (d === target ? null : d)),
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer.getData('application/x-paper');
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      setDropOn(null);
      patch(id, { folder: target });
    },
  });

  const first = (p: Paper) => p.authors.split(',')[0].trim().split(' ').pop() || '';
  const SORTS: Record<string, (a: Paper, b: Paper) => number> = {
    added: (a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''),
    'year-desc': (a, b) => (b.year || '0').localeCompare(a.year || '0') || a.title.localeCompare(b.title),
    'year-asc': (a, b) => (a.year || '9999').localeCompare(b.year || '9999') || a.title.localeCompare(b.title),
    title: (a, b) => a.title.localeCompare(b.title),
    author: (a, b) => first(a).localeCompare(first(b)) || a.title.localeCompare(b.title),
    category: (a, b) => (a.category || '~').localeCompare(b.category || '~') || a.title.localeCompare(b.title),
  };
  const shown = [...papers].sort(SORTS[sort] || SORTS.added).filter((p) => {
    if (folder === NONE ? p.folder : folder !== null && (p.folder || '') !== folder) return false;
    if (cat === NONE ? p.category : cat !== null && p.category !== cat) return false;
    if (tags.length && !tags.every((t) => p.tags.includes(t))) return false;
    if (status && p.status !== status) return false;
    if (q) {
      const s = q.toLowerCase();
      if (![p.title, p.authors, p.tags.join(' '), p.category].join(' ').toLowerCase().includes(s)) return false;
    }
    return true;
  });

  const currentCat = cat && cat !== NONE ? cat : '';

  async function addFiles(files: File[]) {
    setError('');
    const pdfs = files.filter((f) => f.name.toLowerCase().endsWith('.pdf'));
    if (!pdfs.length) return setError('Only PDF files can be added.');
    try {
      for (let i = 0; i < pdfs.length; i++) {
        setBusy(`Adding ${i + 1}/${pdfs.length}`);
        const data = await pdfs[i].arrayBuffer();
        const meta = await readMeta(data, pdfs[i].name);
        await api.uploadPaper(data, { ...meta, category: currentCat, folder: currentFolder });
      }
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy('');
    load();
  }

  async function addArxiv() {
    if (!arxiv.trim()) return;
    setError('');
    setBusy('Downloading from arXiv');
    try {
      await api.addArxiv(arxiv, currentCat, currentFolder);
      setArxiv('');
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy('');
    load();
  }

  async function patch(id: string, p: Partial<Paper>) {
    await guard(async () => {
      const updated = await api.updatePaper(id, p);
      setPapers((list) => list.map((x) => (x.id === id ? updated : x)));
    });
  }

  async function remove(p: Paper) {
    if (!confirm(`"${p.title}"\n\nRemove this paper from the list? Its file is moved to the .trash folder in your research folder.`)) return;
    await guard(() => api.deletePaper(p.id));
    load();
  }

  return (
    <div
      className={'library' + (dragging ? ' dragging' : '')}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(false);
        addFiles([...e.dataTransfer.files]);
      }}
    >
      <aside className="side">
        <div className="side-title">
          Folders
          <button className="link" onClick={() => guard(newFolder)}>+ New folder</button>
        </div>
        <button className={'side-item' + (folder === null ? ' on' : '')} onClick={() => setFolder(null)}>
          <span><Glyph name="stack" />All papers</span>
          <span className="count">{papers.length}</span>
        </button>
        {folders.map(({ name: f }) => (
          <div key={f} className={'side-item folder' + (folder === f ? ' on' : '') + (dropOn === f ? ' drop' : '')} onClick={() => setFolder(f)}
            onContextMenu={(e) => openMenu(e, folderMenu(f))}
            {...dropProps(f)}
          >
            <span><Glyph name="folder" />{f}</span>
            <span className="count">{inFolder(f)}</span>
            <button className="more" title="Folder actions" aria-label={`Actions for folder ${f}`} onClick={(e) => openMenu(e, folderMenu(f))}>⋯</button>
          </div>
        ))}
        {folders.length > 0 && (
          <div className={'side-item folder' + (folder === NONE ? ' on' : '') + (dropOn === '' ? ' drop' : '')} onClick={() => setFolder(NONE)} {...dropProps('')}>
            <span><Glyph name="tray" />No folder</span>
            <span className="count">{inFolder('')}</span>
          </div>
        )}

        <button className="side-title fold" style={{ marginTop: 18 }} aria-expanded={!closed.cats} onClick={() => toggle('cats')}>
          <span><i className={'chev' + (closed.cats ? '' : ' open')}>›</i>Categories</span>
          {closed.cats && cat !== null && <em>{cat === NONE ? 'Uncategorized' : cat}</em>}
        </button>
        {!closed.cats && <>
        <button className={'side-item' + (cat === null ? ' on' : '')} onClick={() => setCat(null)}>
          <span>All</span>
        </button>
        {cats.map(([c, n]) => (
          <button
            key={c}
            className={'side-item' + (cat === c ? ' on' : '')}
            onClick={() => setCat(c)}
            onContextMenu={(e) => c !== NONE && openMenu(e, [{ label: 'Rename', run: () => renameCategory(c) }])}
          >
            <span>{c}</span>
            <span className="count">{n}</span>
          </button>
        ))}
        {uncategorized > 0 && cats.length > 0 && (
          <button className={'side-item' + (cat === NONE ? ' on' : '')} onClick={() => setCat(NONE)}>
            <span>Uncategorized</span>
            <span className="count">{uncategorized}</span>
          </button>
        )}
        </>}

        <button className="side-title fold" style={{ marginTop: 18 }} aria-expanded={!closed.tags} onClick={() => toggle('tags')}>
          <span><i className={'chev' + (closed.tags ? '' : ' open')}>›</i>Tags</span>
          {closed.tags && tags.length > 0 && <em>{tags.join(', ')}</em>}
        </button>
        {!closed.tags && <>
          <div className="side-tags">
            {(allTags ? tagList : tagList.slice(0, 18).concat(tagList.slice(18).filter(([t]) => tags.includes(t)))).map(([t, n]) => (
              <button key={t} className={'tag' + (tags.includes(t) ? ' on' : '')} aria-pressed={tags.includes(t)} title={`${t} · ${n}`} onClick={() => toggleTag(t)}>
                <span>{t}</span><b>{n}</b>
              </button>
            ))}
          </div>
          {tags.length > 0 && <button className="link side-more" onClick={() => setTags([])}>Clear {tags.length === 1 ? 'tag' : `${tags.length} tags`}</button>}
          {tagList.length > 18 && <button className="link side-more" onClick={() => setAllTags(!allTags)}>{allTags ? 'Show fewer' : `Show all ${tagList.length}`}</button>}
        </>}
      </aside>

      <section className="content" ref={contentRef}>
        <div className="toolbar">
          <button className="primary" onClick={() => fileRef.current?.click()}>Add PDF</button>
          <input
            ref={fileRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            hidden
            onChange={(e) => {
              addFiles([...(e.target.files || [])]);
              e.target.value = '';
            }}
          />
          <input
            className="grow"
            placeholder="arXiv URL or ID"
            value={arxiv}
            onChange={(e) => setArxiv(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addArxiv()}
          />
          <button onClick={addArxiv} disabled={!arxiv.trim() || !!busy}>Add from arXiv</button>
          <span className="sep" />
          <input className="find" type="search" placeholder="Find in list" value={q} onChange={(e) => setQ(e.target.value)} />
          <select
            title="Sort"
            value={sort}
            onChange={(e) => {
              setSort(e.target.value);
              localStorage.setItem('rw-sort', e.target.value);
            }}
          >
            <option value="added">Recently added</option>
            <option value="year-desc">Newest year first</option>
            <option value="year-asc">Oldest year first</option>
            <option value="title">By title</option>
            <option value="author">By first author</option>
            <option value="category">By category</option>
          </select>
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All statuses</option>
            {Object.entries(STATUS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </div>
        {currentFolder && (
          <div className="folder-head swap" key={currentFolder}>
            <b><Glyph name="folder" />{currentFolder}</b>
            <input
              key={currentFolder + '|' + currentDesc}
              className="cell folder-desc"
              defaultValue={currentDesc}
              maxLength={300}
              placeholder="Add a folder description"
              onBlur={(e) => {
                const v = e.target.value.trim();
                if (v !== currentDesc) guard(() => api.describeFolder(currentFolder, v).then(load));
              }}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
            />
          </div>
        )}
        {tags.length > 0 && (
          <div className="tagbar">
            <span>{tags.length === 1 ? 'Tag' : 'Tags (all of)'}</span>
            {tags.map((t) => (
              <button key={t} className="tag on" title={`Stop filtering by ${t}`} onClick={() => toggleTag(t)}>{t}<b>×</b></button>
            ))}
            <button className="link" onClick={() => setTags([])}>Clear</button>
            <span className="muted">{shown.length} of {papers.length}</span>
          </div>
        )}
        {busy && <div className="notice">{busy}…</div>}
        {error && <div className="notice error">{error}</div>}

        {!loaded ? null : papers.length === 0 && !busy ? (
          <div className="empty">
            <b>No papers yet</b>
            <p>Drop PDF files here or click "Add PDF".</p>
          </div>
        ) : (
          <table className="papers">
            <thead>
              <tr>
                <th>Title</th>
                <th style={{ width: 200 }}>Category</th>
                <th style={{ width: 240 }}>Tags</th>
                <th style={{ width: 120 }}>Status</th>
              </tr>
            </thead>
            <tbody className="swap" key={`${folder}|${cat}|${status}|${sort}|${tags.join(',')}`}>
              {shown.map((p) => (
                <tr
                  key={p.id}
                  className={armed === p.id ? 'armed' : ''}
                  draggable={armed === p.id}
                  onContextMenu={(e) => openMenu(e, paperMenu(p))}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || (e.target as HTMLElement).closest('input, select, button, textarea, [data-noopen]')) return;
                    press.current.long = false;
                    clearTimeout(press.current.timer);
                    press.current.timer = window.setTimeout(() => {
                      press.current.long = true;
                      setArmed(p.id);
                    }, 300);
                  }}
                  onPointerUp={endPress}
                  onPointerLeave={() => armed !== p.id && clearTimeout(press.current.timer)}
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-paper', p.id);
                    e.dataTransfer.effectAllowed = 'move';
                  }}
                  onDragEnd={endPress}
                  onClick={(e) => {
                    const t = e.target as HTMLElement;
                    if (press.current.long) return void (press.current.long = false);
                    if (t.closest('input, select, button, textarea, a, [data-noopen]') || window.getSelection()?.toString()) return;
                    go(`#/paper/${p.id}`);
                  }}
                >
                  <td className="tcell">
                    <button className="more" title="Paper actions" aria-label={`Actions for ${p.title}`} onClick={(e) => openMenu(e, paperMenu(p))}>⋯</button>
                    <a className="ptitle" href={`#/paper/${p.id}`} draggable={false}>{p.title}</a>
                    <div className="pmeta" title={p.authors}>{[p.year, shortAuthors(p.authors)].filter(Boolean).join(' · ')}</div>
                  </td>
                  <td>
                    <select
                      className="cell catsel"
                      value={p.category || ''}
                      title="Category"
                      onChange={async (e) => {
                        const v = e.target.value;
                        if (v !== '\u0001new') return void patch(p.id, { category: v });
                        const name = (await ask('New category name', '', { ok: 'Create' }))?.trim();
                        if (name) patch(p.id, { category: name });
                      }}
                    >
                      <option value="">Uncategorized</option>
                      {cats.map(([c]) => <option key={c} value={c}>{c}</option>)}
                      <option value={'\u0001new'}>+ New category…</option>
                    </select>
                  </td>
                  <td data-noopen>
                    <TagCell tags={p.tags} picked={tags} onPick={toggleTag} onSave={(next) => patch(p.id, { tags: next })} />
                  </td>
                  <td>
                    <span className="status">
                      <i className={'sdot st-' + p.status} />
                      <select className="cell" value={p.status} onChange={(e) => patch(p.id, { status: e.target.value })}>
                        {Object.entries(STATUS).map(([k, v]) => (
                          <option key={k} value={k}>{v}</option>
                        ))}
                      </select>
                    </span>
                  </td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={4} className="none">No papers match.</td>
                </tr>
              )}
            </tbody>
          </table>
        )}
      </section>
      {dragging && <div className="drop-overlay">Drop PDFs here to add them</div>}
      {menu && <ContextMenu {...menu} onClose={() => setMenu(null)} />}
      {editing && (
        <div className="dlg-back" onMouseDown={(e) => e.target === e.currentTarget && setEditing(null)}>
          <form className="dlg" onSubmit={(e) => { e.preventDefault(); saveEditing(); }} onKeyDown={(e) => e.key === 'Escape' && setEditing(null)}>
            <b>{papers.find((x) => x.id === editing.id)?.title}</b>
            <label>Category
              <input autoFocus list="dlg-cats" value={editing.category} onChange={(e) => setEditing({ ...editing, category: e.target.value })} />
              <datalist id="dlg-cats">{cats.map(([c]) => <option key={c} value={c} />)}</datalist>
            </label>
            <label>Folder
              <select value={editing.folder} onChange={(e) => setEditing({ ...editing, folder: e.target.value })}>
                <option value="">No folder</option>
                {folders.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
              </select>
            </label>
            <label>Tags (comma separated)
              <input value={editing.tags} onChange={(e) => setEditing({ ...editing, tags: e.target.value })} />
            </label>
            <div className="dlg-row">
              <button type="button" onClick={() => setEditing(null)}>Cancel</button>
              <button type="submit" className="primary">Save</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}


// "주저자 외 N명"
function shortAuthors(authors: string) {
  const list = authors.split(/[,;]/).map((a) => a.trim()).filter(Boolean);
  if (list.length <= 1) return list[0] || '';
  return `${list[0]} et al.`;
}

// 태그 칩을 누르면 그 태그로 목록을 거른다(다시 누르면 해제). 칩 옆 빈 곳이나 연필을 누르면 쉼표로 구분해 고친다.
function TagCell({ tags, picked, onPick, onSave }: { tags: string[]; picked: string[]; onPick: (t: string) => void; onSave: (tags: string[]) => void }) {
  const [editing, setEditing] = useState(false);
  if (!editing) {
    return (
      <div className="tags" title="Click a tag to filter · click the empty space to edit" onClick={() => setEditing(true)}>
        {tags.map((t) => (
          <button key={t} className={'tag' + (picked.includes(t) ? ' on' : '')} aria-pressed={picked.includes(t)} title={picked.includes(t) ? `Stop filtering by ${t}` : `Show papers tagged ${t}`} onClick={(e) => { e.stopPropagation(); onPick(t); }}>{t}</button>
        ))}
        <button className="tag-edit" title="Edit tags" aria-label="Edit tags" onClick={(e) => { e.stopPropagation(); setEditing(true); }}>✎</button>
      </div>
    );
  }
  return (
    <input
      autoFocus
      className="cell"
      defaultValue={tags.join(', ')}
      onBlur={(e) => {
        const next = e.target.value.split(',').map((x) => x.trim()).filter(Boolean);
        if (next.join(',') !== tags.join(',')) onSave(next);
        setEditing(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') setEditing(false);
      }}
    />
  );
}

type MenuItem = { label: string; run: () => void; danger?: boolean };

// 우클릭 메뉴. 바깥을 누르거나 Esc 를 누르면 닫힌다.
function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  useEffect(() => {
    const close = () => onClose();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('click', close);
    window.addEventListener('contextmenu', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('contextmenu', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  const left = Math.min(x, window.innerWidth - 250);
  const top = Math.min(y, window.innerHeight - items.length * 32 - 16);
  return (
    <div className="ctx" style={{ left, top }} onClick={(e) => e.stopPropagation()}>
      {items.map((it) => (
        <button
          key={it.label}
          className={it.danger ? 'danger' : ''}
          onClick={() => {
            onClose();
            it.run();
          }}
        >
          {it.label}
        </button>
      ))}
    </div>
  );
}
