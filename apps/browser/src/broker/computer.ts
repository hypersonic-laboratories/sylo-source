// Your Sylo's computer in the box (the browser-box spec, rules 160 to 166): code your Sylo wrote, run as the box's one user in ~/Sylo, in a
// process group of its own that is killed whole at the run's limit and as it ends; its output kept for the parts that follow; and the files
// of ~/Sylo listed, put in and taken out, never through a link. Nothing here reads a page or touches Chrome, so its calls run beside the
// task's and the views' (rule 160). It logs nothing: a run's code, output and paths are the person's (rule 61).
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, lstat, mkdir, mkdtemp, open, readdir, readFile, rename, rm, unlink, writeFile } from "node:fs/promises";
import { constants as os, tmpdir } from "node:os";
import { join } from "node:path";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import {
  type BoxComputerJob,
  COMPUTER_JOB_MAX_MS,
  COMPUTER_KEPT_PUT_MINOR,
  COMPUTER_PART_BYTES,
  COMPUTER_RECEIVED_MINOR,
  type ComputerLanguage,
  isComputerFilePath,
  MAX_COMPUTER_FILE_BYTES,
  MAX_COMPUTER_JOB_TAIL,
  MAX_COMPUTER_JOBS_KEPT,
  MAX_COMPUTER_JOBS_RUNNING,
  MAX_COMPUTER_LISTING_TEXT,
  MAX_COMPUTER_OUTPUT_BYTES,
  MAX_COMPUTER_PUT_BYTES,
  MAX_LISTED_COMPUTER_FILES,
} from "@sylo/protocol/box/ops";
import { CallEnded, cancelled, failed, type RunningCall, refused } from "./calls.ts";
import { type Held, HeldFolder, holdFolder, type Way } from "./computer-folder.ts";
import {
  BWRAP,
  builtJail,
  bwrapArgv,
  type Capability,
  CLOSER,
  capability,
  HANDSHAKE,
  type Jail,
  jailKey,
  jailOf,
  MASK_FD,
  type Mask,
  maskCapability,
  maskHandles,
  openFolders,
  PLAIN_JAIL,
  PROBE_MS,
  type ProcMode,
  type Root,
  readTools,
  secretMasks,
  within,
} from "./computer-jail.ts";
import { STAGED_PREFIX, Streams, type StreamsOptions } from "./computer-put.ts";
import { HIDDEN_KEY, hideKept, KEPT_FORM_BYTES, KeptOverflow, type KeptPlace, type KeptStore, keptPlaces } from "./kept.ts";
import { hiddenPlaces, holdsMark, keysBack, withKeys } from "./kept-back.ts";

/** What a run's code sees of the environment, and nothing else: no variable of the broker's, the start's secret above all (rule 161). */
const RUN_PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

/**
 * A run's `PATH` (rule 161): the system's own, then `~/.local/bin`, where what the box's user installed goes (pip, npm's global prefix, a
 * program's release), so it is found after root's programs and never in their place.
 */
export function runPath(home: string): string {
  return `${RUN_PATH}:${home}/.local/bin`;
}
/** What a program a run started opens a page with: the box's own Chrome (rule 161). */
const OPENER = "/usr/local/bin/box-open";
/** The program each language runs with, found on the run's `PATH`, and the name its code file gets. */
/** How often an edit is made again to a file a program keeps writing, before it is said as `changed` (rule 212). */
const EDIT_LAPS = 20;
const INTERPRETERS: Readonly<Record<ComputerLanguage, string>> = Object.freeze({ python: "python3", javascript: "node", shell: "bash" });
const CODE_FILES: Readonly<Record<ComputerLanguage, string>> = Object.freeze({ python: "run.py", javascript: "run.mjs", shell: "run.sh" });
/**
 * How long the box waits for a run's output to end once its interpreter ended and its group was killed: a process that left the group and
 * still holds the pipe would hold the answer for as long as it lives.
 */
const DRAIN_MS = 2000;
/** The most entries a listing looks at (rule 163), past which it counts none. */
const MAX_LISTED_ENTRIES = 100_000;

/**
 * The bytes the box has received over the network since it started, on every interface but the loopback, from the text of `/proc/net/dev` (rule 161);
 * undefined when the text holds no such interface, or when the count of any one of them does not read (a count that is left out would undercount, and
 * a run's count is only ever allowed to be too high). Content reaches a program only through one of them, so what a run brings in shows as the counter
 * rising while it goes, whatever it prints and whichever way it asks.
 */
export function receivedBytes(devText: string): number | undefined {
  let total: number | undefined;
  for (const line of devText.split("\n")) {
    const colon = line.indexOf(":");
    const name = colon < 0 ? "" : line.slice(0, colon).trim();
    if (name === "" || name === "lo") {
      continue;
    }
    const counted = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/u)[0];
    const bytes = Number(counted);
    if (!/^[0-9]+$/u.test(counted ?? "") || !Number.isSafeInteger(bytes)) {
      return undefined;
    }
    total = (total ?? 0) + bytes;
  }
  return total;
}

const readReceived = async (): Promise<number | undefined> => receivedBytes(await readFile("/proc/net/dev", "utf8").catch(() => ""));

/**
 * The processes that have no parent but the box's init, from the text of each one's `/proc/<pid>/stat`, each as `pid:start` (its start, in ticks since the
 * box's boot, tells a process from a later one that took its number); a zombie is none. A program that leaves its group (`setsid`, a double fork) and
 * outlives its run is reparented there, whatever it does with its output, so one that appears while a run goes is a process the run left behind (rule 161).
 */
export function orphanedProcesses(stats: readonly string[]): ReadonlySet<string> {
  const orphans = new Set<string>();
  for (const text of stats) {
    // The name between the parentheses may hold anything, so the fields are counted from the last closing one: state, parent, ... start (the 22nd).
    const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
    const pid = Number.parseInt(text, 10);
    if (Number.isSafeInteger(pid) && fields[0] !== "Z" && fields[1] === "1" && /^[0-9]+$/u.test(fields[19] ?? "")) {
      orphans.add(`${pid}:${fields[19]}`);
    }
  }
  return orphans;
}

/** Those processes now; undefined where the box cannot list them. */
async function readOrphans(): Promise<ReadonlySet<string> | undefined> {
  try {
    const names = (await readdir("/proc")).filter((name) => /^[1-9][0-9]*$/u.test(name));
    const stats = await Promise.all(names.map((name) => readFile(`/proc/${name}/stat`, "utf8").catch(() => "")));
    return orphanedProcesses(stats.filter((text) => text !== ""));
  } catch {
    return undefined;
  }
}

