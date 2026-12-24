import { useEffect, useState } from 'react';
import { api, go, Topic } from './api';
import { Calendar } from './Calendar';

// 모든 주제의 기록을 날짜별로 보는 달력. 칩을 누르면 그 기록을 연다.
export function CalendarPage() {
  const [topics, setTopics] = useState<Topic[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const load = () => api.topics().then(setTopics).catch((e) => setError(e.message));
    load();
    window.addEventListener('rw-sync', load);
    return () => window.removeEventListener('rw-sync', load);
  }, []);
  return (
    <div className="cal-page">
      {error && <div className="notice error">{error}</div>}
      {topics && topics.length === 0 && (
        <div className="empty">
          <b>Nothing on the calendar yet</b>
          <p>Entries you write in Notes appear here by date.</p>
        </div>
      )}
      {topics && topics.length > 0 && (
        <>
          <Calendar topics={topics} onOpen={(s, d) => go(`#/notes/${encodeURIComponent(s)}/${d}`)} />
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
  );
}
