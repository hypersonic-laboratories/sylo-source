/**
 * The apps your Sylo is making right now, read from the tasks making them (client protocol, rule 172, capability `run_app`): a task that makes an app says so
 * from its start (`app.state === "building"`), names the app's id once its draft exists, and says `installed` once the app is among the person's apps. So an app
 * shows in the sidebar the moment it is asked for, and opening it while it is made says so (screens/(app)/apps/[id].tsx `Building`). Nothing about it is kept
 * in the apps record: it is not an app of the person's until it is installed, and a device must never write it there.
 *
 *   buildingApps(book, installed)              // the sidebar's rows: one for each task still making an app that is not installed yet
 *   buildingOf(book, { run, id }, installed)   // what an app's page shows for an app not installed yet: building, or the task that ended without it
 */
import { usePodApps, usePodOffered } from "@/apps/registry";
import { spoken } from "@/features/chat/app-card";
import { useBook, useRuns } from "@/features/things/run-link";
import type { RunBook } from "@/features/things/runs";
import { plainLine } from "@/fx/markdown";

export type BuildingApp = {
  /** The task making it: what its row and its page are keyed by, since the app has no id until its draft exists. */
  readonly runId: string;
  /** The app's id (`a-…`) once the draft is made. */
  readonly id?: string;
  /** Its id said as words while there is one, else the task's title. */
  readonly name: string;
};

/** The page address of an app that has no id yet: `_` is in no app's id, so no app of the person's can ever answer it. */
export const NO_ID_YET = "_making";

/** Where a row of the sidebar opens it: its own address once it has an id, and the task in the query either way, so the page knows which task to ask. */
export function buildingHref(app: BuildingApp): string {
  return `/apps/${app.id ?? NO_ID_YET}?run=${encodeURIComponent(app.runId)}`;
}

function nameOf(id: string | undefined, title: string): string {
  const said = id === undefined ? "" : spoken(id);
  // the task's title is a model's words: washed of emoji and marks like every other place one is drawn
  return said === "" ? plainLine(title) : said;
}

/**
 * One row for each task still making an app, in the order they started, until the app is among the person's apps. The task can say "installed" a moment before
 * the app reaches this device's list (they come apart): the row stays through that moment, so the app is never missing from the sidebar in between.
 */
export function buildingApps(book: RunBook, installed: ReadonlySet<string>): BuildingApp[] {
  const out: BuildingApp[] = [];
  for (const run of book.going) {
    const app = run.app;
    if (app === undefined || app.state === "failed") continue;
    if (app.state === "installed" && app.id === undefined) continue;
    if (app.id !== undefined && installed.has(app.id)) continue;
    out.push({ runId: run.runId, ...(app.id === undefined ? null : { id: app.id }), name: nameOf(app.id, run.title) });
  }
  return out;
}

export type Building =
  | { readonly state: "building"; readonly app: BuildingApp }
  /** The task ended and the app is not among the person's: the page says so and opens the task, which says why. */
  | { readonly state: "ended"; readonly runId: string; readonly name: string; readonly why?: string };

/** What the page of an app not installed yet shows: the task named in the address first, else a going task making an app of this id. Undefined: neither. */
export function buildingOf(book: RunBook, at: { run?: string | undefined; id: string }, installed: ReadonlySet<string>): Building | undefined {
  if (installed.has(at.id)) return undefined;
  const going = buildingApps(book, installed);
  const byRun = at.run === undefined ? undefined : going.find((each) => each.runId === at.run);
  const byId = going.find((each) => each.id === at.id);
  const app = byRun ?? byId;
  if (app !== undefined) return { state: "building", app };
  // an ended task that installed this app a moment before the app reaches this device's list: still on its way
  const arriving = book.ended.find(
    (each) => each.app?.state === "installed" && each.app.id !== undefined && !installed.has(each.app.id) && (each.runId === at.run || each.app.id === at.id),
  );
  if (arriving?.app?.id !== undefined)
    return { state: "building", app: { runId: arriving.runId, id: arriving.app.id, name: nameOf(arriving.app.id, arriving.title) } };
  // an ended task that was making this app (by the address's task, or by the app's id) and did not install it
  const ended = book.ended.find(
    (each) => each.app !== undefined && each.app.state !== "installed" && (each.runId === at.run || (each.app.id !== undefined && each.app.id === at.id)),
  );
  if (ended === undefined) return undefined;
  return {
    state: "ended",
    runId: ended.runId,
    name: nameOf(ended.app?.id, ended.title),
    ...(ended.app?.why === undefined ? null : { why: plainLine(ended.app.why) }),
  };
}

/**
 * The app a task made, once it is among the person's apps: where a page opened by the task's address (`/apps/_making?run=…`, before the app had an id) goes
 * when the app is ready. Undefined while it is still being made, or when the task made none.
 */
export function madeBy(book: RunBook, runId: string | undefined, installed: ReadonlySet<string>): string | undefined {
  if (runId === undefined) return undefined;
  const run = book.going.find((each) => each.runId === runId) ?? book.ended.find((each) => each.runId === runId);
  const id = run?.app?.id;
  return id !== undefined && installed.has(id) ? id : undefined;
}

/** The ids of the person's apps, for the two above. */
function useInstalled(): ReadonlySet<string> {
  const apps = usePodApps();
  return new Set(apps.map((each) => each.id));
}

/** The sidebar's building rows: none where apps can't be made here (the same rule as Create an app). */
export function useBuildingApps(): BuildingApp[] {
  const offered = usePodOffered();
  const installed = useInstalled();
  // why inside the read: rows held the same still left the sidebar's list drawing again, as a reader of the book, for every step of every task
  return useBook((book) => (offered ? buildingApps(book, installed) : NO_ROWS), sameBuilding, [offered, installed]);
}

const sameBuilding = (a: BuildingApp[], b: BuildingApp[]): boolean =>
  a.length === b.length && a.every((each, i) => each.runId === b[i]?.runId && each.id === b[i]?.id && each.name === b[i]?.name);

const NO_ROWS: BuildingApp[] = [];
let rows: BuildingApp[] = NO_ROWS;

/**
 * The rows held, while `next` says the same: the run book moves with every step of every task (a sync replays them all), and rows handed out anew
 * each time drew the whole apps list of the sidebar again for none of its rows changing.
 */
export function sameRows(next: BuildingApp[]): BuildingApp[] {
  if (!sameBuilding(next, rows)) rows = next;
  return rows;
}

/**
 * What an app's page shows while the app is not installed yet (screens/(app)/apps/[id].tsx), and `ready`: the id of the app the address's task made, once it
 * is installed, for a page that has to move to it (one opened before the app had an id).
 */
export function useBuilding(at: { run?: string | undefined; id: string }): { building: Building | undefined; ready: string | undefined } {
  const book = useRuns((s) => s.book);
  const installed = useInstalled();
  return { building: buildingOf(book, at, installed), ready: madeBy(book, at.run, installed) };
}
