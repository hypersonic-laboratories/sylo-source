// Where a Hub tool app's code runs (the apps spec, rules 15 to 22): a Dynamic Worker loaded from the app's bundle, with no network (`globalOutbound: null`), no
// storage and no binding of its own. The only thing it is given is the capability below, passed with each call, so what it can ask of Sylo is exactly what
// this file lets a call do. Its saved items (`kv`) are a call of that capability too: the app holds a name, never a record, a scope or an owner. Cloudflare-only (the loader is a binding), so everything else reaches it through `AppSandbox`.
import { RpcTarget } from "cloudflare:workers";
import { readAppSchema } from "@sylo/protocol/client/app-schema";
import {
  type AiCode,
  type AppAiCall,
  type AppTurn,
  MAX_AI_ANSWER,
  MAX_AI_CALLS,
  MAX_AI_CALLS_V2,
  MAX_AI_INPUT,
  MAX_AI_INSTRUCTION,
  MAX_AI_MESSAGES,
} from "./ai.ts";

export { MAX_AI_ANSWER, MAX_AI_CALLS, MAX_AI_CALLS_V2, MAX_AI_INPUT };

/** The Worker runtime the bundles are written for; a bundle runs under one date, so a platform change never changes an app. */
export const COMPATIBILITY_DATE = "2026-08-15";
/** What one call may use: CPU in the isolate, and calls out of it (to the capability). */
const LIMITS = { cpuMs: 3000, subRequests: 16 } as const;
/** The most of each other call one tool call may make (the AI's limits are in `ai.ts`). */
export const MAX_TASKS = 1;
/** The most of each write one tool call may make, and the longest words it may give (the host cuts them further to what the journal, the list and the cards hold). */
export const MAX_JOURNAL_LINES = 2;
export const MAX_TODOS = 3;
export const MAX_FACTS = 2;
export const MAX_WRITE_WORDS = 600;
/** What one `kv` call may hold: a key of at most this many code points, a value of at most this many bytes encoded, and a list of at most this many keys. */
export const MAX_KV_KEY = 128;
export const MAX_KV_VALUE = 16_384;
export const MAX_KV_LIST = 1000;
/** The most characters of a notice's title and body the isolate may hand over before the host cleans and bounds them (`sylo.notify`: 40 and 160 code points once cleaned). */
export const MAX_NOTIFY_RAW = 2000;
/** The most characters of a `status.say` text the host reads at all; a longer one is `too_large`. The line kept is the first of it, at most `MAX_HUB_SAYS` code points. */
export const MAX_SAY_INPUT = 2000;
/** How long one tool call may take in all, the AI's time included. */
export const CALL_MS = 60_000;

/** What one `files` call may hold: the most bytes one tool call reads (what it reads and what it is handed together), and the most files it puts. */
export const MAX_FILE_READ_BYTES = 33_554_432;
export const MAX_FILE_PUTS = 8;
export const MAX_FILE_LIST = 1000;

/** Why a `kv` or `files` call was refused, as the app is told: one fixed word and nothing the app or the person wrote (the apps spec, rule 18). */
export type KvCode = "too_large" | "drive_full" | "rate_limited" | "unavailable" | "not_found";
/** Every word an app is told by a refusal it can catch: those of `kv` and `files` and those of the AI (`ai.ts`). */
export type SyloCode = KvCode | AiCode;

/**
 * A refusal the app can catch and answer. Its `message` is exactly one `SyloCode`, and for a `rate_limited` whose wait is known, then ` retry_after=` and the
 * whole seconds (1 to 86400): the only grammar there is, `^[a-z_]+( retry_after=[1-9][0-9]{0,4})?$`. It is the only error an app is ever handed by the host: any
 * other refusal ends the call as `AppFailed` does. `name` and `message` always cross the RPC; the own properties set here cross it too and are the app's to read: `code`,
 * `retryAfter` (a rate limit's wait), `where` (`drive` or `app`, on `drive_full` only) and `limit` (the one item's limit in bytes, on `too_large` only). Nothing else is ever
 * set on it: no Drive total, no other app's use, no name (the apps spec, rule 18).
 */
export class SyloError extends Error {
  readonly code: SyloCode;
  readonly retryAfter: number | undefined;
  declare readonly where?: "drive" | "app";
  declare readonly limit?: number;

