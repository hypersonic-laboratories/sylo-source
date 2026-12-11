// biome-ignore-all lint: a test rig file, not product code
// biome-ignore-all format: a test rig file, laid out as written
// The stack of the Locked browser run (locked-web.mjs names this file as SYLO_LOCKED_STACK): everything runs as `staging` on this machine behind one local TLS front that answers the
// staging hostnames, so the passkey origins are the real ones and nothing reaches the real staging. It starts, each with a pinned port, a pid on record and a bound lifetime:
// embedded Postgres, the backend, the edge Worker and the key-release Worker (one `wrangler dev`), the key page's Worker and the app's web build, then the scripted phone (locked-phone.ts).
//
// The password half needs the key-release Worker's lock member, which staging's built-in key set does not carry yet. The run makes its own master secret and PATCHES
// `BUILT_IN_KEY_SETS.staging` in this checkout for its whole life (a test-only overlay, never committed): the patch is applied after a check that the file is clean, reverted on every
// way out (stop, exit, a signal), and `stop()` fails if `git diff` of the file is not empty afterwards.
//
//   node --conditions=@sylo/source --import apps/extension/test/real-edge/hooks.mjs apps/keys/e2e/locked-web.mjs   (with SYLO_LOCKED_STACK=this file)
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createTlsServer } from "node:https";
import { createServer as createNet, connect as netConnect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STAGING_APP_HOST, STAGING_EDGE_HOST, STAGING_PASSKEY_DOMAIN } from "@sylo/protocol/deployments";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const keysDir = join(root, "apps/keys");
const KEY_SET_FILE = "packages/protocol/src/keyrelease/key-set.ts";
// every patched file ends with this marker; scripts/prepush.sh and tools/src/locked-readers.test.ts fail on it anywhere outside this folder, so a killed run's leftovers cannot be pushed
const MARK = "\n// SYLO-E2E-OVERLAY\n";
const LIFE_S = 5400;
const HOSTS = { app: STAGING_APP_HOST, keys: STAGING_PASSKEY_DOMAIN, edge: STAGING_EDGE_HOST, api: "api.staging.e2e.test" };
const log = (line) => console.log(`[stack +${((Date.now() - T0) / 1000).toFixed(0).padStart(4)}s] ${line}`);
const T0 = Date.now();

