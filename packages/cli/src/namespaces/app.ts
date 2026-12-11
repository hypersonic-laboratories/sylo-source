// `sylo app`: the person's other connected apps (commands spec, rules 145 to 152), through curated tools of each app's, never the app's own
// schemas. `search` finds tools of the apps the person connected, `help` prints one's manual, and `run`, `draft` and `act` call one of the
// class each takes; an `act` tool is proposed for the person's approval and carried out from the approved object alone.
import { type ActionMembers, type ActionValue, type ApprovedAction, defineConsequential, type ProposedAction } from "../approval.ts";
import { type Call, CommandError, defineCommand, defineNamespace, type Namespace } from "../command.ts";
import { contactsIfAsked } from "../contacts-note.ts";
import {
  type AppToolAnswer,
  CallNotSent,
  type CatalogTool,
  type ConnectedAccount,
  type ConnectedApp,
  type ConnectionLevel,
  type SyloContext,
} from "../context.ts";
import type { ModelError } from "../output.ts";
import { addHint, appAddApp } from "./app-add.ts";
import { catalogArgs, catalogHelp, catalogLine, catalogName, catalogUnknown, catalogWords, catalogWrongClass } from "./app-catalog.ts";
import {
  appAdd,
  appAddEither,
  appRemove,
  CUSTOM_VERSION,
  customCarryOut,
  customDraft,
  customHelp,
  customName,
  customProposal,
  customRun,
  customSearch,
} from "./app-custom.ts";
import { DROPBOX_TOOLS } from "./app-dropbox.ts";
import { GITHUB_TOOLS } from "./app-github.ts";
import { GOOGLE_DOCS_TOOLS } from "./app-google-docs.ts";
import { GOOGLE_DRIVE_TOOLS } from "./app-google-drive.ts";
import { GOOGLE_SHEETS_TOOLS } from "./app-google-sheets.ts";
import { GOOGLE_TASKS_TOOLS } from "./app-google-tasks.ts";
import { NOTION_TOOLS } from "./app-notion.ts";
import { ONEDRIVE_TOOLS } from "./app-onedrive.ts";
import { SLACK_TOOLS } from "./app-slack.ts";
import { TODOIST_TOOLS } from "./app-todoist.ts";
import {
  type AppTool,
  type AppTools,
  type ArgValues,
  checkedTools,
  readArgs,
  type ToolArg,
  type ToolClass,
  toolHelp,
  toolVerb,
  withManual,
} from "./app-tool.ts";
import { findApps, podAppLines } from "./pod-app.ts";

const NAMESPACE = "app";
/** How a search with no app connected begins: a search that adds custom connectors' tools leaves it out when they are all there is. */
const NONE_CONNECTED = "None of the person's apps is connected";
const MAX_FOUND = 10;

/** Every app's tools this build offers: checked when the module loads, so a build with a broken tool never starts. */
export const APP_TOOLS: readonly AppTools[] = checkedTools([
  DROPBOX_TOOLS,
  GITHUB_TOOLS,
  GOOGLE_DOCS_TOOLS,
  GOOGLE_DRIVE_TOOLS,
  GOOGLE_SHEETS_TOOLS,
  GOOGLE_TASKS_TOOLS,
  NOTION_TOOLS,
  ONEDRIVE_TOOLS,
  SLACK_TOOLS,
  TODOIST_TOOLS,
]);

export interface Found {
  readonly set: AppTools;
  readonly tool: AppTool;
}

const TOOLS: ReadonlyMap<string, Found> = new Map(APP_TOOLS.flatMap((set) => set.tools.map((tool) => [tool.name, { set, tool }] as const)));
const LEVELS: Readonly<Record<ToolClass, ConnectionLevel>> = { read: "read", draft: "draft", act: "act" };

/** An act tool by its name, as a routine's allowance names one (commands spec, rule 154): its app, and the kind its approval is. */
export function actTool(name: string): (Found & { readonly approval: NonNullable<AppTool["approval"]> }) | undefined {
  const entry = TOOLS.get(name);
  const approval = entry?.tool.class === "act" ? entry.tool.approval : undefined;
  return entry === undefined || approval === undefined ? undefined : { ...entry, approval };
}

/**
 * Notes that the person asked for the data of these apps and has not connected them, so the reply that answers them ends with each one's Connect card,
 * which the loop writes itself (client protocol, rule 291): the card never depends on the model remembering to write it.
 */
function oweCards(call: Call<SyloContext>, sets: readonly AppTools[]): void {
  for (const set of sets) {
    call.manuals?.owe(set.app);
  }
}

/** What the model is told of the card its reply ends with, in place of anything it would write to get the person connected. */
function cardFollows(sets: readonly AppTools[]): string {
  return `A Connect ${sets.map((set) => set.name).join(" and ")} button follows your words by itself.`;
}

const TOOL_FLAG = {
  name: "tool",
  type: "string",
  description: "The tool's name, such as notion.search or github.GITHUB_CREATE_A_REFERENCE, from sylo app search.",
  required: true,
  maxLength: 160,
} as const;
const ARG_FLAG = {
  name: "arg",
  type: "string",
  description: "One of the tool's arguments, as name=value; its manual lists them.",
  maxLength: 20000,
  maxItems: 16,
} as const;
const ACCOUNT_FLAG = {
  name: "account",
  type: "string",
  description: "The connected account to use, by its name; needed when several of the app are connected.",
  maxLength: 320,
} as const;
const CALL_FLAGS = [TOOL_FLAG, ARG_FLAG, ACCOUNT_FLAG] as const;
/** The most tools of the apps' own catalogues a search lists, past the curated ones, and of each app. */
const MAX_CATALOG = 8;
const MAX_CATALOG_APP = 6;
const DRAFT_FLAGS = [TOOL_FLAG, ARG_FLAG, ACCOUNT_FLAG] as const;