  constructor(code: SyloCode, retryAfter?: number, detail: { readonly where?: "drive" | "app"; readonly limit?: number } = {}) {
    const wait =
      code === "rate_limited" && retryAfter !== undefined && Number.isFinite(retryAfter) ? Math.min(86_400, Math.max(1, Math.ceil(retryAfter))) : undefined;
    super(wait === undefined ? code : `${code} retry_after=${wait}`);
    this.name = "SyloError";
    this.code = code;
    this.retryAfter = wait;
    if (code === "drive_full" && detail.where !== undefined) {
      this.where = detail.where;
    }
    if (code === "too_large" && detail.limit !== undefined && Number.isFinite(detail.limit) && detail.limit >= 0) {
      this.limit = Math.floor(detail.limit);
    }
  }
}

/**
 * The app's saved items, as the host serves them (the apps spec, rule 18). Nothing here takes an app, a person, a scope or a record: the host that built it is
 * bound to one app for one call. Arguments arrive as the isolate sent them, unchecked; the implementation refuses with `SyloError` or `AppFailed`.
 */
export interface KvApi {
  get(key: unknown): Promise<unknown>;
  set(key: unknown, value: unknown): Promise<void>;
  delete(key: unknown): Promise<void>;
  list(prefix?: unknown): Promise<string[]>;
}

/** A file of the app's as it lists them: its id, name, the media type the host found, its size in bytes and when it was kept (milliseconds). */
export interface AppFileInfo {
  readonly id: string;
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly at: number;
}

/** A file the call was handed by a flag that says `file: true`. */
export type AppGivenFile = Pick<AppFileInfo, "id" | "name" | "type" | "size">;

/**
 * The app's own files, as the host serves them (the apps spec, rule 18). Nothing here takes an app, a person, a scope or a record: the host that built it is bound to
 * one app for one call. Arguments arrive as the isolate sent them, unchecked; the implementation refuses with `SyloError` or `AppFailed`.
 */
export interface FilesApi {
  put(bytes: unknown, options?: unknown): Promise<string>;
  read(id: unknown): Promise<AppFileInfo & { readonly bytes: Uint8Array }>;
  list(): Promise<AppFileInfo[]>;
  remove(id: unknown): Promise<void>;
  given(): Promise<AppGivenFile[]>;
}

/** What an app may ask of Sylo (the apps spec, rule 18). Each is checked and metered by the host that implements it; the app only holds the name. */
export interface AppApi {
  /** One call of Sylo's AI, checked and copied by the capability: text in, and text out or, when the call gave a schema, the parsed value; no tools. Refuses with `SyloError`. */
  ai(call: AppAiCall): Promise<unknown>;
  /** Starts a task as `sylo task start` would; the answer is one line saying so. Absent for an app that did not ask for tasks. */
  task?(brief: string): Promise<string>;
  /** Adds one line to the person's journal, as written by this app: what was asked and what came of it. Absent for an app that did not ask for it. The answer is one fixed line. */
  journal?(ask: string, done: string): Promise<string>;
  /** Adds one to-do to the person's list, as written by this app. Absent for an app that did not ask for it. The answer is one fixed line. */
  todo?(title: string): Promise<string>;
  /** Suggests one fact to remember: a card the person keeps or drops, never a fact on its own. Absent for an app that did not ask for it. The answer is one fixed line. */
  propose?(fact: string): Promise<string>;
  /** The app's own saved items. Absent for an app that did not ask for `kv`. */
  kv?: KvApi;
  /** One notice to the person, from the words the app chose and nothing else. Absent for an app that did not ask for `notify`. The answer is "sent". */
  notify?(words: { readonly title: string; readonly body: string | undefined }): Promise<"sent">;
  /** The app's own files, and the ones a call is handed. Absent for an app that did not ask for `files`. */
  files?: FilesApi;
  /** Says how the app is doing in one line of its own words (`sylo.status.say`), for every app and with no `uses` entry. The host cleans, cuts and keeps it; the answer is nothing. Refuses with `SyloError`. */
  say?(text: string): Promise<void>;
}

/** An app that stopped: it threw, ran out of CPU or time, or answered other than text. Never carries anything the app said. */
export class AppFailed extends Error {
  readonly reason: "threw" | "timeout" | "not_text" | "refused";