export interface ComputerOptions {
  /** `~/Sylo`, where a run works and the files are listed, put and taken (rule 161). */
  readonly folder: string;
  /** The box's user's home, the run's `HOME`. */
  readonly home: string;
  /** Where each run's code file gets a folder of its own, outside `folder`; the system's temporary folder without. */
  readonly scratch?: string;
  /** The program each language runs with; a test gives absolute ones. */
  readonly interpreters?: Partial<Record<ComputerLanguage, string>>;
  /** The keys kept in the box: every value in them is hidden from a run's output (rule 192). */
  readonly kept?: KeptStore;
  /** The bytes the box has received over the network so far (rule 161); a test gives its own, and the box reads `/proc/net/dev`. */
  readonly received?: () => Promise<number | undefined>;
  /** The processes whose parent is the box's init (`orphanedProcesses`); a test gives its own, and the box reads `/proc`. Undefined where it cannot be listed. */
  readonly orphans?: () => Promise<ReadonlySet<string> | undefined>;
  /** Bubblewrap, where a jail (rule 161) is built; a test gives its own, and the box's is `/usr/local/bin/bwrap`. */
  readonly bwrap?: string;
  /** How long a probe of bubblewrap, and a jail's start, may take before the box takes it as not built; ten seconds without. */
  readonly jailMs?: number;
  /** A test's box with no bubblewrap: its runs start with no jail, which the broker's never do (`PLAIN_JAIL`). */
  readonly bare?: boolean;
  /** A test's hook, called when a jail's folders are open and before bubblewrap starts, where a link could be put in a folder's place. */
  readonly opened?: () => Promise<void>;
  /** A test's hook, called as each folder of ~/Sylo is held for a file's call, where a link could be put in its place. */
  readonly held?: Held;
  readonly now?: () => number;
  /** Six lowercase hexadecimal digits for the ids of this broker's jobs; drawn at random without (rule 195). */
  readonly boot?: string;
  /** A test's own wait for a stream's next part and free bytes of the disk (rule 206). */
  readonly streams?: Omit<StreamsOptions, "folder" | "held">;
}

/** What comes in parts until the last: a run's code, or a file put in. The key is what every later part names as the first did. */
interface Incoming {
  readonly key: string;
  readonly chunks: Uint8Array[];
}

/**
 * One job (rule 195): the code of a `computer_run` with `background`, running in a session and group of its own after the call that started it
 * answered. Its output is not kept whole: only the latest of it, for the listing and for the end the edge tells.
 */
interface Job {
  readonly id: string;
  readonly child: ChildProcess;
  readonly startedAt: number;
  state: BoxComputerJob["state"];
  endedAt?: number;
  exit?: number;
  /** The process has gone and its group been ended; a stop after that signals nothing. */
  exited?: true;
  /** The latest of what it printed, held as a run's output is (rule 192) with the room to hide a key across the cut. */
  readonly output: Output;
  /** The limit on its time: the box stops it there. */
  readonly timer: ReturnType<typeof setTimeout>;
}

/** How much of a job's latest output a listing is cut from: room for the 800 code points at four bytes each, besides the room to hide a key. */
const JOB_TAIL_BYTES = 4 * MAX_COMPUTER_JOB_TAIL;
/** The control characters a job's tail shows as U+FFFD, but for the tab and the line feed: the listing is a line of JSON the model reads. */
const TAIL_CONTROL = /[^\P{Cc}\t\n]/gu;

/** The descriptors a jailed process is given after the handshake's: the workspace's on `WORKSPACE_FD` (nothing there without one), then what the masks put back. */
function jailStdio(jailed: Jailed): (number | "ignore")[] {
  if (jailed.kept.length === 0) {
    return jailed.workspace === undefined ? [] : [jailed.workspace.fd];
  }
  return [jailed.workspace?.fd ?? "ignore", ...jailed.kept.map((handle) => handle.fd)];
}

/** A jail built for a run: bubblewrap's arguments (rule 161) and whether it is the offline kind. */
interface Jailed {
  readonly argv: string[];
  readonly offline: boolean;
  /** The workspace's folder, open for the process to be given (`WORKSPACE_FD`). */
  readonly workspace?: FileHandle;
  /** What the masks put back, open for the process to be given from `MASK_FD` on, in bubblewrap's order (`maskHandles`). */
  readonly kept: readonly FileHandle[];
  /** Lets the folder and those go: the process has its own by then. */
  readonly close: () => Promise<void>;
}

/** A process started: and, when it is in a jail, whether the jail was built, which is known soon after it starts. */
interface Started {
  readonly child: ChildProcess;
  readonly built?: Promise<boolean>;
}

interface Ran {
  /** The interpreter's exit code, or 128 and the signal's number, as a shell writes one (rule 161). */
  readonly exit: number;
  readonly ms: number;
  readonly stopped: boolean;
  /** What it printed, to be shown by `#shown` once the keys kept in the box are hidden. */
  readonly captured: Output;
  readonly why: "ended" | "seconds" | "budget" | "cancelled";
}

export class Computer {
  readonly #folder: string;
  readonly #home: string;
  readonly #scratch: string;
  readonly #interpreters: Readonly<Record<ComputerLanguage, string>>;
  readonly #now: () => number;
  readonly #kept: KeptStore | undefined;
  readonly #received: () => Promise<number | undefined>;
  readonly #orphans: () => Promise<ReadonlySet<string> | undefined>;
  readonly #bwrap: string;
  readonly #jailMs: number;
  readonly #opened: (() => Promise<void>) | undefined;
  readonly #held: Held | undefined;
  /** Whether this box can build jails, found by trying (`capability`) and kept once bubblewrap has said it cannot or can. */
  #capable: Promise<Capability> | undefined;
  #masked: Promise<"yes" | "no" | "unknown"> | undefined;
  /** Only a test sets it: run with no jail at all, in a box with no bubblewrap. The broker never does. */
  readonly #bare: boolean;
  #code: Incoming | undefined;
  #put: Incoming | undefined;
  /** The files put in as streams (rules 204 to 207), and whether what an earlier broker's left in ~/Sylo was swept at this one's first call. */
  readonly #streams: Streams;
  #swept: Promise<void> | undefined;
  /** The last run's output and the last file taken, for the parts that follow (rules 162 and 165): memory alone. */
  #output: Uint8Array | undefined;
  #taken: Uint8Array | undefined;
  /** The run going now, so a box that stops kills its group. */
  #running: ChildProcess | undefined;
  /** The jobs of this start of the box, in the order they began, and the number of the next (rule 195). */
  readonly #jobs: Job[] = [];
  #jobNumber = 0;
  /** What every id this broker gives a job ends with, so a broker started again in the same box start never gives one twice. */
  readonly #boot: string;

