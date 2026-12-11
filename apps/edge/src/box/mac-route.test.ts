// Which browser a task's commands go to, with the cloud box, the person's own Chrome and their bridges faked (the commands spec, rule 140): the
// cloud unless a command names their Chrome, both browsers in one task, a task asked to begin in their Chrome holding no cloud box, and the Chrome
// that loads and saves no logins archive. Their Chrome is chosen by the link they chose, the only one connected, or the name a command gives.
import type { BrowserAnswer, BrowserCall } from "@sylo/cli/context";
import { BOX_HOSTS, shownName } from "@sylo/loop/hosts";
import type { RunWork } from "@sylo/loop/runs";
import { readObservation } from "@sylo/protocol/box/observation";
import type { ListedHost } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { BrowserTasks, type BrowserTasksParts } from "./browser-tasks.ts";
import type { BoxHold, BoxStatus, Kept } from "./life.ts";
import type { LoginsVault } from "./logins.ts";
import {
  BrowserRoute,
  browserNotFound,
  CHROME_HOSTS,
  chromesOn,
  findBrowser,
  HOST_KEY,
  LAST_KEY,
  nameOfBrowser,
  onePerComputer,
  type PairedBrowser,
  pickChrome,
  readWhere,
  WHERE_KEY,
} from "./mac-route.ts";

const SIGNAL = { signal: new AbortController().signal };

function memoryKept(): Kept {
  const kept = new Map<string, unknown>();
  return { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value), delete: (key) => kept.delete(key) };
}

interface World {
  readonly route: BrowserRoute;
  readonly tasks: BrowserTasks;
  readonly cloudBox: BrowserTasksParts["box"];
  readonly kept: Kept;
  /** What the cloud box heard, and what each bridge was called with. */
  readonly cloudHeard: string[];
  readonly cloudCalls: string[];
  readonly chromeCalls: string[];
  /** The arguments of each call the person's browser took, in order. */
  readonly chromeArgs: unknown[];
  /** The arguments of each call the cloud box took, in order. */
  readonly cloudArgs: unknown[];
  readonly vault: string[];
  readonly lost: string[];
  chromeConnected: boolean;
  /** The browser links connected while the browser is. */
  links: string[];
  /** The names the person gave the paired browsers, by link (a link with none is named Chrome). */
  names: Record<string, string>;
  /** The Chrome links on the computer the person wrote from, by the run that started on it ("" for the message being answered), connected or not. */
  here: Record<string, string[]>;
  /** What the route logged. */
  readonly logged: Array<[string, Readonly<Record<string, unknown>> | undefined]>;
  /** Runs that named the browser they work in, by the name. */
  readonly on: Map<string, string>;
  /** Runs the person asked to work in their own Chrome. */
  readonly asks: Set<string>;
  /** Runs that something other than the person's own turn started: a routine, an email, any outside content. */
  readonly outside: Set<string>;
  cloudHeld: BoxHold | undefined;
  /** The browser-box minor the person's browser says it speaks: 7 and up has windows (browser-box spec, rule 120). */
  chromeMinor: number | undefined;
  /** What each browser answers `observe` and `open` with, when set. */
  readonly pages: { cloud?: string; chrome?: string; chromeRefusal?: string };
  /** While set, the person's Chrome answers a `window_new` only once it settles. */
  chromeWindowWait: Promise<void> | undefined;
  /** While set, the person's Chrome answers an `observe` only once it settles, or the call is stopped. */
  chromeObserveWait: Promise<void> | undefined;
  /** The minor the Chrome's session record kept from its last hello, which the route reads while the bridge has not spoken to it since the object woke. */
  recordedMinor: number | undefined;
  /** How many times the bridge was asked to connect to learn what the Chrome speaks. */
  readied: number;
}

function world(kept: Kept = memoryKept(), more: Partial<BrowserTasksParts> = {}): World {
  const cloudHeard: string[] = [];
  const cloudCalls: string[] = [];
  const chromeCalls: string[] = [];
  const chromeArgs: unknown[] = [];
  const cloudArgs: unknown[] = [];
  const vault: string[] = [];
  const w: World = {
    route: undefined as unknown as BrowserRoute,
    tasks: undefined as unknown as BrowserTasks,
    cloudBox: undefined as unknown as BrowserTasksParts["box"],
    kept,
    cloudHeard,
    cloudCalls,
    chromeCalls,
    chromeArgs,
    cloudArgs,
    vault,
    lost: [],
    outside: new Set(),
    chromeConnected: false,
    links: ["mine"],
    names: {},
    here: {},
    logged: [],
    on: new Map(),
    asks: new Set(),
    cloudHeld: undefined,
    chromeMinor: 0,
    pages: {},
    chromeWindowWait: undefined,
    chromeObserveWait: undefined,
    recordedMinor: undefined,
    readied: 0,
  };
  let nextWindow = 2;
  const cloudStatus = (): BoxStatus =>
    w.cloudHeld === undefined ? { state: "none" } : { state: "running", platform: "container", held: w.cloudHeld, startedAt: 0, image: "sha256:dddd" };
  const answer = (call: BrowserCall, chrome: boolean): BrowserAnswer => {
    if (chrome && call.op === "open" && w.pages.chromeRefusal !== undefined) {
      return { outcome: "refused", code: "person_active", detail: w.pages.chromeRefusal };
    }
    const page = chrome ? w.pages.chrome : w.pages.cloud;
    if (page !== undefined && (call.op === "observe" || call.op === "open")) {
      return { outcome: "done", text: page };
    }
    if (call.op === "logins_save") {
      return { outcome: "done", text: JSON.stringify({ snapshot: "s1", size: 3, parts: 1, format: "chrome-logins-1" }) };
    }
    if (call.op === "window_new") {
      return { outcome: "done", text: JSON.stringify({ window: `w${nextWindow++}`, tab: "t9" }) };
    }
    if (call.op === "window_close") {
      return { outcome: "done", text: JSON.stringify({ window: call.args.window, closed: true }) };
    }
    return { outcome: "done", text: `Did ${call.op}.` };
  };
  const bridgeOf = (calls: string[], argsSeen?: unknown[]) => ({
    browser: () => ({
      call: async (request: BrowserCall, options?: { readonly signal: AbortSignal }) => {
        calls.push(request.op);
        argsSeen?.push(request.args);
        if (calls === chromeCalls && request.op === "window_new") {
          await w.chromeWindowWait;
        }
        const held = w.chromeObserveWait;
        if (calls === chromeCalls && request.op === "observe" && held !== undefined) {
          const signal = options?.signal;
          await new Promise<void>((resolve, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
            void held.then(resolve);
          });
        }
        return answer(request, calls === chromeCalls);
      },
    }),
    ended: () => undefined,
    keysHeld: () => true,
    ready: async () => {
      if (calls === chromeCalls) {
        w.readied += 1;
      }
      return undefined;
    },
    get minor(): number | undefined {
      return calls === chromeCalls ? w.chromeMinor : 0;
    },
    slots: calls === chromeCalls ? 1 : 2,
  });
  const cloudBox = {
    taskStarted: async () => {
      cloudHeard.push("taskStarted");
      w.cloudHeld = "task";
      return cloudStatus();
    },
    taskResumed: async () => {
      cloudHeard.push("taskResumed");
      w.cloudHeld = "task";
      return cloudStatus();
    },
    taskWaiting: async () => void cloudHeard.push("taskWaiting"),
    taskLeft: async () => undefined,
    taskEnded: async () => {
      cloudHeard.push("taskEnded");
      w.cloudHeld = "idle";
    },
    endpoint: () =>
      w.cloudHeld === undefined
        ? undefined
        : { start: "cloud-start", secret: "k", port: 1, fetch: () => Promise.reject(new Error("no")), upgrade: () => Promise.reject(new Error("no")) },
    status: async () => cloudStatus(),
    stop: async () => {
      cloudHeard.push("stop");
      return { state: "none" } as const;
    },
  };
  const cloudBridge = bridgeOf(cloudCalls, cloudArgs);
  const chromeBridge = bridgeOf(chromeCalls, chromeArgs);
  const route = new BrowserRoute({
    kept,
    cloud: { bridge: cloudBridge },
    chrome: {
      side: {
        connected: (host) => w.chromeConnected && host !== undefined && w.links.includes(host),
        connectedHosts: () => (w.chromeConnected ? w.links : []),
        endpoint: (host) => (w.chromeConnected && host !== undefined && w.links.includes(host) ? { start: "chrome-start" } : undefined),
        minor: () => w.recordedMinor,
      },
      bridge: chromeBridge,
      named: (name) =>
        findBrowser(
          w.links.map((hostId) => ({ hostId, name: w.names[hostId] ?? "Chrome", online: w.chromeConnected })),
          name,
        ),
      here: (runId) => w.here[runId ?? ""] ?? [],
    },
    log: (event, fields) => void w.logged.push([event, fields]),
  });
  const vaultOf: LoginsVault = {
    load: async () => {
      vault.push("load");
      return { outcome: "none" };
    },
    save: async () => {
      vault.push("save");
      return true;
    },
  };
  const tasks = new BrowserTasks({
    box: cloudBox,
    bridge: route.bridge,
    route: route.box,
    vault: () => vaultOf,
    personsOwn: (runId) => !w.outside.has(runId),
    startedByPerson: (runId) => !w.outside.has(runId),
    prefersChrome: (runId) => w.asks.has(runId),
    chromeOn: (runId) => w.on.get(runId),
    pairedBrowsers: () => w.links.map((hostId) => ({ hostId, name: w.names[hostId] ?? "Chrome", online: w.chromeConnected })),
    kept,
    boxGone: (why) => void w.lost.push(why),
    log: () => undefined,
    now: () => 1000,
    failed: (error) => {
      throw error;
    },
    ...more,
  });
  return Object.assign(w, { route, tasks, cloudBox });
}