/** The search; with `hint`, a mode that carries `add --app` also ends it by naming what the catalogue holds for the words. */
function searchCommand(hint: boolean) {
  return defineCommand(
    {
      namespace: NAMESPACE,
      action: "search",
      summary: "Find what the person's connected apps can do: their tools, with each one's name and class.",
      description: "Only apps the person connected are searched, every tool each app has, read or change. Without --query it lists the common ones.",
      gate: "read",
      flags: [{ name: "query", type: "string", description: "Words of what to do, such as add a task.", maxLength: 200 }],
      output: { maxChars: 3000 },
      examples: [
        { command: 'sylo app search --query "add a task"', description: "Tools that add a task." },
        { command: "sylo app search", description: "Everything the connected apps can do." },
      ],
    },
    async (flags, call: Call<SyloContext>) =>
      [await searched(flags, call), hint ? addHint(call, flags.query) : undefined].filter((line) => line !== undefined).join("\n"),
  );
}

export const appSearch = searchCommand(false);
const appSearchWithCatalogue = searchCommand(true);

async function searched(flags: { readonly query?: string | undefined }, call: Call<SyloContext>): Promise<string> {
  const connected = (await call.ctx.connectors.connected?.(NAMESPACE, call.signal)) ?? [];
  const apps = APP_TOOLS.filter((set) => connected.some((app) => app.provider === set.app));
  // The apps' own catalogues, past the curated tools, for the words asked: read only when there are words to find them by.
  const catalogued = flags.query === undefined ? [] : await catalogFound(call, connected, flags.query);
  // What lapsed is asked only when the answer says it: nothing is connected, or the words name an app that isn't.
  const words = wordsOf(flags.query ?? "");
  const named = apps.length === 0 || notConnectedWords(words, apps, []) !== undefined;
  const lapsed = named ? await lapsedApps(call, apps) : [];
  // Words about contacts that find nothing here: their contacts are kept elsewhere, and no app of this namespace is where they are
  const contacts = contactsIfAsked(words, call.offered);
  // The apps installed on their Sylo (`sylo bundle`) with their actions: what "which of my apps can do this" is also answered from, all of them without words, the best matches with.
  const installed = call.ctx.podApps?.apps() ?? [];
  const podApps = podAppLines(flags.query === undefined ? installed : findApps(installed, flags.query, 3));
  if (apps.length === 0 && catalogued.length === 0) {
    return [noneConnected(call, words, lapsed), ...contacts, ...podApps].join("\n");
  }
  const all = apps.flatMap((set) => set.tools.map((tool) => ({ set, tool, score: score(words, set, tool) })));
  const matched = all.filter((each) => each.score > 0).sort((a, b) => b.score - a.score);
  const shown = curatedShown(matched, all, catalogued.length > 0);
  // An app the words name outright that isn't connected is the answer, unless a connected app's tool fits them well: then its note leads the tools.
  const away = notConnectedWords(words, apps, lapsed);
  if (away !== undefined) {
    oweCards(call, awaySets(words, apps));
  }
  if (away !== undefined && matched.every((each) => each.score <= 1)) {
    return away;
  }
  const { head, after } = listFraming(away, matched.length + catalogued.length, words.length, contacts);
  const served = nativeApps(connected);
  const noted = shown.map(({ set }) => (served.has(set.app) ? set.mcp?.note : undefined) ?? set.note);
  const notes = [...new Set(noted.filter((note): note is string => note !== undefined))];
  return [
    ...head,
    ...shown.map(({ set, tool }) => {
      const own = served.has(set.app) ? withManual(tool) : tool;
      return `${tool.name} [${tool.class}]: ${own.summary} (${argNames(tool)})`;
    }),
    ...catalogued,
    // after the list it follows: the contacts note is not part of what the apps can do
    ...after,
    ...podApps,
    "",
    ...notes,
    "Give arguments as --arg name=value (* is required); sylo app help --tool <name> prints a tool's manual.",
    catalogued.length > 0
      ? "A name in capitals is the app's own tool: read its manual first, then sylo app run for a read, sylo app draft for any change."
      : `Anything else ${apps.length === 1 ? "the app" : "these apps"} can do, read or change: sylo app search --query "<what to do>".`,
  ].join("\n");
}

/** The search: the person's custom connectors' tools follow what the connected apps have (rule 269); `hint` also ends it with what the catalogue holds (rule 272). */
function customSearchCommand(hint: boolean) {
  return defineCommand(
    {
      ...appSearch.definition,
      description: `${appSearch.definition.description} It also lists the tools of custom connectors, named x-<server>.<tool>.`,
      flags: [...appSearch.definition.flags, { name: "refresh", type: "boolean", description: "Read the custom connectors' tool lists again.", hidden: true }],
      output: { maxChars: 4000 },
    },
    async (flags, call: Call<SyloContext>) => {
      const base = await searched(flags, call);
      const added = await customSearch(call, flags.query, flags.refresh === true);
      const catalogue = hint ? addHint(call, flags.query) : undefined;
      const listed = added === undefined ? base : `${base.startsWith(NONE_CONNECTED) ? "" : `${base}\n\n`}${added}`;
      // A search that fits nothing says where a server of the product's own is added: a task's prompt has no room for it.
      const none = added === undefined && flags.query !== undefined && (base.startsWith(NONE_CONNECTED) || base.startsWith(NO_MATCH));
      return [listed, none ? ADD_HINT : undefined, catalogue].filter((line) => line !== undefined).join("\n");
    },
  );
}

export const appSearchCustom = customSearchCommand(false);
const appSearchCustomWithCatalogue = customSearchCommand(true);

const HELP = {
  namespace: NAMESPACE,
  action: "help",
  summary: "Print one tool's manual: what it does, its arguments and how to run it.",
  description: "Read it before running a tool; an act tool runs only once its manual was read in this run.",
  gate: "read",
  flags: [TOOL_FLAG],
  output: { maxChars: 2400 },
  examples: [{ command: "sylo app help --tool notion.search", description: "The manual of Notion's search." }],
} as const;

