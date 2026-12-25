import express from 'express';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { exec } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as claude from './claude';
import * as gpt from './gpt';
import * as cc from './claudecode';
import * as usage from './usage';
import { Note, okId, cleanTags, parseNote, serializeNote, revOf } from './note';
import { writeAtomic, writeJsonAtomic, updateText, readText, keepInTrash, locked, ChangedError } from './store';

// ---------- 설정 ----------
const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const PORT = Number(arg('port') || process.env.PORT || 4870);
// 설정 파일은 동기화 폴더 밖, 각 PC의 홈 폴더에 둔다.
const CONFIG_DIR = path.resolve(arg('config') || path.join(os.homedir(), '.research-workspace'));
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
const DATA_OVERRIDE = arg('data') ? path.resolve(arg('data')!) : undefined;
const DEFAULT_DATA = path.join(os.homedir(), 'ResearchWorkspace');

type Config = {
  dataDir: string; translateTo: string;
  anthropicKey?: string; openaiKey?: string;
  translateClaudeModel?: string; translateOpenaiModel?: string;
};
let config: Config = { dataDir: DATA_OVERRIDE || DEFAULT_DATA, translateTo: 'ko' };

const dir = (...p: string[]) => path.join(config.dataDir, ...p);

async function ensureDirs() {
  for (const d of ['papers', 'annotations', 'notes', 'chats']) await fs.mkdir(dir(d), { recursive: true });
}
async function loadConfig() {
  let firstRun = false;
  try {
    config = { ...config, ...JSON.parse(await fs.readFile(CONFIG_FILE, 'utf8')) };
  } catch {
    firstRun = true;
  }
  if (DATA_OVERRIDE) config.dataDir = DATA_OVERRIDE;
  else if (firstRun && !existsSync(DEFAULT_DATA)) {
    // 첫 실행: 이 PC에 Google Drive 동기화 폴더가 있으면 그 안을 연구 폴더로 삼는다.
    // 논문, 하이라이트, 연구 노트, 대화 기록이 모두 이 폴더에 있으므로 함께 동기화된다.
    const drive = driveSuggestions()[0];
    if (drive) config.dataDir = drive;
    await saveConfig();
  }
  await ensureDirs();
}
async function saveConfig() {
  await fs.mkdir(CONFIG_DIR, { recursive: true });
  await writeAtomic(CONFIG_FILE, JSON.stringify(config, null, 2));
}

// 파일이 없을 때만 기본값을 쓴다. 읽지 못했거나(동기화 중·잠김) 내용이 깨진 파일을 "비어 있음"으로 보면
// 그다음 저장이 진짜 데이터를 덮어쓰므로, 그런 경우는 오류로 알린다.
async function readJson<T>(file: string, fallback: T): Promise<T> {
  let raw: string;
  try {
    raw = await fs.readFile(file, 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT') return fallback;
    throw new Error(`Couldn’t read ${path.basename(file)} (${e?.code || 'error'}). It may still be syncing. Try again in a moment.`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`${path.basename(file)} is incomplete or damaged. It may still be syncing. Nothing was changed. Try again in a moment.`);
  }
}
// 목록·검색처럼 읽기만 하는 곳: 못 읽은 파일 하나 때문에 전체가 멈추지 않게 건너뛴다.
async function readJsonLoose<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}
// 임시 파일에 쓴 뒤 교체한다(쓰는 도중 꺼져도 원래 파일이 깨지지 않는다).
const writeJson = writeJsonAtomic;

// ---------- 입력 검증 (경로 조작 방지) ----------
const okDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const okSlug = (s: string) =>
  s.length > 0 && s.length <= 80 && !/[\\/:*?"<>|\x00-\x1f]/.test(s) && !s.startsWith('.') && !s.endsWith('.') && s.trim() === s;

const app = express();
// 이 PC의 이 앱 화면에서 온 요청만 받는다. 다른 웹페이지가 브라우저를 통해 localhost 로 요청하는 것(DNS rebinding, CSRF)을 막는다.
app.use((req, res, next) => {
  const host = String(req.headers.host || '');
  const origin = req.headers.origin;
  if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host) || (origin && origin !== `http://${host}`)) return res.status(403).json({ error: 'Forbidden' });
  next();
});
app.use(express.json({ limit: '20mb' }));

type Handler = (req: express.Request, res: express.Response) => Promise<unknown>;
const h = (fn: Handler) => (req: express.Request, res: express.Response, next: express.NextFunction) =>
  fn(req, res).catch(next);

app.param('id', (_req, res, next, v) => (okId(v) ? next() : res.status(400).json({ error: 'Invalid paper ID' })));
app.param('date', (_req, res, next, v) => (okDate(v) ? next() : res.status(400).json({ error: 'Invalid date' })));
app.param('slug', (_req, res, next, v) => (okSlug(v) ? next() : res.status(400).json({ error: 'Invalid topic name' })));

// ---------- 설정 API ----------
function driveRoots(): string[] {
  const found: string[] = [];
  const candidates: string[] = [];
  if (process.platform === 'win32') {
    for (const L of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
      candidates.push(`${L}:\\내 드라이브`, `${L}:\\My Drive`);
    }
  }
  for (const n of ['Google Drive', '내 드라이브', 'My Drive', path.join('Google Drive', '내 드라이브'), path.join('Google Drive', 'My Drive')]) {
    candidates.push(path.join(os.homedir(), n));
  }
  for (const c of candidates) {
    try {
      if (existsSync(c)) found.push(c);
    } catch {
      /* 접근 불가 드라이브 무시 */
    }
  }
  return found;
}
function driveSuggestions(): string[] {
  return driveRoots().map((r) => path.join(r, 'ResearchWorkspace'));
}
// 화면에는 API 키 자체를 절대 보내지 않고, 저장 여부만 알린다.
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
function publicConfig() {
  const dataLower = config.dataDir.toLowerCase();
  return {
    dataDir: config.dataDir,
    translateTo: config.translateTo,
    translateClaudeModel: config.translateClaudeModel || claude.DEFAULT_TRANSLATE_MODEL,
    translateOpenaiModel: config.translateOpenaiModel || '',
    hasAnthropicKey: !!config.anthropicKey,
    hasOpenaiKey: !!config.openaiKey,
    locked: !!DATA_OVERRIDE,
    inDrive: driveRoots().some((r) => dataLower.startsWith(r.toLowerCase())),
    suggestions: driveSuggestions(),
    defaultDir: DEFAULT_DATA,
    // Claude 앱에 등록할 MCP 서버 실행 정보 (이 PC 의 실제 경로).
    // 설치한 프로그램에서는 프로그램 자신을 Node 로 돌려 묶음 파일(build/mcp.mjs)을 실행한다.
    mcp: process.versions.electron
      ? { command: process.execPath, args: [path.join(ROOT, 'build', 'mcp.mjs')], env: { ELECTRON_RUN_AS_NODE: '1' } }
      : existsSync(path.join(ROOT, 'server', 'mcp.ts'))
        ? { command: process.execPath, args: [path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(ROOT, 'server', 'mcp.ts')] }
        : { command: process.execPath, args: [path.join(ROOT, 'build', 'mcp.mjs')] },
  };
}

app.get('/api/config', h(async (_req, res) => {
  res.json(publicConfig());
}));

app.put('/api/config', h(async (req, res) => {
  const { dataDir, translateTo, copy } = req.body || {};
  const b = req.body || {};
  for (const k of ['anthropicKey', 'openaiKey', 'translateClaudeModel', 'translateOpenaiModel'] as const) {
    if (typeof b[k] === 'string') {
      const v = b[k].trim().slice(0, 300);
      if (v) config[k] = v;
      else delete config[k];
    }
  }
  if (typeof translateTo === 'string' && /^[a-zA-Z-]{2,7}$/.test(translateTo)) config.translateTo = translateTo;
  if (typeof dataDir === 'string' && dataDir.trim() && !DATA_OVERRIDE) {
    const target = dataDir.trim();
    if (!path.isAbsolute(target)) return res.status(400).json({ error: 'Enter a full path, e.g. G:\\My Drive\\ResearchWorkspace' });
    try {
      await fs.mkdir(target, { recursive: true });
    } catch (e) {
      return res.status(400).json({ error: `Couldn’t create the folder: ${(e as Error).message}` });
    }
    const from = config.dataDir;
    const to = path.resolve(target);
    if (copy && from !== to && existsSync(from)) {
      // 기존 연구 폴더 내용을 새 폴더로 복사한다. 새 폴더에 이미 있는 파일은 덮어쓰지 않는다.
      try {
        await fs.cp(from, to, { recursive: true, force: false, errorOnExist: false });
      } catch (e) {
        return res.status(500).json({ error: `Couldn’t copy the existing contents: ${(e as Error).message}` });
      }
    }
    config.dataDir = to;
    await ensureDirs();
  }
  await saveConfig();
  res.json(publicConfig());
}));

// ---------- 논문 ----------
type Paper = {
  id: string; title: string; authors: string; year: string; category: string;
  tags: string[]; status: string; addedAt: string; source?: string; folder?: string; abstract?: string;
};
// 폴더 이름 목록은 연구 폴더의 folders.json 에 둔다(빈 폴더도 유지). 논문은 folder 칸에 폴더 이름을 적는다.
const cleanFolder = (s: unknown) => String(s ?? '').replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 80);
type Folder = { name: string; description: string };
// folders.json: [{ name, description }]. 예전 형식(이름만 있는 배열)도 읽는다.
const toFolders = (raw: unknown): Folder[] =>
  (Array.isArray(raw) ? raw : [])
    .map((x: any) => (typeof x === 'string' ? { name: x, description: '' } : { name: String(x?.name || ''), description: String(x?.description || '') }))
    .filter((x) => x.name);
