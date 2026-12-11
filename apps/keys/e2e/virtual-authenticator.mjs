// The key page in a real browser: a headless Chrome for Testing with a virtual platform authenticator (the DevTools protocol's WebAuthn
// domain, with the PRF), the page built for local and served by its own Worker under `wrangler dev`, framed by a stand-in for the app on
// another origin of the same site, as app.sylo.im frames keys.sylo.im.
//
// It joins the page to an account (a stand-in backend and edge, with a scripted phone that approves the code the page shows, as
// stand-in.mjs describes), reloads and unlocks with exactly one assertion over one PRF salt, locks after the idle wait, on `freeze` (as
// Chrome fires it, at the document) and on `pagehide`, locks and stays locked when its storage is deleted or cleared under it, refuses a
// module or script that doesn't match its hash, offers no web device without the PRF, takes the top-level `/ceremony` window when an
// overlay hides the button, shares its storage with that window, retires (wiping its storage and posting a statement the core verifies),
// does nothing as another top-level page, and holds to its content policy (a fetch to another origin and a string to a DOM sink are both
// refused and reported). Each check prints one line; the run exits 1 if any fails, and a run that hangs fails at its deadline and cleans up.
//
//   SYLO_CHROME=<Chrome for Testing>  SYLO_PLAYWRIGHT=<playwright-core>  SYLO_WRANGLER=<wrangler.js> \
//     node apps/keys/e2e/virtual-authenticator.mjs [--out <file.json>]
//
// The browser is always headless, with a profile of its own that is removed afterwards; never the person's own Chrome (`SYLO_CHROME` naming
// one is refused). The ports are free ones it picks (or `SYLO_KEYS_PORT`, `SYLO_APP_PORT`, `SYLO_API_PORT`, `SYLO_EDGE_PORT`,
// `SYLO_INSPECTOR_PORT`, `SYLO_DEADLINE_S`), and it checks that what answers on the key page's port is the build it just made.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { createServer as createSocket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  PRODUCTION_HQ_ORIGIN,
  STAGING_APP_HOST,
  STAGING_APP_ORIGIN,
  STAGING_EDGE_HOST,
  STAGING_EDGE_ORIGIN,
  STAGING_KEY_PAGE,
  STAGING_PASSKEY_DOMAIN,
} from "@sylo/protocol/deployments";
import { testKey } from "../src/release/sign.ts";

const here = dirname(fileURLToPath(import.meta.url));
const keys = join(here, "..");
const { values } = parseArgs({ options: { out: { type: "string" } } });
// biome-ignore-start lint/style/noProcessEnv: a test run by hand names its tools.
const chrome = process.env.SYLO_CHROME;
const playwright = process.env.SYLO_PLAYWRIGHT ?? "playwright-core";
const wrangler = process.env.SYLO_WRANGLER;
const deadlineSeconds = Number(process.env.SYLO_DEADLINE_S ?? 300);
const named = {
  keys: process.env.SYLO_KEYS_PORT,
  app: process.env.SYLO_APP_PORT,
  api: process.env.SYLO_API_PORT,
  edge: process.env.SYLO_EDGE_PORT,
  inspector: process.env.SYLO_INSPECTOR_PORT,
};
// biome-ignore-end lint/style/noProcessEnv: a test run by hand names its tools.

/** A port nothing is listening on. */
const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = createSocket();
    probe.on("error", reject);
    probe.listen(0, "localhost", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
// The page is the staging build, at staging's own origins, because the phone's core approves a passkey only for an origin the spec fixes
// (crypto objects rule 249: preview and local are not wired in the core yet). The browser is told to find those hosts on this machine, and to
// trust the one certificate this run makes for them (by its public key alone); nothing leaves the machine.
const keysPort = Number(named.keys ?? (await freePort()));
const keysTlsPort = await freePort();
const appPort = Number(named.app ?? (await freePort()));
const apiPort = Number(named.api ?? (await freePort()));
const edgePort = Number(named.edge ?? (await freePort()));
const controlPort = await freePort();
const inspectorPort = Number(named.inspector ?? (await freePort()));
const KEY_PAGE = STAGING_KEY_PAGE;
const APP = STAGING_APP_ORIGIN;
const API = "https://api.staging.e2e.test";
const EDGE = STAGING_EDGE_ORIGIN;
const WORKER = `http://localhost:${keysPort}`;

if (chrome === undefined || wrangler === undefined) {
  // biome-ignore lint/suspicious/noConsole: a test tool says why it refused.
  // biome-ignore lint/security/noSecrets: the tool's usage line.
  console.error("Name the browser and wrangler: SYLO_CHROME=<Chrome for Testing> SYLO_WRANGLER=<wrangler.js>");
  process.exit(2);
}
if (/\/Applications\/Google Chrome\.app|\/Google Chrome\.app\/|\/opt\/google\/chrome\//.test(chrome)) {
  // biome-ignore lint/suspicious/noConsole: a test tool says why it refused.
  console.error("SYLO_CHROME names the person's own Chrome: use Chrome for Testing or Chromium");
  process.exit(2);
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok, detail });
  // biome-ignore lint/suspicious/noConsole: the test's report.
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
}

