// An entry of the backend run as the image runs it, with the same hardening flags, from source: its exit code and its log lines.
import { type ChildProcess, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const FLAGS = ["--disallow-code-generation-from-strings", "--disable-proto=throw", "--conditions=@sylo/source"];
const SESSION = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
const EDGE = generateKeyPairSync("ed25519").publicKey.export({ format: "jwk" });

/** The keys every deployment needs, made for this run. */
export const KEYS = {
  SESSION_TOKEN_KEY: `session-1:${String(SESSION.d)}`,
  SESSION_TOKEN_KEYS: JSON.stringify({ "session-1": SESSION.x }),
  SERVICE_KEYS: JSON.stringify({ "edge-1": EDGE.x }),
};

/** An entry's source file, by its path under `src/`: `main.ts`, `commercial/main.ts`. */
export function entryFile(path: string): string {
  return fileURLToPath(new URL(`../${path}`, import.meta.url));
}

export interface Run {
  readonly code: number | null;
  readonly lines: readonly Record<string, unknown>[];
}

const children: ChildProcess[] = [];

/** Kills every process `launch` started that may still run: each test file calls it after each test. */
export function killLaunched(): void {
  for (const child of children.splice(0)) {
    child.kill();
  }
}

/** Starts `entry` with `args` and nothing of this process's environment but `env`; its log lines arrive in `lines` as they're written. */
export function launch(entry: string, args: readonly string[], env: Record<string, string>): { child: ChildProcess; lines: Record<string, unknown>[] } {
  // Windows needs SYSTEMROOT to load its socket provider; nothing else of the parent's environment is passed on.
  // biome-ignore lint/style/noProcessEnv: copies one platform variable into the child's otherwise explicit environment.
  const platform = process.env.SYSTEMROOT === undefined ? {} : { SYSTEMROOT: process.env.SYSTEMROOT };
  const child = spawn(process.execPath, [...FLAGS, entry, ...args], { env: { ...platform, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  const lines: Record<string, unknown>[] = [];
  let buffered = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    buffered += chunk;
    const complete = buffered.split("\n");
    buffered = complete.pop() ?? "";
    lines.push(...complete.filter((line) => line !== "").map((line) => JSON.parse(line)));
  });
  return { child, lines };
}

/** Runs `entry` to its exit. */
export async function run(entry: string, args: readonly string[], env: Record<string, string>): Promise<Run> {
  const { child, lines } = launch(entry, args, env);
  const [code] = await once(child, "exit");
  return { code, lines };
}

/** A port nothing listens on now, for one server to take. */
export async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return typeof address === "object" && address !== null ? address.port : 0;
}
