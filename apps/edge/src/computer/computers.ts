// Your Sylo's computer (docs/specs/commands/v1.md, rules 122 to 129): the person's browser box, through the computer's calls of the
// browser-box spec (its rules 160 to 166). Each `sylo computer` call starts the box when none runs and holds it with a `computer` hold for as
// long as it works; the box's life books and caps its time, so nothing here books. The calls go one at a time, whichever task made them, as
// the box holds a run's output and a file taken for the parts that follow (rule 160). What it keeps is content-free: each task's time on the
// computer and the start of the box it last called, and whether the box holds content from outside (`BOX_KEY`). A job (rule 195 of the browser-box spec, rule 226 of the commands) goes on after its call: it is
// held by a `job` hold of its own and noted here, in a record of ids alone, until it ends, when the conversation is told once (`tick`).

import { OUTPUT_LINE, printedText } from "@sylo/cli/computer";
import {
  type BrowserAnswer,
  type Computer,
  type ComputerEdited,
  type ComputerJail,
  type ComputerJob,
  type ComputerLanding,
  type ComputerLane,
  type ComputerListing,
  type ComputerProgramInput,
  ComputerRefused,
  type ComputerRun,
  type ComputerTaken,
} from "@sylo/cli/context";
import type { Work } from "@sylo/loop/hosts";
import type { LateCommand } from "@sylo/loop/sylo-tool";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { isolated, laneable } from "@sylo/protocol/box/lane-scripts";
import {
  type BoxComputerJob,
  type BoxComputerRun,
  BUDGET_GRACE_MS,
  boxCallBudgetMs,
  boxCommandCode,
  COMPUTER_EDIT_MINOR,
  COMPUTER_FOLDER_NAME,
  COMPUTER_JAIL_MINOR,
  COMPUTER_PART_BYTES,
  MAX_COMPUTER_HIDDEN,
  MAX_COMPUTER_PUT_BYTES,
  MAX_COMPUTER_STREAM_BYTES,
  readBoxComputerEdit,
  readBoxComputerFiles,
  readBoxComputerJobStarted,
  readBoxComputerJobs,
  readBoxComputerPut,
  readBoxComputerPutKept,
  readBoxComputerRun,
  readBoxComputerStream,
  readBoxComputerTaken,
  runReadOutside,
  STREAM_PUT_MINOR,
} from "@sylo/protocol/box/ops";
import { HomeNotReady, type HomeReadiness, RESTORE_WAIT_MS } from "../box/home.ts";
import { LANE_STEP_SECONDS, type LaneSteps, Lanes } from "../box/lanes.ts";
import type { BoxHolds, BoxStatus } from "../box/life.ts";
import type { BoxEndpoint } from "../box/platform.ts";
import type { BoxBridge } from "../box-host.ts";
import type { Log } from "../log.ts";

/** A task's runs together (rule 126). */
export const TASK_RUN_MS = 30 * 60 * 1000;
/** How long before its slice ends a call stops waiting for the home's restore, so its own calls to the box still fit. */
const RESTORE_MARGIN_MS = 90_000;
/** Each job's note, by the start of the box it runs in and its id there: kept, so a restart between a job's end and the telling still tells it. */
const JOBS_KEY = "computer.jobs";
/** How long a call waits for the box's connection before the jail is decided. */
const CONNECT_MS = 30_000;
/** How often, while a job goes, the jobs are looked at; the box's alarm comes at least every four minutes besides. */
export const JOB_LOOK_MS = 60_000;
/** Each task's use of the computer, by its run id: kept, so a restart between two calls still counts its time and knows a fresh box. */
const TASKS_KEY = "computer.tasks";
/**
 * Whether the box holds content from outside, and the start of the box it was last settled for: kept, so a restart, a turn that ends and the box's
 * parking and coming back with its home all leave it as it was (rule 122). No word of the content.
 */
const BOX_KEY = "computer.box";
/**
 * What each workspace (one top-level folder of ~/Sylo, or the root, `""`) holds, kept beside `BOX_KEY` and settled with the box's start as it is: `outside`
 * when content from outside may sit there, `steered` when work that read some wrote there. No word of the content.
 */
const FOLDERS_KEY = "computer.folders";
/**
 * The start of the box that said it could not build a jail for a run (`refused` `unsupported`, `no_jail`): kept, so that start takes its runs as a box below
 * `COMPUTER_JAIL_MINOR` does; a box that starts again is tried afresh.
 */
const JAIL_KEY = "computer.jail";

export interface ComputersParts {
  /** The box's life: a `computer` hold for each call, which starts the box when none runs, and a `job` hold for each job that goes on. */
  readonly box: BoxHolds & { endpoint(): BoxEndpoint | undefined };
  /** The chat that started a job hears how it ended (`read` is called once a turn has taken it); absent where no conversation hears. */
  readonly told?: (late: LateCommand, thread: string | undefined, read: () => void) => void;
  /** The same chat hears that a job's end was not seen, as it hears a result a restart lost: it may or may not have finished. */
  readonly lost?: (command: string, thread: string | undefined, read: () => void) => void;
  /** Asks for the object's alarm at `at`, when the next look at the jobs is due. */
  readonly wakeAt?: (at: number) => void;
  readonly bridge: Pick<BoxBridge, "browser" | "ended"> & {
    /** The minor the box said hello on; undefined before any did. */
    readonly minor?: number | undefined;
    /** Whether a box is connected now; when it is not, a call connects first (`ready`), and its minor is read after. Absent where the minor is always known. */
    readonly connected?: boolean | undefined;
    ready?(signal: AbortSignal): Promise<unknown>;
  };
  readonly storage: { readonly kv: Pick<SyncKvStorage, "get" | "put"> };
  /** The box's home kept between starts: restored before a start's first call; none where no home is kept. */
  readonly home?: ComputerHome;
  readonly now: () => number;
  readonly log: Log;
  /** Whether a task is still running; absent where every task counts as running. A lane record of one that is not is not kept from anyone. */
  readonly live?: (runId: string) => boolean;
}

/** What a computer call asks of the box's home (the browser-box spec, rules 171 to 180). */
export interface ComputerHome {
  /** The start's home restored, or why not, waited for until `deadline`; throws `HomeNotReady` when no device opens it or it is still coming. */
  ready(deadline: number): Promise<HomeReadiness>;
  /** A call holds the box, so the home may change. */
  touched(): void;
  /** The home's last backup was refused for its size. */
  tooLarge(): boolean;
}

/** Where a task's call is made: the end of the alarm slice it runs in, which the box's calls must end before. */
export interface ComputerPlace {
  sliceEndsAt(): number | undefined;
  /** The Hub app whose task makes the calls, whose work the box's seconds they keep it up are too; none for the person's own. */
  readonly app?: string | undefined;
  /** Whether the work is limited (it read something from outside, or is not the person's own words alone), read at each call; absent, nothing is. */
  readonly limited?: (() => boolean) | undefined;
}

/** A job as this object notes it: where it runs, who started it, and the hold it keeps the box up with. No word of its code or output. */
interface JobNote {
  readonly id: string;
  /** The start of the box it runs in: a job of an earlier start has ended with the box. */
  readonly start: string;
  readonly holder: string;
  /** The work that started it: only a listing by that work settles it (a listing by any other leaves its end to be told). */
  readonly owner: string;
  /** The chat it was started in, which hears how it ended; none for the main chat. */
  readonly thread?: string;
  /** Set for a job that ran offline, in `folder` (none: ~/Sylo): its latest output is outside content only when that folder holds some. A job without it had the network. */
  readonly offline?: true;
  readonly folder?: string;
}

