// The person's Enter through the sealed view submits a form, in a real Chrome for Testing: a headless page with a form, text typed the way the view
// types it, and Enter sent as the view sends it (`keyEvents`). The old shape, a `rawKeyDown` carrying text, is sent as well: the form must stay.
// Run: node enter-form.ts --chrome <binary> [--port 20540] [--site-port 20541]
import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { keyEvents } from "../src/views.ts";

const { values } = parseArgs({ options: { chrome: { type: "string" }, port: { type: "string" }, "site-port": { type: "string" } } });
const chromePath = values.chrome ?? "";
const DEBUG_PORT = Number(values.port ?? "20540");
const SITE_PORT = Number(values["site-port"] ?? "20541");
const FORM = [
  "<title>form</title>",
  '<form action="/submitted" method="get">',
  '<input id="q" name="q" autofocus>',
  // biome-ignore lint/security/noSecrets: markup.
  '<button type="submit">Go</button>',
  "</form>",
].join("");
// biome-ignore lint/security/noSecrets: a page script.
const FOCUS = ["document", 'querySelector("input")', "focus()"].join(".");
const submitted: string[] = [];
const checks: [string, boolean][] = [];
const check = (name: string, passed: boolean): void => {
  checks.push([name, passed]);
  // biome-ignore lint/suspicious/noConsole: the test's output is its console.
  console.log(`[enter-form] check ${passed ? "ok" : "FAILED"} ${name}`);
};
const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const site = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${SITE_PORT}`);
  if (url.pathname === "/submitted") {
    submitted.push(url.searchParams.get("q") ?? "");
    res.setHeader("content-type", "text/html");
    res.end("<title>done</title><p>done</p>");
    return;
  }
  res.setHeader("content-type", "text/html");
  res.end(FORM);
});
await new Promise<void>((resolve) => site.listen(SITE_PORT, "127.0.0.1", resolve));

const profile = mkdtempSync(join(tmpdir(), "sylo-enter-profile-"));
const chrome: ChildProcess = spawn(
  chromePath,
  [
    "--headless=new",
    `--remote-debugging-port=${DEBUG_PORT}`,
    `--user-data-dir=${profile}`,
    "--use-mock-keychain",
    "--password-store=basic",
    "--no-first-run",
    "--no-default-browser-check",
    ...(process.platform === "linux" ? ["--no-sandbox"] : []),
    "about:blank",
  ],
  { stdio: "ignore" },
);

async function endpoint(): Promise<string> {
  for (let tries = 0; tries < 60; tries += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
      return ((await response.json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl;
    } catch {
      await pause(250);
    }
  }
  throw new Error("the browser did not start");
}

try {
  const socket = new WebSocket(await endpoint());
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  let next = 0;
  const waiting = new Map<number, (value: { result?: Record<string, unknown>; error?: unknown }) => void>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { id?: number; result?: Record<string, unknown>; error?: unknown };
    if (message.id !== undefined) {
      waiting.get(message.id)?.(message);
    }
  });
  const send = async (method: string, params: Record<string, unknown>, sessionId?: string): Promise<Record<string, unknown>> => {
    next += 1;
    const id = next;
    const answer = new Promise<{ result?: Record<string, unknown>; error?: unknown }>((resolve) => waiting.set(id, resolve));
    socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    const message = await answer;
    if (message.error !== undefined) {
      throw new Error(`${method}: ${JSON.stringify(message.error)}`);
    }
    return message.result ?? {};
  };
  const open = async (): Promise<string> => {
    const { targetId } = (await send("Target.createTarget", { url: `http://127.0.0.1:${SITE_PORT}/` })) as { targetId: string };
    const { sessionId } = (await send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    await pause(500);
    await send("Runtime.evaluate", { expression: FOCUS }, sessionId);
    return sessionId;
  };
  const type = async (sessionId: string, text: string): Promise<void> => void (await send("Input.insertText", { text }, sessionId));
  const press = async (tab: string, list: Record<string, unknown>[]): Promise<void> => {
    for (const params of list) {
      await send("Input.dispatchKeyEvent", params, tab);
    }
  };

  // The old shape: the key reaches the page with its character on a rawKeyDown, which no form takes as Enter.
  const old = await open();
  await type(old, "old-shape");
  await press(old, [
    { type: "rawKeyDown", key: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
    { type: "keyUp", key: "Enter", windowsVirtualKeyCode: 13 },
  ]);
  await pause(1000);
  check("the old rawKeyDown with text leaves the form as it is", !submitted.includes("old-shape"));

  const now = await open();
  await type(now, "hello");
  const events = keyEvents("Enter");
  check(
    "Enter is a keyDown carrying its character, then a keyUp, key and code Enter, virtual key 13",
    events.length === 2 &&
      events[0]?.type === "keyDown" &&
      events[0].text === "\r" &&
      events[0].key === "Enter" &&
      events[0].code === "Enter" &&
      events[0].windowsVirtualKeyCode === 13 &&
      events[1]?.type === "keyUp",
  );
  await press(now, events);
  for (let tries = 0; tries < 20 && !submitted.includes("hello"); tries += 1) {
    await pause(250);
  }
  check("Enter as the view sends it submits the form with the typed text", submitted.includes("hello"));
  check("the form was submitted once", submitted.filter((each) => each === "hello").length === 1);
  socket.close();
} finally {
  const exited = new Promise((resolve) => chrome.once("exit", resolve));
  chrome.kill();
  await exited;
  site.close();
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
const failed = checks.filter(([, passed]) => !passed);
// biome-ignore lint/suspicious/noConsole: the test's output is its console.
console.log(`[enter-form] ${checks.length - failed.length}/${checks.length} checks passed`);
process.exit(failed.length === 0 ? 0 : 1);
