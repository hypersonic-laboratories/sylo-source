// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all lint/security/noSecrets: a test rig, not product code
// biome-ignore-all lint/style/noProcessEnv: the rig is configured by its stack's environment
// biome-ignore-all lint/suspicious/noShadow: a test rig, not product code
// biome-ignore-all lint/suspicious/noConsole: the rig's output is its console and its files.
// The person's Chrome for the rig: the real extension, built from the source under test for this edge and backend, loaded unpacked into Chrome for Testing,
// and paired to the account through the extension's REAL pairing (its popup shows a code, the phone approves it through the backend).
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Chrome, extensionIdOf, extensionWorker, launchChrome } from "./cdp.ts";
import type { Phone } from "./phone.ts";
import type { Site } from "./site.ts";
import { log, now, type Stack, until } from "./util.ts";

export interface Browser {
  readonly chrome: Chrome;
  readonly extensionId: string;
  /** The folder the unpacked extension is loaded from. */
  readonly extensionDir: string;
  readonly helper: string;
  readonly baseline: ReadonlySet<number>;
  /** The windows Sylo opened and has not closed: Chrome's own list, less the windows there were before any task. */
  syloWindows(): Promise<{ windowId: number; pages: string[] }[]>;
  workerEval(expression: string): Promise<unknown>;
  /** Wall-clock marks (ms) of the pairing: `start`, `chromeUp`, `workerUp`, `popupOpen`, `code`, `approveStart`, `approved`, `connected`. */
  readonly marks: Readonly<Record<string, number>>;
  /** Where the extension worker's console is kept, when it is watched. */
  readonly consoleFile: string | undefined;
  /** Whether the extension's service worker is running now (Chrome lists a stopped worker no more). */
  workerAlive(): Promise<boolean>;
}

export interface BrowserOptions {
  /** A profile directory of its own: a fresh Chrome, no earlier pairing. */
  readonly profile?: string;
  /** The extension worker's console file. */
  readonly consoleName?: string;
  /** Whether DevTools is attached to the worker to keep its console (which also keeps a real worker from sleeping). Default true. */
  readonly watch?: boolean;
}

/**
 * `RIG_IDLE_CLOSE_MS` (a rig-only knob, never a product default): the built worker's own idle limit for a tab is lowered to it, so the idle sweeps (every 60 s) reach a tab within a
 * case's minutes instead of 20. The edge's config can only lower this limit, so the rig sets it on the build in the rig's own folder. Exactly one place must be found, or the build is not the one the knob was written for.
 */
function idleLimit(dist: string): void {
  const ms = process.env.RIG_IDLE_CLOSE_MS;
  if (ms === undefined) {
    return;
  }
  const worker = join(dist, "background.js");
  const source = readFileSync(worker, "utf8");
  const own = /(tabs: \{ max: 10, opensPerMinute: 20, idleCloseMs: )20 \* 60 \* 1e3( \})/g;
  const found = source.match(own)?.length ?? 0;
  if (found !== 1 || !(Number(ms) >= 1000)) {
    throw new Error(`RIG_IDLE_CLOSE_MS=${ms}: expected one idle limit in the built worker and a value of at least 1000, found ${found}`);
  }
  writeFileSync(worker, source.replace(own, `$1${Number(ms)}$2`));
  log(`extension idle limit set to ${Number(ms)} ms (rig only)`);
}

/** The extension, built the way a developer builds it for a local stack: this edge's proxy and this backend, and the test site's host tolerated on the loopback. */
export function buildExtension(stack: Stack, out: string, linkPort: number): string {
  const dist = join(out, "extension-dist");
  mkdirSync(dist, { recursive: true });
  // A development link names the loopback hosts the guard tolerates (the test site is served from this machine). It names no account: pairing is what links.
  const devLink = join(out, "dev-link.json");
  writeFileSync(
    devLink,
    JSON.stringify({
      edge: "ws://127.0.0.1:1/",
      token: "rig",
      hostId: "rig-dev",
      exp: Date.now() + 3_600_000,
      secret: Buffer.alloc(32, 7).toString("base64url"),
      dev: { loopbackHosts: ["shop.example.com", "accounts.example.com"] },
    }),
  );
  execFileSync(
    "node",
    [
      "build.mjs",
      "--env",
      "local",
      "--edge",
      `ws://127.0.0.1:${linkPort}/`,
      "--api",
      `http://127.0.0.1:${stack.ports.api}`,
      "--wasm",
      stack.wasm,
      "--out",
      dist,
      "--dev-link",
      devLink,
      // (the build also writes build.json and the worker looks at it each minute: case 16 swaps it under a working task; for every other case the id never changes)
      "--self-reload",
    ],
    { cwd: join(stack.src, "apps/extension"), env: { ...process.env, SYLO_ESBUILD: stack.esbuild }, stdio: "inherit" },
  );
  idleLimit(dist);
  // The build is told apart by its id, not its name: a manifest key (a throwaway public key made here) fixes the id Chrome gives the unpacked folder.
  const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const manifestFile = join(dist, "manifest.json");
  writeFileSync(manifestFile, `${JSON.stringify({ ...JSON.parse(readFileSync(manifestFile, "utf8")), key }, null, 2)}\n`);
  log(`extension built (id ${extensionIdOf(key)})`);
  return dist;
}

