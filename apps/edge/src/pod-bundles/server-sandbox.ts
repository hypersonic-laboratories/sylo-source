// Where a pod app's server code runs (spec A.2.2; apps spec rule 26): a Dynamic Worker loaded from the bundle's `server/**` files, with no network (`globalOutbound: null`), no `env`
// and no binding, one isolate for each person, app and bundle. The only thing it is given is `ServerCapability`, whose every method goes to the app-call desk as a call of kind
// `server`, so a view and a server function meet the same checks. Cloudflare-only (the loader is a binding), so everything else reaches it through `ServerSandbox`.

import { RpcTarget } from "cloudflare:workers";
import { API } from "@sylo/bundle/api";
import { APP_ERROR_CODES, APP_ERROR_WORDS } from "@sylo/protocol/client/pod-bundles";
import { COMPATIBILITY_DATE, isolateName } from "../hub-apps/sandbox.ts";
import { isServerCode, RUN_LIMITS, SERVER_WORDS } from "./limits.ts";

export { RUN_LIMITS };

const SUB_REQUESTS = 128;

export type RunTrigger = { readonly kind: "view" | "schedule" | "routine" | "webhook"; readonly missed?: number };
export type RunFault = "threw" | "timeout" | "too_large" | "not_found";

/** What the code is asked to run, and how its calls are answered. */
export interface ServerJob {
  readonly app: string;
  readonly hash: string;
  readonly modules: Readonly<Record<string, string>>;
  readonly functions: readonly string[];
  readonly fn: string;
  readonly args: unknown;
  readonly trigger: RunTrigger;
  /** One capability call of the code: the answer, or the one code the code is told. */
  readonly call: (
    method: string,
    args: Readonly<Record<string, unknown>>,
  ) => Promise<{ readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly code: string }>;
}

export type ServerAnswer =
  | { readonly ok: true; readonly result: unknown; readonly calls: number; readonly fetches: number }
  | {
      readonly ok: false;
      readonly fault: RunFault;
      /** For `threw`: the code of the refusal the code did not catch, when that is what ended it. */
      readonly code?: string;
      readonly calls: number;
      readonly fetches: number;
    };

export interface ServerSandbox {
  run(job: ServerJob, signal: AbortSignal): Promise<ServerAnswer>;
}

/** The methods the code may call by name: the app API less what only a screen can do (`ui.*`, `secrets.ask`) and less `app.call`, which would let a function call itself. */
const serverMethods = (): string[] => API.filter((entry) => entry.need !== "ui" && entry.method !== "app.call").map((entry) => entry.method);

/** The sentence each code the code is told is thrown with (`error.message`): the shared table, and the codes only a server function is told, which name their limit. */
const failWords = (): Readonly<Record<string, string>> => ({ ...APP_ERROR_WORDS, ...SERVER_WORDS });

/** A code the shim reports as what ended a run: one of the fixed set, never a word of the app's. */
const knownCode = (code: unknown): string | undefined =>
  typeof code === "string" && ((APP_ERROR_CODES as readonly string[]).includes(code) || isServerCode(code)) ? code : undefined;

/**
 * The module the loader starts: it defines `secret(...)` before it loads the app's entry (so no key is ever a value in the code, only a marker), builds `sylo` from the one
 * `call` the capability has, and runs the named function. A function the entry does not export, or one not in the manifest's list, is refused here.
 */
