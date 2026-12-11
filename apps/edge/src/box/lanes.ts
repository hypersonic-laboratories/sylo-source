// A task's own copy of a git repo on the computer (the commands spec, rules 122 and 124): a task that names a repo with `--in` works in a folder of its
// own, `<repo>.lane-<8 hex>`, copied from the repo at its first run, and `sylo computer land` puts its commits back into the repo by fast-forward only. This
// file is the record of who has which copy, and the order of the steps that open and land one; the jail decision that keeps the copies apart is
// `Computers.#gate`, which asks this record and decides there (N1), and the programs the steps send are the fixed ones of `lane-scripts.ts`.
//
// The steps never run git outside the folder whose `.git` it reads, never with the network, and never follow a link (N2, N4, N6): what they do beyond
// asking the box to run those programs is carry the folders' marks before a byte moves (N3). Nothing here deletes a folder (N5): an unlanded copy stays on
// the computer until the person removes it.
import { type ComputerLanding, ComputerRefused } from "@sylo/cli/context";
import {
  BUNDLES,
  baseScript,
  carryScript,
  isLaneName,
  type LaneStatus,
  landScript,
  laneable,
  openScript,
  outScript,
  readLaneStatus,
} from "@sylo/protocol/box/lane-scripts";
import { MAX_COMPUTER_SECONDS } from "@sylo/protocol/box/ops";

/** The record, kept so a restart between two calls of a task still maps its `--in` to its copy. No word of any content. */
export const LANES_KEY = "computer.lanes";

/** The seconds one step of a lane may run: the most the box gives a run, so a copy or a fetch of a repo near the size limit is not cut short. */
export const LANE_STEP_SECONDS = MAX_COMPUTER_SECONDS;

/** One task's way of working in one repo: in a copy of its own (`made`), or in the repo itself (the repo is not one that can be copied, or the task made it). */
export interface LaneEntry {
  readonly folder: string;
  readonly made: boolean;
}

/** Each task's repos by its run id, and the task that made a repo itself (it works in that repo directly, whatever the repo later is). */
interface LaneBook {
  readonly lanes: Readonly<Record<string, Readonly<Record<string, LaneEntry>>>>;
  readonly owners: Readonly<Record<string, string>>;
}

/** What the steps ask of the computer: three things, each made at the one place that decides them. */
export interface LaneSteps {
  /** A fixed program, run offline in ~/Sylo itself, outside the model's gate and with no git in it, for `LANE_STEP_SECONDS`; what it printed. */
  root(code: string): Promise<string>;
  /** A fixed program, run offline in `folder` through the jail decision, for `LANE_STEP_SECONDS`; `direct` names the repo itself, not the task's copy of it. What it printed. */
  inFolder(code: string, folder: string, direct: boolean): Promise<string>;
  /** Makes `to` hold every mark `from` holds (N3): called before any byte moves from `from` to `to`. */
  carry(from: string, to: string): void;
}