/** The key the rig put in the built extension's manifest. */
function manifestKey(extension: string): string {
  const key = (JSON.parse(readFileSync(join(extension, "manifest.json"), "utf8")) as { key?: unknown }).key;
  if (typeof key !== "string") {
    throw new Error("the built extension carries no manifest key");
  }
  return key;
}

export async function startBrowser(stack: Stack, site: Site, out: string, extension: string, phone: Phone, options: BrowserOptions = {}): Promise<Browser> {
  const marks: Record<string, number> = { start: now() };
  const consoleFile = options.watch === false ? undefined : join(out, options.consoleName ?? "extension-console.log");
  const chrome = await launchChrome({
    binary: stack.chrome,
    extension,
    profile: options.profile ?? join(stack.run, "chrome-profile"),
    debugPort: stack.ports.debug,
    spki: site.spki,
    out,
    size: "900,700",
  });
  const { cdp } = chrome;
  marks.chromeUp = now();
  const worker = await extensionWorker(cdp, extensionIdOf(manifestKey(extension)));
  marks.workerUp = now();
  log("the extension's worker is up");
  if (consoleFile !== undefined) {
    await cdp.watchConsole(worker.targetId, consoleFile).catch((error: unknown) => log(`worker console not watched: ${String(error)}`));
  }
  const workerEval = (expression: string): Promise<unknown> => cdp.evalIn(worker.targetId, expression);
  // The popup, opened as a person opens it: with no link kept, the extension begins its pairing and the popup shows the code.
  const popup = await cdp.openTab(`chrome-extension://${worker.id}/popup.html`);
  marks.popupOpen = now();
  const code = await until(
    "the pairing code in the popup",
    async () => {
      const text = (await cdp.evalIn(popup, "document.querySelector('.code')?.textContent ?? ''").catch(() => "")) as string;
      if (text.replace(/[^A-Za-z0-9]/g, "").length >= 8) {
        return text;
      }
      // a popup that waits for the person's name and a press (an older popup): press Connect
      await cdp.evalIn(popup, "[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Connect'))?.click()").catch(() => undefined);
      return undefined;
    },
    60_000,
    200,
  );
  marks.code = now();
  log("the popup shows its code; the phone approves it");
  marks.approveStart = now();
  await phone.approvePairing(code.trim());
  marks.approved = now();
  await until("the popup shows Connected", async () => (await cdp.evalIn(popup, "document.body.innerText.includes('Connected') && !!document.querySelector('.dot.online')").catch(() => false)) === true, 90_000, 100);
  marks.connected = now();
  log("the extension is paired and its link is online");
  await cdp.closeTab(popup);
  // extension pages (the welcome tab) are not Sylo's windows: they are closed, and the rig's own helper tab (which decodes pictures) stays in the first window
  for (const target of (await cdp.targets()).filter((each) => each.type === "page" && each.url.startsWith(`chrome-extension://${worker.id}/`))) {
    await cdp.closeTab(target.targetId);
  }
  const helper = await cdp.openTab("about:blank");
  const baseline = new Set((await cdp.windows()).keys());
  log(`baseline: ${baseline.size} window(s)`);
  return {
    chrome,
    extensionId: worker.id,
    extensionDir: extension,
    helper,
    baseline,
    workerEval,
    marks,
    consoleFile,
    async workerAlive() {
      return (await cdp.targets()).some((target) => target.type === "service_worker" && target.url === `chrome-extension://${worker.id}/background.js`);
    },
    async syloWindows() {
      const out: { windowId: number; pages: string[] }[] = [];
      for (const [windowId, pages] of await cdp.windows()) {
        if (!baseline.has(windowId)) {
          out.push({ windowId, pages: pages.map((page) => (page.url.startsWith("http") ? new URL(page.url).origin : page.url.slice(0, 40))) });
        }
      }
      return out;
    },
  };
}
