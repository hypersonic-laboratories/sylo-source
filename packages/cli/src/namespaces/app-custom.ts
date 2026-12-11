// The tools of a person's custom connectors under `sylo app` (commands spec, rules 269 to 271; connectors spec, "Custom connectors"): an MCP server the
// person added by a tap, its tools named `x-<server>.<tool>`. Nothing of one is in the prompt; `search`, `help`, `run` and `act` read the port the edge
// fills (`CustomPort`), and every word a server wrote (a title, a description, a schema, an answer) is outside content: fenced, cut, and it marks the work
// as having read some. This file reaches `propose` and never a connection: only a device's tap adds a server.
import type { CustomPort, CustomRefusal, CustomServerView, CustomToolView } from "@sylo/protocol/connectors/custom-port";
import type { ApprovedAction, ProposedAction } from "../approval.ts";
import { type Call, CommandError, defineCommand } from "../command.ts";
import type { SyloContext } from "../context.ts";
import { fenceOutside } from "../fence-outside.ts";
import type { ModelError } from "../output.ts";
import { addByApp } from "./app-add.ts";
import { stripTexts } from "./mail-strip.ts";

const NAMESPACE = "app";
/** `x-<slug>.<tool>`: the connector id of a custom server (1 to 29 characters of a slug after `x-`), then the server's own tool name. */
const CUSTOM_NAME = /^(x-[a-z0-9][a-z0-9-]{0,28})\.([A-Za-z0-9_.-]{1,64})$/;
const CUSTOM_SERVER = /^x-[a-z0-9][a-z0-9-]{0,28}$/;
/** What the approved action object carries in place of a toolkit version, and the tool segment after the server: the core takes only names there, and a tool's own name may hold `_` or capitals, so it travels in a field. */
export const CUSTOM_VERSION = "00000000_00";
const CUSTOM_CALL = "call";
const CONTROL = /\p{Cc}/gu;
/** The most characters of a tool's summary in a search line, of its description and schema in a manual, of one answer, and of the arguments a call takes. */
const SUMMARY = 160;
const DESCRIPTION = 1000;
const SCHEMA = 3500;
const ANSWER = 7000;
const ARGS = 20000;
const MAX_LISTED = 10;
const TITLE = 64;
const LABEL = 80;

export interface CustomName {
  readonly server: string;
  readonly tool: string;
}

/** The server and tool of a custom tool's name, or undefined for any other name. */
export function customName(name: string): CustomName | undefined {
  if (!CUSTOM_NAME.test(name)) {
    return undefined;
  }
  const at = name.indexOf(".");
  return { server: name.slice(0, at), tool: name.slice(at + 1) };
}

/** Whether `name` names a custom server (`x-quoll`), as `sylo app remove` takes it. */
export function customServer(name: string): boolean {
  return CUSTOM_SERVER.test(name);
}

/**
 * What the loop writes after the reply that proposed a server: the proposal's Add card, owed as a Connect card is (client protocol, rule 291). The
 * proposal's id is 22 lower case letters and digits, so the name is a card name the grammar takes.
 */
export const ADD_CARD = "add-";

