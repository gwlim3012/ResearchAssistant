// 연구 워크스페이스 MCP 서버.
// Claude 데스크톱 앱이나 Claude Code 가 이 프로그램을 실행해, 연구 폴더의 논문과 노트를 직접 읽고 쓴다.
// API 키가 필요 없고, 앱(웹 화면)이 켜져 있지 않아도 동작한다. 표준 출력은 MCP 통신용이므로 로그를 찍지 않는다.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Note, okId, parseNote, serializeNote, revOf } from './note';
import { writeAtomic, writeJsonAtomic, updateText, ChangedError } from './store';

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const CONFIG_FILE = path.join(arg('config') || path.join(os.homedir(), '.research-workspace'), 'config.json');
const TOPIC_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];

// 연구 폴더는 호출할 때마다 설정에서 읽는다. 앱에서 폴더를 바꿔도 바로 따라간다.
async function dataDir(): Promise<string> {
  const override = arg('data');
  if (override) return path.resolve(override);
  try {
    const c = JSON.parse(await fs.readFile(CONFIG_FILE, 'utf8'));
    if (typeof c.dataDir === 'string' && c.dataDir) return c.dataDir;
  } catch {
    /* 설정 없음 */
  }
  return path.join(os.homedir(), 'ResearchWorkspace');
}
const dir = async (...p: string[]) => path.join(await dataDir(), ...p);

const okDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const toSlug = (name: string) => name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+|\.+$/g, '').trim().slice(0, 80);
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);