  constructor(reason: AppFailed["reason"]) {
    super(`the app failed: ${reason}`);
    this.name = "AppFailed";
    this.reason = reason;
  }
}

/** How a call went, for a log line: counts and durations only. */
export interface SandboxReport {
  readonly aiCalls: number;
  readonly tasks: number;
  readonly journal: number;
  readonly todos: number;
  readonly facts: number;
}

export interface AppCode {
  readonly id: string;
  /** The API the app is given: its manifest's number (`apiOf`). 1 when absent. */
  readonly api?: 1 | 2;
  /** The bundle's hash: the isolate is named for it (and for the person), so a new version of an app is a new isolate. */
  readonly hash: string;
  readonly code: string;
}

export interface AppSandbox {
  run(
    app: AppCode,
    tool: string,
    args: Readonly<Record<string, string>>,
    api: AppApi,
    signal: AbortSignal,
  ): Promise<{ readonly text: string; readonly report: SandboxReport }>;
}

/**
 * The object an app is handed: its methods are the only things it can call. One per tool call, so its counts are that call's, and it lives only as long as
 * the call does: the host closes it when the call ends (answered, failed, timed out or stopped), after which every method refuses. An app that kept it
 * (`dup()`, then `waitUntil`) gets nothing from it once the host has its answer (the apps spec, rule 17).
 */
// Exported for its own test: a call that ended while the host was answering must not carry the answer on, whatever the runtime does with a kept stub.
export class Capability extends RpcTarget {
  readonly #api: AppApi;
  #open = true;
  aiCalls = 0;
  /** The AI's checks and counts, shared by both APIs so they cannot drift (`CapabilityV1` calls it as a method, `CapabilityV2` as an object). An own property, so the app cannot reach it over the RPC. */
  readonly gate: AiGate;
  tasks = 0;
  journalLines = 0;
  todosAdded = 0;
  factsProposed = 0;
  /** Ends the call's right to ask anything of Sylo. An own property, not a method, so the app cannot reach it over the RPC. */
  readonly close: () => void = () => {
    this.#open = false;
  };

  readonly #kv: KvCapability | undefined;
  readonly #files: FilesCapability | undefined;
  readonly #status: StatusCapability | undefined;

  constructor(api: AppApi, aiLimit: number = MAX_AI_CALLS_V2) {
    super();
    this.#api = api;
    this.gate = new AiGate(
      api,
      () => this.#ended(),
      () => this.aiCalls,
      () => {
        this.aiCalls += 1;
      },
      aiLimit,
    );
    this.#kv = api.kv === undefined ? undefined : new KvCapability(api.kv, () => this.#ended());
    this.#files = api.files === undefined ? undefined : new FilesCapability(api.files, () => this.#ended());
    this.#status = api.say === undefined ? undefined : new StatusCapability(api.say.bind(api), () => this.#ended());
  }

  /** How the app says it is doing: for every app, and only while the call lasts. A getter, so the app writes `sylo.status.say(text)`. */
  get status(): StatusCapability | undefined {
    return this.#status;
  }

  /** The app's own files: only for an app that asked for them, and only while the call lasts. A getter, so the app writes `sylo.files.put(bytes, { name })`. */
  get files(): FilesCapability | undefined {
    return this.#files;
  }

  /**
   * One notice to the person, from `{ title, body }` alone: no other member of what the app passes is read, so it names no sender, link, sound or time. Only for
   * an app that asked for `notify`, and only while the call lasts. Answers "sent" or rejects with a `SyloError`.
   */
  async notify(note: unknown): Promise<"sent"> {
    if (this.#ended() || this.#api.notify === undefined || typeof note !== "object" || note === null) {
      throw new AppFailed("refused");
    }
    const { title, body } = note as { title?: unknown; body?: unknown };
    if (
      typeof title !== "string" ||
      (body !== undefined && typeof body !== "string") ||
      title.length > MAX_NOTIFY_RAW ||
      (body?.length ?? 0) > MAX_NOTIFY_RAW
    ) {
      throw new AppFailed("refused");
    }
    const sent = await this.#api.notify({ title, body });
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return sent;
  }

  /** The app's saved items: only for an app that asked for them, and only while the call lasts. A getter, so the app writes `sylo.kv.get(key)`. */
  get kv(): KvCapability | undefined {
    return this.#kv;
  }

