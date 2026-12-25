import { useEffect, useState } from 'react';
import { today, Todo, Topic } from './api';

const WEEK = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n: number) => String(n).padStart(2, '0');

// 월간 달력. 날짜 칸에 그날 기록이 있는 연구 주제를 표시한다.
// compact: 주제 하나의 작은 달력(점만 표시, 날짜를 누르면 그날 기록을 열거나 만든다).
export function Calendar(props: {
  topics: Topic[];
  selected?: string;
  compact?: boolean;
  onOpen: (slug: string, date: string) => void;
  onPickDay?: (date: string) => void;
  todos?: Todo[];
  onToggleTodo?: (t: Todo) => void;
}) {
  const { topics, selected, compact, onOpen, onPickDay, todos, onToggleTodo } = props;
  const [ym, setYm] = useState(() => (selected || today()).slice(0, 7));
  const [y, m] = ym.split('-').map(Number);
  const first = new Date(y, m - 1, 1).getDay();
  const days = new Date(y, m, 0).getDate();
  const move = (delta: number) => {
    const d = new Date(y, m - 1 + delta, 1);
    setYm(`${d.getFullYear()}-${pad(d.getMonth() + 1)}`);
  };
  const cells: (string | null)[] = [
    ...Array(first).fill(null),
    ...Array.from({ length: days }, (_, i) => `${ym}-${pad(i + 1)}`),
  ];
  while (cells.length % 7) cells.push(null);
  // 다른 날짜의 기록을 열면 달력도 그 달로 따라간다.
  useEffect(() => {
    if (selected && /^\d{4}-\d{2}-\d{2}$/.test(selected)) setYm(selected.slice(0, 7));
  }, [selected]);
  const isNow = ym === today().slice(0, 7);
  // 전체 달력에서는 ← → 로 달을 넘긴다(글을 입력하는 중에는 건드리지 않는다).
  useEffect(() => {
    if (compact) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable))) return;
      if (e.key === 'ArrowLeft') move(-1);
      else if (e.key === 'ArrowRight') move(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [compact, ym]);
  const monthCount = topics.reduce((n, t) => n + t.dates.filter((d) => d.startsWith(ym)).length, 0);

  return (
    <div className={'cal' + (compact ? ' compact' : '')}>
      <div className="cal-head">
        <button className="cal-btn" title="Previous month (←)" aria-label="Previous month" onClick={() => move(-1)}>‹</button>
        <b>{new Date(y, m - 1, 1).toLocaleString('en-US', { month: compact ? 'short' : 'long' })} {y}</b>
        <button className="cal-btn" title="Next month (→)" aria-label="Next month" onClick={() => move(1)}>›</button>
        <button className="cal-today" disabled={isNow} title="Go to this month" onClick={() => setYm(today().slice(0, 7))}>Today</button>
        {!compact && <span className="muted">{monthCount} {monthCount === 1 ? 'entry' : 'entries'}</span>}
      </div>
      <div className="cal-grid">
        {WEEK.map((w, i) => <div key={w} className={'cal-week' + (i === 0 || i === 6 ? ' we' : '')}>{w}</div>)}
        {cells.map((d, i) => {
          if (!d) return <div key={i} className="cal-cell off" />;
          const hits = topics.filter((t) => t.dates.includes(d));
          const dow = i % 7;
          const cls = 'cal-cell' + (dow === 0 || dow === 6 ? ' we' : '') + (d === today() ? ' today' : '') + (d === selected ? ' sel' : '') + (hits.length ? ' has' : '');
          if (compact) {
            return (
              <button key={i} className={cls} title={hits.length ? `Open ${d}` : `Add an entry on ${d}`} onClick={() => onPickDay?.(d)}>
                {Number(d.slice(8))}
                {hits.length > 0 && <i className="dot" style={{ background: hits[0].color }} />}
              </button>
            );
          }
          const due = todos ? todos.filter((t) => t.date === d) : [];
          due.sort((a, b) => Number(a.done) - Number(b.done));
          // 칸 높이는 고정이다: 할 일 3개 + 기록 1개가 들어가고, 기록이 더 많은 날은 그만큼 할 일을 덜 보여 준다.
          const cap = Math.max(1, 3 - Math.max(0, hits.length - 1));
          return (
            <div key={i} className={cls + (onPickDay ? ' pick' : '') + (due.length ? ' has' : '')} onClick={() => onPickDay?.(d)}>
              <span className="cal-day">{Number(d.slice(8))}</span>
              {due.slice(0, cap).map((t) => (
                <label key={t.id} className={'cal-todo' + (t.done ? ' done' : '')} title={t.text} onClick={(e) => e.stopPropagation()}>
                  <input type="checkbox" checked={t.done} onChange={() => onToggleTodo?.(t)} />
                  <span>{t.text}</span>
                </label>
              ))}
              {due.length > cap && <span className="cal-more">+{due.length - cap} more</span>}
              {hits.map((t) => (
                <button key={t.slug} className="cal-chip" style={{ ['--c' as any]: t.color }} title={`${t.name} · ${d}${t.tags?.[d]?.length ? ' · ' + t.tags[d].join(', ') : ''}`} onClick={(e) => { e.stopPropagation(); onOpen(t.slug, d); }}>
                  <span>{t.name}</span>
                  {t.tags?.[d]?.[0] && <em>{t.tags[d][0]}</em>}
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
