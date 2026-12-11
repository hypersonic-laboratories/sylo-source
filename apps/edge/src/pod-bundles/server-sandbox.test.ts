// biome-ignore-all lint/style/useNamingConvention: `$secret` is the wire name of a key marker
// The sandbox a pod app's server code runs in, against a real Dynamic Worker (spec A.2.2; invariant 19): no network, no environment, a marker for a key and not a value, the
// capability as the only way out, and the caps on a run.
import { env } from "cloudflare:test";
import { APP_ERROR_WORDS } from "@sylo/protocol/client/pod-bundles";
import { describe, expect, it } from "vitest";
import { SERVER_WORDS } from "./limits.ts";
import { RUN_LIMITS, type ServerJob, serverLoaderSandbox, shimSource, viewSyntaxChecker } from "./server-sandbox.ts";

const loader = (env as unknown as { LOADER: WorkerLoader }).LOADER;
const signal = new AbortController().signal;

let n = 0;
function job(code: string, over: Partial<ServerJob> = {}): ServerJob {
  n += 1;
  return {
    app: "probe",
    hash: String(n).padStart(64, "0"),
    modules: { "index.js": code },
    functions: ["go"],
    fn: "go",
    args: { x: 1 },
    trigger: { kind: "view" },
    call: async (method, args) => ({ ok: true, result: { method, args } }),
    ...over,
  };
}

describe("the shim", () => {
  it("is generated from the API table and names no ui method", () => {
    const text = shimSource();
    expect(text).toContain('"net.fetch"');
    expect(text).toContain('"secrets.status"');
    expect(text).not.toContain('"ui.toast"');
    expect(text).not.toContain('"secrets.ask"');
  });
});

