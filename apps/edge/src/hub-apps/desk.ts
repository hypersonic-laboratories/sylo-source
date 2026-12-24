// The Hub tool apps the person added, on the person's Sylo (the apps spec, rules 15 to 22). The record says which apps are added; the Hub's index, as the build
// carries it and the core checked it, says what each one is. An app runs only while both agree: the entry stands (not withdrawn, the head not run out), its
// manifest reads, and the page still asks for no more than the person added it with. Added means consent: nothing else asks.
import { CommandError } from "@sylo/cli/command";
import type { AppWriteResult, HubAppCall, HubApps } from "@sylo/cli/context";
import type { InstalledHubApp } from "@sylo/cli/hub-app";
import { dayKey } from "@sylo/loop/extract";
import { type HubStatus, MAX_HUB_SAYS, REMOVED_REMEMBERED_MS } from "@sylo/protocol/client/apps";
import { type AppManifest, type AppPins, type AppUse, apiOf, type AppGrants as Grants, isReviewedDay } from "@sylo/protocol/client/hub-app";
import { appWords } from "@sylo/protocol/client/work-source";
import type { Log } from "../log.ts";
import type { AppNote, AppNoteResult } from "../notifier.ts";
import { freshness, type HubSkills } from "../skills/hub.ts";
import { AI_CALLS_A_DAY, AiMinute, type AppAiCall, type AppAiRequest, type AppAiResult, MAX_AI_ANSWER, readAnswer, requestOf, secondsToDayEnd } from "./ai.ts";
import type { ShredMode } from "./app-seal.ts";
import { type AppWriteKind, HubAppCaps, overMessage } from "./caps.ts";
import type { CountStorage } from "./day-counts.ts";
import { type AppFaults, faulted } from "./faults.ts";
import { AppFilesDesk, type AppFilesStore, type FilesCall, type Given } from "./files.ts";
import { AppKvDesk, type KvCall, type KvStore } from "./kv.ts";
import { type AppApi, AppFailed, type AppSandbox, type FilesApi, type KvApi, MAX_FILE_READ_BYTES, SyloError } from "./sandbox.ts";

/** Runs in a row that fail before an app stands `failing`; one run that works ends it (the client protocol, rule 837). */
export const FAILING_AFTER = 3;
/** An app may say how it is doing once in this long (the apps spec, rule 18), and what it said is forgotten after `SAY_KEPT_MS`. */
export const SAY_EVERY_MS = 60_000;
export const SAY_KEPT_MS = 86_400_000;
/**
 * What an app said about how it is doing, as the person is shown it (the apps spec, rule 18): the invisible characters taken out first (the format and
 * default-ignorable ones, as every text an app writes), then the first line, trimmed, at most `MAX_HUB_SAYS` code points. Empty when nothing is left, which clears the line.
 */
export function lineOf(text: string): string {
  const first = appWords(text.toWellFormed()).split(/\r\n|[\n\r\u2028\u2029]/u)[0] ?? "";
  // Runs of combining marks are cut to 3 (a script that stacks marks needs about that on one letter): one letter with dozens of marks draws over the rows around it.
  const plain = first
    .replace(/\p{Cc}/gu, " ")
    .replace(/(\p{M}{3})\p{M}+/gu, "$1")
    .trim();
  return [...plain].slice(0, MAX_HUB_SAYS).join("").trim();
}

export interface HubAppsHost {
  /** The staging queue of storage faults (`faults.ts`); none where the dev routes do not exist. */
  readonly faults?: AppFaults | undefined;
  readonly index: () => Promise<HubSkills | undefined>;
  /** Whether the record can be read now; before it can, nothing is judged. */
  readonly ready: () => boolean;
  /** The ids the person's record lists that no build ships: the candidates. */
  readonly listed: () => readonly string[];
  /** Whether a namespace of this name is the catalogue's already, so an app of that name can never take its place. */
  readonly taken: (namespace: string) => boolean;
  /** The ids the person removed from their record and when (the apps spec, rule 16): what tells "removed" from "never added", for `REMOVED_REMEMBERED_MS`. */
  readonly removed: () => Readonly<Record<string, number>>;
  /** Takes apps out of the record: a withdrawn app is deleted from the person's apps (the hub spec, rule 28). */
  readonly remove: (apps: readonly string[]) => Promise<void>;
  /** The sandbox, or undefined where the deployment has none. */
  readonly sandbox: () => AppSandbox | undefined;
  /**
   * One metered call of the person's AI for `app` (the apps spec, rule 18): its text, or the one code the app is told and whether the call counts as the app's
   * (a model that is not configured, a day of Sparks spent, a provider in trouble). It carries the app's words and nothing else.
   */
  readonly ask: (app: string, request: AppAiRequest, signal: AbortSignal) => Promise<AppAiResult>;
  /** The Sparks `app`'s AI calls cost today and over the last 7 days with today (the client protocol, rule 837). */
  readonly spent?: (app: string) => { readonly today: number; readonly week: number };
  /** Told after a run moved what the devices are shown: an app began or stopped failing. What its work cost is told by the ledger that books it (`account-spend.ts`). */
  readonly moved?: () => void;
  /** What each listed app asked for when it was added and the version of it that runs, and the keeping of both with the record. */
  readonly grants: () => Grants;
  readonly pins: () => AppPins;
  /** Keeps both with the record, and drops the `shown` mark of each app in `spent`: a version the person was not shown has been taken, so what they were shown is used up. */
  readonly keepGrants: (grants: Grants, pins: AppPins, spent: readonly string[]) => Promise<boolean>;
  /** For each listed app, the manifest's hash the person was shown, from a device's add or update: consent to that one version, used up once any other is taken. */
  readonly shown: () => Readonly<Record<string, string>>;
  readonly now: () => number;
  readonly log: Log;
  /** AI calls an app may make in a UTC day; `AI_CALLS_A_DAY` unless a test says otherwise. */
  readonly dailyAiCalls?: number;
  /** Where the day's counts of every app's caps are kept, so a restart does not give an app a fresh day; without it they are held in memory, as in a test. */
  readonly counts?: CountStorage;
  /** The sealed store the apps' saved items live in (`sylo.kv`), and the account's room for them; without a store every `kv` call answers `unavailable`. */
  readonly kv?: { readonly store: KvStore | undefined; readonly room?: (bytes: number) => Promise<boolean> };
  /**
   * One notice of an app to the person (`sylo.notify`), through the notifier's one boundary for them (`Notifier.app`): the words it cleans and bounds, its limits,
   * its seal and its push. Without it (no backend to ask, no notifier) every `notify` call answers `unavailable`.
   */
  readonly notify?: (note: AppNote) => Promise<AppNoteResult>;
  /**
   * The person's Files, for the apps' own files (`sylo.files`): the app's files for the id the desk loaded, and the apps that own files now. Without it every `files`
   * call answers `unavailable`. The Drive's room and the account's keys are the files desk's own.
   */
  readonly files?: { readonly store: (app: string) => AppFilesStore | undefined; readonly owners: () => string[] };
  /** The apps a folder key is kept for (`AppSeal.apps`): one whose rows are all gone still has its key until it is unlisted and the key is retired. */
  readonly sealedApps?: () => readonly string[];
}

