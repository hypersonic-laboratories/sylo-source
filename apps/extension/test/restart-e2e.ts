// A task's window through a restart, in a real Chrome for Testing: the extension is loaded unpacked into a throwaway profile and connects to a stand-in for your Sylo's
// edge, which keeps the tasks' windows with the edge's own `Windows` class (apps/edge/src/box/windows.ts) and rebuilds them at each admission from the windows the
// extension lists, as the edge does (`Windows.reconcile`, and a new worker keeps only the claims of windows it lists). Two tasks work in two windows; the person
// works in the second. Then:
//  - the edge's link drops and comes back under the same worker (an object restart): the task keeps its window, and its next call opens none;
//  - the extension's worker is stopped and starts again: the old worker's tabs, still under the debugger, are closed by the new one (never adopted: a request may be
//    paused at a gate nobody answers), the tasks work again, one window each, and no window of Sylo's is left that no task holds.
// Before the restarts the person focuses the second task's window in Chrome (a look, with nothing pressed): it stays the task's, listed and under the debugger, and the
// task's next call opens no window. After them the person clicks in the second task's page (a trusted input the harness sends to the page, not through Sylo): that tab is
// theirs from then on, kept open and never closed or adopted, and the task is given a window of its own beside it, as before. When the tasks end, every window of
// Sylo's closes, the one the person only looked at included; only the tab they clicked in stays.
// The evidence is Chrome's own list of tabs and tab groups, read from the extension's worker. `--before` reports what the old build does without failing on it.
// biome-ignore-all lint/suspicious/noConsole: the test reports to its console, which is its evidence.
// Run: node --conditions=@sylo/source restart-e2e.ts --chrome <binary> --extension <dist built with --env local> --out <folder> [--ports <first of two>] [--before]
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { parseArgs } from "node:util";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { decodeFromBox, encodeFromSylo } from "@sylo/protocol/box/frames";
import { openWebSocket, type ServerWebSocket } from "../../browser/src/broker/websocket.ts";
import type { WindowState } from "../../edge/src/box/chrome-session.ts";
import { Windows } from "../../edge/src/box/windows.ts";

const { values } = parseArgs({
  options: {
    chrome: { type: "string" },
    extension: { type: "string" },
    out: { type: "string" },
    ports: { type: "string" },
    before: { type: "boolean" },
  },
});
const OUT = values.out ?? mkdtempSync(join(tmpdir(), "sylo-restart-out-"));
mkdirSync(OUT, { recursive: true });
const DEBUG_PORT = Number(values.ports ?? 20580);
const LINK_PORT = DEBUG_PORT + 1;
const report: Record<string, unknown> = {};
const checks: Record<string, boolean> = {};
const step = (name: string, value: unknown): void => {
  report[name] = value;
  console.log(`[restart-e2e] ${name}: ${JSON.stringify(value)}`);
};
const check = (name: string, ok: boolean): void => {
  checks[name] = ok;
  step(`check ${name}`, ok);
};
const EXTENSION_ID = [
  ...createHash("sha256")
    .update(realpathSync(String(values.extension)))
    .digest("hex")
    .slice(0, 32),
]
  .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
  .join("");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The stand-in edge: one link at a time, each admission's `start` and `windows`, and the windows rebuilt from them as the edge does.