async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}
// 읽은 뒤 다시 쓰는 파일용: 없을 때만 기본값. 못 읽었거나 깨졌으면 덮어쓰지 않도록 오류를 낸다.
async function readJsonStrict<T>(file: string, fallback: T): Promise<T> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT') return fallback;
    throw new Error(`${path.basename(file)} 파일을 읽지 못했습니다(${e?.code || '오류'}). 동기화 중일 수 있으니 잠시 뒤 다시 시도하세요.`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${path.basename(file)} 파일이 불완전합니다. 동기화 중일 수 있습니다. 아무것도 바꾸지 않았습니다.`);
  }
}

type Paper = { id: string; title: string; authors: string; year: string; category: string; tags: string[]; status: string; source?: string; folder?: string };
const cleanName = (s: string) => s.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 80);
type Folder = { name: string; description: string };
// folders.json: [{ name, description }]. 예전 형식(이름만 있는 배열)도 읽는다.
const toFolders = (raw: unknown): Folder[] =>
  (Array.isArray(raw) ? raw : [])
    .map((x: any) => (typeof x === 'string' ? { name: x, description: '' } : { name: String(x?.name || ''), description: String(x?.description || '') }))
    .filter((x) => x.name);
async function readFolders(): Promise<Folder[]> {
  const list = toFolders(await readJson<unknown>(await dir('folders.json'), []));
  for (const p of await listPapers()) {
    if (p.folder && !list.some((f) => f.name === p.folder)) list.push({ name: p.folder, description: '' });
  }
  return list;
}
// 없는 폴더는 만들고, 설명이 주어진 폴더는 설명을 고친다.
async function upsertFolders(items: { name: string; description?: string }[]) {
  const file = await dir('folders.json');
  const list = toFolders(await readJsonStrict<unknown>(file, []));
  for (const it of items) {
    const name = cleanName(it.name);
    if (!name) continue;
    const found = list.find((f) => f.name === name);
    const description = it.description === undefined ? undefined : it.description.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!found) list.push({ name, description: description || '' });
    else if (description !== undefined) found.description = description;
  }
  await writeJsonAtomic(file, list);
}
type Topic = { slug: string; name: string; dates: string[] };

async function listPapers(): Promise<Paper[]> {
  const d = await dir('papers');
  if (!existsSync(d)) return [];
  // 파일을 나란히 읽는다(논문이 많을 때 하나씩 읽으면 오래 걸린다).
  const files = (await fs.readdir(d)).filter((f) => f.endsWith('.json'));
  const all = await Promise.all(files.map((f) => readJson<Paper | null>(path.join(d, f), null)));
  return all.filter((p): p is Paper => !!p?.id);
}

async function listTopics(): Promise<Topic[]> {
  const d = await dir('notes');
  if (!existsSync(d)) return [];
  const out: Topic[] = [];
  for (const e of await fs.readdir(d, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const meta = await readJson<{ name?: string }>(path.join(d, e.name, '_topic.json'), {});
    const dates = (await fs.readdir(path.join(d, e.name)))
      .filter((f) => f.endsWith('.md') && okDate(f.slice(0, -3)))
      .map((f) => f.slice(0, -3))
      .sort()
      .reverse();
    out.push({ slug: e.name, name: meta.name || e.name, dates });
  }
  return out;
}

// 주제를 이름이나 폴더 이름으로 찾는다. 정확히 일치하는 것이 없으면 포함하는 것 하나를 고른다.
async function findTopic(q: string): Promise<Topic | undefined> {
  const topics = await listTopics();
  const k = q.trim().toLowerCase();
  const exact = topics.find((t) => t.name.toLowerCase() === k || t.slug.toLowerCase() === k);
  if (exact) return exact;
  const partial = topics.filter((t) => t.name.toLowerCase().includes(k));
  return partial.length === 1 ? partial[0] : undefined;
}

async function ensureTopic(name: string): Promise<Topic> {
  const found = await findTopic(name);
  if (found) return found;
  const slug = toSlug(name);
  if (!slug) throw new Error('주제 이름이 비어 있습니다.');
  const d = await dir('notes', slug);
  const count = existsSync(await dir('notes')) ? (await fs.readdir(await dir('notes'))).length : 0;
  await fs.mkdir(d, { recursive: true });
  await writeJsonAtomic(path.join(d, '_topic.json'), { name: name.trim(), color: TOPIC_COLORS[count % TOPIC_COLORS.length], createdAt: new Date().toISOString() });
  return { slug, name: name.trim(), dates: [] };
}

async function findPaper(q: string): Promise<Paper> {
  const papers = await listPapers();
  const byId = papers.find((p) => p.id === q.trim());
  if (byId) return byId;
  const k = q.trim().toLowerCase();
  const hits = papers.filter((p) => p.title.toLowerCase().includes(k));
  if (hits.length === 1) return hits[0];
  if (!hits.length) throw new Error(`"${q}" 에 해당하는 논문이 없습니다. search_papers 로 먼저 찾아보세요.`);
  throw new Error(`여러 논문이 일치합니다. id 로 지정하세요:\n${hits.map((p) => `${p.id}  ${p.title}`).join('\n')}`);
}

async function paperPages(id: string, max = Infinity): Promise<string[]> {
  const pdfjs: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(await fs.readFile(await dir('papers', `${id}.pdf`)));
  const pdf = await pdfjs.getDocument({ data, useSystemFonts: true, verbosity: 0 }).promise;
  const pages: string[] = [];
  for (let n = 1; n <= Math.min(pdf.numPages, max); n++) {
    const tc = await (await pdf.getPage(n)).getTextContent();
    pages.push(tc.items.map((it: any) => (it.str || '') + (it.hasEOL ? '\n' : ' ')).join('').replace(/ +\n/g, '\n').trim());
  }
  await pdf.destroy();
  return pages;
}

const paperLine = (p: Paper) =>
  `- ${p.title} (${[p.authors, p.year].filter(Boolean).join(', ')}) · id: ${p.id}` +
  `${p.folder ? ` · 폴더: ${p.folder}` : ''}${p.category ? ` · 카테고리: ${p.category}` : ''}${p.tags?.length ? ` · 태그: ${p.tags.join(', ')}` : ''} · 상태: ${p.status}`;
const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] });
const fail = (e: unknown) => ({ content: [{ type: 'text' as const, text: e instanceof Error ? e.message : String(e) }], isError: true });
const safe = <A>(fn: (a: A) => Promise<ReturnType<typeof text>>) => async (a: A) => {
  try {
    return await fn(a);
  } catch (e) {
    return fail(e);
  }
};

const server = new McpServer({ name: 'research-workspace', version: '1.0.0' });

server.registerTool(
  'list_recent',
  {
    title: '최근 연구 현황',
    description:
      '연구 워크스페이스의 연구 주제 목록과 주제별 최근 노트 날짜, 최근 추가한 논문을 보여준다. 사용자의 연구 노트나 논문에 대해 일하기 전에 먼저 호출해 주제 이름과 논문 id 를 파악한다.',
    inputSchema: {},
  },
  safe(async () => {
    const topics = await listTopics();
    const papers = (await listPapers()).sort((a: any, b: any) => String(b.addedAt || '').localeCompare(String(a.addedAt || '')));
    const lines = [`오늘: ${today()}`, '', '## 연구 주제'];
    lines.push(...(topics.length ? topics.map((t) => `- ${t.name} · 노트 ${t.dates.length}개${t.dates.length ? ` · 최근: ${t.dates.slice(0, 5).join(', ')}` : ''}`) : ['(아직 없음)']));
    lines.push('', `## 논문 (${papers.length}편, 최근 추가순 최대 15편)`);
    lines.push(...(papers.length ? papers.slice(0, 15).map(paperLine) : ['(아직 없음)']));
    return text(lines.join('\n'));
  }),
);