async function help(flags: { readonly tool: string }, call: Call<SyloContext>): Promise<string> {
  const own = catalogName(flags.tool);
  if (own !== undefined) {
    const { tool, name } = await catalogTool(call, own, undefined);
    call.manuals?.add(NAMESPACE, flags.tool);
    return catalogHelp(own.app, name, tool);
  }
  const { set, tool } = found(flags.tool);
  call.manuals?.add(NAMESPACE, tool.name);
  // Only a tool whose manual differs by backend asks which backend the person's connection is.
  const native = tool.mcp?.manual === undefined ? false : nativeApps((await call.ctx.connectors.connected?.(NAMESPACE, call.signal)) ?? []).has(set.app);
  return toolHelp(tool, native);
}

export const appHelp = defineCommand(HELP, help);

export const appHelpCustom = defineCommand({ ...HELP, output: { maxChars: 6000 } }, async (flags, call: Call<SyloContext>) =>
  customName(flags.tool) === undefined ? help(flags, call) : customHelp(call, flags.tool),
);

const RUN = {
  namespace: NAMESPACE,
  action: "run",
  summary: "Run a read tool of a connected app, which changes nothing.",
  description: "Its manual, from sylo app help, lists its arguments.",
  gate: "read",
  flags: CALL_FLAGS,
  output: { maxChars: 8000 },
  examples: [{ command: "sylo app run --tool notion.search --arg query=trip", description: "Find Notion pages about the trip." }],
} as const;

export const appRun = defineCommand(RUN, async (flags, call: Call<SyloContext>) => run("read", flags, call));

/** The flag a custom connector's tool takes its arguments by: one JSON object, as the tool's own schema is. */
const ARGS_FLAG = {
  name: "args",
  type: "string",
  description: "A custom connector's tool's arguments as one JSON object.",
  maxLength: 20000,
  hidden: true,
} as const;

export const appRunCustom = defineCommand({ ...RUN, flags: [...CALL_FLAGS, ARGS_FLAG] }, async (flags, call: Call<SyloContext>) =>
  customName(flags.tool) === undefined ? run("read", flags, call) : customRun(call, flags.tool, flags.args, flags.account),
);

const DRAFT = {
  namespace: NAMESPACE,
  action: "draft",
  summary: "Run a draft tool of a connected app: a change inside the account that sends nothing and the person can undo there.",
  description: "Such as adding a task or a page. Its manual, from sylo app help, lists its arguments.",
  gate: "write",
  flags: DRAFT_FLAGS,
  output: { maxChars: 1000 },
  examples: [{ command: 'sylo app draft --tool todoist.add-task --arg "task=Buy milk"', description: "Add a task to the person's Todoist." }],
} as const;

export const appDraft = defineCommand(DRAFT, async (flags, call: Call<SyloContext>) => {
  return run("draft", { tool: flags.tool, arg: flags.arg, account: flags.account }, call);
});

/** The draft: a custom connector's tool has none (nothing says a change can be undone), and says which action it takes. */
export const appDraftCustom = defineCommand(DRAFT, async (flags, call: Call<SyloContext>) => {
  if (customName(flags.tool) !== undefined) {
    customDraft(flags.tool);
  }
  return run("draft", { tool: flags.tool, arg: flags.arg, account: flags.account }, call);
});

const ACT = {
  namespace: NAMESPACE,
  action: "act",
  summary: "Ask to run an act tool of a connected app, one that others see or that can't be undone.",
  description:
    "Read the tool's manual with sylo app help first. It waits for the person's approval on their device only when it sends something to other people; the outcome then comes once they answer.",
  gate: "consequential",
  flags: CALL_FLAGS,
  output: { maxChars: 1000 },
  examples: [
    {
      command: 'sylo app act --tool github.comment --arg owner=example --arg repo=garden --arg number=12 --arg "body=Done today."',
      description: "Ask to comment on a GitHub issue.",
    },
  ],
} as const;

const ACT_STEPS = {
  // Built from the flags alone, through the account they name: nothing is sent to the app.
  propose: async (
    flags: { readonly tool: string; readonly arg: readonly string[]; readonly account: string | undefined },
    call: Call<SyloContext>,
  ): Promise<ProposedAction> => {
    if (catalogName(flags.tool) !== undefined) {
      throw new CommandError({
        code: "wrong_class",
        message: `${flags.tool} is the app's own tool: run a read with sylo app run and any change with sylo app draft.`,
      });
    }
    const { set, tool } = classed(flags.tool, "act");
    const values = readArgs(tool, flags.arg);
    const account = await connection(call, set, "act", flags.account);
    toolCall(account);
    return { ...approvalOf(set, tool, values), connection: account.id };
  },
  // From the approved object alone (rule 40), through exactly the account it names, at the version the person approved.
  carryOut: async (action: ApprovedAction, call: Call<SyloContext>): Promise<string> => {
    const account = await call.ctx.connectors.connection({ namespace: NAMESPACE, level: "act", connection: action.connection }, call.signal);
    const { set, tool, values } = approvedTool(action, account);
    return tool.map(answered(tool, await called(account, set, tool, values, call.signal)), values);
  },
};

export const appAct = defineConsequential(ACT, ACT_STEPS);

/** The act: an `x-` tool goes to the person's custom connector, with its arguments as one JSON object, and everything else as the curated act does. */
export const appActCustom = defineConsequential(
  { ...ACT, flags: [...CALL_FLAGS, ARGS_FLAG] },
  {
    propose: async (flags, call: Call<SyloContext>): Promise<ProposedAction> =>
      customName(flags.tool) === undefined ? ACT_STEPS.propose(flags, call) : customProposal(call, flags.tool, flags.args, flags.account),
    carryOut: async (action, call) => (action.members.version === CUSTOM_VERSION ? customCarryOut(action, call) : ACT_STEPS.carryOut(action, call)),
  },
);

