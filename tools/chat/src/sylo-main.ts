#!/usr/bin/env -S node --conditions=@sylo/source
import { homedir } from "node:os";
import { exitCodes } from "./chat.ts";
import { UsageError } from "./options.ts";
import { runProgram } from "./sylo-cli.ts";

process.exitCode = await main(process.argv.slice(2));
// Everything is closed by now; this only stops a server that never finishes the close handshake from holding the terminal.
setTimeout(() => process.exit(), 2000).unref();

async function main(argv: readonly string[]): Promise<number> {
  try {
    const program = process.argv[1] ?? "sylo";
    return await runProgram(argv, { home: homedir(), environ: process.env, output: process.stdout, errors: process.stderr, program });
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write(`sylo: ${error.message}\nsylo --help lists the options.\n`);
      return exitCodes.setup;
    }
    throw error;
  }
}