type Result = { outcome: string; code?: string; text?: string };
type Admission = { readonly start: string; readonly windows: readonly string[] };
let socket: ServerWebSocket | undefined;
let admissions: Admission[] = [];
let nextAdmission = Promise.withResolvers<Admission>();
const waiting = new Map<string, (result: Result) => void>();
let nextCall = 1;
let seq = 0;
// The windows as the session record keeps them (`ChromeSessions.windows`): the claims under the start they were made for.
let record: WindowState | undefined;
const windows = new Windows({
  kept: { get: () => undefined, put: () => undefined, delete: () => undefined },
  store: {
    read: () => record,
    write: (state) => {
      record = state === undefined ? undefined : structuredClone(state);
    },
  },
  changed: () => tellDesired(),
  desires: () => true,
  start: () => admissions.at(-1)?.start,
  supported: () => true,
  failed: (error) => {
    throw error;
  },
  own: async (op, args) => {
    const result = await call(op, args);
    return result.outcome === "done"
      ? { outcome: "done", text: String(result.text) }
      : { outcome: result.outcome as "refused" | "failed" | "lost", ...(result.code === undefined ? {} : { code: result.code }) };
  },
});
/** The windows the edge's claims name (the first window as `w1`), as its desired state lists them. */
const claimed = (): string[] => {
  return [...new Set(Object.values(record?.windows ?? {}).map((claim) => claim.window ?? "w1"))];
};
const tellDesired = (listed?: readonly string[]): void => {
  seq += 1;
  const names = claimed().filter((name) => listed === undefined || listed.includes(name));
  socket?.send(JSON.stringify({ v: 1, type: "box_desired", desired: { seq, views: [], windows: names } }));
  step("desired_told", { seq, windows: names });
};
const link = createHttpServer((_, res) => res.writeHead(426).end());
link.on("upgrade", (req: IncomingMessage, raw: Duplex, head: Buffer) => {
  const ws = openWebSocket(raw, head, String(req.headers["sec-websocket-key"]), "sylo.host.chrome", 1 << 20);
  socket = ws;
  ws.listen({
    message: (data) => {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data);
      const json = JSON.parse(text) as { type?: string; start?: string; windows?: string[] };
      if (json.type === "box_admit") {
        const admission = { start: String(json.start), windows: json.windows ?? [] };
        // As the edge: a task keeps its window when the browser lists it, whichever worker it was given under.
        windows.reconcile(admission.start, admission.windows);
        admissions = [...admissions, admission];
        ws.send('{"v":1,"type":"box_open"}');
        nextAdmission.resolve(admission);
        return;
      }
      const decoded = decodeFromBox(text);
      if (!decoded.ok) {
        return;
      }
      if (decoded.frame.type === "hello") {
        ws.send(encodeFromSylo({ type: "welcome", minor: decoded.frame.minor }));
        // (the state told at the admission: the claims the browser's own list stands behind)
        tellDesired(admissions.at(-1)?.windows);
      } else if (decoded.frame.type === "host_result") {
        waiting.get(decoded.frame.callId)?.(decoded.frame as unknown as Result);
      }
    },
    close: () => undefined,
  });
});
link.listen(LINK_PORT, "127.0.0.1");

function call(op: string, args: Record<string, unknown> = {}): Promise<Result> {
  const callId = `restart-${nextCall++}`;
  return new Promise((resolve) => {
    waiting.set(callId, resolve);
    socket?.send(encodeFromSylo({ type: "host_call", callId, op, args: args as never, budgetMs: 30_000, origin: "task", work: "restart-e2e" }));
  });
}
const placeOf = async (run: string): Promise<Record<string, unknown>> => {
  const window = await windows.of(run);
  return typeof window === "string" ? {} : window;
};

async function workerEval(expression: string): Promise<unknown> {
  let worker: { type: string; url: string; webSocketDebuggerUrl: string } | undefined;
  for (let attempt = 0; attempt < 20 && worker === undefined; attempt++) {
    const targets = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
    worker = targets.find((each) => each.type === "service_worker" && each.url.startsWith(`chrome-extension://${EXTENSION_ID}/`));
    if (worker === undefined) {
      await sleep(500);
    }
  }
  if (worker === undefined) {
    throw new Error("no extension worker");
  }
  const ws = new WebSocket(worker.webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
  const answer = await new Promise<{ result?: { result?: { value?: unknown } } }>((resolve) => {
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: { result?: { value?: unknown } } };
      if (message.id === 1) {
        resolve(message);
      }
    });
    ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  ws.close();
  if (answer.result?.result?.value === undefined) {
    throw new Error(`worker eval: ${JSON.stringify(answer).slice(0, 300)}`);
  }
  return answer.result.result.value;
}
type Seen = { tabs: { id: number; windowId: number; groupId: number; url: string; attached: boolean }[]; windows: number; groups: number };
const SEEN = `(async () => { const targets = await chrome.debugger.getTargets(); const tabs = (await chrome.tabs.query({})).filter((each) => each.groupId !== -1); return JSON.stringify({ tabs: tabs.map((each) => ({ id: each.id, windowId: each.windowId, groupId: each.groupId, url: each.url, attached: targets.some((target) => target.tabId === each.id && target.attached) })), windows: new Set(tabs.map((each) => each.windowId)).size, groups: (await chrome.tabGroups.query({})).length }); })()`;
// The worker's own log lines (content-free by rule), kept from here on so a report says what the extension did.
const CAPTURE = `(globalThis.__log = [], globalThis.__info ??= console.info, console.info = (...parts) => { globalThis.__log.push(parts.join(" ")); globalThis.__info(...parts); }, "ok")`;
const workerLog = async (): Promise<string[]> => JSON.parse(String(await workerEval(`JSON.stringify(globalThis.__log.splice(0))`))) as string[];
const seen = async (): Promise<Seen> => JSON.parse(String(await workerEval(SEEN))) as Seen;

