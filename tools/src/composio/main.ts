// `pnpm composio <setup|health|record>`: the maintainers' commands for a Composio project (docs/ops/composio.md). Run by hand, with the
// project's key from COMPOSIO_API_KEY (or the dev project's from apps/edge/.dev.vars), which they never print. Each call is a paid one, so
// nothing runs them on a timer or in CI.
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { ConnectorEntry } from "@sylo/connectors/entry";
import { CONNECTORS } from "@sylo/connectors/providers";
import { type ComposioApi, ComposioApiError, composioApi, keyFrom } from "./api.ts";
import { runHealth } from "./health.ts";
import { DEFAULT_QUERY } from "./plan.ts";
import { fixtureText, recordAnswers, recordedSoFar, writeFixture } from "./record.ts";
import { runSetup } from "./setup.ts";

export const HELP = `Usage:
  pnpm composio setup [--dev-vars]
  pnpm composio health [--user <id>] [--query <words>] [--disconnect] [--dev-vars]
  pnpm composio record [--user <id>] [--query <words>] [--app <connector>]... [--write] [--dev-vars]

setup   lists the project's auth configs against every connector bound to Composio, prints the CONNECTOR_<ID> and
        COMPOSIO_AUTH_<ID>_<LEVEL> vars for apps/edge/wrangler.jsonc, and checks the project has no triggers and no webhook
        subscriptions. It changes nothing.
health  for each connector, the project's accounts of its toolkit (one Composio user's with --user), their status, and one read
        through each; codes only. --disconnect then deletes each account it read, and needs --user.
record  runs each read tool of sylo app once through the ACTIVE test accounts, sanitises each answer, and with --write puts them in
        packages/cli/src/namespaces/app-answers-real.fixture.ts; without --write it writes nothing.

--query is what searches look for (default "${DEFAULT_QUERY}"). The key comes from COMPOSIO_API_KEY, or with --dev-vars from the
COMPOSIO_API_KEY line of apps/edge/.dev.vars. Nothing is ever printed of it, nor of any answer's content.`;

const DEV_VARS = fileURLToPath(new URL("../../../apps/edge/.dev.vars", import.meta.url));
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

interface Request {
  readonly command: "setup" | "health" | "record";
  readonly user?: string;
  readonly query: string;
  readonly apps: readonly string[];
  readonly disconnect: boolean;
  readonly write: boolean;
  readonly devVars: boolean;
}

/** The command line as a request, or the exit code and what to print where it isn't one. */
function requestOf(argv: readonly string[]): Request | { readonly exit: number; readonly text: string } {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    return { exit: 2, text: error instanceof Error ? error.message : "couldn't read the arguments" };
  }
  const { values, positionals } = parsed;
  const [command, ...rest] = positionals;
  if (values.help === true) {
    return { exit: 0, text: HELP };
  }
  if (rest.length > 0 || (command !== "setup" && command !== "health" && command !== "record")) {
    return { exit: 2, text: HELP };
  }
  if (values.user !== undefined && !ID.test(values.user)) {
    return { exit: 2, text: "--user takes a Composio user id" };
  }
  const disconnect = values.disconnect === true;
  if (disconnect && (command !== "health" || values.user === undefined)) {
    return { exit: 2, text: "--disconnect is for health, with --user: it never deletes every account of a project" };
  }
  return {
    command,
    ...(values.user === undefined ? {} : { user: values.user }),
    query: values.query ?? DEFAULT_QUERY,
    apps: values.app ?? [],
    disconnect,
    write: values.write === true,
    devVars: values["dev-vars"] === true,
  };
}

async function record(api: ComposioApi, entries: readonly ConnectorEntry[], request: Request): Promise<number> {
  const on = new Date().toISOString().slice(0, 10);
  const { answers, lines } = await recordAnswers(api, entries, { query: request.query, apps: request.apps, on, ...userOf(request) });
  print([`Recorded ${answers.length} answers`, ...lines].join("\n"));
  if (!request.write) {
    print("Nothing written: a dry run. Pass --write to put them in the fixture.");
    return 0;
  }
  if (answers.length === 0) {
    print("Nothing to write.");
    return 1;
  }
  const formatted = writeFixture(fixtureText(await recordedSoFar(), answers));
  print(
    `Wrote ${answers.length} answers to packages/cli/src/namespaces/app-answers-real.fixture.ts${formatted ? "" : "; run pnpm format before committing it"}.`,
  );
  return 0;
}

function userOf(request: Request): { readonly user?: string } {
  return request.user === undefined ? {} : { user: request.user };
}

async function main(argv: readonly string[]): Promise<number> {
  const request = requestOf(argv);
  if (!("command" in request)) {
    print(request.text);
    return request.exit;
  }
  const key = keyFrom(process.env, request.devVars ? DEV_VARS : undefined);
  if (key === undefined) {
    print(request.devVars ? "no COMPOSIO_API_KEY line in apps/edge/.dev.vars" : "set COMPOSIO_API_KEY first (docs/ops/composio.md), or pass --dev-vars");
    return 2;
  }
  try {
    return await run(composioApi(key), [...CONNECTORS.values()], request);
  } catch (error) {
    print(error instanceof ComposioApiError ? error.message : `failed: ${error instanceof Error ? error.name : "unknown error"}`);
    return 1;
  }
}

async function run(api: ComposioApi, entries: readonly ConnectorEntry[], request: Request): Promise<number> {
  if (request.command === "setup") {
    const report = await runSetup(api, entries);
    print(report.text);
    return report.problems ? 1 : 0;
  }
  if (request.command === "health") {
    const report = await runHealth(api, entries, { query: request.query, disconnect: request.disconnect, ...userOf(request) });
    print(report.text);
    return report.failed ? 1 : 0;
  }
  return await record(api, entries, request);
}

function parse(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      user: { type: "string" },
      query: { type: "string" },
      app: { type: "string", multiple: true },
      disconnect: { type: "boolean" },
      write: { type: "boolean" },
      "dev-vars": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}

export { main };