  // Read through a method, so a check made again after an await sees that the call ended meanwhile.
  #ended(): boolean {
    return !this.#open;
  }

  async task(brief: unknown): Promise<string> {
    if (this.#ended() || this.#api.task === undefined || typeof brief !== "string" || brief.length > 2000 || this.tasks >= MAX_TASKS) {
      throw new AppFailed("refused");
    }
    this.tasks += 1;
    return this.#api.task(brief);
  }

  // The three writes below are one rule: absent unless the host gave the app the call, words only, a few a tool call, and refused once the call has ended.
  async journal(ask: unknown, done: unknown): Promise<string> {
    if (
      this.#ended() ||
      this.#api.journal === undefined ||
      typeof ask !== "string" ||
      typeof done !== "string" ||
      ask.length > MAX_WRITE_WORDS ||
      done.length > MAX_WRITE_WORDS ||
      this.journalLines >= MAX_JOURNAL_LINES
    ) {
      throw new AppFailed("refused");
    }
    this.journalLines += 1;
    return this.#api.journal(ask, done);
  }

  async todo(title: unknown): Promise<string> {
    if (this.#ended() || this.#api.todo === undefined || typeof title !== "string" || title.length > MAX_WRITE_WORDS || this.todosAdded >= MAX_TODOS) {
      throw new AppFailed("refused");
    }
    this.todosAdded += 1;
    return this.#api.todo(title);
  }

  async propose(fact: unknown): Promise<string> {
    if (this.#ended() || this.#api.propose === undefined || typeof fact !== "string" || fact.length > MAX_WRITE_WORDS || this.factsProposed >= MAX_FACTS) {
      throw new AppFailed("refused");
    }
    this.factsProposed += 1;
    return this.#api.propose(fact);
  }
}

/**
 * What a manifest 1 app is given: `sylo.ai(instruction, input)`, text in and text out, 3 a tool call. Every other member is `Capability`'s. A Workers RPC stub
 * cannot be both callable and an object with methods, so the API an app sees is chosen by its manifest's number (`apiOf`).
 */
export class CapabilityV1 extends Capability {
  constructor(api: AppApi) {
    super(api, MAX_AI_CALLS);
  }

  async ai(instruction: unknown, input: unknown): Promise<string> {
    return this.gate.text(instruction, input);
  }
}

/** What a manifest 2 app is given: `sylo.ai` is an object with `ask` and `chat`, 8 a tool call. Every other member is `Capability`'s. */
export class CapabilityV2 extends Capability {
  readonly #ai: AiCapability;

  constructor(api: AppApi) {
    super(api, MAX_AI_CALLS_V2);
    this.#ai = new AiCapability(this.gate);
  }

  /** The AI: a getter, so the app writes `sylo.ai.ask(instruction, input, { schema })`. */
  get ai(): AiCapability {
    return this.#ai;
  }
}

/** `sylo.ai` of a manifest 2 app: two methods that take what is listed and nothing else (a further argument is dropped before the host). */
class AiCapability extends RpcTarget {
  readonly #gate: AiGate;

  constructor(gate: AiGate) {
    super();
    this.#gate = gate;
  }

  async ask(instruction: unknown, input: unknown, options?: unknown): Promise<unknown> {
    return this.#gate.ask(instruction, input, options);
  }

