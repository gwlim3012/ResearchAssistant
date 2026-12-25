import OpenAI from 'openai';
import { recordTokens } from './usage';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

type ChatMsg = { role: 'user' | 'assistant'; content: string };

const client = (apiKey?: string) => (apiKey ? new OpenAI({ apiKey }) : new OpenAI());

export function describeError(e: unknown): string {
  if (e instanceof OpenAI.AuthenticationError) return 'OpenAI API authentication failed. Check your API key in Settings.';
  if (e instanceof OpenAI.NotFoundError) return 'The selected GPT model wasn’t found. Choose another model.';
  if (e instanceof OpenAI.RateLimitError) return 'OpenAI API rate limit reached, or you’re out of credits.';
  if (e instanceof OpenAI.APIConnectionError) return 'Couldn’t connect to the OpenAI API. Check your internet connection.';
  if (e instanceof OpenAI.APIError) return `OpenAI API error (${e.status}): ${e.message}`;
  const msg = e instanceof Error ? e.message : String(e);
  if (/api[_ ]?key|credential/i.test(msg)) return 'No OpenAI API key. Enter one in Settings.';
  return msg;
}

// 계정에서 쓸 수 있는 모델 가운데 대화용만 추린다. 모델 이름을 코드에 고정하지 않는다.
export async function listModels(apiKey?: string): Promise<string[]> {
  const out: { id: string; created: number }[] = [];
  for await (const m of client(apiKey).models.list()) {
    if (!/^(gpt-|o\d|chatgpt-)/.test(m.id)) continue;
    if (/(embed|tts|whisper|audio|realtime|transcribe|image|moderation|instruct|search|codex)/.test(m.id)) continue;
    out.push({ id: m.id, created: m.created });
  }
  return out.sort((a, b) => b.created - a.created).map((m) => m.id);
}

const tokensOf = (u: any) => ({ input: u?.prompt_tokens ?? 0, output: u?.completion_tokens ?? 0, cached: u?.prompt_tokens_details?.cached_tokens ?? 0 });

const systemPrompt = (title: string, text: string) =>
  `You are a research assistant helping the user read the paper "${title}". Its full text is below. ` +
  `Base your answers on the paper. When you bring in knowledge from outside the paper, say that it is not from the paper. ` +
  `Point to the page or section your answer comes from when you can. ` +
  `Reply in the language the user writes in, and use Markdown.\n\n<paper>\n${text}\n</paper>`;

export async function* chat(apiKey: string | undefined, model: string, paper: { title: string; text: string }, messages: ChatMsg[]): AsyncGenerator<string> {
  const stream = await client(apiKey).chat.completions.create({
    model,
    stream: true,
    stream_options: { include_usage: true },
    messages: [{ role: 'system', content: systemPrompt(paper.title, paper.text) }, ...messages],
  });
  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta?.content;
    if (delta) yield delta;
    if (chunk.usage) recordTokens('openai', tokensOf(chunk.usage));
  }
}

export async function translate(apiKey: string | undefined, model: string, text: string, langName: string): Promise<string> {
  const res = await client(apiKey).chat.completions.create({
    model,
    messages: [
      {
        role: 'system',
        content:
          `Translate the user's text into ${langName}. It is an excerpt from an academic paper: keep technical terms accurate, ` +
          `keep symbols, numbers and citations as they are, and write natural ${langName}. Output only the translation.`,
      },
      { role: 'user', content: text },
    ],
  });
  return (res.choices[0]?.message?.content || '').trim();
}

// 어시스턴트(GPT): 이 앱의 MCP 서버를 직접 띄워 그 도구 목록을 GPT 의 함수 호출로 연결한다.
// GPT 가 도구를 부르면 MCP 서버에 그대로 전달하고, 결과를 돌려준 뒤 답이 끝날 때까지 되풀이한다.
export type McpEntry = { command: string; args: string[]; env?: Record<string, string> };
export async function* assistant(
  apiKey: string | undefined,
  model: string,
  system: string,
  messages: ChatMsg[],
  mcp: McpEntry,
  onTool: (name: string) => void,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (typeof v === 'string' && !/^(OPENAI|ANTHROPIC)_/.test(k)) env[k] = v;
  const transport = new StdioClientTransport({ command: mcp.command, args: mcp.args, env: { ...env, ...(mcp.env || {}) }, stderr: 'ignore' });
  const mcpClient = new Client({ name: 'workspace-assistant', version: '1.0.0' });
  await mcpClient.connect(transport);
  try {
    const listed = await mcpClient.listTools();
    const tools = listed.tools.map((t) => ({
      type: 'function' as const,
      function: { name: t.name, description: (t.description || '').slice(0, 1000), parameters: (t.inputSchema || { type: 'object', properties: {} }) as Record<string, unknown> },
    }));
    const convo: any[] = [{ role: 'system', content: system }, ...messages];
    let wrote = false;
    // 도구를 쓰는 동안 여러 번 오가므로 사용량을 합친다.
    const total = { input: 0, output: 0, cached: 0 };
    for (let round = 0; round < 24; round++) {
      if (signal?.aborted) return;
      const stream = await client(apiKey).chat.completions.create({ model, stream: true, stream_options: { include_usage: true }, messages: convo, tools }, { signal });
      let text = '';
      const calls: { id: string; name: string; args: string }[] = [];
      for await (const chunk of stream) {
        if (chunk.usage) {
          const t = tokensOf(chunk.usage);
          total.input += t.input; total.output += t.output; total.cached += t.cached;
          recordTokens('openai', total);
        }
        const delta = chunk.choices[0]?.delta;
        if (delta?.content) {
          if (!text && wrote) yield '\n\n';
          text += delta.content;
          wrote = true;
          yield delta.content;
        }
        for (const tc of delta?.tool_calls || []) {
          const c = (calls[tc.index] ||= { id: '', name: '', args: '' });
          if (tc.id) c.id = tc.id;
          if (tc.function?.name) c.name += tc.function.name;
          if (tc.function?.arguments) c.args += tc.function.arguments;
        }
      }
      const real = calls.filter((c) => c && c.name);
      if (!real.length) return;
      convo.push({ role: 'assistant', content: text || null, tool_calls: real.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })) });
      for (const c of real) {
        onTool(c.name);
        let out = '';
        try {
          const r: any = await mcpClient.callTool({ name: c.name, arguments: JSON.parse(c.args || '{}') });
          out = (r.content || []).map((x: any) => (x.type === 'text' ? x.text : '')).join('\n') || '(no output)';
          if (r.isError) out = 'Tool error: ' + out;
        } catch (e) {
          out = 'Tool error: ' + (e instanceof Error ? e.message : String(e));
        }
        convo.push({ role: 'tool', tool_call_id: c.id, content: out.slice(0, 120000) });
      }
    }
    yield '\n\n(Stopped after many tool steps. Ask again to continue.)';
  } finally {
    await mcpClient.close().catch(() => {});
  }
}

export async function title(apiKey: string | undefined, model: string, system: string, text: string): Promise<string> {
  const res = await client(apiKey).chat.completions.create({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: text }] });
  return (res.choices[0]?.message?.content || '').trim();
}