const APP_SUMMARY = { name: NAMESPACE, summary: "Their connected apps; sylo app search finds actions." } as const;

export const APP: Namespace<SyloContext> = defineNamespace(APP_SUMMARY, [appSearch, appHelp, appRun, appDraft, appAct]);

/** `sylo app` where the host carries the `custom-connectors` capability: custom connectors' tools beside the apps', and `add` and `remove` (rules 269 to 271). */
export const APP_WITH_CUSTOM: Namespace<SyloContext> = defineNamespace(APP_SUMMARY, [
  appSearchCustom,
  appHelpCustom,
  appRunCustom,
  appDraftCustom,
  appActCustom,
  appAdd,
  appRemove,
]);
/** `sylo app` where the host carries the `catalogue-connect` capability: `add --app` offers the Connect button of any app of the Composio catalogue (rules 272 and 273). */
export const APP_WITH_CATALOGUE: Namespace<SyloContext> = defineNamespace(APP_SUMMARY, [appSearchWithCatalogue, appHelp, appRun, appDraft, appAct, appAddApp]);
/** `sylo app` with both capabilities: one `add`, by `--url` (a server) or `--app` (an app of the catalogue). */
export const APP_WITH_CUSTOM_AND_CATALOGUE: Namespace<SyloContext> = defineNamespace(APP_SUMMARY, [
  appSearchCustomWithCatalogue,
  appHelpCustom,
  appRunCustom,
  appDraftCustom,
  appActCustom,
  appAddEither,
  appRemove,
]);

async function run(
  cls: "read" | "draft",
  flags: { readonly tool: string; readonly arg: readonly string[]; readonly account: string | undefined },
  call: Call<SyloContext>,
) {
  const own = catalogName(flags.tool);
  if (own !== undefined) {
    return catalogRun(cls, own, flags, call);
  }
  const { set, tool } = classed(flags.tool, cls);
  const values = readArgs(tool, flags.arg);
  const account = await connection(call, set, cls, flags.account);
  return tool.map(answered(tool, await called(account, set, tool, values, call.signal)), values);
}

/** The apps every connection of which is served by its own MCP server: what a manual that words itself by backend words for them. */
function nativeApps(connected: readonly ConnectedApp[]): ReadonlySet<string> {
  const providers = new Set(connected.map((app) => app.provider));
  return new Set([...providers].filter((provider) => connected.filter((app) => app.provider === provider).every((app) => app.backend === "native")));
}

/** The tool's form for MCP in a call, and the same as a repeat of it: none when the connection's tools have no form of it for these values. */
function mcpForms(set: AppTools, tool: AppTool, values: ArgValues): { readonly first: object; readonly repeat: object } {
  const asked = tool.mcp?.arguments(values);
  if (asked === undefined || set.mcp === undefined) {
    return { first: {}, repeat: {} };
  }
  const form = { version: set.mcp.version, arguments: asked };
  return { first: { mcp: form }, repeat: { mcp: { ...form, repeat: true as const } } };
}

/** A two-call tool's answer: the two joined, or the failure of either (half an answer reads as the whole). */
function joined(tool: AppTool, one: AppToolAnswer, two: AppToolAnswer, values: ArgValues): AppToolAnswer {
  if (one.successful && two.successful && tool.join !== undefined) {
    return { ...one, data: tool.join(one.data, two.data, values), error: undefined };
  }
  return { ...(one.successful ? two : one), successful: false, data: null, error: one.error ?? two.error };
}

/**
 * A paged read: the first call's answer, then the pages after it one at a time while the app hands over a cursor and the tool's cap allows. A
 * page that fails or is refused ends the reading (a read changes nothing, so what was read is kept), and the one answer carries the cursor of
 * what was not read; only the first page's failure is the tool's.
 */
async function paged(
  call: NonNullable<ConnectedAccount["tool"]>,
  first: { readonly name: string; readonly version: string; readonly arguments: Readonly<Record<string, unknown>> },
  spec: NonNullable<AppTool["pages"]>,
  values: ArgValues,
  signal: AbortSignal,
): Promise<AppToolAnswer> {
  const one = await call(first, signal);
  if (!one.successful) {
    return one;
  }
  const data = [one.data];
  let cursor = spec.next(one.data);
  for (let made = 1; cursor !== undefined && made < spec.max; made += 1) {
    let page: AppToolAnswer;
    try {
      page = await call({ name: first.name, version: first.version, arguments: spec.arguments(values, cursor) }, signal);
    } catch (error) {
      if (signal.aborted) {
        throw error;
      }
      break;
    }
    if (!page.successful) {
      break;
    }
    data.push(page.data);
    cursor = spec.next(page.data);
  }
  return { ...one, data: spec.join(data, cursor, values), error: undefined };
}

/**
 * Calls the tool once. A call that may have reached the app before it failed is `interrupted` for a tool that changes something, never
 * sent again (rule 40); one that never left fails as it says.
 */
async function called(account: ConnectedAccount, set: AppTools, tool: AppTool, values: ArgValues, signal: AbortSignal): Promise<AppToolAnswer> {
  const call = toolCall(account);
  try {
    const forms = mcpForms(set, tool, values);
    const first = { name: tool.name, version: set.version, arguments: tool.arguments(values), ...forms.first };
    const more = tool.class === "read" ? tool.second?.(values) : undefined;
    if (tool.class === "read" && tool.pages !== undefined) {
      return await paged(call, first, tool.pages, values, signal);
    }
    if (more === undefined || tool.join === undefined) {
      return await call(first, signal);
    }
    // The second call is for a backend that needs it (Composio's); one that answers it all in the first is told this one repeats it.
    const [one, two] = await Promise.all([call(first, signal), call({ ...first, arguments: more, ...forms.repeat }, signal)]);
    return joined(tool, one, two, values);
  } catch (error) {
    throw tool.class === "read" ? error : mayHaveGone(error, set);
  }
}