/** What a call keeps for the app when it answers: its saved items and its files, each only for an app whose manifest lists them. */
interface Kept {
  readonly kv: KvCall | undefined;
  readonly files: FilesCall | undefined;
}

interface Running {
  readonly app: InstalledHubApp;
  readonly hash: string;
  /** The hash of the manifest it runs with. An update can change only this: the same code, asking for another use. */
  readonly manifest: string;
  readonly code: string;
  /** Whether the Hub entry carries the day a person at Sylo read every line of it: only such an app is given a write to the person's account (the apps spec, rule 18). */
  readonly reviewed: boolean;
}

/** Whether the Hub withdrew the app: its entry is skipped for a hash a withdrawal names, or is gone from the index and a withdrawal names it (the hub spec, rule 28). */
function withdrawn(index: HubSkills | undefined, id: string): boolean {
  if (index === undefined) {
    return false;
  }
  const skipped = index.skipped.some((each) => each.id === id && each.code === "withdrawn");
  return skipped || (!index.others.some((each) => each.id === id) && index.withdrawn.some((each) => each.entry === id));
}

/** A Hub tool app the person does not have running, as the Hub lists it: why (they removed it, it asks for more than they added it with, or they never added it). */
export interface HubAway {
  readonly id: string;
  readonly title: string;
  readonly why: "removed" | "held" | "never";
}

type Verdict =
  | { readonly kind: "gone" }
  | { readonly kind: "kept"; readonly uses: readonly AppUse[] | undefined; readonly pin: AppPin | undefined; readonly spent?: true }
  | { readonly kind: "held"; readonly uses: readonly AppUse[] | undefined; readonly pin: AppPin | undefined; readonly manifest: string }
  | { readonly kind: "runs"; readonly uses: readonly AppUse[]; readonly running: Running; readonly pin: AppPin; readonly spent?: true };

type AppPin = AppPins[string];

/** What an app last said: the line, when, and the code it was said by, so an update (a new bundle) ends it. */
interface Said {
  readonly text: string;
  readonly at: number;
  readonly hash: string;
}

/**
 * What a run's calls came to, for how the run ends: the words of the limit it ran into, and whether it ended for a reason that is not the
 * app's (the AI had no answer, or Sylo's AI or task call failed, or the person stopped it): such a run counts neither for nor against the app.
 */
interface Tally {
  over: string | undefined;
  notApps: boolean;
  /** How many AI calls of the run were refused, and the last code the app was told: for the run's log line (counts and a fixed word). */
  aiRefused: number;
  aiCode: string | undefined;
}

/** What a count of each write is called when the app is told its day is spent. */
const WRITE_WORDS: Readonly<Record<AppWriteKind, string>> = Object.freeze({ journal: "journal lines", todos: "to-dos", facts: "suggestions" });

/** What an app is told of a write, in the words Sylo chose: nothing the account holds, nothing the person said. */
const WRITE_ANSWERS: Readonly<Record<AppWriteResult, string>> = Object.freeze({
  done: "Done.",
  present: "That was there already.",
  full: "There was no room for that today.",
  refused: "That was not added.",
  unavailable: "That is not available here.",
});

const refused = (message: string, code: "unavailable" | "limit_reached" | "not_found" = "unavailable") => new CommandError({ code, message });

function usesOf(manifest: AppManifest): AppUse[] {
  return manifest.uses.map((use) => use.api);
}

/** `running` for one call: its manifest lists only the uses the command that makes the call was made with, so an update since gives that call nothing its checks did not see. */
function heldTo(running: Running, uses: readonly AppUse[]): Running {
  const { app } = running;
  return { ...running, app: { ...app, manifest: { ...app.manifest, uses: app.manifest.uses.filter((use) => uses.includes(use.api)) } } };
}

/** The tool apps the Hub lists that are not running for the person, and why: held for asking for more, removed by them, or never added. */
function awayOf(read: HubSkills | undefined, running: ReadonlyMap<string, Running>, held: ReadonlySet<string>): readonly HubAway[] {
  return (read?.others ?? [])
    .filter((each) => each.kind === "app" && each.isolate !== undefined && !running.has(each.id))
    .map((each) => ({ id: each.id, title: each.title, why: held.has(each.id) ? ("held" as const) : ("never" as const) }));
}

/** How a verdict stands for the devices (the client protocol, rule 837): held, running, or off where this server has no sandbox; none for an app that is only kept. */
function standingOfVerdict(verdict: Verdict, loads: boolean): HubStatus[string] | undefined {
  if (verdict.kind === "held") {
    return { state: "held", manifest: verdict.manifest };
  }
  return verdict.kind === "runs" ? { state: loads ? "running" : "off", manifest: verdict.pin.manifest } : undefined;
}

