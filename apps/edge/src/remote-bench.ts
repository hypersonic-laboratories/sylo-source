// The bench `sylo remote` is tried on end to end in workerd (`remote-commands.test.ts`, `remote-names.test.ts`): the command line the deployment builds, Remote's desk on the real
// hosts core, a scripted code host, and the real approval desk with the crypto core. One turn of the person's own, or the work they set (`persons`, `outside`, `said`).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { syloCommandLine } from "@sylo/cli/catalog";
import { CommandError } from "@sylo/cli/command";
import type { SyloContext } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext } from "@sylo/cli/testing";
import { executeTool } from "@sylo/cli/tool";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { WorkLedgerDesk } from "@sylo/loop/work-ledger-desk";
import { MemoryLedger } from "@sylo/loop/work-ledger-memory";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ApprovalCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { chatSource, LEGACY_SOURCE, type WorkSource } from "@sylo/protocol/client/work-source";
import { ApprovalDesk, STORAGE_START_KEY } from "./approvals.ts";
import { listedSessions, remoteSessions, type TheirMessage } from "./remote-commands.ts";
import type { FakeHostOptions } from "./remote-fake-host.ts";
import { RemoteLanes } from "./remote-lanes.ts";
import type { MarkLookup } from "./remote-marks.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";
import { type Rig, rig } from "./test-remote.ts";

export interface Bench {
  readonly r: Rig;
  readonly desk: ApprovalDesk;
  readonly sent: ServerFrame[];
  /** Runs one command line as the model does, in a turn of the person's own unless `persons` was turned off. */
  exec(command: string): Promise<string>;
  persons: boolean;
  /** Where the work came from, as the loop says: the chat it answers in (`chatSource`); none for work no chat started. */
  source: WorkSource | undefined;
  /** Whether outside content started the work or reached it: the approval desk reads it (`outside`); the commands do not. */
  outside: boolean;
  /** The person's own messages the work answers, as `wordsOfTheirOwn` reads them: what `--their-words` gives. They carry no seq, so the desk keeps no ledger for them. */
  said: string[];
  /** The same with the seq each has in the conversation (the desk's ledger is kept by it); used instead of `said` while set. */
  messages: TheirMessage[] | undefined;
  /** The person's marks on their sessions (the name they gave one in Remote is its title here); none when unset. */
  marks: MarkLookup | undefined;
  /** The marks the person's sessions were given from the work, read back by the listings. */
  readonly kept: Map<string, { name?: string | null; archived?: boolean; deleted?: true }>;
  /** The work ledger and the coding session lanes, when the bench was made with `lanes`; undefined otherwise. */
  readonly lab: LaneBench | undefined;
  /** The asked judge: what it says the person's own messages ask of their sessions (`send`, `start`, `other` or `no`); none when unset, where no judge is wired. */
  verdict: "send" | "start" | "other" | "no" | undefined;
}

/** The ledger and lanes on a bench: the real desk on the memory store, `RemoteLanes` on the rig's desk, and the log lines they made. */
export interface LaneBench {
  readonly desk: WorkLedgerDesk;
  readonly store: MemoryLedger;
  readonly lanes: RemoteLanes;
  /** The hosts the lanes see as connected. */
  readonly online: Set<string>;
  readonly logged: [string, unknown][];
  /** The fixed finish lines the lanes said (`RemoteLanes.scanFinished`), as `notify` was given them. */
  readonly notices: { readonly thread: string | undefined; readonly text: string; readonly id: string }[];
  /** The language the person set their app to, which the finish line follows; none is English. */
  readonly language: { current: string | undefined };
  /** The chat the work answers in; none is the main chat. */
  thread: string | undefined;
  readonly kv: Map<string, unknown>;
  /** What a wake's read of a run's last lines and tasks answers (`RemoteLanesHost.glimpse`); none answers nothing. */
  glimpse:
    | ((hostId: string, id: string, signal: AbortSignal) => Promise<{ readonly lines: readonly string[]; readonly running: boolean } | undefined>)
    | undefined;
}

