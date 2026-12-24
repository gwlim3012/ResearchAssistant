// 연구 노트 파일(notes/<주제>/<날짜>.md) 읽기·쓰기 형식. 앱 서버와 MCP 서버가 함께 쓴다.
import { createHash } from 'node:crypto';

export type Note = { content: string; papers: string[]; tags: string[] };
export const okId = (s: string) => /^[a-z0-9]{4,40}$/.test(s);
export const cleanTags = (v: unknown): string[] =>
  (Array.isArray(v) ? v : []).map((s) => String(s).replace(/[\[\],\n]/g, ' ').trim().slice(0, 30)).filter(Boolean).slice(0, 12);
const parseTags = (head: string) => {
  const m = /^tags:\s*\[(.*)\]\s*$/m.exec(head);
  return m ? cleanTags(m[1].split(',')) : [];
};
export function parseNote(raw: string): Note {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(raw);
  if (!m) return { content: raw, papers: [], tags: [] };
  const pm = /^papers:\s*\[(.*)\]\s*$/m.exec(m[1]);
  const papers = pm ? pm[1].split(',').map((s) => s.trim()).filter(okId) : [];
  return { content: raw.slice(m[0].length), papers, tags: parseTags(m[1]) };
}
export function serializeNote(topic: string, date: string, n: { content: string; papers: string[]; tags?: string[] }): string {
  return `---\ntopic: ${topic.replace(/\n/g, ' ')}\ndate: ${date}\npapers: [${n.papers.filter(okId).join(', ')}]\ntags: [${cleanTags(n.tags).join(', ')}]\n---\n${n.content}`;
}
// 파일 내용의 지문. 화면이 불러온 뒤 다른 곳(다른 PC, Claude)에서 바뀌었는지 알아내는 데 쓴다.
export const revOf = (raw: string) => createHash('sha1').update(raw).digest('hex').slice(0, 16);
