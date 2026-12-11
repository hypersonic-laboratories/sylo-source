// The check container's runner: a rootless Podman container with no network, a read-only root, no
// capabilities, no secrets and no environment but a short allowlist, over the files mounted read-only. Its entrypoint (`container-entry.ts`) is data-only
// TypeScript, so nothing submitted is ever run. This module only builds the command and reads the one JSON answer; it never reads a submitted file itself.

import { type ChildProcess, spawn as nodeSpawn } from "node:child_process";
import type { SubmissionChecks } from "./check.ts";

export interface ContainerOptions {
  /** The image, pinned by digest (`name@sha256:...`): a tag can move under the check. */
  readonly image: string;
  /** A host folder holding `submission` and `context.json`; mounted read-only at `/in`. */
  readonly directory: string;
  readonly seconds?: number;
  readonly memory?: string;
  readonly cpus?: number;
}

/** The environment the container sees: nothing but this. */
export const CONTAINER_ENV: Readonly<Record<string, string>> = { LANG: "C.UTF-8", NODE_ENV: "production" };
/** The host variables the `podman` process itself keeps (rootless Podman needs them to find its runtime directory); no secret rides on any of them. */
export const HOST_ENV_ALLOWLIST: readonly string[] = ["PATH", "HOME", "XDG_RUNTIME_DIR", "TMPDIR"];

const IMAGE_BY_DIGEST = /^[a-z0-9][a-z0-9./_-]*(?::[a-z0-9._-]+)?@sha256:[0-9a-f]{64}$/u;
export const OUTPUT_CAP = 4 * 1024 * 1024;

export class ContainerError extends Error {}

/** The arguments of `podman`. Throws on an image that is not pinned by digest or a folder with characters a mount option would read. */
export function containerArgs(options: ContainerOptions): string[] {
  if (!IMAGE_BY_DIGEST.test(options.image)) {
    throw new ContainerError("the check image is pinned by digest");
  }
  if (!/^\/[A-Za-z0-9._/-]+$/u.test(options.directory) || options.directory.includes("..")) {
    throw new ContainerError("the folder is an absolute path of plain characters");
  }
  const seconds = options.seconds ?? 120;
  return [
    "run",
    "--rm",
    "--pull=never",
    "--network",
    "none",
    "--read-only",
    "--cap-drop",
    "all",
    "--security-opt",
    "no-new-privileges",
    "--pids-limit",
    "64",
    "--cpus",
    String(options.cpus ?? 1),
    "--memory",
    options.memory ?? "1g",
    "--memory-swap",
    options.memory ?? "1g",
    "--timeout",
    String(seconds),
    "--user",
    "65534:65534",
    "--tmpfs",
    "/tmp:rw,noexec,nosuid,size=16m",
    "--unsetenv-all",
    ...Object.entries(CONTAINER_ENV).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
    "--mount",
    `type=bind,src=${options.directory},dst=/in,ro=true`,
    options.image,
    "/in",
  ];
}

/** The host environment `podman` runs with: the allowlist, nothing else (none of the bot's own provider keys reach the child). */
// biome-ignore lint/style/noProcessEnv: the environment is the question, and a caller can pass its own.
export function hostEnv(from: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return Object.fromEntries(HOST_ENV_ALLOWLIST.flatMap((name) => (from[name] === undefined ? [] : [[name, from[name] as string]])));
}

export type Spawn = (command: string, args: readonly string[], options: { env: Record<string, string>; stdio: ["ignore", "pipe", "ignore"] }) => ChildProcess;

/** Runs the check and parses its one JSON line. Fails closed: a timeout, a non-zero exit or unparseable output throws `ContainerError`, and the submission waits. */
export function runInContainer(options: ContainerOptions, spawn: Spawn = nodeSpawn as unknown as Spawn): Promise<SubmissionChecks> {
  const args = containerArgs(options);
  const limit = ((options.seconds ?? 120) + 10) * 1000;
  return new Promise((resolve, reject) => {
    const child = spawn("podman", args, { env: hostEnv(), stdio: ["ignore", "pipe", "ignore"] });
    const out: Buffer[] = [];
    let size = 0;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new ContainerError("the check timed out"));
    }, limit);
    child.stdout?.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > OUTPUT_CAP) {
        child.kill("SIGKILL");
        reject(new ContainerError("the check answered with too much"));
        return;
      }
      out.push(chunk);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new ContainerError(`the check did not start: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new ContainerError(`the check exited with ${code}`));
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(out).toString("utf8")) as SubmissionChecks;
        if (parsed.v !== 1 || !Array.isArray(parsed.checks) || typeof parsed.pass !== "boolean") {
          throw new Error("shape");
        }
        resolve(parsed);
      } catch {
        reject(new ContainerError("the check's answer is not checks.json"));
      }
    });
  });
}