export class HubAppsDesk implements HubApps {
  readonly #host: HubAppsHost;
  #running = new Map<string, Running>();
  #held = new Set<string>();
  #away: readonly HubAway[] = [];
  #status: HubStatus = {};
  // The latest run of each app: the code it ran, so an update starts afresh, and how many in a row failed. In memory only, as the object is.
  readonly #runs = new Map<string, { readonly hash: string; readonly failed: number }>();
  /** Each app's AI calls in the last minute, a breaker against a loop (`ai.ts`). In memory only, as the object is. */
  readonly #minute = new AiMinute();
  /**
   * What each running app last said about how it is doing (`sylo.status.say`). In this Map and nowhere else: never in object storage, the record, the backend or a
   * log, since it is the app's words and a clear copy would break the sealed-store rule. An eviction loses it, which is fine for a status line. Cleared when the app is
   * removed, held, withdrawn or updated, and after `SAY_KEPT_MS`.
   */
  readonly #says = new Map<string, Said>();
  /** The UTC day each app's AI calls ran out on: it stands `paused` until that day ends. In memory only; a restart is told again by the first call the day refuses. */
  readonly #pausedOn = new Map<string, string>();
  #pass: Promise<boolean> | undefined;
  #again = false;
  /** What the tasks each app started may make in a day (the apps spec, rule 18): the pictures, clips and questions of a run whose source names the app. */
  readonly limits: HubAppCaps;
  /** The apps' saved items (`sylo.kv`): the lock and the wipe, and a call's overlay (`kv.ts`). */
  readonly kv: AppKvDesk;
  /** The apps' own files (`sylo.files`): the wipe and a call's puts (`files.ts`), under the lock of the saved items. */
  readonly files: AppFilesDesk;

  constructor(host: HubAppsHost) {
    this.#host = host;
    this.limits = new HubAppCaps(host.now, undefined, host.counts);
    this.kv = new AppKvDesk({
      store: host.kv?.store,
      now: host.now,
      log: host.log,
      take: (app, count) => this.limits.takeKv(app, count),
      give: (app, count) => this.limits.giveKv(app, count),
      ...(host.kv?.room === undefined ? {} : { room: host.kv.room }),
    });
    this.files = new AppFilesDesk(
      {
        store: (app) => host.files?.store(app),
        owners: () => host.files?.owners() ?? [],
        now: host.now,
        log: host.log,
        take: (app) => this.limits.takeFile(app),
        give: (app, count) => this.limits.giveFiles(app, count),
      },
      // The lock of the saved items, which a task that is itself a promise takes as it is.
      async (app, task) => this.kv.locked(app, task),
    );
  }

