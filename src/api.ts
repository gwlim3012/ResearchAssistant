export type Paper = {
  id: string; title: string; authors: string; year: string; category: string;
  tags: string[]; status: string; addedAt: string; source?: string; folder?: string; abstract?: string;
};
export type Folder = { name: string; description: string };
export type SearchResult = { type: 'paper' | 'highlight' | 'note' | 'chat' | 'summary'; title: string; sub?: string; snippet?: string; href: string };
export type Rect = { x: number; y: number; w: number; h: number };
export type Highlight = {
  id: string; page: number; rects: Rect[]; text: string; color: string;
  note: string; translation?: string; createdAt: string;
};
export type Topic = { slug: string; name: string; color: string; dates: string[]; tags?: Record<string, string[]> };
export type AssistMsg = { role: 'user' | 'assistant'; content: string; tools?: string[]; model?: string; at?: string };
export type AssistConvo = { id: string; title: string; at: string; messages: AssistMsg[] };
export type GNodeType = 'idea' | 'finding' | 'verified' | 'rejected' | 'open' | 'parked';
export type GNode = { id: string; main: boolean; phase: number; date: string; type: GNodeType; title: string; result: string; thought: string; feedback: string; quote: string; from: string; why: string };
export type GraphData = { now: string; next: string[]; phases: string[]; nodes: GNode[]; model: string; at: string; notes?: number; unchanged?: boolean; outdated?: boolean };
export type Note = { exists: boolean; content: string; papers: string[]; tags?: string[]; rev: string | null };
export type Backlink = { slug: string; name: string; date: string };
export type Config = {
  dataDir: string; translateTo: string; locked: boolean; inDrive: boolean; suggestions: string[]; defaultDir: string;
  mcp: { command: string; args: string[]; env?: Record<string, string> };
  hasAnthropicKey: boolean; hasOpenaiKey: boolean; translateClaudeModel: string; translateOpenaiModel: string;
};
export type ConfigPatch = {
  dataDir?: string; copy?: boolean; anthropicKey?: string; openaiKey?: string;
  translateClaudeModel?: string; translateOpenaiModel?: string;
};
export type Models = { subscription: string[]; subscriptionStatus: string; claude: string[]; openai: string[]; claudeError: string; openaiError: string };
export type Quote = { text: string; page: number; rects: Rect[] };
export type ChatMessage = { role: 'user' | 'assistant'; content: string; quote?: Quote; model?: string };

// 서버가 잠깐 응답하지 않을 때(다시 시작하는 중 등) 한 번 더 시도하고, 그래도 안 되면 알아볼 수 있는 말로 알린다.
async function reach(url: string, opts?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, opts);
  } catch (e) {
    if ((e as Error).name === 'AbortError' || opts?.signal?.aborted) throw e;
    await new Promise((r) => setTimeout(r, 900));
    try {
      return await fetch(url, opts);
    } catch (e2) {
      if ((e2 as Error).name === 'AbortError') throw e2;
      throw new Error('Can’t reach Workspace. Check that the app is still running, then try again.');
    }
  }
}
async function j<T>(url: string, opts?: RequestInit): Promise<T> {
  const r = await reach(url, opts);
  if (!r.ok) {
    let msg = `Request failed (${r.status})`;
    let conflict = false;
    try {
      const b = await r.json();
      msg = b.error || msg;
      conflict = !!b.conflict;
    } catch {
      /* 본문 없음 */
    }
    throw Object.assign(new Error(msg), { status: r.status, conflict });
  }
  return r.json();
}

// 창을 닫기 전에 끝내야 하는 저장들. 데스크톱 앱이 닫히기 직전에 window.__rwFlush() 를 불러 기다린다.
export const flushers = new Set<() => Promise<unknown> | void>();
(window as any).__rwFlush = () => Promise.allSettled([...flushers].map((f) => Promise.resolve().then(f)));
const body = (method: string, data: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(data),
});
const e = encodeURIComponent;

