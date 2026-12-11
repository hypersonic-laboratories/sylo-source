// The offline sandbox behind `sylo calc run` (the commands spec, rule 228): the model's code runs in a Worker made for the one call by the Worker Loader, with
// no network (`globalOutbound: null`: fetch and connect throw), no binding, no storage and no data of the person's, given only its code and its INPUT text.
// Nothing it computes leaves except in the text this returns to the model, which the model's next command is checked on as any other is. It sits in the
// edge Worker, not in the box: the box holds the person's sessions, keys and files, and a fresh isolate holds none of them.
import type { Sandbox, SandboxEnd, SandboxLanguage, SandboxRun } from "@sylo/cli/context";
import type { Deployment } from "./env.ts";

/**
 * The CPU time one run gets and the wall time the call waits for it (a wait that never ends uses none of the first). Python starts its interpreter in the
 * run, which takes about a second and a half of the first, so it gets more of both.
 */
export const SANDBOX_CPU_MS = 2000;
export const SANDBOX_WALL_MS = 6000;
const PYTHON_CPU_MS = 10_000;
const PYTHON_WALL_MS = 15_000;
/** The most of what a run printed that is kept, before the command cuts it to what the model reads. */
const KEPT_CHARS = 20_000;
/** The most of the runtime's own account of a failed start (a syntax error, with its place) that is passed on. */
const MESSAGE_CHARS = 400;
/** The runtime's date for the isolate: a fixed one, so a run does not change with a deploy. */
const COMPATIBILITY_DATE = "2026-08-15";

const REQUEST = "https://sandbox.invalid/run";

/** The isolate's entry for JavaScript: the model's code is a module of its own, its prints are collected, and INPUT is a global. */
const JAVASCRIPT_MAIN = `
export default {
  async fetch(request) {
    const { input } = await request.json();
    const out = [];
    const show = (value) => {
      if (typeof value === "string") return value;
      try {
        return typeof value === "object" && value !== null ? JSON.stringify(value) : String(value);
      } catch {
        return String(value);
      }
    };
    const log = (...values) => { out.push(values.map(show).join(" ")); };
    globalThis.console = { log, info: log, debug: log, warn: log, error: log, table: log };
    // print too, Python's name for it: code that reaches for it prints instead of failing on a name the runtime lacks.
    globalThis.print = log;
    // input too: a model reaching for the natural name is not sent back for a second call.
    globalThis.INPUT = input;
    globalThis.input = input;
    let error;
    try {
      await import("./user.js");
    } catch (thrown) {
      error = thrown instanceof Error ? thrown.name + ": " + thrown.message : String(thrown);
    }
    return Response.json({ out: out.join("\\n"), error });
  },
};
`;

/** The same for Python: the code is run in a fresh namespace holding INPUT, its prints are collected, and its last error is the one line of it. */
const PYTHON_MAIN = `
import contextlib
import io
import json

from workers import Response, WorkerEntrypoint


class Default(WorkerEntrypoint):
    async def fetch(self, request):
        body = json.loads(await request.text())
        out = io.StringIO()
        error = None
        with contextlib.redirect_stdout(out):
            try:
                exec(compile(body["code"], "run.py", "exec"), {"INPUT": body["input"], "input": body["input"], "__name__": "__main__"})
            except BaseException as thrown:
                error = type(thrown).__name__ + ": " + str(thrown)
        return Response.json({"out": out.getvalue(), "error": error})
`;

interface Answer {
  readonly out?: unknown;
  readonly error?: unknown;
}

/** Text of at most `KEPT_CHARS`: what the isolate printed, never more than it. */
function kept(value: unknown): string {
  return typeof value === "string" ? value.slice(0, KEPT_CHARS) : "";
}

/** How a runtime failure reads: the runtime's own words for a limit it enforced, and nothing of the code's for any other. */
function ended(message: string): SandboxEnd {
  if (/cpu/iu.test(message)) {
    return "time";
  }
  if (/memory/iu.test(message)) {
    return "memory";
  }
  return "error";
}

function worker(language: SandboxLanguage, code: string): { main: string; modules: Record<string, string | { py: string }> } {
  if (language === "python") {
    return { main: "main.py", modules: { "main.py": { py: PYTHON_MAIN } } };
  }
  return { main: "main.js", modules: { "main.js": JAVASCRIPT_MAIN, "user.js": code } };
}

interface Ended {
  readonly end: SandboxEnd;
  readonly output: string;
}

/** The limits one run has: its CPU time and how long the call waits for it. */
function limitsOf(language: SandboxLanguage): { readonly cpuMs: number; readonly wallMs: number } {
  return language === "python" ? { cpuMs: PYTHON_CPU_MS, wallMs: PYTHON_WALL_MS } : { cpuMs: SANDBOX_CPU_MS, wallMs: SANDBOX_WALL_MS };
}

/** What the isolate's answer says: what it printed, and the one line of the error it ended with. */
function answered(answer: Answer): Ended {
  const printed = kept(answer.out);
  const failure = kept(answer.error);
  if (failure === "") {
    return { end: "done", output: printed };
  }
  return { end: "error", output: printed === "" ? failure : `${printed}\n${failure}` };
}

/** One run in a fresh isolate. A limit the runtime enforced, or a start that failed (a syntax error), is an end of the run, never a failure of the call. */
async function attempt(loader: WorkerLoader, language: SandboxLanguage, code: string, input: string, wallMs: number): Promise<Ended> {
  const { main, modules } = worker(language, code);
  const limits = limitsOf(language);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const stub = loader.load({
      compatibilityDate: COMPATIBILITY_DATE,
      ...(language === "python" ? { compatibilityFlags: ["python_workers"] } : {}),
      mainModule: main,
      modules,
      globalOutbound: null,
      limits: { cpuMs: limits.cpuMs, subRequests: 0 },
    });
    const request = new Request(REQUEST, { method: "POST", body: JSON.stringify({ code, input }) });
    const wall = new Promise<"wall">((resolve) => {
      timer = setTimeout(() => resolve("wall"), wallMs);
    });
    const response = await Promise.race([stub.getEntrypoint().fetch(request), wall]);
    if (response === "wall") {
      return { end: "time", output: "" };
    }
    if (!response.ok) {
      return { end: ended(await response.text()), output: "" };
    }
    return answered((await response.json()) as Answer);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const end = ended(message);
    return { end, output: end === "error" ? message.replace(/^Failed to start Worker:\s*/u, "").slice(0, MESSAGE_CHARS) : "" };
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** The sandbox over a Worker Loader binding. A run is a fresh isolate, never reused, so one run leaves nothing for the next to find. */
export function workerSandbox(loader: WorkerLoader, now: () => number = Date.now, wallMs?: number): Sandbox {
  return {
    async run({ code, language, input }): Promise<SandboxRun> {
      const started = now();
      const result = await attempt(loader, language, code, input, wallMs ?? limitsOf(language).wallMs);
      return { ...result, ms: now() - started };
    },
  };
}

/** Listed by the deployments that run code offline for the model (`sylo calc run`): staging and local, until it is offered everywhere. */
export function offersSandbox(deployment: Deployment | undefined): boolean {
  return deployment === "local" || deployment === "staging";
}

/** The sandbox for a deployment: the binding's where the deployment offers `sylo calc run` (a home's deployment does not), or none, and the command says it is not offered. */
export function sandboxFor(deployment: Deployment | undefined, env: { readonly LOADER?: WorkerLoader | undefined }): Sandbox | undefined {
  return env.LOADER === undefined || !offersSandbox(deployment) ? undefined : workerSandbox(env.LOADER);
}
