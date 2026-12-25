import { useEffect, useState } from 'react';
import { api, AiUsage, UsageWindow } from './api';

// 채팅 입력창 옆의 사용량 표시.
// 구독(Claude Code): 5시간·7일 한도 중 쓴 비율과 초기화 시각. 답변을 한 번 받아야 값이 생긴다.
// API 키: 남은 금액은 알 수 없어 마지막 답변의 토큰 수만 보여 준다.
const pct = (w: UsageWindow) => Math.round(w.used * 100) + '%';
const when = (sec: number) => {
  const d = new Date(sec * 1000);
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString([], sameDay ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};
const k = (n: number) => (n >= 1000 ? (n / 1000).toFixed(n >= 10000 ? 0 : 1) + 'k' : String(n));

/** model: 'cc:sonnet' 같은 선택값. tick: 답변이 끝날 때마다 바꿔서 다시 읽게 한다. */
export function Usage({ model, tick }: { model: string; tick: number }) {
  const [u, setU] = useState<AiUsage | null>(null);
  useEffect(() => {
    let alive = true;
    api.usage().then((x) => alive && setU(x)).catch(() => {});
    return () => { alive = false; };
  }, [tick]);

  const provider = model.split(':')[0];
  if (!u || !provider) return null;

  if (provider === 'cc') {
    const s = u.subscription;
    // 초기화 시각이 지난 값은 더는 맞지 않으므로 보여 주지 않는다.
    const live = (w?: UsageWindow) => (w && w.resetsAt * 1000 > Date.now() ? w : undefined);
    const five = live(s?.fiveHour);
    const week = live(s?.sevenDay);
    if (!five && !week) return <span className="usage" title="Your subscription usage appears here after the first answer.">Usage: after first answer</span>;
    const high = Math.max(five?.used ?? 0, week?.used ?? 0);
    const title = [
      five && `5-hour limit: ${pct(five)} used, resets ${when(five.resetsAt)}`,
      week && `Weekly limit: ${pct(week)} used, resets ${when(week.resetsAt)}`,
      'From Claude Code, as of your last answer in this app.',
    ].filter(Boolean).join('\n');
    return (
      <span className={'usage' + (high >= 0.9 ? ' hot' : high >= 0.7 ? ' warm' : '')} title={title}>
        {five && <>5h <b>{pct(five)}</b></>}
        {five && week && ' · '}
        {week && <>week <b>{pct(week)}</b></>}
      </span>
    );
  }

  const last = u.last[provider];
  if (!last) return <span className="usage" title="API keys don’t report a remaining balance. The tokens used by your last answer appear here.">Usage: after first answer</span>;
  return (
    <span className="usage" title={`Last answer: ${last.input.toLocaleString()} input tokens${last.cached ? ` (${last.cached.toLocaleString()} read from cache)` : ''}, ${last.output.toLocaleString()} output tokens.\nAPI keys don’t report a remaining balance.`}>
      last answer <b>{k(last.input)}</b> in · <b>{k(last.output)}</b> out
    </span>
  );
}
