// AI 사용량: 화면에 보여 줄 마지막 값을 메모리에만 둔다(파일에 남기지 않는다).
// - 구독(Claude Code): 답변과 함께 Claude Code 가 출력하는 한도 정보(5시간·7일 창의 사용률, 초기화 시각).
//   앱은 그 출력을 그대로 읽을 뿐, 계정 정보나 로그인 정보는 건드리지 않는다.
// - API 키(Claude API, OpenAI): 남은 금액은 키로 알 수 없어, 마지막 답변의 토큰 수만 적는다.
type Window = { used: number; resetsAt: number };
type Tokens = { input: number; output: number; cached: number; at: number };

let subscription: { fiveHour?: Window; sevenDay?: Window; status?: string; at: number } | null = null;
const last: Record<string, Tokens> = {};

const win = (w: any): Window | undefined =>
  w && typeof w.utilization === 'number' && typeof w.resetsAt === 'number' ? { used: Math.max(0, w.utilization), resetsAt: w.resetsAt } : undefined;

/** Claude Code 의 rate_limit_event 한 줄을 받아 적는다. 모르는 모양이면 무시한다. */
export function recordRateLimit(ev: any) {
  const info = ev?.rate_limit_info;
  if (!info || typeof info !== 'object') return;
  const five = win(info.unifiedWindows?.five_hour);
  const seven = win(info.unifiedWindows?.seven_day);
  if (!five && !seven) return;
  subscription = { fiveHour: five ?? subscription?.fiveHour, sevenDay: seven ?? subscription?.sevenDay, status: typeof info.status === 'string' ? info.status : undefined, at: Date.now() };
}

export function recordTokens(provider: 'cc' | 'claude' | 'openai', t: { input?: number; output?: number; cached?: number }) {
  last[provider] = { input: Math.round(t.input || 0), output: Math.round(t.output || 0), cached: Math.round(t.cached || 0), at: Date.now() };
}

export const snapshot = () => ({ subscription, last });
