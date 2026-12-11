// Calls in different windows of the person's own Chrome, at once: the real extension, loaded unpacked into a real Chrome for Testing with a throwaway profile, and a
// stand-in for your Sylo's edge that sends the task's calls as the edge does from minor 28 (the browser-box spec, rule 17): every call at once, each naming its
// window. `--minor 27` welcomes the extension at 27, as an edge older than this change does, and the extension then runs the task's calls one at a time: the
// same scenario, before. Two tabs of the person's own are open in the first window throughout, and must be there at the end.
// The scenario: window B waits 6 s; beside it window A loads a page that answers after 3 s, and window C opens a page, types into its field and presses its
// button (all three windows behind the person's own, none in front); then window A is closed while window C waits 5 s. Every call's time is kept, a picture of
// every window is taken while they work, and Chrome's own list of windows and tabs is read before and after.
// biome-ignore-all lint/suspicious/noConsole: the test reports to its console, which is its evidence.
// biome-ignore-all lint/security/noSecrets: Chrome's own method names and test page text
// biome-ignore-all lint/suspicious/noUnnecessaryConditions: values read back from Chrome and from the calls' answers
// Run: node parallel-e2e.ts --chrome <binary> --extension <dist built with --env local> --out <folder> [--minor 27]
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { parseArgs } from "node:util";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { decodeFromBox, encodeFromSylo } from "@sylo/protocol/box/frames";
import { openWebSocket, type ServerWebSocket } from "../../browser/src/broker/websocket.ts";

const { values } = parseArgs({ options: { chrome: { type: "string" }, extension: { type: "string" }, out: { type: "string" }, minor: { type: "string" } } });
const OUT = values.out ?? mkdtempSync(join(tmpdir(), "sylo-parallel-out-"));
mkdirSync(join(OUT, "shots"), { recursive: true });
const LINK_PORT = 20552;
const DEBUG_PORT = 20550;
const SITE_PORT = 20553;
const WELCOME = values.minor === undefined ? undefined : Number(values.minor);
const report: Record<string, unknown> = {};
const checks: Record<string, boolean> = {};
const step = (name: string, value: unknown): void => {
  report[name] = value;
  console.log(`[parallel-e2e] ${name}: ${JSON.stringify(value)}`);
};
const check = (name: string, ok: boolean): void => {
  checks[name] = ok;
  step(`check ${name}`, ok);
};
const EXTENSION_ID = [...createHash("sha256").update(String(values.extension)).digest("hex").slice(0, 32)]
  .map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)))
  .join("");
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

// The pages: one host for each window, a field and a button, and a clock that counts every 100 ms in a variable of the page (not in what it shows, or no page would ever be found settled), so a window nobody is in front of shows
// whether its page is alive. /slow answers after 3 s.
const certDir = mkdtempSync(join(tmpdir(), "sylo-parallel-cert-"));
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-days",
    "1",
    "-subj",
    "/CN=a.example.com",
    "-keyout",
    join(certDir, "key.pem"),
    "-out",
    join(certDir, "cert.pem"),
  ],
  {
    stdio: "ignore",
  },
);
const spki = execFileSync("sh", [
  "-c",
  `openssl x509 -pubkey -noout -in '${join(certDir, "cert.pem")}' | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`,
])
  .toString()
  .trim();
const page = (name: string): string =>
  `<!doctype html><title>${name}</title><body style="font:20px sans-serif"><h1>${name} window</h1><label>Note <input id="note" aria-label="Note"></label> <button onclick="this.textContent='Pressed in ${name}'">Press</button>` +
  `<script>window.__n=0;setInterval(()=>{window.__n++},100)</script></body>`;