const browserSocket: {
  ws?: WebSocket;
  ids: number;
  waiting: Map<number, (value: { result?: Record<string, unknown>; error?: unknown }) => void>;
  versions: Map<string, Record<string, string>>;
} = {
  ids: 0,
  waiting: new Map(),
  versions: new Map(),
};
async function browserCdp(command: string, args: object = {}, onSession?: string): Promise<{ result?: Record<string, unknown>; error?: unknown }> {
  if (browserSocket.ws === undefined) {
    const version = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`)).json()) as { webSocketDebuggerUrl: string };
    const ws = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as {
        id?: number;
        method?: string;
        params?: { versions?: Record<string, string>[] };
        result?: Record<string, unknown>;
        error?: unknown;
      };
      if (message.id !== undefined) {
        browserSocket.waiting.get(message.id)?.(message);
      } else if (message.method === "ServiceWorker.workerVersionUpdated") {
        for (const each of message.params?.versions ?? []) {
          browserSocket.versions.set(String(each.versionId), each);
        }
      }
    });
    browserSocket.ws = ws;
  }
  const ws = browserSocket.ws;
  return new Promise((resolve) => {
    const id = ++browserSocket.ids;
    browserSocket.waiting.set(id, resolve);
    ws.send(JSON.stringify({ id, method: command, params: args, ...(onSession === undefined ? {} : { sessionId: onSession }) }));
  });
}

/** Stops the extension's worker as Chrome does an idle one (its memory goes), and wakes a new one with a tab event, as the person's next tab does. */
async function restartWorker(): Promise<void> {
  const targets = (await browserCdp("Target.getTargets")).result?.targetInfos as { targetId: string; type: string; url: string }[];
  // (the profile's own first tab, never one of Sylo's: what is attached here shows as a debugger on it)
  const page = targets.find((each) => each.type === "page" && each.targetId === firstTab);
  const attachedTo = await browserCdp("Target.attachToTarget", { targetId: page?.targetId, flatten: true });
  const session = String(attachedTo.result?.sessionId);
  await browserCdp("ServiceWorker.enable", {}, session);
  await sleep(1500);
  const version = [...browserSocket.versions.entries()].find(
    ([, each]) => String(each.scriptURL).startsWith(`chrome-extension://${EXTENSION_ID}/`) && each.runningStatus === "running",
  )?.[0];
  const stopped = await browserCdp("ServiceWorker.stopWorker", { versionId: version }, session);
  step("worker_stopped", { version: version !== undefined, error: stopped.error ?? null });
  await sleep(2000);
  // (with no worker running: which pages a debugger is still on, as Chrome's own target list says)
  const after = (await browserCdp("Target.getTargets")).result?.targetInfos as { targetId: string; type: string; attached: boolean }[];
  step(
    "pages_attached_while_no_worker_runs",
    after.filter((each) => each.type === "page" && each.targetId !== firstTab).map((each) => each.attached),
  );
  await browserCdp("Target.createTarget", { url: "about:blank" });
}

/** A tab as Chrome has it now, whoever's it is: still there, and whether a debugger is on it. */
async function tabInfo(tabId: number | undefined): Promise<{ id: number; windowId: number; attached: boolean } | undefined> {
  if (tabId === undefined) {
    return undefined;
  }
  const found = String(
    await workerEval(
      `(async () => { const tab = await chrome.tabs.get(${tabId}).catch(() => undefined); if (tab === undefined) return "none"; const targets = await chrome.debugger.getTargets(); return JSON.stringify({ id: tab.id, windowId: tab.windowId, attached: targets.some((target) => target.tabId === tab.id && target.attached) }); })()`,
    ),
  );
  return found === "none" ? undefined : (JSON.parse(found) as { id: number; windowId: number; attached: boolean });
}
/** The person's click in a tab's page: its window comes to the front (a click in a window focuses it), then a press and a release Chrome delivers to the page as
 * trusted input, sent from outside the extension. */