const cleanDesc = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
const readFolders = async () => toFolders(await readJson<unknown>(dir('folders.json'), []));
async function addFolder(name: string, description = '') {
  const list = await readFolders();
  if (name && !list.some((f) => f.name === name)) await writeJson(dir('folders.json'), [...list, { name, description }]);
}
// 파일을 한꺼번에(나란히) 읽고, 바뀌지 않은 파일은 지난번에 읽은 것을 쓴다.
// 바뀌었는지는 수정 시각과 크기로 본다. 그래서 다른 PC·Claude 가 고친 파일도 다음 조회에 바로 반영된다.
const fileCache = new Map<string, { m: number; s: number; v: unknown }>();
// kind: 같은 파일을 다른 방식으로 풀어 쓰는 곳끼리 섞이지 않게 하는 이름.
async function cachedRead<T>(file: string, parse: (raw: string) => T, kind = ''): Promise<T | null> {
  const key = kind + '|' + file;
  try {
    const st = await fs.stat(file);
    const hit = fileCache.get(key);
    if (hit && hit.m === st.mtimeMs && hit.s === st.size) return hit.v as T;
    const v = parse(await fs.readFile(file, 'utf8'));
    fileCache.set(key, { m: st.mtimeMs, s: st.size, v });
    return v;
  } catch {
    fileCache.delete(key);
    return null;
  }
}
async function allPapers(): Promise<Paper[]> {
  const files = (await fs.readdir(dir('papers'))).filter((f) => f.endsWith('.json') && okId(f.slice(0, -5)));
  const list = await Promise.all(files.map((f) => cachedRead<Paper>(dir('papers', f), JSON.parse, 'paper')));
  // 호출한 쪽이 고쳐 써도 캐시가 바뀌지 않게 복사본을 준다.
  return list.filter((m): m is Paper => !!m && !!m.id).map((m) => ({ ...m, tags: Array.isArray(m.tags) ? [...m.tags] : m.tags }));
}

// 할 일 목록은 연구 폴더의 todos.json 에 둔다: [{ id, text, date('' = 날짜 없음), done, createdAt, doneAt }].
type Todo = { id: string; text: string; date: string; done: boolean; createdAt: string; doneAt?: string };
const okDay = (d: unknown): d is string => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const parseTodos = (raw: string | null): Todo[] => {
  try {
    const v = JSON.parse(raw || '[]');
    return Array.isArray(v) ? v.filter((t) => t && typeof t.id === 'string' && typeof t.text === 'string') : [];
  } catch { return []; }
};
// 읽고-고치고-쓰는 사이에 다른 PC 나 Assistant 가 바꾼 내용을 덮어쓰지 않도록 updateText 로 고친다.
const changeTodos = async (make: (list: Todo[]) => Todo[] | null) => {
  let out: Todo[] = [];
  await updateText(dir('todos.json'), (cur) => {
    const list = parseTodos(cur);
    const next = make(list);
    out = next || list;
    return next ? JSON.stringify(next, null, 2) : null;
  });
  return out;
};
app.get('/api/todos', h(async (_req, res) => {
  res.json(parseTodos(await readText(dir('todos.json'))));
}));
app.post('/api/todos', h(async (req, res) => {
  const text = String(req.body?.text || '').trim().slice(0, 500);
  if (!text) return res.status(400).json({ error: 'Enter what needs to be done.' });
  const date = okDay(req.body?.date) ? req.body.date : '';
  const id = okId(String(req.body?.id || '')) ? String(req.body.id) : newId();
  res.json(await changeTodos((list) => (list.some((t) => t.id === id) ? null : [...list, { id, text, date, done: !!req.body?.done, createdAt: new Date().toISOString() }])));
}));
app.patch('/api/todos/:id', h(async (req, res) => {
  const b = req.body || {};
  res.json(await changeTodos((list) => {
    const t = list.find((x) => x.id === req.params.id);
    if (!t) return null;
    if (typeof b.text === 'string' && b.text.trim()) t.text = b.text.trim().slice(0, 500);
    if (b.date === '' || okDay(b.date)) t.date = b.date;
    if (typeof b.done === 'boolean' && b.done !== t.done) {
      t.done = b.done;
      if (b.done) t.doneAt = new Date().toISOString(); else delete t.doneAt;
    }
    return list;
  }));
}));
app.delete('/api/todos/:id', h(async (req, res) => {
  res.json(await changeTodos((list) => (list.some((t) => t.id === req.params.id) ? list.filter((t) => t.id !== req.params.id) : null)));
}));

app.get('/api/folders', h(async (_req, res) => {
  // 다른 PC 나 Claude 가 논문에만 적어 둔 폴더 이름도 목록에 포함한다.
  const list = await readFolders();
  for (const p of await allPapers()) {
    if (p.folder && !list.some((f) => f.name === p.folder)) list.push({ name: p.folder, description: '' });
  }
  res.json(list);
}));
app.post('/api/folders', h(async (req, res) => {
  const name = cleanFolder(req.body?.name);
  if (!name) return res.status(400).json({ error: 'Enter a folder name.' });
  await addFolder(name, cleanDesc(req.body?.description));
  res.json({ ok: true });
}));
app.patch('/api/folders', h(async (req, res) => {
  const from = cleanFolder(req.body?.from);
  const to = cleanFolder(req.body?.to) || from;
  if (!from) return res.status(400).json({ error: 'Enter a folder name.' });
  // 이름 바꾸기와 설명 고치기를 함께 처리한다. 같은 이름의 폴더가 이미 있으면 합친다.
  const list = await readFolders();
  const old = list.find((f) => f.name === from) || { name: from, description: '' };
  const existing = from !== to ? list.find((f) => f.name === to) : undefined;
  const description = typeof req.body?.description === 'string' ? cleanDesc(req.body.description) : old.description || existing?.description || '';
  const next = list.filter((f) => f.name !== from && f.name !== to);
  const at = Math.max(0, list.findIndex((f) => f.name === from));
  next.splice(Math.min(at, next.length), 0, { name: to, description });
  await writeJson(dir('folders.json'), next);
  if (from !== to) for (const p of await allPapers()) {
    if (p.folder === from) await writeJson(dir('papers', `${p.id}.json`), { ...p, folder: to });
  }
  res.json({ ok: true });
}));
// 폴더를 지워도 논문은 지우지 않고 폴더 밖으로 꺼낸다.
app.delete('/api/folders', h(async (req, res) => {
  const name = cleanFolder(req.body?.name);
  await writeJson(dir('folders.json'), (await readFolders()).filter((f) => f.name !== name));
  for (const p of await allPapers()) {
    if (p.folder === name) await writeJson(dir('papers', `${p.id}.json`), { ...p, folder: '' });
  }
  res.json({ ok: true });
}));

const newId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

async function createPaper(buf: Buffer, meta: Partial<Paper>): Promise<Paper> {
  const id = newId();
  const paper: Paper = {
    id,
    title: String(meta.title || '제목 없음').slice(0, 500),
    authors: String(meta.authors || '').slice(0, 500),
    year: String(meta.year || '').slice(0, 10),
    category: String(meta.category || '').slice(0, 80),
    tags: Array.isArray(meta.tags) ? meta.tags.map(String).slice(0, 30) : [],
    status: 'unread',
    addedAt: new Date().toISOString(),
    source: meta.source ? String(meta.source).slice(0, 500) : undefined,
    folder: cleanFolder(meta.folder),
    abstract: meta.abstract ? String(meta.abstract).replace(/\s+/g, ' ').trim().slice(0, 5000) : undefined,
  };
  if (paper.folder) await addFolder(paper.folder);
  await writeAtomic(dir('papers', `${id}.pdf`), buf);
  await writeJson(dir('papers', `${id}.json`), paper);
  return paper;
}

app.get('/api/papers', h(async (_req, res) => {
  const list = await allPapers();
  list.sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));
  res.json(list);
}));

app.post('/api/papers', express.raw({ type: 'application/pdf', limit: '300mb' }), h(async (req, res) => {
  const buf = req.body as Buffer;
  if (!Buffer.isBuffer(buf) || buf.subarray(0, 5).toString() !== '%PDF-') {
    return res.status(400).json({ error: 'This isn’t a PDF file.' });
  }
  let meta: Partial<Paper> = {};
  try {
    meta = JSON.parse(String(req.query.meta || '{}'));
  } catch {
    /* 메타 없음 */
  }
  res.json(await createPaper(buf, meta));
}));

