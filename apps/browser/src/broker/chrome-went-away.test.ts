// A Chrome that went away by itself (the browser-box spec, rule 120, change `chrome-went-away`): its exit is logged with its code and signal alone, the
// calls for its windows are told so from minor 48, and the Chrome started again for the next call gets the logins the box last loaded.
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CHROME_GONE_MINOR, CHROME_RESTARTED, readBoxWindowOpened } from "@sylo/protocol/box/ops";
import { afterEach, describe, expect, it } from "vitest";
import type { BrokerLog, RunningCall } from "./calls.ts";
import type { Cdp } from "./cdp.ts";
import { ChromeProcess } from "./chrome.ts";
import { LOGINS_FORMAT } from "./logins.ts";
import type { Neko } from "./neko.ts";
import { BoxRuntime } from "./runtime.ts";
import { FakeChrome } from "./windows.fixtures.ts";

const folders: string[] = [];
afterEach(() => {
  for (const each of folders.splice(0)) {
    rmSync(each, { recursive: true, force: true });
  }
});
function folder(): string {
  const made = mkdtempSync(join(tmpdir(), "sylo-went-away-"));
  folders.push(made);
  return made;
}

let calls = 0;
function call(op: string, args: Record<string, unknown> = {}, minor = CHROME_GONE_MINOR): RunningCall {
  calls += 1;
  return { callId: `c${calls}`, op, args, deadline: Date.now() + 20_000, cancelled: new AbortController().signal, connection: 1, minor };
}

/** Chrome's process as the runtime sees it, over fake Chromes: `goAway` ends the running one as a crash does, without the box asking. */
function box(profile = "/nowhere") {
  const chromes: FakeChrome[] = [];
  let running = false;
  let wentAway = false;
  // The next starts that fail once Chrome spawned, as one whose DevTools never answered: the process gave up on it, so it did not go away by itself.
  let failingStarts = 0;
  // Whether the running Chrome's renderers run in its sandbox, as the kernel reports them (rule 59).
  let sandboxed = true;
  const chromeProcess = {
    start: async () => {
      if (failingStarts > 0) {
        failingStarts -= 1;
        running = false;
        wentAway = false;
        throw new Error("Chrome didn't answer on its DevTools pipe");
      }
      const chrome = new FakeChrome();
      chromes.push(chrome);
      running = true;
      wentAway = false;
      return chrome as unknown as Cdp;
    },
    stop: async () => {
      running = false;
    },
    get running() {
      return running;
    },
    get wentAway() {
      return wentAway;
    },
    version: "150.0",
    sandboxed: async () => sandboxed,
  };
  const neko = { start: async () => undefined, stop: async () => undefined } as unknown as Neko;
  const runtime = new BoxRuntime({
    chrome: chromeProcess as unknown as ChromeProcess,
    neko,
    profile,
    start: "AAAAAAAAAAAAAAAAAAAAAA",
    reach: async () => ({ udp: null, tls: null }),
  });
  const goAway = (): void => {
    running = false;
    wentAway = true;
    chromes.at(-1)?.close();
  };
  const run = async (op: string, args: Record<string, unknown> = {}, minor?: number): Promise<{ text?: string; code?: string; detail?: string }> => {
    try {
      return { text: await runtime.run(call(op, args, minor)) };
    } catch (error) {
      const { code, detail } = error as { code?: string; detail?: string };
      return { ...(code === undefined ? {} : { code }), ...(detail === undefined ? {} : { detail }) };
    }
  };
  const failStarts = (count: number): void => {
    failingStarts = count;
  };
  const sandbox = (holds: boolean): void => {
    sandboxed = holds;
  };
  return { runtime, chromes, goAway, run, failStarts, sandbox };
}

describe("the windows of a Chrome that went away by itself", () => {
  it("are not_found with chrome_restarted from minor 48, a call naming no window too, and a new window takes the next number", async () => {
    const { runtime, chromes, goAway, run } = box();
    await runtime.start();
    expect(readBoxWindowOpened(String((await run("window_new")).text))).toEqual({ window: "w2", tab: "t2" });
    goAway();
    const gone = { code: "not_found", detail: CHROME_RESTARTED };
    expect(await run("observe", { window: "w2" })).toEqual(gone);
    expect(await run("click", { window: "w2", ref: "e1", role: "button", name: "Go" })).toEqual(gone);
    // The first window went with it: the first window of the Chrome started again is no task's.
    expect(await run("observe")).toEqual(gone);
    expect(await run("tabs_list")).toEqual(gone);
    // Nothing was started for them; the window the edge asks for next starts Chrome, named after every number the start has used.
    expect(chromes).toHaveLength(1);
    expect(readBoxWindowOpened(String((await run("window_new")).text))?.window).toBe("w4");
    expect(chromes).toHaveLength(2);
    expect((await run("observe", { window: "w4" })).text).toContain("URL: about:blank");
    // Still said once Chrome runs again, and for every call after: the windows don't come back.
    expect(await run("observe", { window: "w2" })).toEqual(gone);
    expect(await run("observe")).toEqual(gone);
  });

  it("are plain not_found on a connection below minor 48, which works on in the new Chrome's first window as rule 120 always said", async () => {
    const { runtime, goAway, run } = box();
    await runtime.start();
    await run("window_new");
    goAway();
    const older = CHROME_GONE_MINOR - 1;
    expect(await run("observe", { window: "w2" }, older)).toEqual({ code: "not_found" });
    expect((await run("observe", {}, older)).text).toContain("URL: about:blank");
  });

  it("say nothing of a window a call names that never was", async () => {
    const { runtime, run } = box();
    await runtime.start();
    expect(await run("observe", { window: "w9" })).toEqual({ code: "not_found" });
  });
});