export function shimSource(): string {
  const methods = JSON.stringify(serverMethods());
  const words = JSON.stringify(failWords());
  return `import { WorkerEntrypoint } from "cloudflare:workers";
const METHODS = ${methods};
const WORDS = ${words};
globalThis.secret = (name, options) => {
  const marker = { $secret: String(name) };
  if (options && options.prefix !== undefined) marker.prefix = String(options.prefix);
  if (options && options.suffix !== undefined) marker.suffix = String(options.suffix);
  if (options && options.pick !== undefined) marker.pick = String(options.pick);
  return marker;
};
// The refusals the shim made, so a run ended by one the code did not catch says which; a code the app set on an error of its own is not one.
const FAILED = new WeakMap();
const fail = (code) => {
  const error = Object.assign(new Error(WORDS[code] ?? WORDS.failed), { code });
  FAILED.set(error, code);
  return error;
};
function build(cap, trigger) {
  const call = async (method, args) => {
    const answer = await cap.call(method, args === undefined ? {} : args);
    if (!answer.ok) throw fail(answer.code);
    return answer.result;
  };
  const sylo = { call, trigger };
  const place = (path, fn) => {
    const parts = path.split(".");
    let at = sylo;
    for (const part of parts.slice(0, -1)) at = at[part] ??= {};
    at[parts.at(-1)] = fn;
  };
  for (const method of METHODS) place(method, (args) => call(method, args));
  sylo.kv.get = (key) => call("kv.get", { key });
  sylo.kv.set = (key, value) => call("kv.set", { key, value });
  sylo.kv.delete = (key) => call("kv.delete", { key });
  sylo.kv.list = (prefix) => call("kv.list", prefix === undefined ? {} : { prefix });
  sylo.net.fetch = (url, options) => call("net.fetch", { ...(options || {}), url });
  sylo.ai.ask = (prompt, schema) => call("ai.ask", schema === undefined ? { prompt } : { prompt, schema });
  sylo.ai.chat = (messages) => call("ai.chat", { messages });
  sylo.notify = (title, body) => call("notify", { title, body });
  sylo.db.table = (table) => ({
    list: (query) => call("db.list", { table, query }),
    get: (id) => call("db.get", { table, id }),
    add: (row) => call("db.add", { table, row }),
    update: (id, changes) => call("db.update", { table, id, changes }),
    remove: (id) => call("db.remove", { table, id }),
    query: (options) => call("db.query", { table, ...(options || {}) }),
  });
  return sylo;
}
export default class extends WorkerEntrypoint {
  // Failures come back as a word in the answer, never as a throw: a throw out of the isolate is logged by the runtime as an uncaught exception, with the code's own words.
  async run(fn, functions, args, trigger, cap) {
    try {
      if (!functions.includes(fn)) return JSON.stringify({ e: "not_found" });
      const entry = await import("./index.js");
      if (typeof entry[fn] !== "function") return JSON.stringify({ e: "not_found" });
      return JSON.stringify({ v: (await entry[fn](args, build(cap, trigger))) ?? null });
    } catch (error) {
      const code = error !== null && typeof error === "object" ? FAILED.get(error) : undefined;
      return JSON.stringify(code === undefined ? { e: "threw" } : { e: "threw", c: code });
    }
  }
}
`;
}

/**
 * The object the code is handed: one per run, closed when the run ends, so a kept stub does nothing afterwards. It counts the run's calls and fetches and stops at the limits;
 * a call that reaches the desk meets every check of the desk.
 */
export class ServerCapability extends RpcTarget {
  readonly #job: ServerJob;
  #open = true;
  calls = 0;
  fetches = 0;
  /** Own property, not a method, so the code cannot reach it over the RPC. */
  readonly close: () => void = () => {
    this.#open = false;
  };

  constructor(job: ServerJob) {
    super();
    this.#job = job;
  }

  async call(method: unknown, args: unknown): Promise<{ readonly ok: true; readonly result: unknown } | { readonly ok: false; readonly code: string }> {
    // Read through a method, so a check made after an await sees that the run ended meanwhile.
    if (!this.#isOpen() || typeof method !== "string" || args === null || typeof args !== "object" || Array.isArray(args)) {
      return { ok: false, code: "invalid" };
    }
    if (this.calls >= RUN_LIMITS.calls) {
      return { ok: false, code: "run_calls" };
    }
    if (method === "net.fetch" && this.fetches >= RUN_LIMITS.fetches) {
      return { ok: false, code: "run_fetches" };
    }
    this.calls += 1;
    if (method === "net.fetch") {
      this.fetches += 1;
    }
    const answer = await this.#job.call(method, args as Readonly<Record<string, unknown>>);
    return this.#isOpen() ? answer : { ok: false, code: "unavailable" };
  }

  #isOpen(): boolean {
    return this.#open;
  }
}

interface Entrypoint {
  run(fn: string, functions: readonly string[], args: unknown, trigger: RunTrigger, cap: RpcTarget): Promise<string>;
}

const bytes = (text: string): number => new TextEncoder().encode(text).length;