// This run's certificate for the four hosts, its pinned test release key (which makes the build `signed`, as the delivery gate asks; the
// browser runs with service workers blocked, so the signed release itself is release.mjs's to prove), and the page, built for staging.
const profile = mkdtempSync(join(tmpdir(), "sylo-keys-e2e-"));
const HOSTS = [STAGING_PASSKEY_DOMAIN, STAGING_APP_HOST, STAGING_EDGE_HOST, "api.staging.e2e.test"];
const openssl = (args, input) => spawnSync("openssl", args, { encoding: "utf8", input });
const made = openssl([
  "req",
  "-x509",
  "-newkey",
  "ec",
  "-pkeyopt",
  "ec_paramgen_curve:prime256v1",
  "-pkeyopt",
  "ec_param_enc:named_curve",
  "-nodes",
  "-keyout",
  join(profile, "e2e.key"),
  "-out",
  join(profile, "e2e.crt"),
  "-days",
  "2",
  "-subj",
  "/CN=sylo-keys-e2e",
  "-addext",
  `subjectAltName=${HOSTS.map((host) => `DNS:${host}`).join(",")}`,
]);
const spki = made.status === 0 ? openssl(["x509", "-in", join(profile, "e2e.crt"), "-pubkey", "-noout"]) : made;
const spkiDer = spki.status === 0 ? spawnSync("openssl", ["pkey", "-pubin", "-outform", "der"], { input: spki.stdout }) : spki;
const spkiHash = spkiDer.status === 0 ? createHash("sha256").update(spkiDer.stdout).digest("base64") : undefined;
if (spkiHash === undefined) {
  // biome-ignore lint/suspicious/noConsole: a test tool says why it stopped.
  console.error(`openssl couldn't make the run's certificate:\n${made.stderr}`);
  process.exit(1);
}
const tls = { key: readFileSync(join(profile, "e2e.key")), cert: readFileSync(join(profile, "e2e.crt")) };
const releaseKey = testKey("e2e", "staging", 1);
writeFileSync(join(profile, "pins.json"), JSON.stringify({ keys: [{ generation: 1, publicKey: releaseKey.publicKey }] }));
const built = spawnSync(process.execPath, [join(keys, "build.mjs"), "--env", "staging", "--api", API, "--release-keys", join(profile, "pins.json")], {
  encoding: "utf8",
});
if (built.status !== 0) {
  // biome-ignore lint/suspicious/noConsole: a test tool says why it stopped.
  console.error(built.stderr);
  process.exit(1);
}

