import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ChatMessage, Models, Quote, today, Topic } from './api';
import { Usage } from './Usage';
import { Md, throttled } from './Md';

const label = (m: string) => (m.startsWith('cc:') ? `Claude ${m.slice(3)} (subscription)` : m.replace(/^(claude|openai):/, ''));

// 모델에 보낼 때는 인용 구절을 질문 앞에 붙인다.
const toWire = (m: ChatMessage) => ({
  role: m.role,
  content: m.quote ? `논문 ${m.quote.page}쪽의 다음 구절에 대한 질문입니다.\n\n> ${m.quote.text}\n\n${m.content}` : m.content,
});

export function Chat(props: {
  paperId: string;
  paperTitle: string;
  getPaperText: () => Promise<string>;
  quote: Quote | null;
  /** 리더에서 "Explain"을 누르면 오는 요청: 이 구절과 질문을 바로 보낸다. */
  auto?: { id: number; text: string; quote: Quote } | null;
  clearQuote: () => void;
  topics: Topic[];
  onSaveMemo: (quote: Quote, answer: string) => void;
  onNoteAdded: () => void;
  flash: (msg: string) => void;
}) {
  const { paperId, paperTitle, getPaperText, quote, auto, clearQuote, topics, onSaveMemo, onNoteAdded, flash } = props;
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [models, setModels] = useState<Models | null>(null);
  const [model, setModel] = useState(() => localStorage.getItem('rw.chatModel') || '');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [noteFor, setNoteFor] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const histOk = useRef(false);
  const [usageTick, setUsageTick] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    // 기록을 읽지 못했으면 저장도 하지 않는다(읽기 실패를 빈 기록으로 덮어쓰지 않게).
    histOk.current = false;
    api.chatHistory(paperId).then((list) => { setMessages(list); histOk.current = true; }).catch(() => flash('Couldn’t load this paper’s chat history, so new messages here won’t be saved. Reopen the paper to try again.'));
    api.models().then(setModels).catch((e) => setError(e.message));
    return () => abortRef.current?.abort();
  }, [paperId]);

  const options = useMemo(
    () => (models ? [...models.subscription.map((m) => `cc:${m}`), ...models.claude.map((m) => `claude:${m}`), ...models.openai.map((m) => `openai:${m}`)] : []),
    [models],
  );
  // 저장된 선택이 목록에 없으면 첫 모델로 맞춘다.
  useEffect(() => {
    if (options.length && !options.includes(model)) setModel(options[0]);
  }, [options, model]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages]);
  useEffect(() => {
    if (quote) inputRef.current?.focus();
  }, [quote]);

  useEffect(() => {
    if (!auto) return;
    if (busy) return flash('Wait for the current answer to finish, then try again.');
    if (!model) return flash('No AI model is available. Connect one in Option.');
    send(auto);
  }, [auto?.id]);

  async function send(preset?: { text: string; quote: Quote }) {
    const q = (preset ? preset.text : input).trim();
    const useQuote = preset ? preset.quote : quote;
    if (!q || busy || !model) return;
    setError('');
    const userMsg: ChatMessage = { role: 'user', content: q, ...(useQuote ? { quote: useQuote } : {}) };
    const history = [...messages, userMsg];
    setMessages([...history, { role: 'assistant', content: '', model }]);
    if (!preset) {
      setInput('');
      clearQuote();
    }
    setBusy(true);
    const ac = new AbortController();
    abortRef.current = ac;
    let answer = '';
    // 조각마다 다시 그리지 않고 잠깐씩 모아서 그린다.
    const paint = throttled(() => setMessages([...history, { role: 'assistant', content: answer, model }]));
    try {
      const paperText = await getPaperText();
      await api.chat(
        paperId,
        { model, messages: history.map(toWire), paperText },
        (t) => {
          answer += t;
          paint.call();
        },
        ac.signal,
      );
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message);
    }
    paint.cancel();
    setBusy(false);
    setUsageTick((n) => n + 1);
    // 답변이 조금이라도 왔으면 대화를 남기고, 아니면 질문을 입력창으로 되돌린다.
    if (answer.trim()) {
      const done = [...history, { role: 'assistant' as const, content: answer, model }];
      setMessages(done);
      if (histOk.current) api.saveChatHistory(paperId, done).catch(() => flash('Couldn’t save the chat history.'));
    } else {
      setMessages(messages);
      if (!preset) setInput(q);
    }
  }

  async function sendToNote(i: number, slug: string) {
    const a = messages[i];
    const qm = messages[i - 1];
    const lines: string[] = [];
    if (qm?.quote) lines.push(`> ${qm.quote.text.replace(/</g, '&lt;')}`, '');
    if (qm) lines.push(`**질문:** ${qm.content}`, '');
    lines.push(a.content.trim(), '', `— [${paperTitle.replace(/[\[\]]/g, '')}](#/paper/${paperId}) 에 대한 ${label(a.model || 'AI')} 답변`);
    try {
      await api.appendNote(slug, today(), lines.join('\n'), paperId);
      setNoteFor(null);
      flash('Added to today’s research note.');
      onNoteAdded();
    } catch (e) {
      flash((e as Error).message);
    }
  }

  function clearAll() {
    if (!confirm('Clear all chat history for this paper?')) return;
    setMessages([]);
    histOk.current = true;
    api.saveChatHistory(paperId, []);
  }

  const noModels = models && options.length === 0;

  return (
    <div className="chat">
      <div className="chat-bar">
        <select value={model} onChange={(e) => { setModel(e.target.value); localStorage.setItem('rw.chatModel', e.target.value); }} disabled={!options.length}>
          {!options.length && <option value="">{models ? 'No models available' : 'Loading models…'}</option>}
          {models && models.subscription.length > 0 && (
            <optgroup label="Claude subscription (Claude Code)">
              {models.subscription.map((m) => <option key={m} value={`cc:${m}`}>{m}</option>)}
            </optgroup>
          )}
          {models && models.claude.length > 0 && (
            <optgroup label="Claude API">
              {models.claude.map((m) => <option key={m} value={`claude:${m}`}>{m}</option>)}
            </optgroup>
          )}
          {models && models.openai.length > 0 && (
            <optgroup label="GPT API">
              {models.openai.map((m) => <option key={m} value={`openai:${m}`}>{m}</option>)}
            </optgroup>
          )}
        </select>
        {model && <Usage model={model} tick={usageTick} />}
        {messages.length > 0 && <button className="link" onClick={clearAll}>Clear chat</button>}
      </div>

      <div className="chat-list" ref={listRef}>
        {noModels && (
          <div className="notice">
            To use chat, connect your Claude subscription (Claude Code) or enter an API key in <a href="#/settings">Option</a>.
            {models.subscriptionStatus && <div className="hint">Subscription: {models.subscriptionStatus}</div>}
            {models.claudeError && <div className="hint">Claude API: {models.claudeError}</div>}
            {models.openaiError && <div className="hint">GPT: {models.openaiError}</div>}
          </div>
        )}
        {!noModels && messages.length === 0 && (
          <div className="empty small">
            <p>Ask anything about this paper. Select a passage in the PDF and click "Ask" to quote it in your question.</p>
          </div>
        )}
        {messages.map((m, i) => (
          <div key={i} className={'msg ' + m.role}>
            {m.role === 'user' ? (
              <>
                {m.quote && <blockquote>{m.quote.text}</blockquote>}
                <div className="msg-text">{m.content}</div>
              </>
            ) : (
              <>
                {m.content ? <Md text={m.content} /> : <span className="muted">Waiting for a reply…</span>}
                {m.content && !(busy && i === messages.length - 1) && (
                  <div className="msg-actions">
                    <span className="muted">{label(m.model || '')}</span>
                    <span className="grow" />
                    {messages[i - 1]?.quote && (
                      <button className="link" onClick={() => onSaveMemo(messages[i - 1].quote!, m.content)}>Save as highlight note</button>
                    )}
                    <button className="link" onClick={() => setNoteFor(noteFor === i ? null : i)}>Send to notes</button>
                  </div>
                )}
                {noteFor === i && (
                  <div className="cite">
                    {topics.length === 0 ? (
                      <span>Create a topic in <a href="#/notes">Notes</a> first.</span>
                    ) : (
                      <>
                        <span>Add to today’s entry in:</span>
                        {topics.map((t) => (
                          <button key={t.slug} className="chip" onClick={() => sendToNote(i, t.slug)}>
                            <i style={{ background: t.color }} />
                            {t.name}
                          </button>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        ))}
        {error && <div className="notice error">{error}</div>}
      </div>

      <div className="chat-input">
        {quote && (
          <div className="chat-quote">
            <blockquote>{quote.text}</blockquote>
            <button className="icon" title="Remove quote" onClick={clearQuote}>✕</button>
          </div>
        )}
        <div className="row">
          <textarea
            ref={inputRef}
            value={input}
            rows={2}
            placeholder={quote ? 'Ask about this passage' : 'Ask about this paper (Enter to send, Shift+Enter for a new line)'}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
          />
          {busy ? (
            <button onClick={() => abortRef.current?.abort()}>Stop</button>
          ) : (
            <button className="primary" onClick={() => send()} disabled={!input.trim() || !model}>Send</button>
          )}
        </div>
      </div>
    </div>
  );
}