describe("the logins of a Chrome that went away by itself", () => {
  // An archive of the box's format with one session cookie and one file of site storage, packed as a save packs it.
  function archive(): Buffer {
    const from = folder();
    writeFileSync(join(from, "cookies.json"), JSON.stringify([{ name: "sid", value: "v1", domain: "shop.example.com", path: "/", session: true }]));
    mkdirSync(join(from, "Default", "Local Storage"), { recursive: true });
    writeFileSync(join(from, "Default", "Local Storage", "kept"), "yes");
    const packed = spawnSync("tar", ["-cz", "-C", from, "cookies.json", "Default/Local Storage"]);
    expect(packed.status).toBe(0);
    return packed.stdout;
  }

  it("come back from the last load: the profile's site storage before Chrome starts again, the cookies once it runs", async () => {
    const profile = folder();
    const { runtime, chromes, goAway, run } = box(profile);
    await runtime.start();
    const bytes = archive();
    const loaded = await run("logins_load", { part: 1, parts: 1, size: bytes.length, format: LOGINS_FORMAT, data: encodeBase64url(bytes) });
    expect(loaded).toEqual({ text: JSON.stringify({ loaded: bytes.length }) });
    expect(chromes).toHaveLength(2);
    goAway();
    // The profile lost what Chrome wrote before it went (a write cut half way), and Chrome's memory its session cookie.
    rmSync(join(profile, "Default"), { recursive: true, force: true });
    await run("window_new");
    expect(chromes).toHaveLength(3);
    expect(readFileSync(join(profile, "Default", "Local Storage", "kept"), "utf8")).toBe("yes");
    const set = chromes[2]?.sentOf("Storage.setCookies") ?? [];
    expect(set).toHaveLength(1);
    expect(set[0]?.params).toEqual({ cookies: [{ name: "sid", value: "v1", domain: "shop.example.com", path: "/" }] });
  });

  it("still come back when the first start after Chrome went away failed: the next start that works is given them", async () => {
    const profile = folder();
    const { runtime, chromes, goAway, run, failStarts } = box(profile);
    await runtime.start();
    const bytes = archive();
    await run("logins_load", { part: 1, parts: 1, size: bytes.length, format: LOGINS_FORMAT, data: encodeBase64url(bytes) });
    goAway();
    failStarts(1);
    expect((await run("window_new")).text).toBeUndefined();
    expect(chromes).toHaveLength(2);
    await run("window_new");
    expect(chromes).toHaveLength(3);
    expect(chromes[2]?.sentOf("Storage.setCookies")).toHaveLength(1);
    // Owed once: a Chrome the box starts after that one, for a reason of its own, gets nothing more.
    chromes[2]?.close();
    await run("window_new");
    expect(chromes[3]?.sentOf("Storage.setCookies")).toEqual([]);
  });

  it("are not given to a Chrome started again whose sandbox doesn't hold, after a failed start too, and are not kept for a later one (rule 59)", async () => {
    const profile = folder();
    const { runtime, chromes, goAway, run, failStarts, sandbox } = box(profile);
    await runtime.start();
    const bytes = archive();
    await run("logins_load", { part: 1, parts: 1, size: bytes.length, format: LOGINS_FORMAT, data: encodeBase64url(bytes) });
    goAway();
    failStarts(1);
    expect((await run("window_new")).text).toBeUndefined();
    sandbox(false);
    // The start owed the logins runs without its sandbox: it is stopped before any cookie goes in, and the call goes on in one started without them.
    expect(readBoxWindowOpened(String((await run("window_new")).text))).not.toBeUndefined();
    expect(chromes).toHaveLength(4);
    expect(chromes.slice(2).flatMap((each) => each.sentOf("Storage.setCookies"))).toEqual([]);
    expect(() => readFileSync(join(profile, "Default", "Local Storage", "kept"))).toThrow();
    expect(JSON.parse(String((await run("health")).text))).toMatchObject({ logins: false });
    sandbox(true);
    goAway();
    await run("window_new");
    expect(chromes).toHaveLength(5);
    expect(chromes[4]?.sentOf("Storage.setCookies")).toEqual([]);
    expect(() => readFileSync(join(profile, "Default", "Local Storage", "kept"))).toThrow();
  });

  it("are not put back after a later load was refused for a Chrome without its sandbox, which wiped the profile (rule 59)", async () => {
    const profile = folder();
    const { runtime, chromes, goAway, run, sandbox } = box(profile);
    await runtime.start();
    const bytes = archive();
    const load = { part: 1, parts: 1, size: bytes.length, format: LOGINS_FORMAT, data: encodeBase64url(bytes) };
    expect(await run("logins_load", load)).toEqual({ text: JSON.stringify({ loaded: bytes.length }) });
    sandbox(false);
    expect(await run("logins_load", load)).toEqual({ code: "unsupported", detail: "unsandboxed" });
    sandbox(true);
    const before = chromes.length;
    goAway();
    await run("window_new");
    expect(chromes).toHaveLength(before + 1);
    expect(chromes.at(-1)?.sentOf("Storage.setCookies")).toEqual([]);
    expect(() => readFileSync(join(profile, "Default", "Local Storage", "kept"))).toThrow();
  });

  it("are not given to a Chrome the box started again for a load, nor to one when none were loaded or saved", async () => {
    const { runtime, chromes, goAway, run } = box(folder());
    await runtime.start();
    goAway();
    await run("window_new");
    expect(chromes).toHaveLength(2);
    expect(chromes[1]?.sentOf("Storage.setCookies")).toEqual([]);
  });
});