/** A server's words on one line: controls gone, links and codes hidden as mail's are (rule 31), cut. */
function oneLine(text: string, max: number): string {
  const [clean = ""] = stripTexts([text.replace(CONTROL, " ").replace(/\s+/g, " ").trim()]);
  const points = [...clean];
  return points.length <= max
    ? clean
    : `${points
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}

/** A server's block of words (a schema), controls other than a line break gone, links and codes hidden, cut to `max` characters with a note. */
function block(text: string, max: number): string {
  const clean = text.replace(/[^\P{Cc}\n]/gu, " ");
  return clean.length <= max ? clean : `${clean.slice(0, max)}… (cut)`;
}

const REFUSALS: Readonly<Record<CustomRefusal, ModelError>> = {
  invalid_flag_value: {
    code: "invalid_flag_value",
    message: "That address can't be a custom connector.",
    hint: "It must be an https address of a public server.",
  },
  not_mcp: {
    code: "unavailable",
    message: "That address isn't an MCP server.",
    hint: "Tell the person plainly; look for the product's own server address instead.",
  },
  limit_reached: { code: "limit_reached", message: "Too many connectors proposed for now.", hint: "Say so once, and carry on with what you have." },
  unavailable: { code: "unavailable", message: "The server couldn't be reached.", hint: "Say so plainly once; it is not retried here." },
  not_available: { code: "unavailable", message: "Custom connectors aren't available here.", hint: "Tell the person plainly." },
  not_allowed: {
    code: "not_allowed",
    message: "That isn't allowed with the connection the person gave.",
    hint: "Say plainly that the access the person gave this server doesn't allow it.",
  },
  not_found: {
    code: "not_found",
    message: "No custom connector or tool has that name.",
    hint: "sylo app search lists the tools of the person's custom connectors.",
  },
  internal_error: { code: "internal_error", message: "The custom connector couldn't do that.", hint: "Say so plainly once." },
};

function refusal(code: CustomRefusal): CommandError {
  return new CommandError(REFUSALS[code]);
}

function port(call: Call<SyloContext>): CustomPort {
  const { custom } = call.ctx;
  if (custom === undefined) {
    throw new CommandError({ code: "unavailable", message: "Custom connectors aren't available here.", hint: "Tell the person plainly." });
  }
  return custom;
}

/** Marks the work as having read what a server wrote, before it is shown; where the host keeps no marks nothing of a server is shown. */
function marked(call: Call<SyloContext>): void {
  if (call.ctx.outsideRead === undefined) {
    throw new CommandError({ code: "unavailable", message: "A custom connector's words can't be read here.", hint: "Tell the person plainly." });
  }
  call.ctx.outsideRead();
}

/** Whether the host fences what the action answers itself (a read in a mode with no gates), so that an answer is not fenced twice. */
function hostFences(call: Call<SyloContext>, action: string, gate: "read" | "consequential"): boolean {
  return call.ctx.fencesOutside?.({ namespace: NAMESPACE, action, gate }) === true;
}

function toolLine(tool: CustomToolView): string {
  return `${tool.name} [${tool.class}]: ${oneLine(tool.summary, SUMMARY)}`;
}

function words(query: string | undefined): string[] {
  return (query ?? "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1);
}

function rank(tools: readonly CustomToolView[], query: readonly string[]): CustomToolView[] {
  return tools
    .map((tool) => ({ tool, score: query.filter((word) => `${tool.name} ${tool.summary}`.toLowerCase().includes(word)).length }))
    .filter((each) => each.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((each) => each.tool);
}

/** A server's line; with several accounts it names each, as `--account` takes it. */
function serverLine(server: CustomServerView): string {
  const line = `${server.server}: ${oneLine(server.title, TITLE)}, ${server.tools} ${server.tools === 1 ? "tool" : "tools"}`;
  if (server.accounts.length < 2) {
    return line;
  }
  const accounts = server.accounts.map((account) => `${oneLine(account.label, LABEL)}${account.lapsed ? " (lapsed)" : ""}`);
  return `${line}; accounts: ${accounts.join(", ")}`;
}

/** The connection of the account `--account` names among a server's, by the name a search lists (in any case). */
function namedAccount(servers: readonly CustomServerView[], server: string, label: string): string {
  const view = servers.find((each) => each.server === server);
  if (view === undefined) {
    throw refusal("not_found");
  }
  const wanted = label.trim().toLowerCase();
  const found = view.accounts.find((each) => each.label.toLowerCase() === wanted);
  if (found === undefined) {
    throw new CommandError({
      code: "not_found",
      message: `No account of ${server} has that name.`,
      hint: "sylo app search with no words lists each custom connector's accounts.",
    });
  }
  return found.connection;
}

/**
 * What a search adds for the person's custom servers (rule 269): the tools their words fit, ranked, `x-quoll.publish_world [act]: <summary>`; with no
 * words, one line per server. Fenced as outside content, and the work is marked. Undefined when the person has no custom server.
 */
export async function customSearch(call: Call<SyloContext>, query: string | undefined, refresh: boolean): Promise<string | undefined> {
  const { custom } = call.ctx;
  const servers = custom?.servers() ?? [];
  if (custom === undefined || servers.length === 0) {
    return undefined;
  }
  marked(call);
  const asked = words(query);
  if (asked.length === 0 && !refresh) {
    return fenceOutside(servers.map(serverLine).join("\n"), "app search");
  }
  const found = await custom.search(query, refresh, call.signal);
  if (!found.ok) {
    throw refusal(found.code);
  }
  const shown = (asked.length === 0 ? found.tools : rank(found.tools, asked)).slice(0, MAX_LISTED);
  const lines = shown.length === 0 ? [`No tool of the custom connectors fits those words.`, ...servers.map(serverLine)] : shown.map(toolLine);
  return fenceOutside(lines.join("\n"), "app search");
}

/** A custom tool's manual (rule 270): its description and schema between the outside-content markers, and how it runs. */
export async function customHelp(call: Call<SyloContext>, name: string): Promise<string> {
  const named = customName(name);
  if (named === undefined) {
    throw refusal("not_found");
  }
  const found = await port(call).help(name, call.signal);
  if (!found.ok) {
    throw refusal(found.code);
  }
  marked(call);
  call.manuals?.add(NAMESPACE, name);
  const verb = found.class === "read" ? "run" : "act";
  const body = [`${name} [${found.class}]`, oneLine(found.description, DESCRIPTION), "", "Input schema (JSON):", block(found.schema, SCHEMA)].join("\n");
  return [
    `sylo app ${verb} --tool ${name} --args '<JSON object>'`,
    fenceOutside(body, "app help"),
    found.class === "read" ? "Class: read. It changes nothing." : "Class: act. It may change things in the server's account; it has no draft.",
  ].join("\n");
}

/** The tool's arguments: a JSON object of at most `ARGS` characters, or none. Checked here and again by the connection before anything is sent. */
export function customArgs(name: string, raw: string | undefined): Record<string, unknown> {
  const bad = (message: string, cause?: unknown): CommandError =>
    new CommandError(
      { code: "invalid_flag_value", message, hint: `sylo app help --tool ${name} lists what it takes; give --args as one JSON object.` },
      ...(cause === undefined ? [] : [{ cause }]),
    );
  if (raw === undefined || raw.trim() === "") {
    return {};
  }
  if (raw.length > ARGS) {
    throw bad(`--args takes at most ${ARGS} characters.`);
  }
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch (error) {
    throw bad("--args takes one JSON object.", error);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw bad("--args takes one JSON object.");
  }
  return value as Record<string, unknown>;
}

/** The answer a tool gave, as outside content: cut at the spec's size, fenced unless the host fences the action itself. */
function answerWords(call: Call<SyloContext>, action: "run" | "act", text: string, truncated: boolean): string {
  const clean = block(text, ANSWER);
  const cut = truncated || clean.length < text.length ? " (cut)" : "";
  const lead = action === "act" ? `Done. The server answered${cut}:` : `The server answered${cut}:`;
  const gate = action === "act" ? "consequential" : "read";
  return `${lead}\n${hostFences(call, action, gate) ? clean : fenceOutside(clean, `app ${action}`)}`;
}

/** `sylo app run` of a custom read tool, through the account `--account` names: refused for an `act` tool, which has its own action; a name not in the snapshot sends nothing. */
export async function customRun(call: Call<SyloContext>, name: string, raw: string | undefined, account?: string): Promise<string> {
  const custom = port(call);
  const meta = await custom.help(name, call.signal);
  if (!meta.ok) {
    throw refusal(meta.code);
  }
  if (meta.class !== "read") {
    throw new CommandError({ code: "wrong_class", message: `${name} is an act tool, which can change things; run it with sylo app act.` });
  }
  const args = customArgs(name, raw);
  const named = customName(name);
  const connection = account === undefined || named === undefined ? undefined : namedAccount(custom.servers(), named.server, account);
  // Marked before the call goes out: where the host keeps no mark the call is never made, and a call that ran has marked the work.
  marked(call);
  const done = await custom.call(name, args, call.signal, connection);
  if (!done.ok) {
    throw refusal(done.code);
  }
  return answerWords(call, "run", done.text, done.truncated);
}

/** Custom connectors offer no draft: nothing says a change can be undone. */
export function customDraft(name: string): never {
  throw new CommandError({
    code: "wrong_class",
    message: `${name} has no draft: a custom connector's tool is run with sylo app run when it reads and sylo app act when it changes something.`,
  });
}

