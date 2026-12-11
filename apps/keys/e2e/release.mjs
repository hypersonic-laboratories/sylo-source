// The key page's service worker in a real browser: headless Chrome for Testing, the page built for local with a test release key pinned (a
// key made from a label, which no staging or production build pins), signed, served by its Worker under `wrangler dev`, framed by a stand-in
// for the app. It checks that after the first load the page runs only a release the key signed:
//
//   - an unsigned change on the server isn't run;
//   - a manifest whose hashes all match what the server serves, but that an unpinned key signed or that has no valid signature, is refused;
//   - a newer signed release is taken (and the one before it kept for the page that is loading), an older one is refused, a release with a
//     file off its hash is refused;
//   - every request to the key page's origin is answered from the release or refused: a page the server serves at a path the release doesn't
//     hold (a stand-in for a malicious or mistaken deploy) is never run, even with a signed release held;
//   - a release a script on the origin wrote into Cache Storage, unsigned, is dropped and never served.
//
//   SYLO_CHROME=<Chrome for Testing>  SYLO_PLAYWRIGHT=<playwright-core>  SYLO_WRANGLER=<wrangler.js> \
//     node apps/keys/e2e/release.mjs [--out <file.json>]
//
// The browser is always headless, with a profile of its own that is removed afterwards. It needs two ports free on localhost: 8790 for the key
// page and 8091 for the app, or SYLO_KEYS_PORT and SYLO_APP_PORT. The Worker is the real one (src/main.ts) behind a wrapper of the test's that
// adds the stand-in deploy's extra path and counts the service worker's asks, so the test waits for an update it expects to be refused.

import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { signRelease, testKey } from "../src/release/sign.ts";

const here = dirname(fileURLToPath(import.meta.url));
const keys = join(here, "..");
const dist = join(keys, "dist");
// biome-ignore-start lint/style/noProcessEnv: a test run by hand names its tools and ports.
const KEY_PORT = Number(process.env.SYLO_KEYS_PORT ?? 8790);
const APP_PORT = Number(process.env.SYLO_APP_PORT ?? 8091);
const chrome = process.env.SYLO_CHROME;
const playwright = process.env.SYLO_PLAYWRIGHT ?? "playwright-core";
const wrangler = process.env.SYLO_WRANGLER;
// biome-ignore-end lint/style/noProcessEnv: a test run by hand names its tools and ports.
const KEY_PAGE = `http://localhost:${KEY_PORT}`;
const APP = `http://localhost:${APP_PORT}`;
// The backend and the edge the page is built to call; this run answers neither, and only names them (the page runs no join here).
const API = "http://localhost:8792";
const EDGE = "http://localhost:8793";
const deployment = { environment: "local", keyPage: KEY_PAGE, app: APP };
const { values } = parseArgs({ options: { out: { type: "string" } } });
if (chrome === undefined || wrangler === undefined || /\/Applications\/Google Chrome\.app|\/Google Chrome\.app\/|\/opt\/google\/chrome\//.test(chrome)) {
  // biome-ignore lint/suspicious/noConsole: a test tool says why it refused.
  console.error("Name Chrome for Testing (never the person's own Chrome) and wrangler: SYLO_CHROME=... SYLO_WRANGLER=...");
  process.exit(2);
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  // biome-ignore lint/suspicious/noConsole: the test's report.
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
}