/** What one task's use of the computer keeps: its runs' time together, and when the box it last called started. */
interface TaskUse {
  readonly ranMs: number;
  readonly boxStartedAt?: number;
}

/** What the box is known to hold: content that came from outside (a program's fetch, a job, a put document, a download), sticky until the box starts empty. */
interface BoxContent {
  readonly outside: boolean;
  /** The start of the box this was last settled for; a start since, with an empty home, holds none of it. */
  readonly start?: string;
}

/** What a workspace holds (see `FOLDERS_KEY`). */
interface FolderMark {
  readonly outside?: true;
  readonly steered?: true;
}

/** The workspaces' marks, and the start of the box they were last settled for, as `BoxContent` is. */
interface FolderContent {
  readonly marks: Readonly<Record<string, FolderMark>>;
  readonly start?: string;
}

/** The kind of run the one boundary chose, the members that go to the box with the code, the workspace it works in (`""`: ~/Sylo) and the ones kept out of its sight. */
interface Gate {
  /** Absent where the box does not jail runs: the run is the old one. */
  readonly jail: ComputerJail | undefined;
  readonly args: Readonly<Record<string, string>>;
  readonly folder: string;
  readonly hidden: readonly string[];
  /** Sylo's own fixed command (`sylo-mcp list`): not the model's code, so no workspace's mark is read into its output. */
  readonly fixed?: true;
  /** The task's own copy of the repo the run was asked to work in, which `folder` then is. */
  readonly lane?: ComputerLane;
}

/**
 * The task a call is made for, when it has copies of its own (a conversation's turn works in a repo itself, and has none): which copies are its own
 * (N1). `direct` is a land's step in the repo itself, which a task's `--in <repo>` never reaches while it has a copy.
 */
interface LaneWho {
  readonly runId: string;
  readonly direct?: true;
}

/** The box answered that it could not build the jail: nothing ran. Thrown inside a call to decide it again; never leaves it. */
class NoJail extends Error {}

/** Whether a box's answer is the refusal of a run whose jail could not be built (browser-box spec, rule 161). */
const noJail = (answer: BrowserAnswer): boolean => answer.outcome === "refused" && answer.code === "unsupported" && answer.detail === "no_jail";

type Call = (op: string, args: Readonly<Record<string, string | number>>) => Promise<BrowserAnswer>;
/** A running box, and where its home stands for this call. */
type Held = Extract<BoxStatus, { state: "running" }> & { readonly home: HomeReadiness };

export class Computers {
  readonly #parts: ComputersParts;
  /** One call at a time, whichever task made it: a run's output and a file taken are the box's last, until their parts are taken. */
  #queue: Promise<unknown> = Promise.resolve();
  #calls = 0;
  /** The calls waiting or going: a look at the jobs waits for none of them and comes again when they are done. */
  #going = 0;
  /** The jobs whose end a turn has been handed and has not yet read: not told twice. */
  readonly #telling = new Set<string>();
  /** Which task works in which copy of which repo (`LANES_KEY`). */
  readonly #lanes: Lanes;

  constructor(parts: ComputersParts) {
    this.#parts = parts;
    this.#lanes = new Lanes(parts.storage.kv, parts.live);
  }