function found(name: string): Found {
  const entry = TOOLS.get(name);
  if (entry === undefined && /^[A-Z][A-Z0-9_]{1,127}$/u.test(name)) {
    throw new CommandError({
      code: "unknown_tool",
      message: "An app's own tool is named with its app first, as sylo app search lists it.",
      hint: `Such as github.${name.startsWith("GITHUB_") ? name : "GITHUB_LIST_BRANCHES"}.`,
    });
  }
  if (entry === undefined) {
    throw new CommandError({
      code: "unknown_tool",
      message: "No app tool has that name.",
      hint: "sylo app search lists the tools of the apps the person connected.",
    });
  }
  return entry;
}

/** The tool of `name`, which must be of `cls`: each class runs only through its own action, so its gate is the action's. */
function classed(name: string, cls: ToolClass): Found {
  const entry = found(name);
  if (entry.tool.class !== cls) {
    throw new CommandError({
      code: "wrong_class",
      message: `${entry.tool.name} is ${entry.tool.class === "act" ? "an" : "a"} ${entry.tool.class} tool; run it with sylo app ${toolVerb(entry.tool.class)}.`,
    });
  }
  return entry;
}

/** The account the tool acts through (rule 45): one of its own app's, at the level its class needs, by `--account` when given. */
async function connection(call: Call<SyloContext>, set: AppTools, cls: ToolClass, account: string | undefined): Promise<ConnectedAccount> {
  const wanted = { namespace: NAMESPACE, provider: set.app, level: LEVELS[cls], ...(account === undefined ? {} : { account }) };
  try {
    return await call.ctx.connectors.connection(wanted, call.signal);
  } catch (error) {
    if (error instanceof CommandError && error.error.code === "not_connected" && !(await hasApp(call, set))) {
      oweCards(call, [set]);
      throw new CommandError(
        {
          code: "not_connected",
          message: `${set.name} isn't connected, so there is nothing of it to read.`,
          hint: `Say so plainly in a line. ${cardFollows([set])}`,
        },
        { cause: error },
      );
    }
    throw error;
  }
}

/**
 * Whether the person has this app connected at all, in any state, so a refusal about which account or a lapsed one keeps the edge's own words.
 * When the host can't say, it is taken that they do: the edge's words are never replaced by a guess.
 */
async function hasApp(call: Call<SyloContext>, set: AppTools): Promise<boolean> {
  if (call.ctx.connectors.accounts === undefined) {
    return true;
  }
  try {
    const connected = (await call.ctx.connectors.connected?.(NAMESPACE, call.signal)) ?? [];
    const held = (await call.ctx.connectors.accounts?.(NAMESPACE, "read", call.signal)) ?? [];
    return connected.some((app) => app.provider === set.app) || held.some((choice) => choice.provider === set.app);
  } catch (error) {
    if (call.signal.aborted || !(error instanceof CommandError)) {
      throw error;
    }
    return true;
  }
}

function toolCall(account: ConnectedAccount): NonNullable<ConnectedAccount["tool"]> {
  const tool = account.tool?.bind(account);
  if (tool === undefined) {
    throw new CommandError({ code: "unavailable", message: "This app's tools can't be reached here." });
  }
  return tool;
}

/** The tool's data when it ran; when it answered it couldn't, our own words, never the app's (rule 30). */
function answered(tool: AppTool, answer: AppToolAnswer): unknown {
  if (answer.unsupported === true) {
    throw new CommandError(
      tool.mcp?.unsupported ?? {
        code: "unavailable",
        message: "This connection can't do that yet.",
        hint: "Say so plainly once, and use the tools it does have: sylo app search lists them.",
      },
    );
  }
  if (!answer.successful) {
    const told = answer.viaMcp === true ? (tool.mcp?.failed ?? tool.failed) : tool.failed;
    throw new CommandError(told ?? whyFailed(answer.error, "Check the arguments against the tool's manual."));
  }
  return answer.data;
}

/**
 * Our own words for a tool's failure, by its kind: the app's error is outside content and is never shown (rule 30), so it is read only to choose among
 * these fixed sentences (limited, arguments refused, not there, refused), and anything else is the plain one. `manual` is the hint that names the manual.
 * Arguments are read before "not found", as an app says a missing argument was not found; a permission or scope the connection lacks is read before
 * arguments, as an app says it is "missing" too. The codes are only `limit_reached`, `not_found` and
 * `unavailable`: `not_allowed` is what a check of ours refuses with, and `invalid_flag_value` a line written wrong, and the loop reads both as that.
 */
const REFUSED_BY_APP: ModelError = Object.freeze({
  code: "unavailable",
  message: "The app refused: the connection isn't allowed to do that.",
  hint: "Say so plainly; don't try it again as it is.",
});
/** A scope or permission the connection was granted without: connecting again with more allowed is what gives it. */
const LACKS_SCOPE: ModelError = Object.freeze({
  code: "unavailable",
  message: "The app refused: the connection was made without the access this needs.",
  hint: "Say so plainly, and that connecting the app again in Settings, Connectors, from their phone or computer, with more allowed, gives it; don't try it again as it is.",
});
/** A permission or a scope the connection does not have ("Missing permission scope", "insufficient scopes"), which is no argument left out. */
const LACKS_PERMISSION =
  /(?:missing|insufficient|lacks?|needs?|requires?|without)(?:(?!parameter|argument|field|value)[\w :./-]){0,32}(?:permissions?|scopes?)\b(?! (?:argument|parameter|field|value))/i;