  constructor(options: ComputerOptions) {
    this.#folder = options.folder;
    this.#home = options.home;
    this.#scratch = options.scratch ?? tmpdir();
    this.#interpreters = { ...INTERPRETERS, ...options.interpreters };
    this.#now = options.now ?? Date.now;
    this.#kept = options.kept;
    this.#received = options.received ?? readReceived;
    this.#orphans = options.orphans ?? readOrphans;
    this.#bwrap = options.bwrap ?? BWRAP;
    this.#jailMs = options.jailMs ?? PROBE_MS;
    this.#opened = options.opened;
    this.#held = options.held;
    this.#bare = options.bare === true;
    this.#boot = options.boot ?? randomBytes(3).toString("hex");
    this.#streams = new Streams({ ...options.streams, folder: options.folder, held: options.held });
  }

  /** Carries out a call of the computer's line. */
  async call(call: RunningCall): Promise<string> {
    this.#swept ??= this.#streams.sweep();
    await this.#swept;
    switch (call.op) {
      case "computer_run":
        return this.#runPart(call);
      case "computer_jobs":
        return this.#listJobs(call.args.stop === undefined ? undefined : String(call.args.stop));
      case "computer_output":
        return partOf(this.#output, Number(call.args.part));
      case "computer_files":
        return this.#files(call);
      case "computer_put":
        return this.#putPart(call);
      case "computer_file":
        return this.#file(String(call.args.path));
      case "computer_take":
        return partOf(this.#taken, Number(call.args.part));
      default:
        throw refused("unsupported");
    }
  }

  /** The box stops: a run still going is killed with its group, and what was kept goes. */
  stop(): void {
    killGroup(this.#running);
    for (const job of this.#jobs) {
      this.#endJob(job, "stopped");
    }
    this.#code = undefined;
    this.#put = undefined;
    this.#streams.stop();
    this.#output = undefined;
    this.#taken = undefined;
  }

  /**
   * The jail this run starts in: the one it asks for, or the plain one every run is in (`PLAIN_JAIL`); `undefined` only in a test's box with no bubblewrap.
   * A jail the box cannot build or name refuses the run, so it never starts without it (rule 161).
   */
  async #jailToStart(call: RunningCall): Promise<Jail | undefined> {
    const asked = jailOf(call.args);
    if (asked === null) {
      throw failed("failed");
    }
    // A run that asks for no jail is still one with the network and the masks of `secretMasks`, so no run of your Sylo's code reads the box user's sign-ins.
    const jail = asked ?? (this.#bare ? undefined : PLAIN_JAIL);
    // A box that cannot build the jail runs nothing that needs it (rule 161): the edge reads this as the box's, and not as one run's failure.
    if (jail !== undefined) {
      const capable = jail === PLAIN_JAIL ? await this.#maskable() : await this.#capability();
      if (!capable.jails) {
        throw capable.definitive ? refused("unsupported", "no_jail") : failed("failed");
      }
    }
    return jail;
  }

  // The code's parts in order, as an upload's (rule 161); with the last, the run.
  async #runPart(call: RunningCall): Promise<string> {
    const { language, seconds, part, parts, size } = call.args;
    const incoming = nextPart(this.#code, JSON.stringify([language, seconds, parts, size, jailKey(call.args)]), call);
    this.#code = incoming;
    if (Number(part) < Number(parts)) {
      return JSON.stringify({ part, parts });
    }
    this.#code = undefined;
    // A jail the call asks for and the box cannot name is no run at all (rule 161): never one without it.
    const jail = await this.#jailToStart(call);
    if (call.args.background === "yes") {
      return this.#startJob(language as ComputerLanguage, Buffer.concat(incoming.chunks), jail);
    }
    // A run's output is the last run's from here: the one before goes whatever this one does.
    this.#output = undefined;
    // What the box received while the run went (rule 161): counted from just before it starts to just after it ends, its output drained.
    const before = await this.#received().catch(() => undefined);
    const orphansBefore = await this.#orphans().catch(() => undefined);
    const ran = await this.#run(language as ComputerLanguage, Number(seconds), Buffer.concat(incoming.chunks), call, jail);
    const after = await this.#received().catch(() => undefined);
    const orphansAfter = await this.#orphans().catch(() => undefined);
    const output = await this.#shown(ran.captured);
    this.#output = output;
    if (ran.why === "budget") {
      throw failed("budget");
    }
    if (ran.why === "cancelled") {
      throw cancelled();
    }
    const outputParts = Math.ceil(output.length / COMPUTER_PART_BYTES);
    const answer = { exit: ran.exit, ms: ran.ms, stopped: ran.stopped, size: output.length, parts: outputParts };
    if (call.minor < COMPUTER_RECEIVED_MINOR) {
      return JSON.stringify(answer);
    }
    // A counter that went backwards, or that could not be read at either end, says nothing: null, and the run counts as having brought content in. So does
    // a run that left a process behind, whatever it fetched while the run went: it can go on fetching, or serve what it fetched, after the count ends.
    const left = orphansBefore === undefined || orphansAfter === undefined || [...orphansAfter].some((each) => !orphansBefore.has(each));
    const received = left || before === undefined || after === undefined || after < before ? null : after - before;
    return JSON.stringify({ ...answer, received });
  }

  // A job (rule 195): the code written as a run's is, started in a group of its own, its call answered with its id at once. At most four go at
  // once; past the eight the box keeps a record of, the oldest that ended is forgotten. Nothing is kept of it but its latest output, in memory.
  async #startJob(language: ComputerLanguage, code: Uint8Array, jail: Jail | undefined): Promise<string> {
    if (this.#jobs.filter((each) => each.state === "running").length >= MAX_COMPUTER_JOBS_RUNNING) {
      throw refused("busy");
    }
    const scratch = await this.#written(language, code).catch(() => undefined);
    if (scratch === undefined) {
      throw failed("failed");
    }
    const jailed = await this.#jailed(jail, scratch);
    const started = jailed === null ? undefined : await this.#spawnClosing(language, join(scratch, CODE_FILES[language]), jailed);
    // A job whose jail was not built did not start: its process is gone and the call is refused (rule 161). One that is not built in time is not.
    if (started === undefined || (started.built !== undefined && !(await within(started.built, this.#jailMs)))) {
      if (started !== undefined) {
        killGroup(started.child);
      }
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      throw failed("failed");
    }
    const child = started.child;
    this.#jobNumber += 1;
    const job: Job = {
      id: `j${this.#jobNumber}-${this.#boot}`,
      child,
      startedAt: this.#now(),
      state: "running",
      output: this.#capture("latest", JOB_TAIL_BYTES),
      timer: setTimeout(() => this.#endJob(job, "stopped"), COMPUTER_JOB_MAX_MS),
    };
    job.timer.unref();
    this.#jobs.push(job);
    while (this.#jobs.length > MAX_COMPUTER_JOBS_KEPT) {
      const gone = this.#jobs.findIndex((each) => each.state !== "running");
      this.#jobs.splice(gone < 0 ? 0 : gone, 1);
    }
    child.stdout?.on("data", (chunk: Buffer) => job.output.add(chunk));
    child.once("error", () => this.#finishJob(job, 127, scratch));
    child.once("exit", (exit, signal) => {
      // What it started that stayed in its group ends with it, as a run's does; its last output is read for no longer than a run's is.
      job.exited = true;
      killGroup(child);
      const status = exit ?? 128 + (signal === null ? 0 : (os.signals[signal] ?? 0));
      child.once("close", () => this.#finishJob(job, status, scratch));
      setTimeout(() => this.#finishJob(job, status, scratch), DRAIN_MS).unref();
    });
    return JSON.stringify({ job: job.id });
  }

  /** The job ended: noted once, the first time this is called for it, and what it left of its code removed. */
  #finishJob(job: Job, exit: number, scratch: string): void {
    clearTimeout(job.timer);
    if (job.endedAt === undefined) {
      job.endedAt = this.#now();
      job.exit = Math.min(255, exit);
      job.state = "ended";
    }
    rm(scratch, { recursive: true, force: true }).catch(() => undefined);
  }

  /** The job is stopped now: its group killed, its end noted as a stop, whatever code the kill shows. */
  #endJob(job: Job, state: "stopped"): void {
    if (job.state !== "running") {
      return;
    }
    job.state = state;
    job.endedAt = this.#now();
    clearTimeout(job.timer);
    if (job.exited !== true) {
      killGroup(job.child);
    }
  }

  /** The jobs, oldest first, each with its latest output with the keys kept in the box hidden (rule 192); `stop` first stops the job it names. */
  async #listJobs(stop: string | undefined): Promise<string> {
    if (stop !== undefined) {
      const job = this.#jobs.find((each) => each.id === stop);
      if (job === undefined) {
        throw refused("not_found");
      }
      this.#endJob(job, "stopped");
    }
    const now = this.#now();
    const jobs: BoxComputerJob[] = [];
    for (const job of this.#jobs) {
      // Hidden before it is cut (rule 192), and a key the job has begun to print and not finished is hidden as far as it has come.
      // The state is read in the same tick the capture is read: a job that ends while the keys are being hidden must not be listed as ended with
      // the output it had before, which would show a finished job's tail short of its last lines.
      const { state, endedAt, exit } = job;
      const shown = this.#shown(job.output);
      const text = new TextDecoder().decode(await shown).replaceAll(TAIL_CONTROL, "\uFFFD");
      const tail = [...text].slice(-MAX_COMPUTER_JOB_TAIL).join("");
      const ms = (endedAt ?? now) - job.startedAt;
      jobs.push(state === "ended" ? { id: job.id, state, ms, exit: exit ?? 0, tail } : { id: job.id, state, ms, tail });
    }
    return JSON.stringify({ jobs });
  }

  async #run(language: ComputerLanguage, seconds: number, code: Uint8Array, call: RunningCall, jail: Jail | undefined): Promise<Ran> {
    const scratch = await this.#written(language, code).catch(() => undefined);
    if (scratch === undefined) {
      throw failed("failed");
    }
    try {
      const built = await this.#jailed(jail, scratch);
      if (built === null) {
        throw failed("failed");
      }
      return await this.#spawned(language, seconds, join(scratch, CODE_FILES[language]), call, built);
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** A capture of what a program prints, with the room to hide a key across its cut (rule 192) where keys are kept. */
  #capture(side: "first" | "latest", most: number): Output {
    return new Output(side, most, this.#kept === undefined ? 0 : KEPT_FORM_BYTES);
  }

  /**
   * What a capture shows, the same for a run and a job (rule 192): the keys kept in the box hidden in all it holds, then a run's first `most` bytes or a
   * job's latest. Where the box dropped some of the output, the room it held past them is what shows whether a key lies across that cut: it is hidden whole
   * by its own bytes, all of them there, and the room itself is never shown. The end of what is held is an open end, and a key across it is hidden as far
   * as it has come, when the program is still printing, and for a run too: the broker cannot know that a run finished printing (it may have been stopped,
   * killed or crashed with a buffer half written), so every capture's end is an open one.
   */
  async #shown(output: Output): Promise<Uint8Array> {
    try {
      return await this.#shownClean(output);
    } catch (error) {
      // More places to hide than are worked through (`KeptOverflow`): the capture is not shown, one mark stands for all of it.
      if (error instanceof KeptOverflow) {
        return Buffer.from(HIDDEN_KEY);
      }
      throw error;
    }
  }

  async #shownClean(output: Output): Promise<Uint8Array> {
    const raw = output.bytes();
    if (output.side === "latest") {
      return this.#cleaned(raw, output.cut ? { from: Math.min(raw.length, output.margin) } : {});
    }
    // The marks can be longer than what they hide, so what is shown is cut to the most a run keeps once more.
    return (await this.#cleaned(raw, output.cut ? { to: output.most } : {})).subarray(0, output.most);
  }

  /**
   * The output with every key kept in the box hidden (rule 192), whatever the code printed; unchanged where none is kept. It is hidden in the
   * bytes, none decoded, so what is no text keeps its size, its end is an open one (`hideKept`), and only what is between the `cut`'s two ends is given.
   */
  async #cleaned(output: Uint8Array, cut: { readonly from?: number; readonly to?: number } = {}): Promise<Uint8Array> {
    const values = this.#kept === undefined || output.length === 0 ? [] : await this.#kept.values();
    return hideKept(output, values, { ...cut, open: true });
  }

  /** The places of a file that a take of it hides (rule 165), a file with more than are worked through refused as a take refuses it. */
  async #hiddenIn(file: Uint8Array): Promise<readonly KeptPlace[]> {
    const values = (await this.#kept?.values()) ?? [];
    try {
      return values.length === 0 ? [] : keptPlaces(file, values, { open: true });
    } catch (error) {
      throw error instanceof KeptOverflow ? failed("too_large") : error;
    }
  }

  /** The code in a folder of its own outside ~/Sylo, which only the box's user reads: the folder. */
  async #written(language: ComputerLanguage, code: Uint8Array): Promise<string> {
    await mkdir(this.#folder, { recursive: true });
    const scratch = await mkdtemp(join(this.#scratch, "sylo-run-"));
    await writeFile(join(scratch, CODE_FILES[language]), code, { mode: 0o600 });
    return scratch;
  }

  /**
   * What a jail asked for becomes (rule 161): bubblewrap's arguments, or nothing for a run asked to be none. A jail that cannot be named here (no
   * bubblewrap to find /proc with, a folder that is a link) is `null`, and the run is refused: it is never started without the jail it asked for.
   */
  async #jailed(jail: Jail | undefined, scratch: string): Promise<Jailed | undefined | null> {
    if (jail === undefined) {
      return undefined;
    }
    const plain = jail === PLAIN_JAIL;
    const capable = plain ? await this.#maskable() : await this.#capability();
    const folders = capable.jails ? await openFolders(jail, this.#folder).catch(() => null) : null;
    if (!capable.jails || folders === null) {
      return null;
    }
    let masks: Mask[] = [];
    const closing = async (): Promise<void> => {
      await Promise.all([folders.workspace, ...maskHandles(masks)].map((handle) => handle?.close().catch(() => undefined)));
    };
    try {
      await this.#opened?.();
      const tools = jail.offline ? await readTools(this.#home) : [];
      masks = jail.offline ? [] : await secretMasks(this.#home, this.#folder);
      const argv = bwrapArgv(jail, {
        sylo: this.#folder,
        home: this.#home,
        scratch,
        proc: "proc" in capable ? (capable.proc as ProcMode) : "tmpfs",
        roots: "roots" in capable ? (capable.roots as readonly Root[]) : [],
        tools,
        masks,
        workspaceFd: folders.workspace !== undefined,
      });
      const kept = maskHandles(masks);
      return { argv, offline: jail.offline, ...(folders.workspace === undefined ? {} : { workspace: folders.workspace }), kept, close: closing };
    } catch {
      await closing();
      return null;
    }
  }

  /** Whether the box can build the jail every run starts in (`maskCapability`): asked once while bubblewrap's answer stands, and again after a probe that could not tell. */
  async #maskable(): Promise<{ readonly jails: true } | { readonly jails: false; readonly definitive: boolean }> {
    this.#masked ??= maskCapability(this.#bwrap, this.#jailMs);
    const asked = this.#masked;
    const answer = await asked;
    if (answer === "unknown" && this.#masked === asked) {
      this.#masked = undefined;
    }
    return answer === "yes" ? { jails: true } : { jails: false, definitive: answer === "no" };
  }

  /** Whether the box can build jails (`capability`): asked once while bubblewrap's answer stands, and again after a probe that could not tell. */
  async #capability(): Promise<Capability> {
    this.#capable ??= capability(this.#bwrap, this.#jailMs);
    const asked = this.#capable;
    const answer = await asked;
    if (!answer.jails && !answer.definitive && this.#capable === asked) {
      this.#capable = undefined;
    }
    return answer;
  }

  /** `#spawn`, with the workspace's folder and what the masks put back, which the jail was given, let go once the process has them. */
  async #spawnClosing(language: ComputerLanguage, file: string, jailed: Jailed | undefined): Promise<Started | undefined> {
    try {
      return this.#spawn(language, file, jailed);
    } finally {
      await jailed?.close();
    }
  }

  // A session and group of its own (`detached`), so one signal reaches everything it started that stayed in the group. `sh` joins standard
  // error to standard output in one pipe, so the two keep the order they were written in, and `env -i` leaves the interpreter exactly the
  // four variables, without the PWD a shell exports (rule 161). A run and a job (rule 195) are started alike. A jailed one is the same command
  // under bubblewrap, whose first process says on the fourth descriptor that the jail was built (`HANDSHAKE`); an offline one has no `BROWSER`, which has nowhere to go.
  #spawn(language: ComputerLanguage, file: string, jailed: Jailed | undefined): Started | undefined {
    const path = runPath(this.#home);
    const env: Record<string, string> = { PATH: path, HOME: this.#home, LANG: "C.UTF-8", ...(jailed?.offline === true ? {} : { BROWSER: OPENER }) };
    const variables = Object.entries(env).map(([name, value]) => `${name}=${value}`);
    const program = [this.#interpreters[language], file];
    const closing =
      jailed === undefined || jailed.kept.length === 0 ? [] : ["/bin/bash", "-c", CLOSER, "bash", String(MASK_FD), String(MASK_FD + jailed.kept.length - 1)];
    const command = jailed === undefined ? program : [this.#bwrap, ...jailed.argv, "--", "/bin/sh", "-c", HANDSHAKE, "sh", ...closing, ...program];
    let child: ChildProcess;
    try {
      child = spawn("/bin/sh", ["-c", 'exec env -i "$@" 2>&1', "sh", ...variables, ...command], {
        cwd: this.#folder,
        env,
        stdio: jailed === undefined ? ["ignore", "pipe", "ignore"] : ["ignore", "pipe", "ignore", "pipe", ...jailStdio(jailed)],
        detached: true,
      });
    } catch {
      return undefined;
    }
    return jailed === undefined ? { child } : { child, built: builtJail(child) };
  }

  async #spawned(language: ComputerLanguage, seconds: number, file: string, call: RunningCall, jailed: Jailed | undefined): Promise<Ran> {
    const started = this.#now();
    const launched = await this.#spawnClosing(language, file, jailed);
    if (launched === undefined) {
      throw failed("failed");
    }
    const child = launched.child;
    this.#running = child;
    const ran = await new Promise<Ran>((resolve, reject) => {
      const captured = this.#capture("first", MAX_COMPUTER_OUTPUT_BYTES);
      let why: Ran["why"] = "ended";
      let exit = 0;
      let endedAt: number | undefined;
      let settled = false;
      const stop = (reason: Ran["why"]): void => {
        if (endedAt === undefined && why === "ended") {
          why = reason;
          killGroup(child);
        }
      };
      const limit = setTimeout(() => stop("seconds"), seconds * 1000);
      const budget = setTimeout(() => stop("budget"), Math.max(0, call.deadline - this.#now()));
      const cancel = (): void => stop("cancelled");
      call.cancelled.addEventListener("abort", cancel, { once: true });
      let drain: ReturnType<typeof setTimeout> | undefined;
      const finish = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(limit);
        clearTimeout(budget);
        clearTimeout(drain);
        call.cancelled.removeEventListener("abort", cancel);
        child.stdout?.destroy();
        if (this.#running === child) {
          this.#running = undefined;
        }
        resolve({ exit, ms: (endedAt ?? this.#now()) - started, stopped: why === "seconds", captured, why });
      };
      child.stdout?.on("data", (chunk: Buffer) => captured.add(chunk));
      child.once("error", () => {
        if (!settled && endedAt === undefined) {
          settled = true;
          clearTimeout(limit);
          clearTimeout(budget);
          call.cancelled.removeEventListener("abort", cancel);
          reject(failed("failed"));
        }
      });
      child.once("exit", (code, signal) => {
        endedAt = this.#now();
        exit = code ?? 128 + (signal === null ? 0 : (os.signals[signal] ?? 0));
        // What it started that stayed in its group ends with it, so each run starts its processes afresh.
        killGroup(child);
        drain = setTimeout(finish, DRAIN_MS);
      });
      child.stdout?.once("close", () => {
        if (endedAt !== undefined) {
          finish();
        } else {
          child.once("exit", finish);
        }
      });
    });
    // A jail that was not built started nothing: the run is refused, whatever bubblewrap printed, and never counts as a program that ran (rule 161).
    if (launched.built !== undefined && !(await launched.built)) {
      throw failed("failed");
    }
    return ran;
  }

  // Every regular file under ~/Sylo, never through a link, the first 100 by path that fit the answer, and how many more (rule 163).
  async #files(call: RunningCall): Promise<string> {
    // A walk goes on for no one once its call is over, and would hold the computer's line until it ended (rule 20).
    const found = await regularFiles(this.#folder, { held: this.#held }, () => {
      if (this.#now() >= call.deadline) {
        throw failed("budget");
      }
      if (call.cancelled.aborted) {
        throw cancelled();
      }
    });
    found.sort((a, b) => compareCodePoints(a.path, b.path));
    const files: ListedFile[] = [];
    // The answer's own words, `{"files":[],"more":` and a count, with room for the count's digits.
    let length = 32;
    for (const file of found.slice(0, MAX_LISTED_COMPUTER_FILES)) {
      const written = [...JSON.stringify(file)].length + 1;
      if (length + written > MAX_COMPUTER_LISTING_TEXT) {
        break;
      }
      length += written;
      files.push(file);
    }
    return JSON.stringify({ files, more: found.length - files.length });
  }

  // A file's parts in order (rule 164); with the last, the bytes written to a new file and moved over the name, which replaces a link of that
  // name itself, never what it points to.
  async #putPart(call: RunningCall): Promise<string> {
    if (call.args.before !== undefined) {
      return this.#edit(call);
    }
    // A put that names a stream is one (rule 204); any other is held whole in memory, and so never past 1 MiB, whatever let it through.
    if (call.args.sha256 !== undefined || call.args.stream !== undefined) {
      return this.#streams.part(call);
    }
    const { name, part, parts, size } = call.args;
    if (Number(size) > MAX_COMPUTER_PUT_BYTES) {
      throw refused("too_large");
    }
    // One part of a path that is no staged name, whatever let the call through (rules 164 and 207).
    if (!isComputerFilePath(name)) {
      throw refused("invalid_args");
    }
    const incoming = nextPart(this.#put, JSON.stringify([name, parts, size]), call);
    this.#put = incoming;
    if (Number(part) < Number(parts)) {
      return JSON.stringify({ part, parts });
    }
    this.#put = undefined;
    const sent = Buffer.concat(incoming.chunks);
    const write = async (folder: HeldFolder, file: string): Promise<number> => {
      const { bytes, kept, mode } =
        call.minor < COMPUTER_KEPT_PUT_MINOR ? { bytes: sent, kept: 0, mode: 0o644 } : await this.#withKeysOf(() => readRegular(folder, file), sent);
      await this.#staged(bytes, mode, (staged) => rename(staged, folder.at(file)));
      return kept;
    };
    const kept = await this.#inFolderOf(String(name), write, { make: true }).catch(() => {
      throw failed("failed");
    });
    return JSON.stringify(call.minor < COMPUTER_KEPT_PUT_MINOR ? { put: sent.length } : { put: sent.length, kept });
  }

  /**
   * `text` as it is written over the file that `read` reads: where a read of that file showed the mark of something hidden and the text has it as it stood,
   * the file's own bytes go back (`keysBack`), and the file keeps its mode. Any other mark is text. A key goes back only into the file that holds it, and
   * only where a read of the new one hides it whole: the beginning of one, hidden only at a file's end, would show with text after it.
   */
  async #withKeysOf(read: () => Promise<ReadFile>, text: Buffer): Promise<{ readonly bytes: Buffer; readonly kept: number; readonly mode: number }> {
    const asSent = { bytes: text, kept: 0, mode: 0o644 };
    if (!holdsMark(text)) {
      return asSent;
    }
    try {
      const file = await read();
      let back = keysBack(file.bytes, await this.#hiddenIn(file.bytes), text);
      // Looked at once more without the ones that would show, as what hid another may have been in one of them; if any would still show, none goes back.
      for (let lap = 0; lap < 2 && back.length > 0; lap++) {
        const { bytes, spans } = withKeys(text, back);
        const isHidden = covered(hiddenPlaces(bytes, await this.#hiddenIn(bytes)), spans);
        if (!isHidden.includes(false)) {
          return { bytes, kept: back.length, mode: file.mode };
        }
        back = back.filter((_, at) => isHidden[at]);
      }
      return asSent;
    } catch (error) {
      // No file of that name, one too large to read, or one with more places than are worked through: nothing of it is known, so the text is written as it is.
      if (error instanceof CallEnded) {
        return asSent;
      }
      throw error;
    }
  }

  /**
   * `work` in the folder that holds the file `path` of ~/Sylo, given the file's name there. A link on the way is no folder, and the folder is held
   * (`HeldFolder`), so whatever a program puts in a folder's place meanwhile, `work` stays in the one that was found; none is `not_found`.
   */
  async #inFolderOf<T>(path: string, work: (folder: HeldFolder, file: string) => Promise<T>, way: Way = {}): Promise<T> {
    const names = path.split("/");
    const file = names.pop() ?? "";
    const folder = await holdFolder(this.#folder, names, { ...way, held: this.#held }).catch(() => {
      throw refused("not_found");
    });
    try {
      return await work(folder, file);
    } finally {
      await folder.close();
    }
  }

  /** `bytes` in a new file of ~/Sylo of the mode `mode`, whole, for `move` to put in its place; it is gone after `move` when it was not moved. */
  async #staged<T>(bytes: Uint8Array, mode: number, move: (staged: Buffer) => Promise<T>): Promise<T> {
    const folder = await holdFolder(this.#folder, []);
    try {
      const staged = folder.at(`${STAGED_PREFIX}${process.pid}-${this.#now()}`);
      const handle = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      try {
        try {
          await handle.writeFile(bytes);
          await handle.chmod(mode);
        } finally {
          await handle.close();
        }
        return await move(staged);
      } finally {
        await unlink(staged).catch(() => undefined);
      }
    } finally {
      await folder.close();
    }
  }

  /**
   * One exact piece of a file replaced (rule 212), on the file's own bytes, so a key in it (rule 192) stays as it is. The piece is looked for only in what a
   * read of the file shows: one that touches a hidden key is not there, as an edit could split the key, which no read would then know, and the count
   * would answer guesses at it. The answer says how many times the piece is there; only for one is anything written.
   */
  async #edit(call: RunningCall): Promise<string> {
    const path = String(call.args.name);
    // A path with no staged name in it, whatever let the call through (rules 164 and 207).
    if (!isComputerFilePath(path) || call.args.before === "") {
      throw refused("invalid_args");
    }
    const [before, after] = [Buffer.from(String(call.args.before)), Buffer.from(String(call.args.after))];
    // A program that writes the file while the new one is made has the edit made again to what it wrote.
    for (let lap = 0; lap < EDIT_LAPS; lap++) {
      const file = await this.#read(path);
      const places = await this.#hiddenIn(file.bytes);
      const [at, ...more] = shownAt(file.bytes, before, places);
      if (at === undefined || more.length > 0) {
        return JSON.stringify({ found: at === undefined ? 0 : more.length + 1 });
      }
      const edited = Buffer.concat([file.bytes.subarray(0, at), after, file.bytes.subarray(at + before.length)]);
      if (edited.length > MAX_COMPUTER_FILE_BYTES) {
        throw failed("too_large");
      }
      // A key the edited file would no longer hide whole (a UTF-16 one moved by an odd number of bytes) is touched by the edit all the same.
      const moved = places.map((place) => (place.start < at ? place : shifted(place, after.length - before.length)));
      if (covered(await this.#hiddenIn(edited), moved).includes(false)) {
        return JSON.stringify({ found: 0 });
      }
      if (await this.#replaced(path, file, edited, call)) {
        return JSON.stringify({ found: 1 });
      }
    }
    throw refused("changed");
  }

  /** `edited` moved over the file it was made from, with that file's mode; false, and nothing changed, when something wrote the file since it was read. */
  async #replaced(path: string, file: ReadFile, edited: Uint8Array, call: RunningCall): Promise<boolean> {
    const move = (staged: Buffer): Promise<boolean> =>
      this.#inFolderOf(path, async (folder, name) => {
        // Looked at last, with the new file whole beside it, so only the move is left between the look and the file's replacement.
        const isSame = (await readRegular(folder, name)).bytes.equals(file.bytes);
        if (call.cancelled.aborted) {
          throw cancelled();
        }
        if (isSame) {
          await rename(staged, folder.at(name));
        }
        return isSame;
      });
    return this.#staged(edited, file.mode, move).catch((error: unknown) => {
      throw error instanceof CallEnded ? error : failed("failed");
    });
  }

  // A file taken (rule 165), kept whole for the parts that follow.
  async #file(path: string): Promise<string> {
    this.#taken = undefined;
    const { bytes } = await this.#read(path);
    // A file is taken as a run's output is (rule 192): its keys hidden in its bytes, whatever they are, and its end an open one, since a program may
    // still be writing it. A mark can be longer than what it hides, so the cleaned file is held to the most a file may be as well.
    const taken = await this.#cleaned(bytes).catch((error: unknown) => {
      // A file with more places to hide than are worked through is refused whole.
      throw error instanceof KeptOverflow ? failed("too_large") : error;
    });
    if (taken.length > MAX_COMPUTER_FILE_BYTES) {
      throw failed("too_large");
    }
    this.#taken = taken;
    return JSON.stringify({ size: taken.length, parts: Math.ceil(taken.length / COMPUTER_PART_BYTES) });
  }

