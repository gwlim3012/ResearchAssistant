import { useEffect, useRef, useState } from 'react';
import { api, AssistConvo, AssistMsg } from './api';
import { toast } from './toast';
import { Usage } from './Usage';
import { Md, throttled } from './Md';

// 앱 전체를 대상으로 일하는 어시스턴트. Claude 구독(Claude Code) 또는 GPT(API 키)로 돌아가며 이 앱의 MCP 도구만 쓴다.
const label = (m: string) => (m.startsWith('cc:') ? `Claude ${m.slice(3)} (subscription)` : m.replace(/^openai:/, ''));
const TOOL_LABEL: Record<string, string> = {
  list_recent: 'Looking at recent papers and notes',
  search_notes: 'Searching notes',
  get_note: 'Reading a note',
  save_note: 'Saving a note',
  search_papers: 'Searching the library',
  get_paper_text: 'Reading a paper',
  link_note_to_paper: 'Linking a note to a paper',
  get_library_for_organizing: 'Reviewing the library',
  find_papers: 'Finding papers on the web',
  add_papers: 'Adding papers',
  organize_papers: 'Organizing papers',
};
const IDEAS = [
  '이번 주에 쓴 연구 노트를 주제별로 요약해 줘',
  '다음 미팅 전에 볼 브리프를 만들어 줘: 지난 미팅 이후 한 일, 새로 안 것, 열린 질문',
  '안 읽은 논문 중에서 지금 연구에 가장 도움이 될 3편을 골라 이유와 함께 알려 줘',
  'KV cache 압축 관련 최근 논문을 찾아서 후보를 보여 줘',
];

