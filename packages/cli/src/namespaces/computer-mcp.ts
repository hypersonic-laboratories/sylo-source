// `sylo computer mcp` (docs/specs/commands/v1.md, rule 223): the MCP servers on your computer as tools. A server is a program that offers tools over its
// standard input and output; it is registered by a name, asked what it offers and called, all through `sylo-mcp`, which the computer holds and which
// starts the server for each call and stops it after. Nothing here reaches the computer except as a run of its own shell (rule 123), so a result is
// outside content in the same words, and a key a server needs is kept with `sylo browser keep` and handed to it by its name, never seen.
import { type Call, CommandError, defineCommand } from "../command.ts";
import type { Computer, ComputerLanguage, SyloContext } from "../context.ts";

const NAME = /^[a-z][a-z0-9_-]{0,31}$/u;
const TOOL = /^[A-Za-z0-9_.-]{1,64}$/u;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u;
/** Longest a registered command line, the arguments of a call and a list of variables are. */
const MAX_COMMAND = 2000;
const MAX_ARGS = 20_000;
const MAX_PAIRS = 1000;
/** A call's seconds: the server's own limit is 90 s, and the run that carries it gets room to start and print. */
const CALL_SECONDS = 110;
const SHORT_SECONDS = 30;

const bad = (message: string, hint?: string): CommandError =>
  new CommandError({ code: "invalid_flag_value", message, ...(hint === undefined ? {} : { hint }) });

