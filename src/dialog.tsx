import { useEffect, useRef, useState } from 'react';

// 앱 안에서 띄우는 입력 창. 브라우저의 prompt() 는 데스크톱 앱(Electron)에서 동작하지 않아 오류가 나므로 쓰지 않는다.
type Ask = { title: string; value: string; placeholder?: string; ok?: string; resolve: (v: string | null) => void };
let open: (a: Ask) => void = () => {};
export function ask(title: string, value = '', opts: { placeholder?: string; ok?: string } = {}): Promise<string | null> {
  return new Promise((resolve) => open({ title, value, ...opts, resolve }));
}

export function Dialogs() {
  const [cur, setCur] = useState<Ask | null>(null);
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    open = (a) => {
      setCur((prev) => {
        prev?.resolve(null);
        return a;
      });
      setValue(a.value);
    };
    return () => {
      open = (a) => a.resolve(null);
    };
  }, []);
  useEffect(() => {
    if (cur) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [cur]);
  if (!cur) return null;
  const done = (v: string | null) => {
    cur.resolve(v);
    setCur(null);
  };
  return (
    <div className="dlg-back" onMouseDown={(e) => e.target === e.currentTarget && done(null)}>
      <form className="dlg" onSubmit={(e) => { e.preventDefault(); done(value); }} onKeyDown={(e) => e.key === 'Escape' && done(null)}>
        <b>{cur.title}</b>
        <input ref={inputRef} value={value} placeholder={cur.placeholder} onChange={(e) => setValue(e.target.value)} />
        <div className="dlg-row">
          <button type="button" onClick={() => done(null)}>Cancel</button>
          <button type="submit" className="primary">{cur.ok || 'Save'}</button>
        </div>
      </form>
    </div>
  );
}
