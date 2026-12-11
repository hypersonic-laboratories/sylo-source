/**
 * "What I saved" for an import (/mepedia/sources/<id>): the facts the source brought, counted by the kind of thing each is about and by who or what
 * it names, worked out from the lines themselves, so a person sees what a paste turned into before they decide to keep it. Plain functions, no screen.
 *
 *   savedView(lines)            // the groups, the subjects most named, and how many are kept out of sight
 *   inGroup(lines, group)       // the lines a tap on a group shows
 *   inSubject(lines, subject)   // the lines a tap on a subject shows
 *
 * A sensitive fact is counted but never named: its subjects and words stay hidden until the person shows it.
 */

import { plural, t } from "@lingui/core/macro";
import { subjectKey } from "@sylo/protocol/client/keeping";
import { GROUPS, type Group, groupOf } from "../groups";
import type { NotedLine } from "../noted/source";

export type SavedGroup = { readonly id: Group | "you"; readonly label: string; readonly count: number };
export type SavedSubject = { readonly key: string; readonly name: string; readonly count: number };
export type SavedView = {
  readonly total: number;
  readonly groups: readonly SavedGroup[];
  readonly subjects: readonly SavedSubject[];
  /** Facts kept out of sight (sensitive), counted in the total and in no group or subject. */
  readonly hidden: number;
};

/** The most subjects shown; the rest are one tap away in the facts below. */
export const SAVED_SUBJECTS = 6;

/** The group a fact is filed under: that of its main subject, or "about you" when it names none. */
function groupFor(line: NotedLine): Group | "you" {
  const main = line.about?.[0];
  return main === undefined ? "you" : groupOf({ kind: main.kind, name: main.name });
}

/** Counts of `lines`, in the order the groups are listed everywhere, then "About you" last. */
export function savedView(lines: readonly NotedLine[]): SavedView {
  const shown = lines.filter((line) => line.sensitive !== true);
  const byGroup = new Map<Group | "you", number>();
  const named = new Map<string, { name: string; count: number }>();
  for (const line of shown) {
    const group = groupFor(line);
    byGroup.set(group, (byGroup.get(group) ?? 0) + 1);
    for (const subject of line.about ?? []) {
      const key = subjectKey(subject.name);
      const known = named.get(key);
      if (known === undefined) named.set(key, { name: subject.name, count: 1 });
      else known.count += 1;
    }
  }
  const groups: SavedGroup[] = [
    ...GROUPS.filter((each) => each.id !== "guides").map((each) => ({ id: each.id, label: each.label, count: byGroup.get(each.id) ?? 0 })),
    { id: "you" as const, label: t`About you`, count: byGroup.get("you") ?? 0 },
  ].filter((each) => each.count > 0);
  const subjects = [...named.entries()]
    .map(([key, each]) => ({ key, name: each.name, count: each.count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, SAVED_SUBJECTS);
  return { total: lines.length, groups, subjects, hidden: lines.length - shown.length };
}

/** The facts a tap on a group shows; sensitive ones stay hidden until shown, as they are in the list. */
export function inGroup(lines: readonly NotedLine[], group: SavedGroup["id"]): NotedLine[] {
  return lines.filter((line) => line.sensitive !== true && groupFor(line) === group);
}

/** The facts that name a subject. */
export function inSubject(lines: readonly NotedLine[], key: string): NotedLine[] {
  return lines.filter((line) => line.sensitive !== true && (line.about ?? []).some((subject) => subjectKey(subject.name) === key));
}

/** What a tap picked: a group of the counts, or one subject. */
export type SavedPick = { readonly kind: "group"; readonly id: SavedGroup["id"] } | { readonly kind: "subject"; readonly key: string };

/** The facts for a pick, or all of them when nothing is picked. */
export function pickLines(lines: readonly NotedLine[], pick: SavedPick | undefined): readonly NotedLine[] {
  if (pick === undefined) return lines;
  return pick.kind === "group" ? inGroup(lines, pick.id) : inSubject(lines, pick.key);
}

/** One sentence above the counts: how many facts, and how many are kept out of sight. */
export function savedWords(view: SavedView): string {
  const facts = plural(view.total, { one: `1 fact`, other: `# facts` });
  if (view.hidden === 0) return t`Saved ${facts}.`;
  const hidden = plural(view.hidden, { one: "1 hidden because it is sensitive", other: "# hidden because they are sensitive" });
  return t`Saved ${facts}, ${hidden}.`;
}