describe("Chrome's process", () => {
  // A launcher that answers the DevTools pipe as Chrome does at its start, and closes when asked to.
  function launcher(): { path: string; pid: () => number } {
    const dir = folder();
    const path = join(dir, "chrome-launch");
    const pidFile = join(dir, "pid");
    writeFileSync(
      path,
      [
        "#!/usr/bin/env node",
        'const fs = require("node:fs");',
        `fs.writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));`,
        'const net = require("node:net");',
        "const out = new net.Socket({ fd: 4, readable: false, writable: true });",
        'let buffered = "";',
        "const END = String.fromCharCode(0);",
        'new net.Socket({ fd: 3, readable: true, writable: false }).on("data", (chunk) => {',
        "  buffered += chunk.toString();",
        "  let end = buffered.indexOf(END);",
        "  while (end >= 0) {",
        "    const { id, method } = JSON.parse(buffered.slice(0, end));",
        "    buffered = buffered.slice(end + 1);",
        '    const result = method === "Browser.getVersion" ? { product: "HeadlessChrome/150.0" } : method === "Target.getTargets" ? { targetInfos: [{ type: "page" }] } : {};',
        "    out.write(JSON.stringify({ id, result }) + END);",
        '    if (method === "Browser.close") setTimeout(() => process.exit(0), 10);',
        "    end = buffered.indexOf(END);",
        "  }",
        "});",
        "setInterval(() => undefined, 1000);",
      ].join("\n"),
    );
    chmodSync(path, 0o755);
    return { path, pid: () => Number(readFileSync(pidFile, "utf8")) };
  }

  function chromeOf(logged: string[]): { chrome: ChromeProcess; pid: () => number } {
    const log: BrokerLog = (event, fields) => void logged.push(`${event} ${JSON.stringify(fields)}`);
    const { path, pid } = launcher();
    // biome-ignore lint/style/noProcessEnv: the launcher finds node on the test's own PATH.
    return { chrome: new ChromeProcess({ launcher: path, env: { PATH: process.env.PATH ?? "" }, logFile: undefined, log }), pid };
  }

  it("logs an exit nobody asked for with its code and signal alone, and says Chrome went away", async () => {
    const logged: string[] = [];
    const { chrome, pid } = chromeOf(logged);
    const cdp = await chrome.start();
    expect(chrome.wentAway).toBe(false);
    // The kernel's out-of-memory kill, as the box sees it.
    process.kill(pid(), "SIGKILL");
    await expect.poll(() => chrome.running).toBe(false);
    expect(chrome.wentAway).toBe(true);
    expect(logged).toEqual(['box.chrome {"exited":true,"code":-1,"signal":"SIGKILL"}']);
    cdp.close();
  });

  it("logs nothing for a stop the broker asked for, and a stopped Chrome did not go away", async () => {
    const logged: string[] = [];
    const { chrome } = chromeOf(logged);
    const cdp = await chrome.start();
    await chrome.stop(cdp);
    expect(chrome.running).toBe(false);
    expect(chrome.wentAway).toBe(false);
    expect(logged).toEqual([]);
  });
});