// The build, with a test key pinned, and its first release signed.
const scratch = mkdtempSync(join(tmpdir(), "sylo-keys-release-e2e-"));
const key = testKey("e2e", "local", 1);
const stranger = testKey("e2e-stranger", "local", 1);
const pins = join(scratch, "pins.json");
writeFileSync(pins, JSON.stringify({ keys: [{ generation: 1, publicKey: key.publicKey }] }));
const built = spawnSync(
  process.execPath,
  [join(keys, "build.mjs"), "--env", "local", "--key-page", KEY_PAGE, "--app", APP, "--api", API, "--edge", EDGE, "--release-keys", pins],
  {
    encoding: "utf8",
  },
);
if (built.status !== 0) {
  // biome-ignore lint/suspicious/noConsole: a test tool says why it stopped.
  console.error(built.stderr);
  process.exit(1);
}
/** Signs what `dist` holds at `seq` (with the pinned key, or another's); returns copies of the two files to put back later. */
const sign = (seq, by = key) => {
  signRelease(dist, deployment, seq, by, [{ generation: by.generation, publicKey: by.publicKey }]);
  const copy = join(scratch, `release-${seq}-${by === key ? "pinned" : "stranger"}`);
  mkdirSync(copy, { recursive: true });
  copyFileSync(join(dist, "manifest.json"), join(copy, "manifest.json"));
  copyFileSync(join(dist, "manifest.sig"), join(copy, "manifest.sig"));
  return copy;
};
const put = (copy) => {
  copyFileSync(join(copy, "manifest.json"), join(dist, "manifest.json"));
  copyFileSync(join(copy, "manifest.sig"), join(dist, "manifest.sig"));
};
const first = sign(1);
const html = readFileSync(join(dist, "index.html"), "utf8");
const releaseJson = readFileSync(join(dist, "release.json"), "utf8");
const coreName = releaseJson.match(/core\.[0-9a-f]{16}\.wasm/)[0];
const coreBytes = readFileSync(join(dist, coreName));

/** A page that isn't the release's, with its release.json hash changed to match, so a release of it can be signed. */
function changePage(page) {
  writeFileSync(join(dist, "index.html"), page);
  const parsed = JSON.parse(releaseJson);
  const file = parsed.files.find((candidate) => candidate.path === "/");
  file.sha256 = spawnSync("shasum", ["-a", "256", join(dist, "index.html")], { encoding: "utf8" }).stdout.slice(0, 64);
  writeFileSync(join(dist, "release.json"), JSON.stringify(parsed));
}
function restorePage() {
  writeFileSync(join(dist, "index.html"), html);
  writeFileSync(join(dist, "release.json"), releaseJson);
}

const app = createServer((request, response) => {
  if (request.url !== "/") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>App</title></head><body>
<iframe id="keys" src="${KEY_PAGE}/" width="320" height="200" allow="publickey-credentials-get; publickey-credentials-create"></iframe>
</body></html>`);
});
await new Promise((resolve) => app.listen(APP_PORT, "localhost", resolve));

// The real Worker behind a wrapper: one more path of HTML that runs script (what a malicious or mistaken deploy would serve, with no policy
// of the page's), and a count of the manifest signatures asked for, which is how this test knows the service worker has tried an update.
const standIn = [
  `import real from ${JSON.stringify(join(keys, "src/main.ts"))};`,
  "let asked = 0;",
  "const PAGE = `<!doctype html><html><head><meta charset=utf-8><title>standin</title></head><body>standin page<script>",
  "document.title = 'standin ran';",
  "caches.open('standin-ran').then((cache) => cache.put('/ran', new Response('1')));",
  "</script></body></html>`;",
  "export default {",
  "  async fetch(request, env) {",
  "    const { pathname } = new URL(request.url);",
  "    if (pathname === '/x') return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });",
  "    if (pathname === '/__asked') return new Response(String(asked), { headers: { 'Cache-Control': 'no-store' } });",
  "    if (pathname === '/manifest.sig') asked += 1;",
  "    return real.fetch(request, env);",
  "  },",
  "};",
].join("\n");
writeFileSync(join(scratch, "worker.mjs"), `${standIn}\n`);
writeFileSync(
  join(scratch, "wrangler.jsonc"),
  JSON.stringify({
    name: "sylo-cloud-keys-e2e",
    main: join(scratch, "worker.mjs"),
    compatibility_date: "2026-08-15",
    send_metrics: false,
    workers_dev: false,
    preview_urls: false,
    assets: { directory: dist, binding: "ASSETS", run_worker_first: true, html_handling: "none", not_found_handling: "none" },
    vars: { ENVIRONMENT: "local", KEY_PAGE_ORIGIN: KEY_PAGE, APP_ORIGIN: APP, API_ORIGIN: API, EDGE_ORIGIN: EDGE },
  }),
);
const worker = spawn(
  process.execPath,
  [
    wrangler,
    "dev",
    "--config",
    join(scratch, "wrangler.jsonc"),
    "--persist-to",
    join(scratch, "state"),
    "--port",
    String(KEY_PORT),
    "--ip",
    "localhost",
    "--show-interactive-dev-session=false",
  ],
  { cwd: keys, detached: true, stdio: ["ignore", "pipe", "pipe"] },
);
let workerLog = "";
await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`wrangler dev didn't start:\n${workerLog}`)), 60_000);
  const read = (chunk) => {
    workerLog += chunk;
    if (workerLog.includes("Ready on")) {
      clearTimeout(timer);
      resolve();
    }
  };
  worker.stdout.on("data", read);
  worker.stderr.on("data", read);
});

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Waits, at most `ms`, until `test` holds; the last value either way.
async function until(test, ms = 20_000) {
  const started = Date.now();
  let value = await test();
  while (!value && Date.now() - started < ms) {
    await pause(250);
    value = await test();
  }
  return value;
}
// The server serves what dist/ now holds, every file the checks look at: wrangler dev picks up a change to its assets on its own, but not all
// at once, and an update that reads the manifest before its signature (or its page) has arrived is refused for good.
const WATCHED = [
  ["/manifest.json", "manifest.json"],
  ["/manifest.sig", "manifest.sig"],
  ["/", "index.html"],
  [`/${coreName}`, coreName],
];
const propagated = () =>
  until(async () => {
    for (const [path, file] of WATCHED) {
      const response = await fetch(`${KEY_PAGE}${path}`, { cache: "no-store" });
      if (!Buffer.from(await response.arrayBuffer()).equals(readFileSync(join(dist, file)))) {
        return false;
      }
    }
    return true;
  });