/** The sandbox of one person's Sylo for a deployment that has the loader binding. */
export function serverLoaderSandbox(loader: WorkerLoader, person: string, wallMs: number = RUN_LIMITS.wallMs): ServerSandbox {
  if (person === "") {
    throw new Error("a sandbox is made for one person");
  }
  return {
    async run(job, signal) {
      const capability = new ServerCapability(job);
      const stub = loader.get(isolateName(person, { id: `a-${job.app}/server`, hash: job.hash }), () => ({
        compatibilityDate: COMPATIBILITY_DATE,
        mainModule: "sylo-shim.js",
        modules: { ...job.modules, "sylo-shim.js": shimSource() },
        // No network and no environment at all: a fetch or a binding from the code is not there (apps spec, rule 26).
        globalOutbound: null,
        limits: { cpuMs: RUN_LIMITS.cpuMs, subRequests: SUB_REQUESTS },
      }));
      const entrypoint = stub.getEntrypoint() as unknown as Entrypoint;
      const finished = new AbortController();
      const stopped = new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new RunStopped("timeout")), wallMs);
        const abort = () => reject(new RunStopped("timeout"));
        signal.addEventListener("abort", abort, { once: true });
        finished.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", abort);
        });
      });
      const counts = () => ({ calls: capability.calls, fetches: capability.fetches });
      try {
        if (bytes(JSON.stringify(job.args ?? null)) > RUN_LIMITS.argsBytes) {
          return { ok: false, fault: "too_large", ...counts() };
        }
        const text = await Promise.race([entrypoint.run(job.fn, job.functions, job.args ?? null, job.trigger, capability), stopped]);
        if (typeof text !== "string" || bytes(text) > RUN_LIMITS.resultBytes) {
          return { ok: false, fault: "too_large", ...counts() };
        }
        return shimAnswer(text, counts());
      } catch (error) {
        return { ok: false, fault: faultOf(error), ...counts() };
      } finally {
        capability.close();
        finished.abort();
      }
    },
  };
}

/** The shim's answer: the value, or `not_found`, or `threw` with the code of the refusal that ended it when it was one. */
function shimAnswer(text: string, counts: { readonly calls: number; readonly fetches: number }): ServerAnswer {
  const answer = JSON.parse(text) as { v?: unknown; e?: string; c?: unknown };
  if (answer.e === undefined) {
    return { ok: true, result: answer.v, ...counts };
  }
  if (answer.e === "not_found") {
    return { ok: false, fault: "not_found", ...counts };
  }
  const code = knownCode(answer.c);
  return { ok: false, fault: "threw", ...(code === undefined ? {} : { code }), ...counts };
}

/** What stopped a run, as a fixed word: the code's own message is never kept. */
function faultOf(error: unknown): RunFault {
  if (error instanceof RunStopped) {
    return error.fault;
  }
  return error instanceof Error && error.message.includes("not_found") ? "not_found" : "threw";
}

class RunStopped extends Error {
  readonly fault: RunFault;
  constructor(fault: RunFault) {
    super(`run stopped: ${fault}`);
    this.fault = fault;
  }
}

/**
 * Whether the loader's message names a parse failure of the app's own script. The wrapper is a module, so a sloppy-mode script the browser runs fine (an octal literal, `with`) reads
 * as a strict-mode error: those, and any message that is not plainly a SyntaxError, pass.
 */
const parseFailure = (message: string): boolean =>
  !/strict mode/iu.test(message) &&
  /SyntaxError|Unexpected (?:token|end|identifier|string|number)|Unterminated|Invalid or unexpected token|missing \)/u.test(message);

/** The line of the script a loader message names; the module's first line is the wrapper's, so one is taken off. */
function lineOf(message: string): string {
  const line = [...message.matchAll(/v\.js:(\d+)/gu)][0]?.[1];
  return line === undefined ? "" : `, line ${Math.max(1, Number(line) - 1)}`;
}

/**
 * The install's syntax check of a screen's scripts: each one is loaded as the body of an async function it never calls, in the same loader the server code runs in (no network, no
 * binding), so a script the browser would refuse to parse is found before the person opens the app. Answers the label of the first script that does not parse, with its line
 * when the loader names one; `undefined` when all parse, and also when the loader itself failed (a broken check never refuses an install).
 */
export function viewSyntaxChecker(
  loader: WorkerLoader,
  person: string,
): (job: { app: string; hash: string; scripts: Readonly<Record<string, string>> }) => Promise<string | undefined> {
  return async (job) => {
    for (const [index, [label, script]] of Object.entries(job.scripts).entries()) {
      const modules: Record<string, string> = {
        "main.js": `import * as m from "./v.js";\nexport default { fetch() { return new Response(typeof m.f); } };`,
        "v.js": `export const f = async () => {\n${script}\n};`,
      };
      try {
        const stub = loader.get(isolateName(person, { id: `a-${job.app}/view${index}`, hash: job.hash }), () => ({
          compatibilityDate: COMPATIBILITY_DATE,
          mainModule: "main.js",
          modules,
          globalOutbound: null,
          limits: { cpuMs: 500, subRequests: 0 },
        }));
        await (stub.getEntrypoint() as unknown as { fetch(url: string): Promise<Response> }).fetch("https://view.invalid/");
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (parseFailure(message)) {
          return `${label}${lineOf(message)}`;
        }
      }
    }
    return undefined;
  };
}
