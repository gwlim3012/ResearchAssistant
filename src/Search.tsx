import { useEffect, useState } from 'react';
import { api, SearchResult } from './api';

// 검색어와 일치하는 부분을 굵게 표시한다.
function Mark({ text, words }: { text: string; words: string[] }) {
  const esc = words.filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!esc.length) return <>{text}</>;
  const parts = text.split(new RegExp(`(${esc.join('|')})`, 'gi'));
  return <>{parts.map((p, i) => (i % 2 ? <mark key={i}>{p}</mark> : p))}</>;
}

const LABEL: Record<string, string> = { paper: 'Papers', highlight: 'Highlights & memos', note: 'Research notes', chat: 'Chats', summary: 'AI summaries' };

export function Search({ q }: { q: string }) {
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setResults(null);
    setError('');
    if (!q.trim()) return setResults([]);
    let alive = true;
    api.search(q).then((r) => alive && setResults(r)).catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [q]);

  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const groups = ['paper', 'summary', 'highlight', 'note', 'chat'].map((k) => [k, (results || []).filter((r) => r.type === k)] as const).filter(([, l]) => l.length);

  return (
    <div className="search-page">
      <h2>Results for "{q}"{results ? ` (${results.length})` : ''}</h2>
      {error && <div className="notice error">{error}</div>}
      {!results && !error && <p className="muted">Searching…</p>}
      {results && results.length === 0 && <p className="muted">No matching papers, memos, or notes. With several words, only items containing all of them are found.</p>}
      {groups.map(([k, list]) => (
        <section key={k}>
          <h3>{LABEL[k]} <span className="muted">{list.length}</span></h3>
          {list.map((r, i) => (
            <a key={i} className="result" href={r.href}>
              <b><Mark text={r.title} words={words} /></b>
              {r.sub && <span className="muted"> · {r.sub}</span>}
              {r.snippet && <div className="snippet"><Mark text={r.snippet} words={words} /></div>}
            </a>
          ))}
        </section>
      ))}
    </div>
  );
}