server.registerTool(
  'save_note',
  {
    title: '연구 노트 저장',
    description:
      '연구 노트에 내용을 저장한다. 해당 주제·날짜의 노트가 이미 있으면 끝에 덧붙이고(기본), 없으면 새로 만든다. 주제가 없으면 새 주제를 만든다. 사용자가 대화 내용을 연구 노트에 남겨 달라고 할 때 쓴다. ' +
      '이미 있는 노트를 replace 로 교체하려면 먼저 get_note 로 읽고, 거기 나온 rev 값을 함께 보내야 한다(읽은 뒤 사용자가 고친 내용을 덮어쓰지 않기 위해).',
    inputSchema: {
      topic: z.string().describe('연구 주제 이름. 기존 주제면 list_recent 에 나온 이름을 그대로 쓴다.'),
      content: z.string().describe('저장할 내용 (마크다운).'),
      date: z.string().optional().describe('YYYY-MM-DD. 생략하면 오늘.'),
      mode: z.enum(['append', 'replace']).optional().describe('append(기본): 기존 내용 뒤에 덧붙임. replace: 그 날짜 노트 전체를 교체.'),
      paper_ids: z.array(z.string()).optional().describe('이 노트에 연결할 논문 id 목록.'),
      rev: z.string().optional().describe('replace 로 기존 노트를 교체할 때 필요. get_note 가 알려 준 rev 값.'),
    },
  },
  safe(async ({ topic, content, date, mode, paper_ids, rev }) => {
    const d = date || today();
    if (!okDate(d)) throw new Error('date 는 YYYY-MM-DD 형식이어야 합니다.');
    const t = await ensureTopic(topic);
    const file = await dir('notes', t.slug, `${d}.md`);
    // 느린 일(논문 목록 읽기)을 먼저 끝내고, 노트는 읽은 직후에 쓴다. 쓰기 직전에 그사이 바뀌지 않았는지도 확인한다.
    const known = new Set((await listPapers()).map((p) => p.id));
    const unknown = (paper_ids || []).filter((id) => !known.has(id));
    let existed = false;
    let note: Note = { content: '', papers: [], tags: [] };
    const stale = () => new Error(`${t.name} / ${d} 노트가 읽은 뒤에 바뀌었습니다. 아무것도 바꾸지 않았습니다. get_note 로 다시 읽고, 바뀐 내용을 반영해 다시 시도하세요.`);
    try {
      await updateText(file, (cur) => {
        existed = cur !== null;
        note = cur !== null ? parseNote(cur) : { content: '', papers: [], tags: [] };
        if (mode === 'replace' && cur !== null) {
          if (!rev) throw new Error('이미 있는 노트를 교체하려면 먼저 get_note 로 읽고, 거기 나온 rev 값을 함께 보내야 합니다. 덧붙이기만 하려면 mode 를 append 로 하세요.');
          if (rev !== revOf(cur)) throw stale();
        }
        note.content = mode === 'replace' ? content.trim() + '\n' : (note.content.trimEnd() + '\n\n' + content.trim() + '\n').trimStart();
        for (const id of paper_ids || []) if (known.has(id) && !note.papers.includes(id)) note.papers.push(id);
        return serializeNote(t.name, d, note);
      });
    } catch (e) {
      if (e instanceof ChangedError) throw stale();
      throw e;
    }
    return text(
      `저장했습니다: ${t.name} / ${d} (${!existed ? '새 노트' : mode === 'replace' ? '교체' : '덧붙임'})` +
        (note.papers.length ? `\n연결된 논문: ${note.papers.join(', ')}` : '') +
        (unknown.length ? `\n찾을 수 없어 연결하지 않은 논문 id: ${unknown.join(', ')}` : ''),
    );
  }),
);

