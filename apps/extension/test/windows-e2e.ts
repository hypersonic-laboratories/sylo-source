// Two tasks' windows in a real Chrome for Testing, closed as the edge closes them: the extension is loaded unpacked into a throwaway profile and connects out
// to a stand-in for your Sylo's edge, which here is the edge's own `Windows` class (apps/edge/src/box/windows.ts) asking the real extension to open and
// close windows. When the last task ends no tab group of Sylo's may be left, and the next task starts afresh. Chrome's own list of tab groups is read every
// 2 s until none is left, which is the evidence. `--old-edge` asks as the edge did before it closed the first window with the last task.
// biome-ignore-all lint/suspicious/noConsole: the test reports to its console, which is its evidence.
// Run: node windows-e2e.ts --chrome <binary> --extension <dist built with --env local> --out <folder> [--old-edge]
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
import { Windows } from "../../edge/src/box/windows.ts";

const { values } = parseArgs({
  options: { chrome: { type: "string" }, extension: { type: "string" }, out: { type: "string" }, "old-edge": { type: "boolean" } },
});
const OUT = values.out ?? mkdtempSync(join(tmpdir(), "sylo-windows-out-"));
mkdirSync(OUT, { recursive: true });
const LINK_PORT = 20542;
const DEBUG_PORT = 20540;
const inChrome = values["old-edge"] !== true;
const report: Record<string, unknown> = {};
const checks: Record<string, boolean> = {};
const step = (name: string, value: unknown): void => {
  report[name] = value;
  console.log(`[windows-e2e] ${name}: ${JSON.stringify(value)}`);
};
const check = (name: string, ok: boolean): void => {
  checks[name] = ok;
  step(`check ${name}`, ok);
};
// The id Chrome gives an unpacked extension: the first 32 hex digits of the SHA-256 of its path, as the letters a to p.
const EXTENSION_ID = [
  ...createHash("sha256")
    .update(realpathSync(String(values.extension)))
    .digest("hex")
    .slice(0, 32),
]
  .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
  .join("");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The stand-in for your Sylo's edge: one WebSocket the extension opens, `box_admit` first, then `box_open`, then the box's frames.
type Result = { outcome: string; code?: string; text?: string };
let socket: ServerWebSocket | undefined;
const admitted = Promise.withResolvers<void>();
const helloed = Promise.withResolvers<number>();
const waiting = new Map<string, (result: Result) => void>();
let nextCall = 1;
const link = createHttpServer((_, res) => res.writeHead(426).end());
link.on("upgrade", (req: IncomingMessage, raw: Duplex, head: Buffer) => {
  const ws = openWebSocket(raw, head, String(req.headers["sec-websocket-key"]), "sylo.host.chrome", 1 << 20);
  socket = ws;
  ws.listen({
    message: (data) => {
      const text = typeof data === "string" ? data : new TextDecoder().decode(data);
      if ((JSON.parse(text) as { type?: string }).type === "box_admit") {
        admitted.resolve();
        ws.send('{"v":1,"type":"box_open"}');
        return;
      }
      const decoded = decodeFromBox(text);
      if (!decoded.ok) {
        return;
      }
      if (decoded.frame.type === "hello") {
        ws.send(encodeFromSylo({ type: "welcome", minor: decoded.frame.minor }));
        helloed.resolve(decoded.frame.minor);
      } else if (decoded.frame.type === "host_result") {
        waiting.get(decoded.frame.callId)?.(decoded.frame as unknown as Result);
      }
    },
    close: () => undefined,
  });
});
link.listen(LINK_PORT, "127.0.0.1");

function call(op: string, args: Record<string, unknown> = {}): Promise<Result> {
  const callId = `windows-${nextCall++}`;
  return new Promise((resolve) => {
    waiting.set(callId, resolve);
    socket?.send(encodeFromSylo({ type: "host_call", callId, op, args: args as never, budgetMs: 30_000, origin: "task", work: "windows-e2e" }));
  });
}

