// A start whose logins are coming starts Chrome once, with them in place (the browser-box spec, rules 47, 56 and 59; change `logins-before-chrome`): not on a
// blank profile it would start again for them. A call that needs Chrome first, or the wait's end, starts it without them.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { RunningCall } from "./calls.ts";
import type { Cdp } from "./cdp.ts";
import type { ChromeProcess } from "./chrome.ts";
import type { Neko } from "./neko.ts";
import { BoxRuntime } from "./runtime.ts";
import { FakeChrome } from "./windows.fixtures.ts";

let calls = 0;
function call(op: string, args: Record<string, unknown> = {}): RunningCall {
  calls += 1;
  return { callId: `c${calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor: 1 };
}

const folders: string[] = [];
afterEach(() => {
  for (const made of folders.splice(0)) {
    rmSync(made, { recursive: true, force: true });
  }
});

function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "sylo-logins-first-"));
  folders.push(made);
  return made;
}

/** An archive in the box's format: one cookie, and a Local Storage file. */
function archive(): Buffer {
  const dir = folder();
  writeFileSync(join(dir, "cookies.json"), JSON.stringify([{ name: "sid", value: "1", domain: "example.com", path: "/" }]));
  mkdirSync(join(dir, "Default", "Local Storage"), { recursive: true });
  writeFileSync(join(dir, "Default", "Local Storage", "000003.log"), "kept");
  const out = join(dir, "logins.tgz");
  const made = spawnSync("tar", ["-cz", "-f", out, "-C", dir, "cookies.json", "Default/Local Storage"]);
  expect(made.status).toBe(0);
  return readFileSync(out);
}

function world(options: {
  readonly loginsComing: boolean;
  readonly sandboxed?: boolean;
  readonly sandboxOff?: boolean;
  readonly waitMs?: number;
  /** How many starts of Chrome fail before one starts. */
  readonly failedStarts?: number;
}) {
  const chrome = new FakeChrome();
  const profile = folder();
  const process = {
    starts: 0,
    stops: 0,
    running: false as boolean,
    version: "150.0",
    sandboxOff: options.sandboxOff === true,
    failing: options.failedStarts ?? 0,
    start: async () => {
      if (process.failing > 0) {
        process.failing -= 1;
        throw new Error("Chrome exited as it started");
      }
      process.starts += 1;
      process.running = true;
      return chrome as unknown as Cdp;
    },
    stop: async () => {
      if (process.running) {
        process.stops += 1;
      }
      process.running = false;
    },
    sandboxed: async () => options.sandboxed ?? true,
  };
  const neko = { start: async () => undefined, stop: async () => undefined, relayCounts: () => undefined };
  const runtime = new BoxRuntime({
    chrome: process as unknown as ChromeProcess,
    neko: neko as unknown as Neko,
    profile,
    start: "AAAAAAAAAAAAAAAAAAAAAA",
    reach: async () => ({ udp: null, tls: null }),
    loginsComing: options.loginsComing,
    loginsWaitMs: options.waitMs ?? 60_000,
  });
  const run = async (op: string, args: Record<string, unknown> = {}): Promise<{ text?: string; outcome?: string; code?: string; detail?: string }> => {
    try {
      return { text: await runtime.run(call(op, args)) };
    } catch (error) {
      const { outcome, code, detail } = error as { outcome: string; code?: string; detail?: string };
      return { outcome, ...(code === undefined ? {} : { code }), ...(detail === undefined ? {} : { detail }) };
    }
  };
  const load = (bytes: Buffer) => run("logins_load", { part: 1, parts: 1, size: bytes.length, format: "chrome-logins-1", data: bytes.toString("base64url") });
  return { runtime, process, chrome, profile, run, load };
}

describe("a start whose logins are coming", () => {
  it("starts no Chrome until the logins are in, then starts it once with them, and its cookies go in", async () => {
    const w = world({ loginsComing: true });
    await w.runtime.start();
    expect(w.process.starts).toBe(0);
    // Asking how the box is starts no Chrome.
    expect(JSON.parse((await w.run("health")).text ?? "{}")).toMatchObject({ chrome: null, sandbox: false, logins: false, tabs: 0 });
    expect(w.process.starts).toBe(0);
    const bytes = archive();
    expect(await w.load(bytes)).toEqual({ text: JSON.stringify({ loaded: bytes.length }) });
    expect(w.process.starts).toBe(1);
    expect(w.process.stops).toBe(0);
    expect(readFileSync(join(w.profile, "Default", "Local Storage", "000003.log"), "utf8")).toBe("kept");
    expect(w.chrome.sent.some((each) => each.method === "Storage.setCookies")).toBe(true);
    expect(JSON.parse((await w.run("health")).text ?? "{}")).toMatchObject({ chrome: "150.0", sandbox: true, logins: true });
    await w.runtime.stop();
  });

  it("starts Chrome for a call that needs it first, and logins that come later start it again", async () => {
    const w = world({ loginsComing: true });
    await w.runtime.start();
    expect((await w.run("tabs_list")).outcome).toBeUndefined();
    expect(w.process.starts).toBe(1);
    await w.load(archive());
    expect(w.process.starts).toBe(2);
    expect(w.process.stops).toBe(1);
    await w.runtime.stop();
  });

  it("starts Chrome without them once the wait is over and none came", async () => {
    const w = world({ loginsComing: true, waitMs: 10 });
    await w.runtime.start();
    for (const until = Date.now() + 2000; w.process.starts === 0 && Date.now() < until; ) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(w.process.starts).toBe(1);
    await w.runtime.stop();
  });

  it("takes the logins out again, before any cookie goes in, from a Chrome started with its sandbox that runs without it (rule 59)", async () => {
    const w = world({ loginsComing: true, sandboxed: false });
    await w.runtime.start();
    expect(await w.load(archive())).toEqual({ outcome: "refused", code: "unsupported", detail: "unsandboxed" });
    expect(w.chrome.sent.some((each) => each.method === "Storage.setCookies")).toBe(false);
    expect(() => readFileSync(join(w.profile, "Default", "Local Storage", "000003.log"))).toThrow();
    expect(w.process.running).toBe(true);
    expect(JSON.parse((await w.run("health")).text ?? "{}")).toMatchObject({ logins: false });
    await w.runtime.stop();
  });

  it("takes the logins out again when the Chrome they were put in for doesn't start, so a later start never runs them unchecked (rule 59)", async () => {
    const w = world({ loginsComing: true, sandboxed: false, failedStarts: 1 });
    await w.runtime.start();
    expect((await w.load(archive())).text).toBeUndefined();
    expect(() => readFileSync(join(w.profile, "Default", "Local Storage", "000003.log"))).toThrow();
    // The next call starts Chrome on a profile with no logins in it.
    expect((await w.run("tabs_list")).outcome).toBeUndefined();
    expect(w.process.starts).toBe(1);
    expect(w.chrome.sent.some((each) => each.method === "Storage.setCookies")).toBe(false);
    expect(JSON.parse((await w.run("health")).text ?? "{}")).toMatchObject({ logins: false });
    await w.runtime.stop();
  });

  it("loads them into a Chrome whose sandbox the box turned off, as only a box in Docker does (rule 10)", async () => {
    const w = world({ loginsComing: true, sandboxed: false, sandboxOff: true });
    await w.runtime.start();
    const bytes = archive();
    expect(await w.load(bytes)).toEqual({ text: JSON.stringify({ loaded: bytes.length }) });
    await w.runtime.stop();
  });
});

describe("a start whose logins are not coming", () => {
  it("starts Chrome as it starts, and a load starts it again", async () => {
    const w = world({ loginsComing: false });
    await w.runtime.start();
    expect(w.process.starts).toBe(1);
    expect(JSON.parse((await w.run("health")).text ?? "{}")).toMatchObject({ chrome: "150.0", sandbox: true });
    await w.load(archive());
    expect(w.process.starts).toBe(2);
    expect(w.process.stops).toBe(1);
    await w.runtime.stop();
  });
});