  async chat(messages: unknown, options?: unknown): Promise<unknown> {
    return this.#gate.chat(messages, options);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The AI's checks, for both APIs. Every argument arrives `unknown`: a malformed one is a programming error and ends the call as `AppFailed("refused")`
 * (nothing counted), and a well-formed one that is too big or too many is a `SyloError` the app can catch. What reaches the host is a fresh copy built here,
 * so a getter or a proxy cannot show the check one value and the host another.
 */
class AiGate {
  readonly #api: AppApi;
  readonly #ended: () => boolean;
  readonly #calls: () => number;
  readonly #bump: () => void;
  readonly #limit: number;

  constructor(api: AppApi, ended: () => boolean, calls: () => number, bump: () => void, limit: number) {
    this.#api = api;
    this.#ended = ended;
    this.#calls = calls;
    this.#bump = bump;
    this.#limit = limit;
  }

  /** `sylo.ai(instruction, input)` of a manifest 1 app. */
  async text(instruction: unknown, input: unknown): Promise<string> {
    if (this.#ended() || typeof instruction !== "string" || typeof input !== "string") {
      throw new AppFailed("refused");
    }
    const answer = await this.#send({ instruction, turns: [{ role: "user", content: input }] }, instruction.length + input.length);
    return typeof answer === "string" ? answer.slice(0, MAX_AI_ANSWER) : "";
  }

  async ask(instruction: unknown, input: unknown, options: unknown): Promise<unknown> {
    if (this.#ended() || typeof instruction !== "string" || instruction === "" || instruction.length > MAX_AI_INSTRUCTION || typeof input !== "string") {
      throw new AppFailed("refused");
    }
    const schema = this.#schema(options);
    return this.#send(
      { instruction, turns: [{ role: "user", content: input }], ...(schema === undefined ? {} : { schema }) },
      instruction.length + input.length,
    );
  }

  async chat(messages: unknown, options: unknown): Promise<unknown> {
    if (this.#ended() || !Array.isArray(messages) || messages.length < 1 || messages.length > MAX_AI_MESSAGES) {
      throw new AppFailed("refused");
    }
    const turns: AppTurn[] = [];
    let characters = 0;
    for (const each of messages as unknown[]) {
      if (!isRecord(each) || Object.keys(each).sort().join() !== "content,role") {
        throw new AppFailed("refused");
      }
      const { role, content } = each;
      if ((role !== "user" && role !== "assistant") || typeof content !== "string" || content === "") {
        throw new AppFailed("refused");
      }
      turns.push({ role, content });
      characters += content.length;
    }
    if (turns[0]?.role !== "user" || turns.at(-1)?.role !== "user") {
      throw new AppFailed("refused");
    }
    const schema = this.#schema(options);
    return this.#send({ instruction: "", turns, ...(schema === undefined ? {} : { schema }) }, characters);
  }

  // The schema of an options argument, copied and checked against the subset; undefined when there is none. Any option but `schema` is not read.
  #schema(options: unknown): AppAiCall["schema"] {
    if (options === undefined || options === null) {
      return undefined;
    }
    if (!isRecord(options)) {
      throw new AppFailed("refused");
    }
    const given = options.schema;
    if (given === undefined) {
      return undefined;
    }
    const read = readAppSchema(given);
    if (!read.ok) {
      throw new AppFailed("refused");
    }
    return read.schema;
  }

  async #send(call: AppAiCall, characters: number): Promise<unknown> {
    if (characters > MAX_AI_INPUT) {
      throw new SyloError("too_large");
    }
    if (this.#calls() >= this.#limit) {
      throw new SyloError("rate_limited");
    }
    this.#bump();
    const answer = await this.#api.ai(call);
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return answer;
  }
}

/**
 * `sylo.status` of every app: one method, refused once the call has ended. The text arrives as the isolate sent it; a malformed one ends the call as the others do,
 * a long one is `too_large`, and the host cleans, cuts, limits and keeps it (the apps spec, rule 18).
 */
class StatusCapability extends RpcTarget {
  readonly #say: (text: string) => Promise<void>;
  readonly #ended: () => boolean;

  constructor(say: (text: string) => Promise<void>, ended: () => boolean) {
    super();
    this.#say = say;
    this.#ended = ended;
  }

  async say(text: unknown): Promise<void> {
    if (this.#ended() || typeof text !== "string") {
      throw new AppFailed("refused");
    }
    if (text.length > MAX_SAY_INPUT) {
      throw new SyloError("too_large");
    }
    await this.#say(text);
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
  }
}

/**
 * The app's saved items inside a call: four methods, each refused once the call has ended. What they take is the key and the value and nothing else (a
 * further argument is dropped before it reaches the host), so the app can name no other app, person or record.
 */
class KvCapability extends RpcTarget {
  readonly #api: KvApi;
  readonly #ended: () => boolean;

  constructor(api: KvApi, ended: () => boolean) {
    super();
    this.#api = api;
    this.#ended = ended;
  }