export async function withBench(
  options: Partial<FakeHostOptions>,
  run: (bench: Bench) => Promise<void>,
  extra: { readonly lanes?: boolean } = {},
): Promise<void> {
  const person = new TestPerson();
  const Line = syloCommandLine({ testActions: false, hands: true, apps: ["remote"], ...(extra.lanes === true ? { ledger: true } : {}) });
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const frame = person.session(keys.activationKey);
    const opened = await keys.openSession(
      decodeBase64url(frame.intent) ?? new Uint8Array(),
      decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
      async () => person.heads,
    );
    if (!opened.ok) {
      throw new Error(`the session was refused: ${opened.code}`);
    }
    state.storage.kv.put(STORAGE_START_KEY, Date.now() - 10 * 60_000);
    const sent: ServerFrame[] = [];
    let r: Rig | undefined;
    const work = {
      outside: false,
      said: [] as string[],
      messages: undefined as TheirMessage[] | undefined,
      source: undefined as WorkSource | undefined,
      marks: undefined as MarkLookup | undefined,
      verdict: undefined as "send" | "start" | "other" | "no" | undefined,
    };
    // As `Sylo.#remotePart` wires them: both answers are read from the one verdict.
    const judged = () =>
      work.verdict === undefined
        ? {}
        : {
            askedOfSessions: async () => work.verdict !== "no",
            sendAsked: async () => work.verdict === "send",
          };
    const desk = new ApprovalDesk({
      storage: state.storage,
      log: () => undefined,
      keys,
      heads: async () => person.heads,
      now: () => Date.now(),
      broadcast: (each) => void sent.push(each),
      minorOf: () => 1000,
      sendTo: () => undefined,
      changed: () => undefined,
      // As the Durable Object does: a card's second step is the command line's, with its own reach.
      carryOut: async (command, proposer, action, key, signal) => {
        const remote = (r as Rig).remote;
        const ctx: SyloContext = {
          ...fakeContext().ctx,
          remote: remoteSessions(remote, {
            persons: () => false,
            origin: proposer.origin === "run" ? "task" : "turn",
            theirMessages: async () => work.messages ?? work.said.map((text) => ({ text })),
            source: () => work.source,
            ...(work.marks === undefined ? {} : { marks: () => work.marks as MarkLookup }),
            ...(lab === undefined ? {} : { lanes: lab.bench.lanes }),
            ...judged(),
          }),
        };
        return Line.carryOut(command, action, { ctx, signal, idempotencyKey: key });
      },
      toRun: async () => false,
      toTurns: () => undefined,
      serialize: (task) => task(),
      wakeAt: () => undefined,
      failed: (error) => {
        throw error;
      },
    });
    const lab = extra.lanes === true ? laneBench(() => r as Rig, work) : undefined;
    r = await rig({ ...options, ...(lab === undefined ? {} : { lanes: lab.sink }) });
    lab?.attach(r);
    const manuals = new ManualsRead();
    const bench = {
      r,
      desk,
      sent,
      persons: true,
      kept: new Map<string, { name?: string | null; archived?: boolean; deleted?: true }>(),
      lab: lab?.bench,
      get source() {
        return work.source;
      },
      set source(value: WorkSource | undefined) {
        work.source = value;
      },
      get outside() {
        return work.outside;
      },
      set outside(value: boolean) {
        work.outside = value;
      },
      get said() {
        return work.said;
      },
      set said(value: string[]) {
        work.said = value;
        work.messages = undefined;
      },
      get marks() {
        return work.marks;
      },
      set marks(value: MarkLookup | undefined) {
        work.marks = value;
      },
      get verdict() {
        return work.verdict;
      },
      set verdict(value: "send" | "start" | "other" | "no" | undefined) {
        work.verdict = value;
      },
      get messages() {
        return work.messages;
      },
      set messages(value: TheirMessage[] | undefined) {
        work.messages = value;
      },
      exec: async (command: string) => {
        const ctx: SyloContext = {
          // The scripted host's clock, which the sessions' times are told by.
          ...fakeContext({ now: (r as Rig).now }).ctx,
          approvals: desk.approvalsFor({ source: () => LEGACY_SOURCE, origin: "turn", id: "turn-1", thread: () => undefined, outside: () => bench.outside }),
          remote: remoteSessions((r as Rig).remote, {
            persons: () => bench.persons,
            origin: "turn",
            theirMessages: async () => work.messages ?? work.said.map((text) => ({ text })),
            source: () => work.source,
            marks: () => ({
              deleted: (host: string, key: string) => bench.kept.get(`${host}/${key}`)?.deleted === true,
              nameOf: (host: string, key: string) => bench.kept.get(`${host}/${key}`)?.name ?? undefined,
              archived: (host: string, key: string) => bench.kept.get(`${host}/${key}`)?.archived === true,
            }),
            mark: (host: string, key: string, change: { name?: string | null; archived?: boolean; deleted?: true }) => {
              bench.kept.set(`${host}/${key}`, { ...bench.kept.get(`${host}/${key}`), ...change });
              return "kept" as const;
            },
            ...(lab === undefined ? {} : { lanes: lab.bench.lanes }),
            ...judged(),
          }),
          ...(lab === undefined ? {} : lab.context(() => bench.persons)),
        };
        return (await executeTool(Line, { command }, { manuals, ctx, signal: new AbortController().signal })).text;
      },
    };
    await run(bench);
  });
}

