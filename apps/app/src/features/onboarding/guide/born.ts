/**
 * The globe being born, as the guide decides it: after an import brought notes in, your Sylo files them by who or what each is about
 * (Mepedia's import, `NotedImport.labels`), and where that filing names at least one person, place or thing, the person's globe is born
 * from it once (../born/GlobeBorn). Plain data and words, so every state is tested without a screen (./born.test.ts).
 *
 *   record = filedTask(record, labels)     // a filing that ended: something to draw (due), nothing named, or it failed
 *   birthGate(record, pages)               // none · wait (the pages are still being read) · play
 *   record = bornTask(record)              // it began: never again on this device, whatever happens next (a quit mid-way included)
 *
 * - Only for an import the guide counted (./tasks `cameIn`), and only while the guide is due (the store's moves): never after onboarding,
 *   never on a second device, never for someone who finished onboarding before this.
 * - Once begun it is "born" for good: a quit mid-animation comes back to the guide with the import done, and never replays.
 * - A filing that names no one, or one that failed, is said once, plainly, and nothing else happens: the task stays done. A later filing
 *   (File them again, on the import page) that names someone still brings the globe, as long as it hasn't been born.
 */
import { plural, t } from "@lingui/core/macro";
import type { NotedLabels } from "../../mepedia/noted/source";
import type { PageEntry } from "../../mepedia/pages/source";
import { YOU } from "../../mepedia/types";

import { cameIn, type GuideRecord, type Reaction } from "./tasks";

export { bornLine } from "./tasks";

/** Where the globe being born stands: owed (a filing named someone), born (it began), or a filing that named no one or failed. */
export type GuideGlobe = "due" | "born" | "nothing" | "failed";

/** What a filing that ended means for the globe. A filing still under way, or none at all, changes nothing. */
export function filedTask(record: GuideRecord, labels: NotedLabels | undefined): GuideRecord {
  if (cameIn(record) === undefined || record.globe === "born" || labels === undefined || labels.kind === "filing") return record;
  const next: GuideGlobe = labels.kind === "failed" ? "failed" : labels.inUse > 0 ? "due" : "nothing";
  // owed stays owed: a filing after it that names no one, or fails, doesn't take back a globe already there to draw
  if (record.globe === "due" || record.globe === next) return record;
  return { ...record, globe: next };
}

/** The moment began: born, for good. Only where it was owed. */
export function bornTask(record: GuideRecord): GuideRecord {
  return record.globe === "due" ? { ...record, globe: "born" } : record;
}

/** The pages the globe would draw, as far as the gate reads them: still being read, and how many people, places and things (You aside). */
export type BirthPages = { loading: boolean; subjects: number };

export function birthPages(pages: readonly PageEntry[], loading: boolean): BirthPages {
  return { loading, subjects: pages.filter((page) => page.id !== YOU).length };
}

/**
 * Whether the globe is born now: never where it isn't owed; wait while the pages are read (the filing's notes reach them as they come)
 * or show no one yet; play once there is someone to draw.
 */
export function birthGate(record: GuideRecord | null, pages: BirthPages | undefined): "none" | "wait" | "play" {
  if (record?.globe !== "due") return "none";
  if (pages === undefined || pages.loading || pages.subjects === 0) return "wait";
  return "play";
}

/** A filing under way for the import the guide counted: the creature waits on it (and so does the way on, for a moment). */
export function filingNow(record: GuideRecord | null, labels: NotedLabels | undefined): boolean {
  return record !== null && cameIn(record) !== undefined && record.globe !== "born" && labels?.kind === "filing";
}

/**
 * The globe's birth is still ahead: the import's filing goes, or a globe it owed hasn't begun. A sticker the import earned waits for it
 * (features/stickers/celebrate: the guide holds the celebration while this is so, and while the birth plays), so the globe comes first.
 */
export function birthAhead(record: GuideRecord | null, labels: NotedLabels | undefined): boolean {
  return filingNow(record, labels) || record?.globe === "due";
}

// ───────────────────────────────────────── words

/** The count as it lands: "23 people, places and things", "1 person, place or thing". */
export function bornCount(n: number): string {
  return plural(n, { one: "# person, place or thing", other: "# people, places and things" });
}

/** The line under it. */
export const bornFrom = () => t`from what you brought in`;

/** The first few names, closest first, You aside, as a screen reader hears them: "Maya, Lisbon and Pepper". */
export function firstNames(pages: readonly Pick<PageEntry, "id" | "name">[], few = 3): string[] {
  return pages
    .filter((page) => page.id !== YOU)
    .slice(0, few)
    .map((page) => page.name);
}

function listed(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  const head = names.slice(0, -1).join(", ");
  const last = names[names.length - 1];
  return t`${head} and ${last}`;
}

/** What a screen reader hears for the moment: the count, then the first few names. */
export function bornLabel(count: number, names: readonly string[], more: boolean): string {
  const counted = bornCount(count);
  const from = bornFrom();
  if (names.length === 0) return t`Your graph: ${counted} ${from}.`;
  const some = listed(names);
  return more ? t`Your graph: ${counted} ${from}. Among them ${some}.` : t`Your graph: ${counted} ${from}. They are ${some}.`;
}

/** The creature's line while the filing is under way: what came in, and that it's sorting it. */
export function sorting(notes: number): Reaction {
  const facts = plural(notes, { one: "# fact in.", other: "# facts in." });
  return { words: t`${facts} Let me sort out who they’re about…`, mood: "idle", hop: false };
}