  // A call that ended while the host was answering carries nothing on.
  async #after<T>(answer: Promise<T>): Promise<T> {
    const result = await answer;
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return result;
  }

  async get(key: unknown): Promise<unknown> {
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return this.#after(this.#api.get(key));
  }

  async set(key: unknown, value: unknown): Promise<void> {
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return this.#after(this.#api.set(key, value));
  }

  async delete(key: unknown): Promise<void> {
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return this.#after(this.#api.delete(key));
  }

  async list(prefix?: unknown): Promise<string[]> {
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return this.#after(this.#api.list(prefix));
  }
}

/**
 * The app's own files inside a call: five methods, each refused once the call has ended. What they take is the bytes, the name and the type of a file, or the id of
 * one, and nothing else (a further argument is dropped before it reaches the host), so the app can name no other app, person or folder.
 */
class FilesCapability extends RpcTarget {
  readonly #api: FilesApi;
  readonly #ended: () => boolean;

  constructor(api: FilesApi, ended: () => boolean) {
    super();
    this.#api = api;
    this.#ended = ended;
  }

  // A call that ended while the host was answering carries nothing on.
  async #after<T>(answer: Promise<T>): Promise<T> {
    const result = await answer;
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return result;
  }

  async put(bytes: unknown, options?: unknown): Promise<string> {
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return this.#after(this.#api.put(bytes, options));
  }

  async read(id: unknown): Promise<AppFileInfo & { readonly bytes: Uint8Array }> {
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return this.#after(this.#api.read(id));
  }

  async list(): Promise<AppFileInfo[]> {
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return this.#after(this.#api.list());
  }

  async remove(id: unknown): Promise<void> {
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return this.#after(this.#api.remove(id));
  }

  async given(): Promise<AppGivenFile[]> {
    if (this.#ended()) {
      throw new AppFailed("refused");
    }
    return this.#after(this.#api.given());
  }
}

interface Entrypoint {
  run(tool: string, args: Readonly<Record<string, string>>, sylo: RpcTarget): Promise<unknown>;
}

/**
 * The name a Dynamic Worker is loaded under: the person, the app and the bundle's hash. A loader keeps a Worker loaded and gives the same one to every call
 * that names it, and what a Worker holds in its own variables stays between those calls, so the name is what keeps one person's calls apart from another's:
 * two people never share an isolate, and a new version of an app is a new one (the apps spec, rule 17). `person` is an id of the person's own Sylo that is
 * never shown (its object's id), never the person's words or address.
 */
export function isolateName(person: string, app: Pick<AppCode, "id" | "hash">): string {
  return `${person}:${app.id}:${app.hash}`;
}

/** The sandbox of one person's Sylo for a deployment that has the loader binding. */
export function workerLoaderSandbox(loader: WorkerLoader, person: string, timeoutMs: number = CALL_MS): AppSandbox {
  if (person === "") {
    throw new Error("a sandbox is made for one person");
  }
  return {
    async run(app, tool, args, api, signal) {
      const stub = loader.get(isolateName(person, app), () => ({
        compatibilityDate: COMPATIBILITY_DATE,
        mainModule: "app.js",
        modules: { "app.js": app.code },
        // No network at all: a fetch or a connect from the app throws (the apps spec, rule 17).
        globalOutbound: null,
        limits: LIMITS,
      }));
      const capability = app.api === 2 ? new CapabilityV2(api) : new CapabilityV1(api);
      const entrypoint = stub.getEntrypoint() as unknown as Entrypoint;
      const finished = new AbortController();
      const stopped = new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new AppFailed("timeout")), timeoutMs);
        const abort = () => reject(new AppFailed("timeout"));
        signal.addEventListener("abort", abort, { once: true });
        finished.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
        });
      });
      try {
        const answer = await Promise.race([entrypoint.run(tool, args, capability).catch(rethrown), stopped]);
        if (typeof answer !== "string") {
          throw new AppFailed("not_text");
        }
        return {
          text: answer,
          report: {
            aiCalls: capability.aiCalls,
            tasks: capability.tasks,
            journal: capability.journalLines,
            todos: capability.todosAdded,
            facts: capability.factsProposed,
          },
        };
      } finally {
        capability.close();
        finished.abort();
      }
    },
  };
}

/** What the isolate threw becomes a reason, never its words: an app's message is outside content. */
function rethrown(error: unknown): never {
  throw error instanceof AppFailed ? error : new AppFailed("threw");
}
