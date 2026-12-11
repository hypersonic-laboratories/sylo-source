// `pnpm composio health`: for every connector bound to Composio, the project's accounts of its toolkit, each one's status, and one read
// through it (the identity request of a proxied app, the first read tool of a tool app), reported as codes: never a word of an answer.
// With --disconnect it then deletes the accounts it read, for a run that ends where it began.
import type { ConnectorEntry } from "@sylo/connectors/entry";
import { type ComposioApi, ComposioApiError, type ConnectedAccount } from "./api.ts";
import { callOf, type PlannedRead, plannedReads } from "./plan.ts";

export interface HealthOptions {
  readonly user?: string;
  readonly query: string;
  readonly disconnect: boolean;
}

export interface HealthReport {
  readonly text: string;
  readonly failed: boolean;
}

/** A failure as the line shows it: Composio's status and slug, or the provider's status, never a message. */
export function codeOf(error: unknown): string {
  return error instanceof ComposioApiError
    ? `Composio ${error.status === 0 ? "unreachable" : error.status}${error.slug === undefined ? "" : ` ${error.slug}`}`
    : "error";
}

async function readOnce(api: ComposioApi, entry: ConnectorEntry, account: ConnectedAccount, reads: readonly PlannedRead[], query: string): Promise<string> {
  const binding = entry.composio;
  if (binding === undefined) {
    return "skipped";
  }
  if (binding.via.kind === "proxy") {
    const answer = await api.proxyGet(account, binding.via.identity.url);
    return answer.status >= 200 && answer.status <= 299 ? `read ok (proxy ${answer.status})` : `read failed (provider ${answer.status})`;
  }
  const { tools } = binding.via;
  const read = reads.find((each) => each.app.app === entry.id && each.pairs(new Map(), query) !== undefined);
  const slug = tools.find((tool) => tool.name === read?.tool.name)?.tool;
  if (read === undefined || slug === undefined) {
    return "read skipped (no read tool to call)";
  }
  const call = callOf(read.tool, read.pairs(new Map(), query) ?? []);
  const answer = await api.execute(slug, { account, version: binding.version, arguments: call.arguments });
  return answer.successful ? `read ok (${read.tool.name})` : `read failed (${read.tool.name} answered unsuccessfully)`;
}

/** One account's line: its status, one read through it where it is ACTIVE, and its deletion when asked for. */
async function checkAccount(api: ComposioApi, entry: ConnectorEntry, account: ConnectedAccount, reads: readonly PlannedRead[], options: HealthOptions) {
  let outcome = "read skipped (not ACTIVE)";
  if (account.status === "ACTIVE") {
    try {
      outcome = await readOnce(api, entry, account, reads, options.query);
    } catch (error) {
      outcome = `read failed (${codeOf(error)})`;
    }
  }
  let failed = !outcome.startsWith("read ok");
  if (options.disconnect) {
    try {
      await api.deleteAccount(account);
      outcome += ", disconnected";
    } catch (error) {
      outcome += `, disconnect failed (${codeOf(error)})`;
      failed = true;
    }
  }
  return { line: `${account.id}  user ${account.user === "" ? "unknown" : account.user}  ${account.status}  ${outcome}`, failed };
}

export async function runHealth(api: ComposioApi, entries: readonly ConnectorEntry[], options: HealthOptions): Promise<HealthReport> {
  const bound = entries.filter((entry) => entry.composio !== undefined);
  const accounts = await api.accounts(options.user === undefined ? {} : { user: options.user });
  const reads = plannedReads();
  const width = Math.max(...bound.map((entry) => entry.id.length));
  const lines: string[] = [];
  let failed = false;
  for (const entry of bound) {
    const own = accounts.filter((account) => account.toolkit === entry.composio?.toolkit);
    if (own.length === 0) {
      lines.push(`  ${entry.id.padEnd(width)}  not connected`);
      failed = true;
    }
    for (const account of own) {
      const checked = await checkAccount(api, entry, account, reads, options);
      lines.push(`  ${entry.id.padEnd(width)}  ${checked.line}`);
      failed ||= checked.failed;
    }
  }
  const scope = options.user === undefined ? "every user of the project" : "one user";
  return { text: [`Connections (${scope}): ${accounts.length} accounts`, ...lines].join("\n"), failed };
}