app.post('/api/papers/arxiv', h(async (req, res) => {
  const m = /(\d{4}\.\d{4,5})(v\d+)?/.exec(String(req.body?.url || ''));
  if (!m) return res.status(400).json({ error: 'No arXiv URL or ID found. Example: 2301.12345' });
  const aid = m[1] + (m[2] || '');
  const meta: Partial<Paper> = { title: `arXiv ${aid}`, source: `https://arxiv.org/abs/${aid}`, category: req.body?.category, folder: req.body?.folder };
  try {
    const xml = await (await fetch(`https://export.arxiv.org/api/query?id_list=${aid}`)).text();
    const entry = /<entry>([\s\S]*?)<\/entry>/.exec(xml)?.[1] || '';
    const title = /<title>([\s\S]*?)<\/title>/.exec(entry)?.[1];
    if (title) meta.title = title.replace(/\s+/g, ' ').trim();
    meta.authors = [...entry.matchAll(/<name>([\s\S]*?)<\/name>/g)].map((x) => x[1].trim()).join(', ');
    meta.year = /<published>(\d{4})/.exec(entry)?.[1] || '';
    meta.abstract = /<summary>([\s\S]*?)<\/summary>/.exec(entry)?.[1] || '';
  } catch {
    /* 메타데이터 없이 진행 */
  }
  const r = await fetch(`https://arxiv.org/pdf/${aid}`);
  if (!r.ok) return res.status(502).json({ error: `Couldn’t download the PDF from arXiv (${r.status}).` });
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.subarray(0, 5).toString() !== '%PDF-') return res.status(502).json({ error: 'The arXiv response wasn’t a PDF.' });
  res.json(await createPaper(buf, meta));
}));

app.get('/api/papers/:id/file', h(async (req, res) => {
  const file = dir('papers', `${req.params.id}.pdf`);
  if (!existsSync(file)) return res.status(404).json({ error: 'PDF file not found. Check that sync has finished.' });
  res.type('application/pdf').sendFile(file);
}));

app.get('/api/papers/:id', h(async (req, res) => {
  const p = await readJson<Paper | null>(dir('papers', `${req.params.id}.json`), null);
  if (!p) return res.status(404).json({ error: 'Paper not found.' });
  res.json(p);
}));

app.patch('/api/papers/:id', h(async (req, res) => {
  const file = dir('papers', `${req.params.id}.json`);
  const p = await readJson<Paper | null>(file, null);
  if (!p) return res.status(404).json({ error: 'Paper not found.' });
  const b = req.body || {};
  for (const k of ['title', 'authors', 'year', 'category', 'status'] as const) {
    if (typeof b[k] === 'string') p[k] = b[k].slice(0, 500);
  }
  if (typeof b.folder === 'string') {
    p.folder = cleanFolder(b.folder);
    if (p.folder) await addFolder(p.folder);
  }
  if (Array.isArray(b.tags)) p.tags = b.tags.map((t: unknown) => String(t).trim()).filter(Boolean).slice(0, 30);
  await writeJson(file, p);
  res.json(p);
}));

// 삭제는 영구 삭제가 아니라 연구 폴더의 .trash 로 옮긴다.
app.delete('/api/papers/:id', h(async (req, res) => {
  const id = req.params.id;
  await fs.mkdir(dir('.trash'), { recursive: true });
  for (const [from, name] of [
    [dir('papers', `${id}.pdf`), `${id}.pdf`],
    [dir('papers', `${id}.json`), `${id}.json`],
    [dir('annotations', `${id}.json`), `${id}.annotations.json`],
  ]) {
    if (existsSync(from)) await fs.rename(from, dir('.trash', name));
  }
  res.json({ ok: true });
}));

// ---------- 하이라이트·메모 (논문별 파일) ----------
app.get('/api/annotations/:id', h(async (req, res) => {
  res.json(await readJson(dir('annotations', `${req.params.id}.json`), []));
}));
app.put('/api/annotations/:id', h(async (req, res) => {
  if (!Array.isArray(req.body)) return res.status(400).json({ error: 'Invalid format' });
  const file = dir('annotations', `${req.params.id}.json`);
  // 하이라이트 수가 줄어드는 저장이면 직전 파일을 .trash 에 남긴다(논문마다 최근 5개). 잘못 줄어든 경우 되찾을 수 있다.
  const prev = await readText(file);
  if (prev !== null) {
    let count = -1;
    try { const a = JSON.parse(prev); if (Array.isArray(a)) count = a.length; } catch { count = Infinity; }
    if (count > req.body.length) {
      await keepInTrash(config.dataDir, `${req.params.id}.annotations.${Date.now().toString(36)}.json`, prev);
      const olds = (await fs.readdir(dir('.trash'))).filter((f) => f.startsWith(`${req.params.id}.annotations.`) && f.split('.').length === 4).sort();
      for (const f of olds.slice(0, -5)) await fs.unlink(dir('.trash', f)).catch(() => {});
    }
  }
  await writeJson(file, req.body);
  res.json({ ok: true });
}));

// ---------- 연구 노트 ----------
const TOPIC_COLORS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#f97316'];
const topicName = async (slug: string) =>
  (await readJsonLoose<{ name?: string }>(dir('notes', slug, '_topic.json'), {})).name || slug;

app.get('/api/topics', h(async (_req, res) => {
  const dirs = (await fs.readdir(dir('notes'), { withFileTypes: true })).filter((d) => d.isDirectory() && okSlug(d.name));
  // 주제와 노트를 나란히 확인하고, 날짜별 태그는 바뀌지 않은 노트면 지난번에 읽은 것을 쓴다.
  // (실측: 하나씩 읽기 0.35초 → 나란히 읽기 0.10초 → 바뀐 것만 읽기 0.04초)
  const out = await Promise.all(dirs.map(async (d) => {
    const [meta, names] = await Promise.all([
      readJsonLoose<{ name?: string; color?: string; createdAt?: string }>(dir('notes', d.name, '_topic.json'), {}),
      fs.readdir(dir('notes', d.name)),
    ]);
    const dates = names
      .filter((f) => f.endsWith('.md') && okDate(f.slice(0, -3)))
      .map((f) => f.slice(0, -3))
      .sort()
      .reverse();
    const tags: Record<string, string[]> = {};
    const each = await Promise.all(dates.map((dt) => cachedRead(dir('notes', d.name, `${dt}.md`), (raw) => parseNote(raw).tags || [], 'tags')));
    dates.forEach((dt, i) => { if (each[i]?.length) tags[dt] = each[i]!; });
    return { slug: d.name, name: meta.name || d.name, color: meta.color || TOPIC_COLORS[0], createdAt: meta.createdAt || '', dates, tags };
  }));
  out.sort((a, b) => (b.dates[0] || b.createdAt.slice(0, 10)).localeCompare(a.dates[0] || a.createdAt.slice(0, 10)));
  res.json(out);
}));

app.post('/api/topics', h(async (req, res) => {
  const name = String(req.body?.name || '').trim().slice(0, 80);
  const slug = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').replace(/^\.+|\.+$/g, '').trim();
  if (!okSlug(slug)) return res.status(400).json({ error: 'Enter a topic name.' });
  if (existsSync(dir('notes', slug))) return res.status(409).json({ error: 'A topic with this name already exists.' });
  const count = (await fs.readdir(dir('notes'))).length;
  await fs.mkdir(dir('notes', slug), { recursive: true });
  const meta = { name, color: TOPIC_COLORS[count % TOPIC_COLORS.length], createdAt: new Date().toISOString() };
  await writeJson(dir('notes', slug, '_topic.json'), meta);
  res.json({ slug, ...meta, dates: [] });
}));

// 노트 이미지: notes/<주제>/img/<파일>. 노트에서는 ![설명](img/<파일>) 로 적는다.
const IMG_TYPES: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
const okImg = (s: string) => /^[A-Za-z0-9._-]{1,80}\.(png|jpg|jpeg|gif|webp)$/.test(s) && !s.includes('..');
app.post('/api/note-img/:slug', express.raw({ type: Object.keys(IMG_TYPES), limit: '30mb' }), h(async (req, res) => {
  const ext = IMG_TYPES[String(req.headers['content-type'] || '').split(';')[0]];
  const buf = req.body as Buffer;
  if (!okSlug(req.params.slug) || !existsSync(dir('notes', req.params.slug))) return res.status(404).json({ error: 'Topic not found.' });
  if (!ext || !Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'Only PNG, JPG, GIF, and WebP images are supported.' });
  const name = `${new Date().toISOString().slice(0, 10)}-${newId().slice(-6)}.${ext}`;
  await fs.mkdir(dir('notes', req.params.slug, 'img'), { recursive: true });
  await fs.writeFile(dir('notes', req.params.slug, 'img', name), buf);
  res.json({ name, markdown: `![](img/${name})` });
}));
app.get('/api/note-img/:slug/:name', h(async (req, res) => {
  const file = dir('notes', req.params.slug, 'img', req.params.name);
  if (!okSlug(req.params.slug) || !okImg(req.params.name) || !existsSync(file)) return res.status(404).end();
  res.sendFile(file);
}));