export function whyFailed(error: string | undefined, manual: string): ModelError {
  const said = (error ?? "").slice(0, 2000);
  if (
    /\b429\b|rate[ _-]?limit|too many requests|quota[ _-]?(?:(?:limit|has been|have been|is|was)[ _-])*(?:exceeded|exhausted|reached|used up)|(?:exceeded|over|out of)[\w ]{0,20}quota/i.test(
      said,
    )
  ) {
    return {
      code: "limit_reached",
      message: "The app is limiting requests.",
      hint: "Carry on with what you have, and say once at the end what couldn't be reached.",
    };
  }
  if (LACKS_PERMISSION.test(said)) {
    return LACKS_SCOPE;
  }
  if (/\b4(?:00|22)\b|invalid|validation|required|missing|malformed|must be/i.test(said)) {
    return { code: "unavailable", message: "The app didn't take those arguments.", hint: manual };
  }
  if (/\b404\b|not[ _-]?found|does(?: not|n't) exist|no such|could(?: not|n't) find/i.test(said)) {
    return { code: "not_found", message: "The app has nothing by that id or name that the connection can see.", hint: manual };
  }
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|permission|access denied|not allowed/i.test(said)) {
    return REFUSED_BY_APP;
  }
  return { code: "unavailable", message: "The app couldn't do that.", hint: manual };
}

/** The action object's kind and members (rule 150): a delete of the tool's one item, or an `app` action naming every argument it sends. */
export function approvalOf(set: AppTools, tool: AppTool, values: ArgValues): Omit<ProposedAction, "connection"> {
  const { approval } = tool;
  if (approval?.kind === "delete") {
    return { kind: "delete", members: { what: approval.what, items: [String(values[approval.item])] } };
  }
  const fields = tool.args.flatMap((arg) => {
    const value = values[arg.name];
    return value === undefined ? [] : [{ name: arg.name, label: arg.label ?? arg.name, value }];
  });
  return {
    kind: "app",
    members: { app: set.app, tool: tool.name, version: set.version, fields },
    // Only a tool that says it reaches no one else runs with no card; one that says it posts, and one that said nothing, are held.
    ...(approval?.kind === "app" && approval.reaches === "self" ? { onlyYou: true as const } : { toOthers: true as const }),
  };
}

/**
 * The tool and its argument values an approved object names, read from the object alone. Its version must still be the tool's, and every
 * field one of the tool's arguments, by its own label, with a value it takes: else nothing is called (a bug, or tools that moved since).
 */
function approvedTool(action: ApprovedAction, account: ConnectedAccount): Found & { readonly values: ArgValues } {
  if (action.kind === "delete") {
    const set = APP_TOOLS.find((each) => each.app === account.provider);
    const tool = set?.tools.find((each) => each.approval?.kind === "delete" && each.approval.what === action.members.what);
    const [item, ...more] = Array.isArray(action.members.items) ? action.members.items : [];
    if (set === undefined || tool?.approval?.kind !== "delete" || typeof item !== "string" || more.length > 0) {
      throw new Error("an approved delete names no tool of its account's app");
    }
    return { set, tool, values: { [tool.approval.item]: item } };
  }
  const { app, tool: name, version, fields } = action.members;
  const entry = typeof name === "string" ? TOOLS.get(name) : undefined;
  if (action.kind !== "app" || entry === undefined || entry.set.app !== app || app !== account.provider || entry.tool.approval?.kind !== "app") {
    throw new Error("an approved app action names no act tool of its account's app");
  }
  if (version !== entry.set.version) {
    throw new CommandError({
      code: "unavailable",
      message: `${entry.set.name}'s tools changed since the person approved this, so nothing was done.`,
      hint: "Read the tool's manual again and ask again.",
    });
  }
  return { ...entry, values: approvedValues(entry.tool, fields) };
}

function approvedValues(tool: AppTool, fields: ActionValue | undefined): ArgValues {
  const values: Record<string, string | number | boolean | undefined> = {};
  for (const field of Array.isArray(fields) ? fields : []) {
    if (typeof field !== "object" || field === null || Array.isArray(field) || field instanceof Uint8Array) {
      throw new Error("an approved app action holds a field that isn't one");
    }
    const { name, label, value } = field as ActionMembers;
    const arg = tool.args.find((each) => each.name === name);
    if (arg === undefined || name === undefined || typeof name !== "string" || name in values || label !== (arg.label ?? arg.name) || !takes(arg, value)) {
      throw new Error("an approved app action holds a field its tool doesn't take");
    }
    values[name] = value as string | number | boolean;
  }
  if (tool.args.some((arg) => arg.type !== "boolean" && arg.required === true && values[arg.name] === undefined)) {
    throw new Error("an approved app action lacks a field its tool needs");
  }
  return values;
}

function takes(arg: ToolArg, value: ActionValue | undefined): boolean {
  switch (arg.type) {
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return (
        typeof value === "number" && Number.isSafeInteger(value) && (arg.min === undefined || value >= arg.min) && (arg.max === undefined || value <= arg.max)
      );
    default:
      return typeof value === "string" && (arg.values === undefined ? [...value].length <= (arg.maxLength ?? 20000) : arg.values.includes(value));
  }
}

function mayHaveGone(error: unknown, set: AppTools): unknown {
  if (error instanceof CommandError && !(error instanceof CallNotSent) && error.error.code === "unavailable") {
    const interrupted: ModelError = {
      code: "interrupted",
      message: `${set.name} didn't answer, so it may or may not have been done.`,
      hint: `The person can check in ${set.name} before you ask again.`,
    };
    return new CommandError(interrupted, { cause: error });
  }
  return error;
}

/** A tool's argument names for the index, a required one starred, so a run needs no manual read first. */
function argNames(tool: AppTool): string {
  return tool.args.length === 0
    ? "no arguments"
    : tool.args.map((arg) => `${arg.name}${arg.type !== "boolean" && arg.required === true ? "*" : ""}`).join(", ");
}

/** What heads a list of tools that fit no words, so the model knows it is shown what the apps can do and not an answer. */
const NO_MATCH = "No tool matches those words. The connected apps can do this:";

/** The note under a search that found nothing: the product's own MCP server is added with `sylo app add`, and the person's tap connects it. */
const ADD_HINT = "If the product has its own MCP server: sylo app add --url <its server>; the person's tap adds it.";