/** Runs a command as a model does: a consequential action's first call hands over its manual, and the same line again runs it. */
export async function act(bench: Bench, command: string): Promise<string> {
  const first = await bench.exec(command);
  return first.startsWith("error help_required:") ? bench.exec(command) : first;
}

export function cards(sent: readonly ServerFrame[], state: string): ApprovalCardFrame[] {
  return sent.filter((frame): frame is ApprovalCardFrame => frame.type === "card" && frame.kind === "approval" && frame.state === state);
}

/** The ledger and lanes on a bench, wired as `Sylo` wires them: the desk on the memory store, `RemoteLanes` on the rig's desk. */
function laneBench(rigOf: () => Rig, work: { source: WorkSource | undefined }) {
  const store = new MemoryLedger();
  const online = new Set<string>(["mac-1"]);
  const logged: [string, unknown][] = [];
  const notices: LaneBench["notices"][number][] = [];
  const language: LaneBench["language"] = { current: undefined };
  const kv = new Map<string, unknown>();
  let tail: Promise<unknown> = Promise.resolve();
  const clock = { now: () => rigOf().now };
  let current: string | undefined;
  const desk = new WorkLedgerDesk({
    store,
    enabled: () => true,
    now: clock.now,
    serialize: (task) => {
      const next = tail.then(task, task);
      tail = next.catch(() => undefined);
      return next;
    },
    failed: (error) => {
      throw error;
    },
    said: async () => undefined,
    retracted: () => undefined,
    live: () => [],
    ended: async () => undefined,
    runOf: async () => undefined,
    keyMissing: (error) => error instanceof Error && error.message === "locked",
    remoteLanes: {
      reconcile: (open, openAsks, now) => lanes_().reconcile(open, openAsks, now),
      match: (asks, linked, thread) => lanes_().match(asks, linked, thread),
    },
  });
  const lanes_ = (): RemoteLanes => lanes;
  const lanes = new RemoteLanes({
    desk,
    kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value) },
    now: clock.now,
    enabled: () => true,
    computerName: () => "Test Mac",
    online: (hostId) => online.has(hostId),
    runKept: (run) => rigOf().remote.runKept(run),
    board: async (thread) => (await desk.digest(thread))?.text,
    listed: () => rigOf().remote.listedSessions(),
    notify: async (thread, text, id) => void notices.push({ thread, text, id }),
    language: () => language.current,
    sessions: () => listedSessions(rigOf().remote, undefined),
    glimpse: (hostId, id, signal) => bench.glimpse?.(hostId, id, signal) ?? Promise.resolve(undefined),
    log: (event, fields) => void logged.push([event, fields]),
  });
  work.source = chatSource("person");
  const bench: LaneBench = {
    desk,
    store,
    lanes,
    online,
    logged,
    notices,
    language,
    kv,
    glimpse: undefined,
    get thread() {
      return current;
    },
    set thread(thread: string | undefined) {
      current = thread;
      work.source = chatSource("person", { thread });
    },
  };
  return {
    bench: Object.assign(bench, { lanes }) as LaneBench,
    sink: {
      knows: (hostId: string, key: { readonly run?: string; readonly session?: string }) => lanes.knows(hostId, key),
      reported: (hostId: string, report: Parameters<RemoteLanes["reported"]>[1]) => lanes.reported(hostId, report),
      stopping: (hostId: string, id: string, on?: boolean) => lanes.stopping(hostId, id, on),
    },
    attach: (_rig: Rig) => undefined,
    /** A turn's way to the ledger and the lanes, and a task list with no task going. */
    context: (persons: () => boolean) => ({
      lanes: lanes.book(() => current),
      ledger: desk.forTurn({
        turnId: "turn-1",
        thread: () => current,
        seq: () => 5,
        seqs: () => [5],
        seen: () => undefined,
        outside: () => !persons(),
      }),
      // No task goes, and a task id that is none is not found, as a real list of tasks answers.
      runs: {
        ...fakeContext().ctx.runs,
        peek: async () => [],
        steer: async () => {
          throw new CommandError({ code: "not_found", message: "No such task." });
        },
        cancel: async () => {
          throw new CommandError({ code: "not_found", message: "No such task." });
        },
      },
    }),
  };
}
