// `pnpm composio record`: calls each read tool of `sylo app` once through the connected test accounts, sanitises each answer and, with
// --write, puts it in packages/cli's real-answers fixture, where the mapper vectors take it in place of the one written from the schema.
// An answer it can't sanitise is left out whole; a dry run (no --write) writes nothing and says what it would.
import { spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ConnectorEntry } from "@sylo/connectors/entry";
import type { ComposioApi, ConnectedAccount } from "./api.ts";
import { codeOf } from "./health.ts";
import { callOf, type PlannedRead, plannedReads } from "./plan.ts";
import { Sanitiser, Unsanitisable } from "./sanitise.ts";

export const REAL_FIXTURE = fileURLToPath(new URL("../../../packages/cli/src/namespaces/app-answers-real.fixture.ts", import.meta.url));
const BIOME = fileURLToPath(new URL("../../../node_modules/@biomejs/biome/bin/biome", import.meta.url));

export interface RealAnswer {
  readonly tool: string;
  readonly version: string;
  readonly recorded: "real";
  readonly on: string;
  readonly args?: Readonly<Record<string, string | number | boolean>>;
  readonly data: unknown;
}

export interface RecordOptions {
  readonly user?: string;
  readonly query: string;
  /** Connector ids to record; every app when empty. */
  readonly apps: readonly string[];
  /** The day, YYYY-MM-DD. */
  readonly on: string;
  readonly sanitiser?: Sanitiser;
}

/** How each argument a call was made with is written down: ours as they were, an app's ids and paths as their stand-ins. */
type ArgKind = "ours" | "id" | "path";
const ARG_KINDS: Readonly<Record<string, ArgKind>> = {
  query: "ours",
  range: "ours",
  number: "ours",
  limit: "ours",
  done: "ours",
  page: "id",
  file: "id",
  document: "id",
  sheet: "id",
  list: "id",
  item: "id",
  owner: "id",
  repo: "id",
  path: "path",
};

interface Target {
  readonly slug: string;
  readonly version: string;
  readonly account: ConnectedAccount;
}

/** The tool's slug and version from its connector's entry, and the one ACTIVE account of its toolkit; or why there is none. */
function targetOf(read: PlannedRead, entries: readonly ConnectorEntry[], accounts: readonly ConnectedAccount[]): Target | string {
  const binding = entries.find((entry) => entry.id === read.app.app)?.composio;
  const slug = binding?.via.kind === "tools" ? binding.via.tools.find((tool) => tool.name === read.tool.name)?.tool : undefined;
  if (binding === undefined || slug === undefined || binding.version !== read.app.version) {
    return `skipped, its connector's entry doesn't list it at version ${read.app.version}`;
  }
  const own = accounts.filter((each) => each.toolkit === binding.toolkit);
  const [account] = own;
  if (account === undefined || own.length > 1) {
    const why = own.length === 0 ? "no ACTIVE account" : `${own.length} ACTIVE accounts (name one user with --user)`;
    return `skipped, ${why} for ${binding.toolkit}`;
  }
  return { slug, version: binding.version, account };
}

export async function recordAnswers(
  api: ComposioApi,
  entries: readonly ConnectorEntry[],
  options: RecordOptions,
): Promise<{ readonly answers: RealAnswer[]; readonly lines: string[] }> {
  const sanitiser = options.sanitiser ?? new Sanitiser();
  const accounts = await api.accounts({ statuses: ["ACTIVE"], ...(options.user === undefined ? {} : { user: options.user }) });
  const found = new Map<string, unknown>();
  const answers: RealAnswer[] = [];
  const lines: string[] = [];
  const reads = plannedReads().filter((read) => options.apps.length === 0 || options.apps.includes(read.app.app));
  for (const read of reads) {
    const target = targetOf(read, entries, accounts);
    const outcome = typeof target === "string" ? target : await recordOne(api, target, read, read.pairs(found, options.query), found, sanitiser);
    if (typeof outcome === "string") {
      lines.push(`  ${read.tool.name}: ${outcome}`);
    } else {
      answers.push({ ...outcome, on: options.on });
      lines.push(`  ${read.tool.name}: recorded`);
    }
  }
  return { answers, lines };
}

