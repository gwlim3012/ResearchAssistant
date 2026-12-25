import { useEffect, useRef, useState } from 'react';
import { api, cached, go, today, Todo, Topic } from './api';
import { Calendar } from './Calendar';
import { toast } from './toast';

const label = (d: string) => {
  if (!d) return 'No date';
  const t = today();
  if (d === t) return 'Today';
  const [y, m, day] = d.split('-').map(Number);
  const date = new Date(y, m - 1, day);
  const diff = Math.round((date.getTime() - new Date(t + 'T00:00:00').getTime()) / 86400000);
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', weekday: 'short', ...(y !== Number(t.slice(0, 4)) ? { year: 'numeric' } : {}) });
};

// 달력(모든 주제의 기록을 날짜별로) + 할 일 목록. 날짜 칸을 누르면 그 날이 선택되고, 새 할 일은 그 날짜로 들어간다.
export function CalendarPage() {
  const [topics, setTopics] = useState<Topic[] | null>(cached.topics || null);
  const [todos, setTodos] = useState<Todo[] | null>(cached.todos || null);
  const [day, setDay] = useState(today());
  const [text, setText] = useState('');
  const [dated, setDated] = useState(true);
  const [showDone, setShowDone] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const load = () => {
      api.topics().then(setTopics).catch((e) => setError(e.message));
      api.todos().then(setTodos).catch((e) => setError(e.message));
    };
    load();
    window.addEventListener('rw-sync', load);
    return () => window.removeEventListener('rw-sync', load);
  }, []);

  // 화면을 먼저 바꾸고 저장한다. 저장이 실패하면 서버에 있는 목록으로 되돌리고 알린다.
  const run = (optimistic: (l: Todo[]) => Todo[], save: () => Promise<Todo[]>) => {
    setTodos((l) => optimistic(l || []));
    save().then(setTodos).catch((e) => {
      toast(e.message, { error: true });
      api.todos().then(setTodos).catch(() => {});
    });
  };
  const add = () => {
    const t = text.trim();
    if (!t) return;
    const id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    const date = dated ? day : '';
    setText('');
    run((l) => [...l, { id, text: t, date, done: false, createdAt: new Date().toISOString() }], () => api.addTodo({ id, text: t, date }));
  };
  const toggle = (t: Todo) => run((l) => l.map((x) => (x.id === t.id ? { ...x, done: !t.done } : x)), () => api.patchTodo(t.id, { done: !t.done }));
  const patch = (t: Todo, p: Partial<Pick<Todo, 'text' | 'date'>>) => run((l) => l.map((x) => (x.id === t.id ? { ...x, ...p } : x)), () => api.patchTodo(t.id, p));
  const remove = (t: Todo) => {
    run((l) => l.filter((x) => x.id !== t.id), () => api.deleteTodo(t.id));
    toast('To-do deleted.', { action: { label: 'Undo', run: () => run((l) => [...l, t], () => api.addTodo({ id: t.id, text: t.text, date: t.date, done: t.done })) } });
  };

  const list = todos || [];
  const now = today();
  const open = list.filter((t) => !t.done);
  const byDate = (a: Todo, b: Todo) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt);
  const groups: [string, Todo[]][] = [
    ['Overdue', open.filter((t) => t.date && t.date < now && t.date !== day).sort(byDate)],
    [label(day), open.filter((t) => t.date === day)],
    ['Upcoming', open.filter((t) => t.date && t.date >= now && t.date !== day).sort(byDate)],
    ['No date', open.filter((t) => !t.date)],
  ];
  const done = list.filter((t) => t.done).sort((a, b) => (b.doneAt || '').localeCompare(a.doneAt || ''));

  const row = (t: Todo, showDate: boolean) => (
    <li key={t.id} className={'todo' + (t.done ? ' done' : '')}>
      <input type="checkbox" checked={t.done} aria-label={t.done ? 'Mark as not done' : 'Mark as done'} onChange={() => toggle(t)} />
      {editing === t.id ? (
        <input
          className="todo-edit"
          autoFocus
          defaultValue={t.text}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v && v !== t.text) patch(t, { text: v });
            setEditing(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
            if (e.key === 'Escape') setEditing(null);
          }}
        />
      ) : (
        <span className="todo-text" title="Double-click to edit" onDoubleClick={() => setEditing(t.id)}>{t.text}</span>
      )}
      {showDate && t.date && (
        <button className={'todo-date' + (!t.done && t.date < now ? ' late' : '')} title="Show this day" onClick={() => setDay(t.date)}>{label(t.date)}</button>
      )}
      <input className="todo-when" type="date" value={t.date} title="Change the date (clear it for no date)" aria-label="Date" onChange={(e) => patch(t, { date: e.target.value })} />
      <button className="icon" title="Delete" aria-label={`Delete ${t.text}`} onClick={() => remove(t)}>×</button>
    </li>
  );

  return (
    <div className="cal-page with-todos">
      <div className="cal-main">
        {error && <div className="notice error">{error}</div>}
        {topics && (
          <>
            <Calendar
              topics={topics}
              selected={day}
              todos={list}
              onToggleTodo={toggle}
              onPickDay={(d) => { setDay(d); setDated(true); }}
              onOpen={(s, d) => go(`#/notes/${encodeURIComponent(s)}/${d}`)}
            />
            <div className="cal-legend">
              {topics.map((t) => (
                <button key={t.slug} className="chip" onClick={() => go(`#/notes/${encodeURIComponent(t.slug)}`)}>
                  <i style={{ background: t.color }} />
                  {t.name}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
      <aside className="todos">
        <div className="todos-head">
          <b>To-do</b>
          <span className="muted">{open.length} open</span>
        </div>
        <form className="todo-add" onSubmit={(e) => { e.preventDefault(); add(); inputRef.current?.focus(); }}>
          <input ref={inputRef} value={text} maxLength={500} placeholder={dated ? `Add a to-do for ${label(day).toLowerCase()}` : 'Add a to-do with no date'} onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="primary" disabled={!text.trim()}>Add</button>
        </form>
        <div className="todo-opts">
          <label className="chk"><input type="checkbox" checked={dated} onChange={(e) => setDated(e.target.checked)} />On</label>
          <input type="date" value={day} disabled={!dated} aria-label="Selected day" onChange={(e) => e.target.value && setDay(e.target.value)} />
          {day !== now && <button className="link" onClick={() => setDay(now)}>Today</button>}
        </div>
        <div className="todos-list">
          {todos && list.length === 0 && <div className="empty small">Nothing to do yet. Click a day on the calendar, then type a to-do above.</div>}
          {groups.map(([name, items], gi) => (items.length > 0 || (gi === 1 && list.length > 0)) && (
            <section key={name + gi}>
              <h4 className={gi === 0 ? 'late' : ''}>{name}{items.length > 0 && <i>{items.length}</i>}</h4>
              {items.length ? <ul>{items.map((t) => row(t, gi !== 1))}</ul> : <p className="muted">Nothing for this day.</p>}
            </section>
          ))}
          {done.length > 0 && (
            <section>
              <h4><button className="link" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>{showDone ? 'Hide' : 'Show'} done ({done.length})</button></h4>
              {showDone && <ul>{done.map((t) => row(t, true))}</ul>}
            </section>
          )}
        </div>
      </aside>
    </div>
  );
}