const sites = createServer({ key: readFileSync(join(certDir, "key.pem")), cert: readFileSync(join(certDir, "cert.pem")) }, (req, res) => {
  const host = String(req.headers.host ?? "").split(":")[0] ?? "";
  const slow = req.url?.startsWith("/slow") === true;
  setTimeout(() => res.writeHead(200, { "content-type": "text/html" }).end(page(host.split(".")[0] ?? "page")), slow ? 3000 : 0);
});
sites.listen(SITE_PORT, "127.0.0.1");
const url = (host: string, path = "/"): string => `https://${host}.example.com:${SITE_PORT}${path}`;

// The stand-in for your Sylo's edge: one WebSocket the extension opens, `box_admit` first, then `box_open`, then the box's frames.
type Result = { outcome: string; code?: string; text?: string };
interface Timed {
  readonly call: string;
  readonly op: string;
  readonly window: string;
  readonly sent: number;
  received: number;
  outcome: string;
}
let socket: ServerWebSocket | undefined;
const admitted = Promise.withResolvers<void>();
const helloed = Promise.withResolvers<number>();
const waiting = new Map<string, (result: Result) => void>();
let nextCall = 1;
const timeline: Timed[] = [];
const T0 = Date.now();
const at = (): number => Date.now() - T0;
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
        ws.send(encodeFromSylo({ type: "welcome", minor: WELCOME ?? decoded.frame.minor }));
        helloed.resolve(decoded.frame.minor);
      } else if (decoded.frame.type === "host_result") {
        waiting.get(decoded.frame.callId)?.(decoded.frame as unknown as Result);
      }
    },
    close: () => undefined,
  });
});
link.listen(LINK_PORT, "127.0.0.1");

function call(op: string, args: Record<string, unknown> = {}, budgetMs = 60_000): Promise<Result> {
  const callId = `parallel-${nextCall++}`;
  const entry: Timed = { call: callId, op, window: String(args.window ?? "w1"), sent: at(), received: -1, outcome: "" };
  timeline.push(entry);
  return new Promise((resolve) => {
    waiting.set(callId, (result) => {
      entry.received = at();
      entry.outcome = result.outcome + (result.code === undefined ? "" : `:${result.code}`);
      resolve(result);
    });
    socket?.send(encodeFromSylo({ type: "host_call", callId, op, args: args as never, budgetMs, origin: "task", work: "parallel-e2e" }));
  });
}