const newId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
const when = (iso: string) => {
  if (!iso) return '';
  const d = new Date(iso), now = new Date();
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

export function Assistant({ active }: { active: boolean }) {
  // 대화 여러 개를 왼쪽 목록에 남긴다. cur 가 빈 문자열이면 아직 저장되지 않은 새 대화.
  const [convos, setConvos] = useState<AssistConvo[]>([]);
  const convosRef = useRef<AssistConvo[]>([]);
  convosRef.current = convos;
  const [cur, setCur] = useState('');
  const [model, setModel] = useState(() => localStorage.getItem('rw.assistModel') || '');
  const [options, setOptions] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [busyId, setBusyId] = useState('');
  const [doing, setDoing] = useState('');
  const [error, setError] = useState('');
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const busy = !!busyId;
  const busyRef = useRef(false);
  busyRef.current = busy;
  const messages = convos.find((c) => c.id === cur)?.messages || [];
  const sorted = [...convos].sort((x, y) => (y.at || '').localeCompare(x.at || ''));

  // 저장된 대화를 읽지 못한 상태에서는 저장하지 않는다(읽기 실패를 지금 화면의 목록으로 덮어쓰지 않게).
  const histOk = useRef(false);
  const [usageTick, setUsageTick] = useState(0);
  const persist = (list: AssistConvo[]) => {
    if (!histOk.current) return void toast('Saved conversations couldn’t be loaded, so this one isn’t being saved. Press Sync to try again.', { error: true });
    return api.saveAssistantHistory(list).catch(() => toast('Couldn’t save the conversation.', { error: true }));
  };
  // 읽어 온 목록에 아직 저장하지 못한 이 화면의 대화를 합친다.
  const adopt = (list: AssistConvo[]) => {
    const merged = [...list, ...convosRef.current.filter((c) => !list.some((x) => x.id === c.id))];
    const recovering = !histOk.current && merged.length > list.length;
    histOk.current = true;
    convosRef.current = merged;
    setConvos(merged);
    if (recovering) persist(merged);
    return merged;
  };
  const setMsgs = (id: string, msgs: AssistMsg[], title?: string) =>
    setConvos((prev) => {
      const at = new Date().toISOString();
      const next = prev.some((c) => c.id === id) ? prev.map((c) => (c.id === id ? { ...c, messages: msgs, at } : c)) : [...prev, { id, title: title || 'New conversation', at, messages: msgs }];
      convosRef.current = next;
      return next;
    });

  useEffect(() => {
    api.assistantHistory().then((list) => {
      adopt(list);
      // 가장 최근 대화를 이어서 연다.
      const last = [...list].sort((x, y) => (y.at || '').localeCompare(x.at || ''))[0];
      if (last) setCur((c) => c || last.id);
    }).catch(() => toast('Couldn’t load saved conversations. Press Sync to try again.', { error: true }));
    api.models().then((m) => {
      const list = [...m.subscription.map((x) => `cc:${x}`), ...m.openai.map((x) => `openai:${x}`)];
      setOptions(list);
      setModel((c) => (list.includes(c) ? c : list.find((x) => x === 'cc:sonnet') || list[0] || ''));
      if (!list.length) setError('No model is available. Sign in to Claude Code with your subscription, or add an OpenAI API key in Option.');
    }).catch((e) => setError(e.message));
    // Sync 버튼: 답변을 받는 중이 아니면 저장된 대화 목록을 다시 읽는다.
    const sync = () => { if (!busyRef.current) api.assistantHistory().then(adopt).catch(() => {}); };
    window.addEventListener('rw-sync', sync);
    return () => {
      window.removeEventListener('rw-sync', sync);
      abortRef.current?.abort();
    };
  }, []);
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages, doing, active, cur]);
  // 탭으로 돌아오거나 대화를 바꾸면 바로 이어서 입력할 수 있게 한다.
  useEffect(() => {
    if (active) inputRef.current?.focus();
  }, [active, cur]);

  async function send(text?: string) {
    const q = (text ?? input).trim();
    if (!q || busy || !model) return;
    setError('');
    const id = cur || newId();
    const before = convosRef.current.find((c) => c.id === id)?.messages || [];
    const history: AssistMsg[] = [...before, { role: 'user', content: q, at: new Date().toISOString() }];
    const title = q.replace(/\s+/g, ' ').slice(0, 60);
    setMsgs(id, [...history, { role: 'assistant', content: '', model }], title);
    setCur(id);
    setInput('');
    setBusyId(id);
    setDoing('Thinking');
    const ac = new AbortController();
    abortRef.current = ac;
    let answer = '';
    const tools: string[] = [];
    // 조각마다 다시 그리지 않고 잠깐씩 모아서 그린다.
    const paint = throttled(() => setMsgs(id, [...history, { role: 'assistant', content: answer, tools: [...tools], model }]));
    try {
      await api.assistant(
        { model, messages: history.map((m) => ({ role: m.role, content: m.content })) },
        (ev) => {
          if (ev.t === 'tool') {
            tools.push(ev.v);
            setDoing(TOOL_LABEL[ev.v] || ev.v);
          } else if (ev.t === 'text') {
            answer += ev.v;
            setDoing('');
          } else if (ev.t === 'error') {
            setError(ev.v);
          }
          paint.call();
        },
        ac.signal,
      );
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    }
    paint.cancel();
    setBusyId('');
    setDoing('');
    setUsageTick((n) => n + 1);
    if (answer.trim()) {
      setMsgs(id, [...history, { role: 'assistant', content: answer.trim(), tools, model, at: new Date().toISOString() }]);
      persist(convosRef.current);
      // 새 대화면 하는 일을 요약한 제목으로 바꾼다(실패하면 첫 질문 그대로 둔다).
      if (!before.length) {
        api.assistantTitle({ model, question: q, answer: answer.slice(0, 1500) }).then((r) => {
          if (!r.title || !convosRef.current.some((c) => c.id === id)) return;
          const next = convosRef.current.map((c) => (c.id === id ? { ...c, title: r.title } : c));
          convosRef.current = next;
          setConvos(next);
          persist(next);
        }).catch(() => {});
      }
    } else {
      // 답이 오지 않았으면 질문을 되돌린다. 방금 만든 대화라면 목록에서도 뺀다.
      if (before.length) setMsgs(id, before);
      else {
        setConvos((prev) => prev.filter((c) => c.id !== id));
        setCur('');
      }
      if (text === undefined) setInput(q);
    }
    if (document.querySelector('.keep')?.getAttribute('style')?.includes('block')) inputRef.current?.focus();
    else toast('The assistant finished its answer.', { action: { label: 'Open', run: () => (location.hash = '#/assistant') } });
  }

  function remove(c: AssistConvo) {
    if (busyId === c.id) return toast('Wait for the answer to finish, or press Stop first.');
    if (!confirm(`Delete this conversation?\n\n"${c.title}"\n\nPapers and notes are not affected.`)) return;
    const next = convosRef.current.filter((x) => x.id !== c.id);
    setConvos(next);
    convosRef.current = next;
    if (cur === c.id) setCur('');
    persist(next);
  }

  return (
    <div className="assist">
      <aside className="assist-side">
        <button className="primary assist-new" onClick={() => { setCur(''); setError(''); inputRef.current?.focus(); }}>+ New chat</button>
        <div className="assist-convos">
          {sorted.map((c) => (
            <div key={c.id} className={'assist-convo' + (c.id === cur ? ' on' : '')} title={c.title} onClick={() => { setCur(c.id); setError(''); }}>
              <span className="t">{c.title}</span>
              <span className="d">{busyId === c.id ? <i className="pulse">working…</i> : when(c.at)}</span>
              <button className="icon" title="Delete conversation" aria-label={`Delete "${c.title}"`} onClick={(e) => { e.stopPropagation(); remove(c); }}>✕</button>
            </div>
          ))}
          {sorted.length === 0 && <p className="hint">No conversations yet.</p>}
        </div>
      </aside>
      <div className="assist-main">
        <div className="assist-list" ref={listRef}>
          <div className="assist-col">
            {messages.length === 0 && (
              <div className="assist-hello">
                <h2>What should we work on?</h2>
                <p>The assistant can read your papers and notes, find and add papers, organize the library and write to your notes.</p>
                <div className="assist-ideas">
                  {IDEAS.map((t) => <button key={t} disabled={busy} onClick={() => send(t)}>{t}</button>)}
                </div>
              </div>
            )}
            {messages.map((m, i) => (
              <div key={cur + i} className={'amsg ' + m.role}>
                {m.role === 'user' ? (
                  <div className="amsg-text">{m.content}</div>
                ) : (
                  <>
                    {!!m.tools?.length && <div className="amsg-tools">{[...new Set(m.tools)].map((t) => <span key={t}>{TOOL_LABEL[t] || t}</span>)}</div>}
                    {m.content && <Md text={m.content} />}
                    {busyId === cur && i === messages.length - 1 && <div className="amsg-doing pulse">{doing ? doing + '…' : m.content ? '' : 'Thinking…'}</div>}
                  </>
                )}
              </div>
            ))}
            {error && <div className="notice error">{error}</div>}
          </div>
        </div>
        <div className="assist-input">
          <div className="assist-col">
            <div className="assist-box">
              <textarea
                ref={inputRef}
                value={input}
                rows={Math.min(8, Math.max(2, input.split('\n').length))}
                placeholder="Ask for anything across your papers and notes (Enter to send, Shift+Enter for a new line)"
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <div className="assist-bar">
                <select value={model} title="Model" onChange={(e) => { setModel(e.target.value); localStorage.setItem('rw.assistModel', e.target.value); }}>
                  {options.map((m) => <option key={m} value={m}>{label(m)}</option>)}
                </select>
                {model && <Usage model={model} tick={usageTick} />}
                <span className="grow" />
                {busy ? <button onClick={() => abortRef.current?.abort()}>Stop</button> : <button className="primary" disabled={!input.trim() || !model} onClick={() => send()}>Send</button>}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