async function press(tabId: number | undefined): Promise<void> {
  const window = await tabInfo(tabId);
  await workerEval(`chrome.windows.update(${window?.windowId}, { focused: true }).then(() => "ok", (error) => String(error))`);
  await sleep(500);
  const targetId = String(await workerEval(`(async () => (await chrome.debugger.getTargets()).find((target) => target.tabId === ${tabId})?.id ?? "none")()`));
  const attachedTo = await browserCdp("Target.attachToTarget", { targetId, flatten: true });
  const session = String(attachedTo.result?.sessionId);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await browserCdp("Input.dispatchMouseEvent", { type, x: 40, y: 40, button: "left", buttons: type === "mousePressed" ? 1 : 0, clickCount: 1 }, session);
  }
  await browserCdp("Target.detachFromTarget", { sessionId: session });
  step("pressed", { targetId: targetId !== "none" });
}

const profile = mkdtempSync(join(tmpdir(), "sylo-restart-profile-"));
mkdirSync(join(profile, "Default"), { recursive: true });
let chrome: ChildProcess | undefined;
let firstTab: string | undefined;
let failure: unknown;
try {
  writeFileSync(
    join(String(values.extension), "dev-link.json"),
    JSON.stringify({
      edge: `ws://127.0.0.1:${LINK_PORT}/`,
      token: encodeBase64url(crypto.getRandomValues(new Uint8Array(24))),
      hostId: "chrome-restart-e2e",
      secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))),
      exp: Date.now() + 3_600_000,
    }),
  );
  chrome = spawn(
    String(values.chrome),
    [
      "--headless=new",
      "--use-mock-keychain",
      "--password-store=basic",
      ...(process.platform === "linux" ? ["--no-sandbox"] : []),
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--load-extension=${values.extension}`,
      `--disable-extensions-except=${values.extension}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1280,900",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const first = await nextAdmission.promise;
  const atStart = ((await browserCdp("Target.getTargets")).result?.targetInfos ?? []) as { targetId: string; type: string }[];
  firstTab = atStart.find((each) => each.type === "page")?.targetId;
  step("first_admission", first);
  await sleep(500);
  await workerEval(CAPTURE);

  // Two tasks: the first in the first window, the second in a window of its own, which the person watched (its window is in front, as a view brings it).
  const a = await placeOf("task-a");
  await call("observe", a);
  const b = await placeOf("task-b");
  const looked = await call("observe", b);
  const opened = await seen();
  step("two_tasks", { a, b, looked: looked.outcome, opened });
  check("two_tasks_two_windows", typeof b.window === "string" && opened.windows === 2);
  const bWindow = opened.tabs.find((each) => each.windowId !== opened.tabs[0]?.windowId)?.windowId ?? opened.tabs.at(-1)?.windowId;
  // (the person is in their own window first, then brings the task's window to the front: Chrome's focus event for it is the person's, and they press nothing)
  await browserCdp("Target.activateTarget", { targetId: firstTab });
  await sleep(1000);
  await workerEval(`chrome.windows.update(${bWindow}, { focused: true }).then(() => "ok", (error) => String(error))`);
  await sleep(2000);
  const afterLook = await seen();
  step("after_look", afterLook);
  check(
    "look_keeps_the_tab_sylos",
    afterLook.tabs.some((each) => each.windowId === bWindow && each.attached),
  );

  // An object restart alone: the link drops and the same worker comes back.
  nextAdmission = Promise.withResolvers<Admission>();
  socket?.close(1001);
  const same = await nextAdmission.promise;
  await sleep(1500);
  const bAgain = await placeOf("task-b");
  const lookedAgain = await call("observe", bAgain);
  const afterLink = await seen();
  step("after_link_restart", { same, bAgain, looked: lookedAgain.outcome, code: lookedAgain.code ?? null, afterLink });
  step("worker_log_through_the_link_restart", await workerLog());
  check("link_restart_same_worker", same.start === first.start);
  // (a look is not a take: the window is still the task's, listed, and its next call opens none)
  check(
    "link_restart_task_keeps_its_window",
    same.windows.includes(String(b.window)) && bAgain.window === b.window && lookedAgain.outcome === "done" && afterLink.windows === 2,
  );

  // The worker stops and starts again.
  nextAdmission = Promise.withResolvers<Admission>();
  await restartWorker();
  const fresh = await nextAdmission.promise;
  await sleep(4000);
  await workerEval(CAPTURE);
  const afterRestart = await seen();
  step("after_worker_restart", { fresh, afterRestart });
  check("worker_restart_is_a_new_worker", fresh.start !== first.start);
  // (the old worker's tabs were under the debugger, where a request may be paused at its gate: closed, never adopted; only a tab that is the person's stays)
  // (the window the person only looked at, in front of the focused window, included: they pressed nothing in it)
  check("worker_restart_leaves_no_tab_of_sylos_unowned", afterRestart.tabs.length === 0);
  const bThird = await placeOf("task-b");
  const lookedThird = await call("observe", bThird);
  // (the old tabs are all gone, so the one tab Chrome lists now is the second task's)
  const bTab = (await seen()).tabs[0];
  const aThird = await placeOf("task-a");
  const lookedA = await call("observe", aThird);
  await sleep(1500);
  const end = await seen();
  step("after_watch_again", { bThird, looked: lookedThird.outcome, code: lookedThird.code ?? null, aThird, lookedA: lookedA.outcome, end });
  check("worker_restart_tasks_work_again", lookedThird.outcome === "done" && lookedA.outcome === "done");
  check("worker_restart_one_window_per_task", end.windows === 2);

  // The person clicks in the page of the task with a window of its own (the first task, now: the second took the first window when the worker started again): a
  // trusted press the page sees, which Sylo did not send. The tab is theirs: let go of, kept, no longer listed, and the task's next call is given a window of its own.
  const pressedTab = end.tabs.find((each) => each.id !== bTab?.id);
  await press(pressedTab?.id);
  await sleep(1500);
  // (the edge learns which windows the browser still lists at its next admission, as when the link comes back)
  nextAdmission = Promise.withResolvers<Admission>();
  socket?.close(1001);
  const afterTake = await nextAdmission.promise;
  await sleep(1500);
  const aFourth = await placeOf("task-a");
  const lookedFourth = await call("observe", aFourth);
  await sleep(1500);
  const afterPress = await seen();
  const takenTab = await tabInfo(pressedTab?.id);
  step("after_person_press", { pressedTab: pressedTab?.id, afterTake, aFourth, looked: lookedFourth.outcome, afterPress, takenTab, log: await workerLog() });
  check(
    "press_hands_the_tab_to_the_person",
    takenTab !== undefined &&
      !takenTab.attached &&
      !afterTake.windows.includes(String(aThird.window)) &&
      aFourth.window !== aThird.window &&
      lookedFourth.outcome === "done" &&
      afterPress.windows === 3,
  );

  // The person looks at the second task's window again (focused, its tab in front, nothing pressed) just before the tasks end: it is the task's still, and closes with it.
  const bNow = await tabInfo(bTab?.id);
  await workerEval(`chrome.windows.update(${bNow?.windowId}, { focused: true }).then(() => "ok", (error) => String(error))`);
  await sleep(2000);
  const lookedAt = await tabInfo(bTab?.id);
  step("look_before_the_end", lookedAt ?? null);
  check("look_before_the_end_keeps_the_tab_sylos", lookedAt?.attached === true);

  // The tasks end: nothing of Sylo's is left, the window the person was looking at included; only the tab they pressed in stays, theirs.
  await windows.release("task-b", true);
  await windows.release("task-a", true);
  await sleep(4000);
  const left = await seen();
  step("after_tasks_end", left);
  const keptTab = await tabInfo(pressedTab?.id);
  step("person_tab_after_tasks_end", keptTab ?? null);
  check("nothing_left_when_the_tasks_end", left.tabs.every((each) => each.id === pressedTab?.id) && keptTab !== undefined);

  const failedChecks = Object.entries(checks).filter(([, ok]) => !ok);
  if (failedChecks.length > 0 && values.before !== true) {
    throw new Error(`checks failed: ${failedChecks.map(([name]) => name).join(", ")}`);
  }
} catch (error) {
  failure = error;
  step("failed", String(error instanceof Error ? (error.stack ?? error.message) : error));
} finally {
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ ...report, checks }, null, 2));
  chrome?.kill("SIGTERM");
  socket?.close(1000);
  link.close();
  setTimeout(() => {
    rmSync(profile, { recursive: true, force: true });
    process.exit(failure === undefined ? 0 : 1);
  }, 1500);
}
