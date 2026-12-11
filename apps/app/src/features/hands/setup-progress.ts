/**
 * Where setup stands on this Mac, kept so that it survives the quit and reopen macOS asks for after Screen Recording or Full Disk Access
 * (pure: no React, no bridge, no storage; store.ts keeps the value).
 *
 *   stepOf(kept)                  the page setup opens on: the one the person left, or the first
 *   offersSetup / macRow          the first run, and the sidebar row, use `progress` to come back to it
 *
 * `finished` says the person pressed Done on the last page; a step name says they are part-way. The first page is never kept: nothing has
 * happened there that a start over would lose.
 */
export const SETUP_STEPS = ["intro", "permissions", "folders", "done"] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];

/** What this Mac keeps: a page the person is on (after the first), or that they finished. */
export type SetupProgress = Exclude<SetupStep, "intro"> | "finished";

const KEPT: readonly string[] = ["permissions", "folders", "done", "finished"];

/** Reads back only a value this module wrote. Setup's third page was the apps page before it was the folders page: that value reads as this one. */
export function parseProgress(value: unknown): SetupProgress | undefined {
  if (value === "apps") return "folders";
  return typeof value === "string" && KEPT.includes(value) ? (value as SetupProgress) : undefined;
}

/** What setup has to do on this Mac now: each page is there only for what is still missing. */
export interface SetupNeeds {
  /** This Mac works for the signed-in Sylo: no first page, whose one act is the link. */
  readonly linked: boolean;
  /** What the Mac can't work without is granted: no permissions page. Screen Recording and Full Disk Access stay optional. */
  readonly permissionsOk: boolean;
}

/**
 * The pages setup shows, in order: only those that still have something to do, and the last page always. A Mac whose permissions are all granted
 * and whose setup was finished once, that only lost its link, is two pages (link, done), not four. Read once, when setup opens: a page doesn't vanish
 * from under the person because the last permission on it was just granted.
 */
export function stepsFor(needs: SetupNeeds): readonly SetupStep[] {
  const steps: SetupStep[] = [];
  if (!needs.linked) steps.push("intro");
  if (!needs.permissionsOk) steps.push("permissions");
  steps.push("done");
  return steps;
}

/** What to keep for the page the person is now on, among `steps`: nothing for the first page, which starts over. */
export function progressFor(at: number, steps: readonly SetupStep[] = SETUP_STEPS): SetupProgress | undefined {
  if (at <= 0) return undefined;
  const step = steps[Math.min(at, steps.length - 1)];
  return step === undefined || step === "intro" ? undefined : step;
}

/**
 * The index of the page setup opens on, among `steps`: where the person left it, or the first page after it when that page is no longer needed
 * (a permission was granted in System Settings meanwhile), and the first page when nothing is kept or setup was finished.
 */
export function startAt(progress: SetupProgress | undefined, steps: readonly SetupStep[] = SETUP_STEPS): number {
  if (progress === undefined || progress === "finished") return 0;
  const wanted = SETUP_STEPS.indexOf(progress);
  const found = steps.findIndex((step) => SETUP_STEPS.indexOf(step) >= wanted);
  return found < 0 ? Math.max(steps.length - 1, 0) : found;
}

/** Whether setup was left part-way: it comes back to the page it was left on. */
export function inProgress(progress: SetupProgress | undefined): boolean {
  return progress !== undefined && progress !== "finished";
}

/**
 * What closing setup on `step` means: the last page is finishing; any other page (the first included) is "later" for the first-run offer, so
 * setup is not pushed open again at every launch. The page a part-way close was on stays kept for the sidebar's Continue setup.
 */
export function closing(step: SetupStep | undefined): "finished" | "later" {
  return step === "done" ? "finished" : "later";
}
