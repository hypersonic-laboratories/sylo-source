// What the extension's tabs look like and how they behave when several tasks use them at once, in a real, headed Chrome for Testing with the
// extension's real DebuggerCdp as its service worker (fullres-worker.ts), driven the way the box's driver drives it: Target.createTarget, a session on
// the tab, Page.navigate, Input.dispatchMouseEvent, Page.captureScreenshot.
//
// Three tasks run at once, each in a tab of its own in the one window Sylo opened, while a logger in the worker counts every tab activation, window focus
// change and call that asks for either. Then the debugger is left idle until the extension lets go of it, and the next command wakes it.
//
// A headed browser needs a display: run it on a worker that has one (an owned Linux worker runs headed under xvfb; any other worker starts its own xvfb here),
// never on a machine someone is working at. Usage, as an hf-browser job:
//   node tools/scripts/hf-browser.mjs --host <worker> --include <built ext dir> --include <built old ext dir> fullres-e2e.mjs new
// where the folders are `ext-new/` and `ext-old/` (in dist/, or beside this file): a built worker (background.js) and a manifest.json, from `node test/build-fullres.mjs`.

import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { grabScreen, pageRect, savePng } from "./xwd.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
let ARM = "new";
let OUT = process.env.SYLO_E2E_OUT || join(process.env.HF_OUT_DIR || ".", "fullres-out");
const TASKS = ["Alpha", "Beta", "Gamma"];
const ROUNDS = 5;
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"}  ${name}${detail ? `  - ${detail}` : ""}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(predicate, ms) {
  const start = Date.now();
  for (;;) {
    const got = await predicate();
    if (got) return got;
    if (Date.now() - start > ms) return false;
    await sleep(100);
  }
}

function findChrome() {
  const runtimes = join(homedir(), ".local/state/jack-workspace/home-compute/runtimes");
  const candidates = [process.env.SYLO_E2E_CHROME];
  if (existsSync(runtimes)) {
    const cft = readdirSync(runtimes)
      .filter((n) => n.startsWith("chrome-for-testing-"))
      .sort()
      .pop();
    if (cft) candidates.push(join(runtimes, cft, "chrome-linux64/chrome"));
  }
  const found = candidates.filter(Boolean).find((c) => existsSync(c));
  if (!found) throw new Error("No Chrome for Testing found; set SYLO_E2E_CHROME.");
  return found;
}

const page = (name, hue) => `<!doctype html><meta charset="utf-8"><title>${name}</title>
<body style="margin:0;font:40px/1.3 system-ui,sans-serif;background:hsl(${hue} 70% 85%)">
<div id="info" style="padding:24px 24px 24px 160px"></div>
<button id="b" style="font-size:40px;margin:24px 24px 24px 160px;padding:12px 32px" onclick="window.clicks++">click me</button>
<button id="far" style="position:fixed;right:160px;bottom:160px;width:260px;height:90px;font-size:36px" onclick="window.far++">far corner</button>
<div style="position:fixed;left:0;top:0;width:120px;height:120px;background:#ff0000"></div>
<div style="position:fixed;right:0;top:0;width:120px;height:120px;background:#00ff00"></div>
<div style="position:fixed;left:0;bottom:0;width:120px;height:120px;background:#0000ff"></div>
<div style="position:fixed;right:0;bottom:0;width:120px;height:120px;background:#ff00ff"></div>
<script>
window.raf = 0; window.clicks = 0; window.far = 0;
(function loop() {
  window.raf++;
  document.getElementById('info').textContent = '${name}  viewport ' + innerWidth + 'x' + innerHeight + '  ' + document.visibilityState + '  frames=' + window.raf + '  clicks=' + window.clicks + '  far=' + window.far;
  requestAnimationFrame(loop);
})();
</script>`;

function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return { width: 0, height: 0 };
}