server.registerTool(
  'get_note',
  {
    title: '연구 노트 읽기',
    description: '특정 주제·날짜의 연구 노트 전문과 연결된 논문을 읽는다. 날짜를 생략하면 그 주제의 가장 최근 노트를 읽는다.',
    inputSchema: {
      topic: z.string().describe('연구 주제 이름.'),
      date: z.string().optional().describe('YYYY-MM-DD. 생략하면 가장 최근 노트.'),
    },
  },
  safe(async ({ topic, date }) => {
    const t = await findTopic(topic);
    if (!t) throw new Error(`"${topic}" 주제를 찾을 수 없습니다. list_recent 로 주제 이름을 확인하세요.`);
    const d = date || t.dates[0];
    if (!d) throw new Error(`"${t.name}" 주제에는 아직 노트가 없습니다.`);
    if (!okDate(d)) throw new Error('date 는 YYYY-MM-DD 형식이어야 합니다.');
    const file = await dir('notes', t.slug, `${d}.md`);
    if (!existsSync(file)) throw new Error(`${t.name} / ${d} 노트가 없습니다. 있는 날짜: ${t.dates.join(', ') || '없음'}`);
    const raw = await fs.readFile(file, 'utf8');
    const note = parseNote(raw);
    const papers = (await listPapers()).filter((p) => note.papers.includes(p.id));
    return text(`# ${t.name} / ${d}\nrev: ${revOf(raw)}\n${papers.length ? `연결된 논문:\n${papers.map(paperLine).join('\n')}\n` : ''}\n${note.content}`);
  }),
);

server.registerTool(
  'search_notes',
  {
    title: '연구 노트 검색',
    description: '모든 연구 노트에서 낱말을 찾아, 일치하는 노트와 해당 줄을 최근 날짜순으로 보여준다. 여러 낱말을 주면 모두 포함한 노트만 찾는다.',
    inputSchema: {
      query: z.string().describe('찾을 낱말. 공백으로 여러 개.'),
      topic: z.string().optional().describe('이 주제 안에서만 찾는다.'),
    },
  },
  safe(async ({ query, topic }) => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) throw new Error('검색어가 비어 있습니다.');
    let topics = await listTopics();
    if (topic) {
      const t = await findTopic(topic);
      if (!t) throw new Error(`"${topic}" 주제를 찾을 수 없습니다.`);
      topics = [t];
    }
    const hits: { key: string; block: string }[] = [];
    for (const t of topics) {
      for (const d of t.dates) {
        const { content } = parseNote(await fs.readFile(await dir('notes', t.slug, `${d}.md`), 'utf8'));
        const low = content.toLowerCase();
        if (!words.every((w) => low.includes(w))) continue;
        const lines = content.split('\n').filter((l) => words.some((w) => l.toLowerCase().includes(w))).slice(0, 4);
        hits.push({ key: d, block: `## ${t.name} / ${d}\n${lines.map((l) => `> ${l.trim().slice(0, 300)}`).join('\n')}` });
      }
    }
    hits.sort((a, b) => b.key.localeCompare(a.key));
    if (!hits.length) return text(`"${query}" 가 들어 있는 노트가 없습니다.`);
    return text(`${hits.length}개 노트에서 찾았습니다${hits.length > 20 ? ' (최근 20개만 표시)' : ''}. 전문은 get_note 로 읽으세요.\n\n${hits.slice(0, 20).map((h) => h.block).join('\n\n')}`);
  }),
);