describe("a run in a real isolate", () => {
  const sandbox = serverLoaderSandbox(loader, "person-a");

  it("calls the function with its arguments and sylo, and answers its JSON", async () => {
    const answer = await sandbox.run(
      job("export async function go(args, sylo) { return { got: args.x, kv: await sylo.kv.get('k'), t: sylo.trigger.kind }; }"),
      signal,
    );
    expect(answer).toMatchObject({ ok: true, result: { got: 1, kv: { method: "kv.get", args: { key: "k" } }, t: "view" }, calls: 1 });
  });

  it("gives secret() as a marker and never a value", async () => {
    const answer = await sandbox.run(job("export async function go() { return secret('tok', { prefix: 'Bearer ', pick: 'a.b' }); }"), signal);
    expect(answer).toMatchObject({ ok: true, result: { $secret: "tok", prefix: "Bearer ", pick: "a.b" } });
  });

  it("has no network: a fetch from the code fails the run", async () => {
    const answer = await sandbox.run(job("export async function go() { return (await fetch('https://example.com/')).status; }"), signal);
    expect(answer).toMatchObject({ ok: false, fault: "threw" });
  });

  it("has no environment or binding of Sylo's", async () => {
    const answer = await sandbox.run(job("export async function go() { return Object.keys(globalThis.env ?? {}).length; }"), signal);
    expect(answer).toMatchObject({ ok: true, result: 0 });
  });

  it("refuses a function the manifest does not list and one the entry does not export", async () => {
    expect(await sandbox.run(job("export async function go() {}", { fn: "other" }), signal)).toMatchObject({ ok: false, fault: "not_found" });
    expect(await sandbox.run(job("export async function other() {}", { functions: ["go", "other"], fn: "go" }), signal)).toMatchObject({
      ok: false,
      fault: "not_found",
    });
  });

  it("ends a run that takes too long, and one whose result is too large", async () => {
    const quick = serverLoaderSandbox(loader, "person-a", 100);
    expect(await quick.run(job("export async function go() { await new Promise((r) => setTimeout(r, 300)); }"), signal)).toMatchObject({
      ok: false,
      fault: "timeout",
    });
    // The isolate's own timer ends before the test does.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const big = await sandbox.run(job(`export async function go() { return 'x'.repeat(${RUN_LIMITS.resultBytes + 10}); }`), signal);
    expect(big).toMatchObject({ ok: false, fault: "too_large" });
  });

  it("stops at 64 calls and 16 fetches, and the capability closes with the run", async () => {
    const calls = await sandbox.run(job("export async function go(a, sylo) { for (let i = 0; i < 70; i++) await sylo.call('kv.get', { key: 'a' }); }"), signal);
    expect(calls).toMatchObject({ ok: false, fault: "threw", code: "run_calls", calls: 64 });
    const fetches = await sandbox.run(
      job("export async function go(a, sylo) { for (let i = 0; i < 20; i++) await sylo.net.fetch('https://example.com/'); }"),
      signal,
    );
    expect(fetches).toMatchObject({ ok: false, fault: "threw", code: "run_fetches", fetches: 16 });
  });

  it("tells the code each run limit in words that name it and its number", async () => {
    const answer = await sandbox.run(
      job(
        "export async function go(a, sylo) { try { for (let i = 0; i < 20; i++) await sylo.net.fetch('https://example.com/'); } catch (e) { return { code: e.code, message: e.message }; } }",
      ),
      signal,
    );
    expect(answer).toMatchObject({ ok: true, result: { code: "run_fetches", message: SERVER_WORDS.run_fetches } });
    expect(SERVER_WORDS.run_fetches).toContain(`${RUN_LIMITS.fetches} fetches`);
  });

  it("says which refusal ended a run the code did not catch, and never a code the app set itself", async () => {
    const big = job("export async function go(a, sylo) { const page = await sylo.net.fetch('https://example.com/'); return page.body.events.length; }", {
      call: async () => ({ ok: false, code: "fetch_too_large" }),
    });
    expect(await sandbox.run(big, signal)).toMatchObject({ ok: false, fault: "threw", code: "fetch_too_large" });
    const own = await sandbox.run(job("export async function go() { throw Object.assign(new Error('x'), { code: 'not_granted' }); }"), signal);
    expect(own).toMatchObject({ ok: false, fault: "threw" });
    expect(own).not.toHaveProperty("code");
  });

  it("is told a refusal as an error with the one code", async () => {
    const refuse = job("export async function go(a, sylo) { try { await sylo.kv.get('k'); } catch (e) { return e.code; } }", {
      call: async () => ({ ok: false, code: "not_granted" }),
    });
    expect(await sandbox.run(refuse, signal)).toMatchObject({ ok: true, result: "not_granted" });
  });

  it("words a refused net.fetch as a sentence, never the bare code, and keeps the code beside it", async () => {
    const refuse = job(
      "export async function go(a, sylo) { try { await sylo.net.fetch('https://example.com/'); } catch (e) { return { message: e.message, code: e.code }; } }",
      {
        call: async () => ({ ok: false, code: "not_allowed" }),
      },
    );
    const answer = await sandbox.run(refuse, signal);
    expect(answer).toMatchObject({ ok: true, result: { code: "not_allowed" } });
    const { message } = (answer as { result: { message: string } }).result;
    expect(message).not.toBe("not_allowed");
    expect(message).toBe(APP_ERROR_WORDS.not_allowed);
    expect(message).toMatch(/allow/u);
  });
});

describe("the install's syntax check of a screen's scripts", () => {
  const check = viewSyntaxChecker(loader, "person-a");
  const scripts = (text: string) => ({ app: "probe", hash: String(++n).padStart(64, "1"), scripts: { "view/index.html script 1": text } });

  it("passes a script that parses, whatever it would do when run", async () => {
    expect(await check(scripts("const a = {};\na.onclick = async () => { await sylo.kv.get('k'); };"))).toBeUndefined();
  });

  it("names the script that does not parse, and does not run it", async () => {
    const found = await check(scripts("const a = ;\nfoo("));
    expect(found).toContain("view/index.html script 1");
  });
});