// 노트 첨부 파일(발표 자료 등): notes/<주제>/files/<파일>. 노트에서는 [이름](files/<파일>) 로 적는다.
const cleanFileName = (s: string) => s.normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f%#]/g, '_').replace(/\s+/g, '_').replace(/^\.+/, '').slice(-120);
app.post('/api/note-file/:slug', express.raw({ type: () => true, limit: '200mb' }), h(async (req, res) => {
  const buf = req.body as Buffer;
  const name = cleanFileName(String(req.query.name || ''));
  if (!okSlug(req.params.slug) || !existsSync(dir('notes', req.params.slug))) return res.status(404).json({ error: 'Topic not found.' });
  if (!name || !Buffer.isBuffer(buf) || !buf.length) return res.status(400).json({ error: 'The file is empty or has no name.' });
  await fs.mkdir(dir('notes', req.params.slug, 'files'), { recursive: true });
  let final = name;
  for (let i = 2; existsSync(dir('notes', req.params.slug, 'files', final)); i++) final = name.replace(/(\.[^.]*)?$/, `-${i}$1`);
  await fs.writeFile(dir('notes', req.params.slug, 'files', final), buf);
  res.json({ name: final, markdown: `[📎 ${String(req.query.name || final).replace(/[\[\]]/g, '')}](files/${encodeURIComponent(final)})` });
}));
app.get('/api/note-file/:slug/:name', h(async (req, res) => {
  const name = req.params.name;
  const file = dir('notes', req.params.slug, 'files', name);
  if (!okSlug(req.params.slug) || name !== cleanFileName(name) || !existsSync(file)) return res.status(404).end();
  res.download(file, name);
}));

app.get('/api/notes/:slug/:date', h(async (req, res) => {
  const file = dir('notes', req.params.slug, `${req.params.date}.md`);
  if (!existsSync(file)) return res.json({ exists: false, content: '', papers: [], rev: null });
  const raw = await fs.readFile(file, 'utf8');
  res.json({ exists: true, ...parseNote(raw), rev: revOf(raw) });
}));

app.put('/api/notes/:slug/:date', h(async (req, res) => {
  const { slug, date } = req.params;
  if (!existsSync(dir('notes', slug))) return res.status(404).json({ error: 'Topic not found.' });
  const note: Note = {
    content: String(req.body?.content ?? ''),
    papers: Array.isArray(req.body?.papers) ? req.body.papers.filter((x: unknown) => typeof x === 'string' && okId(x)) : [],
    tags: cleanTags(req.body?.tags),
  };
  // 태그를 보내지 않은 저장(다른 화면·도구)은 기존 태그를 지킨다.
  const file = dir('notes', slug, `${date}.md`);
  // 느린 일(주제 이름 읽기)을 먼저 하고, 파일을 읽은 뒤에는 곧바로 확인하고 쓴다.
  const name = await topicName(slug);
  const conflict = () => res.status(409).json({ error: 'This note was changed somewhere else after you opened it.', conflict: true });
  await locked(file, async () => {
  const current = await readText(file);
  if (!Array.isArray(req.body?.tags) && current !== null) note.tags = parseNote(current).tags;
  const next = serializeNote(name, date, note);
  // base: 화면이 불러왔을 때의 지문(없던 노트면 null). 그 뒤 다른 PC나 Claude 가 파일을 바꿨으면 덮어쓰지 않는다.
  const base = req.body?.base;
  if (base !== undefined && current !== next && (current === null ? null : revOf(current)) !== base) return conflict();
  if (current !== next) {
    // keepOther: 충돌에서 "내 것 유지"를 골랐을 때. 덮어쓰이는 쪽을 .trash 에 남기고, 남기지 못하면 덮어쓰지 않는다.
    if (req.body?.keepOther && current !== null) await keepInTrash(config.dataDir, `note-${slug}-${date}-${Date.now().toString(36)}.other.md`, current);
    try {
      await writeAtomic(file, next, { expect: current });
    } catch (e) {
      // 확인과 쓰기 사이에 또 바뀌었다.
      if (e instanceof ChangedError) return conflict();
      throw e;
    }
  }
  res.json({ ok: true, rev: revOf(next) });
  });
}));

// 충돌에서 "다른 버전 불러오기"를 골랐을 때: 화면에 있던 내 내용을 .trash 에 남긴다.
app.post('/api/notes/:slug/:date/discarded', h(async (req, res) => {
  const { slug, date } = req.params;
  const content = String(req.body?.content ?? '');
  if (content.trim()) await keepInTrash(config.dataDir, `note-${slug}-${date}-${Date.now().toString(36)}.mine.md`, content);
  res.json({ ok: true });
}));

// 노트 삭제: 영구 삭제가 아니라 연구 폴더의 .trash 로 옮긴다(캔버스 포함).
app.delete('/api/notes/:slug/:date', h(async (req, res) => {
  const { slug, date } = req.params;
  await fs.mkdir(dir('.trash'), { recursive: true });
  const stamp = Date.now().toString(36);
  let moved = 0;
  for (const ext of ['md', 'board.json']) {
    const from = dir('notes', slug, `${date}.${ext}`);
    if (existsSync(from)) { await fs.rename(from, dir('.trash', `note-${slug}-${date}-${stamp}.${ext}`)); moved++; }
  }
  res.json({ ok: true, moved });
}));

// 캔버스(자유 배치·필기): notes/<주제>/<날짜>.board.json
app.get('/api/board/:slug/:date', h(async (req, res) => {
  const { slug, date } = req.params;
  if (!okSlug(slug) || !okDate(date)) return res.status(404).end();
  const file = dir('notes', slug, `${date}.board.json`);
  res.json(existsSync(file) ? { exists: true, ...(await readJson(file, { items: [] })) } : { exists: false, items: [] });
}));
app.put('/api/board/:slug/:date', h(async (req, res) => {
  const { slug, date } = req.params;
  if (!okSlug(slug) || !okDate(date) || !existsSync(dir('notes', slug))) return res.status(404).json({ error: 'Topic not found.' });
  if (!Array.isArray(req.body?.items)) return res.status(400).json({ error: 'Invalid format' });
  // 넘치는 항목을 말없이 잘라 저장하지 않는다.
  if (req.body.items.length > 5000) return res.status(413).json({ error: 'This canvas has more than 5,000 items, so it wasn’t saved. Remove some items or continue on another date.' });
  await writeJson(dir('notes', slug, `${date}.board.json`), { items: req.body.items });
  res.json({ ok: true });
}));

// 리더에서 "노트에 인용" 할 때: 해당 날짜 기록 끝에 덧붙인다.
app.post('/api/notes/:slug/:date/append', h(async (req, res) => {
  const { slug, date } = req.params;
  if (!existsSync(dir('notes', slug))) return res.status(404).json({ error: 'Topic not found.' });
  const file = dir('notes', slug, `${date}.md`);
  const name = await topicName(slug);
  const pid = req.body?.paperId;
  await updateText(file, (cur) => {
    const note: Note = cur !== null ? parseNote(cur) : { content: '', papers: [], tags: [] };
    note.content = (note.content.trimEnd() + '\n\n' + String(req.body?.text || '').trim() + '\n').trimStart();
    if (typeof pid === 'string' && okId(pid) && !note.papers.includes(pid)) note.papers.push(pid);
    return serializeNote(name, date, note);
  });
  res.json({ ok: true });
}));

// 이 논문을 연결하거나 언급한 노트
app.get('/api/papers/:id/backlinks', h(async (req, res) => {
  const id = req.params.id;
  const out = [];
  for (const d of await fs.readdir(dir('notes'), { withFileTypes: true })) {
    if (!d.isDirectory() || !okSlug(d.name)) continue;
    const name = await topicName(d.name);
    for (const f of await fs.readdir(dir('notes', d.name))) {
      if (!f.endsWith('.md') || !okDate(f.slice(0, -3))) continue;
      const raw = await fs.readFile(dir('notes', d.name, f), 'utf8');
      if (raw.includes(id)) out.push({ slug: d.name, name, date: f.slice(0, -3) });
    }
  }
  out.sort((a, b) => b.date.localeCompare(a.date));
  res.json(out);
}));

// ---------- 통합 검색: 논문, 하이라이트·메모, 연구 노트, 챗봇 대화 ----------
app.get('/api/search', h(async (req, res) => {
  const words = String(req.query.q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!words.length) return res.json([]);
  const match = (s: string) => {
    const low = s.toLowerCase();
    return words.every((w) => low.includes(w));
  };
  // 첫 검색어 주변을 잘라 보여준다.
  const snip = (s: string) => {
    const flat = s.replace(/\s+/g, ' ').trim();
    const at = Math.max(0, flat.toLowerCase().indexOf(words[0]));
    const from = Math.max(0, at - 60);
    return (from ? '…' : '') + flat.slice(from, from + 220) + (flat.length > from + 220 ? '…' : '');
  };
  const out: { type: string; title: string; sub?: string; snippet?: string; href: string; key: string }[] = [];
  const papers = await allPapers();
  // 논문마다 딸린 파일(하이라이트·요약·대화)과 노트를 나란히 확인하고, 바뀌지 않은 파일은 지난번에 읽은 것을 쓴다.
  const extras = await Promise.all(papers.map((p) => Promise.all([
    cachedRead<any[]>(dir('annotations', `${p.id}.json`), JSON.parse, 'json'),
    cachedRead<{ content?: string }>(dir('summaries', `${p.id}.json`), JSON.parse, 'json'),
    cachedRead<any[]>(dir('chats', `${p.id}.json`), JSON.parse, 'json'),
  ])));
  for (const [i, p] of papers.entries()) {
    const hay = [p.title, p.authors, p.year, p.category, p.folder || '', ...(p.tags || [])].join(' ');
    if (match(hay)) {
      out.push({ type: 'paper', title: p.title, sub: [p.authors, p.year, p.folder, p.category].filter(Boolean).join(' · ').slice(0, 160), href: `#/paper/${p.id}`, key: p.addedAt || '' });
    }
    const [hls, sumRaw, chat] = extras[i];
    const sum = sumRaw || {};
    for (const hl of Array.isArray(hls) ? hls : []) {
      const body = [hl.text, hl.note, hl.translation].filter(Boolean).join(' — ');
      if (match(body)) out.push({ type: 'highlight', title: p.title, sub: `p. ${hl.page}`, snippet: snip(body), href: `#/paper/${p.id}?hl=${hl.id}`, key: hl.createdAt || '' });
    }
    if (typeof sum.content === 'string' && match(sum.content)) out.push({ type: 'summary', title: p.title, sub: 'AI summary', snippet: snip(sum.content), href: `#/paper/${p.id}`, key: p.addedAt || '' });
    for (const msg of Array.isArray(chat) ? chat : []) {
      if (typeof msg?.content === 'string' && match(msg.content)) {
        out.push({ type: 'chat', title: p.title, sub: msg.role === 'user' ? 'Question' : 'Answer', snippet: snip(msg.content), href: `#/paper/${p.id}`, key: '' });
      }
    }
  }
  for (const d of await fs.readdir(dir('notes'), { withFileTypes: true })) {
    if (!d.isDirectory() || !okSlug(d.name)) continue;
    const name = await topicName(d.name);
    const files = (await fs.readdir(dir('notes', d.name))).filter((f) => f.endsWith('.md') && okDate(f.slice(0, -3)));
    const bodies = await Promise.all(files.map((f) => cachedRead(dir('notes', d.name, f), (raw) => parseNote(raw).content, 'content')));
    for (const [k, f] of files.entries()) {
      const content = bodies[k];
      if (content === null) continue;
      if (match(name + ' ' + content)) {
        out.push({ type: 'note', title: name, sub: f.slice(0, -3), snippet: snip(content), href: `#/notes/${encodeURIComponent(d.name)}/${f.slice(0, -3)}`, key: f.slice(0, -3) });
      }
    }
  }
  out.sort((a, b) => b.key.localeCompare(a.key));
  res.json(out.slice(0, 200).map(({ key, ...r }) => r));
}));