// Chrome's DevTools for the extension's worker: what Chrome says of the tab groups, as the person's Chrome shows them.
async function workerEval(expression: string): Promise<unknown> {
  let worker: { type: string; url: string; webSocketDebuggerUrl: string } | undefined;
  for (let attempt = 0; attempt < 10 && worker === undefined; attempt++) {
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
const SNAPSHOT = `(async () => { const groups = await chrome.tabGroups.query({}); const tabs = await chrome.tabs.query({}); return JSON.stringify({ groups: groups.length, tabsInGroups: tabs.filter((each) => each.groupId !== -1).length, windows: new Set(tabs.filter((each) => each.groupId !== -1).map((each) => each.windowId)).size }); })()`;
const snapshot = async (): Promise<{ groups: number; tabsInGroups: number; windows: number }> => JSON.parse(String(await workerEval(SNAPSHOT)));

// The person, as Chrome's own DevTools endpoint stands in for one: it activates a tab (the browser-level `Target.activateTarget`), which is what a click on the tab
// does, through no API of the extension's. Every event the extension then sees is Chrome's own.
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
type TabFact = { id: number; windowId: number; groupId: number; active: boolean };
const tabsOfSylo = async (): Promise<TabFact[]> =>
  (
    JSON.parse(
      String(
        await workerEval(
          `(async () => JSON.stringify((await chrome.tabs.query({})).map((each) => ({ id: each.id, windowId: each.windowId, groupId: each.groupId, active: each.active }))))()`,
        ),
      ),
    ) as TabFact[]
  ).filter((each) => each.groupId !== -1);
const tabAlive = async (id: number): Promise<boolean> => String(await workerEval(`chrome.tabs.get(${id}).then(() => "yes", () => "no")`)) === "yes";
/** The DevTools target id of a tab, from the extension's own debugger list. */
const targetOf = async (tabId: number): Promise<string> =>
  String(await workerEval(`chrome.debugger.getTargets().then((all) => (all.find((each) => each.tabId === ${tabId}) || {}).id || "")`));

const profile = mkdtempSync(join(tmpdir(), "sylo-windows-profile-"));
mkdirSync(join(profile, "Default"), { recursive: true });
let chrome: ChildProcess | undefined;
let failure: unknown;
try {
  writeFileSync(
    join(String(values.extension), "dev-link.json"),
    JSON.stringify({
      edge: `ws://127.0.0.1:${LINK_PORT}/`,
      token: encodeBase64url(crypto.getRandomValues(new Uint8Array(24))),
      hostId: "chrome-windows-e2e",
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
  await admitted.promise;
  const minor = await helloed.promise;
  step("hello_minor", minor);

  // The edge's Windows, asking the real extension. Two tasks: the first has the first window, the second a window of its own.
  const kept = new Map<string, unknown>();
  const windows = new Windows({
    kept: { get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value), delete: (key) => kept.delete(key) },
    start: () => "windows-e2e",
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
  const placeOf = async (run: string): Promise<Record<string, unknown>> => {
    const window = await windows.of(run);
    return typeof window === "string" ? {} : window;
  };
  const poll = async (label: string, until: (seen: number) => boolean): Promise<number[]> => {
    const seen: number[] = [];
    for (let at = 0; at < 10; at++) {
      const now = await snapshot();
      seen.push(now.groups);
      step(`${label} at ${at * 2}s`, now);
      if (until(seen.at(-1) as number)) {
        break;
      }
      await sleep(2000);
    }
    return seen;
  };

  const first = await placeOf("task-a");
  const second = await placeOf("task-b");
  const looked = [await call("observe", first), await call("observe", second)];
  const open = await snapshot();
  step("two_tasks_open", { first, second, open, looked: looked.map((each) => each.outcome) });
  check("two_tasks_have_a_window_and_a_group_each", first.window === undefined && typeof second.window === "string" && open.groups === 2 && open.windows === 2);

  await windows.release("task-b", inChrome);
  const afterSecond = await snapshot();
  step("after_the_second_task_ended", afterSecond);
  check("the_second_tasks_window_closed_and_the_first_stays_for_the_task_holding_it", afterSecond.groups === 1);

  await windows.release("task-a", inChrome);
  const log = await poll("tab_groups_after_the_last_task_ended", (seen) => seen === 0);
  step("tab_groups_every_2s_after_the_last_task_ended", log);
  if (inChrome) {
    check("no_tab_group_is_left_when_the_last_task_ends", log.at(-1) === 0 && (await snapshot()).tabsInGroups === 0);
    // The next task starts afresh: the first window, a blank page, a group of its own; and it closes with its task.
    const third = await placeOf("task-c");
    const looks = await call("observe", third);
    const again = await snapshot();
    step("next_task", { third, outcome: looks.outcome, again });
    check("the_next_task_starts_afresh_in_the_first_window", Object.keys(third).length === 0 && looks.outcome === "done" && again.groups === 1);
    await windows.release("task-c", inChrome);
    check("and_leaves_nothing_when_it_ends", (await poll("tab_groups_after_the_next_task", (left) => left === 0)).at(-1) === 0);

    // The person uses a tab of Sylo's. Whatever Sylo then does to end its task, that tab and its window stay (Chrome itself reports the person's act; none is faked).
    await workerEval(
      `(globalThis.__seen = [], chrome.windows.onFocusChanged.addListener((id) => globalThis.__seen.push(["focus", id])), chrome.tabs.onActivated.addListener((info) => globalThis.__seen.push(["activated", info.tabId, info.windowId])), "ok")`,
    );
    const personRun = await placeOf("task-p");
    await call("observe", personRun);
    await sleep(2500);
    const mine = await tabsOfSylo();
    step("person_case_tabs", mine);
    const taken = mine[0];
    if (taken === undefined) {
      throw new Error("no tab of Sylo's to take");
    }
    const target = await targetOf(taken.id);
    step("person_case_target", target.length > 0);
    await browserCdp("Target.activateTarget", { targetId: target });
    await sleep(2000);
    const seen = JSON.parse(String(await workerEval(`JSON.stringify(globalThis.__seen)`))) as unknown[][];
    step("person_case_events_chrome_sent", seen);
    const personSeen = seen.some((each) => each[0] === "focus" || each[0] === "activated");
    check("chrome_sent_an_event_for_the_person_taking_the_tab", personSeen);
    await windows.release("task-p", inChrome);
    await sleep(1500);
    check("the_tab_the_person_took_survives_the_task_ending", await tabAlive(taken.id));
    const after = await tabsOfSylo();
    step("person_case_after_release", after);
    // The next task does not go into the window the person is using.
    const nextRun = await placeOf("task-n");
    await call("observe", nextRun);
    const next = (await tabsOfSylo()).filter((each) => each.id !== taken.id);
    step("person_case_next_task", { nextRun, next });
    check("the_next_task_has_a_window_of_its_own", next.length > 0 && next.every((each) => each.windowId !== taken.windowId));
    await windows.release("task-n", inChrome);
    await sleep(1500);
    check("and_ending_it_leaves_the_persons_tab_still", await tabAlive(taken.id));
    await workerEval(`chrome.tabs.remove(${taken.id}).then(() => "gone", () => "gone")`);

    // A tab the person opened from a page of Sylo's (no command of Sylo's was acting on it) is theirs, and survives the task's end.
    const childRun = await placeOf("task-q");
    await call("observe", childRun);
    await sleep(3000);
    const opener = (await tabsOfSylo())[0];
    if (opener === undefined) {
      throw new Error("no opener tab");
    }
    const childRaw = await workerEval(
      `chrome.tabs.create({ url: "about:blank", openerTabId: ${opener.id}, windowId: ${opener.windowId}, active: false }).then((tab) => String(tab.id), (error) => "error " + error)`,
    );
    const child = Number(childRaw);
    step("child_created", childRaw);
    await sleep(1500);
    step("child_case", { opener: opener.id, child });
    await windows.release("task-q", inChrome);
    await sleep(1500);
    check("a_tab_opened_from_a_page_of_sylos_with_no_command_acting_survives_the_task_ending", await tabAlive(child));
    await workerEval(`chrome.tabs.remove(${child}).then(() => "gone", () => "gone")`);

    // The extension's worker starts again over a tab the person took: what it recovers does not close it.
    const restartRun = await placeOf("task-r");
    await call("observe", restartRun);
    await sleep(2500);
    const held = (await tabsOfSylo())[0];
    if (held === undefined) {
      throw new Error("no tab for the restart case");
    }
    await browserCdp("Target.activateTarget", { targetId: await targetOf(held.id) });
    await sleep(2000);
    const targets = (await browserCdp("Target.getTargets")).result?.targetInfos as { targetId: string; type: string }[];
    const attachedTo = await browserCdp("Target.attachToTarget", { targetId: targets.find((each) => each.type === "page")?.targetId, flatten: true });
    const session = String(attachedTo.result?.sessionId);
    await browserCdp("ServiceWorker.enable", {}, session);
    await sleep(1500);
    const version = [...browserSocket.versions.entries()].find(
      ([, each]) => String(each.scriptURL).startsWith(`chrome-extension://${EXTENSION_ID}/`) && each.status === "activated",
    )?.[0];
    const stopped = await browserCdp("ServiceWorker.stopWorker", { versionId: version }, session);
    step("restart_case_stop_worker", { version: version !== undefined, error: stopped.error ?? null });
    await sleep(2500);
    await browserCdp("Target.createTarget", { url: `chrome-extension://${EXTENSION_ID}/popup.html` });
    await sleep(8000);
    check("the_worker_did_start_again_(its_memory_is_new)", String(await workerEval(`String(globalThis.__seen)`)) === "undefined");
    check("the_tab_the_person_took_survives_a_restart_of_the_worker", await tabAlive(held.id));
    await workerEval(`chrome.tabs.remove(${held.id}).then(() => "gone", () => "gone")`);
  } else {
    check("before: the_first_window_stays_after_its_task_ends", log.at(-1) === 1);
  }
  const failedChecks = Object.entries(checks).filter(([, ok]) => !ok);
  if (failedChecks.length > 0) {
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