  /** A background task's view of the computer: the person's box, started at a call when none runs. */
  forRun(runId: string, place: ComputerPlace, thread: () => string | undefined = () => undefined, byChat = false): Computer {
    // A task owns the jobs it started; a conversation's turns own them together (each turn is a run id of its own), so a later turn that
    // lists a job its chat started has seen it, and its end is not told again.
    const owner = (): string => (byChat ? `chat:${thread() ?? ""}` : runId);
    // The box's seconds a call or a job keeps it up are the work of the Hub app whose task made it, or the person's own (a conversation's turn, or a task of theirs).
    const whose = byChat ? undefined : place.app;
    // A task works in a copy of its own of each repo it names with `--in`; a conversation's turn in the repo itself.
    const who: LaneWho | undefined = byChat ? undefined : { runId };
    return {
      run: (input) =>
        this.#serial(runId, whose, place, "run", async (call, status) =>
          this.#run(runId, status, call, await this.#laned(who, status, call, input, place), place, who),
        ),
      list: () => this.#serial(runId, whose, place, "files", (call) => this.#list(call, who === undefined ? [] : this.#lanes.hiddenFrom(who.runId))),
      put: (name, bytes) => this.#serial(runId, whose, place, "put", (call) => this.#put(call, name, bytes, limitedNow(place))),
      take: (path, maxBytes) => {
        const at = this.#pathOf(who, path);
        return at === undefined
          ? Promise.resolve<ComputerTaken>({ kind: "missing" })
          : this.#serial(runId, whose, place, "take", async (call) => this.#marked(await this.#take(call, at, maxBytes), at, who));
      },
      write: (path, bytes) => {
        const at = this.#pathOf(who, path);
        return at === undefined
          ? Promise.reject(new ComputerRefused("unavailable"))
          : this.#serial(runId, whose, place, "write", (call) => this.#put(call, at, bytes, limitedNow(place), true));
      },
      edit: (path, before, after) => {
        const at = this.#pathOf(who, path);
        return at === undefined
          ? Promise.resolve<ComputerEdited>({ kind: "missing" })
          : this.#serial(runId, whose, place, "edit", (call) => this.#edit(call, at, { before, after }, limitedNow(place)));
      },
      land: (repo) =>
        who === undefined
          ? Promise.resolve<ComputerLanding>({ kind: "no_lane" })
          : this.#serial(runId, whose, place, "land", (call, status) => this.#land(who, status, call, repo, place)),
      // The chat is read when the call is made, not when its turn in the queue comes: a turn stopped while it waited behind a run is not the next one's.
      start: (input) => {
        const chat = thread();
        const owned = owner();
        return this.#serial(runId, whose, place, "job", async (call, status) =>
          this.#start(runId, whose, owned, chat, status, call, await this.#laned(who, status, call, input, place), place, who),
        );
      },
      jobs: () => {
        const owned = owner();
        return this.#serial(runId, whose, place, "jobs", (call) => this.#jobs(owned, call));
      },
      stop: (id) => {
        const owned = owner();
        return this.#serial(runId, whose, place, "stop", (call) => this.#stopJob(owned, call, id));
      },
      ...(place.limited === undefined ? {} : { limited: place.limited }),
    };
  }

  /** The task ended, however it ended: what was kept of its use goes. The box parks on its own once nothing holds it. */
  end(runId: string): void {
    this.#lanes.end(runId);
    const tasks = this.#tasks();
    if (runId in tasks) {
      const { [runId]: _ended, ...rest } = tasks;
      this.#parts.storage.kv.put(TASKS_KEY, rest);
    }
  }

  #serial<T>(runId: string, whose: string | undefined, place: ComputerPlace, op: string, work: (call: Call, status: Held) => Promise<T>): Promise<T> {
    this.#going += 1;
    const next = this.#queue.then(
      () => this.#held(runId, whose, place, op, work),
      () => this.#held(runId, whose, place, op, work),
    );
    this.#queue = next.catch(() => undefined);
    return next.finally(() => {
      this.#going -= 1;
    });
  }

  // The box held for the call, from its start to its answer, so it doesn't park under a run (rule 126); the hold dropped however it ends.
  async #held<T>(runId: string, whose: string | undefined, place: ComputerPlace, op: string, work: (call: Call, status: Held) => Promise<T>): Promise<T> {
    this.#calls += 1;
    const holder = `computer-${runId}-${this.#calls}`;
    const started = this.#parts.now();
    try {
      const status = await this.#parts.box.takeHold("computer", holder, whose);
      if (status.state !== "running") {
        throw refusalOf(status);
      }
      const home = await this.#home(place);
      this.#settleContent(home);
      const hosts: Work = { id: holder, origin: "task", sliceEndsAt: () => place.sliceEndsAt(), asking: () => undefined };
      const call: Call = (name, args) =>
        this.#parts.bridge.browser(hosts).call({ op: name, args }, { signal: AbortSignal.timeout((boxCallBudgetMs(name, args) ?? 0) + 2 * BUDGET_GRACE_MS) });
      return await work(call, { ...status, home });
    } catch (error) {
      const refused = error instanceof ComputerRefused ? error : new ComputerRefused("unavailable", { cause: error });
      this.#parts.log("computer.call", { op, outcome: refused.reason, ms: this.#parts.now() - started });
      throw refused;
    } finally {
      this.#parts.bridge.ended(holder);
      await this.#parts.box.dropHold("computer", holder);
    }
  }

  // Before a start's first call the home comes back (rule 126): waited for until shortly before the slice ends, or a few minutes at most.
  async #home(place: ComputerPlace): Promise<HomeReadiness> {
    const home = this.#parts.home;
    if (home === undefined) {
      return "plain";
    }
    home.touched();
    const now = this.#parts.now();
    const sliceEnd = place.sliceEndsAt();
    const deadline = Math.min(now + RESTORE_WAIT_MS, sliceEnd === undefined ? Number.POSITIVE_INFINITY : sliceEnd - RESTORE_MARGIN_MS);
    try {
      return await home.ready(deadline);
    } catch (error) {
      throw error instanceof HomeNotReady ? new ComputerRefused(error.reason, { cause: error }) : error;
    }
  }

  async #run(
    runId: string,
    status: Held,
    call: Call,
    input: ComputerProgramInput & { readonly seconds: number },
    place: ComputerPlace,
    who?: LaneWho,
  ): Promise<ComputerRun> {
    const use = this.#tasks()[runId] ?? { ranMs: 0 };
    if (use.ranMs >= TASK_RUN_MS) {
      throw new ComputerRefused("task_time");
    }
    // A box that started again since this task's last call holds none of what that call left in ~/Sylo (rule 123's first line).
    const fresh = use.boxStartedAt !== undefined && use.boxStartedAt !== status.startedAt;
    const marks = this.#parts.storage.kv.get<FolderContent>(FOLDERS_KEY);
    // A box that says it cannot build the jail ran nothing: that start is then one that does not jail (`#gate`), and the run is decided again, once, as if it
    // were the first. The marks the first decision made are taken back, charged nothing and added none.
    for (let tries = 0; ; tries++) {
      try {
        return await this.#attempt(runId, status, call, input, place, use, fresh, who);
      } catch (error) {
        if (!(error instanceof NoJail)) {
          throw error;
        }
        if (tries > 0) {
          throw new ComputerRefused("unavailable", { cause: error });
        }
        if (marks !== undefined) {
          this.#parts.storage.kv.put(FOLDERS_KEY, marks);
        }
      }
    }
  }

  async #attempt(
    runId: string,
    status: Held,
    call: Call,
    input: ComputerProgramInput & { readonly seconds: number },
    place: ComputerPlace,
    taskUse: TaskUse,
    fresh: boolean,
    who?: LaneWho,
  ): Promise<ComputerRun> {
    // The one boundary (rule 122): which kind of run this is, decided here and nowhere else, and marked before anything is sent.
    const gate = await this.#gate(input, place, who);
    // A box that holds content from outside makes whatever a full run prints of it the model's outside reading, though nothing arrived while the program
    // ran; an offline run sees only its workspaces, so only their marks count for it. A run on a box that does not jail sees all of ~/Sylo, as a full one.
    const carried =
      gate.jail?.kind === "offline"
        ? this.#seen(gate.folder, gate.hidden)
        : this.#content()?.outside === true || (gate.fixed !== true && this.#seen(gate.folder, gate.hidden));
    // The box has taken content in unless it said, in a whole answer, that it took next to none: any call that ends another way (a lost answer, an
    // output not gathered, a refusal after the code went) may have run the program, so it is marked as one that did. An offline run takes none in.
    let brought = gate.jail?.kind !== "offline";
    try {
      const { ran, output } = await this.#executed(runId, taskUse, status, call, input, gate);
      brought = gate.jail?.kind !== "offline" && runReadOutside(ran);
      this.#parts.log("computer.call", {
        op: "run",
        ms: ran.ms,
        exit: ran.exit,
        stopped: ran.stopped,
        bytes: output.length,
        outside: brought || carried,
        jail: gate.jail?.kind,
      });
      return {
        fresh,
        ...this.#kept(fresh, status),
        ...(gate.jail === undefined ? {} : { jail: gate.jail }),
        ...(gate.lane === undefined ? {} : { lane: gate.lane }),
        ms: ran.ms,
        exitCode: ran.stopped ? undefined : ran.exit,
        output,
        outside: brought || carried,
      };
    } catch (error) {
      // Nothing ran, so nothing came in.
      brought &&= !(error instanceof NoJail);
      throw error;
    } finally {
      if (brought) {
        this.markBox();
        this.#markFolder(gate.folder, "outside");
      }
    }
  }

  /**
   * The minor the box speaks, which the jail depends on: read from the connection the box said hello on, made first when none is open (as the call
   * would), since a minor kept from an earlier start may not be this box's. Before any box said hello, the one this deployment starts is the one built
   * with it, which speaks `BOX_MINOR`.
   */
  async #boxMinor(): Promise<number> {
    const bridge = this.#parts.bridge;
    if (bridge.connected === false && bridge.ready !== undefined) {
      await bridge.ready(AbortSignal.timeout(CONNECT_MS));
    }
    return bridge.minor ?? BOX_MINOR;
  }

  /** Whether this start of the box builds jails: it speaks `COMPUTER_JAIL_MINOR` and has not said it could not (`JAIL_KEY`). */
  async #jails(): Promise<boolean> {
    if ((await this.#boxMinor()) < COMPUTER_JAIL_MINOR) {
      return false;
    }
    const broken = this.#parts.storage.kv.get<{ readonly start?: string }>(JAIL_KEY);
    return broken === undefined || broken.start !== this.#parts.box.endpoint()?.start;
  }

  /** This start of the box could not build a jail for a run: its runs are decided as a box's below the jail minor are, until it starts again. */
  #noJail(): void {
    const start = this.#parts.box.endpoint()?.start;
    this.#parts.storage.kv.put(JAIL_KEY, start === undefined ? {} : { start });
  }

  /**
   * Whether work written by limited work may be in what a run on a box without a jail sees: it sees all of ~/Sylo, so the root's mark, the named workspace's
   * and, with none named, any workspace's all count.
   */
  steered(folder?: string): boolean {
    const marks = this.#folders();
    if (steeredIn(marks, "") || (folder !== undefined && steeredIn(marks, folder))) {
      return true;
    }
    return folder === undefined && Object.keys(marks).some((name) => steeredIn(marks, name));
  }

  /**
   * The jail decision (rule 122), made for every program that starts on the box and by nothing else. Offline is the default: a run goes with the network and
   * the box user's sessions only when it asked (`network`), the work is not limited, and the workspace it works in was not written by limited work. A limited
   * lane's run goes offline instead of being refused, and its workspace is marked `steered` before anything is sent, so a failure after the box began leaves
   * it marked. A box that does not jail runs (below `COMPUTER_JAIL_MINOR`, or a start that could not build one) takes no such run: limited work gets the old
   * refusal, and clean work the old run unless ~/Sylo holds what limited work wrote, which such a run would read and carry out with the box user's sessions.
   */
  async #gate(input: Pick<ComputerProgramInput, "folder" | "network" | "fixed">, place: ComputerPlace, who?: LaneWho): Promise<Gate> {
    if (input.folder !== undefined && !COMPUTER_FOLDER_NAME.test(input.folder)) {
      throw new ComputerRefused("unavailable");
    }
    const { named, lane } = this.#placed(input.folder, who);
    const folder = named ?? "";
    // Sylo's own command that starts nothing the model wrote (`sylo-mcp list`) runs as it always did: it reads the registry in the box user's home.
    if (input.fixed === true && input.folder === undefined) {
      return { jail: undefined, args: {}, folder, hidden: [], fixed: true };
    }
    const lanes = this.#unseen(named, who);
    const jails = await this.#jails();
    // (Read after the wait for the box, so the decision holds the latest word on the work.)
    const limited = limitedNow(place);
    if (!jails) {
      if (limited || this.steered(named)) {
        throw new ComputerRefused("limited");
      }
      if (named !== undefined) {
        throw new ComputerRefused("no_folders");
      }
      return { jail: undefined, args: {}, folder, hidden: [] };
    }
    if (limited) {
      this.#markFolder(folder, "steered");
      return laned(offlineIn(named, "limited", lanes), lane);
    }
    return laned(input.network === true ? this.#withNetwork(named, lanes) : offlineIn(named, "default", lanes), lane);
  }

  /**
   * Where a task's `--in` goes (N1): another task's copy is refused, and `--in <repo>` is the task's copy of it while it has one. A conversation's turn, and a
   * land's step in the repo itself (`direct`), work in the folder they named.
   */
  #placed(named: string | undefined, who: LaneWho | undefined): { readonly named: string | undefined; readonly lane?: ComputerLane } {
    if (who === undefined || named === undefined) {
      return { named };
    }
    if (!this.#lanes.may(who.runId, named)) {
      throw new ComputerRefused("unavailable");
    }
    if (who.direct === true) {
      return { named };
    }
    const placed = this.#lanes.place(who.runId, named);
    return { named: placed.folder, ...(placed.lane === undefined ? {} : { lane: placed.lane }) };
  }

  /** The copies of other tasks that a run of a task that sees all of ~/Sylo is kept from; it is refused when they are more than the box takes (N1). */
  #unseen(named: string | undefined, who: LaneWho | undefined): readonly string[] {
    const lanes = who === undefined || named !== undefined ? [] : this.#lanes.unseenBy(who.runId);
    if (lanes.length > MAX_COMPUTER_HIDDEN) {
      throw new ComputerRefused("unavailable");
    }
    return lanes;
  }

  /** A clean lane's run that asked for the network: with it, unless the root or the folder was written by limited work; the folders that were are kept out of its sight. */
  #withNetwork(named: string | undefined, lanes: readonly string[] = []): Gate {
    const folder = named ?? "";
    const marks = this.#folders();
    if (steeredIn(marks, "") || steeredIn(marks, folder)) {
      return offlineIn(named, "steered", lanes);
    }
    if (named !== undefined) {
      return { jail: { kind: "full" }, args: { folder: named }, folder, hidden: [] };
    }
    const steered = Object.keys(marks)
      .filter((name) => name !== "" && steeredIn(marks, name))
      .sort();
    // Other tasks' copies are kept out of sight beside the steered folders, but the person is told of the steered ones only.
    const hidden = [...new Set([...steered, ...lanes])].sort();
    if (hidden.length > MAX_COMPUTER_HIDDEN) {
      return offlineIn(named, "crowded", lanes);
    }
    return hidden.length === 0
      ? { jail: { kind: "full" }, args: {}, folder, hidden }
      : { jail: steered.length === 0 ? { kind: "full" } : { kind: "full", hidden: steered }, args: { hidden: hidden.join("/") }, folder, hidden };
  }

  /**
   * Before a task's run or job in a repo it names with `--in`: its own copy of the repo is there (`Lanes.open`), made at the first run and looked for again after
   * the box started anew. The jail decision maps the name to the copy; this only makes sure there is one. A conversation's turn, a box that does not jail and a
   * name that is not a repo's change nothing.
   */
  async #laned<T extends { readonly folder?: string | undefined }>(
    who: LaneWho | undefined,
    status: Held,
    call: Call,
    input: T,
    place: ComputerPlace,
  ): Promise<T> {
    if (who === undefined || input.folder === undefined || !laneable(input.folder) || !(await this.#jails())) {
      return input;
    }
    const use = this.#tasks()[who.runId];
    const fresh = use?.boxStartedAt !== undefined && use.boxStartedAt !== status.startedAt;
    await this.#lanes.open(who.runId, input.folder, fresh, this.#laneSteps(who, status, call, place));
    return input;
  }

  /** `sylo computer land`: one call of the computer, as every other, whose steps are the lane's (`Lanes.land`). */
  async #land(who: LaneWho, status: Held, call: Call, repo: string, place: ComputerPlace): Promise<ComputerLanding> {
    if (!COMPUTER_FOLDER_NAME.test(repo)) {
      throw new ComputerRefused("unavailable");
    }
    if (!(await this.#jails())) {
      throw new ComputerRefused("unavailable");
    }
    return this.#lanes.land(who.runId, repo, this.#laneSteps(who, status, call, place));
  }

  /** What the lane's steps ask of the computer: each through the one place that decides it. */
  #laneSteps(who: LaneWho, status: Held, call: Call, place: ComputerPlace): LaneSteps {
    return {
      root: (code) => this.#fixedRoot(call, code),
      // Through the jail decision: the folder is offline there, and a limited task's marks it as it does any run.
      inFolder: async (code, folder, direct) => {
        const ran = await this.#run(
          who.runId,
          status,
          call,
          { code, language: "python", seconds: LANE_STEP_SECONDS, folder, network: false, fixed: true },
          place,
          direct ? { ...who, direct: true } : who,
        );
        return new TextDecoder().decode(ran.output);
      },
      carry: (from, to) => this.#carryMarks(from, to),
    };
  }

  /**
   * One of Sylo's own fixed programs (`lane-scripts.ts`), run offline in ~/Sylo itself and outside the model's gate: it starts no program on the data it
   * copies, so what it needs of the jail decision is only that it is offline. What it printed.
   */
  async #fixedRoot(call: Call, code: string): Promise<string> {
    // Under the isolated interpreter (`isolated`), so nothing in the box user's home runs inside the one program that sees every folder.
    const answer = await sendCode(call, { code: isolated(code), language: "shell", seconds: LANE_STEP_SECONDS }, false, { offline: "yes" });
    if (noJail(answer)) {
      this.#noJail();
      throw new ComputerRefused("unavailable");
    }
    const ran = answer.outcome === "done" ? readBoxComputerRun(answer.text) : undefined;
    if (ran === undefined) {
      throw new ComputerRefused(answer.outcome === "lost" || answer.outcome === "failed" ? "interrupted" : "unavailable");
    }
    const output = await this.#gathered(call, "computer_output", ran.size, ran.parts);
    if (output === undefined) {
      throw new ComputerRefused("interrupted");
    }
    return new TextDecoder().decode(output);
  }

  /** Makes `to` hold every mark `from` does, before any byte moves from one to the other (N3). */
  #carryMarks(from: string, to: string): void {
    const marks = this.#folders();
    const held = Object.hasOwn(marks, from) ? marks[from] : undefined;
    if (held?.outside === true) {
      this.#markFolder(to, "outside");
    }
    if (held?.steered === true) {
      this.#markFolder(to, "steered");
    }
  }

  /** The path a task's `--take` reads: in its own copy where it names a repo it has one of, and nothing at all of another task's (N1). */
  #pathOf(who: LaneWho | undefined, path: string): string | undefined {
    const first = path.split("/")[0] ?? "";
    if (who === undefined || !this.#lanes.may(who.runId, first)) {
      return who === undefined ? path : undefined;
    }
    const placed = this.#lanes.place(who.runId, first);
    return placed.folder === first ? path : `${placed.folder}${path.slice(first.length)}`;
  }

  /** The code sent, its answer read and its output gathered; throws the refusal the model reads for any end that is not a whole answer. */
  async #executed(
    runId: string,
    taskUse: TaskUse,
    status: Held,
    call: Call,
    input: { readonly code: string; readonly language: string; readonly seconds: number },
    gate: Gate,
  ): Promise<{ readonly ran: BoxComputerRun; readonly output: Uint8Array }> {
    const answer = await sendCode(call, input, false, gate.args);
    if (noJail(answer)) {
      this.#noJail();
      throw new NoJail();
    }
    const ran = answer.outcome === "done" ? readBoxComputerRun(answer.text) : undefined;
    this.#keep(runId, { ranMs: taskUse.ranMs + (ran?.ms ?? input.seconds * 1000), boxStartedAt: status.startedAt });
    if (answer.outcome !== "done") {
      throw new ComputerRefused(
        boxCommandCode("computer_run", answer.outcome, answer.outcome === "lost" ? undefined : answer.code) === "interrupted" ? "interrupted" : "unavailable",
      );
    }
    const output = ran === undefined ? undefined : await this.#gathered(call, "computer_output", ran.size, ran.parts);
    if (ran === undefined || output === undefined) {
      throw new ComputerRefused("interrupted");
    }
    return { ran, output };
  }

  /** A job started: the code goes in as a run's does, through the same jail decision, and the box answers at once with the job's id; a `job` hold keeps the box up while it goes. */
  async #start(
    runId: string,
    whose: string | undefined,
    owner: string,
    thread: string | undefined,
    status: Held,
    call: Call,
    input: ComputerProgramInput,
    place: ComputerPlace,
    who?: LaneWho,
  ): Promise<ComputerJobStart> {
    const use = this.#tasks()[runId] ?? { ranMs: 0 };
    const fresh = use.boxStartedAt !== undefined && use.boxStartedAt !== status.startedAt;
    const { gate, answer } = await this.#sentJob(call, input, place, who);
    this.#keep(runId, { ranMs: use.ranMs, boxStartedAt: status.startedAt });
    if (answer.outcome === "refused" && answer.code === "busy") {
      throw new ComputerRefused("jobs_busy");
    }
    const id = answer.outcome === "done" ? readBoxComputerJobStarted(answer.text) : undefined;
    if (id === undefined) {
      throw new ComputerRefused(answer.outcome === "lost" || answer.outcome === "failed" ? "interrupted" : "unavailable");
    }
    const start = this.#parts.box.endpoint()?.start ?? String(status.startedAt);
    const holder = `job-${status.startedAt}-${id}`;
    await this.#parts.box.takeHold("job", holder, whose);
    const offline = gate.jail?.kind === "offline";
    this.#keepJobs({
      ...this.#jobNotes(),
      [noteKey(start, id)]: {
        id,
        start,
        holder,
        owner,
        ...(thread === undefined ? {} : { thread }),
        ...(offline ? { offline: true as const, folder: gate.folder } : {}),
      },
    });
    this.#parts.wakeAt?.(this.#parts.now() + JOB_LOOK_MS);
    this.#parts.log("computer.call", { op: "job", step: "started", jail: gate.jail?.kind });
    return {
      id,
      fresh,
      ...this.#kept(fresh, status),
      ...(gate.jail === undefined ? {} : { jail: gate.jail }),
      ...(gate.lane === undefined ? {} : { lane: gate.lane }),
    };
  }

  /** A job's code sent through the jail decision; a box that cannot build the jail ran nothing, so the job is decided again once, with the marks that decision made taken back. */
  async #sentJob(
    call: Call,
    input: ComputerProgramInput,
    place: ComputerPlace,
    who?: LaneWho,
  ): Promise<{ readonly gate: Gate; readonly answer: BrowserAnswer }> {
    const marks = this.#parts.storage.kv.get<FolderContent>(FOLDERS_KEY);
    let gate = await this.#gate(input, place, who);
    for (let tries = 0; ; tries++) {
      // A job with the network is marked before the code goes, not after it is known to have started: it goes on after the call, writing to its workspace what it
      // fetches, and an answer that is lost or a hold that fails after the box began it must not leave the box looking clean. An offline job fetches nothing.
      if (gate.jail?.kind !== "offline") {
        this.markBox();
        this.#markFolder(gate.folder, "outside");
      }
      const answer = await sendCode(call, { ...input, seconds: 1 }, true, gate.args);
      if (!noJail(answer)) {
        return { gate, answer };
      }
      this.#noJail();
      if (tries > 0) {
        throw new ComputerRefused("unavailable");
      }
      if (marks !== undefined) {
        this.#parts.storage.kv.put(FOLDERS_KEY, marks);
      }
      gate = await this.#gate(input, place, who);
    }
  }

  /** The jobs of this start of the box, as the box lists them now; a job seen ended here is the model's to know, so nothing is told of it later. */
  async #jobs(owner: string, call: Call): Promise<readonly ComputerJob[]> {
    const listed = await this.#listed(call, undefined);
    const jobs = listed.map((job) => this.#shown(job));
    await this.#settled(owner, listed);
    return jobs;
  }

  /** A stop: the job's group is killed and it lists as stopped; undefined when the box has no such job. */
  async #stopJob(owner: string, call: Call, id: string): Promise<ComputerJob | undefined> {
    const answer = await call("computer_jobs", { stop: id });
    if ((answer.outcome === "refused" || answer.outcome === "failed") && answer.code === "not_found") {
      return undefined;
    }
    const listed = answer.outcome === "done" ? readBoxComputerJobs(answer.text) : undefined;
    if (listed === undefined) {
      throw new ComputerRefused("unavailable");
    }
    const job = listed.find((each) => each.id === id);
    const stopped = job === undefined ? undefined : this.#shown(job);
    await this.#settled(owner, listed);
    return stopped;
  }

  /**
   * A job as the commands read it, with whether its latest output is outside content now (rule 122): a job with the network always (it may fetch at any
   * time), an offline one when its workspace holds something from outside or was written by work that read some. A job this box start has no note of
   * (or an older note) counts as one with the network.
   */
  #shown(job: BoxComputerJob): ComputerJob {
    const start = this.#parts.box.endpoint()?.start;
    const note = start === undefined ? undefined : this.#jobNotes()[noteKey(start, job.id)];
    const outside = note?.offline !== true || this.#seen(note.folder ?? "", []);
    return { ...shown(job), outside };
  }

  async #listed(call: Call, stop: string | undefined): Promise<readonly BoxComputerJob[]> {
    const answer = await call("computer_jobs", stop === undefined ? {} : { stop });
    const listed = answer.outcome === "done" ? readBoxComputerJobs(answer.text) : undefined;
    if (listed === undefined) {
      throw new ComputerRefused("unavailable");
    }
    return listed;
  }

  /** The jobs `owner` started, in the box that runs now, that the listing shows not running: their holds go and their notes, and nothing is told of them. */
  async #settled(owner: string, listed: readonly BoxComputerJob[]): Promise<void> {
    const start = this.#parts.box.endpoint()?.start;
    for (const job of listed) {
      const note = start === undefined || job.state === "running" ? undefined : this.#jobNotes()[noteKey(start, job.id)];
      if (note?.owner === owner) {
        await this.#forget(note);
      }
    }
  }

  async #forget(note: JobNote): Promise<void> {
    const { [noteKey(note.start, note.id)]: _gone, ...rest } = this.#jobNotes();
    this.#keepJobs(rest);
    this.#telling.delete(noteKey(note.start, note.id));
    await this.#parts.box.dropHold("job", note.holder);
  }

  /** The box's own list of its jobs, asked for once on a hold of its own; undefined when it could not be read. */
  async #look(): Promise<readonly BoxComputerJob[] | undefined> {
    this.#calls += 1;
    const holder = `jobs-${this.#calls}`;
    const hosts: Work = { id: holder, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
    try {
      const answer = await this.#parts.bridge
        .browser(hosts)
        .call({ op: "computer_jobs", args: {} }, { signal: AbortSignal.timeout((boxCallBudgetMs("computer_jobs", {}) ?? 0) + 2 * BUDGET_GRACE_MS) });
      return answer.outcome === "done" ? readBoxComputerJobs(answer.text) : undefined;
    } catch {
      return undefined;
    } finally {
      this.#parts.bridge.ended(holder);
    }
  }

  /**
   * Looks at the jobs the box runs, at the object's alarm and a minute after a job began: one that ended is told to the conversation, once, with
   * its latest output; the box having stopped or started again is told as an end without a result. The box is never started for it.
   */
  async tick(): Promise<void> {
    const notes = Object.values(this.#jobNotes()).filter((note) => !this.#telling.has(noteKey(note.start, note.id)));
    if (notes.length === 0) {
      return;
    }
    // A call of the computer is going: the box answers one at a time, so this look comes again once it is done.
    if (this.#going > 0) {
      this.#parts.wakeAt?.(this.#parts.now() + 10_000);
      return;
    }
    const endpoint = this.#parts.box.endpoint();
    const own = endpoint === undefined ? [] : notes.filter((note) => note.start === endpoint.start);
    const listed = own.length > 0 ? await this.#look() : undefined;
    for (const note of notes) {
      this.#settle(note, own.includes(note), listed);
    }
    if (Object.keys(this.#jobNotes()).length > 0) {
      this.#parts.wakeAt?.(this.#parts.now() + JOB_LOOK_MS);
    }
  }

  /** One noted job against the box's list: told when it ended, or when its box did; left alone while it runs or the list could not be read. */
  #settle(note: JobNote, inThisBox: boolean, listed: readonly BoxComputerJob[] | undefined): void {
    if (!inThisBox) {
      this.#tell(note, undefined);
      return;
    }
    const job = listed?.find((each) => each.id === note.id);
    if (listed !== undefined && job?.state !== "running") {
      this.#tell(note, job);
    }
  }

  /** A job ended, or its box did: its hold goes, and the conversation hears it once; its note stays until a turn has read it. */
  #tell(note: JobNote, job: BoxComputerJob | undefined): void {
    const key = noteKey(note.start, note.id);
    this.#telling.add(key);
    void this.#parts.box.dropHold("job", note.holder).catch(() => undefined);
    const forget = (): void => {
      void this.#forget(note).catch(() => undefined);
    };
    // Nobody hears where no conversation is kept: the note goes at once.
    if (job === undefined && this.#parts.lost !== undefined) {
      this.#parts.lost(jobCommand(note.id), note.thread, forget);
    } else if (job !== undefined && this.#parts.told !== undefined) {
      this.#parts.told(endText(note.id, job), note.thread, forget);
    } else {
      forget();
      return;
    }
    this.#parts.log("computer.call", { op: "job", step: "ended", state: job?.state ?? "lost", exit: job?.exit });
  }

  /**
   * The box holds content from outside from now (rule 122): kept with the start it is marked for, and sticky. Nothing here lowers it, and no command
   * does; a box that starts with an empty home does (`#settleContent`). Called for what can put outside bytes on the box's disk or leave something
   * running there: a run or an mcp call that took content in, any job, a document put in, a download of Chrome's.
   */
  markBox(): void {
    const start = this.#parts.box.endpoint()?.start;
    const kept = this.#content();
    if (kept?.outside !== true || kept.start !== start) {
      this.#parts.storage.kv.put(BOX_KEY, { outside: true, ...(start === undefined ? {} : { start }) } satisfies BoxContent);
    }
  }

  #content(): BoxContent | undefined {
    return this.#parts.storage.kv.get<BoxContent>(BOX_KEY);
  }

  /** The marks of the workspaces (`FOLDERS_KEY`), by name; the root is `""`. */
  #folders(): Readonly<Record<string, FolderMark>> {
    return this.#parts.storage.kv.get<FolderContent>(FOLDERS_KEY)?.marks ?? {};
  }

  /**
   * Marks the workspace `name` (`""`: the root, ~/Sylo) as holding content from outside, or as written by work that read some (rule 122), with the start it is
   * marked for, sticky as the box's mark is. A root mark covers every workspace (a run in the root writes anywhere in ~/Sylo).
   */
  #markFolder(name: string, kind: "outside" | "steered"): void {
    const start = this.#parts.box.endpoint()?.start;
    const kept = this.#parts.storage.kv.get<FolderContent>(FOLDERS_KEY);
    const marks = kept?.marks ?? {};
    if (kept !== undefined && kept.start === start && Object.hasOwn(marks, name) && marks[name]?.[kind] === true) {
      return;
    }
    const mark: FolderMark = { ...(Object.hasOwn(marks, name) ? marks[name] : {}), [kind]: true };
    this.#parts.storage.kv.put(FOLDERS_KEY, { marks: { ...marks, [name]: mark }, ...(start === undefined ? {} : { start }) } satisfies FolderContent);
  }

  /** Whether a workspace the run sees holds a mark: the folder's own and the root's, or with no folder every workspace not kept out of its sight. */
  #seen(folder: string, hidden: readonly string[]): boolean {
    const marks = this.#folders();
    const marked = (name: string): boolean => Object.hasOwn(marks, name) && (marks[name]?.outside === true || marks[name]?.steered === true);
    if (folder === "") {
      return Object.keys(marks).some((name) => !hidden.includes(name) && marked(name));
    }
    return marked("") || marked(folder);
  }

  /**
   * Before a call goes on: a box that started since the mark was made and came up with an empty home holds none of it, so it starts clean; one whose
   * home was restored holds what the backup held, so it keeps the mark. A mark never made (a box from before it was kept) is taken from the home: a
   * restored one is outside, as it cannot be told otherwise.
   */
  #settleContent(home: HomeReadiness): void {
    const start = this.#parts.box.endpoint()?.start;
    const kept = this.#content();
    if (kept === undefined) {
      this.#parts.storage.kv.put(BOX_KEY, { outside: home === "restored", ...(start === undefined ? {} : { start }) } satisfies BoxContent);
    } else if (start !== undefined && kept.start !== start) {
      // (A mark made while no start was known has no start of its own to compare, and stands.)
      // Only a start known to be empty clears it: any home state this does not know to be empty keeps the mark.
      const empty = home === "empty" || home === "plain";
      const holds = kept.outside && (kept.start === undefined || !empty);
      this.#parts.storage.kv.put(BOX_KEY, { outside: holds, start } satisfies BoxContent);
    }
    this.#settleFolders(home, this.#content(), start);
  }

  /**
   * The workspaces' marks settle with the box's start as its own mark does: an empty home clears them, a restored one keeps them, a mark kept for no
   * start stands. Marks never kept (a box from before they were) are taken from what is known: a box already marked, or a home restored, may hold
   * anything in ~/Sylo, so the root is marked outside, which covers every workspace.
   */
  #settleFolders(home: HomeReadiness, content: BoxContent | undefined, start: string | undefined): void {
    const kept = this.#parts.storage.kv.get<FolderContent>(FOLDERS_KEY);
    if (kept === undefined) {
      const unknown = home === "restored" || content?.outside === true;
      this.#parts.storage.kv.put(FOLDERS_KEY, {
        marks: unknown ? { "": { outside: true } } : {},
        ...(start === undefined ? {} : { start }),
      } satisfies FolderContent);
    } else if (start !== undefined && kept.start !== start) {
      const empty = home === "empty" || home === "plain";
      this.#parts.storage.kv.put(FOLDERS_KEY, { marks: kept.start === undefined || !empty ? kept.marks : {}, start } satisfies FolderContent);
    }
  }

  /** What a run says of the home: it came back at a box's new start, and a home over what a backup keeps (rule 123). */
  #kept(fresh: boolean, status: Held): Pick<ComputerRun, "restored" | "tooLarge"> {
    return { ...(fresh && status.home === "restored" ? { restored: true } : {}), ...(this.#parts.home?.tooLarge() === true ? { tooLarge: true } : {}) };
  }

  /** The files of ~/Sylo, but for the ones in `hidden` folders (the copies of other tasks): a task does not see their names either (N1). */
  async #list(call: Call, hidden: readonly string[]): Promise<ComputerListing> {
    const answer = await call("computer_files", {});
    const listing = answer.outcome === "done" ? readBoxComputerFiles(answer.text) : undefined;
    if (listing === undefined) {
      throw new ComputerRefused("unavailable");
    }
    const files = listing.files.filter((file) => !hidden.includes(file.path.split("/")[0] ?? ""));
    return { files: files.map((file) => ({ path: file.path, bytes: file.size })), more: listing.more };
  }

  // A size of 0 is one part with no data: an empty file (browser-box spec, rule 164). A file past 1 MiB goes as a stream, its first part naming the
  // SHA-256 of the whole and each later one the stream the box answered with (rule 204); a box before minor 43 takes none, which is said before anything is marked or sent.
  // Answers how many keys hidden from a read of the file it replaces the box put back in it (rule 164).
  async #put(call: Call, name: string, bytes: Uint8Array, limited: boolean, own = false): Promise<number> {
    const streamed = bytes.length > MAX_COMPUTER_PUT_BYTES;
    if (bytes.length > MAX_COMPUTER_STREAM_BYTES) {
      throw new ComputerRefused("too_large");
    }
    if (streamed && (await this.#boxMinor()) < STREAM_PUT_MINOR) {
      throw new ComputerRefused("older_computer");
    }
    // A document the person's Sylo put in may hold what someone else wrote, and a program reads it back as a file, from the root where it lands (rule 122).
    // A file its own coder writes is its own words, so it marks nothing from outside.
    if (!own) {
      this.markBox();
      this.#markFolder("", "outside");
    }
    // Limited work wrote it: a program in any workspace reads it, so its workspace (the root, for a document) is steered as a run's workspace is.
    if (limited) {
      this.#markFolder(own && name.includes("/") ? (name.split("/")[0] ?? "") : "", "steered");
    }
    if (streamed) {
      await this.#stream(call, name, bytes);
      return 0;
    }
    const parts = Math.max(1, Math.ceil(bytes.length / COMPUTER_PART_BYTES));
    let kept = 0;
    for (let part = 1; part <= parts; part++) {
      const piece = bytes.subarray((part - 1) * COMPUTER_PART_BYTES, part * COMPUTER_PART_BYTES);
      const answer = await call("computer_put", { name, part, parts, size: bytes.length, ...(piece.length === 0 ? {} : { data: encodeBase64url(piece) }) });
      if (answer.outcome !== "done") {
        throw putRefusal(answer, name);
      }
      kept = readBoxComputerPutKept(answer.text);
    }
    return kept;
  }

  // A stream (browser-box spec, rule 204): part 1 names the whole's SHA-256 and is answered with the stream's id, which every later part names; the
  // last is answered with the bytes the box wrote. Any other answer and the file was not put in as sent.
  async #stream(call: Call, name: string, bytes: Uint8Array): Promise<void> {
    const parts = Math.ceil(bytes.length / COMPUTER_PART_BYTES);
    const sha256 = await sha256Hex(bytes);
    let stream = "";
    for (let part = 1; part <= parts; part++) {
      const data = encodeBase64url(bytes.subarray((part - 1) * COMPUTER_PART_BYTES, part * COMPUTER_PART_BYTES));
      const answer = await call("computer_put", { name, part, parts, size: bytes.length, data, ...(part === 1 ? { sha256 } : { stream }) });
      const id = streamAnswered(answer, part, parts, bytes.length);
      stream = part === 1 ? id : stream;
    }
    this.#parts.log("computer.call", { op: "put", bytes: bytes.length, parts });
  }

  // An edit the box makes on the file's own bytes (browser-box spec, rule 212). It is the coder's own words, so it marks what a write of its own marks.
  async #edit(call: Call, path: string, text: { readonly before: string; readonly after: string }, limited: boolean): Promise<ComputerEdited> {
    if ((await this.#boxMinor()) < COMPUTER_EDIT_MINOR) {
      throw new ComputerRefused("no_edits");
    }
    if (limited) {
      this.#markFolder(path.includes("/") ? (path.split("/")[0] ?? "") : "", "steered");
    }
    return editEnd(await call("computer_put", { name: path, ...text }));
  }

  async #take(call: Call, path: string, maxBytes: number): Promise<ComputerTaken> {
    const answer = await call("computer_file", { path });
    if ((answer.outcome === "refused" || answer.outcome === "failed") && answer.code === "not_found") {
      return { kind: "missing" };
    }
    if ((answer.outcome === "refused" || answer.outcome === "failed") && answer.code === "too_large") {
      return { kind: "too_large" };
    }
    const taken = answer.outcome === "done" ? readBoxComputerTaken(answer.text) : undefined;
    if (taken === undefined) {
      throw new ComputerRefused("unavailable");
    }
    if (taken.size > maxBytes) {
      return { kind: "too_large" };
    }
    const bytes = await this.#gathered(call, "computer_take", taken.size, taken.parts);
    if (bytes === undefined) {
      throw new ComputerRefused("unavailable");
    }
    this.#parts.log("computer.call", { op: "take", bytes: bytes.length });
    return { kind: "file", bytes };
  }

  /** A file taken with whether its workspace holds a mark: content from outside, or written by work that read some (rule 122), which a read of it takes in. */
  #marked(taken: ComputerTaken, path: string, who: LaneWho | undefined): ComputerTaken {
    if (taken.kind !== "file") {
      return taken;
    }
    const folder = path.includes("/") ? (path.split("/")[0] ?? "") : "";
    return { ...taken, outside: this.#seen(folder, who === undefined ? [] : this.#lanes.hiddenFrom(who.runId)) };
  }

  /** What the box holds, part by part (rules 162 and 165); undefined when a part couldn't be taken or the parts don't add up. */
  async #gathered(call: Call, op: "computer_output" | "computer_take", size: number, parts: number): Promise<Uint8Array | undefined> {
    const bytes = new Uint8Array(size);
    let filled = 0;
    for (let part = 1; part <= parts; part++) {
      const answer = await call(op, { part });
      const piece = answer.outcome === "done" ? decodeBase64url(answer.text) : undefined;
      if (piece === undefined || (part - 1) * COMPUTER_PART_BYTES + piece.length > size) {
        return undefined;
      }
      bytes.set(piece, (part - 1) * COMPUTER_PART_BYTES);
      filled += piece.length;
    }
    return filled === size ? bytes : undefined;
  }

  #jobNotes(): Readonly<Record<string, JobNote>> {
    return this.#parts.storage.kv.get<Record<string, JobNote>>(JOBS_KEY) ?? {};
  }

  #keepJobs(notes: Readonly<Record<string, JobNote>>): void {
    this.#parts.storage.kv.put(JOBS_KEY, notes);
  }

  #tasks(): Readonly<Record<string, TaskUse>> {
    return this.#parts.storage.kv.get<Record<string, TaskUse>>(TASKS_KEY) ?? {};
  }

  #keep(runId: string, kept: TaskUse): void {
    this.#parts.storage.kv.put(TASKS_KEY, { ...this.#tasks(), [runId]: kept });
  }
}

