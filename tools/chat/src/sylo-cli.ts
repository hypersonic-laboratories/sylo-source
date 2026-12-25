// `sylo` from a terminal: one command line of the catalogue your Sylo itself runs (@sylo/cli), read, checked and answered by the same code, with a
// context that reaches the dev user's Sylo as a device does: this client's sign-in, connection and signed session. What a command reads comes in the
// client protocol's own frames, so it reaches nothing a device of the person's can't.
import { ALL_COMMAND_CAPS, syloNamespaces } from "@sylo/cli/catalog";
import { CommandError, type Namespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { Note, NoteStore, SyloContext } from "@sylo/cli/context";
import { quote } from "@sylo/cli/parse";
import { ManualsRead } from "@sylo/cli/run";
import type { ListedNote } from "@sylo/protocol/client/frames";
import { chatCredentials, exitCodes } from "./chat.ts";
import { ModuleMissing } from "./core-module.ts";
import { LabClient, LabFailure, LabOutdated } from "./lab-client.ts";
import { readNotes } from "./lab-commands.ts";
import { type ChatOptions, parseChatArgs, UsageError } from "./options.ts";
import { printable } from "./render.ts";
import { SignInError } from "./sign-in.ts";
import { TokenError } from "./tokens.ts";

export const SYLO_HELP = `Usage:
  sylo [--env local|staging|dev] [--url <ws url>] [--api <url>] [--user <id>] [--timeout <seconds>] <command>

Run one sylo command as a device of the dev user's, print its result and exit.

  sylo --env dev --user dev-bench note list
  sylo help             every command; sylo help <namespace> and sylo <namespace> <action> --help print their pages

It carries out sylo note list. The other commands' pages are there to read; running one says that nothing was run.

The options go before the command and mean what they mean to pnpm chat, whose sign-in this uses (pnpm chat --help).

Exit codes: 0 done; 1 the command failed or was not run, or your Sylo did not answer; 2 bad arguments, or no usable token or device; 3 your Sylo speaks a
newer protocol. A result goes to standard output, anything else to standard error.`;

/** What this client calls itself in `hello`. */
const SYLO_CLIENT = "sylo-chat-cli/0.1.0";

/** The commands carried out here: each one's whole context comes over the client protocol (`contextOver`). */
const CARRIED_OUT: ReadonlySet<string> = new Set(["note list"]);

/** The connection to a Sylo a command reads through. */
export type SyloLink = Pick<LabClient, "session" | "apply" | "until">;

export interface SyloIo {
  readonly home: string;
  readonly environ: Readonly<Record<string, string | undefined>>;
  readonly output: NodeJS.WritableStream;
  readonly errors: NodeJS.WritableStream;
  /** The program this runs as, which a line to run next names. */
  readonly program: string;
}

export interface LineResult {
  readonly text: string;
  readonly exit: number;
}

/**
 * Runs the command `words` name; `link` is called only by a command that reads the person's Sylo, so a help page or a refused line connects to nothing.
 * `start` is what comes before a command here, the program and its own options, as a line to run next begins.
 */
export async function runLine(words: readonly string[], link: () => Promise<SyloLink>, start: readonly string[] = ["sylo"]): Promise<LineResult> {
  let failure: unknown;
  const begins = shellLine(start);
  const outcome = await commandLine(begins.length).execute(shellLine(["sylo", ...words]), {
    manuals: new ManualsRead(),
    ctx: contextOver(link, (next) => `${begins} ${shellLine(next)}`),
    signal: new AbortController().signal,
    onInternalError: (error) => {
      failure = error;
    },
  });
  // The command line tells a model only `internal_error`; a person at a terminal is told what it was (a refused token, a Sylo that didn't answer).
  if (failure !== undefined) {
    throw failure;
  }
  if (outcome.error === undefined) {
    return { text: outcome.text, exit: exitCodes.done };
  }
  return { text: outcome.text, exit: outcome.ran === true ? exitCodes.failed : exitCodes.setup };
}

/** Runs `sylo <argv>` to its exit code. Rejects with `UsageError` for arguments it can't read. */
export async function runProgram(argv: readonly string[], io: SyloIo): Promise<number> {
  const { own, words } = split(argv);
  const parsed = parseChatArgs(own, io.environ);
  if (parsed.kind === "help") {
    io.output.write(`${SYLO_HELP}\n`);
    return exitCodes.done;
  }
  if (words.length === 0) {
    throw new UsageError("sylo takes a command, such as note list");
  }
  const { options } = parsed;
  let client: LabClient | undefined;
  try {
    const link = async (): Promise<SyloLink> => {
      client ??= await connect(options, io);
      return client;
    };
    const { text, exit } = await runLine(words, link, [io.program, ...own]);
    (exit === exitCodes.done ? io.output : io.errors).write(`${printable(text)}\n`);
    return exit;
  } catch (error) {
    const exit = exitOf(error);
    if (exit === undefined || !(error instanceof Error)) {
      throw error;
    }
    io.errors.write(`sylo: ${error.message}\n`);
    return exit;
  } finally {
    client?.close();
  }
}

/** The words as one line a shell reads back exactly, which the command line reads the same way. */
function shellLine(words: readonly string[]): string {
  return words.map(quote).join(" ");
}

/** The exit code of a failure that is said in one line; undefined for one that is a bug here. */
function exitOf(error: unknown): number | undefined {
  if (error instanceof LabOutdated) {
    return exitCodes.outdated;
  }
  if (error instanceof SignInError || error instanceof TokenError || error instanceof ModuleMissing) {
    return exitCodes.setup;
  }
  return error instanceof LabFailure ? exitCodes.failed : undefined;
}

async function connect(options: ChatOptions, io: SyloIo): Promise<LabClient> {
  const credentials = await chatCredentials(options, io);
  // The first token comes before the connection, so a sign-in that can't work says so, rather than a connection that keeps retrying.
  await credentials.token();
  return await LabClient.connect({ url: options.url, credentials, timeoutMs: options.timeoutMs, client: SYLO_CLIENT });
}

const OWN_OPTIONS: ReadonlySet<string> = new Set(["--env", "--url", "--api", "--user", "--timeout"]);

/** This client's own options, which come first, and the words of the command, whose flags are all the command's. */
function split(argv: readonly string[]): { readonly own: readonly string[]; readonly words: readonly string[] } {
  let at = 0;
  for (let word = argv[at]; word?.startsWith("-") === true; word = argv[at]) {
    const [name = ""] = word.split("=", 1);
    if (name === "--help" || name === "-h") {
      return { own: ["--help"], words: [] };
    }
    if (!OWN_OPTIONS.has(name)) {
      throw new UsageError(`${name} isn't an option of sylo's: a command's own flags go after it`);
    }
    at += word.includes("=") ? 1 : 2;
  }
  return { own: argv.slice(0, at), words: argv.slice(at) };
}

/**
 * The catalogue of a conversation's command line, whose commands not carried out here answer that nothing was run. `room` is what a line to run next may add
 * to a result, on top of what its command may print, so a full page never loses that line.
 */
function commandLine(room: number): CommandLine<SyloContext> {
  const namespaces = syloNamespaces({
    testActions: false,
    ledger: true,
    chats: true,
    caps: ALL_COMMAND_CAPS,
    profiles: true,
    coreMemory: true,
    learnedSkills: true,
    bundles: true,
  });
  // No manual is asked for first: no consequential command is carried out here, so each says so at once.
  return CommandLine.build(namespaces.map((namespace) => carriedOutHere(namespace, room))).withoutManualGate();
}

function carriedOutHere(namespace: Namespace<SyloContext>, room: number): Namespace<SyloContext> {
  return {
    ...namespace,
    commands: namespace.commands.map((command) => {
      const { definition } = command;
      const name = `${definition.namespace} ${definition.action}`;
      if (!CARRIED_OUT.has(name)) {
        return { definition, run: () => Promise.reject(notHere(name)) };
      }
      return { ...command, definition: { ...definition, output: { ...definition.output, maxChars: definition.output.maxChars + room } } };
    }),
  };
}

function notHere(name: string): CommandError {
  return new CommandError({
    code: "not_here",
    message: `Nothing was run: a terminal has no way yet to carry out sylo ${name}.`,
    hint: "Ask your Sylo for it in the chat: pnpm chat.",
  });
}

/** What the commands of `CARRIED_OUT` read of a context, and no more. */
function contextOver(link: () => Promise<SyloLink>, nextLine: NonNullable<SyloContext["nextLine"]>): SyloContext {
  const carried = {
    nextLine,
    store: { notes: notesOver(link) },
    clock: { now: () => Date.now(), zone: () => Intl.DateTimeFormat().resolvedOptions().timeZone },
  };
  // Safe as only a command in `CARRIED_OUT` is ever handed it: a command added there brings what it reads here.
  return carried as unknown as SyloContext;
}

/** The person's notes as the list command reads them, from the list a device is given (client protocol, rule 140), read once. */
function notesOver(link: () => Promise<SyloLink>): Pick<NoteStore, "readsSensitive" | "list"> {
  let read: Promise<readonly Note[]> | undefined;
  return {
    // A device of the person's shows them their own private notes, marked as such.
    readsSensitive: true,
    async list({ limit, offset, before, leaveOutFaded }) {
      read ??= link().then(async (client) => (await readNotes(client)).notes.map(noteOf));
      const notes = (await read).filter((note) => (before === undefined || note.id < before) && !(leaveOutFaded === true && note.faded === true));
      return notes.slice(offset, offset + limit);
    },
  };
}

/** A note as a frame lists it, as the commands know one. */
function noteOf({ note, ...listed }: ListedNote): Note {
  return { id: note, ...listed };
}
