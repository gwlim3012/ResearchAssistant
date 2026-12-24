import { useEffect, useState } from 'react';

// 화면 아래에 잠깐 뜨는 알림. 오류, 결과 안내, "Undo" 같은 되돌리기 버튼에 쓴다.
// actions: 버튼 여러 개. sticky: 버튼을 누르거나 닫을 때까지 사라지지 않는다.
type Action = { label: string; run: () => void; primary?: boolean };
type Opts = { error?: boolean; action?: Action; actions?: Action[]; sticky?: boolean };
type Toast = { id: number; msg: string } & Opts;
let push: (t: Toast) => void = () => {};
let seq = 0;
export function toast(msg: string, opts: Opts = {}) {
  push({ id: ++seq, msg, ...opts });
}

export function Toasts() {
  const [list, setList] = useState<Toast[]>([]);
  useEffect(() => {
    push = (t) => {
      setList((l) => [...l.slice(-2), t]);
      if (!t.sticky) window.setTimeout(() => setList((l) => l.filter((x) => x.id !== t.id)), t.action || t.actions || t.error ? 12000 : 3500);
    };
    return () => {
      push = () => {};
    };
  }, []);
  const close = (id: number) => setList((l) => l.filter((x) => x.id !== id));
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className={'toast-item' + (t.error ? ' error' : '')}>
          <span>{t.msg}</span>
          {[...(t.actions || []), ...(t.action ? [t.action] : [])].map((a) => (
            <button key={a.label} className={a.primary ? 'primary' : ''} onClick={() => { a.run(); close(t.id); }}>{a.label}</button>
          ))}
          <button className="x" title="Dismiss" onClick={() => close(t.id)}>✕</button>
        </div>
      ))}
    </div>
  );
}