  /** The apps that can run now, for the command line. Read again after `refresh`. */
  installed(): readonly InstalledHubApp[] {
    return [...this.#running.values()].map((each) => each.app);
  }

  /**
   * The Hub's tool apps the person does not have running, as the Hub lists them now: the command line answers for each that it is not added. Read again after
   * `refresh`. One they removed is "removed" for `REMOVED_REMEMBERED_MS` and "never" after, judged as it is asked, so a person who took an app out months ago is
   * not told of it in every turn: a request for it still gets the command's own answer.
   */
  away(): readonly HubAway[] {
    const removed = this.#host.removed();
    const now = this.#host.now();
    return this.#away.map((each) => {
      const at = removed[each.id];
      return each.why === "never" && at !== undefined && now - at <= REMOVED_REMEMBERED_MS ? { ...each, why: "removed" as const } : each;
    });
  }

  /** The apps `away` lists, as one line to compare. */
  awayKey(): string {
    return this.away()
      .map((each) => `${each.id}:${each.why}:${each.title}`)
      .join(",");
  }

  /** The person's data was erased: nothing of what they added stays in memory. */
  forget(): void {
    this.#running = new Map();
    this.#away = [];
    this.#held = new Set();
    this.#status = {};
    this.#runs.clear();
    this.#minute.forget();
    this.#says.clear();
    this.#pausedOn.clear();
    this.limits.forget();
  }

  /** Apps the person added whose page now asks for more than they added it with: dormant until they add it again. */
  held(): readonly string[] {
    return [...this.#held];
  }

  /**
   * How each listed app stands, for the devices (the client protocol, rule 837): running, held for asking for more, failing after its last runs failed, paused
   * until the UTC day ends when its day of AI calls is spent, or off where this server cannot run it; with the Sparks its work cost, its own AI calls and the tasks
   * its calls started, whichever of the two its manifest lists, and what the app last said of itself while it runs. Held and off win over paused, and paused over failing
   * (a refusal for the day's calls is no failure, so the two do not meet by the app's fault).
   */
  status(): HubStatus {
    const now = this.#host.now();
    this.#sweep(now);
    const day = dayKey(now);
    return Object.fromEntries(
      Object.entries(this.#status).map(([id, each]) => {
        const said = each.state === "running" ? this.#says.get(id)?.text : undefined;
        const state = this.#standing(id, each.state, day);
        return [
          id,
          {
            ...each,
            state,
            ...(said === undefined || said === "" ? {} : { says: said }),
            ...(this.#host.spent === undefined ? {} : { sparks: this.#host.spent(id) }),
          },
        ];
      }),
    );
  }

  // How a listed app stands: held and off as they are, a running one paused on the day its AI calls ran out, else failing or running.
  #standing(id: string, state: HubStatus[string]["state"], day: string): HubStatus[string]["state"] {
    if (state !== "running") {
      return state;
    }
    if (this.#pausedOn.get(id) === day) {
      return "paused";
    }
    return this.#failing(id) ? "failing" : "running";
  }

  // After a pass: what an app said of a version that no longer runs is gone, and the devices are told if they were shown it.
  #forgetStale(): void {
    if (this.#sweep(this.#host.now())) {
      this.#host.moved?.();
    }
  }

  // Forgets what an app said when it no longer stands as it did (removed, held, withdrawn or updated: it is not the running version) or when `SAY_KEPT_MS` have passed, and
  // the pause of a day that has ended. Told to the devices when a line they were shown goes.
  #sweep(now: number): boolean {
    let gone = false;
    for (const [id, said] of this.#says) {
      if (this.#running.get(id)?.hash !== said.hash || now - said.at >= SAY_KEPT_MS) {
        this.#says.delete(id);
        gone ||= said.text !== "";
      }
    }
    const day = dayKey(now);
    for (const [id, on] of this.#pausedOn) {
      if (on !== day) {
        this.#pausedOn.delete(id);
      }
    }
    return gone;
  }

  /** Whether the latest runs of the version that runs now failed `FAILING_AFTER` times in a row. */
  #failing(id: string): boolean {
    const latest = this.#runs.get(id);
    return latest !== undefined && latest.failed >= FAILING_AFTER && latest.hash === this.#running.get(id)?.hash;
  }

  // A run ended. A run that ended for a reason of Sylo's or the person's (its AI calls spent, no AI to give, a model error, a stop by the person) says nothing of the app and counts for neither side.
  // That includes an app that catches one of those failures and then throws for its own reasons: it counts for neither side either, which errs toward showing it running.
  #ended(running: Running, ok: boolean | undefined): void {
    if (ok === undefined) {
      return;
    }
    const latest = this.#runs.get(running.app.id);
    const failed = ok ? 0 : (latest?.hash === running.hash ? latest.failed : 0) + 1;
    this.#runs.set(running.app.id, { hash: running.hash, failed });
  }

  /**
   * Reads the record and the index again: which listed apps stand, which were withdrawn (deleted from the record), which now ask for more. Returns whether the
   * set that can run changed, so the caller rebuilds the command line. A call made while one is running asks for another pass and shares its end.
   */
  refresh(): Promise<boolean> {
    if (this.#pass !== undefined) {
      this.#again = true;
      return this.#pass;
    }
    const before = this.key();
    const pass = (async () => {
      do {
        this.#again = false;
        await this.#once();
      } while (this.#askedAgain());
      return this.key() !== before;
    })().finally(() => {
      this.#pass = undefined;
    });
    this.#pass = pass;
    return pass;
  }

  // A call made while a pass runs sets `#again` meanwhile; read through a method so the loop sees the change.
  #askedAgain(): boolean {
    return this.#again;
  }

  async #once(): Promise<void> {
    if (!this.#host.ready()) {
      return;
    }
    const listed = this.#host.listed();
    // An app the record no longer lists keeps nothing: its saved items go as soon as the record is read without it (the apps spec, rule 17), and a call of it that began
    // before ends its right to commit, whether or not it had kept anything yet.
    await this.#wipeUnlisted(listed);
    const index = await this.#host.index();
    const granted = this.#host.grants();
    const pinned = this.#host.pins();
    const read = index !== undefined && freshness(index.head, this.#host.now()) !== "none" ? index : undefined;
    const loads = this.#host.sandbox() !== undefined;
    const verdicts = listed.map((id) => ({ id, verdict: this.#judge(id, read, index, granted, pinned) }));
    const gone = verdicts.filter((each) => each.verdict.kind === "gone").map((each) => each.id);
    const here = verdicts.flatMap(({ id, verdict }) => (verdict.kind === "gone" ? [] : [{ id, verdict }]));
    const next: Record<string, readonly AppUse[]> = {};
    const pins: Record<string, AppPin> = {};
    const status: Record<string, HubStatus[string]> = {};
    const running = new Map<string, Running>();
    // What the person was shown for an app is used up where a version they were not shown was taken (`#judge`).
    const spent: string[] = [];
    for (const { id, verdict } of here) {
      if (verdict.uses !== undefined) {
        next[id] = verdict.uses;
      }
      if (verdict.pin !== undefined) {
        pins[id] = verdict.pin;
      }
      if (verdict.kind === "runs") {
        running.set(id, verdict.running);
      }
      if (verdict.kind !== "held" && verdict.spent === true) {
        spent.push(id);
      }
      const stands = standingOfVerdict(verdict, loads);
      if (stands !== undefined) {
        status[id] = stands;
      }
    }
    this.#running = running;
    this.#held = new Set(Object.keys(status).filter((id) => status[id]?.state === "held"));
    this.#status = status;
    this.#away = awayOf(read, running, this.#held);
    this.#forgetStale();
    await this.#keepMarks(next, pins, granted, pinned, spent);
    await this.#withdraw(gone);
  }

  /** Takes the apps the Hub withdrew out of the person's apps (the hub spec, rule 28), and their saved items with them. */
  async #withdraw(gone: readonly string[]): Promise<void> {
    if (gone.length > 0) {
      this.#host.log("hubapp.withdrawn", { count: gone.length });
      for (const id of gone) {
        await this.#wipe(id, "delete");
      }
      await this.#host.remove(gone);
    }
  }

  /**
   * Save its files to Drive: the app's own files become the person's, where they are. Refused `not_found` for an app the person's record does not list, one they
   * removed and one the Hub withdrew, so a device racing a withdrawal cannot keep a pulled app's files (a withdrawal wipes and never keeps).
   */
  async keepFiles(app: string): Promise<"done" | "not_found" | "unavailable"> {
    if (!this.#host.ready()) {
      return "unavailable";
    }
    if (!this.#host.listed().includes(app) || this.#host.removed()[app] !== undefined || withdrawn(await this.#host.index(), app)) {
      return "not_found";
    }
    await this.files.keep(app);
    // Where the app seal is made a file is copied out to the person's own, which a full Drive or a backend out of reach can hold back: the person is told, and the app keeps what was not copied.
    return this.files.apps().includes(app) ? "unavailable" : "done";
  }

  /** Clear this app's data: its saved items and its files go by the one wipe, and the app stays listed and starts empty. `not_found` for an id the record does not list. */
  async clear(app: string): Promise<"done" | "not_found" | "unavailable"> {
    if (!this.#host.ready()) {
      return "unavailable";
    }
    if (!this.#host.listed().includes(app)) {
      return "not_found";
    }
    await this.#wipe(app, "replace");
    // A file that could not be deleted now (no key, the backend out of reach) is left for a later pass, and the person is told it did not all go.
    return this.files.apps().includes(app) ? "unavailable" : "done";
  }

  /**
   * Deletes the files and the saved items of `app`, and where the app seal is made destroys the app's folder key: a Clear gives the app a new one (`replace`), a removal or a withdrawal takes
   * the key record away (`delete`). The files go first, each with its record and blobs at the backend, so their records can still be opened; the saved items then go in one step with the key,
   * which is destroyed only when no file of the app stands, and read inside that step. Files that could not be deleted now (no key, the backend out of reach) keep the key until a later pass.
   */
  async #wipe(app: string, mode: ShredMode): Promise<void> {
    await this.files.wipe(app);
    await this.kv.wipe(app, { mode, held: () => this.files.apps().includes(app) });
  }

  /**
   * Deletes the saved items and the files of every app the person's record does not list, those that ran until this pass and those that kept anything. Files a pass
   * could not delete (no key, the backend out of reach) are found again by the next.
   */
  async #wipeUnlisted(listed: readonly string[]): Promise<void> {
    for (const app of new Set([...this.#running.keys(), ...this.kv.apps(), ...this.files.apps(), ...(this.#host.sealedApps?.() ?? [])])) {
      if (!listed.includes(app)) {
        await this.#wipe(app, "delete");
      }
    }
  }

  /**
   * Whether the app still stands as a call of it began: listed and not just removed, running the same code, and its manifest still asks for `api` (saved items or
   * files). The check a commit makes under the app's lock (and the one `#write` makes of a write), so a removal, a hold or an update ends the right at once.
   */
  #stands(running: Running, api: AppUse): boolean {
    const live = this.#alive(running);
    return live !== undefined && usesOf(live.app.manifest).includes(api);
  }

  /** The app as it runs now, when it still stands as a call of `running` began: listed, not just removed, and the same code. */
  #alive(running: Running): Running | undefined {
    const live = this.#running.get(running.app.id);
    return live !== undefined &&
      live.hash === running.hash &&
      this.#host.listed().includes(running.app.id) &&
      this.#host.removed()[running.app.id] === undefined
      ? live
      : undefined;
  }

  /** Keeps what each listed app was granted and the version that runs with the record. Both go with the app they were for, so adding it again is a new consent. */
  async #keepMarks(grants: Grants, pins: AppPins, before: Grants, pinned: AppPins, spent: readonly string[]): Promise<void> {
    if (spent.length === 0 && JSON.stringify(grants) === JSON.stringify(before) && JSON.stringify(pins) === JSON.stringify(pinned)) {
      return;
    }
    const moved = Object.keys(pins).filter((id) => pinned[id] !== undefined && pinned[id].bundle !== pins[id]?.bundle).length;
    if (moved > 0) {
      this.#host.log("hubapp.updated", { count: moved });
    }
    await this.#host.keepGrants(grants, pins, spent);
  }

  /** What becomes of one listed app: withdrawn, held for asking for more, running, or neither (still listed, its grant kept). `read` is the index while its head stands. */
  #judge(id: string, read: HubSkills | undefined, index: HubSkills | undefined, granted: Grants, pinned: AppPins): Verdict {
    const entry = read?.others.find((each) => each.kind === "app" && each.id === id && each.isolate !== undefined);
    if (entry?.isolate === undefined) {
      if (withdrawn(index, id)) {
        return { kind: "gone" };
      }
      // The index is out of reach or has no such entry now: what the person added it with stays until they remove it.
      return { kind: "kept", uses: granted[id], pin: pinned[id] };
    }
    const uses = usesOf(entry.isolate.manifest.read);
    const before = granted[id];
    const now: AppPin = { manifest: entry.isolate.manifest.hash, bundle: entry.isolate.bundle.hash };
    // Consent is to the manifest the person saw, never to the copy this server holds now. One they were shown is granted what it asks for and pinned, whether
    // it is a first add or an update from a page that shows it. Any other is a version they did not see: it takes the pin only where it asks for nothing more
    // than they granted, and otherwise waits, running nothing, until they update it from a page that shows this one (rule 21). Whatever is taken, the grant
    // becomes exactly what that version asks, never what an older and wider one was granted: "asks for nothing more" is then always measured against the
    // version that ran, which is the one the page showed, so a later version cannot win back a capability the person was never shown. What the person was
    // shown is consent to that one version and is used up the moment any other is taken (`spent`): the same manifest published again later is then a
    // version they have not seen, however it came back, and it waits for a tap like any other.
    const seen = this.#host.shown()[id] === now.manifest;
    const spent = !seen && this.#host.shown()[id] !== undefined;
    if (!seen && (before === undefined || uses.some((use) => !before.includes(use)))) {
      return { kind: "held", uses: before, pin: pinned[id], manifest: now.manifest };
    }
    if (this.#host.taken(id)) {
      return { kind: "kept", uses, pin: pinned[id], ...(spent ? { spent: true as const } : {}) };
    }
    const running: Running = {
      app: { id, title: entry.title, manifest: entry.isolate.manifest.read },
      hash: now.bundle,
      manifest: now.manifest,
      code: entry.isolate.bundle.text,
      reviewed: isReviewedDay(entry.reviewed),
    };
    return { kind: "runs", uses, running, pin: now, ...(spent ? { spent: true as const } : {}) };
  }

  /** What the set that can run is, as one line to compare: all a command line is built from (the id, the manifest and the Hub's title), and the code. */
  key(): string {
    return JSON.stringify([...this.#running.values()].map((each) => [each.app.id, each.hash, each.manifest, each.app.title]));
  }

  // The devices are told again when a run moved how the app stands.
  #told(id: string, was: boolean): void {
    if (this.#failing(id) !== was) {
      this.#host.moved?.();
    }
  }

  // One AI call of an app, refused unless its manifest lists the AI. The breakers come first, before anything leaves: the app's calls in a minute and in a UTC day
  // (loop breakers; the account's Sparks are the only money limit, kept by the model layer). A refusal the app can catch is a `SyloError` with one fixed word (`ai.ts`).
  // One that is Sylo's or the provider's (no model, Sparks spent, a provider in trouble) counts for neither side of the run, but only one refused before the request left
  // (`sent` false) gives the call back to the app's day and minute: a call that left was made and paid for, so an app that causes a refusal and catches it cannot loop on it.
  // A reply cut at the token limit or not matching the schema was a real call, the app's, and counts. No answer is ever asked for twice.
  async #ai(running: Running, call: HubAppCall, tally: Tally, ask: AppAiCall): Promise<unknown> {
    if (!usesOf(running.app.manifest).includes("ai")) {
      throw new AppFailed("refused");
    }
    const now = this.#host.now();
    const daily = this.#host.dailyAiCalls ?? AI_CALLS_A_DAY;
    if (!this.limits.takeAi(call.app, daily)) {
      throw this.#daySpent(call.app, daily, tally, now);
    }
    const wait = this.#minute.take(call.app, now);
    if (wait !== undefined) {
      this.limits.giveAi(call.app);
      throw this.#refusedAi(tally, new SyloError("rate_limited", wait));
    }
    let result: AppAiResult;
    try {
      result = await this.#host.ask(call.app, requestOf(ask), call.signal);
    } catch {
      // The host's own trouble: whatever it threw is Sylo's, and none of its words reach the app.
      result = { ok: false, code: "provider_unavailable", counts: false, sent: true };
    }
    if (!result.ok) {
      if (!result.counts) {
        // The call was not the app's own: the run that ends on it says nothing of the app.
        tally.notApps = true;
      }
      if (!result.sent) {
        // Refused before it left: it never was a call, so it takes no place in the app's day or minute. One that left stays counted, whatever it came back with.
        this.limits.giveAi(call.app);
        this.#minute.give(call.app, now);
      }
      if (call.signal.aborted) {
        throw new AppFailed("timeout");
      }
      throw this.#refusedAi(tally, new SyloError(result.code, result.retryAfter));
    }
    if (ask.schema === undefined) {
      return result.text.slice(0, MAX_AI_ANSWER);
    }
    // A reading with no second try: the call was made and paid for, and the app decides what to do with `invalid`.
    if (result.text.length > MAX_AI_ANSWER) {
      throw this.#refusedAi(tally, new SyloError("too_large"));
    }
    const read = readAnswer(result.text, ask.schema);
    if (!read.ok) {
      throw this.#refusedAi(tally, new SyloError("invalid"));
    }
    return read.value;
  }

  // The day's count refused a call. The app's day is spent: it stands paused until the UTC day ends, so the run that ends on it says nothing more of the app, and `over` is
  // not set (the app may answer). A count that could not be kept (an id the Hub never gives, a full day record) refuses too, but is no spent day: nothing pauses for it.
  #daySpent(app: string, daily: number, tally: Tally, now: number): SyloError {
    tally.notApps = true;
    if (this.limits.aiSpent(app, daily)) {
      this.#pause(app, now);
    }
    return this.#refusedAi(tally, new SyloError("rate_limited", secondsToDayEnd(now)));
  }

  // The app's day of AI calls is spent: it stands paused until the UTC day ends. The devices are told when that is new.
  #pause(app: string, now: number): void {
    const day = dayKey(now);
    if (this.#pausedOn.get(app) !== day) {
      this.#pausedOn.set(app, day);
      this.#host.moved?.();
    }
  }

  // One `status.say` of an app: the line it says it is doing, once a minute, only while the app still stands as the call began. Kept in `#says` and nowhere else; the log never
  // sees it. A second within the minute is `rate_limited` with the seconds left, which the app may catch.
  async #say(running: Running, call: HubAppCall, tally: Tally, text: string): Promise<void> {
    const live = this.#alive(running);
    if (live === undefined || call.signal.aborted) {
      tally.notApps = true;
      throw new AppFailed("refused");
    }
    const now = this.#host.now();
    const before = this.#says.get(call.app);
    if (before !== undefined && now - before.at < SAY_EVERY_MS) {
      throw new SyloError("rate_limited", (SAY_EVERY_MS - (now - before.at)) / 1000);
    }
    const line = lineOf(text);
    this.#says.set(call.app, { text: line, at: now, hash: live.hash });
    if (line !== (before?.text ?? "")) {
      this.#host.moved?.();
    }
  }

  // Notes a refusal for the run's log line (a count and the last fixed word, never an instruction, input, message, schema or answer) and hands it back to throw.
  #refusedAi(tally: Tally, error: SyloError): SyloError {
    tally.aiRefused += 1;
    tally.aiCode = error.code;
    return error;
  }

  // A call the app makes of Sylo (its AI, a task): whatever it throws is Sylo's, so the run that ends on it does not count against the app.
  async #hostCall<T>(tally: Tally, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      tally.notApps = true;
      throw error;
    }
  }

  // One write of an app to the person's account (a journal line, a to-do, a proposed fact). The app is told in fixed words, never in anything the account holds. It
  // happens only while the app still stands as it did when the call began (a removal, a hold or an update since ends its right at once, even in a call that is
  // running), within the app's day, and is made by the host's own writer, which carries the app as its source. A write the person's own gates refuse (a to-do they
  // did not ask for, a day with no room) is neither the app's fault nor its count.
  async #write(running: Running, call: HubAppCall, tally: Tally, kind: AppWriteKind, send: (() => Promise<AppWriteResult>) | undefined): Promise<string> {
    const live = this.#running.get(running.app.id);
    if (live === undefined || live.hash !== running.hash || !live.reviewed) {
      tally.notApps = true;
      throw new AppFailed("refused");
    }
    if (send === undefined) {
      return WRITE_ANSWERS.unavailable;
    }
    if (!this.limits.takeWrite(call.app, kind)) {
      tally.over = overMessage(WRITE_WORDS[kind]);
      throw new AppFailed("refused");
    }
    let result: AppWriteResult;
    try {
      result = await this.#hostCall(tally, send);
    } catch (error) {
      this.limits.giveWrite(call.app, kind);
      // Whatever the host's writer threw is Sylo's, and none of its words reach the app.
      throw error instanceof AppFailed ? error : new AppFailed("refused");
    }
    // A write the person's own check turned down is the app's own try and counts, since the check costs the person a model call; one that was there
    // already, had no room or could not be made is nothing the app did, and is given back.
    if (result === "present" || result === "full" || result === "unavailable") {
      this.limits.giveWrite(call.app, kind);
    }
    this.#host.log("hubapp.write", { app: call.app, kind, outcome: result });
    return WRITE_ANSWERS[result];
  }

  /** The saved items and the files of one call of `running`, for the uses its manifest lists. */
  #kept(running: Running, call: HubAppCall, handed: ReadonlyMap<string, Given>): Kept {
    const uses = usesOf(running.app.manifest);
    return {
      kv: uses.includes("kv") ? this.kv.forCall(call.app, () => this.#stands(running, "kv")) : undefined,
      files: uses.includes("files") ? this.files.forCall(call.app, () => this.#stands(running, "files"), handed) : undefined,
    };
  }

  // The app's notice, only for an app whose manifest lists it.
  #notifyApi(running: Running, call: HubAppCall, tally: Tally): Pick<AppApi, "notify"> {
    return usesOf(running.app.manifest).includes("notify") ? { notify: (words) => this.#notify(running, call, tally, words) } : {};
  }

  // One notice of an app to the person. The words are the app's; the app's name beside them is the signed entry's, never what the app says, and every limit and the seal are
  // the notifier's (`Notifier.app`). A refusal of the account's or the notifier's (no keys, no backend, an app that no longer stands) is Sylo's, so the run that ends on one does not
  // count against the app. The log holds the app and how it went, never a word of the notice.
  async #notify(running: Running, call: HubAppCall, tally: Tally, words: { readonly title: string; readonly body: string | undefined }): Promise<"sent"> {
    const send = this.#host.notify;
    let result: AppNoteResult = { ok: false, code: "unavailable" };
    if (send !== undefined && this.#stands(running, "notify")) {
      result = await this.#hostCall(tally, () =>
        send({ app: call.app, from: running.app.title, title: words.title, body: words.body, open: () => this.#stands(running, "notify") }),
      );
    }
    this.#host.log("hubapp.notify", { app: call.app, outcome: result.ok ? "sent" : result.code });
    if (result.ok) {
      return "sent";
    }
    switch (result.code) {
      case "rate_limited":
        throw new SyloError("rate_limited", result.retryAfter);
      case "too_large":
        throw new SyloError("too_large");
      case "invalid":
        throw new AppFailed("refused");
      case "unavailable":
        tally.notApps = true;
        throw new SyloError("unavailable");
    }
  }

  /** The call answered: its saved items are committed and its files kept, if the app still stands. */
  async #commitKept(kept: Kept, tally: Tally): Promise<void> {
    if (kept.kv !== undefined && (await kept.kv.commit()) === "failed") {
      tally.notApps = true;
      throw new AppFailed("refused");
    }
    await kept.files?.commit();
  }

  /** The call did not answer: nothing it set or put stays. */
  async #abandon(kept: Kept): Promise<void> {
    kept.kv?.abandon();
    await kept.files?.abandon();
  }

  /**
   * The files the flags of this call hand the app, read before any app code runs: each flag that says `file: true` holds the id of a file the calling work can read.
   * One it cannot read, or a host with no files, fails the call as a bad flag, in the command's own words; the files live for the call alone.
   */
  async #handed(
    running: Running,
    call: HubAppCall,
    tool: { readonly takes: readonly { readonly name: string; readonly file?: boolean | undefined }[] },
  ): Promise<Map<string, Given>> {
    const handed = new Map<string, Given>();
    if (!usesOf(running.app.manifest).includes("files")) {
      return handed;
    }
    let bytes = 0;
    for (const flag of tool.takes) {
      const id = flag.file === true ? call.args[flag.name] : undefined;
      if (id === undefined || handed.has(id)) {
        continue;
      }
      const found = await call.given?.(id);
      bytes += found?.bytes.length ?? 0;
      if (found === undefined || bytes > MAX_FILE_READ_BYTES) {
        throw new CommandError({
          code: "invalid_flag_value",
          message: `--${flag.name} needs a file you can read, and that id isn't one.`,
          hint: "sylo files list shows the files with their ids.",
        });
      }
      handed.set(id, {
        info: { id: found.entry.id, name: found.entry.name, type: found.entry.media, size: found.entry.size, at: found.entry.at },
        bytes: found.bytes,
      });
    }
    return handed;
  }

  /** One call of a tool of an installed app, in its sandbox. */
  async run(call: HubAppCall): Promise<string> {
    const live = this.#running.get(call.app);
    const tool = live?.app.manifest.tools.find((each) => each.name === call.tool);
    if (live === undefined || tool === undefined) {
      throw refused("That app is not added.", "not_found");
    }
    const running = heldTo(live, call.uses);
    const sandbox = this.#host.sandbox();
    if (sandbox === undefined) {
      throw refused("Hub apps do not run on this server yet.");
    }
    const handed = await this.#handed(running, call, tool);
    const startedAt = this.#host.now();
    const asksTasks = usesOf(running.app.manifest).includes("task");
    // A write to the person's account is offered only to an app a person at Sylo read, and only for what its manifest lists (the apps spec, rule 18).
    const asks = (use: AppUse): boolean => running.reviewed && usesOf(running.app.manifest).includes(use);
    // What the host gave this call to write with, or none (a host with no journal, list or cards): `#write` answers that it is not available.
    const { journal: writing, todo: adding, propose: proposing } = call;
    // `over` is the fixed words of the limit the call ran into, which the person's Sylo says in place of whatever the app answered.
    const tally: Tally = { over: undefined, notApps: false, aiRefused: 0, aiCode: undefined };
    const standing = this.#failing(call.app);
    // The app's saved items and its own files, only for an app whose manifest lists them: bound to this app here, committed once below when the call has answered.
    const kept = this.#kept(running, call, handed);
    const { kv, files } = kept;
    try {
      const { text, report } = await sandbox.run(
        { id: running.app.id, hash: running.hash, code: running.code, api: apiOf(running.app.manifest) },
        call.tool,
        call.args,
        {
          ai: (ask) => this.#ai(running, call, tally, ask),
          say: (words) => this.#say(running, call, tally, words),
          ...(kv === undefined ? {} : { kv: this.#kvApi(kv, tally, call.app) }),
          ...(files === undefined ? {} : { files: this.#filesApi(files, tally, call.app) }),
          ...this.#notifyApi(running, call, tally),
          ...(asksTasks
            ? {
                task: async (brief: string) => {
                  if (!this.limits.startTask(call.app)) {
                    tally.over = overMessage("tasks");
                    throw new AppFailed("refused");
                  }
                  return this.#hostCall(tally, () => call.startTask(brief));
                },
              }
            : {}),
          ...(asks("journal.write")
            ? {
                journal: (ask: string, done: string) => this.#write(running, call, tally, "journal", writing && (() => writing({ ask, done }))),
              }
            : {}),
          ...(asks("todo.write")
            ? {
                todo: (title: string) => this.#write(running, call, tally, "todos", adding && (() => adding(title))),
              }
            : {}),
          ...(asks("memory.propose")
            ? {
                propose: (fact: string) => this.#write(running, call, tally, "facts", proposing && (() => proposing(fact))),
              }
            : {}),
        },
        call.signal,
      );
      // The call answered: its saved items are committed now, if the app still stands. A commit the account's room or its keys did not hold is not the app's, and
      // is not passed off as saved.
      await this.#commitKept(kept, tally);
      this.#host.log("hubapp.run", {
        app: call.app,
        tool: call.tool,
        ok: true,
        ms: this.#host.now() - startedAt,
        ai: report.aiCalls,
        tasks: report.tasks,
        journal: report.journal,
        todos: report.todos,
        facts: report.facts,
        ...this.#aiLog(tally),
      });
      this.#ended(running, true);
      this.#told(call.app, standing);
      return text;
    } catch (error) {
      await this.#abandon(kept);
      this.#host.log("hubapp.run", {
        app: call.app,
        tool: call.tool,
        ok: false,
        reason: error instanceof AppFailed ? error.reason : "threw",
        ms: this.#host.now() - startedAt,
        ...this.#aiLog(tally),
      });
      this.#ended(running, tally.over !== undefined || tally.notApps || call.signal.aborted ? undefined : false);
      this.#told(call.app, standing);
      throw this.#refusal(error, tally.over);
    }
  }

  // The AI refusals of a run, for its log line: a count and the last fixed word.
  #aiLog(tally: Tally): { ai_refused?: number; ai_code?: string } {
    return tally.aiRefused === 0 || tally.aiCode === undefined ? {} : { ai_refused: tally.aiRefused, ai_code: tally.aiCode };
  }

  // The saved items an app is handed: a refusal of the account's or the store's is Sylo's, so the run that ends on one does not count against the app.
  #kvApi(kv: KvCall, tally: Tally, app: string): KvApi {
    const noted = async <T>(call: Promise<T>): Promise<T> => {
      try {
        return await call;
      } catch (error) {
        if (error instanceof SyloError && error.code === "unavailable") {
          tally.notApps = true;
        }
        throw error;
      }
    };
    // A staging fault (hub-apps/faults.ts) is answered before the store is touched; where there is none, the calls are as they were.
    const faults = this.#host.faults;
    return {
      get: (key) => noted(faulted(faults, app, () => kv.get(key))),
      set: (key, value) => noted(faulted(faults, app, () => kv.set(key, value))),
      delete: (key) => noted(faulted(faults, app, () => kv.delete(key))),
      list: (prefix) => noted(faulted(faults, app, () => kv.list(prefix))),
    };
  }

  // The app's own files an app is handed: a refusal of the account's or the store's is Sylo's, so the run that ends on one does not count against the app.
  #filesApi(files: FilesCall, tally: Tally, app: string): FilesApi {
    const noted = async <T>(call: Promise<T>): Promise<T> => {
      try {
        return await call;
      } catch (error) {
        if (error instanceof SyloError && error.code === "unavailable") {
          tally.notApps = true;
        }
        throw error;
      }
    };
    const faults = this.#host.faults;
    return {
      put: (bytes, options) => noted(faulted(faults, app, () => files.put(bytes, options))),
      read: (id) => noted(faulted(faults, app, () => files.read(id))),
      list: () => noted(faulted(faults, app, () => files.list())),
      remove: (id) => noted(faulted(faults, app, () => files.remove(id))),
      given: () => noted(faulted(faults, app, () => files.given())),
    };
  }

  // What a failed run is said to be to its caller: the app's AI calls spent, the command's own error, or that the app stopped.
  #refusal(error: unknown, over: string | undefined): CommandError {
    if (over !== undefined) {
      return refused(over, "limit_reached");
    }
    if (error instanceof CommandError) {
      return error;
    }
    return refused(error instanceof AppFailed && error.reason === "timeout" ? "The app took too long and was stopped." : "The app stopped before it answered.");
  }
}