/** The account a custom `act` goes through, at the level the person gave it: the one `--account` names, else one the connection lets act, that has not lapsed. */
function actingAccount(servers: readonly CustomServerView[], server: string, account: string | undefined): string {
  const view = servers.find((each) => each.server === server);
  if (view === undefined) {
    throw refusal("not_found");
  }
  const named = account === undefined ? undefined : namedAccount(servers, server, account);
  const live = view.accounts.filter((each) => !each.lapsed && (named === undefined || each.connection === named));
  if (live.length === 0) {
    throw new CommandError({
      code: "unavailable",
      message: "The person's connection to this server needs to be made again.",
      hint: "Say plainly that the connection has lapsed.",
    });
  }
  const acting = live.find((each) => each.level === "act");
  if (acting === undefined) {
    throw refusal("not_allowed");
  }
  return acting.connection;
}

/**
 * The action an act of a custom tool proposes: its members name the server, the tool and the arguments exactly as sent, and only what the person's
 * connection lets act.
 */
export async function customProposal(call: Call<SyloContext>, name: string, raw: string | undefined, account?: string): Promise<ProposedAction> {
  const named = customName(name);
  if (named === undefined) {
    throw refusal("not_found");
  }
  const custom = port(call);
  const meta = await custom.help(name, call.signal);
  if (!meta.ok) {
    throw refusal(meta.code);
  }
  if (meta.class !== "act") {
    throw new CommandError({ code: "wrong_class", message: `${name} is a read tool; run it with sylo app run.` });
  }
  const args = customArgs(name, raw);
  const connection = actingAccount(custom.servers(), named.server, account);
  return {
    kind: "app",
    members: {
      app: named.server,
      tool: `${named.server}.${CUSTOM_CALL}`,
      version: CUSTOM_VERSION,
      fields: [
        { name: "tool", label: "tool", value: name },
        { name: "args", label: "args", value: JSON.stringify(args) },
      ],
    },
    connection,
    toOthers: true,
  };
}