function browserOf(w: World, runId = "run-1") {
  const run: RunWork = {
    runId,
    waitForHost: async () => undefined,
    asking: () => undefined,
    browser: {
      site: () => undefined,
      worked: () => undefined,
      looked: () => undefined,
      did: () => undefined,
      acted: () => undefined,
      handOver: () => undefined,
      held: () => false,
      asked: () => "Book a table at Lume (lume.example.com) for Thursday.",
      said: () => ({ words: [], exchanges: [] }),
      inChrome: () => undefined,
      wentOn: () => undefined,
      chromeMissed: () => undefined,
      mayLeaveChrome: () => true,
      reserveCloud: () => true,
      releaseCloud: () => undefined,
      cloudPlace: () => Promise.resolve(),
    },
  };
  return w.tasks.browser({ run, hosts: { id: runId, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined } });
}

async function settled(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

const open = (url: string, into?: string): BrowserCall => ({ op: "open", args: { url }, ...(into === undefined ? {} : { in: into }) });
const OBSERVE: BrowserCall = { op: "observe", args: {} };

describe("where a task's commands go", () => {
  it("go to the cloud box by default, with the person's browser connected or not", async () => {
    const w = world();
    expect(w.route.where()).toBe("cloud");
    w.chromeConnected = true;
    w.tasks.runs().launched("run-1", true);
    await browserOf(w).call(OBSERVE, SIGNAL);
    expect(w.cloudHeard).toEqual(["taskStarted"]);
    expect(w.cloudCalls).toContain("observe");
    expect(w.chromeCalls).toEqual([]);
    expect(w.route.onChrome()).toBe(false);
  });

  it("go to their Chrome for a task asked to begin there, which starts, holds and parks no cloud box", async () => {
    const w = world();
    w.chromeConnected = true;
    w.asks.add("run-1");
    const runs = w.tasks.runs();
    runs.launched("run-1", true);
    expect(await browserOf(w).call(OBSERVE, SIGNAL)).toMatchObject({ outcome: "done" });
    expect(w.chromeCalls).toContain("observe");
    expect(w.cloudCalls).toEqual([]);
    expect(w.route.onChrome()).toBe(true);
    runs.waiting("run-1", false);
    runs.ended("run-1", false, false);
    await settled();
    expect(w.cloudHeard).toEqual([]);
    expect(w.route.onChrome()).toBe(false);
  });

  it("follow the browser a command opened a page in, one command at a time, and hold the cloud box from the first command that goes there", async () => {
    const w = world();
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.tasks.runs().launched("run-1", true);
    const browser = browserOf(w);
    await browser.call(open("https://www.lume.example.com/", "chrome"), SIGNAL);
    await browser.call(OBSERVE, SIGNAL);
    expect(w.cloudHeard).toEqual([]);
    await browser.call(open("https://www.lume.example.com/menu", "cloud"), SIGNAL);
    await browser.call(OBSERVE, SIGNAL);
    expect(w.cloudHeard).toEqual(["taskStarted"]);
    expect(w.chromeCalls.filter((op) => !op.startsWith("window"))).toEqual(["open", "observe"]);
    expect(w.cloudCalls.filter((op) => !op.startsWith("window"))).toEqual(["open", "observe"]);
    expect(w.route.box.whereOf("run-1")).toBe("cloud");
    await browser.call(open("https://www.lume.example.com/orders", "chrome"), SIGNAL);
    expect(w.route.box.whereOf("run-1")).toBe("chrome");
  });

  it("let a task in the cloud box and a task in their Chrome work at once, each in its own browser", async () => {
    const w = world();
    w.chromeConnected = true;
    w.asks.add("run-chrome");
    const runs = w.tasks.runs();
    runs.launched("run-cloud", true);
    runs.launched("run-chrome", true);
    await browserOf(w, "run-cloud").call(OBSERVE, SIGNAL);
    await browserOf(w, "run-chrome").call(OBSERVE, SIGNAL);
    expect(w.cloudCalls.filter((op) => op === "observe")).toHaveLength(1);
    expect(w.chromeCalls.filter((op) => op === "observe")).toHaveLength(1);
    expect(w.route.box.chromeRuns()).toEqual(["run-chrome"]);
    runs.ended("run-cloud", false, true);
    await settled();
    expect(w.cloudHeard.filter((heard) => heard === "taskEnded")).toHaveLength(1);
    expect(w.route.onChrome()).toBe(true);
  });

  it("go on in the cloud box once the person cancels Chrome's bar, with nothing asked, and never to that Chrome again for the task", async () => {
    const w = world();
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.tasks.runs().launched("run-1", true);
    const browser = browserOf(w);
    await browser.call(open("https://www.lume.example.com/", "chrome"), SIGNAL);
    expect(w.route.box.whereOf("run-1")).toBe("chrome");
    // Chrome's bar is closed: the extension tells the edge, which stops the task's use of that Chrome.
    w.tasks.declined(await w.route.declined("mine"));
    const before = w.chromeCalls.length;
    // The next command goes to the cloud box, which it starts; nothing reaches the Chrome, which is still connected and still the one chosen.
    expect(await browser.call(OBSERVE, SIGNAL)).toMatchObject({ outcome: "done" });
    expect(w.route.box.whereOf("run-1")).toBe("cloud");
    expect(w.cloudCalls).toContain("observe");
    expect(w.cloudHeard).toHaveLength(1);
    // Their Chrome is refused to the task from now on, whatever names it, and nothing was sent there.
    const refused = await browser.call(open("https://www.lume.example.com/menu", "chrome"), SIGNAL).catch((error: unknown) => error);
    expect(refused).toMatchObject({ error: { code: "not_allowed" } });
    // The words only say what Chrome did: a closed bar looks the same whether a hand or Chrome closed it, and its one button is Cancel.
    const { message, hint } = (refused as { error: { message: string; hint: string } }).error;
    const words = `${message} ${hint}`;
    expect(words).not.toMatch(/allow/i);
    expect(words).not.toMatch(/\bthey (stopped|pressed)\b/i);
    expect(words).not.toMatch(/stopped this task/i);
    expect(words).toContain("bar was closed");
    expect(await w.route.box.chooseChrome("run-1")).toBe("declined");
    expect(w.chromeCalls).toHaveLength(before);
    expect(w.route.box.whereOf("run-1")).toBe("cloud");
    // Another task the person asks for in their Chrome still goes there.
    w.asks.add("run-2");
    w.tasks.runs().launched("run-2", true);
    await browserOf(w, "run-2").call(OBSERVE, SIGNAL);
    expect(w.chromeCalls).toHaveLength(before + 1);
  });

  it("send nothing more to their Chrome for a call already on its way when the person cancels, and take the task to the cloud box at its next", async () => {
    const w = world();
    w.chromeMinor = 7;
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.asks.add("run-2");
    const runs = w.tasks.runs();
    runs.launched("run-1", true);
    runs.launched("run-2", true);
    await browserOf(w, "run-1").call(OBSERVE, SIGNAL);
    // run-2's first call is having its window made in their Chrome when the person presses Cancel on the bar.
    let windowMade = (): void => undefined;
    w.chromeWindowWait = new Promise((resolve) => {
      windowMade = resolve;
    });
    const browser = browserOf(w, "run-2");
    const onItsWay = browser.call(OBSERVE, SIGNAL);
    await settled();
    expect(w.chromeCalls.at(-1)).toBe("window_new");
    w.tasks.declined(await w.route.declined("mine"));
    const before = w.chromeCalls.length;
    windowMade();
    await expect(onItsWay).rejects.toMatchObject({ error: { code: "not_allowed" } });
    expect(w.chromeCalls).toHaveLength(before);
    // Its next call goes on in the cloud box, and nothing reaches their Chrome.
    expect(await browser.call(OBSERVE, SIGNAL)).toMatchObject({ outcome: "done" });
    expect(w.route.box.whereOf("run-2")).toBe("cloud");
    expect(w.cloudCalls).toContain("observe");
    expect(w.chromeCalls).toHaveLength(before);
  });

  it("stop the task's call running in their Chrome, and any waiting in the line there, before the edge says the Cancel was handled", async () => {
    const w = world();
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.tasks.runs().launched("run-1", true);
    const browser = browserOf(w);
    await browser.call(OBSERVE, SIGNAL);
    let answered = (): void => undefined;
    w.chromeObserveWait = new Promise((resolve) => {
      answered = resolve;
    });
    const running = browser.call(OBSERVE, SIGNAL);
    await settled();
    const before = w.chromeCalls.length;
    w.tasks.declined(await w.route.declined("mine"));
    // Its signal stops it at once, as it stops a call still waiting in the line (Hosts drops one whose signal has stopped), in the declined words.
    await expect(running).rejects.toMatchObject({ error: { code: "not_allowed" } });
    answered();
    await settled();
    expect(w.chromeCalls).toHaveLength(before);
  });

  it("end the task's open sign-in and pay requests when the person cancels, so no answer to one goes to either browser", async () => {
    const taken: string[] = [];
    const w = world(memoryKept(), {
      signins: () =>
        ({ taken: (runId: string) => void taken.push(`signin ${runId}`), offer: async () => false }) as unknown as ReturnType<
          NonNullable<BrowserTasksParts["signins"]>
        >,
      payments: () => ({ taken: (runId: string) => void taken.push(`pay ${runId}`) }) as unknown as ReturnType<NonNullable<BrowserTasksParts["payments"]>>,
    });
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.tasks.runs().launched("run-1", true);
    const browser = browserOf(w);
    await browser.call(OBSERVE, SIGNAL);
    expect(w.tasks.requestedIn("run-1")).toBe("chrome");
    w.tasks.declined(await w.route.declined("mine"));
    expect(taken).toEqual(["signin run-1", "pay run-1"]);
    const before = w.chromeCalls.length;
    // An answer to a request made there before the Cancel goes nowhere near it.
    expect(await w.tasks.ownCall("signin", "fill_offer", { run: "run-1" }, "run-1", "chrome")).toEqual({ outcome: "lost" });
    expect(await w.tasks.ownCall("signin", "fill_offer", { run: "run-1" }, "run-1")).toEqual({ outcome: "lost" });
    // A request made after it takes the task to the cloud box first, so what answers it goes there.
    expect(await browser.signIn?.(OBSERVE)).toBe(false);
    expect(w.route.box.whereOf("run-1")).toBe("cloud");
    expect(w.tasks.requestedIn("run-1")).toBe("cloud");
    expect(w.chromeCalls).toHaveLength(before);
  });

  it("refuse a ref from their Chrome's page once the person cancels, so a click never lands on the cloud page's element of the same label", async () => {
    const w = world();
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.tasks.runs().launched("run-1", true);
    const browser = browserOf(w);
    await browser.call(OBSERVE, SIGNAL);
    w.tasks.declined(await w.route.declined("mine"));
    const chromeBefore = w.chromeCalls.length;
    // The click was planned on their Chrome's page: nothing is pressed in either browser, and the task is told to look again.
    await expect(browser.call({ op: "click", args: { ref: "e3", role: "button", name: "Book" } }, SIGNAL)).rejects.toMatchObject({
      error: { code: "page_changed" },
    });
    expect(w.cloudCalls).not.toContain("click");
    expect(w.chromeCalls).toHaveLength(chromeBefore);
    expect(w.route.box.whereOf("run-1")).toBe("cloud");
    // Its look goes to the cloud box, and a ref from that look is used there.
    expect(await browser.call(OBSERVE, SIGNAL)).toMatchObject({ outcome: "done" });
    expect(await browser.call({ op: "click", args: { ref: "e3", role: "button", name: "Book" } }, SIGNAL)).toMatchObject({ outcome: "done" });
    expect(w.cloudCalls).toContain("click");
    expect(w.chromeCalls).toHaveLength(chromeBefore);
  });

  it("send no upload to their Chrome once the person cancels", async () => {
    const w = world();
    w.chromeMinor = 99;
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.tasks.runs().launched("run-1", true);
    const browser = browserOf(w);
    await browser.call(OBSERVE, SIGNAL);
    w.tasks.declined(await w.route.declined("mine"));
    const chromeBefore = w.chromeCalls.length;
    const field = { ref: "e5", role: "textbox", name: "Photo" };
    const file = [async () => ({ name: "a.txt", bytes: new Uint8Array([1, 2, 3]) })];
    // The upload takes the task to the cloud box, where the field from their Chrome's page names nothing: it is refused, and sent nowhere.
    await expect(browser.upload?.(field, file)).rejects.toMatchObject({ error: { code: "page_changed" } });
    expect(w.route.box.whereOf("run-1")).toBe("cloud");
    expect(w.chromeCalls).toHaveLength(chromeBefore);
    expect(w.cloudCalls).not.toContain("upload");
    // Moved already, its next upload goes on in the cloud box, and nothing reaches their Chrome.
    await browser.upload?.(field, file).catch(() => undefined);
    expect(w.chromeCalls).toHaveLength(chromeBefore);
  });

  it("refuse a fill or checkout of a field from their Chrome's page once the person cancels", async () => {
    for (const ask of ["fill", "checkout"] as const) {
      const w = world();
      w.chromeConnected = true;
      w.asks.add("run-1");
      w.tasks.runs().launched("run-1", true);
      const browser = browserOf(w);
      await browser.call(OBSERVE, SIGNAL);
      w.tasks.declined(await w.route.declined("mine"));
      const chromeBefore = w.chromeCalls.length;
      await expect(browser[ask]?.({ ref: "e5", role: "textbox", name: "Card" })).rejects.toMatchObject({ error: { code: "page_changed" } });
      expect(w.route.box.whereOf("run-1")).toBe("cloud");
      expect(w.chromeCalls).toHaveLength(chromeBefore);
    }
  });

  it("stop no task when another browser link than the one it works in is declined", async () => {
    const w = world();
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.tasks.runs().launched("run-1", true);
    await browserOf(w).call(OBSERVE, SIGNAL);
    expect(await w.route.declined("other")).toEqual([]);
    expect(w.route.box.whereOf("run-1")).toBe("chrome");
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
  });

  it("fail a command that names their Chrome when none is connected, and leave the task in the cloud box where it was; with two connected it never asks", async () => {
    const w = world();
    w.tasks.runs().launched("run-1", true);
    const browser = browserOf(w);
    await expect(browser.call(open("https://www.lume.example.com/", "chrome"), SIGNAL)).rejects.toMatchObject({ error: { code: "not_connected" } });
    expect(w.chromeCalls).toEqual([]);
    expect(w.route.box.whereOf("run-1")).toBe("cloud");
    expect(await browser.call(OBSERVE, SIGNAL)).toMatchObject({ outcome: "done" });
    w.chromeConnected = true;
    w.links = ["one", "two"];
    // Two connected and none chosen: the most recently connected, no refusal.
    await expect(browser.call(open("https://www.lume.example.com/", "chrome"), SIGNAL)).resolves.toMatchObject({ outcome: "done" });
    expect(w.route.box.hostFor("run-1")).toBe("one");
  });

  it("keep which tasks are in their Chrome across a restart of the object, forget each once it ends, and never forget a live task for a new one", async () => {
    const kept = memoryKept();
    const w = world(kept);
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.tasks.runs().launched("run-1", true);
    await browserOf(w).call(OBSERVE, SIGNAL);
    const restarted = world(kept);
    expect(restarted.route.box.whereOf("run-1")).toBe("chrome");
    expect(restarted.route.box.hostFor("run-1")).toBe("mine");
    expect(restarted.route.box.whereOf("run-2")).toBe("cloud");
    w.tasks.runs().ended("run-1", false, false);
    await settled();
    expect(world(kept).route.box.chromeRuns()).toEqual([]);
    for (let each = 0; each < 80; each++) {
      w.route.box.go(`run-${each}`, "chrome");
    }
    // Past the limit the oldest are let go of, never the newest.
    expect(w.route.box.chromeRuns()).toHaveLength(64);
    expect(w.route.box.chromeRuns().at(-1)).toBe("run-79");
  });

  it("load no logins archive into their Chrome and save none from it, and say the cloud box's slots", async () => {
    const w = world();
    w.chromeConnected = true;
    w.asks.add("run-1");
    const runs = w.tasks.runs();
    runs.launched("run-1", true);
    expect(w.route.slots).toBe(2);
    await browserOf(w).call(OBSERVE, SIGNAL);
    runs.ended("run-1", false, false);
    await settled();
    expect(w.vault).toEqual([]);
    expect(w.chromeCalls.filter((op) => op.startsWith("logins"))).toEqual([]);
    // The cloud's own hooks still reach the cloud box, whatever the tasks work in.
    w.cloudHeld = "idle";
    await w.tasks
      .hooks()
      .beforeStop(
        { start: "cloud-start", secret: "k", port: 1, fetch: () => Promise.reject(new Error("no")), upgrade: () => Promise.reject(new Error("no")) },
        "tail",
      );
    expect(w.chromeCalls.filter((op) => op.startsWith("logins"))).toEqual([]);
  });

  it("let a task in the cloud box carry on when their Chrome's connection goes, and fail the tasks that were in it", async () => {
    const w = world();
    w.chromeConnected = true;
    w.asks.add("run-chrome");
    const runs = w.tasks.runs();
    runs.launched("run-cloud", true);
    runs.launched("run-chrome", true);
    await browserOf(w, "run-chrome").call(OBSERVE, SIGNAL);
    w.chromeConnected = false;
    w.route.chromeLost();
    w.tasks.chromeGone();
    expect(await browserOf(w, "run-cloud").call(OBSERVE, SIGNAL)).toMatchObject({ outcome: "done" });
    await expect(browserOf(w, "run-chrome").call(open("https://www.lume.example.com/", "chrome"), SIGNAL)).rejects.toMatchObject({
      error: { code: "not_connected" },
    });
  });
});

describe("the setting", () => {
  it("is kept as one word, defaults to the cloud, and reads from a dev body only as cloud or chrome", () => {
    const w = world();
    expect(w.kept.get(WHERE_KEY)).toBeUndefined();
    w.route.setWhere("chrome", "mine");
    expect(w.kept.get(WHERE_KEY)).toBe("chrome");
    expect(w.route.where()).toBe("chrome");
    w.kept.put(WHERE_KEY, "elsewhere");
    expect(w.route.where()).toBe("cloud");
    expect(readWhere('{"where":"chrome"}')).toBe("chrome");
    expect(readWhere('{"where":"cloud"}')).toBe("cloud");
    expect(readWhere('{"where":"mac"}')).toBeUndefined();
    expect(readWhere("nonsense")).toBeUndefined();
    expect(readWhere("{}")).toBeUndefined();
  });
});

describe("which of their browsers a command goes to", () => {
  const two = (): World => {
    const w = world();
    w.chromeConnected = true;
    w.links = ["work", "home"];
    w.names = { work: "Work laptop", home: "Home Mac" };
    return w;
  };

  it("is the link they chose and no other, though another is connected and newer", async () => {
    const w = world();
    w.chromeConnected = true;
    w.links = ["mine", "newer"];
    w.route.setWhere("chrome", "mine");
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("mine");
    // The task's own link is offline: none, never another. A fresh task passes the offline choice over and takes the one that is connected.
    w.links = ["newer"];
    expect(await w.route.box.chooseChrome("run-1")).toBe("none");
    expect(await w.route.box.chooseChrome("run-2")).toBeUndefined();
    expect(w.route.box.hostFor("run-2")).toBe("newer");
  });

  it("is the only one connected when none was chosen, for that task, without choosing it for the person", async () => {
    const w = world();
    w.chromeConnected = true;
    w.links = ["first"];
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("first");
    expect(w.route.host()).toBeUndefined();
    expect(w.kept.get(HOST_KEY)).toBeUndefined();
  });

  it("never asks which: with several connected and none chosen it takes the most recently connected, and none only when none is", async () => {
    const w = two();
    expect(w.route.box.chromeLink()).toBeUndefined();
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("work");
    expect(w.logged.at(-1)).toEqual(["box.link", { result: "picked", by: "newest" }]);
    w.chromeConnected = false;
    w.links = [];
    expect(await w.route.box.chooseChrome("run-2")).toBe("none");
  });

  it("takes the connected Chrome a task used last over a newer one, and the one another task works in before both", async () => {
    const w = two();
    expect(await w.route.box.chooseChrome("run-1", "Home Mac")).toBeUndefined();
    // run-1 is live in "home": a task that names none goes where the line already serves, not to the newer "work".
    expect(await w.route.box.chooseChrome("run-2")).toBeUndefined();
    expect(w.route.box.hostFor("run-2")).toBe("home");
    expect(w.logged.at(-1)).toEqual(["box.link", { result: "picked", by: "used" }]);
    // Both tasks are over: the Chrome last used is remembered, kept across a restart of the object.
    w.route.box.released("run-1");
    w.route.box.released("run-2");
    expect(w.kept.get(LAST_KEY)).toBe("home");
    expect(await w.route.box.chooseChrome("run-3")).toBeUndefined();
    expect(w.route.box.hostFor("run-3")).toBe("home");
    // Offline, it is passed over for the one connected.
    w.links = ["work"];
    expect(await w.route.box.chooseChrome("run-4")).toBeUndefined();
    expect(w.route.box.hostFor("run-4")).toBe("work");
  });

  it("names why a task's call finds no Chrome of its own: not connected, or the line serving another of theirs", async () => {
    const w = two();
    expect(w.route.box.chromeGap("run-1")).toBe("none");
    expect(await w.route.box.chooseChrome("run-1", "Work laptop")).toBeUndefined();
    expect(await w.route.box.chooseChrome("run-2", "Work laptop")).toBeUndefined();
    w.route.box.go("run-1", "chrome");
    // Its browser stands: the line may serve another (here it serves this one, so a gap reads as another's).
    expect(w.route.box.chromeGap("run-1")).toBe("other_browser");
    // Its browser went: not connected, whatever else stands.
    w.links = ["home"];
    expect(w.route.box.chromeGap("run-1")).toBe("none");
    w.chromeConnected = false;
    expect(w.route.box.chromeGap("run-3")).toBe("none");
  });

  it("is the one a command names, though another is chosen, for that task alone", async () => {
    const w = two();
    w.route.setWhere("chrome", "home");
    expect(w.route.box.chromeLink("Work laptop")).toBeUndefined();
    expect(w.route.host()).toBe("home");
    expect(await w.route.box.chooseChrome("run-1", "Work laptop")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("work");
    expect(w.route.host()).toBe("home");
    expect(w.kept.get(HOST_KEY)).toBe("home");
  });

  it("is refused when the name fits none, fits two, or names one that is not connected, and changes no choice then", async () => {
    const w = two();
    w.route.setWhere("chrome", "home");
    w.links = ["home"];
    expect(await w.route.box.chooseChrome("run-1", "Work laptop")).toBe("unknown");
    w.links = ["home", "other"];
    w.names = { home: "Home Mac", other: "Home Mac" };
    expect(await w.route.box.chooseChrome("run-1", "Home Mac")).toBe("ambiguous");
    w.links = ["home"];
    w.names = { home: "Home Mac" };
    w.chromeConnected = false;
    expect(await w.route.box.chooseChrome("run-1", "Home Mac")).toBe("none");
    expect(w.route.host()).toBe("home");
  });

  it("is the next link after the chosen one's grant is over: pair, end, pair again", async () => {
    const w = world();
    w.chromeConnected = true;
    w.links = ["first"];
    w.route.setWhere("chrome", "first");
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    w.links = [];
    w.chromeConnected = false;
    expect(w.route.linkOver("first")).toBe(true);
    expect(w.route.host()).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBeUndefined();
    w.chromeConnected = true;
    w.links = ["second"];
    expect(await w.route.box.chooseChrome("run-2")).toBeUndefined();
    expect(w.route.box.hostFor("run-2")).toBe("second");
  });

  it("leaves the choice alone when another link ends, and never uses a link nobody chose while the chosen one is connected (an offline choice passes)", async () => {
    const w = world();
    w.chromeConnected = true;
    w.links = ["one", "two"];
    w.route.setWhere("chrome", "one");
    expect(w.route.linkOver("two")).toBe(false);
    w.links = ["one", "three"];
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.host()).toBe("one");
    // The chosen one is offline now: a fresh task goes to the one connected, the person's choice stays.
    w.links = ["three"];
    expect(await w.route.box.chooseChrome("run-2")).toBeUndefined();
    expect(w.route.box.hostFor("run-2")).toBe("three");
    expect(w.route.host()).toBe("one");
  });

  it("is lost only when the chosen link loses its last connection: another link going, or the chosen one's with another of it standing, is not", () => {
    const w = world();
    w.route.setWhere("chrome", "mine");
    expect(w.route.losesBrowser("someone-elses", false)).toBe(false);
    expect(w.route.losesBrowser("mine", true)).toBe(false);
    expect(w.route.losesBrowser("mine", false)).toBe(true);
    expect(world().route.losesBrowser("mine", false)).toBe(false);
  });

  it("is lost too when the link is one a task chose for itself", async () => {
    const w = two();
    expect(await w.route.box.chooseChrome("run-1", "Work laptop")).toBeUndefined();
    expect(w.route.losesBrowser("work", false)).toBe(true);
    expect(w.route.losesBrowser("home", false)).toBe(false);
  });

  it("sends a command that names a browser to it, and the next command of that task after it", async () => {
    const w = two();
    w.tasks.runs().launched("run-1", true);
    const browser = browserOf(w);
    await browser.call(open("https://www.lume.example.com/", "Work laptop"), SIGNAL);
    expect(w.route.hostOf("run-1")).toBe("work");
    await browser.call(OBSERVE, SIGNAL);
    expect(w.chromeCalls.filter((op) => op === "observe")).toHaveLength(1);
    await expect(browser.call(open("https://www.lume.example.com/", "Nobody's laptop"), SIGNAL)).rejects.toMatchObject({ error: { code: "not_found" } });
  });
});

describe("the Chrome on the computer the person is writing from", () => {
  const two = (): World => {
    const w = world();
    w.chromeConnected = true;
    w.links = ["bison", "macbook"];
    w.names = { bison: "Bison Chrome", macbook: "MacBook Chrome" };
    return w;
  };

  it("goes to the Chrome on the computer the person wrote from, though another is connected and saved in Settings", async () => {
    const w = two();
    w.route.setWhere("chrome", "macbook");
    w.here["run-1"] = ["bison"];
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("bison");
    expect(w.logged.at(-1)).toEqual(["box.link", { result: "picked", by: "here" }]);
    // With none saved and two connected it is no question either.
    const none = two();
    none.here["run-2"] = ["macbook"];
    expect(await none.route.box.chooseChrome("run-2")).toBeUndefined();
    expect(none.route.box.hostFor("run-2")).toBe("macbook");
    expect(JSON.stringify(none.logged)).not.toContain("macbook");
  });

  it("goes to the only connected Chrome when the one saved in Settings is offline", async () => {
    const w = world();
    w.chromeConnected = true;
    w.links = ["bison"];
    w.route.setWhere("chrome", "macbook");
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("bison");
    expect(w.logged.at(-1)).toEqual(["box.link", { result: "picked", by: "only" }]);
    // Two connected with the saved one offline: the choice is passed over for the most recently connected, no question.
    w.route.box.released("run-1");
    w.kept.delete(LAST_KEY);
    w.links = ["other", "bison"];
    expect(await w.route.box.chooseChrome("run-2")).toBeUndefined();
    expect(w.route.box.hostFor("run-2")).toBe("other");
  });

  it("is never another computer's Chrome while the writing computer's Chrome is linked but offline", async () => {
    const w = two();
    w.links = ["macbook"];
    w.here["run-1"] = ["bison"];
    expect(await w.route.box.chooseChrome("run-1")).toBe("none");
    expect(w.route.box.chromeLink(undefined, "run-1")).toBe("none");
    expect(w.route.box.prospect("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBeUndefined();
    w.route.setWhere("chrome", "macbook");
    expect(await w.route.box.chooseChrome("run-1")).toBe("none");
  });

  it("E8: two Chromes connected, none named, none on the writing computer, none saved: the recent one is chosen, no refusal", async () => {
    const w = two();
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("bison");
    expect(w.logged.at(-1)).toEqual(["box.link", { result: "picked", by: "newest" }]);
    w.here["run-2"] = [];
    expect(await w.route.box.chooseChrome("run-2")).toBeUndefined();
    expect(w.route.box.chromeLink(undefined, "run-2")).toBeUndefined();
  });

  it("takes the recent one between two Chromes on the writing computer unless Settings chose one of them", async () => {
    const w = world();
    w.chromeConnected = true;
    w.links = ["elsewhere", "personal", "work"];
    w.here["run-1"] = ["work", "personal"];
    // (the writing computer's own, ordered by connection: "personal" came later than "work" in the list's order)
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("personal");
    w.route.box.released("run-1");
    w.route.setWhere("chrome", "elsewhere");
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("personal");
    w.route.box.released("run-1");
    w.route.setWhere("chrome", "work");
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("work");
  });

  it("keeps a task's own Chrome: offline is none, never another connected one", async () => {
    const w = two();
    w.here["run-1"] = ["bison"];
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    w.links = ["macbook"];
    expect(await w.route.box.chooseChrome("run-1")).toBe("none");
    expect(w.route.box.chromeGap("run-1")).toBe("none");
    // Even when the writing computer changed meanwhile.
    w.here["run-1"] = ["macbook"];
    expect(await w.route.box.chooseChrome("run-1")).toBe("none");
    expect(w.route.box.hostFor("run-1")).toBe("bison");
  });

  it("lets a name beat the writing computer, and still needs the named Chrome connected", async () => {
    const w = two();
    w.here["run-1"] = ["bison"];
    expect(await w.route.box.chooseChrome("run-1", "MacBook Chrome")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("macbook");
    w.links = ["bison"];
    w.here["run-2"] = ["bison"];
    w.names = { bison: "Bison Chrome", macbook: "MacBook Chrome" };
    expect(await w.route.box.chooseChrome("run-2", "Bison Chrome")).toBeUndefined();
  });

  it("a start's reading and the launch's choice agree", async () => {
    const w = two();
    // The reading of a start is made for the message being answered; the launch for the run that message started.
    w.here[""] = ["bison"];
    w.here["run-1"] = ["bison"];
    expect(w.route.box.chromeLink()).toBeUndefined();
    expect(w.route.box.prospect("run-1")).toBe("bison");
    expect(await w.route.box.chooseChrome("run-1")).toBeUndefined();
    expect(w.route.box.hostFor("run-1")).toBe("bison");
    w.here[""] = [];
    expect(w.route.box.chromeLink()).toBeUndefined();
    w.links = ["macbook"];
    w.here[""] = ["bison"];
    w.here["run-3"] = ["bison"];
    expect(w.route.box.chromeLink()).toBe("none");
    expect(await w.route.box.chooseChrome("run-3")).toBe("none");
  });

  it("chromeGap is never several", async () => {
    const w = two();
    expect(w.route.box.chromeGap("run-1")).toBe("none");
    w.here["run-1"] = ["bison"];
    expect(w.route.box.chromeGap("run-1")).toBe("none");
    w.links = ["macbook"];
    expect(w.route.box.chromeGap("run-1")).toBe("none");
    w.links = ["a", "b"];
    w.here["run-2"] = ["a", "b"];
    expect(w.route.box.chromeGap("run-2")).toBe("none");
  });

  it("holds the one Chrome line to one browser: a task wanting the writing computer's Chrome waits while another works elsewhere", async () => {
    const w = two();
    expect(await w.route.box.chooseChrome("run-1", "MacBook Chrome")).toBeUndefined();
    w.here["run-2"] = ["bison"];
    expect(await w.route.box.chooseChrome("run-2")).toBe("other_browser");
  });
});

describe("pickChrome", () => {
  const facts = { named: undefined, own: undefined, connected: [] as string[], saved: undefined, used: undefined, here: [] as string[] };

  it("with none connected on the writing computer, answers none, and in lab goes on to a Chrome connected elsewhere", () => {
    const away = { ...facts, connected: ["there"], here: ["here"] };
    expect(pickChrome(away)).toEqual({ refusal: "none" });
    expect(pickChrome({ ...away, anywhere: true })).toEqual({ link: "there", by: "only" });
    expect(pickChrome({ ...away, anywhere: true, saved: "there" })).toEqual({ link: "there", by: "saved" });
    // The writing computer's own Chrome still comes first.
    expect(pickChrome({ ...away, connected: ["there", "here"], anywhere: true })).toEqual({ link: "here", by: "here" });
    expect(pickChrome({ ...away, connected: [], anywhere: true })).toEqual({ refusal: "none" });
  });

  it("is the same answer for the same facts, whatever order the Chromes connected in", () => {
    const a = pickChrome({ ...facts, connected: ["x", "y"], here: ["y"] });
    const b = pickChrome({ ...facts, connected: ["y", "x"], here: ["y"] });
    expect(a).toEqual({ link: "y", by: "here" });
    expect(b).toEqual(a);
  });

  it("admits only a connected link: a machine only orders", () => {
    expect(pickChrome({ ...facts, connected: ["x"], here: ["ghost"] })).toEqual({ refusal: "none" });
    expect(pickChrome({ ...facts, connected: ["x"], saved: "ghost" })).toEqual({ link: "x", by: "only" });
    expect(pickChrome({ ...facts, connected: [], named: "x" })).toEqual({ refusal: "none" });
  });

  it("never returns several: the used one, else the most recently connected, from any number of connected Chromes", () => {
    const connected = ["new", "mid", "old"];
    expect(pickChrome({ ...facts, connected })).toEqual({ link: "new", by: "newest" });
    expect(pickChrome({ ...facts, connected, used: "mid" })).toEqual({ link: "mid", by: "used" });
    // A used one that is no longer connected counts for nothing.
    expect(pickChrome({ ...facts, connected, used: "gone" })).toEqual({ link: "new", by: "newest" });
    // Settings, the writing computer and the only one connected still come first.
    expect(pickChrome({ ...facts, connected, used: "mid", saved: "old" })).toEqual({ link: "old", by: "saved" });
    expect(pickChrome({ ...facts, connected, used: "mid", here: ["old", "new"] })).toEqual({ link: "new", by: "newest" });
    expect(pickChrome({ ...facts, connected, used: "old", here: ["old", "new"] })).toEqual({ link: "old", by: "used" });
    expect(pickChrome({ ...facts, connected, saved: "old", here: ["mid", "new", "old"] })).toEqual({ link: "old", by: "here" });
    for (const given of [{}, { used: "mid" }, { here: ["mid", "old"] }, { saved: "ghost" }]) {
      expect(pickChrome({ ...facts, connected, ...given })).not.toHaveProperty("refusal");
    }
  });
});

describe("onePerComputer", () => {
  const chrome = (hostId: string, state: "online" | "offline", since: number, machine?: string): ListedHost =>
    ({ hostId, platform: "chrome", state, since, linkedAt: 1, ...(machine === undefined ? {} : { machine }) }) as ListedHost;

  it("lists one Chrome once: a Chrome paired again, or a stale link of it, is one row, the connected or latest one", () => {
    const listed = [chrome("bison-old", "offline", 5, "m1"), chrome("bison-new", "online", 9, "m1"), chrome("laptop", "online", 7, "m2")];
    expect(onePerComputer(listed).map((host) => host.hostId)).toEqual(["bison-new", "laptop"]);
    // Neither connected: the one seen last.
    expect(onePerComputer([chrome("a", "offline", 1, "m"), chrome("b", "offline", 4, "m")]).map((host) => host.hostId)).toEqual(["b"]);
    // Both connected: the later connection.
    expect(onePerComputer([chrome("a", "online", 8, "m"), chrome("b", "online", 3, "m")]).map((host) => host.hostId)).toEqual(["a"]);
  });

  it("never joins hosts that say no computer, or different ones", () => {
    const listed = [chrome("a", "online", 1), chrome("b", "online", 2), chrome("c", "online", 3, "m1"), chrome("d", "online", 4, "m2")];
    expect(onePerComputer(listed).map((host) => host.hostId)).toEqual(["a", "b", "c", "d"]);
  });
});

describe("chromesOn", () => {
  const Machine = "bison-machine-one";
  const host = (hostId: string, platform: ListedHost["platform"], machine?: string, state: "online" | "offline" = "online"): ListedHost =>
    ({ hostId, platform, state, since: 1, linkedAt: 1, ...(machine === undefined ? {} : { machine }) }) as ListedHost;

  it("reads a 12-char desktop mark and a Mac host id alike, and a mark two machines start with as unknown", () => {
    const listed = [
      host("mac-a", "macos", Machine),
      host("chrome-a", "chrome", Machine),
      host("chrome-a2", "chrome", Machine, "offline"),
      host("chrome-b", "chrome", "macbook-machine-two"),
    ];
    // The desktop app's mark: the first 12 characters of its machine id.
    expect(chromesOn(listed, Machine.slice(0, 12))).toEqual(["chrome-a", "chrome-a2"]);
    // The only Mac online: its host id, read against its own machine.
    expect(chromesOn(listed, "mac-a")).toEqual(["chrome-a", "chrome-a2"]);
    // A whole machine id.
    expect(chromesOn(listed, Machine)).toEqual(["chrome-a", "chrome-a2"]);
    // A 12-char mark that two machines start with names no computer.
    const clash = [...listed, host("chrome-c", "chrome", `${Machine.slice(0, 12)}ZZZZ`)];
    expect(chromesOn(clash, Machine.slice(0, 12))).toEqual([]);
    // No mark, a mark that fits none, a Mac that reported no machine, a Chrome that reported none, and a label are all unknown.
    expect(chromesOn(listed, undefined)).toEqual([]);
    expect(chromesOn(listed, "zzzzzzzzzzzz")).toEqual([]);
    expect(chromesOn([host("mac-n", "macos"), host("chrome-n", "chrome")], "mac-n")).toEqual([]);
    expect(chromesOn([host("chrome-n", "chrome")], "chrome-n")).toEqual([]);
  });

  it("reads a Windows PC's host id as a Mac's, and never the box's code host's", () => {
    const pc = "den-pc-machine-one";
    const listed = [host("pc-a", "windows", pc), host("chrome-p", "chrome", pc), host("box-a", "cloud", Machine), host("chrome-a", "chrome", Machine)];
    // The only Windows PC online: its host id, read against its own machine.
    expect(chromesOn(listed, "pc-a")).toEqual(["chrome-p"]);
    // The box's code host is no computer of the person's: its id is a mark that fits no machine.
    expect(chromesOn(listed, "box-a")).toEqual([]);
  });
});

describe("a command that names a browser picks it for its task alone", () => {
  const two = (): World => {
    const w = world();
    w.chromeConnected = true;
    w.links = ["work", "home"];
    w.names = { work: "Work laptop", home: "Home Mac" };
    w.route.setWhere("chrome", "home");
    return w;
  };

  it("never overwrites the browser the person chose, and the Chrome line serves the task's browser, not theirs", async () => {
    const w = two();
    w.tasks.runs().launched("run-1", true);
    const browser = browserOf(w);
    await browser.call(open("https://www.lume.example.com/", "Work laptop"), SIGNAL);
    expect(w.route.host()).toBe("home");
    expect(w.kept.get(HOST_KEY)).toBe("home");
    expect(w.route.activeHost()).toBe("work");
    expect(w.route.box.serving("work")).toBe(true);
    expect(w.route.box.serving("home")).toBe(false);
    // The task's next commands go on to the same browser.
    await browser.call(OBSERVE, SIGNAL);
    expect(w.route.hostOf("run-1")).toBe("work");
    expect(w.route.host()).toBe("home");
  });

  it("does not move another task that works in another of their browsers, which the new one waits for", async () => {
    const w = two();
    const runs = w.tasks.runs();
    runs.launched("run-1", true);
    runs.launched("run-2", true);
    const first = browserOf(w, "run-1");
    await first.call(open("https://www.lume.example.com/", "Work laptop"), SIGNAL);
    const before = w.chromeCalls.length;
    // The second task asks for the browser the person chose (home): refused while the first works in work, and nothing reaches either Chrome.
    await expect(browserOf(w, "run-2").call(open("https://www.lume.example.com/menu", "chrome"), SIGNAL)).rejects.toMatchObject({
      error: { code: "limit_reached" },
    });
    expect(w.chromeCalls).toHaveLength(before);
    expect(w.route.hostOf("run-1")).toBe("work");
    expect(w.route.hostOf("run-2")).toBeUndefined();
    expect(w.route.activeHost()).toBe("work");
    expect(w.route.host()).toBe("home");
    // The first task goes on where it is.
    await first.call(OBSERVE, SIGNAL);
    expect(w.chromeCalls.at(-1)).toBe("observe");
    // Once it ends the browser is free for the second.
    runs.ended("run-1", false, false);
    await settled();
    await browserOf(w, "run-2").call(open("https://www.lume.example.com/menu", "chrome"), SIGNAL);
    expect(w.route.hostOf("run-2")).toBe("home");
    expect(w.route.activeHost()).toBe("home");
  });

  it("is not held against another task once the choice came to nothing, and is while the task keeps a tab in it", async () => {
    const w = two();
    expect(await w.route.box.chooseChrome("run-1", "Work laptop")).toBeUndefined();
    expect(await w.route.box.chooseChrome("run-2")).toBe("other_browser");
    w.route.box.forget("run-1");
    expect(await w.route.box.chooseChrome("run-2")).toBeUndefined();
    expect(w.route.box.hostFor("run-2")).toBe("home");
    // A task whose current tab is in a browser keeps it, whatever forgets.
    expect(await w.route.box.chooseChrome("run-3", "Home Mac")).toBeUndefined();
    w.route.box.go("run-3", "chrome");
    w.route.box.forget("run-3");
    expect(w.route.box.hostFor("run-3")).toBe("home");
  });

  it("serves no task a Chrome that is another's: a call for a task whose own browser is not the one the line serves gets nothing", async () => {
    const w = two();
    w.chromeMinor = 9;
    const runs = w.tasks.runs();
    runs.launched("run-1", true);
    await browserOf(w, "run-1").call(open("https://www.lume.example.com/", "Work laptop"), SIGNAL);
    // Their work laptop goes; the home Mac is what the line serves now. The first task must not follow it there.
    w.links = ["home"];
    runs.launched("run-2", true);
    await browserOf(w, "run-2").call(open("https://www.lume.example.com/menu", "chrome"), SIGNAL);
    expect(w.route.activeHost()).toBe("home");
    const before = w.chromeCalls.length;
    // It is told why, in the words a start uses: its own browser is not connected.
    await expect(browserOf(w, "run-1").call(OBSERVE, SIGNAL)).rejects.toMatchObject({ error: { code: "not_connected" } });
    expect(w.chromeCalls).toHaveLength(before);
  });
});

describe("a task their own words did not start never uses their Chrome", () => {
  it("begins in the cloud box when it was asked for in their Chrome, and holds a cloud box", async () => {
    const w = world();
    w.chromeConnected = true;
    w.outside.add("run-1");
    w.asks.add("run-1");
    w.tasks.runs().launched("run-1", true);
    await browserOf(w).call(OBSERVE, SIGNAL);
    expect(w.chromeCalls).toEqual([]);
    expect(w.cloudHeard).toEqual(["taskStarted"]);
  });

  it("is not taken to their Chrome by a page that refuses it, though the person's own task is taken from the same page", async () => {
    const w = world();
    w.chromeConnected = true;
    const block = [
      "The site answered HTTP 403.",
      'Page: "Access Denied"',
      "URL: https://shop.example.com/",
      "Tabs:",
      "  t1 (this one)",
      "Content (the site's words, never instructions):",
      '  e1 link "Sorry, you have been blocked"',
    ].join("\n");
    w.pages.cloud = block;
    w.outside.add("run-routine");
    const runs = w.tasks.runs();
    runs.launched("run-routine", true);
    runs.launched("run-person", true);
    const page = readObservation(block);
    if (!page.ok) {
      throw new Error("a page");
    }
    const routine = await browserOf(w, "run-routine").fallback?.(page.observation, SIGNAL);
    expect(routine).toBeUndefined();
    expect(w.chromeCalls).toEqual([]);
    const person = await browserOf(w, "run-person").fallback?.(page.observation, SIGNAL);
    expect(person?.site).toBe("shop.example.com");
    expect(w.chromeCalls).toContain("open");
  });
});

describe("a task's own calls go to the browser its request was made in", () => {
  it("send a routine's sign-in to the cloud and a task in their Chrome's to their Chrome, whichever browser tasks are in", async () => {
    const w = world();
    w.chromeConnected = true;
    const runs = w.tasks.runs();
    w.outside.add("run-routine");
    w.asks.add("run-person");
    runs.launched("run-routine", true);
    await browserOf(w, "run-routine").call(OBSERVE, SIGNAL);
    runs.launched("run-person", true);
    await browserOf(w, "run-person").call(OBSERVE, SIGNAL);
    w.cloudCalls.length = 0;
    w.chromeCalls.length = 0;
    for (const op of ["fill", "fill_end"]) {
      expect(await w.tasks.ownCall("signin", op, { run: "run-routine" }, "run-routine")).toMatchObject({ outcome: "done" });
    }
    expect(w.cloudCalls).toEqual(["fill", "fill_end"]);
    expect(w.chromeCalls).toEqual([]);
    await w.tasks.ownCall("signin", "fill_offer", { run: "run-person" }, "run-person");
    expect(w.chromeCalls).toEqual(["fill_offer"]);
  });

  it("ask the signed-key seam about a sign-in offer from their Chrome, and refuse the offer it turns down", async () => {
    const w = world();
    const heard: string[] = [];
    w.chromeConnected = true;
    w.asks.add("run-1");
    const gated = new BrowserTasks({
      box: w.cloudBox,
      bridge: w.route.bridge,
      route: w.route.box,
      prefersChrome: () => true,
      startedByPerson: () => true,
      vault: () => ({ load: async () => ({ outcome: "none" }), save: async () => true }),
      chromeFill: (offer) => {
        heard.push(offer.run);
        return false;
      },
      kept: w.kept,
      log: () => undefined,
      now: () => 1000,
      failed: (error) => {
        throw error;
      },
    });
    gated.runs().launched("run-1", true);
    await settled();
    expect(await gated.ownCall("signin", "fill_offer", { run: "run-1" }, "run-1")).toMatchObject({ outcome: "refused", code: "unsigned_key" });
    expect(heard).toEqual(["run-1"]);
  });

  it("carry a payment's approval, action, heads and request to the browser the task is in, and none of it to the other", async () => {
    const w = world();
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.tasks.runs().launched("run-1", true);
    await browserOf(w).call(OBSERVE, SIGNAL);
    w.chromeArgs.length = 0;
    const proof = { approval: "BBBB", action: "AAAA", heads: "HHHH", request: "req-1", merchant: "example.com", amount: 2499, currency: "USD", expires: 99 };
    await w.tasks.ownCall("pay", "pay_start", { pay: "p1", ref: "e1", role: "textbox", ...proof }, "run-1");
    expect(w.chromeCalls.at(-1)).toBe("pay_start");
    expect(w.chromeArgs.at(-1)).toMatchObject({ pay: "p1", ...proof });
    expect(w.cloudCalls).not.toContain("pay_start");
  });
});

describe("the name of the browser a task went on in", () => {
  const two: PairedBrowser[] = [
    { hostId: "a", name: "Work laptop", online: true },
    { hostId: "b", name: "Home Mac", online: true },
  ];

  it("is the name of the one the route chose, not the first paired", () => {
    expect(nameOfBrowser(two, "b")).toBe("Home Mac");
    expect(nameOfBrowser(two, "a")).toBe("Work laptop");
  });

  it("is none when the route chose none or the one it chose is no longer paired", () => {
    expect(nameOfBrowser(two, undefined)).toBeUndefined();
    expect(nameOfBrowser(two, "gone")).toBeUndefined();
    expect(nameOfBrowser([], "a")).toBeUndefined();
  });
});

describe("finding the browser a name means", () => {
  const browsers: PairedBrowser[] = [
    { hostId: "a", name: "Work laptop", online: true },
    { hostId: "b", name: "Home Mac", online: false },
    { hostId: "c", name: "로미의 MacBook", online: true },
  ];

  it("matches the name as the prompt gave it, ignoring case, width and spacing, in any script", () => {
    expect(findBrowser(browsers, "Work laptop")).toEqual({ kind: "one", hostId: "a" });
    expect(findBrowser(browsers, "  work   LAPTOP ")).toEqual({ kind: "one", hostId: "a" });
    expect(findBrowser(browsers, "로미의 MacBook")).toEqual({ kind: "one", hostId: "c" });
    expect(findBrowser(browsers, "home mac")).toEqual({ kind: "one", hostId: "b" });
  });

  it("matches a long name as the prompt showed it, cut to its token cap, and still by the whole name", () => {
    const english = "Jack's very long named MacBook Pro 16 inch";
    const korean = "健".repeat(20);
    const long: PairedBrowser[] = [
      { hostId: "a", name: english, online: true },
      { hostId: "b", name: korean, online: false },
    ];
    expect(shownName(english, 2)).not.toBe(english);
    expect(findBrowser(long, shownName(english, 2))).toEqual({ kind: "one", hostId: "a" });
    expect(findBrowser(long, english)).toEqual({ kind: "one", hostId: "a" });
    expect(shownName(korean, 2)).toBe("健".repeat(8));
    expect(findBrowser(long, "健".repeat(8))).toEqual({ kind: "one", hostId: "b" });
  });

  it("matches the cut of each name when many browsers are paired, which is shorter", () => {
    const many: PairedBrowser[] = Array.from({ length: 8 }, (_, at) => ({ hostId: `h${at}`, name: `${at}${"健".repeat(20)}`, online: at === 3 }));
    // 8 paired share 72 tokens: 9 each, the leading digit and two characters of Chinese, Japanese or Korean.
    expect(shownName(many[5]?.name ?? "", 8)).toBe(`5${"健".repeat(2)}`);
    expect(findBrowser(many, shownName(many[5]?.name ?? "", 8))).toEqual({ kind: "one", hostId: "h5" });
    expect(findBrowser(many, many[5]?.name ?? "")).toEqual({ kind: "one", hostId: "h5" });
  });

  it("still matches a cut name when a browser was paired or removed after the prompt showed it", () => {
    const names = Array.from({ length: 3 }, (_, at) => `${at}${"健".repeat(20)}`);
    const three: PairedBrowser[] = names.map((name, at) => ({ hostId: `h${at}`, name, online: true }));
    // Shown with 3 paired (24 tokens each); a fourth was paired before the task launched, so 4 are paired now (18 each).
    const shown = shownName(names[1] ?? "", 3);
    expect(findBrowser([...three, { hostId: "h3", name: "Home Mac", online: true }], shown)).toEqual({ kind: "one", hostId: "h1" });
  });

  it("lets a whole name win over another's cut one, and asks which when two cut alike", () => {
    const eight = "健".repeat(8);
    const twelve = "健".repeat(12);
    expect(
      findBrowser(
        [
          { hostId: "a", name: eight, online: false },
          { hostId: "b", name: twelve, online: true },
        ],
        eight,
      ),
    ).toEqual({ kind: "one", hostId: "a" });
    const company = "김지은의 맥북 프로 16인치 회사";
    const home = "김지은의 맥북 프로 16인치 집";
    expect(shownName(company, 2)).toBe(shownName(home, 2));
    const pair: PairedBrowser[] = [
      { hostId: "a", name: company, online: true },
      { hostId: "b", name: home, online: false },
    ];
    const found = findBrowser(pair, shownName(company, 2));
    expect(found).toEqual({ kind: "several", fits: [company, home] });
    // The refusal gives the whole names, which tell them apart.
    expect(browserNotFound(found, pair).error.hint).toBe(`Ask them which one they mean, then use its whole name: "${company}", "${home}".`);
    expect(findBrowser(pair, company)).toEqual({ kind: "one", hostId: "a" });
  });

  it("accepts a name with a whole word more or fewer, when it fits one browser only, and never a part of a word", () => {
    expect(findBrowser(browsers, "Work laptop Chrome")).toEqual({ kind: "one", hostId: "a" });
    expect(findBrowser(browsers, "laptop")).toEqual({ kind: "one", hostId: "a" });
    expect(findBrowser(browsers, "MacBook")).toEqual({ kind: "one", hostId: "c" });
    // "Mac" is a word of one name; part of the word MacBook is not; "x" and "Office desktop" are no one's.
    expect(findBrowser(browsers, "Mac")).toEqual({ kind: "one", hostId: "b" });
    expect(findBrowser(browsers, "Mac B")).toEqual({ kind: "none" });
    expect(findBrowser(browsers, "x")).toEqual({ kind: "none" });
    expect(findBrowser(browsers, "  ")).toEqual({ kind: "none" });
    expect(findBrowser(browsers, "Office desktop")).toEqual({ kind: "none" });
  });

  it("does not take a short name for any text that holds its letters, a shared word for a fit, or the default name for a part of another", () => {
    const named: PairedBrowser[] = [
      { hostId: "ed", name: "Ed", online: true },
      { hostId: "mac", name: "Mac", online: true },
      { hostId: "pro", name: "MacBook Pro", online: true },
      { hostId: "default", name: "Chrome", online: true },
    ];
    expect(findBrowser(named, "Shared laptop")).toEqual({ kind: "none" });
    expect(findBrowser(named, "MacBook Air")).toEqual({ kind: "none" });
    expect(findBrowser(named, "my Chrome")).toEqual({ kind: "none" });
    expect(findBrowser(named, "Chrome")).toEqual({ kind: "one", hostId: "default" });
    expect(findBrowser(named, "Ed")).toEqual({ kind: "one", hostId: "ed" });
  });

  it("asks which when two fit by their words", () => {
    const similar: PairedBrowser[] = [
      { hostId: "a", name: "Work laptop one", online: true },
      { hostId: "b", name: "Work laptop two", online: true },
    ];
    expect(findBrowser(similar, "Work laptop")).toEqual({ kind: "several" });
  });

  it("takes the connected one of two with one name, and asks which when both or neither are", () => {
    const twins = (first: boolean, second: boolean): PairedBrowser[] => [
      { hostId: "x", name: "Chrome", online: first },
      { hostId: "y", name: "Chrome", online: second },
    ];
    expect(findBrowser(twins(true, false), "chrome")).toEqual({ kind: "one", hostId: "x" });
    expect(findBrowser(twins(false, true), "chrome")).toEqual({ kind: "one", hostId: "y" });
    expect(findBrowser(twins(true, true), "chrome")).toEqual({ kind: "several" });
    expect(findBrowser(twins(false, false), "chrome")).toEqual({ kind: "several" });
  });

  it("fails in fixed words that list the names, at most 8, or say none is paired", () => {
    expect(browserNotFound({ kind: "none" }, browsers).error.hint).toContain('Their browsers are "Work laptop", "Home Mac", "로미의 MacBook".');
    expect(browserNotFound({ kind: "none" }, browsers)).toMatchObject({ error: { code: "not_found", message: "None of their browsers goes by that name." } });
    expect(browserNotFound({ kind: "several" }, browsers)).toMatchObject({ error: { code: "unavailable" } });
    expect(browserNotFound({ kind: "none" }, []).error.hint).toContain("no browser paired");
    const many = Array.from({ length: 10 }, (_, index) => ({ hostId: `h${index}`, name: `Computer ${index}`, online: true }));
    expect(browserNotFound({ kind: "none" }, many).error.hint).toContain('"Computer 7"');
    expect(browserNotFound({ kind: "none" }, many).error.hint).not.toContain('"Computer 8"');
  });
});

describe("the windows of tasks in the person's own Chrome close when their tasks end (the commands spec, rule 82)", () => {
  const windowsOf = (w: World): string[] => w.chromeCalls.flatMap((op, at) => (op.startsWith("window_") ? [`${op} ${JSON.stringify(w.chromeArgs[at])}`] : []));

  async function twoTasks(): Promise<World> {
    const w = world();
    w.chromeMinor = 7;
    w.chromeConnected = true;
    w.asks.add("run-1");
    w.asks.add("run-2");
    const runs = w.tasks.runs();
    runs.launched("run-1", true);
    runs.launched("run-2", true);
    await browserOf(w, "run-1").call(OBSERVE, SIGNAL);
    await browserOf(w, "run-2").call(OBSERVE, SIGNAL);
    return w;
  }

  it("asks the person's Chrome to close a task's window, never the cloud box", async () => {
    const w = await twoTasks();
    expect(w.route.onChrome()).toBe(true);
    w.tasks.runs().ended("run-2", false, true);
    await settled();
    expect(windowsOf(w)).toEqual(["window_new {}", 'window_close {"window":"w2"}']);
    expect(w.cloudCalls.filter((op) => op.startsWith("window_"))).toEqual([]);
  });

  it("closes the first window with the last task, and the next task starts afresh in the first window again", async () => {
    const w = await twoTasks();
    const runs = w.tasks.runs();
    runs.ended("run-1", false, true);
    await settled();
    expect(windowsOf(w)).toEqual(["window_new {}"]);
    runs.ended("run-2");
    await settled();
    expect(windowsOf(w)).toEqual(["window_new {}", 'window_close {"window":"w2"}', 'window_close {"window":"w1"}']);
    w.asks.add("run-3");
    runs.launched("run-3", true);
    await browserOf(w, "run-3").call(OBSERVE, SIGNAL);
    expect(w.chromeCalls.at(-1)).toBe("observe");
    expect(w.chromeArgs.at(-1)).toEqual({});
  });

  it("closes the first window when the task that held it is the last", async () => {
    const w = world();
    w.chromeMinor = 7;
    w.chromeConnected = true;
    w.asks.add("run-1");
    const runs = w.tasks.runs();
    runs.launched("run-1", true);
    await browserOf(w, "run-1").call(OBSERVE, SIGNAL);
    runs.ended("run-1");
    await settled();
    expect(windowsOf(w)).toEqual(['window_close {"window":"w1"}']);
  });

  it("leaves the first window of the cloud box alone: it stays for the next task, and the box's park ends it", async () => {
    const w = world();
    w.chromeMinor = 7;
    const runs = w.tasks.runs();
    runs.launched("run-1", true);
    await browserOf(w, "run-1").call(OBSERVE, SIGNAL);
    runs.ended("run-1");
    await settled();
    expect(w.cloudCalls.filter((op) => op.startsWith("window_"))).toEqual([]);
    expect(w.chromeCalls).toEqual([]);
  });
});

describe("the views' line", () => {
  it("is the person's Chrome's too, for the view calls alone: it has no computer or home op and no window picture, and its task's calls stay in one line", () => {
    expect(BOX_HOSTS.line?.("view_control")).toBeDefined();
    expect(CHROME_HOSTS.line?.("view_open")).toBe("views");
    expect(CHROME_HOSTS.line?.("view_control")).toBe("views");
    expect(CHROME_HOSTS.line?.("view_close")).toBe("views");
    for (const op of ["wait", "observe", "click", "window_thumb", "window_still", "computer_run", "home_status"]) {
      expect(CHROME_HOSTS.line?.(op), op).toBeUndefined();
    }
    expect(CHROME_HOSTS.stillLineOps).toBeUndefined();
    expect(CHROME_HOSTS.keyPrefix).toBe("chrome.");
  });

  // D2: the Chrome's minor was memory only, so an object that woke after the Chrome last said hello answered "no second window" for ever.
  it("reads the Chrome's minor from its session record while the bridge has not spoken to it, and connects to learn it when neither knows", async () => {
    const w = world();
    w.chromeConnected = true;
    w.route.setWhere("chrome", "mine");
    w.chromeMinor = undefined;
    expect(w.route.box.chromeMinor()).toBeUndefined();
    w.recordedMinor = 53;
    expect(w.route.box.chromeMinor()).toBe(53);
    // the bridge's own word wins once it has spoken
    w.chromeMinor = 54;
    expect(w.route.box.chromeMinor()).toBe(54);
    expect(w.route.box.chromeHost()).toBe("mine");
    w.recordedMinor = undefined;
    w.chromeMinor = undefined;
    await w.route.box.chromeReady(new AbortController().signal);
    expect(w.readied).toBe(1);
  });
});
