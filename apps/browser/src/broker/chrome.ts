// Chrome's process in the box. The broker starts it rather than supervisord: the logins' load stops Chrome while the archive is unpacked and
// starts it again, Chrome's environment is the broker's to set (it never gets the start's secret, the browser-box spec's rule 5), and the
// DevTools pipe goes only to Chrome's own parent, which holds both of its ends.
import { type ChildProcess, spawn } from "node:child_process";
import { closeSync, openSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { BrokerLog } from "./calls.ts";
import { Cdp } from "./cdp.ts";

const START_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 10_000;

export interface ChromeOptions {
  /** The launcher that starts Chrome with the box's switches (image/chrome-launch.sh), `--remote-debugging-pipe` among them. */
  readonly launcher: string;
  /** Chrome's environment: the box's own, without the start's id and secret. */
  readonly env: Readonly<Record<string, string>>;
  readonly logFile: string | undefined;
  /** Where an exit nobody asked for is logged, with its code and signal alone. */
  readonly log?: BrokerLog;
}

/** One run of Chrome: whether the broker asked it to stop (or gave up on its start), and whether it exited without being asked. */
interface Life {
  asked: boolean;
  wentAway: boolean;
}

export class ChromeProcess {
  readonly #options: ChromeOptions;
  #child: ChildProcess | undefined;
  #exited: Promise<void> = Promise.resolve();
  #version: string | undefined;
  #life: Life | undefined;

  constructor(options: ChromeOptions) {
    this.#options = options;
  }

  /** Whether Chrome runs with its own sandbox turned off by the box's environment (`CHROME_SANDBOX=0`). */
  get sandboxOff(): boolean {
    return this.#options.env.CHROME_SANDBOX === "0";
  }

  get running(): boolean {
    return this.#child !== undefined && this.#child.exitCode === null && this.#child.signalCode === null;
  }

  /** Whether the last Chrome exited without the broker asking it to (a crash, or the kernel's OOM killer), until the next start. */
  get wentAway(): boolean {
    return this.#life?.wentAway === true && !this.running;
  }

  /** Chrome's version, as the running Chrome reported it at its start. */
  get version(): string | undefined {
    return this.#version;
  }

  /**
   * Starts Chrome on a blank tab with its DevTools on a pipe of the broker's (descriptors 3 and 4 in Chrome), and waits until Chrome answers
   * on it. The client it returns is the only way to Chrome's DevTools: Chrome opens no port.
   */
  async start(): Promise<Cdp> {
    const log = this.#options.logFile === undefined ? "ignore" : openSync(this.#options.logFile, "a");
    const child = spawn(this.#options.launcher, [], {
      env: { ...this.#options.env, CHROME_START_URL: "about:blank" },
      // Its own process group, so a stop that has to force it takes its helpers too.
      detached: true,
      stdio: ["ignore", log, log, "pipe", "pipe"],
    });
    if (typeof log === "number") {
      closeSync(log);
    }
    this.#child = child;
    this.#version = undefined;
    const life: Life = { asked: false, wentAway: false };
    this.#life = life;
    const exited = new Promise<void>((resolve) =>
      child.once("exit", (code, signal) => {
        if (!life.asked) {
          life.wentAway = true;
          // Content-free: how it ended, never what it showed.
          this.#options.log?.("box.chrome", { exited: true, code: code ?? -1, signal: signal ?? "none" });
        }
        resolve();
      }),
    );
    this.#exited = exited;
    const cdp = Cdp.overPipe(child.stdio[3] as Writable, child.stdio[4] as Readable);
    // Chrome reads the pipe once it has started; a command sent before waits in the pipe until then.
    const answered = cdp.send<{ product?: unknown }>("Browser.getVersion", {}, { timeoutMs: START_TIMEOUT_MS });
    const gone = exited.then(() => {
      throw new Error("Chrome exited as it started");
    });
    try {
      const { product } = await Promise.race([answered, gone]);
      this.#version = typeof product === "string" ? product.replace(/^[^/]*\//, "") : "unknown";
      await Promise.race([firstTab(cdp, Date.now() + START_TIMEOUT_MS), gone]);
    } catch (error) {
      answered.catch(() => undefined);
      gone.catch(() => undefined);
      cdp.close();
      life.asked = true;
      signalGroup(child, "SIGKILL");
      throw error instanceof Error && /^Chrome (exited|opened)/.test(error.message) ? error : new Error("Chrome didn't answer on its DevTools pipe");
    }
    gone.catch(() => undefined);
    return cdp;
  }

  /** Stops Chrome as a person closing it would, so its profile is written out; forced after 10 seconds. */
  async stop(cdp: Cdp | undefined): Promise<void> {
    const child = this.#child;
    if (child === undefined || !this.running) {
      return;
    }
    if (this.#life !== undefined) {
      this.#life.asked = true;
    }
    await cdp?.send("Browser.close", {}, { timeoutMs: 2000 }).catch(() => undefined);
    if (cdp === undefined || !cdp.open) {
      signalGroup(child, "SIGTERM");
    }
    const stopped = await Promise.race([this.#exited.then(() => true), delay(STOP_TIMEOUT_MS).then(() => false)]);
    if (!stopped) {
      signalGroup(child, "SIGKILL");
      await this.#exited;
    }
    this.#child = undefined;
  }

  /**
   * Whether Chrome's renderers run in its sandbox, as the kernel reports them (the browser-box spec, rule 57): Chrome wasn't started with its
   * sandbox off, and every renderer runs under its seccomp-bpf filter.
   */
  async sandboxed(): Promise<boolean> {
    if (this.sandboxOff) {
      return false;
    }
    const renderers = await rendererStatuses();
    return renderers.length > 0 && renderers.every((status) => /^Seccomp:\s*2$/m.test(status));
  }
}

// The pipe answers before Chrome has opened the tab of its start URL: a driver that attached then would open a blank tab of its own, and
// Chrome's would follow it as a second, in front of the one the calls work in.
async function firstTab(cdp: Cdp, deadline: number): Promise<void> {
  while (Date.now() < deadline) {
    const { targetInfos } = await cdp.send<{ targetInfos: readonly { type?: unknown }[] }>("Target.getTargets", {}, { timeoutMs: 2000 });
    if (targetInfos.some((info) => info.type === "page")) {
      return;
    }
    await delay(100);
  }
  throw new Error("Chrome opened no tab");
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (child.pid !== undefined) {
      process.kill(-child.pid, signal);
    }
  } catch {
    child.kill(signal);
  }
}

// The status of every Chrome renderer process the box runs, read from /proc.
async function rendererStatuses(): Promise<string[]> {
  const pids = (await readdir("/proc").catch(() => [])).filter((name) => /^\d+$/.test(name));
  const statuses = await Promise.all(
    pids.map(async (pid) => {
      const cmdline = await readFile(`/proc/${pid}/cmdline`, "utf8").catch(() => "");
      return cmdline.includes("--type=renderer") ? readFile(`/proc/${pid}/status`, "utf8").catch(() => undefined) : undefined;
    }),
  );
  return statuses.filter((status): status is string => status !== undefined);
}