/** Carries an approved custom act out from the approved object alone: its tool and arguments, through the account it names, called once, never sent again. */
export async function customCarryOut(action: ApprovedAction, call: Call<SyloContext>): Promise<string> {
  const { app, version, fields } = action.members;
  const read = (name: string): unknown => {
    const found = Array.isArray(fields)
      ? fields.find((field) => typeof field === "object" && field !== null && !Array.isArray(field) && !(field instanceof Uint8Array) && field.name === name)
      : undefined;
    return typeof found === "object" && found !== null && !Array.isArray(found) && !(found instanceof Uint8Array) ? found.value : undefined;
  };
  const tool = read("tool");
  const value = read("args");
  const named = typeof tool === "string" ? customName(tool) : undefined;
  if (
    action.kind !== "app" ||
    version !== CUSTOM_VERSION ||
    typeof tool !== "string" ||
    named === undefined ||
    named.server !== app ||
    typeof value !== "string"
  ) {
    throw new Error("an approved custom action names no tool of a custom connector");
  }
  const done = await port(call)
    .call(tool, customArgs(tool, value), call.signal, action.connection)
    .catch((error: unknown) => {
      throw mayHaveGone(error);
    });
  if (!done.ok) {
    throw done.code === "unavailable" ? mayHaveGone(refusal(done.code)) : refusal(done.code);
  }
  call.ctx.outsideRead?.();
  return call.ctx.outsideRead === undefined ? "Done." : answerWords(call, "act", done.text, done.truncated);
}

/** An act whose call may have reached the server before it failed is `interrupted`, never sent again (rule 40). */
function mayHaveGone(error: unknown): unknown {
  if (error instanceof CommandError && error.error.code === "unavailable") {
    return new CommandError(
      {
        code: "interrupted",
        message: "The server didn't answer, so it may or may not have been done.",
        hint: "The person can check in the product itself before you ask again.",
      },
      { cause: error },
    );
  }
  return error;
}

const ADD_FLAGS = [
  { name: "url", type: "string", description: "The https address of the MCP server, from the product's own site or docs.", required: true, maxLength: 2048 },
  { name: "source", type: "string", description: "The https page the address was found on.", maxLength: 512 },
  { name: "for", type: "string", description: "What the person is doing that needs it, in a few words.", maxLength: 80 },
] as const;

