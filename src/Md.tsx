import { memo, useMemo } from 'react';
import { marked } from 'marked';
import DOMPurify from 'dompurify';

export const renderMd = (md: string) => DOMPurify.sanitize(marked.parse(md, { async: false, breaks: true }) as string);

// 마크다운 한 덩어리. 글이 바뀌지 않으면 다시 변환하지 않는다
// (입력창에 글자를 칠 때나 다른 메시지가 늘어날 때 지난 답변 전체를 매번 다시 변환하지 않게).
export const Md = memo(function Md({ text, className = 'md-view' }: { text: string; className?: string }) {
  const html = useMemo(() => renderMd(text), [text]);
  return <div className={className} dangerouslySetInnerHTML={{ __html: html }} />;
});

// 잦은 호출을 ms 간격으로 묶는다. 답변이 조각조각 올 때 조각마다 화면을 다시 그리지 않게 한다.
export function throttled(fn: () => void, ms = 70) {
  let t: number | undefined;
  return {
    call() {
      if (t === undefined) t = window.setTimeout(() => { t = undefined; fn(); }, ms);
    },
    cancel() {
      window.clearTimeout(t);
      t = undefined;
    },
  };
}