server.registerTool(
  'search_papers',
  {
    title: '논문 검색',
    description: '서재의 논문을 제목·저자·카테고리·태그로 찾는다. 검색어를 생략하면 전체 목록을 보여준다. 결과의 id 를 다른 도구에 쓴다.',
    inputSchema: {
      query: z.string().optional().describe('찾을 낱말. 공백으로 여러 개.'),
      category: z.string().optional().describe('이 카테고리만.'),
      status: z.enum(['unread', 'reading', 'done', 'revisit']).optional().describe('읽기 상태.'),
    },
  },
  safe(async ({ query, category, status }) => {
    const words = (query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const hits = (await listPapers()).filter((p) => {
      const hay = [p.title, p.authors, p.category, ...(p.tags || []), p.year].join(' ').toLowerCase();
      return words.every((w) => hay.includes(w)) && (!category || p.category === category) && (!status || p.status === status);
    });
    if (!hits.length) return text('조건에 맞는 논문이 없습니다.');
    return text(`${hits.length}편${hits.length > 50 ? ' (50편만 표시)' : ''}\n${hits.slice(0, 50).map(paperLine).join('\n')}`);
  }),
);

server.registerTool(
  'get_paper_text',
  {
    title: '논문 본문 읽기',
    description:
      '논문 PDF 에서 추출한 본문과, 사용자가 남긴 하이라이트·메모를 읽는다. 긴 논문은 쪽 범위를 나눠 읽을 수 있다. 그림과 수식은 추출되지 않을 수 있다.',
    inputSchema: {
      paper: z.string().describe('논문 id, 또는 제목의 일부.'),
      from_page: z.number().int().min(1).optional().describe('시작 쪽 (기본 1).'),
      to_page: z.number().int().min(1).optional().describe('끝 쪽 (기본: 마지막 쪽).'),
    },
  },
  safe(async ({ paper, from_page, to_page }) => {
    const p = await findPaper(paper);
    const pages = await paperPages(p.id);
    const from = from_page || 1;
    const to = Math.min(to_page || pages.length, pages.length);
    if (from > to) throw new Error(`쪽 범위가 잘못됐습니다. 이 논문은 ${pages.length}쪽입니다.`);
    const hls = (await readJson<any[]>(await dir('annotations', `${p.id}.json`), [])).filter((h) => h.page >= from && h.page <= to);
    const out = [`# ${p.title}`, `${[p.authors, p.year].filter(Boolean).join(', ')} · id: ${p.id} · 전체 ${pages.length}쪽 중 ${from}–${to}쪽`];
    if (hls.length) {
      out.push('', '## 사용자의 하이라이트와 메모');
      for (const h of hls) out.push(`- (${h.page}쪽) "${String(h.text).slice(0, 500)}"${h.note ? `\n  메모: ${h.note}` : ''}`);
    }
    out.push('', '## 본문');
    for (let n = from; n <= to; n++) out.push(`[${n}쪽]`, pages[n - 1] || '(텍스트 없음)', '');
    if (!pages.slice(from - 1, to).join('').trim()) out.push('이 PDF 에서는 텍스트를 추출하지 못했습니다 (스캔본일 수 있습니다).');
    return text(out.join('\n'));
  }),
);

server.registerTool(
  'link_note_to_paper',
  {
    title: '노트에 논문 연결',
    description: '기존 연구 노트에 논문을 연결한다. 앱에서 그 노트와 논문이 서로 링크로 이어진다.',
    inputSchema: {
      topic: z.string().describe('연구 주제 이름.'),
      date: z.string().optional().describe('YYYY-MM-DD. 생략하면 가장 최근 노트.'),
      paper: z.string().describe('논문 id, 또는 제목의 일부.'),
    },
  },
  safe(async ({ topic, date, paper }) => {
    const t = await findTopic(topic);
    if (!t) throw new Error(`"${topic}" 주제를 찾을 수 없습니다.`);
    const d = date || t.dates[0];
    if (d && !okDate(d)) throw new Error('date 는 YYYY-MM-DD 형식이어야 합니다.');
    const file = d ? await dir('notes', t.slug, `${d}.md`) : '';
    if (!d || !existsSync(file)) throw new Error('해당 노트가 없습니다. save_note 로 먼저 노트를 만드세요.');
    const p = await findPaper(paper);
    let already = false;
    await updateText(file, (cur) => {
      if (cur === null) throw new Error('해당 노트가 없습니다. save_note 로 먼저 노트를 만드세요.');
      const note = parseNote(cur);
      already = note.papers.includes(p.id);
      if (already) return null;
      note.papers.push(p.id);
      return serializeNote(t.name, d, note);
    });
    if (already) return text(`이미 연결돼 있습니다: ${t.name} / ${d} ↔ ${p.title}`);
    return text(`연결했습니다: ${t.name} / ${d} ↔ ${p.title}`);
  }),
);

server.registerTool(
  'get_library_for_organizing',
  {
    title: '서재 정리용 목록',
    description:
      '서재를 정리(폴더·카테고리·태그 분류)하기 위한 자료를 준다: 현재 폴더와 카테고리 목록, 그리고 각 논문의 제목·저자·현재 분류와 첫 쪽 앞부분(초록). ' +
      '사용자가 논문 정리, 카테고리 정리, 폴더 분류를 부탁하면 먼저 이것을 호출한다. 내용을 읽고 분류안을 만든 뒤, 반드시 사용자에게 표로 제안하고 동의를 받은 다음 organize_papers 로 적용한다. ' +
      '기존 폴더·카테고리 이름을 우선 재사용하고, 사용자가 직접 정해 둔 분류는 바꿀 이유가 분명할 때만 바꾼다.',
    inputSchema: {
      only_unsorted: z.boolean().optional().describe('true 면 폴더나 카테고리가 비어 있는 논문만.'),
      folder: z.string().optional().describe('이 폴더의 논문만.'),
      with_abstract: z.boolean().optional().describe('첫 쪽 앞부분을 포함할지 (기본 true). 논문이 아주 많으면 false 로 목록만 먼저 본다.'),
    },
  },
  safe(async ({ only_unsorted, folder, with_abstract }) => {
    const all = await listPapers();
    const papers = all.filter((p) => (!only_unsorted || !p.folder || !p.category) && (folder === undefined || (p.folder || '') === folder));
    const cats = new Map<string, number>();
    for (const p of all) if (p.category) cats.set(p.category, (cats.get(p.category) || 0) + 1);
    const folders = await readFolders();
    const out = [
      `전체 ${all.length}편 중 ${papers.length}편`,
      '폴더:',
      ...(folders.length ? folders.map((f) => `- ${f.name} (${all.filter((p) => p.folder === f.name).length}편)${f.description ? ` — ${f.description}` : ''}`) : ['(없음)']),
      `카테고리: ${cats.size ? [...cats].map(([c, n]) => `${c} (${n})`).join(', ') : '(없음)'}`,
      '',
    ];
    for (const p of papers) {
      out.push(paperLine(p));
      if (with_abstract !== false) {
        try {
          const first = (await paperPages(p.id, 1))[0] || '';
          out.push(`  첫 쪽: ${first.replace(/\s+/g, ' ').slice(0, 900) || '(텍스트 없음)'}`);
        } catch {
          out.push('  첫 쪽: (PDF를 읽지 못함)');
        }
      }
    }
    return text(out.join('\n'));
  }),
);

// ---------- 논문 찾기 (arXiv) ----------
type Found = { arxivId: string; title: string; authors: string; year: string; summary: string };
const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
function parseArxiv(xml: string): Found[] {
  return [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => {
    const e = m[1];
    return {
      arxivId: (/<id>\s*https?:\/\/arxiv\.org\/abs\/([^<\s]+?)(v\d+)?\s*<\/id>/.exec(e)?.[1] || '').trim(),
      title: unxml(/<title>([\s\S]*?)<\/title>/.exec(e)?.[1] || ''),
      authors: [...e.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((x) => unxml(x[1])).join(', '),
      year: /<published>(\d{4})/.exec(e)?.[1] || '',
      summary: unxml(/<summary>([\s\S]*?)<\/summary>/.exec(e)?.[1] || ''),
    };
  }).filter((f) => f.arxivId && f.title);
}
async function arxivQuery(params: string): Promise<Found[]> {
  const r = await fetch(`https://export.arxiv.org/api/query?${params}`, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`arXiv 검색에 실패했습니다 (${r.status}). 잠시 뒤 다시 시도하세요.`);
  return parseArxiv(await r.text());
}
const normTitle = (s: string) => s.toLowerCase().replace(/[^a-z0-9가-힣]+/g, ' ').trim();

server.registerTool(
  'find_papers',
  {
    title: '논문 찾기 (arXiv)',
    description:
      'arXiv에서 논문을 검색해 후보 목록을 돌려준다. 아무것도 저장하지 않는다. ' +
      '사용자가 찾는 주제를 영어 검색어 여러 개로 바꿔 몇 번 호출하고, 겹치는 것을 빼고 관련 높은 것만 골라 번호를 붙인 표(제목, 저자, 연도, 한 줄 요약, 왜 관련 있는지)로 보여 준다. ' +
      '이미 서재에 있는 논문은 "서재에 있음"으로 표시된다. 그다음 어떤 논문을 저장할지 사용자에게 물어보고, 사용자가 고른 것만 add_papers 로 저장한다.',
    inputSchema: {
      query: z.string().describe('영어 검색어. 예: "on-device LLM GPU scheduling mobile". 따옴표로 묶으면 구절 검색.'),
      max_results: z.number().int().min(1).max(25).optional().describe('가져올 개수 (기본 10).'),
      sort: z.enum(['relevance', 'newest']).optional().describe('정렬: 관련도(기본) 또는 최신순.'),
    },
  },
  safe(async ({ query, max_results, sort }) => {
    const n = max_results || 10;
    const q = encodeURIComponent(query.trim().split(/\s+/).length > 1 && !/[":]/.test(query) ? query.trim().split(/\s+/).map((w) => `all:${w}`).join(' AND ') : /:/.test(query) ? query : `all:${query}`);
    const found = await arxivQuery(`search_query=${q}&start=0&max_results=${n}&sortBy=${sort === 'newest' ? 'submittedDate' : 'relevance'}&sortOrder=descending`);
    if (!found.length) return text('검색 결과가 없습니다. 검색어를 더 짧게 하거나 다른 낱말로 바꿔 보세요.');
    const have = new Set((await listPapers()).map((p) => normTitle(p.title)));
    return text(
      found
        .map((f, i) => `${i + 1}. ${f.title}${have.has(normTitle(f.title)) ? '  [서재에 있음]' : ''}\n   arxiv_id: ${f.arxivId} · ${f.year} · ${f.authors.split(', ').slice(0, 4).join(', ')}${f.authors.split(', ').length > 4 ? ' 외' : ''}\n   ${f.summary.slice(0, 420)}${f.summary.length > 420 ? '…' : ''}`)
        .join('\n\n') + '\n\n저장은 아직 하지 않았습니다. 사용자가 고른 논문만 add_papers 로 저장하세요.',
    );
  }),
);

server.registerTool(
  'add_papers',
  {
    title: '고른 논문 저장 (arXiv)',
    description:
      '사용자가 고른 arXiv 논문의 PDF를 내려받아 서재에 저장한다. find_papers 결과나 사용자가 준 arXiv 번호·주소 가운데 사용자가 저장하겠다고 명시한 것만 넣는다. 사용자가 고르기 전에는 호출하지 않는다. ' +
      '폴더·카테고리·태그는 서재의 기존 이름을 우선 쓴다(get_library_for_organizing 으로 확인). 이미 있는 논문은 건너뛴다.',
    inputSchema: {
      papers: z
        .array(
          z.object({
            arxiv_id: z.string().describe('arXiv 번호나 주소. 예: 2501.14794'),
            folder: z.string().optional(),
            category: z.string().optional(),
            tags: z.array(z.string()).optional(),
          }),
        )
        .min(1)
        .max(15),
    },
  },
  safe(async ({ papers }) => {
    const existing = await listPapers();
    const out: string[] = [];
    for (const item of papers) {
      const m = /(\d{4}\.\d{4,5})(v\d+)?/.exec(item.arxiv_id);
      if (!m) {
        out.push(`✗ ${item.arxiv_id}: arXiv 번호를 알아볼 수 없습니다.`);
        continue;
      }
      const aid = m[1];
      try {
        const meta = (await arxivQuery(`id_list=${aid}`))[0];
        if (!meta) throw new Error('arXiv에서 논문 정보를 찾지 못했습니다.');
        if (existing.some((p) => normTitle(p.title) === normTitle(meta.title) || (p.source || '').includes(aid))) {
          out.push(`- ${meta.title}: 이미 서재에 있어 건너뜀`);
          continue;
        }
        const r = await fetch(`https://arxiv.org/pdf/${aid}`, { signal: AbortSignal.timeout(120000) });
        if (!r.ok) throw new Error(`PDF를 받지 못했습니다 (${r.status}).`);
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.subarray(0, 5).toString() !== '%PDF-') throw new Error('받은 파일이 PDF가 아닙니다.');
        const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
        const folder = item.folder ? cleanName(item.folder) : '';
        const paper = {
          id, title: meta.title.slice(0, 500), authors: meta.authors.slice(0, 500), year: meta.year,
          category: item.category ? cleanName(item.category) : '', tags: (item.tags || []).map((t) => cleanName(t)).filter(Boolean).slice(0, 30),
          status: 'unread', addedAt: new Date().toISOString(), source: `https://arxiv.org/abs/${aid}`, folder: folder || undefined, abstract: meta.summary,
        };
        await fs.mkdir(await dir('papers'), { recursive: true });
        await writeAtomic(await dir('papers', `${id}.pdf`), buf);
        await writeJsonAtomic(await dir('papers', `${id}.json`), paper);
        if (folder) await upsertFolders([{ name: folder }]);
        existing.push(paper as Paper);
        out.push(`✓ ${meta.title} (id: ${id}${folder ? `, 폴더: ${folder}` : ''})`);
      } catch (e) {
        out.push(`✗ ${aid}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return text(out.join('\n'));
  }),
);

server.registerTool(
  'organize_papers',
  {
    title: '논문 분류 적용',
    description:
      '여러 논문의 폴더·카테고리·태그·읽기 상태를 한 번에 바꾸고, 폴더를 만들거나 폴더 설명을 적는다. 없는 폴더는 새로 만든다. 지정하지 않은 항목은 그대로 둔다. 빈 문자열을 주면 그 항목을 비운다. ' +
      '사용자가 분류안에 동의한 뒤에만 호출한다. 논문 파일 자체는 옮기거나 지우지 않는다.',
    inputSchema: {
      changes: z
        .array(
          z.object({
            paper_id: z.string().describe('논문 id.'),
            folder: z.string().optional().describe('넣을 폴더 이름.'),
            category: z.string().optional().describe('카테고리 이름.'),
            tags: z.array(z.string()).optional().describe('태그 전체 목록 (기존 태그를 대체).'),
            status: z.enum(['unread', 'reading', 'done', 'revisit']).optional(),
          }),
        )
        .describe('바꿀 논문 목록. 폴더 설명만 고칠 때는 빈 배열.'),
      folders: z
        .array(z.object({ name: z.string(), description: z.string().optional().describe('이 폴더가 무엇을 모으는지 한 문장.') }))
        .optional()
        .describe('만들거나 설명을 고칠 폴더. 새 폴더를 만들 때는 한 문장 설명을 함께 적는다. 사용자가 이미 적어 둔 설명은 요청 없이 바꾸지 않는다.'),
    },
  },
  safe(async ({ changes, folders: folderItems }) => {
    const done: string[] = [];
    const failed: string[] = [];
    const folders: { name: string; description?: string }[] = [];
    for (const c of changes) {
      const file = await dir('papers', `${c.paper_id}.json`);
      const p = okId(c.paper_id) ? await readJsonStrict<Paper | null>(file, null) : null;
      if (!p) {
        failed.push(c.paper_id);
        continue;
      }
      const before = `${p.folder || '-'} / ${p.category || '-'}`;
      if (c.folder !== undefined) {
        p.folder = cleanName(c.folder);
        folders.push({ name: p.folder });
      }
      if (c.category !== undefined) p.category = cleanName(c.category);
      if (c.tags) p.tags = c.tags.map((t) => t.trim()).filter(Boolean).slice(0, 30);
      if (c.status) p.status = c.status;
      await writeJsonAtomic(file, p);
      done.push(`- ${p.title.slice(0, 70)}: ${before} → ${p.folder || '-'} / ${p.category || '-'}${c.tags ? ` · 태그: ${p.tags.join(', ')}` : ''}`);
    }
    await upsertFolders([...folders, ...(folderItems || [])]);
    return text(
      `${done.length}편을 정리했습니다 (폴더 / 카테고리).\n${done.join('\n')}` +
        (failed.length ? `\n\n찾을 수 없는 논문 id: ${failed.join(', ')}` : ''),
    );
  }),
);

await server.connect(new StdioServerTransport());
