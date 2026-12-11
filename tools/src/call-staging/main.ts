// `pnpm call:staging [--check | --dry-run]`: phone calls put in place on staging (setup.ts says what it does; docs/ops/phone.md when).
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { type Command, optionsOf, type Ran, runSetup } from "./setup.ts";

const REPO = fileURLToPath(new URL("../../../", import.meta.url));

/** Runs a command with no shell, its stdin written and closed, its output collected rather than shown. */
function run(command: Command): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(command.program, [...command.args], { cwd: command.cwd, env: command.env, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => resolve({ code: 127, stdout: "", stderr: error.message }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString("utf8"), stderr: Buffer.concat(err).toString("utf8") }));
    child.stdin.end(command.stdin ?? "");
  });
}

const options = optionsOf(process.argv.slice(2));
if ("exit" in options) {
  (options.exit === 0 ? process.stdout : process.stderr).write(`${options.text}\n`);
  process.exitCode = options.exit;
} else {
  process.exitCode = await runSetup(
    {
      home: homedir(),
      repo: REPO,
      environ: process.env,
      out: (line) => process.stdout.write(`${line}\n`),
      err: (line) => process.stderr.write(`${line}\n`),
      run,
      fetch: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(15_000) }),
      random: (bytes) => new Uint8Array(randomBytes(bytes)),
    },
    options,
  );
}