export const api = {
  config: () => j<Config>('/api/config'),
  saveConfig: (c: ConfigPatch) => j<Config>('/api/config', body('PUT', c)),
  models: () => j<Models>('/api/ai/models'),
  categorize: (id: string, model: string) => j<{ category: string; previous: string; isNew: boolean; tags: string[]; folder: string; previousFolder: string; basis: 'abstract' | 'summary' | 'title' }>(`/api/papers/${id}/categorize`, body('POST', { model })),
  graph: (slug: string) => j<GraphData>(`/api/graph/${e(slug)}`),
  makeGraph: (slug: string, model: string, full: boolean, signal?: AbortSignal) => j<GraphData>(`/api/graph/${e(slug)}`, { ...body('POST', { model, full }), signal }),
  summary: (id: string) => j<{ content: string; model: string; at: string }>(`/api/summaries/${id}`),
  saveSummary: (id: string, content: string, model: string) => j<{ content: string; model: string; at: string }>(`/api/summaries/${id}`, body('PUT', { content, model })),
  chatHistory: (id: string) => j<ChatMessage[]>(`/api/chats/${id}`),
  saveChatHistory: (id: string, list: ChatMessage[]) => j(`/api/chats/${id}`, body('PUT', list)),
  // 답변을 조각 단위로 받아 onChunk 로 넘긴다.
  chat: async (
    id: string,
    payload: { model: string; messages: { role: string; content: string }[]; paperText: string },
    onChunk: (t: string) => void,
    signal?: AbortSignal,
  ) => {
    const r = await fetch(`/api/chat/${id}`, { ...body('POST', payload), signal });
    if (!r.ok || !r.body) {
      let msg = `Request failed (${r.status})`;
      try {
        msg = (await r.json()).error || msg;
      } catch {
        /* 본문 없음 */
      }
      throw new Error(msg);
    }
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onChunk(dec.decode(value, { stream: true }));
    }
  },
  assistantHistory: () => j<AssistConvo[]>('/api/assistant/history'),
  assistantTitle: (payload: { model: string; question: string; answer: string }) => j<{ title: string }>('/api/assistant/title', body('POST', payload)),
  saveAssistantHistory: (list: AssistConvo[]) => j('/api/assistant/history', body('PUT', list)),
  assistant: async (payload: { model: string; messages: { role: string; content: string }[] }, on: (ev: { t: 'text' | 'tool' | 'error'; v: string }) => void, signal?: AbortSignal) => {
    const r = await fetch('/api/assistant', { ...body('POST', payload), signal });
    if (!r.ok || !r.body) {
      let msg = `Request failed (${r.status})`;
      try {
        msg = (await r.json()).error || msg;
      } catch {
        /* 본문 없음 */
      }
      throw new Error(msg);
    }
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (line.trim()) on(JSON.parse(line));
      }
    }
  },
  search: (q: string) => j<SearchResult[]>(`/api/search?q=${e(q)}`),
  papers: () => j<Paper[]>('/api/papers'),
  folders: () => j<Folder[]>('/api/folders'),
  addFolder: (name: string, description = '') => j('/api/folders', body('POST', { name, description })),
  renameFolder: (from: string, to: string) => j('/api/folders', body('PATCH', { from, to })),
  describeFolder: (name: string, description: string) => j('/api/folders', body('PATCH', { from: name, description })),
  deleteFolder: (name: string) => j('/api/folders', body('DELETE', { name })),
  paper: (id: string) => j<Paper>(`/api/papers/${id}`),
  uploadPaper: (data: ArrayBuffer, meta: Partial<Paper>) =>
    j<Paper>(`/api/papers?meta=${e(JSON.stringify(meta))}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: data,
    }),
  addArxiv: (url: string, category: string, folder?: string) => j<Paper>('/api/papers/arxiv', body('POST', { url, category, folder })),
  updatePaper: (id: string, patch: Partial<Paper>) => j<Paper>(`/api/papers/${id}`, body('PATCH', patch)),
  deletePaper: (id: string) => j(`/api/papers/${id}`, { method: 'DELETE' }),
  backlinks: (id: string) => j<Backlink[]>(`/api/papers/${id}/backlinks`),
  annotations: (id: string) => j<Highlight[]>(`/api/annotations/${id}`),
  saveAnnotations: (id: string, list: Highlight[]) => j(`/api/annotations/${id}`, body('PUT', list)),
  topics: () => j<Topic[]>('/api/topics'),
  addTopic: (name: string) => j<Topic>('/api/topics', body('POST', { name })),
  note: (slug: string, date: string) => j<Note>(`/api/notes/${e(slug)}/${date}`),
  // base: 불러왔을 때의 지문(없던 노트는 null). 그 뒤 다른 곳에서 바뀌었으면 서버가 409 로 거절한다. 생략하면 그대로 덮어쓴다.
  saveNote: (slug: string, date: string, n: { content: string; papers: string[]; tags?: string[]; base?: string | null }) =>
    j<{ ok: boolean; rev: string }>(`/api/notes/${e(slug)}/${date}`, body('PUT', n)),
  deleteNote: (slug: string, date: string) => j(`/api/notes/${e(slug)}/${date}`, { method: 'DELETE' }),
  appendNote: (slug: string, date: string, text: string, paperId?: string) =>
    j(`/api/notes/${e(slug)}/${date}/append`, body('POST', { text, paperId })),
  board: (slug: string, date: string) => j<{ exists: boolean; items: any[] }>(`/api/board/${e(slug)}/${date}`),
  saveBoard: (slug: string, date: string, items: any[]) => j(`/api/board/${e(slug)}/${date}`, body('PUT', { items })),
  uploadNoteImage: (slug: string, file: Blob) =>
    j<{ name: string; markdown: string }>(`/api/note-img/${e(slug)}`, { method: 'POST', headers: { 'Content-Type': file.type }, body: file }),
  uploadNoteFile: (slug: string, file: File) =>
    j<{ name: string; markdown: string }>(`/api/note-file/${e(slug)}?name=${e(file.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file }),
  translate: (text: string, to?: string, engine?: string) =>
    j<{ text: string }>('/api/translate', body('POST', { text, to, engine })),
};

export const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

export const STATUS: Record<string, string> = {
  unread: 'Unread',
  reading: 'Reading',
  done: 'Done',
  revisit: 'Revisit',
};

export const go = (hash: string) => {
  location.hash = hash;
};