async function recordOne(
  api: ComposioApi,
  target: Target,
  read: PlannedRead,
  pairs: string[] | undefined,
  found: Map<string, unknown>,
  sanitiser: Sanitiser,
): Promise<Omit<RealAnswer, "on"> | string> {
  if (pairs === undefined) {
    return "skipped, the read before it found nothing to read (put an item named as --query in the test account)";
  }
  let made: ReturnType<typeof callOf>;
  try {
    made = callOf(read.tool, pairs);
  } catch {
    return "skipped, its arguments were refused";
  }
  let answer: Awaited<ReturnType<ComposioApi["execute"]>>;
  try {
    answer = await api.execute(target.slug, { account: target.account, version: target.version, arguments: made.arguments });
  } catch (error) {
    return `failed (${codeOf(error)})`;
  }
  if (!answer.successful) {
    return "failed (the tool answered unsuccessfully)";
  }
  found.set(read.tool.name, answer.data);
  try {
    const data = sanitiser.answer(answer.data);
    const args = recordedArgs(pairs, made.values, sanitiser);
    return { tool: read.tool.name, version: target.version, recorded: "real", ...(args === undefined ? {} : { args }), data };
  } catch (error) {
    return error instanceof Unsanitisable ? `refused, can't sanitise ${error.message}` : "refused, can't sanitise it";
  }
}

/** The arguments the call was given (not their defaults), as the fixture keeps them: an app's ids, logins and paths as stand-ins. */
export function recordedArgs(
  pairs: readonly string[],
  values: Readonly<Record<string, string | number | boolean | undefined>>,
  sanitiser: Sanitiser,
): Readonly<Record<string, string | number | boolean>> | undefined {
  const args: Record<string, string | number | boolean> = {};
  for (const pair of pairs) {
    const name = pair.slice(0, pair.indexOf("="));
    const value = values[name];
    const kind = ARG_KINDS[name];
    if (value === undefined) {
      continue;
    }
    if (kind === undefined) {
      throw new Unsanitisable(`args.${name}`, "an argument this recorder doesn't know: add it to ARG_KINDS in tools/src/composio/record.ts");
    }
    if (kind === "ours" || typeof value !== "string") {
      args[name] = value;
    } else {
      args[name] = kind === "id" ? sanitiser.id(value) : sanitiser.path(value);
    }
  }
  return Object.keys(args).length === 0 ? undefined : args;
}

/** The real answers already in the fixture. */
export async function recordedSoFar(file: string = REAL_FIXTURE): Promise<RealAnswer[]> {
  if (!existsSync(file)) {
    return [];
  }
  const module: { readonly REAL_ANSWERS?: readonly RealAnswer[] } = await import(pathToFileURL(file).href);
  return [...(module.REAL_ANSWERS ?? [])];
}

/** The fixture's text: the answers so far with the new ones over them, by tool. */
export function fixtureText(previous: readonly RealAnswer[], fresh: readonly RealAnswer[]): string {
  const byTool = new Map(previous.map((answer) => [answer.tool, answer]));
  for (const answer of fresh) {
    byTool.set(answer.tool, answer);
  }
  const all = [...byTool.values()].sort((a, b) => a.tool.localeCompare(b.tool));
  return `${FIXTURE_HEAD}export const REAL_ANSWERS: readonly RealAnswer[] = ${JSON.stringify(all, null, 2)};\n`;
}

export const FIXTURE_HEAD = `// Real answers of the app tools, sanitised: the mapper vectors take each in place of the answer written from its tool's schema
// (app-answers.fixture.ts). Written by \`pnpm composio record --write\` (docs/ops/composio.md), never by hand.

/** A tool's real answer, recorded on the day \`on\` at its connector's pinned toolkit version. */
export interface RealAnswer {
  readonly tool: string;
  readonly version: string;
  readonly recorded: "real";
  readonly on: string;
  readonly args?: Readonly<Record<string, string | number | boolean>>;
  readonly data: unknown;
}

`;

/** Writes the fixture and formats it as the repository's formatter would; says whether formatting ran. */
export function writeFixture(text: string, file: string = REAL_FIXTURE): boolean {
  writeFileSync(file, text);
  if (!existsSync(BIOME)) {
    return false;
  }
  return spawnSync(process.execPath, [BIOME, "format", "--write", file], { stdio: "ignore" }).status === 0;
}
