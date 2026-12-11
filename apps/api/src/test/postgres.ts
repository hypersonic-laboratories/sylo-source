// Vitest global setup: one Postgres for the backend's tests. API_TEST_DATABASE_URL names a server you run (it must allow CREATE DATABASE);
// otherwise the embedded binaries start a throwaway server on a free local port, with durability off for speed.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  export interface ProvidedContext {
    adminDatabaseUrl: string;
  }
}

interface EmbeddedServer {
  readonly url: string;
  stop(): Promise<void>;
}

// Never import embedded-postgres here: its exit hooks would set Vitest's exit code (see postgres-server.ts), so it runs in a child.
async function startEmbedded(): Promise<EmbeddedServer> {
  const script = fileURLToPath(new URL("postgres-server.ts", import.meta.url));
  const child = spawn(process.execPath, [script], { stdio: ["pipe", "pipe", "inherit"] });
  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
  let url: string | undefined;
  for await (const line of createInterface({ input: child.stdout })) {
    url = line;
    break;
  }
  if (url === undefined) {
    throw new Error(`embedded Postgres exited with code ${await exited} before it accepted connections`);
  }
  child.stdout.resume();
  return {
    url,
    async stop() {
      child.stdin.end();
      const code = await exited;
      if (code !== 0) {
        throw new Error(`embedded Postgres exited with code ${code} while stopping`);
      }
    },
  };
}

export async function setup(project: TestProject): Promise<() => Promise<void>> {
  // biome-ignore lint/style/noProcessEnv: the test run's own switch, read once here.
  const given = process.env.API_TEST_DATABASE_URL;
  if (given !== undefined && given !== "") {
    project.provide("adminDatabaseUrl", given);
    return async () => undefined;
  }
  const server = await startEmbedded();
  project.provide("adminDatabaseUrl", server.url);
  return () => server.stop();
}
