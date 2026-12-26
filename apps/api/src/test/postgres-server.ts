// The embedded Postgres server for the tests, in a process of its own: the package registers process exit hooks on import, and its
// `beforeExit` hook calls `process.exit(0)`, which in Vitest's own process replaced the exit code that said tests had failed.
// Started by the global setup (`postgres.ts`): writes the server's URL as one line on stdout once it accepts connections, then stops the
// server and deletes its files when stdin ends, at teardown or when the parent dies (on Windows, Node's job object ends this process then).
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import EmbeddedPostgres from "embedded-postgres";

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (address === null || typeof address === "string") {
    throw new RangeError("no TCP port");
  }
  return address.port;
}

// Listening from the start, as stdin can end while the server is still starting.
const stdinEnded = new Promise<void>((resolve) => {
  process.stdin
    .on("end", resolve)
    .on("close", resolve)
    .on("error", () => resolve());
  process.stdin.resume();
});

// What the server says while it starts, shown only if it fails to.
const log: string[] = [];
let started = false;
const port = await freePort();
// `SYLO_PG_PARENT` puts the folder where a caller looks at its files (tools/dev-qa/chats-stack.ts); the tests leave it out.
// biome-ignore lint/style/noProcessEnv: a process of its own, which no Config reaches; its one read of the environment.
const dir = await mkdtemp(join(process.env.SYLO_PG_PARENT ?? tmpdir(), "sylo-api-pg-"));
const server = new EmbeddedPostgres({
  // The whole folder, so the package's own cleanup on Ctrl+C (`persistent: false`) deletes it too.
  databaseDir: dir,
  port,
  user: "postgres",
  password: "postgres",
  authMethod: "scram-sha-256",
  persistent: false,
  initdbFlags: ["--encoding=UTF8", "--no-sync"],
  postgresFlags: ["-c", "listen_addresses=127.0.0.1", "-c", "fsync=off", "-c", "synchronous_commit=off", "-c", "full_page_writes=off"],
  onLog: (message: string) => {
    if (!started) {
      log.push(message);
    }
  },
});
let code = 0;
try {
  await server.initialise();
  await server.start();
  started = true;
  process.stdout.write(`postgres://postgres:postgres@127.0.0.1:${port}/postgres\n`);
  await stdinEnded;
} catch (error) {
  process.stderr.write(`embedded Postgres failed: ${String(error)}\n${log.join("")}\n`);
  code = 1;
} finally {
  // `stop` waits for the server's next exit event, which never comes once it has exited: so not after a failed start (which means it has),
  // and at most 30 s after a crash.
  if (started) {
    setTimeout(() => process.exit(1), 30_000).unref();
    // The package deletes the folder itself once the server exits, and fails when Windows still holds a file in it: the rm below retries.
    await server.stop().catch((error: unknown) => {
      if (!(error instanceof Error && "code" in error && ["EBUSY", "EPERM", "ENOTEMPTY"].includes(String(error.code)))) {
        throw error;
      }
    });
  }
  // Windows releases a stopped server's files a while after it exits: rm retries EBUSY and its kin, and a folder still held after that is
  // left in the temporary folder rather than failing a run whose tests passed.
  await rm(dir, { recursive: true, force: true, maxRetries: 25, retryDelay: 200 }).catch((error: unknown) => {
    process.stderr.write(
      `embedded Postgres: couldn't delete its folder (${error instanceof Error ? error.name : "error"}); it stays in the temporary folder\n`,
    );
  });
}
// Explicit, so the package's `beforeExit` hook decides nothing here either.
process.exit(code);