  // A regular file in ~/Sylo as it is on the disk, opened without following a link, neither its own nor a folder's on the way, read whole.
  #read(path: string): Promise<ReadFile> {
    return this.#inFolderOf(path, readRegular);
  }
}

/** The regular file `name` of `folder` as it is on the disk, never a link's, read whole; `not_found` where there is none. */
async function readRegular(folder: HeldFolder, name: string): Promise<ReadFile> {
  const handle = await open(folder.at(name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
  if (handle === undefined) {
    throw refused("not_found");
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      throw refused("not_found");
    }
    if (stat.size > MAX_COMPUTER_FILE_BYTES) {
      throw failed("too_large");
    }
    const bytes = await handle.readFile();
    // A file that grew between the size and the read is read no further than the most a file may be.
    if (bytes.length > MAX_COMPUTER_FILE_BYTES) {
      throw failed("too_large");
    }
    return { bytes, mode: stat.mode & 0o777 };
  } finally {
    await handle.close();
  }
}

/** A file of ~/Sylo as `readRegular` found it: its bytes, never sent on as they are, and its mode. */
interface ReadFile {
  readonly bytes: Buffer;
  readonly mode: number;
}

/** Where `piece` is in `bytes` outside `hidden`, none over another: each stretch between two hidden places is searched as if it were all there is. */
function shownAt(bytes: Buffer, piece: Buffer, hidden: readonly KeptPlace[]): number[] {
  const found: number[] = [];
  let from = 0;
  for (const { start, end } of [...hidden, { start: bytes.length, end: bytes.length }]) {
    const shown = bytes.subarray(from, start);
    for (let at = shown.indexOf(piece); at !== -1; at = shown.indexOf(piece, at + piece.length)) {
      found.push(from + at);
    }
    from = end;
  }
  return found;
}

const shifted = (place: KeptPlace, by: number): KeptPlace => ({ ...place, start: place.start + by, end: place.end + by });

/** For each of `places`, whether it is whole inside one of `hidden`; both are in order. */
function covered(hidden: readonly Pick<KeptPlace, "start" | "end">[], places: readonly { readonly start: number; readonly end: number }[]): boolean[] {
  let at = 0;
  return places.map(({ start, end }) => {
    while ((hidden[at]?.end ?? Number.POSITIVE_INFINITY) < end) {
      at += 1;
    }
    return (hidden[at]?.start ?? Number.POSITIVE_INFINITY) <= start;
  });
}

interface ListedFile {
  readonly path: string;
  readonly size: number;
}

/** The longest path a listing goes down, which is the longest the system opens by name. */
const MAX_LISTED_PATH = 4096;
const SLASH = Buffer.from("/");

/** A folder a listing is in: held, with the path that leads into it and the folders in it still to go to, the next one last. */
interface Level {
  readonly folder: HeldFolder;
  readonly inside: Buffer;
  readonly names: Buffer[];
}

/**
 * The regular files under `sylo`, never through a link, each by its path from there; no more than `MAX_LISTED_ENTRIES` entries looked at. Each folder is
 * opened once, from the one it is in, which is held only while it has more folders to go to: a chain of folders holds two at once, however deep.
 * `goOn` is asked before each entry and throws where the call is over.
 */
async function regularFiles(sylo: string, way: Way, goOn: () => void): Promise<ListedFile[]> {
  const found: ListedFile[] = [];
  const levels: Level[] = [];
  let entries = 0;
  try {
    const top = await holdFolder(sylo, [], way).catch(() => undefined);
    if (top !== undefined) {
      await lookIn(top, Buffer.alloc(0));
    }
    for (let level = levels.at(-1); level !== undefined && entries < MAX_LISTED_ENTRIES; level = levels.at(-1)) {
      await next(level);
    }
    return found;
  } finally {
    await Promise.all(levels.map((level) => level.folder.close()));
  }

  /** Goes into the next folder of `level`, and lets go of `level` when that was its last. One that is gone, or has a link in its place, is passed over. */
  async function next(level: Level): Promise<void> {
    goOn();
    const name = level.names.pop();
    const folder = name === undefined ? undefined : await HeldFolder.open(level.folder.at(name)).catch(() => undefined);
    if (level.names.length === 0) {
      levels.pop();
      await level.folder.close();
    }
    if (name !== undefined && folder !== undefined) {
      const inside = Buffer.concat([level.inside, name, SLASH]);
      await lookIn(folder, inside);
      await way.held?.(inside.toString().slice(0, -1));
    }
  }

  /** Notes the files of `folder`, and the folders in it for later, by name: what is past the entries looked at is then what the answer names last. */
  async function lookIn(folder: HeldFolder, inside: Buffer): Promise<void> {
    const names: Buffer[] = [];
    levels.push({ folder, inside, names });
    const listed = (await readdir(Buffer.from(folder.here), { withFileTypes: true, encoding: "buffer" }).catch(() => [])).slice(
      0,
      MAX_LISTED_ENTRIES - entries,
    );
    entries += listed.length;
    for (const entry of listed) {
      goOn();
      const path = Buffer.concat([inside, entry.name]);
      if (entry.isDirectory() && sylo.length + path.length < MAX_LISTED_PATH) {
        names.push(entry.name);
      }
      const size = entry.isFile() ? await sizeOf(folder.at(entry.name)) : undefined;
      if (size !== undefined) {
        found.push({ path: new TextDecoder().decode(path), size });
      }
    }
    names.sort((a, b) => Buffer.compare(b, a));
  }
}

/** A regular file's size, by its own entry, never a link's target; undefined for anything else. */
function sizeOf(path: Buffer): Promise<number | undefined> {
  return lstat(path).then(
    (stat) => (stat.isFile() ? stat.size : undefined),
    () => undefined,
  );
}

/** The incoming parts with this call's: part 1 starts anew; a later one must be the next of the same key, else `out_of_order`. */
function nextPart(before: Incoming | undefined, key: string, call: RunningCall): Incoming {
  const part = Number(call.args.part);
  const held = part === 1 ? undefined : before;
  if (part !== 1 && (held?.key !== key || held.chunks.length !== part - 1)) {
    throw refused("out_of_order");
  }
  const data = typeof call.args.data === "string" ? (decodeBase64url(call.args.data) ?? new Uint8Array()) : new Uint8Array();
  return { key, chunks: [...(held?.chunks ?? []), data] };
}

/** Part `part` of what is kept, in base64url (rule 31); `not_found` past its last or when nothing is. */
function partOf(bytes: Uint8Array | undefined, part: number): string {
  if (bytes === undefined || part < 1 || (part - 1) * COMPUTER_PART_BYTES >= bytes.length) {
    throw refused("not_found");
  }
  return encodeBase64url(bytes.subarray((part - 1) * COMPUTER_PART_BYTES, part * COMPUTER_PART_BYTES));
}

/** `SIGKILL` to a run's whole group: its pid is the group's, as it started a session of its own. */
function killGroup(child: ChildProcess | undefined): void {
  if (child?.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    // The group is gone already.
  }
}

function compareCodePoints(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const difference = (left[index]?.codePointAt(0) ?? 0) - (right[index]?.codePointAt(0) ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return left.length - right.length;
}

/**
 * What a program printed, as it comes (the one capture of a run's output and a job's, rule 192): a run's first `most` bytes or a job's latest
 * `most`, the rest read and dropped so no write of the program waits. `margin` bytes more are held than are shown: the room a key kept in the box
 * needs to be hidden whole across the cut.
 */
class Output {
  readonly side: "first" | "latest";
  readonly most: number;
  readonly margin: number;
  readonly #chunks: Buffer[] = [];
  #held = 0;
  #dropped = 0;

  constructor(side: "first" | "latest", most: number, margin: number) {
    this.side = side;
    this.most = most;
    this.margin = margin;
  }

  /** Whether any of what was printed was dropped: from the end for a run, from the start for a job. */
  get cut(): boolean {
    return this.#dropped > 0 || this.#held > this.most + this.margin;
  }

  add(chunk: Buffer): void {
    const capacity = this.most + this.margin;
    if (this.side === "first") {
      const room = capacity - this.#held;
      const taken = chunk.length > room ? chunk.subarray(0, Math.max(0, room)) : chunk;
      this.#dropped += chunk.length - taken.length;
      if (taken.length > 0) {
        this.#chunks.push(taken);
        this.#held += taken.length;
      }
      return;
    }
    this.#chunks.push(chunk);
    this.#held += chunk.length;
    // Trimmed only when twice the room is held, so a busy job copies its output now and then, not at every write.
    if (this.#held > 2 * capacity) {
      this.#trim(capacity);
    }
  }

  #trim(capacity: number): void {
    const all = Buffer.concat(this.#chunks);
    this.#chunks.length = 0;
    this.#dropped += Math.max(0, all.length - capacity);
    const kept = all.length > capacity ? all.subarray(-capacity) : all;
    this.#chunks.push(kept);
    this.#held = kept.length;
  }

  bytes(): Buffer {
    if (this.side === "latest") {
      this.#trim(this.most + this.margin);
    }
    return Buffer.concat(this.#chunks);
  }
}