async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    const p = pending.get(message.id);
    if (!p) return;
    pending.delete(message.id);
    clearTimeout(p.timer);
    if (message.error) p.reject(new Error(JSON.stringify(message.error)));
    else p.resolve(message.result);
  });
  return {
    close: () => ws.close(),
    call: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const request = ++id;
        const timer = setTimeout(() => {
          pending.delete(request);
          reject(new Error(`CDP timeout: ${method}`));
        }, 30000);
        pending.set(request, { resolve, reject, timer });
        ws.send(JSON.stringify({ id: request, method, params }));
      }),
  };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  // Built by build-fullres.mjs into dist/; an hf-browser job keeps the folder where it was relative to the package, a hand run may have it beside this file.
  const extension =
    [join(HERE, `ext-${ARM}`), join(HERE, "..", "dist", `ext-${ARM}`)].find((dir) => existsSync(join(dir, "manifest.json"))) ?? join(HERE, `ext-${ARM}`);
  const chrome = findChrome();
  const work = mkdtempSync(join(tmpdir(), "s4fr-"));
  const profile = join(work, "profile");
  mkdirSync(profile, { recursive: true });

  // HTTPS test sites on this machine's loopback, for the one certificate Chrome is told to accept.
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
      "/CN=shop.example.com",
      "-keyout",
      join(work, "key.pem"),
      "-out",
      join(work, "cert.pem"),
    ],
    { stdio: "ignore" },
  );
  const spki = execFileSync("sh", [
    "-c",
    `openssl x509 -pubkey -noout -in '${join(work, "cert.pem")}' | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64`,
  ])
    .toString()
    .trim();
  const site = createServer({ key: readFileSync(join(work, "key.pem")), cert: readFileSync(join(work, "cert.pem")) }, (req, res) => {
    const u = new URL(req.url, "https://x");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page(u.searchParams.get("s") || "page", Number(u.searchParams.get("h") || 200)));
  });
  await new Promise((resolve) => site.listen(0, "127.0.0.1", resolve));
  const port = site.address().port;
  const hosts = ["shop.example.com", "news.example.net", "docs.example.org"];
  const urls = TASKS.map((name, i) => `https://${hosts[i]}:${port}/?s=${name}&h=${i * 110}`);

  const proc = spawn(
    chrome,
    [
      ...(process.env.SYLO_E2E_HEADLESS ? ["--headless=new"] : []),
      "--no-sandbox",
      "--mute-audio",
      "--use-mock-keychain",
      "--password-store=basic",
      "--no-first-run",
      "--no-default-browser-check",
      `--user-data-dir=${profile}`,
      "--remote-debugging-port=0",
      `--load-extension=${extension}`,
      `--disable-extensions-except=${extension}`,
      "--host-resolver-rules=MAP *.example.com 127.0.0.1, MAP *.example.net 127.0.0.1, MAP *.example.org 127.0.0.1",
      `--ignore-certificate-errors-spki-list=${spki}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const report = { arm: ARM, steps: {} };
  try {
    const up = await waitFor(
      () => existsSync(join(profile, "DevToolsActivePort")) && readFileSync(join(profile, "DevToolsActivePort"), "utf8").trim().split("\n"),
      30000,
    );
    if (!up) throw new Error("Chrome did not start");
    const base = `ws://127.0.0.1:${up[0]}`;
    const browser = await cdp(base + up[1]);
    // Chrome ships component extensions of its own with a /background.js worker too: ours is the one whose manifest says so.
    let sw = null;
    await waitFor(async () => {
      const candidates = (await browser.call("Target.getTargets")).targetInfos.filter(
        (t) => t.type === "service_worker" && t.url.startsWith("chrome-extension://"),
      );
      for (const candidate of candidates) {
        const session = await cdp(`${base}/devtools/page/${candidate.targetId}`);
        const name = (await session.call("Runtime.evaluate", { expression: "chrome.runtime.getManifest().name", returnByValue: true }).catch(() => ({}))).result
          ?.value;
        if (typeof name === "string" && name.startsWith("Sylo fullres test")) {
          sw = session;
          return true;
        }
        session.close();
      }
      return false;
    }, 20000);
    if (!sw) throw new Error("the extension's worker never started");
    const evaluate = async (expression) => {
      const r = await sw.call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails.text));
      return r.result?.value;
    };
    // The worker's own door: every command goes through DebuggerCdp.send, exactly as the box's driver's does.
    const send = (method, params, sessionId, person = true) =>
      evaluate(
        `cdp.send(${JSON.stringify(method)}, ${JSON.stringify(params ?? {})}, ${JSON.stringify({ ...(sessionId ? { sessionId } : {}), person })}).then((r) => JSON.stringify(r ?? null))`,
      ).then((s) => JSON.parse(s));
    // The worker's module is large: its target exists before its last line has run.
    await waitFor(async () => (await sw.call("Runtime.evaluate", { expression: "typeof cdp", returnByValue: true })).result?.value === "object", 15000);
    console.log("worker:", await evaluate("JSON.stringify({ boot: globalThis.bootError ?? null, wrap: globalThis.wrapError ?? null })"));
    check("the worker is up and holds the real DebuggerCdp", (await evaluate("typeof cdp.send")) === "function");
    report.chrome = await evaluate("navigator.userAgent");
    report.displays = await evaluate("chrome.system.display.getInfo().then((d) => d.map((x) => `${x.workArea.width}x${x.workArea.height}`))");
    report.permissions = await evaluate("chrome.runtime.getManifest().permissions");

    await evaluate("chrome.windows.getAll().then((ws) => chrome.windows.update(ws[0].id, { left: 10, top: 10, width: 1280, height: 800 })).catch(() => null)");
    const ownerId = await evaluate("chrome.windows.getAll().then((ws) => ws[0].id)");
    const ownerView = `(async () => { const w = await chrome.windows.get(${ownerId}, { populate: true }); const a = w.tabs.find((t) => t.active); return { windowId: w.id, activeTab: a && a.id, bounds: [w.left, w.top, w.width, w.height].join(',') }; })()`;
    const before = await evaluate(ownerView);
    const marks = await evaluate("seen.length");

    // Each task: a tab, a session on it, and what the box's driver turns on at once (focus emulation, Page.enable) before it navigates.
    const tasks = [];
    for (let i = 0; i < TASKS.length; i++) {
      const { targetId } = await send("Target.createTarget", { url: "about:blank", newWindow: i === 0 });
      const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
      await send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId);
      await send("Page.enable", {}, sessionId);
      await send("Page.navigate", { url: urls[i] }, sessionId);
      tasks.push({ name: TASKS[i], targetId, sessionId, url: urls[i] });
    }
    for (const t of tasks) {
      const ready = await waitFor(
        async () =>
          (
            await send(
              "Runtime.evaluate",
              { expression: "document.readyState === 'complete' && !!document.getElementById('b')", returnByValue: true },
              t.sessionId,
            )
          ).result?.value === true,
        20000,
      );
      check(`${t.name}: the page loads`, !!ready);
    }
    const afterOpen = await evaluate(ownerView);
    const duringOpens = JSON.parse(await evaluate(`JSON.stringify(seen.slice(${marks}).map((e) => e.name))`));
    report.steps.duringOpens = duringOpens;
    check(
      "opening three tasks' tabs leaves the person's window, tab and bounds as they were",
      JSON.stringify(afterOpen) === JSON.stringify(before),
      `${JSON.stringify(before)} -> ${JSON.stringify(afterOpen)}`,
    );

    const infos = JSON.parse(
      await evaluate(
        `chrome.tabs.query({}).then((ts) => JSON.stringify(ts.map((t) => ({ id: t.id, windowId: t.windowId, active: t.active, discardable: t.autoDiscardable, url: t.url }))))`,
      ),
    );
    const mine = infos.filter((t) => urls.some((u) => t.url === u));
    report.steps.tabs = mine;
    const agentWindowId = mine[0]?.windowId;
    check(
      "the three tasks share the one window Sylo opened, which is not the person's",
      mine.length === 3 && new Set(mine.map((t) => t.windowId)).size === 1 && agentWindowId !== before.windowId,
    );
    check(
      "only one of their tabs is the front tab of that window; the other two are in the background",
      mine.filter((t) => t.active).length === 1,
      JSON.stringify(mine.map((t) => t.active)),
    );
    const win = await evaluate(`chrome.windows.get(${agentWindowId})`);
    report.steps.window = { width: win.width, height: win.height, focused: win.focused };
    check(
      "that window is small and unfocused, in the corner",
      win.width <= 900 && win.height <= 700 && win.focused === false,
      JSON.stringify(report.steps.window),
    );
    check(
      "its tabs are kept from being discarded",
      mine.every((t) => t.discardable === false),
      JSON.stringify(mine.map((t) => t.discardable)),
    );

    // --- which command, if any, makes Chrome move window focus: reported, not asserted, because the answer is the platform's (X11 without a window manager
    // gives the keyboard to the window of a tab that is clicked; macOS does not move the key window for a synthesized event) ---------
    {
      const pr = {};
      const probe = async (label, t, fn) => {
        const from = await evaluate("seen.length");
        await fn(t);
        await sleep(300);
        pr[label] = JSON.parse(await evaluate(`JSON.stringify(seen.slice(${from}).map((e) => e.name))`));
      };
      const press = async (t) => {
        await send("Input.dispatchMouseEvent", { type: "mousePressed", x: 100, y: 100, button: "left", clickCount: 1 }, t.sessionId);
        await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: 100, y: 100, button: "left", clickCount: 1 }, t.sessionId);
      };
      for (const [which, t] of [
        ["background tab", tasks[1]],
        ["front tab", tasks[0]],
      ]) {
        await probe(`${which}: Page.navigate`, t, (x) => send("Page.navigate", { url: `${x.url}&probe=1` }, x.sessionId));
        await sleep(500);
        await probe(`${which}: Page.captureScreenshot`, t, (x) => send("Page.captureScreenshot", { format: "jpeg", quality: 50 }, x.sessionId));
        await probe(`${which}: Input.mouseMoved`, t, (x) => send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 100, y: 100 }, x.sessionId));
        await probe(`${which}: Input.mousePressed+Released`, t, press);
        await probe(`${which}: Input.dispatchKeyEvent`, t, (x) => send("Input.dispatchKeyEvent", { type: "keyDown", key: "a", text: "a" }, x.sessionId));
      }
      report.steps.focusProbe = pr;
      console.log("focus probe:", JSON.stringify(pr));
    }

    // --- three tasks at once ----------------------------------------------------
    // The debugger stays on for the whole of this and the looking at the window after it; it is let go of only when the test shortens the wait.
    await evaluate("globalThis.idleMs = 600000");
    const mark = await evaluate("seen.length");
    const shots = TASKS.map(() => []);
    const errors = TASKS.map(() => []);
    const started = Date.now();
    await Promise.all(
      tasks.map(async (t, i) => {
        for (let round = 0; round < ROUNDS; round++) {
          try {
            await send("Page.navigate", { url: `${t.url}&r=${round}` }, t.sessionId);
            await waitFor(
              async () =>
                (
                  await send(
                    "Runtime.evaluate",
                    { expression: "document.readyState === 'complete' && !!document.getElementById('b')", returnByValue: true },
                    t.sessionId,
                  )
                ).result?.value === true,
              20000,
            );
            const rect = (
              await send(
                "Runtime.evaluate",
                {
                  expression: "(() => { const r = document.getElementById('b').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()",
                  returnByValue: true,
                },
                t.sessionId,
              )
            ).result.value;
            for (let n = 0; n < 2; n++) {
              await send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect[0], y: rect[1], button: "left", clickCount: 1 }, t.sessionId);
              await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect[0], y: rect[1], button: "left", clickCount: 1 }, t.sessionId);
            }
            const farAt = (
              await send(
                "Runtime.evaluate",
                {
                  expression: "(() => { const r = document.getElementById('far').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()",
                  returnByValue: true,
                },
                t.sessionId,
              )
            ).result.value;
            for (let n = 0; n < 2; n++) {
              await send("Input.dispatchMouseEvent", { type: "mousePressed", x: farAt[0], y: farAt[1], button: "left", clickCount: 1 }, t.sessionId);
              await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: farAt[0], y: farAt[1], button: "left", clickCount: 1 }, t.sessionId);
            }
            const shot = await send("Page.captureScreenshot", { format: "jpeg", quality: 60 }, t.sessionId);
            const buf = Buffer.from(shot.data, "base64");
            shots[i].push(jpegSize(buf));
            if (round === ROUNDS - 1) writeFileSync(join(OUT, `${ARM}-${t.name}.jpg`), buf);
          } catch (error) {
            errors[i].push(String(error.message).slice(0, 200));
          }
        }
      }),
    );
    report.steps.concurrentMs = Date.now() - started;
    const during = JSON.parse(await evaluate(`JSON.stringify(seen.slice(${mark}).map((e) => ({ name: e.name, detail: e.detail })))`));
    report.steps.duringConcurrent = during.map((e) => e.name);
    report.steps.duringConcurrentDetail = during.slice(0, 8);

    const sees = [];
    for (let i = 0; i < tasks.length; i++) {
      const state = JSON.parse(
        (
          await send(
            "Runtime.evaluate",
            {
              expression:
                "JSON.stringify({ w: innerWidth, h: innerHeight, vis: document.visibilityState, raf: window.raf, clicks: window.clicks, far: window.far, title: document.title })",
              returnByValue: true,
            },
            tasks[i].sessionId,
          )
        ).result.value,
      );
      await sleep(1000);
      const later = JSON.parse(
        (await send("Runtime.evaluate", { expression: "JSON.stringify({ raf: window.raf })", returnByValue: true }, tasks[i].sessionId)).result.value,
      );
      sees.push({ ...state, fps: later.raf - state.raf });
    }
    report.steps.tasks = TASKS.map((name, i) => ({
      name,
      ...sees[i],
      shots: shots[i],
      errors: errors[i],
      active: mine.find((t) => t.url === urls[i])?.active,
    }));
    const display = report.displays.map((d) => d.split("x").map(Number)).sort((a, b) => b[0] * b[1] - a[0] * a[1])[0] ?? [1280, 800];
    const want = { w: Math.max(1280, Math.min(1920, display[0])), h: Math.max(800, Math.min(1200, display[1])) };
    report.steps.expectedViewport = want;
    for (let i = 0; i < tasks.length; i++) {
      const s = report.steps.tasks[i];
      check(`${s.name}: the page lays out at desktop size, not the window's (${want.w}x${want.h})`, s.w === want.w && s.h === want.h, `${s.w}x${s.h}`);
      check(
        `${s.name}: every screenshot is that size in pixels`,
        s.shots.length === ROUNDS && s.shots.every((p) => p.width === want.w && p.height === want.h),
        JSON.stringify(s.shots.map((p) => `${p.width}x${p.height}`)),
      );
      check(`${s.name}: every command succeeded`, s.errors.length === 0, s.errors.join(" | "));
      check(
        `${s.name}: its clicks reached its own page, and the ones at the far corner of the page landed on the far button`,
        s.clicks === 2 && s.far === 2,
        `clicks=${s.clicks} far=${s.far}`,
      );
      check(
        `${s.name}: visible and drawing at frame rate while ${s.active ? "the front tab" : "a background tab"}`,
        s.vis === "visible" && s.fps >= 20,
        `${s.vis} ${s.fps}/s`,
      );
    }
    const asked = during.filter((e) => ["tab.activated", "window.created", "call.tabs.update.active", "call.windows.update.focus"].includes(e.name));
    check(
      "three tasks navigating, clicking and screenshotting at once cause 0 tab activations, 0 requests to focus a window, 0 new windows",
      asked.length === 0,
      `${during.length} events, ${asked.length} of those: ${asked.map((e) => e.name).join(",")}`,
    );
    const moved = during.filter((e) => e.name === "window.focus").length;
    report.steps.windowFocusChanges = moved;
    console.log(`window focus changes Chrome reported during the concurrent phase: ${moved} (see focus probe for what causes them)`);
    const after = await evaluate(ownerView);
    const same = (view) => `${view.activeTab} ${view.bounds}`;
    check(
      "and the person's own window keeps its front tab and its bounds",
      same(after) === same(before),
      `${JSON.stringify(before)} -> ${JSON.stringify(after)}`,
    );

    // --- FIT: what a person looking at the small window sees is the WHOLE page, scaled; the agent's screenshots stay full size -------------------
    const shotsDir = join(OUT, "fit");
    mkdirSync(shotsDir, { recursive: true });
    const winBounds = () => evaluate(`chrome.windows.get(${agentWindowId}).then((w) => ({ left: w.left, top: w.top, width: w.width, height: w.height }))`);
    const attachedTabs = () =>
      evaluate("chrome.debugger.getTargets().then((ts) => ts.filter((t) => t.type === 'page' && t.attached && t.tabId).map((t) => t.tabId).sort())");
    let looks = 0;
    const look = async (i, tag) => {
      looks++;
      await evaluate(`frontTab(${mine.find((t) => t.url === urls[i])?.id}).then(() => 1)`);
      await sleep(700);
      const bounds = await winBounds();
      const shot = await grabScreen(join(work, "screen.xwd"));
      const rect = pageRect(shot, bounds);
      await savePng(join(shotsDir, `${ARM}-${tag}-${TASKS[i]}.png`), shot);
      return { win: bounds, rect, scale: rect.whole ? rect.width / want.w : null };
    };
    const touchAll = () => Promise.all(tasks.map((t) => send("Runtime.evaluate", { expression: "1", returnByValue: true }, t.sessionId)));
    const live = await attachedTabs();
    check("while calls were running the debugger was on the three tabs (the bar is up)", live.length === 3, JSON.stringify(live));
    const fits = [];
    for (let i = 0; i < tasks.length; i++) fits.push(await look(i, "live"));
    report.steps.fit = fits.map((f) => ({ window: f.win, rect: f.rect, scale: f.scale }));
    for (let i = 0; i < tasks.length; i++) {
      const f = fits[i];
      check(
        `${TASKS[i]}: the window paints the WHOLE page (all four corners of it are on screen, inside the window)`,
        f.rect.whole &&
          f.rect.left >= f.win.left &&
          f.rect.top >= f.win.top &&
          f.rect.right <= f.win.left + f.win.width &&
          f.rect.bottom <= f.win.top + f.win.height,
        JSON.stringify({ rect: f.rect, window: f.win }),
      );
      check(
        `${TASKS[i]}: in proportion (the page is ${want.w}x${want.h}, drawn at scale ${f.scale?.toFixed(3)})`,
        f.rect.whole && Math.abs(f.rect.width / f.rect.height - want.w / want.h) < 0.03,
        f.rect.whole ? `${f.rect.width}x${f.rect.height}` : "",
      );
    }
    const bigScale = fits[0].scale;
    check(
      "the fit is the same for every task (their tabs share one window)",
      fits.every((f) => f.scale && Math.abs(f.scale - bigScale) < 0.02),
      fits.map((f) => f.scale?.toFixed(3)).join(" / "),
    );

    // RESIZE: the fit follows the window.
    await evaluate(`chrome.windows.update(${agentWindowId}, { width: 700, height: 600 })`);
    await sleep(1800);
    const smaller = await look(0, "resized");
    check(
      "resized smaller, the page is re-fitted: still whole, and drawn smaller",
      smaller.rect.whole && smaller.scale < bigScale - 0.03,
      `${bigScale?.toFixed(3)} -> ${smaller.scale?.toFixed(3)} in ${JSON.stringify(smaller.win)}`,
    );
    await evaluate(`chrome.windows.update(${agentWindowId}, { width: ${win.width}, height: ${win.height} })`);
    await sleep(1800);

    // --- the debugger is let go of when idle, and put back with the screen -------------------
    const markPark = await evaluate("seen.length");
    await evaluate("globalThis.idleMs = 1500");
    await touchAll(); // a command re-arms the wait of its tab, now short
    const parked = await waitFor(async () => (await attachedTabs()).length === 0, 15000);
    check("left idle, the extension lets go of the debugger (the bar goes)", !!parked, JSON.stringify(await attachedTabs()));
    await savePng(join(shotsDir, `${ARM}-idle-screen.png`), await grabScreen(join(work, "screen.xwd")));
    check(
      "and the tasks' sessions are still there (letting go is not a disconnect)",
      (await send("Runtime.evaluate", { expression: "1", returnByValue: true }, tasks[1].sessionId)).result?.value === 1,
    );
    await evaluate("globalThis.idleMs = 600000");
    // WAKE: three tasks at once; the next command puts the debugger, the size and the fit back.
    const woke = await Promise.all(
      tasks.map(async (t) => {
        const state = await send(
          "Runtime.evaluate",
          { expression: "JSON.stringify({ w: innerWidth, h: innerHeight, vis: document.visibilityState })", returnByValue: true },
          t.sessionId,
        );
        const shot2 = await send("Page.captureScreenshot", { format: "jpeg", quality: 60 }, t.sessionId);
        return { ...JSON.parse(state.result.value), shot: jpegSize(Buffer.from(shot2.data, "base64")) };
      }),
    );
    report.steps.afterWake = woke;
    check(
      "three tasks calling at once after the idle wait: the debugger comes back on exactly their three tabs",
      (await attachedTabs()).length === 3,
      JSON.stringify(await attachedTabs()),
    );
    for (let i = 0; i < tasks.length; i++) {
      const w = woke[i];
      check(
        `${TASKS[i]}: the next command puts the debugger back, and the page is at desktop size again, its screenshot too`,
        w.w === want.w && w.h === want.h && w.shot.width === want.w && w.shot.height === want.h && w.vis === "visible",
        JSON.stringify(w),
      );
    }
    const wokeFits = [];
    for (let i = 0; i < tasks.length; i++) wokeFits.push(await look(i, "wake"));
    for (let i = 0; i < tasks.length; i++) {
      const f = wokeFits[i];
      check(
        `${TASKS[i]}: after the wake the window paints the whole page again at the same fit`,
        f.rect.whole && Math.abs(f.scale - bigScale) < 0.02,
        `${f.scale?.toFixed(3)} vs ${bigScale?.toFixed(3)}`,
      );
    }
    const fitEvents = JSON.parse(await evaluate(`JSON.stringify(seen.slice(${markPark}).map((e) => e.name))`));
    const stray = fitEvents.filter((n) => ["window.created", "call.tabs.update.active", "call.windows.update.focus"].includes(n));
    check(
      "through the resize, the park and the wake the extension made 0 requests to switch tabs or focus a window, and 0 new windows",
      stray.length === 0,
      stray.join(","),
    );
    check(
      "and the only tab activations were the test's own (to look at each tab in turn)",
      fitEvents.filter((n) => n === "tab.activated").length <= looks + 1,
      `${fitEvents.filter((n) => n === "tab.activated").length} seen, ${looks} asked for by the test`,
    );
    await evaluate("globalThis.idleMs = 1500");
    await touchAll();
    check("idle again, off again", !!(await waitFor(async () => (await attachedTabs()).length === 0, 15000)));
    sw.close();
    browser.close();
  } finally {
    writeFileSync(join(OUT, `${ARM}-report.json`), JSON.stringify({ ...report, checks: results }, null, 1));
    try {
      proc.kill("SIGTERM");
    } catch {
      /* gone */
    }
    site.close();
    await sleep(500);
    rmSync(work, { recursive: true, force: true });
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  // The "old" arm is the control: the build before the change, which is expected to fail the checks that the change is for.
  if (failed && ARM !== "old") process.exitCode = 1;
}

export default async function run({ outDir, args = [] } = {}) {
  if (outDir) OUT = outDir;
  if (args[0]) ARM = args[0];
  if (!process.env.DISPLAY && !process.env.SYLO_E2E_DIRECT && !process.env.SYLO_E2E_HEADLESS) {
    const code = await new Promise((resolve) => {
      const child = spawn("xvfb-run", ["-a", "-s", "-screen 0 1920x1080x24", process.execPath, fileURLToPath(import.meta.url), ARM], {
        stdio: "inherit",
        env: { ...process.env, SYLO_E2E_DIRECT: "1", SYLO_E2E_OUT: OUT },
      });
      child.on("error", () => resolve(null));
      child.on("close", resolve);
    });
    if (code === null) throw new Error("No display and no xvfb-run: a headed run needs one.");
    if (code) process.exitCode = code;
    return;
  }
  await main();
}
if ((!process.env.HF_OUT_DIR || process.env.SYLO_E2E_DIRECT) && process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv[2]) ARM = process.argv[2];
  main().catch((error) => {
    console.error(error.stack || error);
    process.exitCode = 1;
  });
}