/** A run's code, in parts as `upload` sends a file (browser-box spec, rule 161): the last part's answer, which is the run's. */
async function sendCode(
  call: Call,
  input: { readonly code: string; readonly language: string; readonly seconds: number },
  background = false,
  jail: Readonly<Record<string, string>> = {},
): Promise<BrowserAnswer> {
  const code = new TextEncoder().encode(input.code);
  const parts = Math.ceil(code.length / COMPUTER_PART_BYTES);
  let answer: BrowserAnswer = { outcome: "lost" };
  for (let part = 1; part <= parts; part++) {
    const data = encodeBase64url(code.subarray((part - 1) * COMPUTER_PART_BYTES, part * COMPUTER_PART_BYTES));
    answer = await call("computer_run", {
      language: input.language,
      seconds: input.seconds,
      part,
      parts,
      size: code.length,
      data,
      ...(background ? { background: "yes" } : {}),
      ...jail,
    });
    // A part before the last started nothing: only the last one's answer may stand for a run.
    if (answer.outcome !== "done" && part < parts) {
      if (noJail(answer)) {
        return answer;
      }
      throw new ComputerRefused("unavailable");
    }
  }
  return answer;
}

/** The run's kind, with the task's own copy of the repo it works in, when it has one. */
const laned = (gate: Gate, lane: ComputerLane | undefined): Gate => (lane === undefined ? gate : { ...gate, lane });