const freePorts = async (count) => {
  const servers = [];
  const ports = [];
  for (let i = 0; i < count; i += 1) {
    await new Promise((ok) => {
      const probe = createNet();
      probe.listen(0, "127.0.0.1", () => {
        ports.push(probe.address().port);
        servers.push(probe);
        ok();
      });
    });
  }
  for (const server of servers) server.close();
  return ports;
};
const sh = (cmd, args, options = {}) => {
  const out = spawnSync(cmd, args, { encoding: "utf8", ...options });
  if (out.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(" ")} failed: ${(out.stderr || out.stdout || "").slice(-600)}`);
  return out.stdout;
};

export async function start() {
  const run = mkdtempSync(join(tmpdir(), "locked-e2e-"));
  mkdirSync(join(run, "logs"));
  mkdirSync(join(run, "home"));
  mkdirSync(join(run, "xdg"));
  const pids = [];
  const recordPid = (name, pid) => {
    pids.push({ name, pid });
    appendFileSync(join(run, "pids.txt"), `${name} ${pid}\n`);
  };
  const [pgPort, apiPort, edgePort, inspPort, keysPort, keysInspPort, tlsPort] = await freePorts(7);
  const PINNED = { pgPort, apiPort, edgePort, inspPort, keysPort, keysInspPort, tlsPort };
  log(`run ${run} ports ${JSON.stringify(PINNED)}`);

  // ---------- the key-set overlay: guarded, reverted on every way out ----------
  // Three test-only patches of product source, each guarded by a clean `git diff` first and reverted on every way out: the key set (the lock member), and the two Durable Object
  // namespaces' jurisdiction (workerd has no jurisdictions, and staging asks for one: the Workers must run as staging for the passkey origins, so the jurisdiction is dropped).
  const OVERLAY_FILES = [KEY_SET_FILE, "apps/edge/src/sylo.ts", "apps/keyrelease/src/env.ts", "apps/keys/src/page/locked-relay.ts"];
  const keySetPath = join(root, KEY_SET_FILE);
  for (const file of OVERLAY_FILES) {
    if (spawnSync("git", ["diff", "--quiet", "--", file], { cwd: root }).status !== 0) throw new Error(`${file} is not clean: refusing to overlay it`);
  }
  const originals = new Map(OVERLAY_FILES.map((file) => [file, readFileSync(join(root, file))]));
  const originalKeySet = originals.get(KEY_SET_FILE);
  let overlaid = false;
  const extraFiles = [join(root, "apps/keyrelease/.dev.vars")];
  const revertOverlay = () => {
    for (const file of extraFiles) rmSync(file, { force: true });
    if (overlaid) {
      for (const [file, bytes] of originals) writeFileSync(join(root, file), bytes);
      overlaid = false;
    }
  };
  let stopped = false;
  const onSignal = (signal) => {
    revertOverlay();
    killAll();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("SIGHUP", onSignal);
  process.on("exit", () => {
    revertOverlay();
    killAll();
  });

  // ---------- the processes ----------
  const children = [];
  const start1 = (name, dir, cmd, args, env = process.env) => {
    const fd = openSync(join(run, "logs", `${name}.log`), "w");
    const child = spawn("timeout", ["--signal=TERM", "--kill-after=10", String(LIFE_S), cmd, ...args], { cwd: dir, env, detached: true, stdio: ["ignore", fd, fd] });
    closeSync(fd);
    recordPid(name, child.pid);
    children.push({ name, child });
    return child;
  };
  const descendants = (rootPid) => {
    const table = execFileSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" })
      .split("\n")
      .map((line) => line.trim().split(/\s+/).map(Number))
      .filter((pair) => pair.length === 2 && !pair.some(Number.isNaN));
    const out = [];
    const walk = (parent) => {
      for (const [pid, ppid] of table) if (ppid === parent) (out.push(pid), walk(pid));
    };
    walk(rootPid);
    return out;
  };
  let pgBin;
  function killAll() {
    for (const { child } of children) {
      const pid = child.pid;
      if (pid === undefined) continue;
      const family = descendants(pid);
      for (const target of [-pid, pid, ...family]) {
        try {
          process.kill(target, "SIGTERM");
        } catch {}
      }
      setTimeout(() => {
        for (const target of [-pid, pid, ...family]) {
          try {
            process.kill(target, "SIGKILL");
          } catch {}
        }
      }, 3000).unref();
    }
    children.length = 0;
    if (pgBin !== undefined) spawnSync(join(pgBin, "pg_ctl"), ["-D", join(run, "pgdata"), "stop", "-m", "immediate"], { stdio: "ignore" });
  }
  const waitFor = async (what, ms, probe) => {
    const end = Date.now() + ms;
    for (;;) {
      if (await probe().catch(() => false)) return;
      if (Date.now() > end) throw new Error(`${what} did not come up in ${ms / 1000}s`);
      await new Promise((r) => setTimeout(r, 500));
    }
  };
  const nodeBin = process.execPath;
  const baseEnv = { PATH: process.env.PATH, HOME: process.env.HOME, CI: "1", WRANGLER_SEND_METRICS: "false", EXPO_NO_TELEMETRY: "1" };

  try {
    // ---------- keys: the run's own session key, service keys and master secret ----------
    const jf = (file, key) => {
      const v = JSON.parse(readFileSync(join(run, file), "utf8"))[key];
      return typeof v === "string" ? v : JSON.stringify(v);
    };
    const sessionKeyOut = sh(nodeBin, ["--conditions=@sylo/source", "src/session-key.ts", "e2e"], { cwd: join(root, "apps/api") });
    writeFileSync(join(run, "sk.json"), sessionKeyOut);
    const serviceKeyOut = sh(nodeBin, ["--conditions=@sylo/source", "src/service-key.ts", "e2e"], { cwd: join(root, "apps/api") });
    writeFileSync(join(run, "svc.json"), serviceKeyOut);
    const SK = jf("sk.json", "private");
    const SKS = jf("sk.json", "public");
    const SVC = jf("svc.json", "public");
    const ESK = jf("svc.json", "private");
    rmSync(join(run, "sk.json"));
    rmSync(join(run, "svc.json"));
    const devOut = sh(nodeBin, ["--conditions=@sylo/source", "src/dev-key.ts", "--env", "staging", "lockedphone"], { cwd: join(root, "tools/chat"), env: { ...baseEnv, HOME: join(run, "home") } });
    const DSK = devOut.split("\n").find((line) => line.startsWith("DEV_SIGN_IN_KEYS="))?.slice("DEV_SIGN_IN_KEYS=".length);
    if (!DSK) throw new Error("no dev sign-in key");
    rmSync(join(root, "apps/keyrelease/.dev.vars"), { force: true });
    const master = sh(nodeBin, ["--conditions=@sylo/source", "src/keyrelease-secret.ts", "master", "--env", "local", "--generation", "1"], { cwd: join(root, "tools") });
    const krsvc = sh(nodeBin, ["--conditions=@sylo/source", "src/keyrelease-secret.ts", "service-key", "--env", "local", "--name", "keyrelease-local"], { cwd: join(root, "tools") }).trim();
    const publicSet = JSON.parse(master);
    if (publicSet.generations?.at(-1)?.lock === undefined) throw new Error("the run's key set has no lock member");
    const stagingSet = JSON.stringify({ ...publicSet, env: "staging" });

    // ---------- the overlay (this is the only edit of the checkout, reverted on every way out) ----------
    const source = originalKeySet.toString("utf8");
    const patched = source.replace(/('\{"env":"staging","generations":\[.*?\]\}')/, `'${stagingSet}'`);
    if (patched === source) throw new Error("the staging key set literal was not found to overlay");
    const patchFile = (file, from, to) => {
      const text = originals.get(file).toString("utf8");
      if (!text.includes(from)) throw new Error(`${file}: the line to overlay was not found`);
      writeFileSync(join(root, file), text.replace(from, to) + MARK);
    };
    overlaid = true;
    writeFileSync(keySetPath, patched + MARK);
    patchFile("apps/edge/src/sylo.ts", "env.SYLO : env.SYLO.jurisdiction(jurisdiction)", "env.SYLO : env.SYLO");
    // SYLO_REVERT_RELAY=1: the key page's relay refuses every write (the revert step 8 needs to come back red)
    if (process.env.SYLO_REVERT_RELAY === "1") patchFile("apps/keys/src/page/locked-relay.ts", "    if (typeof wire !== \"string\") {", "    if (typeof wire !== \"string\" || wire.length >= 0) {");
    patchFile("apps/keyrelease/src/env.ts", "env.PERSON : env.PERSON.jurisdiction(jurisdiction)", "env.PERSON : env.PERSON");
    log("key-set overlay applied (staging + run's lock member)");

    // ---------- the certificate for the staging hostnames and this machine ----------
    const sans = [...Object.values(HOSTS).map((h) => `DNS:${h}`), "DNS:localhost", "IP:127.0.0.1"].join(",");
    sh("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-pkeyopt", "ec_param_enc:named_curve", "-nodes", "-keyout", join(run, "e2e.key"), "-out", join(run, "e2e.crt"), "-days", "2", "-subj", "/CN=sylo-locked-e2e", "-addext", `subjectAltName=${sans}`]);
    const pub = sh("openssl", ["x509", "-in", join(run, "e2e.crt"), "-pubkey", "-noout"]);
    const der = spawnSync("openssl", ["pkey", "-pubin", "-outform", "der"], { input: pub });
    const spkiList = createHash("sha256").update(der.stdout).digest("base64");
    const system = existsSync("/etc/ssl/cert.pem") ? readFileSync("/etc/ssl/cert.pem") : Buffer.alloc(0);
    writeFileSync(join(run, "ca-bundle.pem"), Buffer.concat([system, readFileSync(join(run, "e2e.crt"))]));
    const tls = { key: readFileSync(join(run, "e2e.key")), cert: readFileSync(join(run, "e2e.crt")) };
    const BACKEND_HTTPS = `https://localhost:${tlsPort}`;

    // ---------- Postgres and the backend ----------
    pgBin = readdirSync(join(root, "node_modules/.pnpm")).filter((d) => d.startsWith("@embedded-postgres+darwin-")).map((d) => join(root, "node_modules/.pnpm", d, "node_modules/@embedded-postgres", d.replace("@embedded-postgres+", "").replace(/@.*/, ""), "native/bin"))[0];
    if (pgBin === undefined || !existsSync(join(pgBin, "initdb"))) throw new Error("no embedded postgres binary");
    sh(join(pgBin, "initdb"), ["-D", join(run, "pgdata"), "-U", "sylo", "--auth=trust", "--no-locale", "-E", "UTF8"]);
    sh(join(pgBin, "pg_ctl"), ["-D", join(run, "pgdata"), "-o", `-p ${pgPort} -h 127.0.0.1 -k ${run} -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off`, "-l", join(run, "logs", "pg.log"), "-w", "start"]);
    sh(nodeBin, ["-e", `import("pg").then(async ({ default: pg }) => { const c = new pg.Client({ host: "127.0.0.1", port: ${pgPort}, user: "sylo", database: "postgres" }); await c.connect(); await c.query("create database sylo"); await c.end(); });`], { cwd: join(root, "apps/api") });
    writeFileSync(join(run, "mail.jsonl"), "");
    writeFileSync(join(run, "fcm.jsonl"), "");
    writeFileSync(join(run, "fcm-sa.json"), (() => {
      const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      return JSON.stringify({ type: "service_account", project_id: "local-push", private_key_id: "a1", private_key: privateKey.export({ type: "pkcs8", format: "pem" }), client_email: "fcm@local-push.iam.gserviceaccount.com", token_uri: "https://oauth2.googleapis.com/token" });
    })());
    // the backend's blob store (a file's sealed bytes go there): the repository's own S3 stand-in, in this process, its objects kept for the leak scan
    const { S3StandIn, STANDIN_BUCKET, STANDIN_KEY } = await import("../../api/src/test/s3-standin.ts");
    const s3 = new S3StandIn();
    await s3.start();
    const API_URL = `http://127.0.0.1:${apiPort}`;
    const apiEnv = {
      ...baseEnv,
      SYLO_ENV: "staging",
      DATABASE_URL: `postgres://sylo@127.0.0.1:${pgPort}/sylo`,
      DATABASE_TLS: "off",
      PORT: String(apiPort),
      HOST: "127.0.0.1",
      PUBLIC_ORIGIN: API_URL,
      APP_ORIGINS: `https://${HOSTS.app},https://${HOSTS.keys}`,
      SESSION_TOKEN_KEY: SK,
      SESSION_TOKEN_KEYS: SKS,
      SERVICE_KEYS: SVC,
      KEYRELEASE_SERVICE_KEYS: krsvc,
      DEV_SIGN_IN_KEYS: DSK,
      CLOUDFLARE_EMAIL_TOKEN: "fake",
      CLOUDFLARE_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      EMAIL_FROM: "Sylo <push@example.test>",
      EDGE_URL: `https://${HOSTS.edge}`,
      BLOB_ENDPOINT: s3.endpoint,
      BLOB_BUCKET: STANDIN_BUCKET,
      BLOB_REGION: "auto",
      BLOB_ACCESS_KEY_ID: STANDIN_KEY.accessKeyId,
      BLOB_SECRET_ACCESS_KEY: STANDIN_KEY.secretAccessKey,
      BLOB_URL_STYLE: "path",
      MAIL_OUT: join(run, "mail.jsonl"),
      FCM_OUT: join(run, "fcm.jsonl"),
      FCM_SERVICE_ACCOUNT: readFileSync(join(run, "fcm-sa.json"), "utf8"),
    };
    sh(nodeBin, ["--conditions=@sylo/source", "src/main.ts", "migrate"], { cwd: join(root, "apps/api"), env: apiEnv });
    start1("api", join(root, "apps/api"), nodeBin, ["--import", join(root, "apps/extension/test/real-edge/stack/fcmcatch.mjs"), "--conditions=@sylo/source", "src/main.ts"], apiEnv);
    await waitFor("the backend", 60_000, async () => (await fetch(`${API_URL}/health`)).ok);
    log("backend up");

    // ---------- the edge and the key-release Worker ----------
    (() => {
      const vars = `BACKEND_URL=${BACKEND_HTTPS}\nSYLO_ENV=staging\n`;
      appendFileSync(join(root, "apps/keyrelease/.dev.vars"), vars);
      // the service-key tool wrote KEYRELEASE_SERVICE_KEY there too; the master secret above is MASTER_SECRET_1
    })();
    writeFileSync(join(run, "empty.env"), "");
    const edgeEnv = {
      ...baseEnv,
      XDG_CONFIG_HOME: join(run, "xdg"),
      XDG_CACHE_HOME: join(run, "xdg"),
      CLOUDFLARE_INCLUDE_PROCESS_ENV: "true",
      DEV_TOKENS: "{}",
      SESSION_TOKEN_KEYS: SKS,
      BACKEND_URL: BACKEND_HTTPS,
      EDGE_SERVICE_KEY: ESK,
      SSL_CERT_FILE: join(run, "ca-bundle.pem"),
      OPENROUTER_API_KEY: "e2e-no-model",
    };
    // The edge's wrangler config names no alias for six protocol subpaths its source imports (a deploy takes them from the package's built `dist`, which a checkout has not built):
    // this run's copy of the config adds them, so the Worker bundles from source. The copy is untracked and removed with the overlay.
    const edgeConfigText = readFileSync(join(root, "apps/edge/wrangler.jsonc"), "utf8");
    const extra = ["drive-locked", "drive-locked-pw", "remote-files", "remote-setup", "signin-by-itself", "turns"].map((n) => `    "@sylo/protocol/client/${n}": "../../packages/protocol/src/client/${n}.ts",`).join("\n");
    const edgeConfigPatched = edgeConfigText.replace('    "@sylo/protocol/client/drive":', `${extra}\n    "@sylo/protocol/client/drive":`);
    if (edgeConfigPatched === edgeConfigText) throw new Error("the edge's alias list was not found");
    const edgeConfigFile = join(root, "apps/edge/wrangler.e2e.jsonc");
    writeFileSync(edgeConfigFile, edgeConfigPatched);
    extraFiles.push(edgeConfigFile);
    const edge = start1(
      "edge",
      join(root, "apps/edge"),
      "./node_modules/.bin/wrangler",
      ["dev", "-c", "wrangler.e2e.jsonc", "-c", "../keyrelease/wrangler.jsonc", "--port", String(edgePort), "--inspector-port", String(inspPort), "--ip", "127.0.0.1", "--persist-to", join(run, "state"), "--env-file", join(run, "empty.env"), "--var", "SYLO_ENV:staging", "--var", `MODEL_BASE_URL:https://127.0.0.1:1/v1`, "--show-interactive-dev-session=false", "--log-level", "log"],
      edgeEnv,
    );
    await waitFor("the edge", 180_000, async () => (await fetch(`http://127.0.0.1:${edgePort}/health`)).ok);
    log("edge up");

    // ---------- the key page (built for staging, served by its Worker) and the app's web build ----------
    const API_BROWSER = `https://${HOSTS.api}`;
    writeFileSync(join(run, "pins.json"), JSON.stringify({ keys: [{ generation: 1, publicKey: (await import("../src/release/sign.ts")).testKey("e2e", "staging", 1).publicKey }] }));
    sh(nodeBin, [join(keysDir, "build.mjs"), "--env", "staging", "--api", API_BROWSER, "--release-keys", join(run, "pins.json")]);
    start1("keys", keysDir, join(root, "apps/edge/node_modules/.bin/wrangler"), ["dev", "--port", String(keysPort), "--ip", "localhost", "--inspector-port", String(keysInspPort), "--var", "ENVIRONMENT:staging", "--var", `API_ORIGIN:${API_BROWSER}`, "--show-interactive-dev-session=false"], { ...baseEnv, XDG_CONFIG_HOME: join(run, "xdg") });
    const webDir = join(root, "apps/app/dist/web");
    const build = spawnSync("pnpm", ["--filter", "@sylo/app", "build:web"], { cwd: root, encoding: "utf8", env: { ...baseEnv, EXPO_PUBLIC_SYLO_ENV: "staging", EXPO_PUBLIC_API_URL: API_BROWSER }, maxBuffer: 1 << 28 });
    writeFileSync(join(run, "logs", "app-build.log"), `${build.stdout}\n${build.stderr}`);
    if (build.status !== 0) throw new Error(`the app's web build failed: ${(build.stderr || build.stdout).slice(-800)}`);
    log("app web build done");
    await waitFor("the key page's Worker", 90_000, async () => (await fetch(`http://localhost:${keysPort}/`, { headers: { host: HOSTS.keys } })).ok);
    log("key page up");

    // ---------- the TLS front: the staging hostnames and this machine's own name for the backend ----------
    const taps = { frames: [], frameBytes: 0 };
    const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".wasm": "application/wasm", ".png": "image/png", ".svg": "image/svg+xml", ".ttf": "font/ttf", ".woff2": "font/woff2", ".ico": "image/x-icon", ".webp": "image/webp", ".mp4": "video/mp4" };
    const serveApp = (request, response) => {
      const path = decodeURIComponent((request.url ?? "/").split("?")[0]);
      for (const candidate of [join(webDir, path), join(webDir, `${path}.html`)]) {
        if (candidate.startsWith(webDir) && existsSync(candidate) && statSync(candidate).isFile()) {
          response.writeHead(200, { "content-type": MIME[extname(candidate)] ?? "application/octet-stream", "cache-control": "no-store" });
          response.end(readFileSync(candidate));
          return;
        }
      }
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      response.end(readFileSync(join(webDir, "index.html")));
    };
    const targetOf = (host) => {
      const bare = (host ?? "").split(":")[0];
      if (bare === HOSTS.keys) return { port: keysPort, host: "localhost" };
      if (bare === HOSTS.edge) return { port: edgePort, host: "127.0.0.1", edge: true };
      if (bare === HOSTS.api || bare === "localhost" || bare === "127.0.0.1") return { port: apiPort, host: "127.0.0.1" };
      return undefined;
    };
    const front = createTlsServer(tls, (request, response) => {
      const target = targetOf(request.headers.host);
      if (target === undefined) return serveApp(request, response);
      const forwarded = httpRequest({ host: target.host, port: target.port, method: request.method, path: request.url, headers: request.headers }, (reply) => {
        response.writeHead(reply.statusCode ?? 502, reply.headers);
        reply.pipe(response);
      });
      forwarded.on("error", () => response.writeHead(502).end());
      request.pipe(forwarded);
    });
    // a WebSocket upgrade is a raw tunnel; what the edge receives is read off it (client frames are masked) so a run can say whether a marker ever reached the edge
    front.on("upgrade", (request, socket, head) => {
      const target = targetOf(request.headers.host);
      if (target === undefined) return socket.destroy();
      const upstream = netConnect(target.port, target.host, () => {
        const lines = [`${request.method} ${request.url} HTTP/1.1`, ...Object.entries(request.headers).map(([k, v]) => `${k}: ${v}`), "", ""];
        upstream.write(lines.join("\r\n"));
        if (head.length > 0) upstream.write(head);
        socket.pipe(upstream);
        upstream.pipe(socket);
      });
      const tap = makeTap(taps);
      socket.on("data", (chunk) => tap(chunk, true));
      upstream.on("error", () => socket.destroy());
      socket.on("error", () => upstream.destroy());
      socket.on("close", () => upstream.destroy());
      upstream.on("close", () => socket.destroy());
    });
    await new Promise((ok, bad) => (front.once("error", bad), front.listen(tlsPort, "127.0.0.1", ok)));

    // ---------- the scripted phone ----------
    const { makePhone } = await import("./locked-phone.ts");
    const phone = await makePhone({ home: join(run, "home"), api: API_URL, edgeUrl: `ws://127.0.0.1:${edgePort}/connect`, user: "lockedphone" });
    log("phone up");

    const stackApi = {
      appUrl: `https://${HOSTS.app}`,
      keysOrigin: `https://${HOSTS.keys}`,
      launch: {
        hostResolverRules: Object.values(HOSTS).map((h) => `MAP ${h} 127.0.0.1:${tlsPort}`).join(", "),
        spkiList,
      },
      phone,
      run,
      ports: PINNED,
      taps,
      async signIn(page) {
        const code = await codeOn(page, "the web login's code");
        await phone.approvePairing(code);
      },
      async approveJoin(page) {
        const code = await codeOn(page, "the key page's join code");
        await phone.approvePairing(code);
      },
      scan(marker) {
        const needles = variants(marker);
        const inFiles = (dir) => {
          const found = [];
          const walk = (d) => {
            for (const entry of readdirSync(d, { withFileTypes: true })) {
              const p = join(d, entry.name);
              if (entry.isDirectory()) walk(p);
              else if (entry.isFile() && statSync(p).size < 200 * 1024 * 1024) {
                const bytes = readFileSync(p);
                if (needles.some((n) => bytes.includes(n))) found.push(p.replace(run, "<run>"));
              }
            }
          };
          try {
            walk(dir);
          } catch {}
          return found;
        };
        const blobs = [...s3.objects.values()].some((bytes) => needles.some((needle) => bytes.includes(needle)));
        const logs = readdirSync(join(run, "logs")).filter((n) => n !== "app-build.log").filter((n) => needles.some((needle) => readFileSync(join(run, "logs", n)).includes(needle)));
        return { storage: inFiles(join(run, "state")).length > 0 || blobs, blobObjects: s3.objects.size, storageFiles: inFiles(join(run, "state")), logs: logs.length > 0, logFiles: logs, frames: taps.frames.some((frame) => needles.some((needle) => frame.includes(needle))), frameBytes: taps.frameBytes };
      },
      async handSend() {
        throw new Error("handSend is not wired");
      },
      async stop() {
        if (stopped) return;
        stopped = true;
        try {
          phone.stop();
        } catch {}
        await s3.stop?.().catch?.(() => undefined);
        front.closeAllConnections?.();
        front.close();
        killAll();
        revertOverlay();
        rmSync(join(root, "apps/keyrelease/.dev.vars"), { force: true });
        const dirty = OVERLAY_FILES.filter((file) => spawnSync("git", ["diff", "--quiet", "--", file], { cwd: root }).status !== 0);
        if (dirty.length > 0) throw new Error(`${dirty.join(", ")} still modified after the overlay was reverted`);
        log("stopped; overlay files clean");
        process.off("SIGINT", onSignal);
        process.off("SIGTERM", onSignal);
        process.off("SIGHUP", onSignal);
      },
    };
    return stackApi;
  } catch (error) {
    revertOverlay();
    killAll();
    rmSync(join(root, "apps/keyrelease/.dev.vars"), { force: true });
    throw error;
  }
}