const asked = async () => Number(await (await fetch(`${KEY_PAGE}/__asked`, { cache: "no-store" })).text());

const profile = mkdtempSync(join(tmpdir(), "sylo-keys-release-profile-"));
const { chromium } = await import(playwright);
const context = await chromium.launchPersistentContext(profile, {
  headless: true,
  executablePath: chrome,
  args: ["--use-mock-keychain", "--password-store=basic"],
});

try {
  const page = context.pages()[0] ?? (await context.newPage());
  const messages = [];
  page.on("console", (message) => {
    if (message.type() === "error") {
      messages.push(message.text());
    }
  });
  const frameOf = () => page.frames().find((candidate) => candidate.url().startsWith(KEY_PAGE));
  const load = async () => {
    await page.goto(`${APP}/`, { waitUntil: "load" });
    return frameOf();
  };
  const ask = (op) =>
    page.evaluate(
      ([operation, origin]) =>
        new Promise((resolve) => {
          const keysFrame = document.getElementById("keys");
          const id = `t${crypto.randomUUID()}`;
          const timer = setTimeout(() => resolve({ timeout: true }), 8000);
          window.addEventListener("message", (event) => {
            if (event.origin === origin && event.data?.id === id) {
              clearTimeout(timer);
              resolve(event.data);
            }
          });
          keysFrame.contentWindow.postMessage({ v: 1, id, op: operation }, origin);
        }),
      [op, KEY_PAGE],
    );
  const releases = (target) => target.evaluate(async () => (await caches.keys()).filter((name) => name.startsWith("release-")).sort());
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const view = (target) =>
    target.evaluate(async () => ({
      controlled: navigator.serviceWorker.controller !== null,
      html: document.documentElement.outerHTML,
    }));
  // Loads until the frame is controlled by the service worker (it takes over some moments after it has taken release 1).
  const loadControlled = async () => {
    let frame = await load();
    for (let i = 0; i < 20 && !(await view(frame)).controlled; i += 1) {
      await pause(500);
      frame = await load();
    }
    return frame;
  };
  // Loads (each load makes the service worker ask) until the releases held are `expected`; the last frame either way.
  const loadUntil = async (expected, ms = 25_000) => {
    let frame = await load();
    const started = Date.now();
    while (!same(await releases(frame), expected) && Date.now() - started < ms) {
      await pause(500);
      frame = await load();
    }
    return frame;
  };
  // Loads, waits until the service worker has asked for the manifest's signature since, and lets it finish refusing or taking what it found.
  const loadAndSettle = async () => {
    const before = await asked();
    let frame = await load();
    await until(async () => (await asked()) > before, 10_000);
    await pause(2500);
    frame = frameOf() ?? frame;
    return frame;
  };

  // 1. The first load runs from the network and registers the service worker, which takes release 1.
  let frame = await load();
  let answer = await ask("status");
  check("the first load answers", answer.ok === true && answer.result.state === "empty", answer);
  const firstTaken = await until(async () => same(await releases(frame), ["release-1"]));
  check("the service worker took signed release 1", firstTaken, await releases(frame));
  frame = await loadControlled();
  answer = await ask("status");
  let seen = await view(frame);
  check("the next load is served by the service worker and answers", seen.controlled && answer.ok === true, { controlled: seen.controlled, answer });
  const headers = await frame.evaluate(async () => {
    const response = await fetch("/", { cache: "no-store" });
    return { csp: response.headers.get("content-security-policy"), type: response.headers.get("content-type") };
  });
  check(
    "what the service worker serves carries the page's policy",
    new RegExp(`frame-ancestors http://localhost:${APP_PORT}`).test(headers.csp ?? "") && /trusted-types keys-sw/.test(headers.csp ?? ""),
    headers,
  );

  // 2. MUST-1: a page the server serves at a path the release doesn't hold. The control check is that the server really serves it.
  const control = await fetch(`${KEY_PAGE}/x`);
  const controlText = await control.text();
  check("the server serves a script-running page at /x (control)", control.status === 200 && controlText.includes("standin ran"));
  const manifestControl = await fetch(`${KEY_PAGE}/manifest.json`);
  check("and its manifest at /manifest.json (control)", manifestControl.status === 200);
  const probe = await frame.goto(`${KEY_PAGE}/x`, { waitUntil: "load" }).then(
    (response) => response?.status(),
    (error) => String(error),
  );
  await pause(500);
  const ran = await frameOf().evaluate(async () => ({ title: document.title, body: document.body?.innerText ?? "", planted: await caches.has("standin-ran") }));
  check(
    "a page at a path the release doesn't hold is answered 404 by the service worker and never run",
    probe === 404 && ran.title !== "standin ran" && !ran.planted,
    {
      probe,
      ran,
    },
  );
  frame = await loadControlled();
  const fetched = await frame.evaluate(async () => {
    const statuses = {};
    for (const path of ["/manifest.json", "/manifest.sig", "/sw.js", "/x", "/x.js", "/index.html"]) {
      statuses[path] = (await fetch(path, { cache: "no-store" })).status;
    }
    return statuses;
  });
  check(
    "no other same-origin path reaches the network from the controlled page",
    Object.values(fetched).every((status) => status === 404),
    fetched,
  );

  // 3. MUST-2: a script on the origin writes a release of its own into Cache Storage: an unsigned mark at a high seq, with hashes it computed.
  const planted = await frame.evaluate(async () => {
    const enc = new TextEncoder();
    const hex = async (bytes) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (x) => x.toString(16).padStart(2, "0")).join("");
    const forgedPage = enc.encode(["<!doctype html>", "<title>forged</title>", "<!-- forged release -->"].join(""));
    const name = "f".repeat(16);
    const files = [
      ["/", forgedPage],
      [`/page.${name}.js`, enc.encode("0")],
      [`/core.${name}.wasm`, enc.encode("\0asm")],
      ["/sw.js", enc.encode("0")],
    ];
    const list = [];
    for (const [path, bytes] of files) {
      list.push({ path, sha256: await hex(bytes) });
    }
    const forged = await caches.open("release-999");
    for (const [path, bytes] of files) {
      await forged.put(path, new Response(bytes));
    }
    const manifest = JSON.stringify({ v: 1, environment: "local", keyPage: location.origin, app: location.ancestorOrigins?.[0] ?? "", seq: 999, files: list });
    await forged.put("/.release", new Response(`${manifest}\n`));
    return (await caches.keys()).sort();
  });
  check("(a forged release is in Cache Storage)", planted.includes("release-999"), planted);
  frame = await load();
  await pause(500);
  seen = await view(frame);
  answer = await ask("status");
  check("a release written into Cache Storage without a signature is never served", !seen.html.includes("forged release") && answer.ok === true, {
    forged: seen.html.includes("forged release"),
    answer,
  });
  check("and it is dropped", same(await releases(frame), ["release-1"]), await releases(frame));

  // 4. An unsigned change on the server: a page that isn't the release's, and a manifest at seq 2 with release 1's signature.
  const changed = html.replace("<body>", "<body><!-- unsigned change -->");
  writeFileSync(join(dist, "index.html"), changed);
  const unsigned = readFileSync(join(first, "manifest.json"), "utf8").replace('"seq":1', '"seq":2');
  writeFileSync(join(dist, "manifest.json"), unsigned);
  check("the server now serves the unsigned page and manifest (control)", await propagated());
  frame = await loadAndSettle();
  seen = await view(frame);
  answer = await ask("status");
  check("an unsigned change on the server is never run: the page is release 1's and answers", !seen.html.includes("unsigned change") && answer.ok === true, {
    changed: seen.html.includes("unsigned change"),
    answer,
  });
  check("and release 1 is still the one held", same(await releases(frame), ["release-1"]), await releases(frame));

  // 5. A manifest every hash of which matches what the server serves, so that only its signature can refuse it.
  changePage(changed);
  const strangers = sign(2, stranger);
  check("the server serves a whole release 2 that an unpinned key signed (control)", await propagated());
  frame = await loadAndSettle();
  seen = await view(frame);
  check(
    "a release an unpinned key signed is refused, though every file matches its manifest",
    !seen.html.includes("unsigned change") && same(await releases(frame), ["release-1"]),
    { changed: seen.html.includes("unsigned change"), releases: await releases(frame) },
  );
  writeFileSync(join(dist, "manifest.sig"), `${JSON.stringify({ generation: 1, signature: "0".repeat(128) })}\n`);
  check("the server serves the same release with a signature that is no one's (control)", await propagated());
  frame = await loadAndSettle();
  seen = await view(frame);
  check(
    "a release with no valid signature is refused, though every file matches its manifest",
    !seen.html.includes("unsigned change") && same(await releases(frame), ["release-1"]),
    {
      changed: seen.html.includes("unsigned change"),
      releases: await releases(frame),
    },
  );
  void strangers;

  // 6. A newer signed release is taken; release 1 stays for the page that is loading, and goes at the next one.
  restorePage();
  const second = sign(2);
  check("the server serves signed release 2 (control)", await propagated());
  frame = await loadUntil(["release-1", "release-2"]);
  check("a newer signed release is taken, and the one before kept", same(await releases(frame), ["release-1", "release-2"]), await releases(frame));
  answer = await ask("status");
  check("and the page answers", answer.ok === true, answer);

  // 7. An older signed release offered again is refused.
  put(first);
  check("the server serves release 1 again (control)", await propagated());
  frame = await loadAndSettle();
  check("an older signed release offered again is refused (no rollback)", same(await releases(frame), ["release-1", "release-2"]), await releases(frame));

  // 8. A signed release whose module isn't the one it names is refused, and the page still runs release 2.
  const third = sign(3);
  const altered = Buffer.from(coreBytes);
  altered[altered.length - 1] ^= 1;
  writeFileSync(join(dist, coreName), altered);
  check("the server serves release 3 with a module off its hash (control)", await propagated());
  frame = await loadAndSettle();
  answer = await ask("status");
  check(
    "a signed release with a module off its hash is refused; release 2 still runs",
    same(await releases(frame), ["release-1", "release-2"]) && answer.ok === true,
    {
      releases: await releases(frame),
      answer,
    },
  );
  writeFileSync(join(dist, coreName), coreBytes);
  put(third);
  check("the server serves whole release 3 (control)", await propagated());
  frame = await loadUntil(["release-2", "release-3"]);
  check("a whole release 3 is taken: release 1 goes, release 2 stays", same(await releases(frame), ["release-2", "release-3"]), await releases(frame));
  void second;

  const policy = messages.filter((text) => /Content Security Policy|Trusted Type/i.test(text));
  check("no policy violation was reported", policy.length === 0, policy);
  results.unshift({ name: "browser", ok: true, detail: context.browser()?.version() ?? "" });
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error));
} finally {
  await context.close();
  rmSync(profile, { recursive: true, force: true });
  process.kill(-worker.pid, "SIGTERM");
  await new Promise((resolve) => app.close(resolve));
  rmSync(scratch, { recursive: true, force: true });
}

if (values.out !== undefined) {
  writeFileSync(values.out, `${JSON.stringify(results, null, 2)}\n`);
}
process.exit(results.every((result) => result.ok) ? 0 : 1);