// The stand-in for the app: one page that frames the key page, allowing it the passkey.
const app = createTlsServer(tls, (request, response) => {
  if (request.url !== "/") {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>App</title></head><body>
<iframe id="keys" src="${KEY_PAGE}/" width="420" height="360" allow="publickey-credentials-get; publickey-credentials-create"></iframe>
<script>
// The app's chat holds every run: the key page asks \`holds_run\` before it answers a request by itself, and the app says yes.
addEventListener("message", (event) => {
  const ask = event.data;
  if (event.origin === "${KEY_PAGE}" && ask !== null && typeof ask === "object" && ask.ask === "holds_run") {
    event.source.postMessage({ v: 1, op: "holds_run", id: ask.id, run: ask.run, held: true }, "${KEY_PAGE}");
  }
});
</script>
</body></html>`);
});
await new Promise((resolve, reject) => {
  app.once("error", reject);
  app.listen(appPort, "localhost", resolve);
});

// The key page's host, in front of its Worker: TLS here, the request on to the Worker with the Host the browser sent.
const keysTls = createTlsServer(tls, (request, response) => {
  const forwarded = httpRequest({ host: "localhost", port: keysPort, method: request.method, path: request.url, headers: request.headers }, (reply) => {
    response.writeHead(reply.statusCode ?? 502, reply.headers);
    reply.pipe(response);
  });
  forwarded.on("error", () => response.writeHead(502).end());
  request.pipe(forwarded);
});
await new Promise((resolve, reject) => {
  keysTls.once("error", reject);
  keysTls.listen(keysTlsPort, "localhost", resolve);
});

// The backend and the edge: a process of its own (it loads the repository's TypeScript), stopped by closing its input.
const standIn = spawn(
  process.execPath,
  [
    "--conditions=@sylo/source",
    join(here, "stand-in.mjs"),
    "--api-port",
    String(apiPort),
    "--edge-port",
    String(edgePort),
    "--control-port",
    String(controlPort),
    "--tls",
    profile,
    "--key-page",
    KEY_PAGE,
  ],
  { cwd: keys, stdio: ["pipe", "pipe", "pipe"] },
);
let standInLog = "";
const standInReady = new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`the stand-in backend didn't start:\n${standInLog}`)), 60_000);
  const read = (chunk) => {
    standInLog += chunk;
    if (standInLog.includes("ready")) {
      clearTimeout(timer);
      resolve();
    }
  };
  standIn.stdout.on("data", read);
  standIn.stderr.on("data", read);
  standIn.on("exit", () => reject(new Error(`the stand-in backend stopped:\n${standInLog}`)));
});
standInReady.catch(() => undefined);
const asStandIn = async (path, body) =>
  (await fetch(`http://localhost:${controlPort}${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) })).json();

// The key page's Worker, in its own process group so that it and workerd stop together. It is told the origins this run picked.
const worker = spawn(
  process.execPath,
  [
    wrangler,
    "dev",
    "--port",
    String(keysPort),
    "--ip",
    "localhost",
    "--inspector-port",
    String(inspectorPort),
    "--var",
    "ENVIRONMENT:staging",
    "--var",
    `API_ORIGIN:${API}`,
    "--show-interactive-dev-session=false",
  ],
  { cwd: keys, detached: true, stdio: ["ignore", "pipe", "pipe"] },
);
let workerLog = "";
let context;

// Everything this run started, stopped by what it holds: the browser it opened, its profile, its Worker's process group, its stand-in app.
async function cleanup() {
  try {
    await context?.close();
  } catch {
    // Already gone.
  }
  rmSync(profile, { recursive: true, force: true });
  standIn.stdin.end();
  setTimeout(() => standIn.kill("SIGTERM"), 2000).unref();
  // The Worker's whole process group (wrangler, its workerd and its bundler): asked to stop, and killed if it doesn't within five seconds.
  const stopped = new Promise((resolve) => worker.once("exit", resolve));
  try {
    process.kill(-worker.pid, "SIGTERM");
    await Promise.race([stopped, new Promise((resolve) => setTimeout(resolve, 5000))]);
    process.kill(-worker.pid, "SIGKILL");
  } catch {
    // Already stopped.
  }
  for (const server of [app, keysTls]) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}
function report() {
  if (values.out !== undefined) {
    writeFileSync(values.out, `${JSON.stringify(results, null, 2)}\n`);
  }
}
// A run that hangs (a module that never loads, a promise nothing settles) fails at its deadline and cleans up, rather than hanging.
const watchdog = setTimeout(async () => {
  check("the run finished within its deadline", false, `${deadlineSeconds} s`);
  report();
  await cleanup();
  process.exit(3);
}, deadlineSeconds * 1000);

try {
  await standInReady;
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
    worker.on("exit", () => reject(new Error(`wrangler dev stopped:\n${workerLog}`)));
  });
  // What answers on the key page's port is the build this run made: not a server left by another run.
  const indexHash = createHash("sha256")
    .update(Buffer.from(await (await fetch(`${WORKER}/`, { headers: { host: STAGING_PASSKEY_DOMAIN } })).arrayBuffer()))
    .digest("hex");
  const onDisk = createHash("sha256")
    .update(readFileSync(join(keys, "dist", "index.html")))
    .digest("hex");
  if (indexHash !== onDisk) {
    throw new Error(`${WORKER}/ isn't the build this run made (${indexHash} against ${onDisk})`);
  }
  const { chromium } = await import(playwright);
  context = await chromium.launchPersistentContext(profile, {
    headless: true,
    executablePath: chrome,
    args: [
      "--use-mock-keychain",
      "--password-store=basic",
      `--host-resolver-rules=${[
        `MAP ${STAGING_PASSKEY_DOMAIN} localhost:${keysTlsPort}`,
        `MAP ${STAGING_APP_HOST} localhost:${appPort}`,
        `MAP ${STAGING_EDGE_HOST} localhost:${edgePort}`,
        `MAP api.staging.e2e.test localhost:${apiPort}`,
      ].join(", ")}`,
      `--ignore-certificate-errors-spki-list=${spkiHash}`,
    ],
    // The signed release is release.mjs's to prove; here the page runs from the network, with the build's `signed` flag set.
    serviceWorkers: "block",
  });
  await context.clock.install();
  const page = context.pages()[0] ?? (await context.newPage());
  const messages = [];
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      messages.push(message.text());
    }
  });
  // The policy headers of the key page's document, as the browser got them, and whether anything asked for the crypto core's module.
  const served = { csp: undefined, permissions: undefined };
  page.on("response", (response) => {
    if (response.url() === `${KEY_PAGE}/`) {
      served.csp = response.headers()["content-security-policy"];
      served.permissions = response.headers()["permissions-policy"];
    }
  });
  const moduleRequests = [];
  context.on("request", (request) => {
    if (/\/core\.[0-9a-f]{16}\.wasm$/.test(request.url())) {
      moduleRequests.push(request.url());
    }
  });
  // What each passkey ceremony asked of the authenticator, kept in the frame it ran in (the PRF's inputs, never their values).
  await context.addInitScript(() => {
    const shape = (options) => {
      const prf = options?.publicKey?.extensions?.prf;
      globalThis.__prfSeen = [
        ...(globalThis.__prfSeen ?? []),
        { first: prf?.eval?.first !== undefined, second: prf?.eval?.second !== undefined, byCredential: prf?.evalByCredential !== undefined },
      ];
    };
    if (navigator.credentials) {
      for (const method of ["create", "get"]) {
        const original = navigator.credentials[method].bind(navigator.credentials);
        navigator.credentials[method] = (options) => {
          shape(options);
          return original(options);
        };
      }
    }
  });
  const cdp = await context.newCDPSession(page);
  // biome-ignore lint/style/useNamingConvention: the DevTools protocol's own name.
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const events = { added: 0, asserted: 0 };
  cdp.on("WebAuthn.credentialAdded", () => {
    events.added += 1;
  });
  cdp.on("WebAuthn.credentialAsserted", () => {
    events.asserted += 1;
  });
  const authenticator = async (hasPrf) =>
    (
      await cdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          ctap2Version: "ctap2_1",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          hasPrf,
          automaticPresenceSimulation: true,
        },
      })
    ).authenticatorId;
  let authenticatorId = await authenticator(true);

  const load = async () => {
    await page.goto(`${APP}/`, { waitUntil: "load" });
    return page.frames().find((candidate) => candidate.url().startsWith(KEY_PAGE));
  };
  // One request to the key page, as the app sends it, and its answer: `{ timeout: true }` when none comes. `more` holds the op's own members.
  const ask = (op, more = {}, ms = 30_000) =>
    page.evaluate(
      ([asked, extra, limit, origin]) =>
        new Promise((resolve) => {
          const keysFrame = document.getElementById("keys");
          const id = `t${crypto.randomUUID()}`;
          const done = (reply) => {
            window.removeEventListener("message", onMessage);
            resolve(reply);
          };
          const onMessage = (event) => {
            if (event.origin === origin && event.source === keysFrame.contentWindow && event.data?.id === id) {
              done(event.data);
            }
          };
          window.addEventListener("message", onMessage);
          // Not the page's own timers, which the test's clock runs.
          const started = performance.now();
          const wait = () => (performance.now() - started > limit ? done({ timeout: true }) : requestAnimationFrame(wait));
          requestAnimationFrame(wait);
          keysFrame.contentWindow.postMessage({ v: 1, id, op: asked, ...extra }, origin);
        }),
      [op, more, ms, KEY_PAGE],
    );
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // The sheet in a frame or window: the pairing code and the button on show, if any.
  const sheet = (target) =>
    target
      .evaluate(() => ({
        code: document.querySelector(".code")?.textContent ?? undefined,
        button: document.querySelector("button.action")?.textContent ?? undefined,
      }))
      .catch(() => ({}));
  // A request that needs the person: the sheet shows its button, a person clicks it once it has been on show half a second, and the phone
  // types the code the sheet shows. Resolves with the answer, the buttons clicked and the codes shown.
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one polling loop over the sheet; splitting it would hide the order of its steps.
  const person = async (op, more = {}, options = {}) => {
    const pending = ask(op, more);
    let settled;
    pending.then((reply) => {
      settled = reply;
    });
    const clicked = [];
    const codes = [];
    let seenButton;
    let since = 0;
    const deadline = Date.now() + 40_000;
    while (settled === undefined && Date.now() < deadline) {
      const on = await sheet(frame);
      if (on.code !== undefined && !codes.includes(on.code)) {
        codes.push(on.code);
        await asStandIn("/__shown", { display: on.code });
      }
      if (on.button !== undefined && options.click !== false) {
        if (on.button !== seenButton) {
          seenButton = on.button;
          since = Date.now();
        } else if (Date.now() - since > 900) {
          clicked.push(on.button);
          seenButton = undefined;
          await frame
            .locator("button.action")
            .click({ timeout: 5000 })
            .catch(() => undefined);
        }
      } else if (on.button === undefined) {
        seenButton = undefined;
      }
      if (options.until?.(on) === true) {
        return { sheet: on, clicked, codes, pending };
      }
      await pause(100);
    }
    return { answer: settled ?? (await pending), clicked, codes };
  };
  // The records of the key page's database, copied (in the page, since a WebCrypto key can't be sent out of it) to a place in that frame, and
  // put back whole or emptied: what another tab's sign-out or the person's clearing of site data takes, and what a backup would return.
  const keep = (target) =>
    target.evaluate(async () => {
      if (!(await indexedDB.databases()).some((database) => database.name === "sylo-keys")) {
        globalThis.__kept = new Map();
        return [];
      }
      return new Promise((resolve, reject) => {
        const opened = indexedDB.open("sylo-keys");
        opened.onerror = () => reject(opened.error);
        opened.onsuccess = () => {
          const db = opened.result;
          if (!db.objectStoreNames.contains("keys")) {
            db.close();
            globalThis.__kept = new Map();
            resolve([]);
            return;
          }
          const kept = new Map();
          const cursor = db.transaction("keys").objectStore("keys").openCursor();
          cursor.onsuccess = () => {
            if (cursor.result) {
              kept.set(cursor.result.key, cursor.result.value);
              cursor.result.continue();
            } else {
              db.close();
              globalThis.__kept = kept;
              resolve([...kept.keys()]);
            }
          };
          cursor.onerror = () => reject(cursor.error);
        };
      });
    });
  const names = (target) => keep(target);
  const restore = (target, whole) =>
    target.evaluate(
      (all) =>
        new Promise((resolve, reject) => {
          const opened = indexedDB.open("sylo-keys", 2);
          opened.onupgradeneeded = () => opened.result.createObjectStore("keys");
          opened.onblocked = () => reject(new Error("the database is blocked by an open connection"));
          opened.onerror = () => reject(opened.error);
          opened.onsuccess = () => {
            const db = opened.result;
            const transaction = db.transaction("keys", "readwrite");
            const objects = transaction.objectStore("keys");
            objects.clear();
            if (all) {
              for (const [name, value] of globalThis.__kept) {
                objects.put(value, name);
              }
            }
            transaction.oncomplete = () => {
              db.close();
              resolve();
            };
            transaction.onerror = () => reject(transaction.error);
          };
        }),
      whole,
    );

  // 1. A new origin has no device.
  let frame = await load();
  check("the key page loads in the app's frame and answers it", frame !== undefined);
  let answer = await ask("status");
  check("an empty origin is `empty`", answer.ok === true && answer.result?.state === "empty", answer);
  answer = await ask("register");
  check("the old `register` op is gone: a bad request", answer.ok === false && answer.code === "bad_request", answer);
  answer = await ask("join", { label: "Chrome for Testing", extra: 1 });
  check("a join with a member it doesn't carry is a bad request", answer.ok === false && answer.code === "bad_request", answer);

  // 2. join_end_to_end_local: the person turns the passkey on (one click), types the code on the phone (the stand-in's phone reads what the
  // sheet shows), the phone approves, and the person confirms and unlocks (two more clicks, the second needing its own assertion). The page ends unlocked.
  events.added = 0;
  events.asserted = 0;
  const joined = await person("join", { label: "Chrome for Testing" });
  answer = joined.answer;
  check("join_end_to_end_local: the page joins through the stand-in phone and ends `unlocked`", answer?.ok === true && answer.result?.state === "unlocked", {
    answer,
    clicked: joined.clicked,
    codes: joined.codes.length,
  });
  check(
    "the sheet showed the code once and asked for its clicks (turn on, confirm, unlock; DESIGN-3 2.6 steps 5, 6, 13), each in its own words",
    joined.codes.length === 1 && joined.clicked.length >= 2 && joined.clicked.length <= 3 && new Set(joined.clicked).size === joined.clicked.length,
    {
      codes: joined.codes.length,
      clicked: joined.clicked,
    },
  );
  const standInState = await asStandIn("/__state");
  check(
    "the stand-in backend got `put_device` with platform web and the joined head",
    standInState.registered.length === 1 && standInState.registered[0].endsWith(" web") && standInState.heads >= 2,
    { registered: standInState.registered.length, heads: standInState.heads },
  );

  // 2b. fills_at_transcendence_with_seal: unlocked, the page connects to the edge as the vault role (a wss origin its content policy names), proves the
  // device and presents the unlock statement, each checked by the stand-in with the core's own checks (the edge's), and then answers a request for
  // the saved login at Transcendence with a fill sealed to the box's key, which opens to the login. The stand-in tells only whether it opened to it.
  const untilVault = async (what, ready) => {
    let seen;
    for (let waited = 0; waited < 20_000; waited += 250) {
      seen = await asStandIn("/__vault");
      if (ready(seen)) {
        return seen;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    return { timeout: what, ...seen };
  };
  const connected = await untilVault("unlocked", (seen) => seen.unlocked === true);
  check(
    "the unlocked page connects as the vault role, proves its device and its unlock statement as the edge checks them",
    connected.unlocked === true && connected.proofs >= 1 && connected.unlocks >= 1 && connected.refused.length === 0,
    connected,
  );
  const filled = await asStandIn("/__signin", {});
  check(
    "fills_at_transcendence_with_seal: a request for the saved login at Transcendence is answered by the page with a fill that opens to that login",
    filled.sent === true && filled.answered === true && filled.requestId === true && filled.opens === true,
    { ...filled, ...(await asStandIn("/__vault")), page: messages.slice(-4) },
  );
  const { credentials } = await cdp.send("WebAuthn.getCredentials", { authenticatorId });
  check(
    "the authenticator holds one discoverable credential for the key page's relying party",
    credentials.length === 1 && credentials[0].isResidentCredential && credentials[0].rpId === STAGING_PASSKEY_DOMAIN,
    {
      count: credentials.length,
      rpId: credentials[0]?.rpId,
    },
  );
  const first = credentials[0];
  const rows = await names(frame);
  const MUST = [
    "device",
    "account",
    "background",
    "background-pk",
    "passkey-pk",
    "head",
    "sealed-credential",
    "sealed-recipient",
    "sealed-scopes",
    "sealed-session",
  ];
  check(
    "IndexedDB holds the joined device's rows, sealed ones among them",
    MUST.every((name) => rows.includes(name)),
    rows,
  );
  const inClear = await frame.evaluate(
    async ([credentialId]) => {
      const wanted = Uint8Array.from(atob(credentialId.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
      const opened = await new Promise((resolve) => {
        const request = indexedDB.open("sylo-keys");
        request.onsuccess = () => resolve(request.result);
      });
      const found = await new Promise((resolve) => {
        const hits = [];
        const cursor = opened.transaction("keys").objectStore("keys").openCursor();
        cursor.onsuccess = () => {
          if (cursor.result) {
            const value = cursor.result.value;
            if (value instanceof Uint8Array && wanted.length > 0) {
              const text = value.join(",");
              if (text.includes(wanted.join(","))) {
                hits.push(cursor.result.key);
              }
            }
            cursor.result.continue();
          } else {
            resolve(hits);
          }
        };
      });
      opened.close();
      return found;
    },
    [first.credentialId],
  );
  check("the credential id is in no row in the clear", inClear.length === 0, inClear);
  const salts = await frame.evaluate(() => globalThis.__prfSeen ?? []);
  check(
    "one_salt_derives_both: every ceremony sent `eval.first` alone, never `eval.second` nor `evalByCredential`",
    salts.length >= 1 && salts.every((seen) => seen.first === true && seen.second === false && seen.byCredential === false),
    salts,
  );

  // 3. A reload forgets the key: the page is locked until the same passkey unlocks it, with one assertion.
  frame = await load();
  answer = await ask("status");
  check(
    "after a reload the device is `locked`",
    answer.ok === true && answer.result.state === "locked" && typeof answer.result.device === "string",
    answer.result,
  );
  events.asserted = 0;
  const unlocked = await person("unlock");
  answer = unlocked.answer;
  check(
    "unlock_after_reload_one_assertion: the same passkey unlocks it with exactly one assertion and one click",
    answer.ok === true && answer.result.state === "unlocked" && events.asserted === 1 && unlocked.clicked.length === 1,
    {
      answer,
      asserted: events.asserted,
      clicked: unlocked.clicked,
    },
  );
  const afterUnlock = await frame.evaluate(() => globalThis.__prfSeen ?? []);
  check(
    "and that one assertion carried one salt only",
    afterUnlock.length === 1 && afterUnlock[0].first === true && afterUnlock[0].second === false,
    afterUnlock,
  );

  // 4. The idle lock: 15 minutes without input, the wait starting again at each `touch`.
  await context.clock.fastForward("14:00");
  answer = await ask("status");
  check("still unlocked 14 minutes on", answer.result?.state === "unlocked", answer.result);
  answer = await ask("touch");
  await context.clock.fastForward("14:00");
  answer = await ask("status");
  check("a touch starts the wait again: unlocked 14 minutes after it", answer.result?.state === "unlocked", answer.result);
  await context.clock.fastForward("01:30");
  answer = await ask("status");
  check("locked 15 minutes after the last touch", answer.result?.state === "locked", answer.result);
  answer = (await person("unlock")).answer;
  check("unlocks again after the idle lock", answer.result?.state === "unlocked", answer.result);
  answer = await ask("lock");
  check("`lock` locks at once", answer.result?.state === "locked", answer.result);
  const spent = await untilVault("locked", (seen) => seen.unlocked === false && seen.locks >= 1);
  check(
    "a lock sends `vault_lock` and closes the connection: the edge holds no unlocked vault",
    spent.unlocked === false && spent.locks >= 1 && spent.closed >= 1,
    spent,
  );

  // 4b. A freeze locks the page. Chrome fires `freeze` at the document and it doesn't bubble (Blink's Document::DispatchFreezeEvent), so this
  // fires it there; a page listening on its window alone doesn't hear it. A `pagehide` into the back/forward cache (`persisted`) locks it too.
  answer = (await person("unlock")).answer;
  check("unlocks for the freeze and pagehide checks", answer.result?.state === "unlocked", answer.result);
  await frame.evaluate(() => document.dispatchEvent(new Event("freeze")));
  answer = await ask("status");
  check("a `freeze` fired at the document, as Chrome fires it, locks the page", answer.result?.state === "locked", answer.result);
  await person("unlock");
  await frame.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })));
  answer = await ask("status");
  check("a `pagehide` that keeps the page alive (persisted) locks it", answer.result?.state === "locked", answer.result);

  // 4c. The page's storage goes from under it while it is unlocked. It locks, and nothing put back unlocks it without the passkey.
  answer = (await person("unlock")).answer;
  const kept = await keep(frame);
  check("unlocked, with the joined rows stored", answer.result?.state === "unlocked" && MUST.every((name) => kept.includes(name)), {
    state: answer.result?.state,
    rows: kept,
  });
  const other = await context.newPage();
  await other.goto(`${APP}/`, { waitUntil: "load" });
  const otherFrame = other.frames().find((candidate) => candidate.url().startsWith(KEY_PAGE));
  const deleted = await otherFrame.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.deleteDatabase("sylo-keys");
        request.onsuccess = () => resolve("deleted");
        request.onerror = () => resolve("error");
        request.onblocked = () => resolve("blocked");
      }),
  );
  await other.close();
  answer = await ask("status");
  check(
    "another tab deleting the database is not blocked by the page, and the page answers `empty`, not `unlocked`",
    deleted === "deleted" && answer.result?.state === "empty",
    {
      deleted,
      answer: answer.result ?? answer,
    },
  );
  events.asserted = 0;
  await restore(frame, true);
  answer = await ask("status");
  check("the old rows put back: `locked`, with no passkey asked", answer.result?.state === "locked" && events.asserted === 0, {
    state: answer.result?.state,
    asserted: events.asserted,
  });
  answer = (await person("unlock")).answer;
  check("the same passkey unlocks it again", answer.result?.state === "unlocked", answer.result ?? answer);
  await cdp.send("Storage.clearDataForOrigin", { origin: KEY_PAGE, storageTypes: "indexeddb" });
  answer = await ask("status");
  check(
    "site data cleared under an unlocked page: the page answers `empty`, not `damaged` or `unlocked`",
    answer.result?.state === "empty",
    answer.result ?? answer,
  );
  events.asserted = 0;
  await restore(frame, true);
  answer = await ask("status");
  check("and with the old rows put back it is `locked`, with no passkey asked", answer.result?.state === "locked" && events.asserted === 0, {
    state: answer.result?.state,
    asserted: events.asserted,
  });
  answer = (await person("unlock")).answer;
  check("the passkey still unlocks it", answer.result?.state === "unlocked", answer.result ?? answer);
  await ask("lock");

  // 5. A module or script that isn't the build's is refused by its hash. The altered copies are served uncacheable, so the build's own load
  // again afterwards (a real file is kept for a year under its hashed name).
  const altered = (response) => ({ ...response.headers(), "cache-control": "no-store" });
  const violationsBefore = messages.length;
  await page.route(`${KEY_PAGE}/core.*.wasm`, async (route) => {
    const response = await route.fetch({ url: `${WORKER}${new URL(route.request().url()).pathname}` });
    const body = Buffer.from(await response.body());
    body[body.length - 1] ^= 1;
    await route.fulfill({ response, body, headers: altered(response) });
  });
  frame = await load();
  answer = await ask("status");
  check("a crypto module one bit off its hash is never compiled: the page answers `damaged`", answer.ok === false && answer.code === "damaged", answer);
  await page.unroute(`${KEY_PAGE}/core.*.wasm`);
  await page.route(`${KEY_PAGE}/page.*.js`, async (route) => {
    const response = await route.fetch({ url: `${WORKER}${new URL(route.request().url()).pathname}` });
    await route.fulfill({ response, body: `${await response.text()};void 0`, headers: altered(response) });
  });
  frame = await load();
  answer = await ask("status", {}, 4000);
  check("a script that isn't the build's never runs: no answer at all", answer.timeout === true, answer);
  await page.unroute(`${KEY_PAGE}/page.*.js`);
  const integrityErrors = messages.slice(violationsBefore).filter((text) => /integrity/i.test(text)).length;
  check("the browser reported both as integrity failures", integrityErrors >= 2, { integrityErrors });
  frame = await load();
  answer = await ask("status");
  check("the build's own files load again: `locked`", answer.result?.state === "locked", answer.result);

  // 6. overlay_forces_window: the app (or anything above the frame) lays a nearly transparent layer over the key page. The browser reports the
  // button as not visible (IntersectionObserver v2), so the page refuses to start the passkey in the frame, and opens its own top-level
  // window, at /ceremony, where the person sees the action alone. The click passes through the layer (it takes no pointer events) on purpose.
  await page.evaluate(() => {
    const layer = document.createElement("div");
    layer.id = "overlay";
    layer.style.cssText = "position:fixed;inset:0;opacity:0.99;background:#fff;pointer-events:none;z-index:99";
    document.body.append(layer);
  });
  events.asserted = 0;
  const popups = [];
  context.on("page", (opened) => popups.push(opened));
  const overlaid = ask("unlock");
  let windowed;
  for (let waited = 0; waited < 40_000 && popups.length === 0; waited += 200) {
    const on = await sheet(frame);
    if (on.button !== undefined) {
      await pause(900);
      await frame
        .locator("button.action")
        .click({ timeout: 3000 })
        .catch(() => undefined);
    }
    await pause(200);
  }
  windowed = popups[0];
  const windowAt = windowed === undefined ? undefined : windowed.url();
  check(
    "overlay_forces_window: with an overlay on the frame the passkey is not started in it, and the key page opens its /ceremony window",
    windowed !== undefined && /\/ceremony#[0-9a-f]{32}$/.test(windowAt ?? ""),
    { windowAt: windowAt?.replace(/#.*/, "#<nonce>"), assertedInFrame: events.asserted },
  );
  if (windowed !== undefined) {
    await windowed.bringToFront();
    // A window is a page of its own to Chrome, with no virtual authenticator: it gets one with the same passkey.
    const windowCdp = await context.newCDPSession(windowed);
    // biome-ignore lint/style/useNamingConvention: the DevTools protocol's own name.
    await windowCdp.send("WebAuthn.enable", { enableUI: false });
    windowCdp.on("WebAuthn.credentialAsserted", () => {
      events.asserted += 1;
    });
    const windowAuthenticator = (
      await windowCdp.send("WebAuthn.addVirtualAuthenticator", {
        options: {
          protocol: "ctap2",
          ctap2Version: "ctap2_1",
          transport: "internal",
          hasResidentKey: true,
          hasUserVerification: true,
          isUserVerified: true,
          hasPrf: true,
          automaticPresenceSimulation: true,
        },
      })
    ).authenticatorId;
    for (const credential of (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials) {
      await windowCdp.send("WebAuthn.addCredential", { authenticatorId: windowAuthenticator, credential });
    }
    const button = windowed.locator("button.action");
    await button.waitFor({ timeout: 10_000 });
    const words = await button.textContent();
    // The window's button is held back until it has been seen and focused for half a second.
    const early = await button.isDisabled();
    await pause(1500);
    const late = await button.isDisabled();
    check(
      "the window names the action in its own words and enables its button only after it has been seen",
      /^Unlock/.test(words ?? "") && early === true && late === false,
      { words, early, late },
    );
    await button.click();
  }
  answer = await overlaid;
  // Chrome's virtual authenticator takes a copied passkey (addCredential) without its PRF secret, so the window's authenticator answers the
  // assertion with no PRF output: the page then answers `no_prf`. That is the whole round trip (the window asserts once, its result crosses
  // the BroadcastChannel to the frame, which answers the app) short of the PRF value itself; the unlock with a real PRF through the window is
  // ceremony.test.ts's (a fake authenticator in both) and a real device's (T0).
  check(
    "the ceremony in the window asserts once and its result reaches the frame, which answers the app (no PRF secret in the copied passkey: `no_prf`)",
    answer.ok === false && answer.code === "no_prf" && events.asserted === 1,
    { answer, asserted: events.asserted },
  );
  await pause(500);
  check("and the window closes itself", windowed === undefined || windowed.isClosed(), {});
  await page.evaluate(() => document.getElementById("overlay")?.remove());

  // 6b. frame_and_window_share_storage: the top-level window of the key page's origin reads the same rows the frame wrote.
  const sibling = await context.newPage();
  await sibling.goto(`${KEY_PAGE}/ceremony`, { waitUntil: "load" });
  const fromWindow = await names(sibling);
  const fromFrame = await names(frame);
  await sibling.close();
  check(
    "frame_and_window_share_storage: a top-level page of the key page's origin holds the very rows the frame does",
    fromFrame.length > 0 && fromWindow.join() === fromFrame.join(),
    { fromFrame, fromWindow },
  );
  await ask("lock");

  // 7. The old passkey gone from the authenticator: nothing unlocks, and the page stays locked.
  await cdp.send("WebAuthn.removeCredential", { authenticatorId, credentialId: first.credentialId });
  answer = (await person("unlock", {}, { click: true })).answer;
  check("with its passkey gone the page refuses to unlock", answer.ok === false, answer);
  answer = await ask("status");
  check("and stays locked", answer.result?.state === "locked", answer.result);

  // 8. An authenticator without the PRF is offered no web device.
  await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
  authenticatorId = await authenticator(false);
  await restore(frame, false);
  frame = await load();
  answer = (await person("join", { label: "Chrome for Testing" })).answer;
  check("an authenticator without the PRF gets `no_prf`", answer.ok === false && answer.code === "no_prf", answer);
  check("and nothing is stored", (await names(frame)).length === 0, await names(frame));
  await cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId });
  authenticatorId = await authenticator(true);

  // 9. retire_wipes_and_posts: a joined, unlocked device retires. Its storage is emptied and the statement reaches the edge, which verifies it.
  await asStandIn("/__wipe", {});
  frame = await load();
  answer = (await person("join", { label: "Chrome for Testing" })).answer;
  check("a second join on the emptied origin works (as after a sign-out)", answer.ok === true && answer.result?.state === "unlocked", answer.result ?? answer);
  const beforeRetire = await asStandIn("/__state");
  answer = await ask("retire");
  check("retire answers `empty`", answer.ok === true && answer.result?.state === "empty", answer);
  let afterRetire = await asStandIn("/__state");
  for (let tries = 0; tries < 20 && afterRetire.cancels === 0; tries += 1) {
    await pause(250);
    afterRetire = await asStandIn("/__state");
  }
  check(
    "retire_wipes_and_posts: the edge received one statement and the core verified it as a device's retire",
    afterRetire.cancels === 1 && afterRetire.verified.length === 1 && afterRetire.verified[0].ok === true && afterRetire.verified[0].names === "device",
    {
      before: beforeRetire.cancels,
      after: afterRetire.cancels,
      verified: afterRetire.verified,
    },
  );
  const left = await names(frame);
  check("and the page's storage is empty", left.length === 0, left);
  answer = await ask("status");
  check("and the page is `empty`", answer.result?.state === "empty", answer.result);

  // 10. As a top-level page the key page does nothing but, at /ceremony with a nonce, serve a ceremony: it never asks for its module.
  const asks = moduleRequests.length;
  const top = await context.newPage();
  await top.goto(`${KEY_PAGE}/`, { waitUntil: "load" });
  await top.goto(`${KEY_PAGE}/ceremony`, { waitUntil: "load" });
  await top.waitForTimeout(1500);
  check("the framed page asked for its crypto module (the control)", asks > 0, { asks });
  check("the key page loaded as a top-level page, and its ceremony path with no nonce, ask for nothing", moduleRequests.length === asks, {
    asked: moduleRequests.length - asks,
  });
  const buttons = await top.locator("button").count();
  check("and show no button", buttons === 0, { buttons });
  await top.close();

  // 11. The content policy, as the browser holds it: the headers the frame got, no violation by the page's own work, and then the two things
  // the policy exists to stop, each refused and reported (so removing the policy fails here).
  const adopted = await frame.evaluate(() => ({ sheets: document.adoptedStyleSheets.length, rules: document.adoptedStyleSheets[0]?.cssRules.length ?? 0 }));
  check("the page's styles (built into its script) apply under a policy with no inline style", adopted.sheets === 1 && adopted.rules > 0, adopted);
  const csp = served.csp ?? "";
  check(
    "the document came with a policy that requires Trusted Types, frames only the app (alone or inside HQ), and fetches only its own origin, the backend and the edge (https, and wss for the fill connection)",
    [
      "require-trusted-types-for 'script'",
      "trusted-types keys-sw",
      `frame-ancestors ${APP} ${PRODUCTION_HQ_ORIGIN}`,
      "script-src 'self' 'wasm-unsafe-eval'",
      `connect-src 'self' ${API} ${EDGE} ${EDGE.replace("https:", "wss:")}`,
    ].every((part) => csp.split("; ").includes(part)) && /publickey-credentials-create=\(self\)/.test(served.permissions ?? ""),
    { csp, permissions: served.permissions },
  );
  const policy = messages.filter((text) => /Content Security Policy|Trusted Type|Permissions policy/i.test(text));
  check("no policy violation was reported by the page's own work", policy.length === 0, policy);
  frame = await load();
  const provoked = await frame.evaluate(async (elsewhere) => {
    const reports = [];
    document.addEventListener("securitypolicyviolation", (event) => reports.push(event.effectiveDirective));
    const result = {};
    try {
      await fetch(elsewhere, { mode: "no-cors" });
      result.fetch = "allowed";
    } catch (error) {
      result.fetch = error.name;
    }
    try {
      document.body.innerHTML = "<b>x</b>";
      result.sink = "allowed";
    } catch (error) {
      result.sink = error.name;
    }
    await new Promise((resolve) => {
      let frames = 0;
      const wait = () => {
        frames += 1;
        if (reports.length >= 2 || frames > 120) {
          resolve();
        } else {
          requestAnimationFrame(wait);
        }
      };
      requestAnimationFrame(wait);
    });
    return { ...result, reports };
  }, `${APP}/policy-probe`);
  check(
    "a fetch to another origin and a string into a DOM sink are both refused, and both reported as violations",
    provoked.fetch === "TypeError" &&
      provoked.sink === "TypeError" &&
      ["connect-src", "require-trusted-types-for"].every((directive) => provoked.reports.includes(directive)),
    provoked,
  );
  const version = context.browser()?.version() ?? (await cdp.send("Browser.getVersion")).product;
  results.unshift({ name: "browser", ok: true, detail: version });
} catch (error) {
  check("the run finished", false, String(error?.stack ?? error));
  // biome-ignore lint/suspicious/noConsole: what the stand-in said, for the person reading a failure.
  console.error(standInLog.replace(/^ready\n?/, ""));
} finally {
  clearTimeout(watchdog);
  // biome-ignore lint/style/noProcessEnv: a person debugging a run asks for what the stand-in saw.
  if (process.env.SYLO_STAND_IN_DEBUG !== undefined) {
    // biome-ignore lint/suspicious/noConsole: the stand-in's log, on request.
    console.error(standInLog);
  }
  await cleanup();
}

report();
process.exit(results.every((result) => result.ok) ? 0 : 1);
