// 테마: 색 변수 묶음. 기본(Blue Gray)은 styles.css 의 값을 그대로 쓰고, 나머지는 색상(h)·채도(s)에서 만들어 덮어쓴다.
export type Theme = { id: string; name: string; h: number; s: number; accent: string; dark?: boolean };
export const THEMES: Theme[] = [
  { id: 'bluegray', name: 'Blue Gray', h: 214, s: 0.2, accent: '#4f6787' },
  { id: 'graphite', name: 'Graphite', h: 220, s: 0.03, accent: '#4b5058' },
  { id: 'ocean', name: 'Ocean', h: 210, s: 0.3, accent: '#2f6db0' },
  { id: 'sage', name: 'Sage', h: 150, s: 0.14, accent: '#4a7a62' },
  { id: 'sand', name: 'Sand', h: 38, s: 0.24, accent: '#96683a' },
  { id: 'plum', name: 'Plum', h: 285, s: 0.14, accent: '#77588c' },
  { id: 'rose', name: 'Rose', h: 350, s: 0.2, accent: '#a8546a' },
  { id: 'midnight', name: 'Midnight', h: 218, s: 0.16, accent: '#6f94cc', dark: true },
];
const KEY = 'rw.theme';
const hsl = (h: number, s: number, l: number) => `hsl(${h} ${Math.round(s * 100)}% ${l}%)`;

export function tokens(t: Theme): Record<string, string> {
  const { h, s } = t;
  if (t.dark) {
    return {
      '--bg': hsl(h, s, 10), '--panel': hsl(h, s, 14.5), '--s1': hsl(h, s, 17), '--s2': hsl(h, s, 20), '--s3': hsl(h, s, 25),
      '--line': hsl(h, s, 24), '--b2': hsl(h, s, 34), '--m2': hsl(h, s * 0.8, 52), '--muted': hsl(h, s * 0.8, 67),
      '--ink': hsl(h, s, 88), '--inkbg': hsl(h, s, 30), '--text': hsl(h, s, 91), '--accent': t.accent, '--accent-soft': hsl(h, s * 1.6, 24), '--danger': '#e5675b',
    };
  }
  return {
    '--bg': hsl(h, s, 95.6), '--panel': '#ffffff', '--s1': hsl(h, s, 97.4), '--s2': hsl(h, s, 94.4), '--s3': hsl(h, s * 1.1, 90.6),
    '--line': hsl(h, s * 0.9, 88.8), '--b2': hsl(h, s * 0.9, 83), '--m2': hsl(h, s * 0.5, 65), '--muted': hsl(h, s * 0.6, 46),
    '--ink': hsl(h, Math.max(0.06, s * 1.3), 24), '--inkbg': hsl(h, Math.max(0.05, s), 21), '--text': hsl(h, Math.max(0.06, s * 1.4), 17),
    '--accent': t.accent, '--accent-soft': hsl(h, Math.max(0.05, s * 1.4), 92.5), '--danger': '#c0392b',
  };
}

export const currentTheme = () => localStorage.getItem(KEY) || 'bluegray';
export function applyTheme(id: string) {
  const t = THEMES.find((x) => x.id === id) || THEMES[0];
  const root = document.documentElement;
  for (const k of Object.keys(tokens(THEMES[1]))) root.style.removeProperty(k);
  if (t.id !== 'bluegray') for (const [k, v] of Object.entries(tokens(t))) root.style.setProperty(k, v);
  root.dataset.theme = t.dark ? 'dark' : 'light';
  root.style.colorScheme = t.dark ? 'dark' : 'light';
  localStorage.setItem(KEY, t.id);
}
