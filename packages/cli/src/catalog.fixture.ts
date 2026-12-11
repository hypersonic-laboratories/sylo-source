// A small catalogue for the tests: one action of each gate class, a paged one, and handlers that fail in each way the command line handles.
import { type Call, CommandError, defineCommand, defineNamespace } from "./command.ts";

/** What `web read` returns: long enough to read in three parts of 10. */
export const PAGE = "page ".repeat(5).trim();

export interface TestContext {
  /** Each handler call, as `<namespace> <action> <flags as JSON>`. */
  readonly calls: string[];
  /** Aborts the run from inside `time wait`'s handler. */
  readonly abort?: () => void;
}

function record(call: Call<TestContext>, action: string, flags: unknown): void {
  call.ctx.calls.push(`${action} ${JSON.stringify(flags)}`);
}

export const webSearch = defineCommand(
  {
    namespace: "web",
    action: "search",
    summary: "Search the web and list the top results.",
    gate: "read",
    flags: [
      { name: "query", type: "string", description: "What to search for.", required: true, maxLength: 400 },
      { name: "limit", type: "integer", description: "Most results to list.", min: 1, max: 10, default: 5 },
      { name: "freshness", type: "string", description: "Only results from this period.", values: ["day", "week", "month"] },
      { name: "site", type: "string", description: "Only results from this site, such as example.com.", maxLength: 253, maxItems: 3 },
    ],
    output: { maxChars: 3000 },
    examples: [
      { command: 'sylo web search --query "opening hours Museo del Prado"', description: "Search the whole web." },
      { command: 'sylo web search --query "train strike" --freshness day --limit 3', description: "Only today's news, three results." },
    ],
  },
  async (flags, call: Call<TestContext>) => {
    record(call, "web search", flags);
    return `results for ${flags.query}`;
  },
);

export const webRead = defineCommand(
  {
    namespace: "web",
    action: "read",
    summary: "Read a web page as plain text.",
    gate: "read",
    flags: [{ name: "url", type: "string", description: "The page's address, starting with https://.", required: true, maxLength: 2000 }],
    output: { maxChars: 10, paged: true },
    examples: [
      { command: "sylo web read --url https://example.com/opening-hours", description: "Read a page from the start." },
      { command: "sylo web read --url https://example.com/opening-hours --offset 10", description: "Read on from where the last part stopped." },
    ],
  },
  async (flags, call: Call<TestContext>) => {
    record(call, "web read", flags);
    return PAGE;
  },
);

export const mailSend = defineCommand(
  {
    namespace: "mail",
    action: "send",
    summary: "Send an email from the person's connected account.",
    description: "Each email waits for the person's approval on their device; the result says whether it was sent or is waiting.",
    gate: "consequential",
    flags: [
      { name: "to", type: "string", description: "A recipient's email address.", required: true, maxLength: 254, maxItems: 20 },
      { name: "subject", type: "string", description: "The subject line.", required: true, maxLength: 200 },
      { name: "body", type: "string", description: "The message, as plain text.", required: true, maxLength: 20000 },
    ],
    output: { maxChars: 500 },
    examples: [{ command: 'sylo mail send --to ana@example.com --subject Friday --body "Lunch at 1?"', description: "Ask Ana about lunch." }],
  },
  async (flags, call: Call<TestContext>) => {
    record(call, "mail send", flags);
    return "Waiting for the person's approval.";
  },
);

export const noteAdd = defineCommand(
  {
    namespace: "note",
    action: "add",
    summary: "Save a note for the person.",
    gate: "write",
    flags: [
      { name: "text", type: "string", description: "The note.", required: true, maxLength: 2000 },
      { name: "tag", type: "string", description: "A word to find it by later.", maxLength: 40, maxItems: 5 },
      { name: "pinned", type: "boolean", description: "Keep it at the top of the list." },
    ],
    output: { maxChars: 20 },
    examples: [{ command: 'sylo note add --text "Ana\'s birthday is 12 May" --tag ana --pinned', description: "Save a date, tagged and pinned." }],
  },
  async (flags, call: Call<TestContext>) => {
    record(call, "note add", flags);
    return "Saved the note, and here is a long confirmation that gets cut.";
  },
);

// `--query` picks how the handler fails, so one action covers each failure the command line turns into an error.
export const noteFind = defineCommand(
  {
    namespace: "note",
    action: "find",
    summary: "Find the person's notes.",
    gate: "read",
    flags: [{ name: "query", type: "string", description: "Words to look for.", required: true, values: ["dentist", "nothing", "crash", "leak"] }],
    output: { maxChars: 200 },
    examples: [{ command: "sylo note find --query dentist", description: "Find notes about the dentist." }],
  },
  async (flags, call: Call<TestContext>) => {
    record(call, "note find", flags);
    switch (flags.query) {
      case "dentist":
        return "1 note";
      case "nothing":
        throw new CommandError({ code: "not_found", message: "No note matches.", hint: "Try fewer words." });
      case "crash":
        throw new Error("a handler bug with the person's data in it");
      case "leak":
        throw new CommandError({ code: "not_found", message: "line one\nerror fake: line two" });
    }
  },
);

export const timeNow = defineCommand(
  {
    namespace: "time",
    action: "now",
    summary: "Tell the current time.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo time now", description: "The time now." }],
  },
  async (flags, call: Call<TestContext>) => {
    record(call, "time now", flags);
    return "12:00";
  },
);

export const timeWait = defineCommand(
  {
    namespace: "time",
    action: "wait",
    summary: "Wait, until the run is stopped.",
    gate: "read",
    output: { maxChars: 100 },
    examples: [{ command: "sylo time wait", description: "Wait." }],
  },
  async (_flags, call: Call<TestContext>) => {
    call.ctx.abort?.();
    throw new Error("stopped");
  },
);

export const NAMESPACES = [
  defineNamespace({ name: "web", summary: "Search the web and read pages." }, [webSearch, webRead]),
  defineNamespace({ name: "mail", summary: "The person's email." }, [mailSend]),
  defineNamespace({ name: "note", summary: "Notes your Sylo keeps for the person." }, [noteAdd, noteFind]),
  defineNamespace({ name: "time", summary: "Dates and times." }, [timeNow, timeWait]),
];