/** The folder a task's copy of `repo` is kept in: the repo's name and eight hexadecimal digits of the task's id, the same every time. */
export async function laneFolder(runId: string, repo: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(runId));
  const hex = [...new Uint8Array(digest).subarray(0, 4)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${repo}.lane-${hex}`;
}

export class Lanes {
  readonly #kv: Pick<SyncKvStorage, "get" | "put">;
  readonly #live: (runId: string) => boolean;

  /** `live` says whether a task is still running: a record of one that is not (its end was lost to a restart) is kept from no one. Records are only read through it, never pruned by it: a `Runs` that has not loaded yet says no task is running. */
  constructor(kv: Pick<SyncKvStorage, "get" | "put">, live: (runId: string) => boolean = () => true) {
    this.#kv = kv;
    this.#live = live;
  }

  #book(): LaneBook {
    const kept = this.#kv.get<LaneBook>(LANES_KEY);
    return { lanes: kept?.lanes ?? {}, owners: kept?.owners ?? {} };
  }

  #keep(book: LaneBook): void {
    this.#kv.put(LANES_KEY, book);
  }

  #set(runId: string, repo: string, entry: LaneEntry, owner = false): void {
    const book = this.#book();
    this.#keep({
      lanes: { ...book.lanes, [runId]: { ...(book.lanes[runId] ?? {}), [repo]: entry } },
      owners: owner ? { ...book.owners, [repo]: runId } : book.owners,
    });
  }

  /** Where a task's `--in` goes: its copy of the repo when it has one, else the folder named. */
  place(runId: string, named: string): { readonly folder: string; readonly lane?: { readonly folder: string; readonly repo: string } } {
    const entry = Object.hasOwn(this.#book().lanes[runId] ?? {}, named) ? this.#book().lanes[runId]?.[named] : undefined;
    return entry?.made === true ? { folder: entry.folder, lane: { folder: entry.folder, repo: named } } : { folder: named };
  }

  /** Whether a task may name the folder: any folder but a copy that is another task's (N1). */
  may(runId: string, folder: string): boolean {
    return !isLaneName(folder) || this.#opened(runId).includes(folder);
  }

  /** The copies a task has made. */
  #opened(runId: string): string[] {
    return Object.values(this.#book().lanes[runId] ?? {})
      .filter((entry) => entry.made)
      .map((entry) => entry.folder);
  }

  /** The copies of every other task that is still running and has one, sorted, once each: the folders a run of this task that sees all of ~/Sylo is kept from (N1). */
  hiddenFrom(runId: string): string[] {
    const others = Object.entries(this.#book().lanes)
      .filter(([id]) => id !== runId && this.#live(id))
      .flatMap(([, repos]) => Object.values(repos))
      .filter((entry) => entry.made)
      .map((entry) => entry.folder);
    return [...new Set(others)].sort();
  }

  /** What a run of this task that names no folder is kept from: the others' copies, and the repos the task has a copy of itself, which move only by land (N2). */
  unseenBy(runId: string): string[] {
    const own = Object.entries(this.#book().lanes[runId] ?? {})
      .filter(([, entry]) => entry.made)
      .map(([repo]) => repo);
    return [...new Set([...this.hiddenFrom(runId), ...own])].sort();
  }

  /** The task ended, however it ended: its record goes, and the repos it made are copied by the next task that names them. The folders stay. */
  end(runId: string): void {
    const book = this.#book();
    if (!Object.hasOwn(book.lanes, runId) && !Object.values(book.owners).includes(runId)) {
      return;
    }
    const { [runId]: _ended, ...lanes } = book.lanes;
    const owners = Object.fromEntries(Object.entries(book.owners).filter(([, id]) => id !== runId));
    this.#keep({ lanes, owners });
  }

  /**
   * Before a task's first run in `repo` (and again after the computer started anew, which may have come back without it): makes the task's copy of the repo
   * and records it. A repo that is not a plain git repo under 512 MiB, or is not there (the task makes it, and works in it itself), is run in as it always
   * was. A folder in the copy's place that the record does not know is refused, never used.
   */
  async open(runId: string, repo: string, fresh: boolean, steps: LaneSteps): Promise<void> {
    if (!laneable(repo)) {
      return;
    }
    const book = this.#book();
    if (book.owners[repo] === runId) {
      return;
    }
    const have = Object.hasOwn(book.lanes[runId] ?? {}, repo) ? book.lanes[runId]?.[repo] : undefined;
    // A copy is looked for again after the computer started anew, which may have come back without it; a repo the task works in itself is not a copy to look for.
    if (have !== undefined && (!fresh || !have.made)) {
      return;
    }
    const known = have?.made === true;
    const folder = known ? have.folder : await laneFolder(runId, repo);
    // The copy takes the repo's marks before it is made, so no byte of the repo is ever in an unmarked folder.
    steps.carry(repo, folder);
    const opened = readLaneStatus(await steps.root(openScript(repo, folder, known)));
    switch (opened?.status) {
      case "made":
      case "have":
        this.#set(runId, repo, { folder, made: true });
        return;
      case "no_repo":
        // A repo that was not there is the task's own to make: later tasks copy it.
        this.#set(runId, repo, { folder: repo, made: false }, opened.missing === true);
        return;
      case "too_large":
        this.#set(runId, repo, { folder: repo, made: false });
        return;
      default:
        throw new ComputerRefused("unavailable");
    }
  }

  /**
   * Puts the task's commits in its copy of `repo` into the repo, in four steps that each run where the files they read are: the copy's commits are bundled in
   * the copy, the bundle is carried to the repo's `.git`, the repo takes it in and moves by fast-forward only, and, when the repo has moved on, its latest is
   * carried into the copy as branch `sylo/base`. Every step is offline; the marks go first (N3). The words come from here, never from git.
   */
  async land(runId: string, repo: string, steps: LaneSteps): Promise<ComputerLanding> {
    const book = this.#book();
    const entry = Object.hasOwn(book.lanes[runId] ?? {}, repo) ? book.lanes[runId]?.[repo] : undefined;
    if (entry === undefined || !entry.made) {
      return { kind: "no_lane" };
    }
    const folder = entry.folder;
    const out = said(await steps.inFolder(outScript(), folder, false));
    if (out.status === "dirty") {
      return { kind: "dirty" };
    }
    if (out.status === "nothing") {
      return { kind: "nothing" };
    }
    if (out.status !== "ready") {
      throw new ComputerRefused("unavailable");
    }
    steps.carry(folder, repo);
    const copied = said(await steps.root(carryScript({ folder, file: BUNDLES.out }, { folder: repo, file: BUNDLES.in })));
    if (copied.status !== "copied") {
      throw new ComputerRefused("unavailable");
    }
    const landed = said(await steps.inFolder(landScript(folder), repo, true));
    if (landed.status === "landed" && landed.sha !== undefined) {
      return { kind: "landed", sha: landed.sha };
    }
    if (landed.status === "repo_dirty") {
      return { kind: "repo_dirty" };
    }
    if (landed.status !== "behind") {
      throw new ComputerRefused("unavailable");
    }
    steps.carry(repo, folder);
    const base = said(await steps.root(carryScript({ folder: repo, file: BUNDLES.base }, { folder, file: BUNDLES.base })));
    if (base.status !== "copied" || said(await steps.inFolder(baseScript(), folder, false)).status !== "fetched") {
      throw new ComputerRefused("unavailable");
    }
    return { kind: "behind" };
  }
}

/** What a step printed, or nothing it said. */
function said(output: string): LaneStatus {
  return readLaneStatus(output) ?? { status: "silent" };
}
