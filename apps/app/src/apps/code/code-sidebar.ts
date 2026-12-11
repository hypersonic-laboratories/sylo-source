/**
 * How the person keeps Code's sidebar (./CodeSidebarColumn.tsx draws it), on this device: sessions pinned to the top, sections of their own that sessions are
 * dropped into, the sections folded away, and how Recents is organized and sorted. Pure parts first (tested as they are), then the store, kept in the
 * device's storage.
 *
 *   Pinned ›            the sessions pinned, in the order pinned
 *   hello world ⌄       a section of the person's own: the sessions dropped in it (they leave Recents)
 *   Projects ›          each folder the sessions run in, its sessions under it (By project; In one list shows none)
 *   Recents ›           every other session that is not archived, last updated first or in the person's own order
 *   Archived ›          the sessions put away
 */
import { create } from "zustand";

import { newId } from "@/core/platform/random";
import { kv } from "@/state/storage";

export type Organize = "project" | "list";
export type SortBy = "updated" | "manual";

export interface Section {
  readonly id: string;
  readonly name: string;
  /** The sessions dropped in it, in order. */
  readonly keys: readonly string[];
}

export interface CodeSidebar {
  readonly organize: Organize;
  readonly sort: SortBy;
  /** The person's own order of Recents (Manual order): keys, first first; a session not in it goes after, newest first. */
  readonly order: readonly string[];
  readonly pinned: readonly string[];
  readonly sections: readonly Section[];
  /** The groups folded away ("pinned", "projects", "recents", "archived", a section's id); a project's "project:<folder>" marks it opened instead (a project starts folded). */
  readonly folded: Readonly<Record<string, true>>;
}

export const FRESH: CodeSidebar = {
  organize: "project",
  sort: "updated",
  order: [],
  pinned: [],
  sections: [],
  folded: { archived: true, pinned: true, projects: true },
};

/** The longest name a section keeps. */
export const SECTION_NAME_MAX = 60;

// ── pure parts ──

/** A session's place: pinned, in a section (by its id), or the rest (Recents). */
export function placeOf(state: Pick<CodeSidebar, "pinned" | "sections">, key: string): "pinned" | { section: string } | "recents" {
  if (state.pinned.includes(key)) return "pinned";
  const section = state.sections.find((s) => s.keys.includes(key));
  return section ? { section: section.id } : "recents";
}

/** `keys` in the person's order (Manual order): those in `order` first as ordered, then the rest as they came (already newest first). */
export function byOwnOrder<T extends { readonly key: string }>(list: readonly T[], order: readonly string[]): T[] {
  const at = new Map(order.map((key, i) => [key, i]));
  const placed = list.filter((s) => at.has(s.key)).sort((a, b) => (at.get(a.key) ?? 0) - (at.get(b.key) ?? 0));
  return [...placed, ...list.filter((s) => !at.has(s.key))];
}

/** The state with `key` taken out of the pins and every section (it is about to go somewhere else). */
function without(state: CodeSidebar, key: string): CodeSidebar {
  return {
    ...state,
    pinned: state.pinned.filter((k) => k !== key),
    sections: state.sections.map((s) => (s.keys.includes(key) ? { ...s, keys: s.keys.filter((k) => k !== key) } : s)),
  };
}

/** `key` dropped on `to`: pinned, a section, or Recents (out of both); before `before` within it, when given (Manual order in Recents). */
export function dropped(state: CodeSidebar, key: string, to: "pinned" | "recents" | { section: string }, before?: string): CodeSidebar {
  const out = without(state, key);
  const insert = (list: readonly string[]) => {
    const rest = list.filter((k) => k !== key);
    const at = before === undefined ? -1 : rest.indexOf(before);
    return at < 0 ? [...rest, key] : [...rest.slice(0, at), key, ...rest.slice(at)];
  };
  if (to === "pinned") return { ...out, pinned: insert(out.pinned) };
  if (to === "recents") return before === undefined ? out : { ...out, sort: "manual", order: insert(out.order) };
  return { ...out, sections: out.sections.map((s) => (s.id === to.section ? { ...s, keys: insert(s.keys) } : s)) };
}

/** A section's name as kept: one line, no longer than its bound; null for a blank one. */
export function sectionName(typed: string): string | null {
  const words = typed.replace(/\s+/g, " ").trim().slice(0, SECTION_NAME_MAX).trim();
  return words === "" ? null : words;
}

/** The kept state read back: anything it does not recognize is the fresh state's. */
export function readKept(text: string | undefined): CodeSidebar {
  if (!text) return FRESH;
  try {
    const raw = JSON.parse(text) as Partial<CodeSidebar>;
    const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const sections = Array.isArray(raw.sections)
      ? raw.sections.flatMap((s) =>
          s && typeof s.id === "string" && typeof s.name === "string" ? [{ id: s.id, name: s.name.slice(0, SECTION_NAME_MAX), keys: strings(s.keys) }] : [],
        )
      : [];
    const folded = raw.folded && typeof raw.folded === "object" ? Object.fromEntries(Object.keys(raw.folded).map((k) => [k, true as const])) : FRESH.folded;
    return {
      organize: raw.organize === "list" ? "list" : "project",
      sort: raw.sort === "manual" ? "manual" : "updated",
      order: strings(raw.order).slice(0, 2000),
      pinned: strings(raw.pinned).slice(0, 500),
      sections: sections.slice(0, 50),
      folded,
    };
  } catch {
    return FRESH;
  }
}

// ── the store ──

const KEY = "sylo.code.sidebar";

// the device's storage, read and written through guards: a store that can't be read (a test's stand-in) starts fresh rather than failing the screen
const readStored = (): string | undefined => {
  try {
    return kv.getString(KEY);
  } catch {
    return undefined;
  }
};
const writeStored = (text: string): void => {
  try {
    kv.set(KEY, text);
  } catch {
    // kept for this run only
  }
};

export const useCodeSidebar = create<CodeSidebar>(() => readKept(readStored()));

function change(next: (s: CodeSidebar) => CodeSidebar): void {
  const now = next(useCodeSidebar.getState());
  useCodeSidebar.setState(now, true);
  writeStored(JSON.stringify(now));
}

export const codeSidebar = {
  organize: (organize: Organize) => change((s) => ({ ...s, organize })),
  sort: (sort: SortBy) => change((s) => ({ ...s, sort })),
  fold: (group: string) =>
    change((s) =>
      s.folded[group]
        ? { ...s, folded: Object.fromEntries(Object.entries(s.folded).filter(([k]) => k !== group)) }
        : { ...s, folded: { ...s.folded, [group]: true } },
    ),
  pin: (key: string) => change((s) => dropped(s, key, "pinned")),
  unpin: (key: string) => change((s) => without(s, key)),
  drop: (key: string, to: "pinned" | "recents" | { section: string }, before?: string) => change((s) => dropped(s, key, to, before)),
  addSection: (typed: string): string | null => {
    const name = sectionName(typed);
    if (name === null) return null;
    const id = `s-${newId()}`;
    change((s) => ({ ...s, sections: [...s.sections, { id, name, keys: [] }] }));
    return id;
  },
  renameSection: (id: string, typed: string) => {
    const name = sectionName(typed);
    if (name !== null) change((s) => ({ ...s, sections: s.sections.map((x) => (x.id === id ? { ...x, name } : x)) }));
  },
  /** The section goes; its sessions go back to Recents. */
  removeSection: (id: string) => change((s) => ({ ...s, sections: s.sections.filter((x) => x.id !== id) })),
};
