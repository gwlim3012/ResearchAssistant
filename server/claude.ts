import Anthropic from '@anthropic-ai/sdk';
import { recordTokens } from './usage';

export type ChatMsg = { role: 'user' | 'assistant'; content: string };
export type PaperContext = { title: string; pdfBase64?: string; text: string };

export const DEFAULT_CHAT_MODEL = 'claude-opus-5-6';
export const DEFAULT_TRANSLATE_MODEL = 'claude-haiku-5-5';

// 키를 넣지 않았으면 환경 변수(ANTHROPIC_API_KEY)나 `ant auth login` 로그인을 SDK가 찾는다.
const client = (apiKey?: string) => (apiKey ? new Anthropic({ apiKey }) : new Anthropic());

// effort 는 구형 모델에서 오류가 나므로 지원 모델에만 보낸다.
const supportsEffort = (model: string) => !/(haiku-4|sonnet-4-5|opus-4-[0-5]($|-)|claude-3)/.test(model);
// 서버 측 거절 대체(fallbacks)를 받는 모델.
const supportsFallbacks = (model: string) => /^claude-(fable-5|opus-5|sonnet-5-[56])/.test(model);

export function describeError(e: unknown): string {
  if (e instanceof Anthropic.AuthenticationError) return 'Claude API authentication failed. Check your API key in Settings.';
  if (e instanceof Anthropic.PermissionDeniedError) return 'You don’t have access to this Claude model. Choose another model.';
  if (e instanceof Anthropic.NotFoundError) return 'The selected Claude model wasn’t found. Choose another model.';
  if (e instanceof Anthropic.RateLimitError) return 'Claude API rate limit reached. Try again in a moment.';
  if (e instanceof Anthropic.APIConnectionError) return 'Couldn’t connect to the Claude API. Check your internet connection.';
  if (e instanceof Anthropic.APIError) return `Claude API error (${e.status}): ${e.message}`;
  const msg = e instanceof Error ? e.message : String(e);
  if (/auth|api[_ ]?key|credential/i.test(msg)) return 'No Claude credentials found. Enter an API key in Settings.';
  return msg;
}

export async function listModels(apiKey?: string): Promise<string[]> {
  const ids: string[] = [];
  for await (const m of client(apiKey).models.list()) {
    if (m.id.startsWith('claude-')) ids.push(m.id);
  }
  return ids.includes(DEFAULT_CHAT_MODEL) ? [DEFAULT_CHAT_MODEL, ...ids.filter((x) => x !== DEFAULT_CHAT_MODEL)] : ids;
}

const systemPrompt = (title: string) =>
  `You are a research assistant helping the user read the paper "${title}", which is attached to the first user message. ` +
  `Base your answers on the paper. When you bring in knowledge from outside the paper, say that it is not from the paper. ` +
  `Point to the page or section your answer comes from when you can. ` +
  `Reply in the language the user writes in, and use Markdown.`;

function buildMessages(paper: PaperContext, messages: ChatMsg[], usePdf: boolean): Anthropic.MessageParam[] {
  // 논문은 첫 사용자 메시지 앞에 붙이고 캐시 지점을 둔다. 이후 질문은 이 부분을 캐시에서 읽는다.
  const doc: Anthropic.ContentBlockParam =
    usePdf && paper.pdfBase64
      ? {
          type: 'document',
          source: { type: 'base64', media_type: 'application/pdf', data: paper.pdfBase64 },
          cache_control: { type: 'ephemeral' },
        }
      : { type: 'text', text: `<paper>\n${paper.text}\n</paper>`, cache_control: { type: 'ephemeral' } };
  // 마지막 메시지에도 캐시 지점을 둔다: 대화가 길어져도 앞선 문답은 다음 질문 때 캐시에서 읽는다.
  const last = messages.length - 1;
  return messages.map((m, i) => {
    const text: Anthropic.ContentBlockParam = { type: 'text', text: m.content, ...(i === last && last > 0 ? { cache_control: { type: 'ephemeral' as const } } : {}) };
    return i === 0 ? { role: m.role, content: [doc, text] } : i === last ? { role: m.role, content: [text] } : { role: m.role, content: m.content };
  });
}

// 답변을 조각 단위로 내보낸다. 첫 조각이 나오기 전의 요청 오류는 조건을 낮춰 다시 시도한다.
export async function* chat(apiKey: string | undefined, model: string, paper: PaperContext, messages: ChatMsg[]): AsyncGenerator<string> {
  const c = client(apiKey);
  const variants: { pdf: boolean; fallbacks: boolean }[] = [];
  if (paper.pdfBase64 && supportsFallbacks(model)) variants.push({ pdf: true, fallbacks: true });
  if (paper.pdfBase64) variants.push({ pdf: true, fallbacks: false });
  if (supportsFallbacks(model)) variants.push({ pdf: false, fallbacks: true });
  variants.push({ pdf: false, fallbacks: false });

  let lastError: unknown;
  for (const v of variants) {
    let yielded = false;
    try {
      const base = {
        model,
        max_tokens: 32000,
        system: systemPrompt(paper.title),
        messages: buildMessages(paper, messages, v.pdf),
        ...(supportsEffort(model) ? { output_config: { effort: 'high' as const } } : {}),
      };
      const stream = v.fallbacks
        ? c.beta.messages.stream({ ...base, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' } as any)
        : c.messages.stream(base as any);
      for await (const event of stream as AsyncIterable<any>) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          yielded = true;
          yield event.delta.text as string;
        }
      }
      const final = await (stream as any).finalMessage();
      const u = final.usage;
      if (u) recordTokens('claude', { input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0, cached: u.cache_read_input_tokens ?? 0 });
      if (final.stop_reason === 'refusal') yield '\n\n_(The model declined to answer this request.)_';
      if (final.stop_reason === 'max_tokens') yield '\n\n_(The answer was cut off at the length limit.)_';
      return;
    } catch (e) {
      lastError = e;
      // 이미 답변이 나가기 시작했거나, 요청 형식 문제가 아니면 다시 시도하지 않는다.
      if (yielded || !(e instanceof Anthropic.BadRequestError)) throw e;
    }
  }
  throw lastError;
}

export async function translate(apiKey: string | undefined, model: string, text: string, langName: string): Promise<string> {
  const res = await client(apiKey).messages.create({
    model,
    max_tokens: 16000,
    system:
      `Translate the user's text into ${langName}. It is an excerpt from an academic paper: keep technical terms accurate, ` +
      `keep symbols, numbers and citations as they are, and write natural ${langName}. Output only the translation.`,
    messages: [{ role: 'user', content: text }],
    ...(supportsEffort(model) ? { output_config: { effort: 'low' } } : {}),
  } as any);
  return res.content.map((b) => (b.type === 'text' ? b.text : '')).join('').trim();
}