/** An offline run in `named` (~/Sylo itself when none), and why it is one. */
function offlineIn(named: string | undefined, why: "default" | "limited" | "steered" | "crowded", hidden: readonly string[] = []): Gate {
  const kept = named === undefined ? hidden : [];
  return {
    jail: { kind: "offline", why },
    args: { offline: "yes", ...(named === undefined ? {} : { folder: named }), ...(kept.length === 0 ? {} : { hidden: kept.join("/") }) },
    folder: named ?? "",
    hidden: kept,
  };
}

/** Whether the work is limited, read at the call and failing closed: work that cannot say is limited. */
function limitedNow(place: ComputerPlace): boolean {
  try {
    return place.limited?.() === true;
  } catch {
    return true;
  }
}

/** Whether the workspace `name` was written by work that read something from outside (the root is `""`). */
const steeredIn = (marks: Readonly<Record<string, FolderMark>>, name: string): boolean => Object.hasOwn(marks, name) && marks[name]?.steered === true;

/**
 * A stream's part as the box answered it (rule 204): the part and the parts that were sent, and the stream's id on part 1, or on the last the bytes
 * sent; the id for part 1, else nothing. Any other answer stops the stream: it was not taken as sent.
 */
function streamAnswered(answer: BrowserAnswer, part: number, parts: number, size: number): string {
  if (answer.outcome !== "done") {
    // The box's disk without room for it (rule 206) is said as such; anything else is the computer's to be tried again.
    const full = answer.outcome === "refused" && answer.code === "too_large" && answer.detail === "disk";
    throw new ComputerRefused(full ? "disk_full" : "unavailable");
  }
  if (part === parts) {
    if (readBoxComputerPut(answer.text) !== size) {
      throw new ComputerRefused("unavailable");
    }
    return "";
  }
  const read = readBoxComputerStream(answer.text);
  if (read === undefined || read.part !== part || read.parts !== parts || (part === 1) !== (read.stream !== undefined)) {
    throw new ComputerRefused("unavailable");
  }
  return read.stream ?? "";
}