// ---------- 앱 안의 AI: 모델 목록, 논문 챗봇, 대화 기록 ----------
const LANG_NAMES: Record<string, string> = { ko: 'Korean', en: 'English', ja: 'Japanese', 'zh-CN': 'Simplified Chinese' };

// 사용량: 구독 한도(답변과 함께 받은 마지막 값)와 API 키의 마지막 답변 토큰 수.
app.get('/api/ai/usage', h(async (_req, res) => {
  res.json(usage.snapshot());
}));

app.get('/api/ai/models', h(async (_req, res) => {
  const out = { subscription: [] as string[], subscriptionStatus: '', claude: [] as string[], openai: [] as string[], claudeError: '', openaiError: '' };
  await Promise.all([
    cc.status().then((s) => {
      out.subscriptionStatus = s.message;
      if (s.loggedIn) out.subscription = cc.MODELS;
    }),
    claude.listModels(config.anthropicKey).then((m) => (out.claude = m), (e) => (out.claudeError = claude.describeError(e))),
    gpt.listModels(config.openaiKey).then((m) => (out.openai = m), (e) => (out.openaiError = gpt.describeError(e))),
  ]);
  res.json(out);
}));

// 논문 요약: summaries/<id>.json
app.get('/api/summaries/:id', h(async (req, res) => {
  if (!okId(req.params.id)) return res.status(404).end();
  res.json(await readJson(dir('summaries', `${req.params.id}.json`), { content: '', model: '', at: '' }));
}));
app.put('/api/summaries/:id', h(async (req, res) => {
  if (!okId(req.params.id) || !existsSync(dir('papers', `${req.params.id}.json`))) return res.status(404).json({ error: 'Paper not found.' });
  await fs.mkdir(dir('summaries'), { recursive: true });
  const data = { content: String(req.body?.content || '').slice(0, 60000), model: String(req.body?.model || '').slice(0, 80), at: new Date().toISOString() };
  await writeJson(dir('summaries', `${req.params.id}.json`), data);
  res.json(data);
}));

app.get('/api/chats/:id', h(async (req, res) => {
  res.json(await readJson(dir('chats', `${req.params.id}.json`), []));
}));
app.put('/api/chats/:id', h(async (req, res) => {
  if (!Array.isArray(req.body)) return res.status(400).json({ error: 'Invalid format' });
  await writeJson(dir('chats', `${req.params.id}.json`), req.body);
  res.json({ ok: true });
}));