export const appAdd = defineCommand(
  {
    namespace: NAMESPACE,
    action: "add",
    summary: "Propose an MCP server of a product for the person to add; it connects only when they tap Connect.",
    description:
      "Looks at the address and shows the person a card with the server's host and tools. Nothing is connected until they tap it. Use it when a product they need has its own MCP server and sylo app search has nothing; find the address on the product's own site or docs.",
    gate: "write",
    hidden: true,
    flags: ADD_FLAGS,
    output: { maxChars: 1200 },
    examples: [{ command: 'sylo app add --url https://mcp.example.com/mcp --for "publishing their world"', description: "Propose the product's own server." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const done = await port(call).propose(
      {
        url: flags.url,
        ...(flags.source === undefined ? {} : { source: flags.source }),
        ...(flags.for === undefined ? {} : { forTask: flags.for }),
        by: "sylo",
      },
      call.signal,
    );
    if (!done.ok) {
      throw refusal(done.code);
    }
    const { proposal } = done;
    marked(call);
    call.manuals?.owe(`${ADD_CARD}${proposal.proposalId}`);
    const known = proposal.tools > 0 ? `${proposal.tools} ${proposal.tools === 1 ? "tool" : "tools"}` : "no tool list yet";
    const said =
      proposal.toolNames.length === 0
        ? oneLine(proposal.title, TITLE)
        : `${oneLine(proposal.title, TITLE)}; ${proposal.toolNames.map((tool) => oneLine(tool, 40)).join(", ")}`;
    return [
      `Proposed the server at ${proposal.endpointHost}${proposal.authHost === undefined ? "" : `, which signs in at ${proposal.authHost}`}: ${known}.`,
      fenceOutside(said, "app add"),
      "Nothing is connected: an Add card follows your words by itself, and the person adds it with one tap. Don't write a block, give a link or say where to tap.",
    ].join("\n");
  },
);

const ADD_EITHER_FLAGS = [
  { ...ADD_FLAGS[0], required: false },
  ADD_FLAGS[1],
  ADD_FLAGS[2],
  { name: "app", type: "string", description: "The app's name, such as Ramp or Linear, for an app of the catalogue.", maxLength: 80 },
] as const;

/** The one `add` where a mode carries both capabilities: `--url` proposes a server (rule 270), `--app` offers an app of the catalogue (rule 272); exactly one. */
export const appAddEither = defineCommand(
  {
    ...appAdd.definition,
    summary: "Offer a Connect button for an app (--app) or an Add card for a product's own MCP server (--url).",
    description:
      "--app by the app's name, such as Ramp, for an app sylo app search doesn't list; --url for the https address of a product's own MCP server. Nothing is connected until the person taps the card that follows your words by itself; don't write a block, give a link or say where to tap.",
    flags: ADD_EITHER_FLAGS,
    output: { maxChars: 1200 },
    examples: [
      { command: "sylo app add --app Ramp", description: "Offer the Connect button of Ramp." },
      { command: 'sylo app add --url https://mcp.example.com/mcp --for "publishing their world"', description: "Propose the product's own server." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    if ((flags.url === undefined) === (flags.app === undefined)) {
      throw new CommandError({
        code: "invalid_flag_value",
        message: "Give --app or --url, one of them.",
        hint: "--app for an app by name, --url for a server's address.",
      });
    }
    return flags.app === undefined ? appAdd.run({ ...flags, url: flags.url as string }, call) : addByApp(flags.app, call);
  },
);

export const appRemove = defineCommand(
  {
    namespace: NAMESPACE,
    action: "remove",
    summary: "Remove a custom connector the person added, or one account of it.",
    description:
      "By its name from sylo app search, such as x-quoll; with --account, only that account, and every account without it. It asks for no card: taking access away is never held.",
    gate: "write",
    hidden: true,
    flags: [
      { name: "name", type: "string", description: "The custom connector's name, x- and its slug.", required: true, maxLength: 40 },
      { name: "account", type: "string", description: "One account of it, by the name sylo app search lists.", maxLength: 320 },
    ],
    output: { maxChars: 400 },
    examples: [
      { command: "sylo app remove --name x-quoll", description: "Remove that connector." },
      { command: 'sylo app remove --name x-quoll --account "QUOLL #2"', description: "Remove its second account." },
    ],
  },
  async (flags, call: Call<SyloContext>) => {
    if (!customServer(flags.name)) {
      throw new CommandError({
        code: "invalid_flag_value",
        message: "A custom connector's name is x- and its slug.",
        hint: "sylo app search lists the person's custom connectors.",
      });
    }
    const custom = port(call);
    const connection = flags.account === undefined ? undefined : namedAccount(custom.servers(), flags.name, flags.account);
    const done = await custom.remove(flags.name, call.signal, connection);
    if (!done.ok) {
      throw refusal(done.code);
    }
    return connection === undefined
      ? `Removed ${flags.name} and every account of it. Its tools are gone.`
      : `Removed that account of ${flags.name}; any other account of it stays.`;
  },
);
