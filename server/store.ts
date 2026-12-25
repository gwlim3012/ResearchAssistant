// 연구 폴더 파일을 안전하게 쓰는 방법. 앱 서버와 MCP 서버가 함께 쓴다.
// - 임시 파일에 다 쓴 뒤 이름을 바꿔 교체한다: 쓰는 도중 꺼져도 원래 파일이 반쯤 쓰인 채로 남지 않는다.
// - expect 를 주면 교체 직전에 파일을 다시 읽어, 그사이 다른 곳(다른 프로세스·동기화)에서 바뀌었으면 쓰지 않는다.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';

export class ChangedError extends Error {
  constructor() {
    super('The file was changed somewhere else in the meantime.');
    this.name = 'ChangedError';
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 파일 내용을 읽는다. 없으면 null. */
export async function readText(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch (e: any) {
    if (e?.code === 'ENOENT') return null;
    throw e;
  }
}

export async function writeAtomic(file: string, data: string | Buffer, opts: { expect?: string | null } = {}): Promise<void> {
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  await fs.writeFile(tmp, data);
  try {
    if (opts.expect !== undefined && (await readText(file)) !== opts.expect) throw new ChangedError();
    // 동기화 프로그램이나 백신이 파일을 잠깐 잡고 있으면 이름 바꾸기가 실패할 수 있어 몇 번 더 시도한다.
    for (let i = 0; ; i++) {
      try {
        await fs.rename(tmp, file);
        return;
      } catch (e: any) {
        if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e?.code)) throw e;
        await sleep(60 * (i + 1));
      }
    }
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
}

// 다른 프로세스(앱 서버와 Assistant 의 MCP 서버)끼리는 이 PC 의 임시 폴더에 만드는 잠금 파일로 차례를 지킨다.
// 잠금 파일은 연구 폴더 밖에 있어 동기화되지 않는다. 5초 넘게 남아 있는 잠금은 죽은 프로세스의 것으로 보고 치운다.
// 3초 안에 잡지 못하면 그냥 진행한다(그래도 expect 확인이 덮어쓰기를 막는다).
async function withLockFile<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const lock = path.join(os.tmpdir(), 'rw-lock-' + createHash('sha1').update(key).digest('hex').slice(0, 20));
  let held = false;
  for (const start = Date.now(); Date.now() - start < 3000; ) {
    try {
      await (await fs.open(lock, 'wx')).close();
      held = true;
      break;
    } catch (e: any) {
      if (e?.code !== 'EEXIST' && e?.code !== 'EPERM') break;
      try {
        if (Date.now() - (await fs.stat(lock)).mtimeMs > 5000) await fs.unlink(lock);
      } catch { /* 방금 풀렸다 */ }
      await sleep(8 + Math.random() * 12);
    }
  }
  try {
    return await fn();
  } finally {
    if (held) await fs.unlink(lock).catch(() => {});
  }
}

// 같은 프로세스 안에서는 파일마다 한 번에 하나의 "읽고 고쳐 쓰기"만 돌린다(동시에 들어온 요청끼리 서로 덮어쓰지 않게).
// 다른 프로세스(Assistant 의 MCP 서버)와는 위의 expect 확인으로 맞춘다.
const queues = new Map<string, Promise<unknown>>();
export function locked<T>(file: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(file).toLowerCase();
  const guarded = () => withLockFile(key, fn);
  const run = (queues.get(key) || Promise.resolve()).then(guarded, guarded);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}

export const writeJsonAtomic = (file: string, data: unknown) => writeAtomic(file, JSON.stringify(data, null, 2));

/**
 * 읽고 → 고치고 → 쓰기를 한 묶음으로 한다. 쓰기 직전에 파일이 읽었을 때와 같은지 확인하고,
 * 달라졌으면 처음부터 다시 한다(그사이 들어온 변경 위에 다시 적용). 여러 번 해도 계속 바뀌면 ChangedError.
 * make 가 null 을 돌려주면 쓰지 않는다.
 */
export function updateText(file: string, make: (current: string | null) => string | null | Promise<string | null>): Promise<{ before: string | null; after: string | null }> {
  return locked(file, () => updateUnlocked(file, make));
}
async function updateUnlocked(file: string, make: (current: string | null) => string | null | Promise<string | null>): Promise<{ before: string | null; after: string | null }> {
  for (let attempt = 0; ; attempt++) {
    const before = await readText(file);
    const after = await make(before);
    if (after === null || after === before) return { before, after: before };
    try {
      await writeAtomic(file, after, { expect: before });
      return { before, after };
    } catch (e) {
      if (!(e instanceof ChangedError) || attempt >= 5) throw e;
      await sleep(5 + Math.random() * 25 * (attempt + 1));
    }
  }
}

/** 버리게 되는 내용을 연구 폴더의 .trash 에 남긴다. 실패하면 오류를 낸다(호출한 쪽은 덮어쓰기를 멈춰야 한다). */
export async function keepInTrash(dataDir: string, name: string, data: string | Buffer): Promise<string> {
  const d = path.join(dataDir, '.trash');
  await fs.mkdir(d, { recursive: true });
  const file = path.join(d, name);
  await fs.writeFile(file, data);
  return file;
}