/** A word safe to put in a shell script: in single quotes, with each quote in it closed, escaped and opened again. */
function quoted(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`;
}

/** KEY=value pairs separated by commas, as the flags give them; a value holds no comma, so a longer one is set with sylo computer run. */
function pairs(text: string | undefined, flag: string, value: (key: string, given: string) => boolean): [string, string][] {
  if (text === undefined || text.trim() === "") {
    return [];
  }
  return text.split(",").map((each) => {
    const at = each.indexOf("=");
    const key = at < 0 ? "" : each.slice(0, at).trim();
    const given = at < 0 ? "" : each.slice(at + 1);
    if (!ENV_NAME.test(key) || !value(key, given)) {
      throw bad(
        `--${flag} is KEY=value pairs separated by commas.`,
        flag === "secret" ? "The value is the name a key was kept under with sylo browser keep." : undefined,
      );
    }
    return [key, given];
  });
}

/** A heredoc word the arguments do not hold, so the arguments reach the tool exactly as written. */
function endOf(text: string): string {
  let end = "SYLO_MCP_ARGS_END";
  for (let n = 1; text.includes(end); n++) {
    end = `SYLO_MCP_ARGS_END_${n}`;
  }
  return end;
}

/** A program for the box to run. */
export interface ComputerProgram {
  readonly language: ComputerLanguage;
  readonly code: string;
  readonly seconds?: number | undefined;
  /** Run as a job that goes on after the call (`sylo computer run --background`, rule 226), not as a run that waits. */
  readonly background?: true | undefined;
}

/** What the command borrows from `sylo computer run`, given by computer.ts so this file never imports it back. */
export interface RunsShell {
  /** Runs the program and says what came of it, with no question asked. */
  readonly ranText: (program: ComputerProgram, ctx: SyloContext) => Promise<string>;
  readonly taskOnly: (computer: Computer) => void;
}

export const defineComputerMcp = ({ ranText, taskOnly }: RunsShell) =>
  defineCommand(
    {
      namespace: "computer",
      action: "mcp",
      summary: "Use an MCP server on your computer: register it, list its tools and call one.",
      description:
        'An MCP server is a program that offers tools over its standard input and output, such as one npx starts; install what it needs first with sylo computer run. --name with --command registers it (--secret KEY=kept-name hands it a key kept with sylo browser keep, --env KEY=value a plain variable); with --tools lists its tools, with --tool one schema; with --call <tool> and --args \'{"json":"object"}\' calls it; with --remove forgets it. With no flag, lists what is registered. Each call starts the server and stops it after, within 90 s.',
      gate: "write",
      flags: [
        { name: "name", type: "string", description: "The server's name: lower-case letters, digits, - and _, from a letter.", maxLength: 32 },
        { name: "command", type: "string", description: "With --name, the command line that starts it, such as npx -y @scope/server.", maxLength: MAX_COMMAND },
        {
          name: "secret",
          type: "string",
          description: "With --command, KEY=kept-name pairs: each key kept with sylo browser keep reaches the server as the variable KEY.",
          maxLength: MAX_PAIRS,
        },
        { name: "env", type: "string", description: "With --command, KEY=value pairs for plain variables, with no secret in them.", maxLength: MAX_PAIRS },
        { name: "tools", type: "boolean", description: "With --name, list the server's tools." },
        { name: "tool", type: "string", description: "With --tools, show this one tool's whole schema.", maxLength: 64 },
        { name: "call", type: "string", description: "With --name, the tool to call.", maxLength: 64 },
        { name: "args", type: "string", description: "With --call, the tool's arguments as a JSON object.", maxLength: MAX_ARGS },
        { name: "remove", type: "boolean", description: "With --name, forget the server." },
      ],
      output: { maxChars: 7000 },
      examples: [
        {
          command: 'sylo computer mcp --name files --command "npx -y @modelcontextprotocol/server-filesystem /home/neko/Sylo"',
          description: "Register a server.",
        },
        { command: "sylo computer mcp --name files --tools", description: "What it offers." },
        { command: 'sylo computer mcp --name files --call list_directory --args \'{"path":"/home/neko/Sylo"}\'', description: "Call one of its tools." },
      ],
    },
    async (flags, call: Call<SyloContext>) => {
      taskOnly(call.ctx.computer);
      const { name } = flags;
      if (name !== undefined && !NAME.test(name)) {
        throw bad("--name is lower-case letters, digits, - and _, from a letter, up to 32 characters.");
      }
      const run = (code: string, seconds: number): Promise<string> => ranText({ language: "shell", code, seconds }, call.ctx);
      // Registering a server, listing its tools and calling one start a program (the server, or the npx that fetches it); listing what is registered and
      // forgetting one start none.
      const start = (code: string, seconds: number): Promise<string> => run(code, seconds);
      if (name === undefined) {
        return await listed(flags, run);
      }
      const chosen = [flags.command !== undefined, flags.tools === true, flags.call !== undefined, flags.remove === true].filter(Boolean).length;
      if (chosen !== 1) {
        throw bad("Give one of --command, --tools, --call or --remove with --name.");
      }
      if (flags.command !== undefined) {
        return await start(registration(name, flags), SHORT_SECONDS);
      }
      if (flags.remove === true) {
        return await run(`sylo-mcp remove ${quoted(name)}`, SHORT_SECONDS);
      }
      if (flags.tools === true) {
        return await start(toolsOf(name, flags.tool), CALL_SECONDS);
      }
      return await start(callOf(name, flags.call, flags.args), CALL_SECONDS);
    },
  );

interface Flags {
  readonly command?: string | undefined;
  readonly tool?: string | undefined;
  readonly args?: string | undefined;
  readonly secret?: string | undefined;
  readonly env?: string | undefined;
}
type Run = (code: string, seconds: number) => Promise<string>;

/** With no `--name`: what is registered, and nothing else may be given. */
function listed(
  flags: Flags & { readonly tools?: boolean | undefined; readonly call?: string | undefined; readonly remove?: boolean | undefined },
  run: Run,
): Promise<string> {
  const given = flags.command !== undefined || flags.tools === true || flags.call !== undefined || flags.remove === true;
  if (given || flags.tool !== undefined || flags.args !== undefined || flags.secret !== undefined || flags.env !== undefined) {
    throw bad("These flags go with --name.");
  }
  return run("sylo-mcp list", SHORT_SECONDS);
}

/** `sylo-mcp add`: the command, plain variables and kept keys, each word quoted for the shell. */
function registration(name: string, flags: Flags): string {
  const command = flags.command ?? "";
  if (command.trim() === "" || command.includes("\n")) {
    throw bad("--command is one line that starts the server.");
  }
  const env = pairs(flags.env, "env", (_key, given) => given.length <= 500);
  const secrets = pairs(flags.secret, "secret", (_key, given) => NAME.test(given));
  const words = [
    quoted(name),
    quoted(command),
    ...env.map(([key, given]) => quoted(`${key}=${given}`)),
    ...secrets.flatMap(([key, given]) => ["--secret", quoted(`${key}=${given}`)]),
  ];
  return `sylo-mcp add ${words.join(" ")}`;
}

function toolsOf(name: string, tool: string | undefined): string {
  if (tool !== undefined && !TOOL.test(tool)) {
    throw bad("--tool is a tool's name.");
  }
  return `sylo-mcp tools ${quoted(name)}${tool === undefined ? "" : ` ${quoted(tool)}`}`;
}

/** Whether `text` is a JSON object (not an array, a string or null). */
function isJsonObject(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/** `sylo-mcp call`: the arguments reach the tool exactly as written, from a heredoc whose end they cannot hold. */
function callOf(name: string, tool: string | undefined, given: string | undefined): string {
  if (tool === undefined || !TOOL.test(tool)) {
    throw bad("--call is a tool's name.", "sylo computer mcp --name <server> --tools lists them.");
  }
  const args = given ?? "{}";
  if (!isJsonObject(args)) {
    throw bad("--args is a JSON object.", 'Such as --args \'{"path":"/home/neko/Sylo"}\'.');
  }
  const end = endOf(args);
  return `sylo-mcp call ${quoted(name)} ${quoted(tool)} <<'${end}'\n${args}\n${end}`;
}