/**
 * What heads the list of tools and what follows it: a note of an app the words name that isn't connected leads; words that fit no tool are told so, and the
 * contacts note they may carry follows the list it is not part of.
 */
function listFraming(
  away: string | undefined,
  matched: number,
  words: number,
  contacts: readonly string[],
): { readonly head: string[]; readonly after: readonly string[] } {
  if (away !== undefined) {
    return { head: [away, ""], after: [] };
  }
  return matched > 0 || words === 0 ? { head: [], after: [] } : { head: [NO_MATCH], after: contacts };
}

/** The apps that keep a person's files, any of which may hold what they call a spreadsheet. */
const FILE_STORES: ReadonlySet<string> = new Set(["dropbox", "google-drive", "onedrive"]);

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1);
}

/**
 * What to say when the words name an app the person has not connected, as its name or what it is called ("google sheets", "spreadsheet",
 * "dropbox"). Only a name says it: a word that is part of a name ("tasks", "doc", "box") or in a tool's words ("from") says nothing, as the
 * person may mean a connected app's like tool. Undefined when they name none, or name a connected one as well.
 */
function notConnectedWords(words: readonly string[], connected: readonly AppTools[], lapsed: readonly AppTools[]): string | undefined {
  const away = awaySets(words, connected);
  if (away.length === 0) {
    return undefined;
  }
  const again = away.filter((set) => lapsed.includes(set));
  const never = away.filter((set) => !lapsed.includes(set));
  const one = never.length === 1;
  const gone =
    never.length === 0
      ? ""
      : `${never.map((set) => set.name).join(" or ")} ${one ? "isn't" : "aren't"} connected, so none of ${one ? "its" : "their"} data can be read from here. Tell the person plainly in a line.`;
  return [gone, again.length === 0 ? "" : lapsedWords(again), cardFollows(away)].filter((part) => part !== "").join(" ");
}

/** The apps the words name that are not connected: none when they name none, or name a connected one as well (see `notConnectedWords`). */
function awaySets(words: readonly string[], connected: readonly AppTools[]): AppTools[] {
  const text = words.join(" ");
  // "A spreadsheet" may be a file in the person's other storage, so it names Sheets only when none of that is connected.
  const files = connected.some((set) => FILE_STORES.has(set.app));
  const named = (set: AppTools): boolean => nameOf(set, files).test(text);
  if (connected.some(named)) {
    return [];
  }
  return APP_TOOLS.filter((set) => !connected.includes(set) && named(set));
}

/** What to say of apps the person did connect whose connection lapsed: they need to connect again, which is not the same as never having. */
function lapsedWords(sets: readonly AppTools[]): string {
  const one = sets.length === 1;
  return `${sets.map((set) => set.name).join(" or ")} ${one ? "needs" : "need"} to be connected again in the app, so none of ${one ? "its" : "their"} data can be read from here. Tell the person plainly.`;
}

/** The apps with a connection the person made that is not usable now (it lapsed), which `connected` leaves out; none when the host can't list them. */
async function lapsedApps(call: Call<SyloContext>, connected: readonly AppTools[]): Promise<AppTools[]> {
  try {
    const held = (await call.ctx.connectors.accounts?.(NAMESPACE, "read", call.signal)) ?? [];
    return APP_TOOLS.filter((set) => !connected.includes(set) && held.some((choice) => choice.provider === set.app && choice.state === "lapsed"));
  } catch (error) {
    if (call.signal.aborted || !(error instanceof CommandError)) {
      throw error;
    }
    return [];
  }
}

/** What names an app in the person's words: its name whole, a Google app's as "google" then its name (one or many), and what a spreadsheet is. */
function nameOf(set: AppTools, files: boolean): RegExp {
  const brand = set.name.toLowerCase();
  if (!brand.startsWith("google ")) {
    return new RegExp(`\\b${brand.replace(/ /g, " ?")}\\b`);
  }
  const stem = brand.slice("google ".length).replace(/s$/, "");
  const alias = set.app === "google-sheets" && !files ? "|spreadsheets?" : "";
  return new RegExp(`\\b(google ${stem}s?${alias})\\b`);
}

function score(words: readonly string[], set: AppTools, tool: AppTool): number {
  const haystack = `${set.name} ${tool.name} ${tool.summary} ${tool.description ?? ""}`.toLowerCase();
  return words.filter((word) => haystack.includes(word)).length;
}

/** The app's name as the person knows it: its curated tools' name, or its connector's, else its id. */
function appName(provider: string, connected: readonly ConnectedApp[]): string {
  return APP_TOOLS.find((set) => set.app === provider)?.name ?? connected.find((app) => app.provider === provider)?.name ?? provider;
}

/**
 * The search lines of the connected apps' own catalogues for `query`: each app's tools as its provider ranks them for the words, the ones a
 * curated tool already is left in (the model may want either). An app whose catalogue can't be read now adds none, and the search goes on.
 */
async function catalogFound(call: Call<SyloContext>, connected: readonly ConnectedApp[], query: string): Promise<string[]> {
  const providers = [...new Set(connected.map((app) => app.provider))];
  const lines = await Promise.all(
    providers.map(async (provider) => {
      try {
        const account = await call.ctx.connectors.connection({ namespace: NAMESPACE, provider, level: "read" }, call.signal);
        const tools = (await account.catalog?.({ query, limit: MAX_CATALOG_APP }, call.signal)) ?? [];
        return tools.map((tool) => catalogLine(provider, tool));
      } catch (error) {
        if (call.signal.aborted || !(error instanceof CommandError)) {
          throw error;
        }
        return [];
      }
    }),
  );
  return lines.flat().slice(0, MAX_CATALOG);
}

/**
 * One tool of an app's own catalogue by its name, read from the catalogue through the account it will run through: the connection at `read` for a
 * manual or a read, or at `write` the level the tool's own class needs (the connection checks that class again before anything is sent).
 */
