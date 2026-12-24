import { useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { api, flushers, go, Paper, today, Topic } from './api';
import { toast } from './toast';
import { Calendar } from './Calendar';
import { Board } from './Board';
import { Graph } from './Graph';

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmtDate = (d: string) => {
  const dt = new Date(d + 'T00:00:00');
  return `${d} (${WEEK[dt.getDay()]})`;
};

// 직전 기록의 "다음 할 일"을 가져와 새 기록의 첫 부분으로 쓴다.
function template(prev: string): string {
  const m = /##\s*다음 할 일[^\n]*\n([\s\S]*?)(?=\n##\s|$)/.exec(prev);
  const carry = (m?.[1] || '').trim();
  return (carry ? `## 이어서 할 일\n${carry}\n\n` : '') + '## 오늘 한 일\n\n\n## 다음 할 일\n\n';
}

export function Notes({ slug, date }: { slug?: string; date?: string }) {
  const [topics, setTopics] = useState<Topic[]>([]);
  const [papers, setPapers] = useState<Paper[]>([]);
  const [newTopic, setNewTopic] = useState('');
  const [error, setError] = useState('');
  const [content, setContent] = useState('');
  const [linked, setLinked] = useState<string[]>([]);
  const [loadedKey, setLoadedKey] = useState('');
  const [mode, setMode] = useState<'edit' | 'view' | 'board'>('edit');
  const [tags, setTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [wide, setWide] = useState(false);
  const [graphFocus, setGraphFocus] = useState(false);
  const tagsRef = useRef<string[]>([]);
  tagsRef.current = tags;
  const [saveState, setSaveState] = useState<'' | 'saving' | 'saved' | 'error' | 'conflict'>('');
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;
  const [uploading, setUploading] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const pending = useRef<null | (() => Promise<void>)>(null);
  // 노트를 불러왔을 때의 지문(아직 파일이 없는 새 기록은 null). 저장할 때 보내 다른 곳의 변경을 덮어쓰지 않게 한다.
  const bases = useRef<Record<string, string | null>>({});
  const retries = useRef<Record<string, number>>({});
  const contentRef = useRef(content);
  contentRef.current = content;
  const linkedRef = useRef(linked);
  linkedRef.current = linked;
  const topicsRef = useRef(topics);
  topicsRef.current = topics;
  useEffect(() => {
    if (error) toast(error, { error: true });
  }, [error]);

  const [topicsLoaded, setTopicsLoaded] = useState(false);
  const loadTopics = () => api.topics().then(setTopics).catch((e) => setError(e.message)).finally(() => setTopicsLoaded(true));
  useEffect(() => {
    loadTopics();
    api.papers().then(setPapers);
  }, []);

  const topic = topics.find((t) => t.slug === slug);
  const key = slug && date ? `${slug}/${date}` : '';

  useEffect(() => {
    if (slug) return void localStorage.setItem('rw.lastTopic', slug);
    if (!topicsLoaded || !topics.length) return;
    const last = localStorage.getItem('rw.lastTopic');
    const pick = topics.find((t) => t.slug === last) || [...topics].sort((x, y) => (y.dates[0] || '').localeCompare(x.dates[0] || ''))[0];
    if (pick) location.replace(`#/notes/${encodeURIComponent(pick.slug)}`);
  }, [slug, topicsLoaded, topics]);

  // 주제만 고른 경우 가장 최근 기록을 연다.
  useEffect(() => {
    if (topic && !date && topic.dates[0]) go(`#/notes/${encodeURIComponent(topic.slug)}/${topic.dates[0]}`);
  }, [topic, date]);

  // 기록 불러오기 (화면을 떠나기 전에 저장 대기 중인 내용을 먼저 쓴다)
  useEffect(() => {
    let alive = true;
    (async () => {
      if (pending.current) await pending.current();
      if (!slug || !date || date === 'graph') return setLoadedKey('');
      const n = await api.note(slug, date);
      // 아직 없는 날짜: 파일을 만들지 않고 틀만 보여 준다. 처음 무언가 입력할 때 저장된다.
      if (!n.exists) {
        const prevDate = (await api.topics()).find((t) => t.slug === slug)?.dates.find((x) => x < date);
        n.content = template(prevDate ? (await api.note(slug, prevDate)).content : '');
      }
      if (!alive) return;
      bases.current[`${slug}/${date}`] = n.rev ?? null;
      setContent(n.content);
      setLinked(n.papers);
      setTags(n.tags || []);
      setLoadedKey(`${slug}/${date}`);
      setSaveState('');
      // 비어 있거나 방금 만든 기록(오늘 한 일이 빈 칸)은 바로 편집 모드로 연다.
      setMode((m) => (m === 'board' ? m : n.content.trim() && !/##\s*오늘 한 일\s*\n\s*\n\s*##/.test(n.content) ? 'view' : 'edit'));
    })().catch((e) => setError(e.message));
    return () => {
      alive = false;
    };
  }, [slug, date]);

  const scheduleSave = (nextContent: string, nextLinked: string[], nextTags: string[] = tagsRef.current, force = false) => {
    if (!slug || !date) return;
    const s = slug;
    const d = date;
    const k = `${s}/${d}`;
    setSaveState('saving');
    window.clearTimeout(timer.current);
    window.clearTimeout(retries.current[k]);
    const run = async () => {
      window.clearTimeout(timer.current);
      window.clearTimeout(retries.current[k]);
      if (pending.current === run) pending.current = null;
      try {
        const r = await api.saveNote(s, d, { content: nextContent, papers: nextLinked, tags: nextTags, base: force ? undefined : bases.current[k] });
        const created = bases.current[k] == null;
        bases.current[k] = r.rev;
        setSaveState('saved');
        if (created) loadTopics();
        else setTopics((ts) => ts.map((t) => (t.slug === s ? { ...t, tags: { ...(t.tags || {}), [d]: nextTags } } : t)));
      } catch (e: any) {
        // 다른 PC나 Claude 가 이 노트를 바꿨다: 덮어쓰지 않고 사용자에게 묻는다.
        if (e?.conflict) return setSaveState('conflict');
        // 그 밖의 실패: 내용을 쥔 채로 몇 초 뒤 다시 시도한다.
        setSaveState('error');
        if (!pending.current) pending.current = run;
        retries.current[k] = window.setTimeout(run, 4000);
      }
    };
    pending.current = run;
    timer.current = window.setTimeout(run, force ? 0 : 700);
  };

  // 다른 곳에서 바뀐 노트를 다시 불러온다.
  const reloadNote = async () => {
    if (!slug || !date) return;
    const n = await api.note(slug, date);
    if (!n.exists) return;
    window.clearTimeout(timer.current);
    pending.current = null;
    bases.current[`${slug}/${date}`] = n.rev;
    setContent(n.content);
    setLinked(n.papers);
    setTags(n.tags || []);
    setSaveState('');
  };

  // 창으로 돌아왔을 때: 저장할 것이 없으면 디스크의 최신 내용을 다시 읽는다(다른 PC·Claude 가 고친 내용 반영).
  useEffect(() => {
    const onFocus = async () => {
      if (!slug || !date || date === 'graph') return void loadTopics();
      const idle = () => !pending.current && (saveStateRef.current === '' || saveStateRef.current === 'saved');
      if (!idle()) return;
      try {
        const n = await api.note(slug, date);
        if (idle() && n.exists && n.rev !== bases.current[`${slug}/${date}`]) await reloadNote();
        loadTopics();
      } catch {
        /* 다음 기회에 */
      }
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('rw-sync', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('rw-sync', onFocus);
    };
  }, [slug, date]);

  async function deleteEntry() {
    if (!slug || !date || !topic) return;
    if (!window.confirm(`Delete the ${date} entry? It is moved to the .trash folder inside your research folder.`)) return;
    window.clearTimeout(timer.current);
    window.clearTimeout(retries.current[`${slug}/${date}`]);
    pending.current = null;
    try {
      await api.deleteNote(slug, date);
      await loadTopics();
      toast('Entry moved to trash.');
      go(`#/notes/${encodeURIComponent(slug)}`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // 창을 닫거나 다른 화면으로 갈 때 남은 변경을 저장
  useEffect(() => {
    const flush = () => pending.current?.();
    window.addEventListener('beforeunload', flush);
    flushers.add(flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      flushers.delete(flush);
      flush();
    };
  }, []);

  async function createTopic() {
    if (!newTopic.trim()) return;
    setError('');
    try {
      const t = await api.addTopic(newTopic.trim());
      setNewTopic('');
      await loadTopics();
      go(`#/notes/${encodeURIComponent(t.slug)}`);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function openEntry(d: string) {
    if (!topic || !d) return;
    // 없는 날짜도 그냥 연다. 파일은 처음 입력할 때 만들어진다(잘못 누른 빈 기록이 남지 않게).
    go(`#/notes/${encodeURIComponent(topic.slug)}/${d}`);
  }

  // 붙여넣거나 끌어다 놓은 이미지를 올리고 커서 자리에 마크다운으로 넣는다.
  async function insertImages(files: File[], el: HTMLTextAreaElement) {
    if (!slug) return;
    setUploading(true);
    try {
      const parts: string[] = [];
      for (const f of files) parts.push((await (/^image\/(png|jpeg|gif|webp)$/.test(f.type) ? api.uploadNoteImage(slug, f) : api.uploadNoteFile(slug, f))).markdown);
      // 올리는 동안 입력한 글을 지우지 않도록, 끝난 시점의 본문과 커서 자리에 넣는다.
      const cur = contentRef.current;
      const at = Math.min(el.isConnected ? el.selectionStart ?? cur.length : cur.length, cur.length);
      const text = (at > 0 && cur[at - 1] !== '\n' ? '\n' : '') + parts.join('\n') + '\n';
      const next = cur.slice(0, at) + text + cur.slice(at);
      setContent(next);
      scheduleSave(next, linkedRef.current);
    } catch (err: any) {
      setError(err.message || 'Couldn’t add the image.');
    }
    setUploading(false);
  }

  const html = useMemo(
    () =>
      mode !== 'edit'
        ? DOMPurify.sanitize(marked.parse(content, { async: false, breaks: true }) as string).replace(/src="img\/([^"]+)"/g, `src="/api/note-img/${encodeURIComponent(slug || '')}/$1"`).replace(/href="files\/([^"]+)"/g, `class="attach" href="/api/note-file/${encodeURIComponent(slug || '')}/$1"`)
        : '',
    [content, mode],
  );
  // 본문에 들어 있는 첨부 파일 링크([이름](files/파일))를 모아 노트 맨 위에 보여 준다.
  const attachments = useMemo(() => {
    const out: { label: string; file: string }[] = [];
    for (const m of content.matchAll(/\[([^\]]*)\]\(files\/((?:[^()\s]|\([^()\s]*\))+)\)/g)) if (!out.some((a) => a.file === m[2])) out.push({ label: m[1].replace(/^📎\s*/, '') || decodeURIComponent(m[2]), file: m[2] });
    return out;
  }, [content]);
  const attachIn = useRef<HTMLInputElement>(null);
  async function attachFiles(files: File[]) {
    if (!slug || !files.length) return;
    setUploading(true);
    try {
      const parts: string[] = [];
      for (const f of files) parts.push('- ' + (await api.uploadNoteFile(slug, f)).markdown);
      const cur = contentRef.current;
      const next = cur.trimEnd() + (cur.trim() ? '\n\n' : '') + parts.join('\n') + '\n';
      setContent(next);
      scheduleSave(next, linkedRef.current);
    } catch (err: any) {
      setError(err.message || 'Couldn’t attach the file.');
    }
    setUploading(false);
  }
  const paperById = (id: string) => papers.find((p) => p.id === id);
  const ready = key && loadedKey === key;

  return (
    <div className={'notes' + (wide && mode === 'board' ? ' wide' : '') + (graphFocus && date === 'graph' ? ' gfocus' : '')}>
      <aside className="side">
        <div className="side-title">Topics</div>
        {topics.map((t) => (
          <button key={t.slug} className={'side-item' + (t.slug === slug ? ' on' : '')} onClick={() => go(`#/notes/${encodeURIComponent(t.slug)}`)}>
            <span><i className="dot" style={{ background: t.color }} />{t.name}</span>
            <span className="count">{t.dates.length}</span>
          </button>
        ))}
        <div className="add-topic">
          <input placeholder="New topic name" value={newTopic} onChange={(e) => setNewTopic(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && createTopic()} />
          <button onClick={createTopic} disabled={!newTopic.trim()}>Add</button>
        </div>
      </aside>

      {!topic ? (
        <section className="content">
          {!topicsLoaded ? null : topics.length === 0 ? (
            <div className="empty">
              <b>Create a topic first</b>
              <p>Each topic keeps a running timeline of dated entries. A new entry starts with the "다음 할 일" section carried over from the previous one.</p>
            </div>
          ) : null}
        </section>
      ) : (
        <>
          <section className="entries">
            <div className="entries-head">
              <button className="primary" onClick={() => openEntry(today())}>{topic.dates.includes(today()) ? 'Open today’s entry' : 'Add today’s entry'}</button>
              <button className={date === 'graph' ? 'tl-open on' : 'tl-open'} onClick={() => go(`#/notes/${encodeURIComponent(topic.slug)}/graph`)}>Research graph</button>
              <Calendar key={topic.slug} compact topics={[topic]} selected={date === 'graph' ? undefined : date} onOpen={() => {}} onPickDay={openEntry} />
            </div>
            <div className="timeline">
              {topic.dates.length === 0 && <p className="hint">No entries yet.</p>}
              {topic.dates.map((d) => (
                <button key={d} className={'entry' + (d === date ? ' on' : '')} onClick={() => go(`#/notes/${encodeURIComponent(topic.slug)}/${d}`)}>
                  <i className="dot" style={{ background: topic.color }} />
                  <b>{fmtDate(d)}</b>
                  {(topic.tags?.[d] || []).length > 0 && <span className="etags">{topic.tags![d].map((t) => <em key={t} className="tag">{t}</em>)}</span>}
                </button>
              ))}
            </div>
          </section>

          <section className="editor">
            {date === 'graph' ? (
              <Graph key={topic.slug} topic={topic} onDetail={setGraphFocus} />
            ) : !date ? (
              <div className="empty"><b>{topic.name}</b><p>Click "Add today’s entry" to start your first entry.</p></div>
            ) : !ready ? (
              <div className="empty small"><p>Loading…</p></div>
            ) : (
              <>
                <div className="editor-bar">
                  <div className="etitle"><i className="dot" style={{ background: topic.color }} />{topic.name} · {fmtDate(date)}</div>
                  <span className={'save ' + saveState}>
                    {uploading ? 'Uploading…' : saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Saved' : saveState === 'error' ? 'Save failed · retrying' : saveState === 'conflict' ? 'Not saved' : bases.current[key] == null ? 'New entry · saved when you type' : ''}
                    {saveState === 'error' && <button className="link" onClick={() => pending.current?.()}>Retry now</button>}
                  </span>
                  {bases.current[key] != null && <button className="link entry-del" title="Move this entry to trash" onClick={deleteEntry}>Delete</button>}
                  <div className="seg">
                    <button className={mode === 'edit' ? 'on' : ''} onClick={() => setMode('edit')}>Edit</button>
                    <button className={mode === 'view' ? 'on' : ''} onClick={() => setMode('view')}>View</button>
                    <button className={mode === 'board' ? 'on' : ''} onClick={() => setMode('board')}>Canvas</button>
                  </div>
                </div>
                {saveState === 'conflict' && (
                  <div className="notice conflict">
                    <span>This entry was changed somewhere else (another PC or Claude) after you opened it, so your latest edits here are not saved yet.</span>
                    <button onClick={() => reloadNote().catch((e) => setError(e.message))}>Load the other version</button>
                    <button onClick={() => scheduleSave(content, linked, tags, true)}>Keep mine</button>
                  </div>
                )}
                <div className="links">
                  <span className="label">Tags</span>
                  {tags.map((t) => (
                    <span key={t} className="chip">
                      {t}
                      <button title="Remove tag" onClick={() => { const next = tags.filter((x) => x !== t); setTags(next); scheduleSave(content, linked, next); }}>✕</button>
                    </span>
                  ))}
                  <input
                    className="tag-add"
                    value={tagInput}
                    placeholder="+ Tag"
                    list="note-tags"
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
                      const v = tagInput.replace(/[\[\],]/g, ' ').trim();
                      setTagInput('');
                      if (!v || tags.includes(v)) return;
                      const next = [...tags, v];
                      setTags(next);
                      scheduleSave(content, linked, next);
                    }}
                  />
                  <datalist id="note-tags">
                    {[...new Set(['미팅', '세미나', '실험', '논문 리뷰', '아이디어', ...topics.flatMap((t) => Object.values(t.tags || {}).flat())])].filter((t) => !tags.includes(t)).map((t) => <option key={t} value={t} />)}
                  </datalist>
                  <span className="label" style={{ marginLeft: 10 }}>Linked papers</span>
                  {linked.map((id) => (
                    <span key={id} className="chip">
                      <a href={`#/paper/${id}`}>{paperById(id)?.title || '(deleted paper)'}</a>
                      <button
                        title="Unlink"
                        onClick={() => {
                          const next = linked.filter((x) => x !== id);
                          setLinked(next);
                          scheduleSave(content, next);
                        }}
                      >✕</button>
                    </span>
                  ))}
                  <select
                    value=""
                    onChange={(e) => {
                      if (!e.target.value) return;
                      const next = [...linked, e.target.value];
                      setLinked(next);
                      scheduleSave(content, next);
                    }}
                  >
                    <option value="">+ Link paper</option>
                    {papers.filter((p) => !linked.includes(p.id)).map((p) => (
                      <option key={p.id} value={p.id}>{p.title.slice(0, 80)}</option>
                    ))}
                  </select>
                </div>
                <div className="links attach-row">
                  <span className="label">Attachments</span>
                  {attachments.map((a) => (
                    <a key={a.file} className="chip attach-chip" href={`/api/note-file/${encodeURIComponent(slug || '')}/${a.file}`} title="Download">📎 {a.label}</a>
                  ))}
                  <button className="tag-add attach-add" onClick={() => attachIn.current?.click()}>+ Attach file</button>
                  <input ref={attachIn} type="file" multiple hidden onChange={(e) => { attachFiles([...(e.target.files || [])]); e.target.value = ''; }} />
                </div>
                {mode === 'board' ? (
                  <Board key={key} slug={slug!} date={date} noteHtml={html} wide={wide} onWide={() => setWide((w) => !w)} onEditNote={() => setMode('edit')} />
                ) : mode === 'edit' ? (
                  <textarea
                    className="md-input"
                    value={content}
                    placeholder="Write in Markdown. Paste images, or drag and drop files."
                    onPaste={(e) => {
                      const files = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
                      if (!files.length) return;
                      e.preventDefault();
                      insertImages(files, e.currentTarget);
                    }}
                    onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
                    onDrop={(e) => {
                      const files = [...e.dataTransfer.files];
                      if (!files.length) return;
                      e.preventDefault();
                      e.stopPropagation();
                      insertImages(files, e.currentTarget);
                    }}
                    onChange={(e) => {
                      setContent(e.target.value);
                      scheduleSave(e.target.value, linked);
                    }}
                    autoFocus
                  />
                ) : (
                  <div key={key} className="md-view" onDoubleClick={() => setMode('edit')} dangerouslySetInnerHTML={{ __html: html }} />
                )}
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
}
