import { useEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { api, GNode, GNodeType, GraphData, go, Topic } from './api';
import { toast } from './toast';

// 연구 그래프: 노트에서 뽑은 "생각의 흐름". 왼쪽에 아이디어가 본줄기로 위에서 아래로 곧게 이어지고,
// 각 아이디어에서 나온 결과(발견·검증·기각·미해결·보류)는 오른쪽에 곁가지로 붙는다. 노드를 누르면 결과·당시 생각·미팅 피드백·근거 문장이 나온다.
const TYPES: Record<GNodeType, string> = {
  idea: 'Idea',
  finding: 'Finding',
  verified: 'Verified',
  rejected: 'Rejected',
  open: 'Open problem',
  parked: 'Parked',
};
const GUT = 54, SX = GUT + 10, SW = 300, SH = 62, RGAP = 34, PH = 30;
const LX = SX + SW + 44, BW = 256, BH = 58, BGAP = 8, IND = 14, LINE = SX + 26;

type Placed = { n: GNode; x: number; y: number; w: number; h: number };
function layout(nodes: GNode[], phases: string[]) {
  const mains = nodes.filter((n) => n.main);
  const kids = (id: string) => nodes.filter((n) => !n.main && n.from === id);
  const placed = new Map<string, Placed>();
  const heads: { y: number; name: string }[] = [];
  const dates: { y: number; text: string }[] = [];
  let y = 6, phase = -1, lastDate = '', maxIndent = 0;
  mains.forEach((m) => {
    if (phases.length && m.phase !== phase) {
      phase = m.phase;
      heads.push({ y, name: phases[phase] || '' });
      y += PH;
    }
    if (m.date !== lastDate) dates.push({ y: y + 9, text: m.date.slice(5).replace('-', '/') });
    lastDate = m.date;
    placed.set(m.id, { n: m, x: SX, y, w: SW, h: SH });
    // 이 노드에서 갈라진 곁가지(와 그 뒤로 이어진 것)를 오른쪽에 차례로 쌓는다.
    let by = y;
    const walk = (id: string, depth: number) => {
      for (const b of kids(id)) {
        maxIndent = Math.max(maxIndent, depth);
        placed.set(b.id, { n: b, x: LX + depth * IND, y: by, w: BW, h: BH });
        by += BH + BGAP;
        walk(b.id, depth + 1);
      }
    };
    walk(m.id, 0);
    y += Math.max(SH, by - BGAP - y) + RGAP;
  });
  return { mains, placed, heads, dates, width: LX + BW + maxIndent * IND + 16, height: Math.max(0, y - RGAP) + 16 };
}

export function Graph({ topic, onDetail }: { topic: Topic; onDetail?: (open: boolean) => void }) {
  const [data, setData] = useState<GraphData | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sel, setSel] = useState('');
  const [note, setNote] = useState<{ date: string; html: string } | null>(null);
  const [full, setFull] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    api.graph(topic.slug).then(setData).catch((e) => setError(e.message));
    return () => abort.current?.abort();
  }, [topic.slug]);

  async function build(all = false) {
    if (busy) return abort.current?.abort();
    setError('');
    setBusy(true);
    const ac = new AbortController();
    abort.current = ac;
    try {
      let model = localStorage.getItem('rw.chatModel') || '';
      if (!model) {
        const m = await api.models();
        model = [...m.subscription.map((x) => `cc:${x}`), ...m.claude.map((x) => `claude:${x}`), ...m.openai.map((x) => `openai:${x}`)][0] || '';
      }
      if (!model) throw new Error('No AI model is available. Connect a Claude subscription or an API key in Option.');
      const r = await api.makeGraph(topic.slug, model, all, ac.signal);
      setData(r);
      setSel('');
      toast(r.unchanged ? 'Already up to date. No notes changed since the last build.' : `Research graph rebuilt from ${r.notes} notes.`);
    } catch (e) {
      if (!ac.signal.aborted) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const nodes = data?.nodes || [];
  const byId = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const { mains, placed, heads, dates, width, height } = useMemo(() => layout(nodes, data?.phases || []), [nodes, data?.phases]);
  const node = byId.get(sel);
  const children = useMemo(() => nodes.filter((n) => n.from === sel), [nodes, sel]);
  const stale = !!data?.at && topic.dates.length !== (data.notes ?? topic.dates.length);

  useEffect(() => onDetail?.(!!node), [!!node]);
  useEffect(() => () => onDetail?.(false), []);

  // 고른 노드의 날짜 노트 원문 (접어 두고, 펼치면 보여 준다)
  useEffect(() => {
    setFull(false);
    if (!node) return setNote(null);
    let alive = true;
    api.note(topic.slug, node.date).then((n) => {
      if (!alive) return;
      const html = DOMPurify.sanitize(marked.parse(n.content, { async: false, breaks: true }) as string)
        .replace(/src="img\/([^"]+)"/g, `src="/api/note-img/${encodeURIComponent(topic.slug)}/$1"`)
        .replace(/href="files\/([^"]+)"/g, `class="attach" href="/api/note-file/${encodeURIComponent(topic.slug)}/$1"`);
      setNote({ date: node.date, html });
    }).catch(() => alive && setNote(null));
    return () => {
      alive = false;
    };
  }, [node?.id, topic.slug]);

  // 이야기 순서(본줄기, 곁가지는 갈라진 자리 바로 뒤)로 앞뒤 이동
  const order = useMemo(() => {
    const out: GNode[] = [];
    const walk = (id: string) => nodes.filter((n) => !n.main && n.from === id).forEach((b) => { out.push(b); walk(b.id); });
    mains.forEach((m) => { out.push(m); walk(m.id); });
    return out;
  }, [nodes, mains]);
  const step = (d: 1 | -1) => {
    const i = order.findIndex((n) => n.id === sel);
    const next = order[i < 0 ? 0 : i + d];
    if (next) setSel(next.id);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!sel || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target as HTMLElement)?.tagName)) return;
      if (e.key === 'Escape') setSel('');
      else if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { e.preventDefault(); step(1); }
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sel, order]);
  useEffect(() => {
    if (sel) scroller.current?.querySelector(`[data-id="${sel}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [sel]);

  // 글로 옮겨 쓰기 좋게 줄기를 개요로 복사한다(Introduction·Motivation 초안용).
  function copyOutline() {
    if (!data) return;
    const lines: string[] = [`# ${topic.name} — research storyline`, ''];
    let phase = -1, i = 0;
    const item = (n: GNode, pad: string, lead: string) => {
      lines.push(`${pad}${lead} [${TYPES[n.type]}] ${n.title} (${n.date})${n.why ? ` — ${n.why}` : ''}`);
      if (n.result) lines.push(`${pad}   - 결과: ${n.result}`);
      if (n.thought) lines.push(`${pad}   - 당시 생각: ${n.thought}`);
      if (n.feedback) lines.push(`${pad}   - 미팅 피드백: ${n.feedback}`);
    };
    const walk = (id: string, pad: string) => nodes.filter((n) => !n.main && n.from === id).forEach((b) => { item(b, pad, '- (곁가지)'); walk(b.id, pad + '   '); });
    for (const m of mains) {
      if (data.phases.length && m.phase !== phase) { phase = m.phase; lines.push('', `## ${data.phases[phase] || ''}`); }
      item(m, '', `${++i}.`);
      walk(m.id, '   ');
    }
    if (data.now) lines.push('', `**지금**: ${data.now}`);
    if (data.next.length) lines.push('', '**다음 할 일**', ...data.next.map((x) => `- ${x}`));
    navigator.clipboard.writeText(lines.join('\n')).then(() => toast('Storyline copied as Markdown.'), () => toast('Couldn’t copy to the clipboard.', { error: true }));
  }

  // 화살표: 본줄기는 곧은 선, 곁가지는 직각으로 꺾어 붙인다.
  const edges = useMemo(() => {
    const out: { key: string; d: string; main: boolean; a: string; b: string }[] = [];
    for (let i = 1; i < mains.length; i++) {
      const a = placed.get(mains[i - 1].id)!, b = placed.get(mains[i].id)!;
      out.push({ key: mains[i].id, d: `M${LINE},${a.y + a.h} L${LINE},${b.y - 3}`, main: true, a: mains[i - 1].id, b: mains[i].id });
    }
    for (const n of nodes) {
      if (n.main) continue;
      const p = placed.get(n.from), c = placed.get(n.id);
      if (!p || !c) continue;
      const cy = c.y + c.h / 2;
      let d: string;
      if (p.n.main) {
        const sy = Math.min(p.y + p.h / 2, cy), xm = LX - 22;
        d = cy - sy < 1 ? `M${p.x + p.w},${cy} L${c.x - 3},${cy}` : `M${p.x + p.w},${sy} L${xm - 8},${sy} Q${xm},${sy} ${xm},${sy + 8} L${xm},${cy - 8} Q${xm},${cy} ${xm + 8},${cy} L${c.x - 3},${cy}`;
      } else {
        const x = p.x + 7;
        d = `M${x},${p.y + p.h} L${x},${cy - 6} Q${x},${cy} ${x + 6},${cy} L${c.x - 3},${cy}`;
      }
      out.push({ key: n.id, d, main: false, a: n.from, b: n.id });
    }
    return out;
  }, [nodes, mains, placed]);

  const dim = (id: string) => !!sel && id !== sel && node?.from !== id && byId.get(id)?.from !== sel;

  return (
    <div className="tl rg">
      <div className="editor-bar">
        <div className="etitle"><i className="dot" style={{ background: topic.color }} />{topic.name} · Research graph</div>
        {data?.at && !busy && <span className="save">{data.model.replace(/^[a-z]+:/, '')} · {data.at.slice(0, 10)}</span>}
        {nodes.length > 0 && !busy && <button className="link" title="Copy the storyline as a Markdown outline, for drafting an Introduction" onClick={copyOutline}>Copy outline</button>}
        {nodes.length > 0 && !busy && <button className="link" title="Read every note again and redraw the graph" onClick={() => build(true)}>Rebuild</button>}
        <button className={nodes.length && !stale ? '' : 'primary'} title={nodes.length ? 'Redraw the graph if notes changed' : ''} onClick={() => build(false)}>{busy ? 'Stop' : nodes.length ? 'Update' : 'Build graph'}</button>
      </div>
      {error && <div className="notice error">{error}</div>}
      {busy && <p className="hint pulse rg-busy">Reading the notes and tracing the storyline… this can take a minute or two.</p>}
      {!busy && !nodes.length && !error && data && (
        <div className="empty">
          <b>{data.outdated ? 'This graph needs a rebuild' : 'No research graph yet'}</b>
          <p>{data.outdated ? 'The graph format changed. Build it again to see the new storyline view.' : 'Build one and AI will trace how your thinking moved through this topic’s notes: the main storyline from the starting problem to where you are now, with what each idea led to on the side.'}</p>
        </div>
      )}
      {nodes.length > 0 && (
        <div className={'rg-main' + (busy ? ' dim' : '')}>
          <div className="rg-left">
            <div className="rg-now">
              <div className="rg-now-text">
                {data?.now && <p><b>Now</b>{data.now}</p>}
                {!!data?.next.length && <p><b>Next</b>{data.next.join(' · ')}</p>}
                {stale && <p className="rg-stale">Notes were added or removed since this graph was built. Press Update to redraw it.</p>}
              </div>
              <div className="rg-key">
                {(Object.entries(TYPES) as [GNodeType, string][]).map(([k, v]) => <span key={k} className={'gt-' + k}><i />{v}</span>)}
              </div>
            </div>
            <div className="rg-scroll" ref={scroller} onClick={() => setSel('')}>
              <div className="rg-canvas" style={{ width, height }}>
                <svg width={width} height={height}>
                  <defs>
                    <marker id="rg-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#7d8da1" /></marker>
                    <marker id="rg-arrow-b" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="#b6c0cc" /></marker>
                  </defs>
                  {edges.map((e) => <path key={e.key} d={e.d} className={(e.main ? 'main' : 'branch') + (sel && e.a !== sel && e.b !== sel ? ' off' : '')} markerEnd={`url(#${e.main ? 'rg-arrow' : 'rg-arrow-b'})`} />)}
                </svg>
                {heads.map((h) => <div key={h.y} className="rg-phase" style={{ top: h.y, left: SX, width: width - SX - 8 }}><span>{h.name}</span></div>)}
                {dates.map((d) => <span key={d.y} className="rg-date" style={{ top: d.y, width: GUT }}>{d.text}</span>)}
                {mains.slice(1).map((m) => m.why && <span key={m.id} className={'rg-why' + (sel && sel !== m.id && sel !== m.from ? ' off' : '')} style={{ left: LINE + 12, top: placed.get(m.from)!.y + placed.get(m.from)!.h + 8 }}>{m.why}</span>)}
                {[...placed.values()].map(({ n, x, y, w, h }) => (
                  <button key={n.id} data-id={n.id} className={(n.main ? 'rg-node' : 'rg-node branch') + ' gt-' + n.type + (n.id === sel ? ' on' : '') + (dim(n.id) ? ' off' : '')} style={{ left: x, top: y, width: w, height: h }} title={n.title} onClick={(e) => { e.stopPropagation(); setSel(n.id === sel ? '' : n.id); }}>
                    <span className="rg-meta"><i />{TYPES[n.type]}{!n.main && n.why && <em>{n.why}</em>}</span>
                    <b>{n.title}</b>
                  </button>
                ))}
                {mains.length > 0 && <span className="rg-end" style={{ left: LINE - 22, top: height - 14 }}>● you are here</span>}
              </div>
            </div>
          </div>
          {node && (
            <aside className="rg-side">
              <div className={'rg-side-head gt-' + node.type}>
                <span className="rg-meta"><i />{TYPES[node.type]}<em>{node.date}</em></span>
                <span className="rg-nav">
                  <button className="icon" title="Previous step (↑)" disabled={order[0]?.id === sel} onClick={() => step(-1)}>‹</button>
                  <button className="icon" title="Next step (↓)" disabled={order[order.length - 1]?.id === sel} onClick={() => step(1)}>›</button>
                  <button className="icon" title="Close (Esc)" onClick={() => setSel('')}>✕</button>
                </span>
              </div>
              <h3>{node.title}</h3>
              {node.from && byId.get(node.from) && (
                <button className="rg-from" onClick={() => setSel(node.from)}>
                  <span>← {byId.get(node.from)!.title}</span>
                  {node.why && <em>{node.why}</em>}
                </button>
              )}
              {node.result && <section><h4>Result</h4><p>{node.result}</p></section>}
              {node.thought && <section><h4>Thinking at the time</h4><p>{node.thought}</p></section>}
              {node.feedback && <section className="rg-fb"><h4>Meeting feedback</h4><p>{node.feedback}</p></section>}
              {node.quote && <section><h4>From the note</h4><blockquote>{node.quote}</blockquote></section>}
              {children.length > 0 && (
                <section>
                  <h4>Led to</h4>
                  <div className="rg-rel">
                    {children.map((c) => <button key={c.id} className={'rg-chip gt-' + c.type} onClick={() => setSel(c.id)}><i />{c.title}{c.why ? <em> · {c.why}</em> : null}</button>)}
                  </div>
                </section>
              )}
              <div className="rg-note-head">
                <button className="link" onClick={() => setFull((f) => !f)}>{full ? 'Hide' : 'Show'} the {node.date} note</button>
                <button className="link" onClick={() => go(`#/notes/${encodeURIComponent(topic.slug)}/${node.date}`)}>Open note</button>
              </div>
              {full && (note?.date === node.date ? <div className="md-view rg-note" dangerouslySetInnerHTML={{ __html: note.html }} /> : <p className="hint">Loading…</p>)}
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