async function catalogTool(
  call: Call<SyloContext>,
  own: { readonly app: string; readonly slug: string },
  account: string | undefined,
): Promise<{ readonly tool: CatalogTool; readonly account: ConnectedAccount; readonly name: string }> {
  let reader: ConnectedAccount;
  try {
    reader = await call.ctx.connectors.connection(catalogWanted(own, "read", account), call.signal);
  } catch (error) {
    if (error instanceof CommandError && error.error.code === "not_connected") {
      oweCards(
        call,
        APP_TOOLS.filter((set) => set.app === own.app),
      );
    }
    throw error;
  }
  if (reader.catalog === undefined) {
    throw new CommandError({
      code: "unavailable",
      message: "This connection can't reach the app's other tools here.",
      hint: "Use the tools sylo app search lists without --query.",
    });
  }
  const [tool] = await reader.catalog({ slug: own.slug, limit: 1 }, call.signal);
  if (tool === undefined || tool.slug !== own.slug) {
    throw new CommandError(catalogUnknown(`${own.app}.${own.slug}`));
  }
  const connected = (await call.ctx.connectors.connected?.(NAMESPACE, call.signal)) ?? [];
  return { tool, account: reader, name: appName(own.app, connected) };
}

function catalogWanted(own: { readonly app: string }, level: ConnectionLevel, account: string | undefined) {
  return { namespace: NAMESPACE, provider: own.app, level, ...(account === undefined ? {} : { account }) };
}

/** The account a catalogue tool runs through: at the level its class needs (the connection checks that class again before anything is sent). */
async function catalogAccount(
  call: Call<SyloContext>,
  own: { readonly app: string },
  tool: CatalogTool,
  reader: ConnectedAccount,
  account: string | undefined,
): Promise<ConnectedAccount> {
  return tool.class === "read" ? reader : call.ctx.connectors.connection(catalogWanted(own, tool.class, account), call.signal);
}

/** Calls a catalogue tool once through `account`; a change that may have reached the app is `interrupted`, never sent again (rule 40). */
async function catalogCall(
  account: ConnectedAccount,
  own: { readonly app: string; readonly slug: string },
  tool: CatalogTool,
  args: Readonly<Record<string, unknown>>,
  call: Call<SyloContext>,
): Promise<string> {
  const send = toolCall(account);
  const name = `${own.app}.${own.slug}`;
  let answer: AppToolAnswer;
  try {
    answer = await send({ name, version: "catalog", slug: own.slug, arguments: args }, call.signal);
  } catch (error) {
    throw tool.class === "read" ? error : catalogMayHaveGone(error);
  }
  if (!answer.successful) {
    throw new CommandError(whyFailed(answer.error, `Check the arguments against sylo app help --tool ${name}, and that what they name exists.`));
  }
  if (tool.class === "read") {
    return catalogWords(answer.data, 8000, false);
  }
  // A change's answer is the app's own data (an issue's body, a file): outside content, as a read's is, so the work is marked as having read
  // it before the model sees it. Where the host keeps no marks, the model is told only that it was done.
  if (call.ctx.outsideRead === undefined) {
    return "Done.";
  }
  call.ctx.outsideRead();
  return catalogWords(answer.data, 1000, true);
}

function catalogMayHaveGone(error: unknown): unknown {
  if (error instanceof CommandError && !(error instanceof CallNotSent) && error.error.code === "unavailable") {
    return new CommandError(
      {
        code: "interrupted",
        message: "The app didn't answer, so it may or may not have been done.",
        hint: "The person can check in the app before you ask again.",
      },
      { cause: error },
    );
  }
  return error;
}

/**
 * `sylo app run` and `draft` of a catalogue tool: its class from the app's catalogue, never the model's; its arguments checked against its schema;
 * a change under rule 149's hold. Its arguments are mostly ids (an owner, a repository, a file) the person names in any read they ask for, so no
 * word of theirs stands for it: once the work read outside content, the host's check of who asked decides, never a match of words. A tool that may
 * spend money run too; the connection and the account's spend guard are unchanged.
 */
async function catalogRun(
  cls: "read" | "draft",
  own: { readonly app: string; readonly slug: string },
  flags: { readonly tool: string; readonly arg: readonly string[]; readonly account: string | undefined },
  call: Call<SyloContext>,
): Promise<string> {
  const { tool, account: reader } = await catalogTool(call, own, flags.account);
  if ((cls === "read") !== (tool.class === "read")) {
    throw new CommandError(catalogWrongClass(flags.tool, tool.class));
  }
  const args = catalogArgs(own.app, tool, flags.arg);
  return catalogCall(await catalogAccount(call, own, tool, reader, flags.account), own, tool, args, call);
}

/** The curated tools a search shows: those the words fit, else all of them; fewer when the apps' own catalogues add lines of their own. */
function curatedShown<T>(matched: readonly T[], all: readonly T[], catalogued: boolean): T[] {
  if (catalogued) {
    return matched.slice(0, MAX_FOUND - 4);
  }
  return (matched.length > 0 ? matched : all).slice(0, MAX_FOUND);
}

/** A search's answer when none of the person's apps is connected: which they can connect, and which lapsed. */
function noneConnected(call: Call<SyloContext>, words: readonly string[], lapsed: readonly AppTools[]): string {
  const away = awaySets(words, []);
  oweCards(call, away);
  const names = APP_TOOLS.filter((set) => !lapsed.includes(set))
    .map((set) => set.name)
    .join(", ");
  const again = lapsed.length === 0 ? "" : ` ${lapsedWords(lapsed)}`;
  const list = names === "" ? "" : ` (${names})`;
  const follows = away.length > 0 ? cardFollows(away) : "";
  return `${NONE_CONNECTED}, so no app's tools can be used. Tell them plainly, and that they can connect one in the app${list}.${again} ${follows}`.trimEnd();
}