/** The SHA-256 of a file put in as a stream, as its first part names it (rule 204). */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Why a box that isn't running did nothing, in the computer's words (rule 126): the account's day spent, or it couldn't be started. */
function refusalOf(status: Exclude<BoxStatus, { state: "running" }>): ComputerRefused {
  if (status.state === "unavailable" && status.reason === "no_sparks") {
    return new ComputerRefused("day_time");
  }
  return new ComputerRefused("unavailable");
}

/** A job started: its id, and what the call says of the home as a run's result does. */
type ComputerJobStart = { readonly id: string } & Pick<ComputerRun, "fresh" | "restored" | "tooLarge">;

const noteKey = (start: string, id: string): string => `${start}:${id}`;

/** A job as the commands read it. */
function shown(job: BoxComputerJob): ComputerJob {
  return { id: job.id, state: job.state, ms: job.ms, ...(job.exit === undefined ? {} : { exitCode: job.exit }), tail: job.tail };
}

const jobCommand = (id: string): string => `sylo computer run --background (job ${id})`;

/**
 * How a job's end is told to the conversation (the commands spec, rule 226): in words of the edge's, with its latest output as content. A job whose
 * end was not seen is told by `lost`, as a result a restart lost is, since nothing of how it ended is known.
 */
function endText(id: string, job: BoxComputerJob): LateCommand {
  const printed = printedText(new TextEncoder().encode(job.tail));
  const lines = [
    job.state === "ended" ? `It exited with code ${job.exit ?? 0}.` : "The computer stopped it (its time was used up, or the computer was stopped).",
    printed === undefined ? "It printed nothing at the end." : `${OUTPUT_LINE}\n${printed}`,
  ];
  return { command: jobCommand(id), on: "computer", ranMs: job.ms, ok: job.state === "ended" && job.exit === 0, text: lines.join("\n") };
}

/** How an edit ended (browser-box spec, rule 212). */
function editEnd(answer: BrowserAnswer): ComputerEdited {
  if (answer.outcome === "done") {
    const times = readBoxComputerEdit(answer.text);
    if (times === undefined) {
      throw new ComputerRefused("interrupted");
    }
    return times === 1 ? { kind: "edited" } : { kind: "not_once", times };
  }
  if (answer.outcome === "refused" || answer.outcome === "failed") {
    switch (answer.code) {
      case "not_found":
        return { kind: "missing" };
      case "too_large":
        return { kind: "too_large" };
      case "changed":
        return { kind: "kept_changing" };
      default:
        throw new ComputerRefused(answer.code === "budget" ? "interrupted" : "unavailable");
    }
  }
  // No answer: the edit may have been made.
  throw new ComputerRefused("interrupted");
}

/** Why a part of a put was not taken. A box from before folder paths refuses a name with a `/` as `invalid_args`: it is running, and saying it could not start sent the coder in circles. */
function putRefusal(answer: BrowserAnswer, name: string): ComputerRefused {
  return new ComputerRefused(answer.outcome === "refused" && answer.code === "invalid_args" && name.includes("/") ? "no_paths" : "unavailable");
}
