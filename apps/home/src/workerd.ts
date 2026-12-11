// The workerd binary the repository pins (pnpm-lock.yaml), found through wrangler, which brings it: the one a home ships and runs, and the one
// the Workers test pool runs the edge's tests in (tools/src/test-workerd.test.ts keeps them one). It isn't a dependency of its own here.

import { spawn } from "node:child_process";
import { createRequire } from "node:module";

/** The path of the pinned workerd binary, and its version as its package says. */
export function workerdBinary(): { readonly path: string; readonly version: string } {
  const workerd = createRequire(createRequire(import.meta.url).resolve("wrangler/package.json"))("workerd") as {
    readonly default: string;
    readonly version: string;
  };
  return { path: workerd.default, version: workerd.version };
}

/** A running workerd: the port its first socket listens on, every socket's by name, everything it wrote so far, and how to stop it. */
export interface Running {
  readonly port: number;
  readonly ports: Readonly<Record<string, number>>;
  readonly stderr: () => string;
  /** What the Worker logged (its `console.log` lines). */
  readonly stdout: () => string;
  /** The process's id, for measuring it. */
  readonly pid: number;
  /**
   * Stops it with SIGTERM, then SIGKILL after `graceMs` if it is still running: workerd waits for requests in flight before it exits. On Windows,
   * where Node's SIGTERM ends a process outright, it waits for nothing.
   */
  readonly stop: (graceMs?: number) => Promise<void>;
}

/** Starts workerd with `args` (whose `--control-fd` must be 3) and waits for each of `sockets` to listen, or for it to exit first. */
export function startWorkerd(binary: string, args: readonly string[], sockets: readonly string[] = ["http"], cwd?: string): Promise<Running> {
  const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe", "pipe"], ...(cwd === undefined ? {} : { cwd }) });
  let stderr = "";
  let stdout = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  const stop = async (graceMs = 5000): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), graceMs);
    await exited;
    clearTimeout(timer);
  };
  return new Promise((resolve, reject) => {
    let control = "";
    const control3 = child.stdio[3];
    if (control3 === null || control3 === undefined || !("on" in control3)) {
      reject(new Error("workerd has no control descriptor"));
      return;
    }
    control3.on("data", (chunk: Buffer) => {
      control += chunk.toString("utf8");
      const ports: Record<string, number> = {};
      for (const line of control.split("\n").slice(0, -1)) {
        const message = JSON.parse(line) as { readonly event?: string; readonly socket?: string; readonly port?: number };
        if (message.event === "listen" && typeof message.socket === "string" && typeof message.port === "number") {
          ports[message.socket] = message.port;
        }
      }
      const [first] = sockets;
      if (first !== undefined && sockets.every((socket) => ports[socket] !== undefined)) {
        resolve({ port: ports[first] ?? 0, ports, stderr: () => stderr, stdout: () => stdout, pid: child.pid ?? 0, stop });
      }
    });
    child.once("exit", (code, signal) => reject(new Error(`workerd exited (${code ?? signal}) before it listened: ${stderr.trim()}`)));
    child.once("error", reject);
  });
}
