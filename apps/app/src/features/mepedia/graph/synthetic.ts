/**
 * Made-up pages in clusters, born in order, for the tests and for a perf run (`?grow=<n>`): `n` pages, a hub for each dozen or so, links
 * mostly inside a cluster and a few across, and the lines of each page dated so that clusters form one after another.
 */
import type { PageEntry, PageLine } from "../pages/source";
import { type Kind, YOU } from "../types";

const KINDS: readonly Kind[] = ["person", "place", "project", "org", "interest", "event", "pet", "work", "decision", "concept"];

function mulberry(seed: number): () => number {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function syntheticPages(n: number, seed = 7, start = Date.UTC(2025, 9, 1), days = 300): PageEntry[] {
  const rnd = mulberry(seed);
  const DAY = 86_400_000;
  const per = 12;
  const pages: PageEntry[] = [];
  const links: Set<string>[] = [];
  const mk = (id: string, name: string, kind: Kind, born: number, importance: number): PageEntry => {
    const lines: PageLine[] = [
      { id: `${id}-l`, text: "", at: born },
      { id: `${id}-m`, text: "", at: born + DAY },
    ];
    return { id, kind, name, ring: 2, lines, links: [], at: born + DAY, second: "", preview: "", importance };
  };
  pages.push(mk(YOU, "You", "person", start, 100));
  links.push(new Set());
  for (let i = 0; i < n; i++) {
    const cluster = Math.floor(i / per);
    const born = start + Math.floor((i / Math.max(1, n)) * days * DAY) + Math.floor(rnd() * DAY);
    const head = i % per === 0;
    pages.push(mk(`p${i}`, `Page ${i}`, KINDS[(i * 7 + cluster) % KINDS.length], born, head ? 70 + Math.floor(rnd() * 30) : Math.floor(rnd() * 80)));
    links.push(new Set());
    const me = pages.length - 1;
    const link = (j: number) => {
      if (j === me || j < 1) return;
      links[me].add(pages[j].id);
      links[j].add(pages[me].id);
    };
    if (!head) {
      const first = cluster * per + 1;
      link(first);
      // two more in the cluster, born earlier
      for (let k = 0; k < 2; k++) link(first + Math.floor(rnd() * (i % per)));
    } else if (cluster > 0) link(1 + Math.floor(rnd() * (cluster * per)));
    if (rnd() < 0.08 && me > 20) link(1 + Math.floor(rnd() * (me - 1)));
    if (head || rnd() < 0.04) {
      links[0].add(pages[me].id);
      links[me].add(YOU);
    }
  }
  return pages.map((p, i) => ({ ...p, links: [...links[i]].map((to) => ({ to })) }));
}
