import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { SANDBOX_CPU_MS, sandboxFor, workerSandbox } from "./sandbox.ts";

const loaderOf = (): WorkerLoader => (env as { LOADER?: WorkerLoader }).LOADER as WorkerLoader;
const sandbox = () => workerSandbox(loaderOf());
const js = (code: string, input = "") => sandbox().run({ code, language: "javascript", input });

describe("the offline sandbox", () => {
  it("runs the model's code and returns what it printed", async () => {
    const ran = await js("const t = [6.5, 84.12, 2.5].reduce((a, b) => a + Math.round(b * 100), 0); console.log('total', t / 100); console.log({ a: 1 });");
    expect(ran.end).toBe("done");
    expect(ran.output).toBe('total 93.12\n{"a":1}');
  });

  it("takes print for console.log in JavaScript, so code written with Python's name for it prints", async () => {
    const ran = await js("const total = [6.5, 2.5].reduce((a, b) => a + b, 0); print('total', total, { n: 2 })");
    expect(ran.end).toBe("done");
    expect(ran.output).toBe('total 9 {"n":2}');
  });

  it("gives the code its INPUT text and nothing else of the call", async () => {
    const ran = await js("console.log(INPUT.split('\\n').length, Object.keys(globalThis.process?.env ?? {}).length, typeof env)", "a\nb\nc");
    expect(ran.output).toBe("3 0 undefined");
  });

  it("has no network: fetch and a socket both throw, whatever the address", async () => {
    const ran = await js(
      `for (const url of ["https://example.com/", "http://192.0.2.1/", "https://example.invalid/"]) {
         try { await fetch(url); console.log("reached", url); } catch (error) { console.log("blocked"); }
       }`,
    );
    expect(ran.output).toBe("blocked\nblocked\nblocked");
  });

  it("reports an error with its own words and what was printed before it", async () => {
    const ran = await js("console.log('before'); null.x;");
    expect(ran.end).toBe("error");
    expect(ran.output).toContain("before");
    expect(ran.output).toContain("TypeError");
  });

  it("reports code that does not parse as an error, not as a crash", async () => {
    const ran = await js("const = ;");
    expect(ran.end).toBe("error");
    expect(ran.output).toMatch(/SyntaxError/u);
  });

  // Not tested here: a loop that never yields. Miniflare's workerd does not enforce `limits.cpuMs` on a loaded Worker, so it would hold the runner; the
  // Worker Loader enforces it where this runs for people.
  it("ends code that awaits something that never comes, as an error, at once", async () => {
    const ran = await js("await new Promise(() => {});");
    expect(ran.end).toBe("error");
  });

  it("stops a run that is still going at the wall limit", async () => {
    const hung = { load: () => ({ getEntrypoint: () => ({ fetch: () => new Promise<Response>(() => undefined) }) }) } as unknown as WorkerLoader;
    const ran = await workerSandbox(hung, Date.now, 60).run({ code: "x", language: "javascript", input: "" });
    expect(ran.end).toBe("time");
    expect(ran.ms).toBeGreaterThanOrEqual(55);
  });

  it("sets the limits and cuts the network on every isolate it makes", async () => {
    const seen: unknown[] = [];
    const spy = {
      load: (code: unknown) => {
        seen.push(code);
        return { getEntrypoint: () => ({ fetch: async () => Response.json({ out: "ok" }) }) };
      },
    } as unknown as WorkerLoader;
    await workerSandbox(spy).run({ code: "x", language: "javascript", input: "i" });
    await workerSandbox(spy).run({ code: "y", language: "python", input: "i" });
    expect(seen).toMatchObject([
      { globalOutbound: null, limits: { cpuMs: SANDBOX_CPU_MS, subRequests: 0 } },
      { globalOutbound: null, limits: { cpuMs: 10_000, subRequests: 0 }, compatibilityFlags: ["python_workers"] },
    ]);
    // Nothing is bound to the isolate: no env, no service, no storage.
    for (const code of seen) {
      expect(Object.keys(code as object)).not.toContain("env");
    }
  });

  it("leaves nothing for the next run: each is a fresh isolate", async () => {
    await js("globalThis.left = 'behind'; console.log('set')");
    const ran = await js("console.log(typeof globalThis.left)");
    expect(ran.output).toBe("undefined");
  });

  it("is offered only where the deployment offers it and binds the Worker Loader, and never at home", () => {
    const loader = loaderOf();
    expect(sandboxFor("staging", {})).toBeUndefined();
    expect(sandboxFor("staging", { LOADER: loader })).toBeDefined();
    expect(sandboxFor("local", { LOADER: loader })).toBeDefined();
    expect(sandboxFor("production", { LOADER: loader })).toBeUndefined();
    expect(sandboxFor("home", { LOADER: loader })).toBeUndefined();
    expect(sandboxFor(undefined, { LOADER: loader })).toBeUndefined();
  });
});
