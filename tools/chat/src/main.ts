import { homedir } from "node:os";
import { exitCodes, runChat } from "./chat.ts";
import { ModuleMissing } from "./core-module.ts";
import { EchoHostError, runEchoHost } from "./echo-host.ts";
import { runLab } from "./lab.ts";
import { LabFailure } from "./lab-client.ts";
import { HELP, parseChatArgs, UsageError } from "./options.ts";
import { runPeople } from "./people-cli.ts";
import { SignInError } from "./sign-in.ts";
import { TokenError } from "./tokens.ts";

process.exitCode = await main(process.argv.slice(2));
// Everything is closed by now; this only stops a server that never finishes the close handshake from holding the terminal.
setTimeout(() => process.exit(), 2000).unref();

async function main(argv: readonly string[]): Promise<number> {
  try {
    if (argv[0] === "lab") {
      return await runLab(argv.slice(1), { home: homedir(), environ: process.env, output: process.stdout, input: process.stdin });
    }
    if (argv[0] === "people") {
      return await runPeople(argv.slice(1), { home: homedir(), environ: process.env, output: process.stdout });
    }
    const command = parseChatArgs(argv);
    if (command.kind === "help") {
      process.stdout.write(`${HELP}\n`);
      return exitCodes.done;
    }
    if (command.options.mode.kind === "echo-host") {
      return await runEchoHost(command.options, { home: homedir(), environ: process.env, output: process.stdout });
    }
    return await runChat(command.options, { home: homedir(), environ: process.env, input: process.stdin, output: process.stdout });
  } catch (error) {
    if (error instanceof UsageError) {
      const help = argv[0] === "people" ? "pnpm chat people --help" : "pnpm chat --help";
      process.stderr.write(`sylo-chat: ${error.message}\n${help} lists the options.\n`);
      return exitCodes.setup;
    }
    if (
      error instanceof TokenError ||
      error instanceof SignInError ||
      error instanceof ModuleMissing ||
      error instanceof EchoHostError ||
      error instanceof LabFailure
    ) {
      process.stderr.write(`sylo-chat: ${error.message}\n`);
      return exitCodes.setup;
    }
    throw error;
  }
}
