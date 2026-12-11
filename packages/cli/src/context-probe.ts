// A namespace whose handlers reach every part of the context, and the cases each host runs through it: Node with `fakeContext`, workerd with
// the Durable Object's adapter. A host whose context passes them gives handlers what the fake gives them.
import { defineConsequential } from "./approval.ts";
import { type Call, CommandError, defineCommand, defineNamespace } from "./command.ts";
import { CommandLine } from "./command-line.ts";
import type { SearchResult, SyloContext } from "./context.ts";
import { FetchError, fetchModelError } from "./guarded-fetch.ts";
import { ManualsRead } from "./run.ts";
import type { Web } from "./testing.ts";
import { executeTool } from "./tool.ts";

/** The time the cases set the clock to. */
export const PROBE_NOW = Date.UTC(2026, 9, 6, 12, 0, 0);

const time = defineCommand(
  {
    namespace: "probe",
    action: "time",
    summary: "Print the clock's time, in milliseconds since 1970.",
    gate: "read",
    output: { maxChars: 40 },
    examples: [{ command: "sylo probe time", description: "The time now." }],
  },
  async (_flags, call: Call<SyloContext>) => String(call.ctx.clock.now()),
);

const noteAdd = defineCommand(
  {
    namespace: "probe",
    action: "note-add",
    summary: "Save a note in the store.",
    gate: "write",
    flags: [{ name: "text", type: "string", description: "The note.", required: true, maxLength: 200 }],
    output: { maxChars: 100 },
    examples: [{ command: 'sylo probe note-add --text "Call Ana"', description: "Save a note." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const note = await call.ctx.store.notes.add(flags.text, call.ctx.clock.now());
    return `saved note ${note.id} at ${note.at}`;
  },
);

const notes = defineCommand(
  {
    namespace: "probe",
    action: "notes",
    summary: "List the notes in the store, newest first.",
    gate: "read",
    flags: [
      { name: "query", type: "string", description: "Only notes holding these words.", maxLength: 100 },
      { name: "limit", type: "integer", description: "Most notes to list.", min: 1, max: 20, default: 10 },
    ],
    output: { maxChars: 2000 },
    examples: [{ command: "sylo probe notes --query ana", description: "Notes about Ana." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const { notes: store } = call.ctx.store;
    const found = flags.query === undefined ? await store.list({ limit: flags.limit, offset: 0 }) : await store.search(flags.query, flags.limit);
    return found.length === 0 ? "no notes" : found.map((note) => `${note.id}: ${note.text}`).join("\n");
  },
);

const fetchPage = defineCommand(
  {
    namespace: "probe",
    action: "fetch",
    summary: "Fetch a page through the guarded fetch.",
    gate: "read",
    flags: [{ name: "url", type: "string", description: "The page's address.", required: true, maxLength: 2000 }],
    output: { maxChars: 2000 },
    examples: [{ command: "sylo probe fetch --url https://example.com/", description: "Fetch a page." }],
  },
  async (flags, call: Call<SyloContext>) => {
    try {
      const page = await call.ctx.fetch(flags.url, { signal: call.signal, accept: "text/plain" });
      const size = page.truncated ? `${page.body.byteLength} bytes, cut` : `${page.body.byteLength} bytes`;
      return [`${page.status} ${page.url}`, `${page.contentType ?? "no type"}, ${size}`, new TextDecoder().decode(page.body)].join("\n");
    } catch (error) {
      if (error instanceof FetchError) {
        throw new CommandError(fetchModelError(error), { cause: error });
      }
      throw error;
    }
  },
);

const search = defineCommand(
  {
    namespace: "probe",
    action: "search",
    summary: "Search the web through the host's search service.",
    gate: "read",
    flags: [{ name: "query", type: "string", description: "What to search for.", required: true, maxLength: 200 }],
    output: { maxChars: 2000 },
    examples: [{ command: "sylo probe search --query hedgehogs", description: "Search the web." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const results = await call.ctx.search.search({ query: flags.query, limit: 3, sites: [] }, call.signal);
    return results.length === 0 ? "no results" : results.map((result) => `${result.title} ${result.url}`).join("\n");
  },
);

const ask = defineCommand(
  {
    namespace: "probe",
    action: "ask",
    summary: "Ask the person with a choice card.",
    gate: "write",
    flags: [
      { name: "title", type: "string", description: "The question.", required: true, maxLength: 300 },
      { name: "option", type: "string", description: "One answer to pick.", required: true, maxLength: 200, maxItems: 12 },
      { name: "multiple", type: "boolean", description: "Let the person pick more than one." },
    ],
    output: { maxChars: 100 },
    examples: [{ command: 'sylo probe ask --title "Which day?" --option Friday --option Saturday', description: "Ask which day." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const options = flags.option.map((label, index) => ({ id: `option-${index + 1}`, label }));
    const card = await call.ctx.cards.ask({ title: flags.title, options, multiple: flags.multiple }, call.signal);
    return `asked ${card.cardId}`;
  },
);

const approve = defineConsequential(
  {
    namespace: "probe",
    action: "approve",
    summary: "Propose an action for the person to approve.",
    gate: "consequential",
    output: { maxChars: 100 },
    examples: [{ command: "sylo probe approve", description: "Ask for an approval." }],
  },
  {
    propose: async (_flags, _call: Call<SyloContext>) => ({ kind: "send", members: { to: ["ana@example.com"], text: "Hello" }, connection: "probe" }),
    carryOut: async () => "carried out",
  },
);

const connect = defineCommand(
  {
    namespace: "probe",
    action: "connect",
    summary: "Open the person's connected account.",
    gate: "read",
    flags: [{ name: "account", type: "string", description: "The account's label.", maxLength: 320 }],
    output: { maxChars: 100 },
    examples: [{ command: "sylo probe connect --account ana@example.com", description: "Open Ana's mail account." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const named = flags.account === undefined ? {} : { account: flags.account };
    const account = await call.ctx.connectors.connection({ namespace: "mail", level: "read", ...named }, call.signal);
    return `connected ${account.provider}`;
  },
);

const browse = defineCommand(
  {
    namespace: "probe",
    action: "browse",
    summary: "Open a page in the browser.",
    gate: "read",
    flags: [{ name: "url", type: "string", description: "The page's address.", required: true, maxLength: 2000 }],
    output: { maxChars: 100 },
    examples: [{ command: "sylo probe browse --url https://example.com/", description: "Open a page." }],
  },
  async (flags, call: Call<SyloContext>) => {
    const answer = await call.ctx.browser.call({ op: "open", args: { url: flags.url } }, { signal: call.signal });
    return answer.outcome === "done" ? answer.text : `not opened: ${answer.outcome === "lost" ? "lost" : answer.code}`;
  },
);

const macs = defineCommand(
  {
    namespace: "probe",
    action: "macs",
    summary: "List the person's Macs.",
    gate: "read",
    output: { maxChars: 500 },
    examples: [{ command: "sylo probe macs", description: "List the Macs." }],
  },
  async (_flags, call: Call<SyloContext>) => {
    const found = await call.ctx.hands.macs();
    return found.length === 0 ? "no Macs" : found.map((mac) => `${mac.name ?? "a Mac"}: ${mac.state}`).join("\n");
  },
);

const macStatus = defineCommand(
  {
    namespace: "probe",
    action: "mac-status",
    summary: "Ask a Mac what it can do.",
    gate: "read",
    output: { maxChars: 2000 },
    examples: [{ command: "sylo probe mac-status", description: "Ask the Mac." }],
  },
  async (_flags, call: Call<SyloContext>) => {
    const answer = await call.ctx.hands.call({ op: "status", args: {} }, { signal: call.signal, key: call.key });
    return answer.outcome === "done" ? answer.text : `${answer.outcome} ${answer.code}`;
  },
);

export const PROBE = defineNamespace({ name: "probe", summary: "Reach every part of the context, for tests." }, [
  time,
  noteAdd,
  notes,
  fetchPage,
  search,
  ask,
  approve,
  connect,
  browse,
  macs,
  macStatus,
]);

export interface ProbeStep {
  readonly command: string;
  /** What the model sees: a result whole, an error's first line. */
  readonly answer: string;
}

export interface ProbeCase {
  readonly name: string;
  readonly web?: Web;
  /** What the host's search answers. */
  readonly results?: readonly SearchResult[];
  /** Run in order, as one run. */
  readonly steps: readonly ProbeStep[];
  /** Every address the platform fetch is asked for, in order: one the guard refuses never reaches it. */
  readonly fetched?: readonly string[];
  /** The query of every search, in order. */
  readonly searched?: readonly string[];
  /** The title of every card asked. */
  readonly asked?: readonly string[];
}

const PRIVATE = "error not_allowed: Only public web addresses can be fetched.";

export const PROBE_CASES: readonly ProbeCase[] = [
  { name: "reads the clock", steps: [{ command: "sylo probe time", answer: String(PROBE_NOW) }] },
  {
    name: "keeps notes in the store",
    steps: [
      { command: 'sylo probe note-add --text "Dentist on Friday"', answer: `saved note 1 at ${PROBE_NOW}` },
      { command: 'sylo probe note-add --text "Call Ana"', answer: `saved note 2 at ${PROBE_NOW}` },
      { command: "sylo probe notes", answer: "2: Call Ana\n1: Dentist on Friday" },
      { command: "sylo probe notes --query DENTIST", answer: "1: Dentist on Friday" },
    ],
  },
  {
    name: "fetches a public page",
    web: [["https://example.com/hello", { contentType: "text/plain", body: "Hello there" }]],
    steps: [{ command: "sylo probe fetch --url HTTPS://Example.COM/a/../hello", answer: "200 https://example.com/hello\ntext/plain, 11 bytes\nHello there" }],
    fetched: ["https://example.com/hello"],
  },
  {
    name: "refuses private, local and non-web addresses before any request",
    steps: [
      { command: "sylo probe fetch --url http://127.0.0.1/", answer: PRIVATE },
      { command: "sylo probe fetch --url http://2130706433/", answer: PRIVATE },
      { command: "sylo probe fetch --url http://0x7f.1/", answer: PRIVATE },
      { command: "sylo probe fetch --url 'http://[::ffff:127.0.0.1]/'", answer: PRIVATE },
      { command: "sylo probe fetch --url 'http://[::1]:8080/'", answer: PRIVATE },
      { command: "sylo probe fetch --url http://169.254.169.254/latest/meta-data/", answer: PRIVATE },
      { command: "sylo probe fetch --url http://10.0.0.1/", answer: PRIVATE },
      { command: "sylo probe fetch --url http://100.64.0.1/", answer: PRIVATE },
      { command: "sylo probe fetch --url http://localhost:8080/", answer: PRIVATE },
      { command: "sylo probe fetch --url http://printer.localhost/", answer: PRIVATE },
      { command: "sylo probe fetch --url file:///etc/hosts", answer: "error not_allowed: Only http and https addresses can be fetched." },
      {
        command: "sylo probe fetch --url https://ana:pw@example.com/",
        answer: "error not_allowed: Addresses with a user name or password can't be fetched.",
      },
      { command: "sylo probe fetch --url example.com", answer: "error invalid_flag_value: That isn't a web address." },
    ],
    fetched: [],
  },
  {
    name: "checks every redirect before following it",
    web: [
      ["https://example.com/old", { status: 301, location: "/new" }],
      ["https://example.com/new", { contentType: "text/plain", body: "New page" }],
      ["https://example.com/sneaky", { status: 302, location: "http://169.254.169.254/latest/meta-data/" }],
    ],
    steps: [
      { command: "sylo probe fetch --url https://example.com/old", answer: "200 https://example.com/new\ntext/plain, 8 bytes\nNew page" },
      { command: "sylo probe fetch --url https://example.com/sneaky", answer: "error not_allowed: The page redirected to an address that can't be fetched." },
    ],
    fetched: ["https://example.com/old", "https://example.com/new", "https://example.com/sneaky"],
  },
  {
    name: "searches through the host's service",
    results: [{ title: "Hedgehogs", url: "https://example.com/hedgehogs", snippet: "Small and spiny." }],
    steps: [{ command: "sylo probe search --query hedgehogs", answer: "Hedgehogs https://example.com/hedgehogs" }],
    searched: ["hedgehogs"],
  },
  {
    name: "asks with a card",
    steps: [{ command: 'sylo probe ask --title "Which day?" --option Friday --option Saturday', answer: "asked card-1" }],
    asked: ["Which day?"],
  },
  {
    name: "proposes nothing without a host that takes approvals",
    steps: [
      { command: "sylo probe approve", answer: "error help_required: Read the manual for sylo probe approve below, then run the same command again." },
      { command: "sylo probe approve", answer: "error not_allowed: Approvals aren't available here." },
    ],
  },
  {
    name: "has no connected accounts or browser yet",
    steps: [
      { command: "sylo probe connect --account ana@example.com", answer: "error not_connected: Connected accounts aren't available yet." },
      { command: "sylo probe browse --url https://example.com/", answer: "error not_allowed: The browser isn't available yet." },
    ],
  },
  {
    name: "has no Mac yet",
    steps: [
      { command: "sylo probe macs", answer: "no Macs" },
      { command: "sylo probe mac-status", answer: "error not_connected: No Mac is connected." },
    ],
  },
];

/** Runs a case's steps as one run against `ctx`, and gives what the model saw at each. */
export async function runProbe(probe: ProbeCase, ctx: SyloContext, signal: AbortSignal): Promise<string[]> {
  const commandLine = CommandLine.build([PROBE]);
  const manuals = new ManualsRead();
  const seen: string[] = [];
  for (const { command } of probe.steps) {
    const outcome = await executeTool(commandLine, { command }, { manuals, ctx, signal });
    seen.push(outcome.error === undefined ? outcome.text : (outcome.text.split("\n")[0] ?? ""));
  }
  return seen;
}