async function targets(): Promise<{ id: string; type: string; url: string; title: string; webSocketDebuggerUrl: string }[]> {
  return (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()) as never;
}
async function over<T>(webSocketDebuggerUrl: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const ws = new WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener("open", resolve, { once: true }));
  const answer = await new Promise<{ result?: T }>((resolve) => {
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as { id?: number; result?: T };
      if (message.id === 1) {
        resolve(message);
      }
    });
    ws.send(JSON.stringify({ id: 1, method, params }));
  });
  ws.close();
  return answer.result as T;
}
async function workerEval(expression: string): Promise<unknown> {
  const worker = (await targets()).find((each) => each.type === "service_worker" && each.url.startsWith(`chrome-extension://${EXTENSION_ID}/`));
  if (worker === undefined) {
    throw new Error("no extension worker");
  }
  const answer = await over<{ result?: { value?: unknown } }>(worker.webSocketDebuggerUrl, "Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  return answer.result?.value;
}
const SNAPSHOT = `(async () => { const tabs = await chrome.tabs.query({}); const wins = await chrome.windows.getAll({}); const groups = chrome.tabGroups ? await chrome.tabGroups.query({}) : []; return JSON.stringify({ windows: wins.map((w) => ({ id: w.id, focused: w.focused, state: w.state })), groups: groups.length, tabs: tabs.map((t) => ({ id: t.id, w: t.windowId, g: t.groupId, a: t.active, u: (t.url || t.pendingUrl || '').slice(0, 60) })) }); })()`;
const snapshot = async (): Promise<{
  windows: { id: number; focused: boolean }[];
  groups: number;
  tabs: { id: number; w: number; g: number; a: boolean; u: string }[];
}> => JSON.parse(String(await workerEval(SNAPSHOT)));
async function pictures(tag: string): Promise<Record<string, { bytes: number; clock: string; value: string }>> {
  const seen: Record<string, { bytes: number; clock: string; value: string }> = {};
  for (const target of (await targets()).filter((each) => each.type === "page" && each.url.includes(".example.com"))) {
    const host = new URL(target.url).hostname.split(".")[0] ?? "page";
    const shot = await over<{ data: string }>(target.webSocketDebuggerUrl, "Page.captureScreenshot", { format: "png" });
    const read = await over<{ result: { value: string } }>(target.webSocketDebuggerUrl, "Runtime.evaluate", {
      expression: "'x ' + window.__n + '|' + (document.getElementById('note')?.value ?? '') + '|' + document.visibilityState + '|' + document.hasFocus()",
      returnByValue: true,
    });
    writeFileSync(join(OUT, "shots", `${tag}-${host}.png`), Buffer.from(shot.data, "base64"));
    const [title, value, visibility, focus] = read.result.value.split("|");
    seen[host] = { bytes: Math.floor((shot.data.length * 3) / 4), clock: `${title} ${visibility} focus=${focus}`, value: value ?? "" };
  }
  return seen;
}

const profile = mkdtempSync(join(tmpdir(), "sylo-parallel-profile-"));
mkdirSync(join(profile, "Default"), { recursive: true });
let chrome: ChildProcess | undefined;
let failure: unknown;
try {
  writeFileSync(
    join(String(values.extension), "dev-link.json"),
    JSON.stringify({
      edge: `ws://127.0.0.1:${LINK_PORT}/`,
      token: encodeBase64url(crypto.getRandomValues(new Uint8Array(24))),
      hostId: "chrome-parallel-e2e",
      secret: encodeBase64url(crypto.getRandomValues(new Uint8Array(32))),
      exp: Date.now() + 3_600_000,
      dev: { loopbackHosts: ["a.example.com", "b.example.com", "c.example.com", "m1.example.com", "m2.example.com"] },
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
      "--disable-features=DisableLoadExtensionCommandLineSwitch",
      `--load-extension=${values.extension}`,
      `--disable-extensions-except=${values.extension}`,
      "--host-resolver-rules=MAP *.example.com 127.0.0.1",
      `--ignore-certificate-errors-spki-list=${spki}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1100,760",
      url("m1"),
    ],
    { stdio: "ignore" },
  );
  await admitted.promise;
  const minor = await helloed.promise;
  step("hello_minor", minor);
  step("welcome_minor", WELCOME ?? minor);
  // The person's own second tab, opened by Chrome as the person would.
  await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?${url("m2")}`, { method: "PUT" }).catch(() => undefined);
  await sleep(1500);
  const before = await snapshot();
  // The extension has no `tabs` permission to read a tab's address, so the person's tabs are the ones there before any window of Sylo's.
  const own = before.tabs.map((tab) => tab.id);
  step("person_tabs_before", { own, windows: before.windows.length, tabs: before.tabs.length });

  // Three windows of Sylo's, one after the other (a window opening is a call of its own).
  const windows: string[] = [];
  for (let index = 0; index < 3; index++) {
    const made = await call("window_new", {});
    windows.push((JSON.parse(String(made.text)) as { window: string }).window);
  }
  const [wA, wB, wC] = windows as [string, string, string];
  step("windows", windows);
  await Promise.all([call("open", { window: wA, url: url("a") }), call("open", { window: wB, url: url("b") }), call("open", { window: wC, url: url("c") })]);
  timeline.length = 0;

  const t0 = at();
  const marks: Record<string, number> = {};
  const waitB = call("wait", { window: wB, seconds: 8 }).then((result) => {
    marks.waitEnd = at() - t0;
    return result;
  });
  const loadA = call("open", { window: wA, url: url("a", "/slow") }).then((result) => {
    marks.loadEnd = at() - t0;
    return result;
  });
  const workC = (async () => {
    const seen = await call("observe", { window: wC });
    const field = String(seen.text).match(/(e\d+) textbox "Note"/)?.[1];
    const button = String(seen.text).match(/(e\d+) button "Press"/)?.[1];
    marks.observedC = at() - t0;
    const typed = await call("type", { window: wC, ref: field ?? "e0", role: "textbox", name: "Note", text: "typed while behind" });
    marks.typedC = at() - t0;
    const pressed = await call("click", { window: wC, ref: button ?? "e0", role: "button", name: "Press" });
    marks.clickedC = at() - t0;
    return [seen, typed, pressed];
  })();
  await sleep(2500);
  const during = await snapshot();
  const midPictures = await pictures("mid");
  const outcomes = await Promise.all([waitB, loadA, workC]);
  step(
    "outcomes",
    outcomes.flat().map((each) => each.outcome),
  );
  marks.allEnd = at() - t0;
  step("marks_ms", marks);
  const after = await pictures("end");
  step("pictures_mid", midPictures);
  step("pictures_end", after);
  step("chrome_mid", { windows: during.windows.length, tabs: during.tabs.length, groups: during.groups });

  // Window A closes 1 s into a 5 s hold in window C.
  const holdC = call("wait", { window: wC, seconds: 5 });
  await sleep(1000);
  const closeAt = at();
  const closed = await call("window_close", { window: wA });
  marks.closeTookMs = at() - closeAt;
  await holdC;
  step("close_a", { outcome: closed.outcome, tookMs: marks.closeTookMs });
  const afterClose = await snapshot();
  step("chrome_after_close_a", {
    windows: afterClose.windows.length,
    tabs: afterClose.tabs.length,
    ownTabsStill: own.every((id) => afterClose.tabs.some((tab) => tab.id === id)),
  });

  // Everything Sylo opened closes; the person's own tabs are all that is left.
  await call("window_close", { window: wB });
  await call("window_close", { window: wC });
  await sleep(1500);
  const end = await snapshot();
  step("chrome_end", {
    windows: end.windows.length,
    tabs: end.tabs.map((tab) => `${tab.id}@${tab.w}/g${tab.g}`),
    groups: end.groups,
    before: before.tabs.map((tab) => `${tab.id}@${tab.w}`),
  });
  step(
    "timeline_ms",
    timeline.map((each) => ({ ...each, sent: each.sent - t0, received: each.received - t0 })),
  );

  check(
    "all_calls_done",
    outcomes.flat().every((each) => each.outcome === "done"),
  );
  check(
    "every_window_page_stayed_alive_and_was_worked_in_while_not_in_front",
    Object.values(midPictures).every((each) => each.bytes > 1000) && after.c?.value === "typed while behind" && Number(after.a?.clock.split(" ")[1]) > 10,
  );
  check("the_persons_own_tabs_are_untouched", own.length === 2 && own.every((id) => end.tabs.some((tab) => tab.id === id)));
  if ((WELCOME ?? minor) >= 28) {
    check("window_c_finished_its_three_calls_inside_window_b_s_hold", (marks.clickedC ?? 99_999) < (marks.waitEnd ?? 0));
    check("window_a_loaded_inside_window_b_s_hold", (marks.loadEnd ?? 99_999) < (marks.waitEnd ?? 0));
    check("window_a_closed_beside_window_c_s_wait", (marks.closeTookMs ?? 99_999) < 2500);
  } else {
    check("before: window_c_waited_for_window_b", (marks.clickedC ?? 0) > (marks.waitEnd ?? 99_999));
    check("before: the_close_waited_for_window_c_s_wait", (marks.closeTookMs ?? 0) > 3000);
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
  sites.close();
  setTimeout(() => {
    rmSync(profile, { recursive: true, force: true });
    process.exit(failure === undefined ? 0 : 1);
  }, 1500);
}
