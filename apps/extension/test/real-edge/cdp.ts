// biome-ignore-all format: a test rig file, laid out as written
// biome-ignore-all lint/security/noSecrets: a test rig, not product code
// biome-ignore-all lint/style/noNestedTernary: a test rig, not product code
// biome-ignore-all lint/suspicious/noAssignInExpressions: a test rig, not product code
// biome-ignore-all lint/suspicious/noConsole: the rig's output is its console and its files.
// Chrome for Testing over its debug port: the browser-level DevTools connection, the window list as Chrome itself reports it (each page target's window),
// the extension's worker, and a helper page that decodes a picture the phone received so its pixels can be read. Chrome and its profile are the rig's own.
import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { alive, forgetPid, log, recordPid, scrub, sleep, until } from "./util.ts";

interface Message {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: Record<string, unknown>;
  error?: { message?: string };
  sessionId?: string;
}

export class Cdp {
  readonly #socket: WebSocket;
  readonly #waiting = new Map<number, (message: Message) => void>();
  readonly #listeners = new Set<(message: Message) => void>();
  #ids = 0;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(String(event.data)) as Message;
      if (message.id !== undefined) {
        this.#waiting.get(message.id)?.(message);
        this.#waiting.delete(message.id);
      } else {
        for (const listener of this.#listeners) {
          listener(message);
        }
      }
    });
  }

  static async connect(port: number): Promise<Cdp> {
    const version = (await until("the debug port", async () => fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json()).catch(() => undefined), 30_000, 250)) as {
      webSocketDebuggerUrl: string;
    };
    const socket = new WebSocket(version.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    return new Cdp(socket);
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, ms = 20_000): Promise<Record<string, unknown>> {
    const id = (this.#ids += 1);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#waiting.delete(id);
        reject(new Error(`${method}: no answer in ${ms} ms`));
      }, ms);
      this.#waiting.set(id, (message) => {
        clearTimeout(timer);
        if (message.error !== undefined) {
          reject(new Error(`${method}: ${message.error.message ?? "error"}`));
        } else {
          resolve(message.result ?? {});
        }
      });
      this.#socket.send(JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }));
    });
  }

  on(listener: (message: Message) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async targets(): Promise<{ targetId: string; type: string; url: string; title: string }[]> {
    const { targetInfos } = (await this.send("Target.getTargets")) as { targetInfos: { targetId: string; type: string; url: string; title: string }[] };
    return targetInfos;
  }

  /** Chrome's own window list: window id to the pages in it (extension pages and the rig's own tabs included; the caller tells those apart). */
  async windows(): Promise<Map<number, { url: string; targetId: string }[]>> {
    const out = new Map<number, { url: string; targetId: string }[]>();
    for (const target of (await this.targets()).filter((each) => each.type === "page")) {
      try {
        const { windowId } = (await this.send("Browser.getWindowForTarget", { targetId: target.targetId })) as { windowId: number };
        out.set(windowId, [...(out.get(windowId) ?? []), { url: target.url, targetId: target.targetId }]);
      } catch {
        // a target that went away between the two calls
      }
    }
    return out;
  }

  async evalIn(targetId: string, expression: string, awaitPromise = true): Promise<unknown> {
    const { sessionId } = (await this.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    try {
      const answer = (await this.send("Runtime.evaluate", { expression, awaitPromise, returnByValue: true }, sessionId)) as {
        result?: { value?: unknown };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      };
      if (answer.exceptionDetails !== undefined) {
        throw new Error(`evaluate: ${answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text ?? "threw"}`);
      }
      return answer.result?.value;
    } finally {
      await this.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
    }
  }

  /**
   * The visual viewport of a page as Chrome reports it (`Page.getLayoutMetrics`, CSS pixels): what the tab is laid out at after whoever drives its size
   * has written it. Read through its own session, so it neither moves nor disturbs what the extension holds.
   */
  async layoutOf(targetId: string): Promise<{ width: number; height: number }> {
    const { sessionId } = (await this.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    try {
      const metrics = (await this.send("Page.getLayoutMetrics", {}, sessionId)) as { cssVisualViewport?: { clientWidth: number; clientHeight: number } };
      return { width: metrics.cssVisualViewport?.clientWidth ?? 0, height: metrics.cssVisualViewport?.clientHeight ?? 0 };
    } finally {
      await this.send("Target.detachFromTarget", { sessionId }).catch(() => undefined);
    }
  }

  /** Keeps what a target says to its console (and its uncaught errors) in `file`, scrubbed: how the extension's worker is heard without a person at DevTools. */
  async watchConsole(targetId: string, file: string): Promise<void> {
    const { sessionId } = (await this.send("Target.attachToTarget", { targetId, flatten: true })) as { sessionId: string };
    const note = (kind: string, text: string): void => {
      try {
        appendFileSync(file, `${scrub(`[${new Date().toISOString()}] ${kind} ${text}`.replace(/\s+/g, " ")).slice(0, 700)}\n`);
      } catch {
        // a missing log is not a failure of the run
      }
    };
    this.on((message) => {
      if (message.sessionId !== sessionId) {
        return;
      }
      const params = message.params ?? {};
      if (message.method === "Runtime.consoleAPICalled") {
        const args = (params.args as { value?: unknown; description?: string }[] | undefined) ?? [];
        note(String(params.type), args.map((arg) => (typeof arg.value === "string" ? arg.value : arg.value !== undefined ? JSON.stringify(arg.value) : (arg.description ?? "?"))).join(" "));
      } else if (message.method === "Runtime.exceptionThrown") {
        const details = params.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
        note("exception", details?.exception?.description ?? details?.text ?? "?");
      } else if (message.method === "Log.entryAdded") {
        const entry = params.entry as { level?: string; text?: string } | undefined;
        note(`log.${entry?.level ?? "?"}`, entry?.text ?? "");
      }
    });
    await this.send("Runtime.enable", {}, sessionId);
    await this.send("Log.enable", {}, sessionId).catch(() => undefined);
  }

  async openTab(url: string): Promise<string> {
    const { targetId } = (await this.send("Target.createTarget", { url })) as { targetId: string };
    return targetId;
  }

  async closeTab(targetId: string): Promise<void> {
    await this.send("Target.closeTarget", { targetId }).catch(() => undefined);
  }

  close(): void {
    this.#socket.close();
  }
}

export interface Chrome {
  readonly pid: number;
  readonly profile: string;
  readonly cdp: Cdp;
  readonly process: ChildProcess;
  stop(): Promise<void>;
}

/** Chrome for Testing: headless (--headless=new), its own profile, the mock keychain flags, the Sylo window size, the extension loaded unpacked. */
export async function launchChrome(input: {
  readonly binary: string;
  readonly extension: string;
  readonly profile: string;
  readonly debugPort: number;
  readonly spki: string;
  readonly out: string;
  readonly size: string;
}): Promise<Chrome> {
  mkdirSync(input.profile, { recursive: true });
  const args = [
    "--headless=new",
    "--no-sandbox",
    "--use-mock-keychain",
    "--password-store=basic",
    `--user-data-dir=${input.profile}`,
    `--remote-debugging-port=${input.debugPort}`,
    // Chrome 137 and later switch the flag off unless this feature is disabled; a throwaway profile loading its own test extension is what it is for.
    "--disable-features=DisableLoadExtensionCommandLineSwitch",
    `--load-extension=${input.extension}`,
    `--disable-extensions-except=${input.extension}`,
    "--host-resolver-rules=MAP *.example.com 127.0.0.1",
    `--ignore-certificate-errors-spki-list=${input.spki}`,
    "--no-first-run",
    "--no-default-browser-check",
    `--window-size=${input.size}`,
    "about:blank",
  ];
  const child = spawn(input.binary, args, { stdio: ["ignore", "ignore", "pipe"], detached: true });
  if (child.pid === undefined) {
    throw new Error("chrome did not start");
  }
  const pid = child.pid;
  recordPid(pid);
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-20_000);
  });
  child.once("exit", () => writeFileSync(join(input.out, "chrome-stderr.log"), scrub(stderr)));
  log(`chrome started (pid ${pid}), window size ${input.size}`);
  const cdp = await Cdp.connect(input.debugPort);
  return {
    pid,
    profile: input.profile,
    cdp,
    process: child,
    async stop() {
      cdp.close();
      try {
        process.kill(-pid, "SIGTERM");
      } catch {
        // already gone
      }
      for (let tries = 0; tries < 40 && alive(pid); tries += 1) {
        await sleep(250);
      }
      if (alive(pid)) {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          // already gone
        }
      }
      forgetPid(pid);
    },
  };
}