/** The pairing code a sheet shows (the app's login page, or the key page's join sheet in its frame): ten characters in two groups of five. */
async function codeOn(page, what) {
  const end = Date.now() + 60_000;
  const pattern = /\b[A-Z0-9]{5}-[A-Z0-9]{5}\b/;
  for (;;) {
    for (const frame of page.frames()) {
      const text = await frame.evaluate(() => document.body?.innerText ?? "").catch(() => "");
      const found = pattern.exec(text);
      if (found) return found[0];
    }
    if (Date.now() > end) throw new Error(`${what} never showed`);
    await new Promise((r) => setTimeout(r, 300));
  }
}

/** Raw bytes, as the marker is in them and as base64 or base64url of them at any alignment. */
function variants(marker) {
  const out = [Buffer.from(marker)];
  for (let pad = 0; pad < 3; pad += 1) {
    const b64 = Buffer.from(" ".repeat(pad) + marker).toString("base64");
    const middle = b64.slice(4, -4);
    out.push(Buffer.from(middle), Buffer.from(middle.replaceAll("+", "-").replaceAll("/", "_")));
  }
  return out;
}

/** A WebSocket frame reader for the client's direction (masked): each text or binary payload is kept as a latin1 string for `scan`. */
function makeTap(taps) {
  let buffer = Buffer.alloc(0);
  let skippedHead = false;
  return (chunk, fromClient) => {
    if (!fromClient) return;
    buffer = Buffer.concat([buffer, chunk]);
    if (!skippedHead) {
      // the upgrade request was consumed by Node's HTTP parser before the socket's own data; frames only follow after the 101
      skippedHead = true;
    }
    for (;;) {
      if (buffer.length < 2) return;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let at = 2;
      if (length === 126) {
        if (buffer.length < 4) return;
        length = buffer.readUInt16BE(2);
        at = 4;
      } else if (length === 127) {
        if (buffer.length < 10) return;
        length = Number(buffer.readBigUInt64BE(2));
        at = 10;
      }
      const maskAt = at;
      if (masked) at += 4;
      if (buffer.length < at + length) return;
      const payload = Buffer.from(buffer.subarray(at, at + length));
      if (masked) for (let i = 0; i < payload.length; i += 1) payload[i] ^= buffer[maskAt + (i % 4)];
      buffer = buffer.subarray(at + length);
      taps.frameBytes += payload.length;
      taps.frames.push(payload.toString("latin1"));
    }
  };
}
