/**
 * The globe being born from an import made in Mepedia (not only in onboarding's guide): the import that first gives the globe someone
 * to draw, or that adds ten or more people, places and things to it at once, plays onboarding's moment (features/onboarding/born/GlobeBorn)
 * over the globe, once, when "See them in Mepedia" takes the person there. Plain data and a small store, so every case is tested without a
 * screen (./import-birth.test.ts).
 *
 *   importStarted(batch, before)                    // the import page, as it hands the facts over: how many subjects the globe had
 *   seeBirth(run, beforeOf(run.batch), subjectsNow) // "See them in Mepedia": owe the moment, or open the notes as before
 *   oweBirth({ batch, before, at, settle })         // owed: the globe's watcher (MepediaScreen) takes it from here
 *   birthGate(owed, run, pages, now)                // none · wait (the filing goes, the pages are read) · play · drop
 *   doneBirth(batch)                                // played or dropped: never again for that import
 *
 * - "Subjects" are the pages but yours: the people, places and things the globe draws. They come from your Sylo filing what came in, a
 *   moment after the import ends, so the moment can be owed before they show: the watcher waits while the filing goes, and drops it (the
 *   globe as it is, nothing played) once the filing has ended without the globe being born.
 * - Once per import: a batch played or dropped is never owed again, on this device, while the app runs.
 * - Reduce Motion is GlobeBorn's own: the settled globe, its count and its line fade in together.
 */
import type { NotedImport } from "./noted/source";
import type { PageEntry } from "./pages/source";
import { YOU } from "./types";

/** How many new people, places and things one import adds for the globe to be born again from it, where it had some already. */
export const BIRTH_NEW_SUBJECTS = 10;
/**
 * How long an owed moment waits for a filing to show, after the import ended (ms): your Sylo starts it a beat after, and a Sylo that
 * files nothing never does. Past it with no filing, and no one new on the globe, it is dropped.
 */
export const BIRTH_FILING_GRACE_MS = 4_000;
/** The most an owed moment waits at all (ms): a filing that never ends lets the person have the globe as it is. */
export const BIRTH_MOST_MS = 120_000;

/** How many people, places and things the globe draws: every page but yours. */
export function subjectCount(pages: readonly Pick<PageEntry, "id">[]): number {
  return pages.filter((page) => page.id !== YOU).length;
}

/** Whether going from `before` subjects to `after` is the globe being born: its first subject, or ten or more new at once. */
export function bornByImport(before: number, after: number): boolean {
  return before === 0 ? after > 0 : after - before >= BIRTH_NEW_SUBJECTS;
}

/** Your Sylo is still filing what this import brought in: its own filing, or the subjects a file of exported notes named. */
export function stillFiling(run: Pick<NotedImport, "labels" | "about"> | undefined): boolean {
  if (run === undefined) return false;
  if (run.labels?.kind === "filing") return true;
  const about = run.about;
  return about !== undefined && about.filed + about.failed < about.count;
}

/**
 * What "See them in Mepedia" does: `owe` the moment (the globe, and the moment over it once the subjects show), or `notes` (the notes
 * sheet over the globe, as before). `before` is how many subjects the globe had as the import began (undefined: not known, as while the
 * pages were still being read then); `now` how many it has as the button is pressed (undefined: still being read).
 */
export function seeBirth(run: NotedImport, before: number | undefined, now: number | undefined): "owe" | "notes" {
  if (before === undefined || run.kind !== "done" || run.came === 0) return "notes";
  if (now !== undefined && bornByImport(before, now)) return "owe";
  // the filing goes, and is yet to name anyone: the moment waits for it over the globe (a Sylo that files nothing has no moment to wait for)
  if (stillFiling(run)) return "owe";
  return "notes";
}

/** A moment owed: for which import, how many subjects the globe had before it, when it was owed, and how its outcome is let go. */
export type OwedBirth = { batch: string; before: number; at: number; settle: () => void };

/**
 * Where an owed moment stands, given the import as the source holds it (undefined once let go), the pages, and the time: `play` (born),
 * `wait` (the pages are being read, or the filing goes or is yet to start), or `drop` (it ended without the globe being born, or waited
 * too long).
 */
export function birthGate(
  owed: OwedBirth,
  run: Pick<NotedImport, "batch" | "labels" | "about"> | undefined,
  pages: { loading: boolean; subjects: number },
  now: number,
): "wait" | "play" | "drop" {
  if (now - owed.at >= BIRTH_MOST_MS) return "drop";
  if (pages.loading) return "wait";
  if (bornByImport(owed.before, pages.subjects)) return "play";
  const mine = run?.batch === owed.batch ? run : undefined;
  if (stillFiling(mine)) return "wait";
  // a filing that hasn't shown yet: a beat to start, then the globe as it is
  if (mine !== undefined && mine.labels === undefined && now - owed.at < BIRTH_FILING_GRACE_MS) return "wait";
  return "drop";
}

// ───────────────────────────────────────── the store (this device, while the app runs)

const befores = new Map<string, number>();
const finished = new Set<string>();
let owed: OwedBirth | undefined;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());

/** The import page hands an import over: how many subjects the globe had then, undefined where that isn't known. */
export function importStarted(batch: string, before: number | undefined): void {
  if (before !== undefined) befores.set(batch, before);
}

export function beforeOf(batch: string): number | undefined {
  return befores.get(batch);
}

/** Owe the moment for an import, unless one is owed already or this import's has been played or dropped. */
export function oweBirth(birth: OwedBirth): boolean {
  if (finished.has(birth.batch) || owed !== undefined) return false;
  owed = birth;
  tell();
  return true;
}

/** The moment owed now, if any. */
export function owedBirth(): OwedBirth | undefined {
  return owed;
}

/** It played, or it was dropped: never again for that import. Its outcome is let go too (the import page's done state). */
export function doneBirth(batch: string): void {
  finished.add(batch);
  befores.delete(batch);
  if (owed?.batch !== batch) return;
  const { settle } = owed;
  owed = undefined;
  settle();
  tell();
}

export function subscribeBirth(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Tests: a fresh store. */
export function resetBirths(): void {
  befores.clear();
  finished.clear();
  owed = undefined;
}