/** The id Chrome gives an extension whose manifest carries `key` (a base64 DER public key): the first 128 bits of its SHA-256, each hex digit written a to p. */
export function extensionIdOf(key: string): string {
  return createHash("sha256").update(Buffer.from(key, "base64")).digest("hex").slice(0, 32).replace(/[0-9a-f]/g, (digit) => String.fromCharCode(97 + Number.parseInt(digit, 16)));
}

/** The extension's service worker target, found by the id its manifest key fixes (never by its display name, which differs by build: Sylo, Sylo Staging, Sylo Dev; a newer Chrome for Testing also carries component workers). */
export async function extensionWorker(cdp: Cdp, id: string): Promise<{ targetId: string; id: string }> {
  return until(
    "the extension's worker",
    async () => {
      const target = (await cdp.targets()).find((each) => each.type === "service_worker" && each.url === `chrome-extension://${id}/background.js`);
      return target === undefined ? undefined : { targetId: target.targetId, id };
    },
    30_000,
    500,
  );
}

/** The mean colour of a picture and the share of near-white pixels in it (a page of blue with white text reads blue with some white; a blank window reads white or black). */
export async function pixelsOf(cdp: Cdp, helper: string, jpeg: Uint8Array): Promise<{ r: number; g: number; b: number; white: number; width: number; height: number }> {
  const base64 = Buffer.from(jpeg).toString("base64");
  const value = await cdp.evalIn(
    helper,
    `(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
      const canvas = new OffscreenCanvas(32, 32);
      const context = canvas.getContext("2d");
      context.drawImage(bitmap, 0, 0, 32, 32);
      const data = context.getImageData(0, 0, 32, 32).data;
      let r = 0, g = 0, b = 0, white = 0;
      for (let i = 0; i < data.length; i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; if (data[i] > 225 && data[i + 1] > 225 && data[i + 2] > 225) white += 1; }
      const n = data.length / 4;
      return { r: r / n, g: g / n, b: b / n, white: white / n, width: bitmap.width, height: bitmap.height };
    })()`,
  );
  return value as { r: number; g: number; b: number; white: number; width: number; height: number };
}
