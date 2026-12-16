// How the supervisor starts a process in the container: as its own user, in a process group of its own (so a terminal's Ctrl-C reaches the
// supervisor alone, which stops each in order), with every line it writes passed on under its name.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Child, Exit, ProcessSpec } from "./supervisor.ts";

/** Each line a stream writes, onto the container's own stream under the process's name, and then to `watch`. */
export function passOn(name: string, from: NodeJS.ReadableStream, to: NodeJS.WritableStream, watch?: (line: string) => void): Promise<void> {
  const lines = createInterface({ input: from, crlfDelay: Number.POSITIVE_INFINITY });
  lines.on("line", (line) => {
    to.write(`[${name}] ${line}\n`);
    try {
      watch?.(line);
    } catch {
      // The line is passed on; a failing reader of it can't stop the output or the server.
    }
  });
  return new Promise((resolve) => lines.once("close", resolve));
}

export function spawnProcess(spec: ProcessSpec): Child {
  // The supervisor alone runs as root; every process it starts runs as its own user, with no capability of root's.
  if (spec.user.uid === 0 || spec.user.gid === 0) {
    throw new Error(`${spec.name} would run as root, as no process the server starts does`);
  }
  const child = spawn(spec.command, [...spec.args], {
    uid: spec.user.uid,
    gid: spec.user.gid,
    env: { ...spec.env },
    cwd: spec.cwd ?? "/",
    detached: true,
    stdio: [spec.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
  const { stdout, stderr } = child;
  if (stdout === null || stderr === null) {
    throw new Error("a process started without its output pipes");
  }
  let captured = "";
  const outDone =
    spec.capture === true
      ? new Promise<void>((resolve) => {
          stdout.setEncoding("utf8");
          stdout.on("data", (chunk: string) => {
            captured += chunk;
          });
          stdout.once("close", resolve);
        })
      : passOn(spec.name, stdout, process.stdout, spec.watch);
  const errDone = passOn(spec.name, stderr, process.stderr, spec.watch);
  if (spec.input !== undefined) {
    child.stdin?.end(spec.input);
  }
  const exited = new Promise<Exit>((resolve) => {
    child.once("error", () => resolve({ code: 127, signal: null }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  }).then(async (exit) => {
    // Its last lines are passed on before its end is reported, but no longer than a second: a process it left behind may hold the pipes open.
    await Promise.race([Promise.all([outDone, errDone]), new Promise((resolve) => setTimeout(resolve, 1_000).unref())]);
    return exit;
  });
  return {
    kill: (signal) => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(signal);
      }
    },
    exited,
    output: exited.then(() => captured),
  };
}