// ---------- 어시스턴트: 앱 전체를 대상으로 일하는 대화 (Claude 구독 + 이 앱의 MCP 도구) ----------
// 대화 여러 개를 한 파일에 둔다: chats/_assistant.json = { convos: [{ id, title, at, messages }] }
app.get('/api/assistant/history', h(async (_req, res) => {
  const raw = await readJson<any>(dir('chats', '_assistant.json'), { convos: [] });
  // 예전 형식(메시지 배열 하나)은 대화 하나로 옮긴다.
  if (Array.isArray(raw)) return res.json(raw.length ? [{ id: 'c0', title: String(raw[0]?.content || 'Conversation').slice(0, 60), at: raw[raw.length - 1]?.at || '', messages: raw }] : []);
  res.json(Array.isArray(raw?.convos) ? raw.convos : []);
}));
app.put('/api/assistant/history', h(async (req, res) => {
  if (!Array.isArray(req.body)) return res.status(400).json({ error: 'Invalid format' });
  const all = req.body
    .filter((c: any) => c && typeof c.id === 'string' && Array.isArray(c.messages) && c.messages.length);
  // 100개를 넘으면 가장 오래 쓰지 않은 대화부터 뺀다(새 대화나 방금 이어 쓴 대화가 빠지지 않게).
  const keep = new Set([...all].sort((a: any, b: any) => String(b.at || '').localeCompare(String(a.at || ''))).slice(0, 100).map((c: any) => c.id));
  const convos = all
    .filter((c: any) => keep.has(c.id))
    .map((c: any) => ({ id: c.id.slice(0, 40), title: String(c.title || '').slice(0, 80), at: String(c.at || ''), messages: c.messages.slice(-200) }));
  await writeJson(dir('chats', '_assistant.json'), { convos });
  res.json({ ok: true });
}));
// 한 줄에 JSON 하나씩 흘려보낸다: {t:'text'|'tool'|'error', v}.
// 대화 제목: 첫 질문과 답을 보고 하는 일을 짧게 요약한다. 실패하면 빈 값을 돌려 주고 화면은 원래 제목을 둔다.
app.post('/api/assistant/title', h(async (req, res) => {
  const [provider, ...rest] = String(req.body?.model || '').split(':');
  const text = `<request>\n${String(req.body?.question || '').slice(0, 2000)}\n</request>\n<answer>\n${String(req.body?.answer || '').slice(0, 1500)}\n</answer>`;
  let t = '';
  try {
    t = provider === 'openai' ? await gpt.title(config.openaiKey, rest.join(':'), cc.TITLE_SYSTEM, text) : await cc.title(text);
  } catch { /* 제목은 없어도 된다 */ }
  res.json({ title: t.split('\n')[0].replace(/^["'“‘#\s]+|["'”’.\s]+$/g, '').slice(0, 60) });
}));

app.post('/api/assistant', h(async (req, res) => {
  const [provider, ...rest] = String(req.body?.model || '').split(':');
  const model = rest.join(':');
  const messages = (Array.isArray(req.body?.messages) ? req.body.messages : [])
    .filter((m: any) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m: any) => ({ role: m.role, content: String(m.content).slice(0, 20000) }))
    .slice(-20)
    .map((m: any, i: number, all: any[]) => (i < all.length - 4 && m.content.length > 3000 ? { ...m, content: m.content.slice(0, 3000) + '\n…(earlier answer shortened)' } : m));
  if (messages[0]?.role === 'assistant') messages.shift();
  if (!model || !(provider === 'openai' || (provider === 'cc' && cc.MODELS.includes(model)))) return res.status(400).json({ error: 'Choose a model.' });
  if (!messages.length || messages[messages.length - 1].role !== 'user') return res.status(400).json({ error: 'No message provided.' });
  if (provider === 'cc') {
    const st = await cc.status();
    if (!st.loggedIn) return res.status(400).json({ error: `This model runs on your Claude subscription through Claude Code. ${st.message}` });
  }
  // MCP 서버가 지금 쓰는 연구 폴더를 그대로 보게 한다.
  const base = publicConfig().mcp as cc.McpEntry;
  const mcp = { ...base, args: [...base.args, '--data', config.dataDir] };
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  const send = (t: string, v: string) => res.write(JSON.stringify({ t, v }) + '\n');
  try {
    const gen = provider === 'cc'
      ? cc.assistant(model, messages, mcp, (name) => send('tool', name), ac.signal)
      : gpt.assistant(config.openaiKey, model, cc.assistantSystem(cc.localToday()), messages, mcp, (name) => send('tool', name), ac.signal);
    for await (const chunk of gen) send('text', chunk);
  } catch (e) {
    if (!ac.signal.aborted) send('error', provider === 'cc' ? cc.describeError(e) : gpt.describeError(e));
  }
  res.end();
}));

// 한 번에 보내는 대화 기록의 상한. 20개를 넘으면 10개 단위로 끊어 낸다(매번 한 칸씩 밀리면 캐시가 깨진다).
const CHAT_KEEP = 20;
// 답변을 글자 단위로 흘려보낸다(text/plain 스트림). 시작 전 오류는 JSON 으로, 도중 오류는 본문 끝에 적는다.
app.post('/api/chat/:id', h(async (req, res) => {
  const [provider, ...rest] = String(req.body?.model || '').split(':');
  const model = rest.join(':');
  const messages = (Array.isArray(req.body?.messages) ? req.body.messages : [])
    .filter((m: any) => (m?.role === 'user' || m?.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .map((m: any) => ({ role: m.role, content: String(m.content).slice(0, 12000) }));
  if (messages.length > CHAT_KEEP) messages.splice(0, Math.ceil((messages.length - CHAT_KEEP) / 10) * 10);
  // 잘라 낸 기록이 답변으로 시작하면 한 칸 더 줄여 질문부터 시작하게 한다.
  if (messages[0]?.role === 'assistant') messages.shift();
  if (!model || !['cc', 'claude', 'openai'].includes(provider)) return res.status(400).json({ error: 'Choose a model.' });
  if (!messages.length || messages[messages.length - 1].role !== 'user') return res.status(400).json({ error: 'No question provided.' });
  const meta = await readJson<Paper | null>(dir('papers', `${req.params.id}.json`), null);
  const text = String(req.body?.paperText || '');
  const title = meta?.title || '논문';
  const describe = provider === 'claude' ? claude.describeError : provider === 'cc' ? cc.describeError : gpt.describeError;
  // 화면에서 중지를 누르면 Claude Code 프로세스도 끝낸다.
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });

  let gen: AsyncGenerator<string>;
  if (provider === 'cc') {
    if (!text.trim()) return res.status(400).json({ error: 'Couldn’t extract text from this PDF, so questions aren’t available.' });
    gen = cc.chat(model, { title, text }, messages, ac.signal);
  } else if (provider === 'claude') {
    // Claude 에는 PDF 원본을 보내 그림과 표도 읽게 한다. 너무 크면 추출한 텍스트를 쓴다.
    let pdfBase64: string | undefined;
    const file = dir('papers', `${req.params.id}.pdf`);
    try {
      if ((await fs.stat(file)).size <= 20 * 1024 * 1024) pdfBase64 = (await fs.readFile(file)).toString('base64');
    } catch {
      /* 파일 없음: 텍스트로 진행 */
    }
    if (!pdfBase64 && !text.trim()) return res.status(400).json({ error: 'Couldn’t read the paper.' });
    gen = claude.chat(config.anthropicKey, model, { title, pdfBase64, text }, messages);
  } else {
    if (!text.trim()) return res.status(400).json({ error: 'Couldn’t extract text from this PDF, so it can’t be sent to GPT.' });
    gen = gpt.chat(config.openaiKey, model, { title, text }, messages);
  }

  let started = false;
  try {
    for await (const chunk of gen) {
      if (!started) {
        res.status(200).set({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
        started = true;
      }
      res.write(chunk);
    }
    if (!started) res.status(200).type('text/plain');
    res.end();
  } catch (e) {
    if (!started) return res.status(502).json({ error: describe(e) });
    res.write(`\n\n_(The answer was interrupted by an error: ${describe(e)})_`);
    res.end();
  }
}));

// ---------- AI 카테고리 분류: 논문 하나의 카테고리를 기존 목록에서 고르거나 새로 짓는다 ----------
app.post('/api/papers/:id/categorize', h(async (req, res) => {
  const file = dir('papers', `${req.params.id}.json`);
  if (!okId(req.params.id) || !existsSync(file)) return res.status(404).json({ error: 'Paper not found.' });
  const [provider, ...rest] = String(req.body?.model || '').split(':');
  const model = rest.join(':');
  if (!model || !['cc', 'claude', 'openai'].includes(provider)) return res.status(400).json({ error: 'Choose a model.' });
  const meta = await readJson<any>(file, {});
  // 초록이 없으면 arXiv 에서 받아 저장해 둔다. 그래도 없으면 저장된 AI 요약을 근거로 쓴다.
  const aid = /arxiv\.org\/abs\/(\d{4}\.\d{4,5})/.exec(String(meta.source || ''))?.[1];
  if (!meta.abstract && aid) {
    try {
      const xml = await (await fetch(`https://export.arxiv.org/api/query?id_list=${aid}`, { signal: AbortSignal.timeout(10000) })).text();
      const sum = /<entry>[\s\S]*?<summary>([\s\S]*?)<\/summary>/.exec(xml)?.[1];
      if (sum) meta.abstract = sum.replace(/\s+/g, ' ').trim().slice(0, 5000);
    } catch {
      /* 초록 없이 진행 */
    }
  }
  const saved = meta.abstract ? '' : String((await readJsonLoose<{ content?: string }>(dir('summaries', `${req.params.id}.json`), {})).content || '').slice(0, 4000);
  const others = (await allPapers()).filter((p) => p.id !== meta.id);
  const cats = [...new Set(others.map((p) => p.category).filter(Boolean))].sort();
  // 태그는 이미 쓰는 말을 우선 쓰게 한다(학회·연도 태그는 빼고, 많이 쓰는 순).
  const isVenueTag = (t: string) => /\b(19|20)\d{2}\b/.test(t);
  const tagCount = new Map<string, number>();
  for (const p of others) for (const t of p.tags || []) if (!isVenueTag(t)) tagCount.set(t, (tagCount.get(t) || 0) + 1);
  const knownTags = [...tagCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80).map(([t]) => t);
  // 폴더는 있는 것 중에서만 고른다. Reviews(심사 중인 원고)는 자동 정리 대상에서 뺀다.
  const folderList = (await readFolders()).filter((f) => f.name !== 'Reviews');
  const text = [`제목: ${meta.title}`, `저자: ${meta.authors}`, `연도: ${meta.year}`, meta.venue ? `학회: ${meta.venue}` : '', `태그: ${(meta.tags || []).join(', ')}`, meta.abstract ? `초록: ${String(meta.abstract).slice(0, 4000)}` : '', saved ? `요약: ${saved}` : ''].filter(Boolean).join('\n');
  const prompt = `이 논문을 서재에 정리해 주세요. 카테고리 하나, 태그 몇 개, 폴더 하나를 정합니다.

1. 카테고리: 논문의 종류·접근(예: Scheduling, Measurement Study).
지금 쓰는 카테고리:
${cats.map((c) => '- ' + c).join('\n') || '(없음)'}
맞는 것이 있으면 그 이름을 글자 그대로 고릅니다. 어느 것도 맞지 않을 때만 같은 형식의 짧은 영어 이름(1~3단어)을 새로 짓습니다.

2. 태그: 이 논문의 핵심 주제·기법·대상을 나타내는 말 3~5개. 학회명·연도는 넣지 않습니다.
지금 쓰는 태그: ${knownTags.join(', ') || '(없음)'}
같은 뜻의 태그가 이미 있으면 그 표기를 글자 그대로 씁니다. 없을 때만 같은 형식의 짧은 말(1~3단어)을 새로 씁니다.

3. 폴더: 연구 주제별 묶음. 아래 중 가장 맞는 하나를 글자 그대로 고릅니다. 어느 것도 맞지 않으면 빈 문자열로 둡니다. 새 폴더는 만들지 않습니다.
${folderList.map((f) => `- ${f.name}${f.description ? ': ' + f.description : ''}`).join('\n') || '(폴더 없음)'}

설명 없이 JSON 한 줄만 출력합니다: {"category": "...", "tags": ["...", "..."], "folder": "..."}`;
  const messages = [{ role: 'user' as const, content: prompt }];
  const describe = provider === 'claude' ? claude.describeError : provider === 'cc' ? cc.describeError : gpt.describeError;
  let out = '';
  try {
    const paper = { title: meta.title || '논문', text };
    const gen = provider === 'cc' ? cc.chat(model, paper, messages) : provider === 'claude' ? claude.chat(config.anthropicKey, model, paper, messages) : gpt.chat(config.openaiKey, model, paper, messages);
    for await (const chunk of gen) out += chunk;
  } catch (e) {
    return res.status(502).json({ error: describe(e) });
  }
  let parsed: any = {};
  try {
    parsed = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  } catch { /* 아래에서 걸러진다 */ }
  const line = String(parsed.category || '').replace(/\s+/g, ' ').trim();
  const category = cats.find((c) => c.toLowerCase() === line.toLowerCase()) || line.slice(0, 60);
  const have = new Set((meta.tags || []).map((t: string) => t.toLowerCase()));
  const tags = [...new Set<string>((Array.isArray(parsed.tags) ? parsed.tags : [])
    .map((t: unknown) => String(t).replace(/\s+/g, ' ').trim())
    .filter((t: string) => t && t.length <= 40 && !/[\x00-\x1f]/.test(t) && !isVenueTag(t))
    .map((t: string) => knownTags.find((k) => k.toLowerCase() === t.toLowerCase()) || t))]
    .filter((t) => !have.has(t.toLowerCase())).slice(0, 5);
  const fname = String(parsed.folder || '').trim().toLowerCase();
  const folder = meta.folder === 'Reviews' ? 'Reviews' : folderList.find((f) => f.name.toLowerCase() === fname)?.name || '';
  if (!category || /[\x00-\x1f]/.test(category) || category.split(' ').length > 6) return res.status(502).json({ error: 'The model did not return a category. Try again.' });
  // 제안만 돌려준다. 카테고리를 실제로 바꾸는 것은 화면에서 (필요하면 확인을 받은 뒤) 한다. 받아 둔 초록은 저장한다.
  const previous = String(meta.category || '');
  const onDisk = await readJson<any>(file, {});
  if (meta.abstract && !onDisk.abstract) await writeJson(file, { ...onDisk, abstract: meta.abstract });
  res.json({ category, previous, isNew: !cats.includes(category), tags, folder, previousFolder: String(meta.folder || ''), basis: meta.abstract ? 'abstract' : saved ? 'summary' : 'title' });
}));

// ---------- 연구 그래프: 주제의 노트를 AI가 "생각의 흐름"으로 정리 (notes/<주제>/_graph.json) ----------
// 본줄기(main) 한 줄과 거기서 갈라졌다 끝난 곁가지로 이루어진다.
// 노드 종류: idea(아이디어·시도) finding(관찰·발견) verified(검증됨) rejected(기각·실패) open(미해결 문제) parked(보류)
const G_TYPES = ['idea', 'finding', 'verified', 'rejected', 'open', 'parked'];
const G_VERSION = 3;
const G_PROMPT = `아래는 한 연구 주제의 날짜별 연구 노트입니다. 이 연구의 "사고 과정"을 한 편의 이야기로 읽히는 흐름도로 정리해 주세요. 연구자가 화이트보드에 직접 그린 것처럼, "아이디어"가 본줄기로 곧게 이어지고, 각 아이디어에서 나온 결과가 그 옆에 곁가지로 붙어야 합니다. 본줄기만 따라 읽으면 "무엇을 해 보기로 했고, 그다음엔 무엇을 해 보기로 했는지"가 이어지고, 곁가지를 보면 "그래서 무엇이 나왔는지"가 보입니다.

좋은 예(다른 주제). 본줄기는 아이디어, 대괄호 안은 그 아이디어의 곁가지입니다:
LLM과 전경 앱 동시 실행 [발견: 화면 끊김 / 발견: Prefill 이 주요 원인] → Chunk 크기 축소 [실패: 처리량 감소] → 사용자 입력 시 실행 중지 [발견: 이미 제출된 GPU 작업이 남음] → GPU Queue 분석 [발견: 큐에 쌓인 작업이 지연의 원인] → Queue Budget 도입 [검증: 끊김 감소] → Chunk 와 Queue 공동 제어 → 상황별 적응형 정책 설계 [미해결: 정책 전환 기준]

만드는 순서:
1. 먼저 spine 을 씁니다: 연구의 출발부터 현재까지 연구자가 세운 아이디어(문제 설정, 해 본 시도, 던진 질문, 잡은 방향)를 "→"로 이은 5~10개의 짧은 구절 한 줄. 노트에 연구자가 직접 정리한 흐름이 있으면 그것을 뼈대로 삼습니다. 이 구절 하나가 본줄기 노드 하나(main: true, type: "idea")가 됩니다. 본줄기 노드는 모두 type 이 "idea" 입니다.
2. 각 아이디어에서 나온 것을 그 아이디어의 곁가지(main: false, from: 그 아이디어의 id)로 붙입니다: 관찰·발견(finding), 검증(verified), 기각·실패(rejected), 남은 문제(open), 보류(parked). 한 아이디어에 곁가지는 보통 1~3개이고, 생각이 이어진 순서대로 적습니다. 결과가 아직 없는 아이디어는 곁가지 없이 둡니다.
3. 본줄기에서 갈라져 잠깐 해 봤다가 접은 작은 시도는 곁가지 idea 로 붙이고, 그 결과는 그 곁가지 idea 에 다시 붙입니다(from: 그 곁가지의 id).
전체 노드는 많아도 24개입니다.

노드 종류(type):
- "idea": 연구 아이디어, 해 본 시도, 문제 설정(연구의 출발점도 idea)
- "finding": 관찰과 발견(측정 결과, 원인 파악)
- "verified": 실험으로 확인된 가설·방법
- "rejected": 실험이나 조사로 틀렸거나 막힌 가설·시도
- "open": 지금도 열려 있는 질문. 전체에서 많아야 2개
- "parked": 보류하거나 접어 둔 방향

규칙:
- 시도와 결과는 서로 다른 노드입니다: "무엇을 해 봤다"(본줄기 idea)와 "무엇이 나왔다"(그 곁가지). 결과만 있고 그것을 낳은 아이디어가 없는 노드는 만들지 않습니다.
- 같은 질문·같은 결론을 표현만 바꿔 두 번 만들지 않습니다. 나중 노트가 앞 내용을 다시 정리한 것이면 새 노드를 만들지 말고 앞 노드에 보탭니다. 실험 하나의 여러 관찰은 병렬로 펼치지 말고 생각이 이어진 순서대로 한 줄로 잇습니다.
- title 은 20자 안팎의 구절로, 노트를 안 본 사람도 이해해야 합니다. "무엇을 했다 / 무엇이 나왔다"가 보이게 쓰고, 결과 노드에는 가능하면 수치를 넣습니다(예: "CoT 후 정답→오답 전환 17%"). "~의 한계", "~ 파악", "~ 정리" 같은 소제목은 쓰지 않습니다.
- result: 무엇을 했고 무엇이 나왔는지 1~3문장(수치 포함). thought: 그때 어떻게 해석하고 판단했는지 1~2문장. feedback: 이 지점에서 받은 미팅 피드백(없으면 ""). 미팅 지적은 따로 노드로 만들지 말고 해당 노드의 feedback 에 씁니다.
- quote: 이 노드의 근거가 되는 노트 문장을 원문 그대로 한두 문장(150자 이내). 없으면 "".
- from: 연구의 출발 노드만 "". 본줄기 노드의 from 은 바로 앞 본줄기 노드, 곁가지의 from 은 그것이 나온 아이디어의 id 입니다.
- why: 본줄기 노드에만 씁니다. 앞 아이디어에서 이 아이디어로 "왜 넘어갔는지"를 15자 안팎으로, 대개 앞 아이디어의 결과가 이유입니다(예: "선행연구가 이미 많아서", "신호가 분리되지 않아서", "원인을 찾으려고"). "실험", "조사" 같은 활동 이름은 쓰지 않습니다. 출발 노드와 곁가지는 "".
- phases: 연구를 3~6개의 국면으로 나눈 이름(각 12자 이내). 각 노드의 phase 는 그 배열의 번호(0부터)이고, 본줄기에서는 번호가 뒤로 가지 않습니다.
- 연구 방식·진로 고민은 노드로 만들지 않습니다.
- now: 연구가 지금 어디에 서 있는지 한두 문장. next: 마지막 노트 기준으로 다음에 할 일 2~4개(각 한 줄).
- 수치와 사실은 노트에 적힌 것만 씁니다. 노트에 없는 내용은 쓰지 않습니다. 한국어로 씁니다. 날짜는 그 내용이 처음 나온 노트의 날짜(YYYY-MM-DD)입니다.
- nodes 는 이야기 순서대로 적습니다(본줄기 아이디어, 바로 뒤에 그 곁가지들, 그다음 본줄기 아이디어).
- 설명 없이 아래 JSON 만 출력합니다.

{"spine": "… → … → …", "phases": ["…"], "nodes": [{"id": "x1", "main": true, "phase": 0, "date": "YYYY-MM-DD", "type": "idea|finding|verified|rejected|open|parked", "title": "…", "result": "…", "thought": "…", "feedback": "", "quote": "", "from": "", "why": ""}], "now": "…", "next": ["…"]}`;
const emptyGraph = { v: G_VERSION, now: '', next: [], phases: [], nodes: [], model: '', at: '' };
app.get('/api/graph/:slug', h(async (req, res) => {
  const g = await readJson<any>(dir('notes', req.params.slug, '_graph.json'), emptyGraph);
  // 예전 형식의 그래프는 보여 주지 않는다(다시 만들면 된다).
  res.json(g?.v === G_VERSION ? g : { ...emptyGraph, outdated: Array.isArray(g?.nodes) && g.nodes.length > 0 });
}));
app.post('/api/graph/:slug', h(async (req, res) => {
  const { slug } = req.params;
  if (!existsSync(dir('notes', slug))) return res.status(404).json({ error: 'Topic not found.' });
  const [provider, ...rest] = String(req.body?.model || '').split(':');
  const model = rest.join(':');
  if (!model || !['cc', 'claude', 'openai'].includes(provider)) return res.status(400).json({ error: 'Choose a model.' });
  const dates = (await fs.readdir(dir('notes', slug))).filter((f) => f.endsWith('.md') && okDate(f.slice(0, -3))).map((f) => f.slice(0, -3)).sort();
  if (!dates.length) return res.status(400).json({ error: 'This topic has no notes yet.' });
  const file = dir('notes', slug, '_graph.json');
  const prev = await readJsonLoose<any>(file, null);
  const raws: Record<string, string> = {};
  const revs: Record<string, string> = {};
  for (const d of dates) { raws[d] = await fs.readFile(dir('notes', slug, `${d}.md`), 'utf8'); revs[d] = revOf(raws[d]); }
  // 줄기는 전체를 봐야 다시 짤 수 있으므로 늘 모든 노트를 읽는다. 다만 바뀐 노트가 없으면 AI를 부르지 않는다.
  const same = prev?.v === G_VERSION && prev.covered && Object.keys(prev.covered).length === dates.length && dates.every((d) => prev.covered[d] === revs[d]);
  if (same && !req.body?.full && prev.nodes?.length) return res.json({ ...prev, unchanged: true });
  const per = Math.max(1500, Math.floor(240000 / dates.length));
  const parts: string[] = [];
  for (const d of dates) {
    const n = parseNote(raws[d]);
    // 그림은 빼되 설명은 남긴다.
    const body = n.content.replace(/!\[([^\]]*)\]\([^)]*\)/g, (_m, alt) => (alt ? `[그림: ${alt}]` : '')).trim().slice(0, per);
    if (body) parts.push(`### ${d}${n.tags?.length ? ` [태그: ${n.tags.join(', ')}]` : ''}\n${body}`);
  }
  const title = `연구 노트: ${await topicName(slug)}`;
  const text = parts.join('\n\n');
  const messages = [{ role: 'user' as const, content: G_PROMPT }];
  const describe = provider === 'claude' ? claude.describeError : provider === 'cc' ? cc.describeError : gpt.describeError;
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  let out = '';
  try {
    const gen = provider === 'cc' ? cc.chat(model, { title, text }, messages, ac.signal)
      : provider === 'claude' ? claude.chat(config.anthropicKey, model, { title, text }, messages)
      : gpt.chat(config.openaiKey, model, { title, text }, messages);
    for await (const chunk of gen) out += chunk;
  } catch (e) {
    return res.status(502).json({ error: describe(e) });
  }
  let parsed: any;
  try {
    parsed = JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));
  } catch {
    return res.status(502).json({ error: 'The model did not return a graph. Try again.' });
  }
  const clean = (v: unknown, n: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const got: any[] = (Array.isArray(parsed?.nodes) ? parsed.nodes : []).filter((x: any) => x && okDate(String(x.date)) && G_TYPES.includes(x.type) && clean(x.title, 1)).slice(0, 40);
  if (!got.length) return res.status(502).json({ error: 'The model returned an empty graph. Try again.' });
  const phases = (Array.isArray(parsed.phases) ? parsed.phases : []).map((p: unknown) => clean(p, 30)).filter(Boolean).slice(0, 8);
  // 구조 정리: 본줄기는 반드시 한 줄로 잇고, 곁가지는 앞에 나온 노드 하나에만 붙인다.
  const idMap = new Map<string, string>();
  got.forEach((x, i) => { const given = String(x.id ?? ''); x._id = `n${i + 1}`; if (given && !idMap.has(given)) idMap.set(given, x._id); });
  if (!got.some((x) => x.main === true && x.type === 'idea')) got.forEach((x) => (x.main = x.type === 'idea'));
  let ideaSeen = false;
  for (const x of got) {
    if (x.main === true && x.type !== 'idea' && ideaSeen) { x.main = false; x.from = '__last'; x.why = ''; }
    if (x.main === true) ideaSeen = true;
  }
  let lastMain = '';
  let phase = 0;
  const seen = new Set<string>();
  const nodes = got.map((x) => {
    const main = x.main === true;
    let from = x.from === '__last' ? lastMain : idMap.get(String(x.from ?? '')) || '';
    if (main) from = lastMain;
    else if (!seen.has(from)) from = lastMain || '';
    const ph = Math.max(0, Math.min(Math.max(0, phases.length - 1), Number.isInteger(x.phase) ? x.phase : phase));
    if (main) { phase = Math.max(phase, ph); lastMain = x._id; }
    seen.add(x._id);
    return {
      id: x._id, main, phase: main ? phase : ph, date: String(x.date), type: String(x.type), title: clean(x.title, 80),
      result: clean(x.result, 600), thought: clean(x.thought, 500), feedback: clean(x.feedback, 500), quote: clean(x.quote, 300),
      from, why: from ? clean(x.why, 40) : '',
    };
  });
  // 첫 노드가 곁가지면(붙을 곳이 없으면) 본줄기로 올린다.
  for (const n of nodes) if (!n.main && !n.from) n.main = true;
  const data = {
    v: G_VERSION, now: clean(parsed.now, 400), next: (Array.isArray(parsed.next) ? parsed.next : []).map((p: unknown) => clean(p, 160)).filter(Boolean).slice(0, 5),
    phases, nodes, model: `${provider}:${model}`, at: new Date().toISOString(), notes: dates.length, covered: revs,
  };
  await writeJson(file, data);
  res.json(data);
}));

// ---------- 번역 (Google 번역, 키 없는 방식) ----------
// AI 번역 결과 캐시: 이 PC 에만 둔다(~/.research-workspace/translate-cache.json, 최근 500개).
const TR_CACHE_FILE = path.join(os.homedir(), '.research-workspace', 'translate-cache.json');
let trMem: Record<string, string> | null = null;
async function trCache(): Promise<Record<string, string>> {
  if (!trMem) {
    try { trMem = JSON.parse(await fs.readFile(TR_CACHE_FILE, 'utf8')); } catch { trMem = {}; }
  }
  return trMem!;
}
app.post('/api/translate', h(async (req, res) => {
  const text = String(req.body?.text || '').slice(0, 5000);
  const to = /^[a-zA-Z-]{2,7}$/.test(req.body?.to) ? req.body.to : config.translateTo;
  if (!text.trim()) return res.status(400).json({ error: 'No text to translate.' });
  const engine = req.body?.engine;
  if (engine === 'cc' || engine === 'claude' || engine === 'openai') {
    const langName = LANG_NAMES[to] || to;
    // 같은 구절을 같은 언어로 다시 번역하면 저장해 둔 결과를 쓴다(AI 를 다시 부르지 않는다).
    const key = createHash('sha1').update(`${engine}|${to}|${text}`).digest('hex');
    const hit = (await trCache())[key];
    if (hit) return res.json({ text: hit, cached: true });
    const done = async (out: string) => {
      if (out) {
        const c = await trCache();
        c[key] = out;
        const keys = Object.keys(c);
        for (const k of keys.slice(0, Math.max(0, keys.length - 500))) delete c[k];
        fs.writeFile(TR_CACHE_FILE, JSON.stringify(c)).catch(() => {});
      }
      return res.json({ text: out });
    };
    try {
      if (engine === 'cc') return done(await cc.translate(text, langName));
      if (engine === 'claude') {
        return done(await claude.translate(config.anthropicKey, config.translateClaudeModel || claude.DEFAULT_TRANSLATE_MODEL, text, langName));
      }
      if (!config.translateOpenaiModel) return res.status(400).json({ error: 'Choose a GPT translation model in Settings first.' });
      return done(await gpt.translate(config.openaiKey, config.translateOpenaiModel, text, langName));
    } catch (e) {
      return res.status(502).json({ error: engine === 'claude' ? claude.describeError(e) : engine === 'cc' ? cc.describeError(e) : gpt.describeError(e) });
    }
  }
  // 키 없이 쓰는 Google 번역 주소는 네트워크에 따라 막히는 것이 있어, 두 주소를 차례로 시도한다.
  const tl = encodeURIComponent(to);
  const endpoints: { url: string; parse: (j: any) => string }[] = [
    {
      url: `https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl=${tl}`,
      parse: (j) => (Array.isArray(j) ? j.map((x: any) => (Array.isArray(x) ? x[0] : x)).join(' ') : ''),
    },
    {
      url: `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${tl}&dt=t`,
      parse: (j) => (j?.[0] || []).map((s: any) => s?.[0] || '').join(''),
    },
  ];
  let lastStatus = 0;
  let reached = false;
  for (const ep of endpoints) {
    try {
      const r = await fetch(ep.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: 'q=' + encodeURIComponent(text),
      });
      reached = true;
      lastStatus = r.status;
      if (!r.ok) continue;
      const out = ep.parse(await r.json());
      if (typeof out === 'string' && out.trim()) return res.json({ text: out });
    } catch {
      /* 다음 주소 시도 */
    }
  }
  if (!reached) return res.status(502).json({ error: 'Couldn’t reach the translation server. Check your internet connection.' });
  res.status(502).json({ error: `Google Translate rejected the request (${lastStatus}). Try again in a moment.` });
}));

// ---------- 화면 파일 ----------
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
if (existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^(?!\/api\/).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error(err);
  res.status(500).json({ error: err.message || 'Server error' });
});

await loadConfig();
// 내 PC에서만 접속할 수 있도록 127.0.0.1 에만 연다.
const server = app.listen(PORT, '127.0.0.1', () => {
  const url = `http://localhost:${PORT}`;
  console.log(`Workspace running at ${url}`);
  console.log(`Research folder: ${config.dataDir}`);
  if (args.includes('--open')) {
    const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
    exec(cmd, () => {});
  }
});
// "localhost" 는 IPv6 주소(::1)로 먼저 풀리는 일이 많다. 거기서 받지 않으면 브라우저가 IPv4 로 넘어가기까지
// 새 연결마다 0.2초쯤 기다리게 되므로, 같은 포트를 ::1 에서도 받는다(역시 이 PC 안에서만 접속된다).
const server6 = app.listen(PORT, '::1');
server6.on('error', () => { /* IPv6 를 쓸 수 없는 PC: IPv4 만으로 동작한다 */ });
// 데스크톱 앱이 포트 충돌을 알 수 있게 한다.
server.on('error', (e) => { (globalThis as any).__rwServerError?.(e); if (!(globalThis as any).__rwServerError) throw e; });
server.on('listening', () => (globalThis as any).__rwServerReady?.(PORT));
