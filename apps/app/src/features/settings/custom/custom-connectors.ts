/**
 * What the custom connectors' screens say and show, from the person's `custom` records (and the server's tool snapshot) as the device read them. No
 * server text is ever markup: titles, descriptions and tool names go through `plain` and are drawn as cut plain text, never a link.
 *
 *   Custom connectors
 *   [Q] QUOLL                            mcp.quoll.example · 14 tools     View
 *   [L] Linear                           2 accounts · 9 tools             View
 *   [S] Sentry                           Connect again                    View   (every account lapsed, the warning tone)
 *   Add a custom connector
 */

import { i18n } from "@lingui/core";
import { plural, t } from "@lingui/core/macro";
import { numberedLabels } from "@sylo/protocol/connectors/record";
import type { CustomAccount, CustomLevel, CustomServer, CustomTool } from "@/core/connect/custom-types";

export type { CustomAccount, CustomLevel, CustomServer, CustomTool } from "@/core/connect/custom-types";

/** What the person is shown on the Review step and what a proposal carries (client protocol `custom_proposed`). */
export type CustomProposal = {
  proposalId: string;
  title: string;
  endpointHost: string;
  authHost?: string;
  runs: "sylo";
  tools: number;
  toolNames: readonly string[];
  by: "person" | "sylo";
  source?: string;
  forTask?: string;
  expires: number;
};

export type CustomCode =
  | "not_mcp"
  | "registration_unavailable"
  | "unavailable"
  | "not_available"
  | "declined"
  | "expired"
  | "cancelled"
  | "wrong_endpoint"
  | "wrong_redirect"
  | "browser_unopened"
  | "limit_reached"
  | "invalid_url"
  | "internal_error";

/** The first this many tools are listed on a server's page; the rest wait behind Show all. */
export const TOOLS_SHOWN = 20;

/** The most a server's own words are cut to on a screen (code points). */
export const TITLE_CUT = 64;
export const DESCRIPTION_CUT = 140;

/**
 * A server's text as a person may see it: control, bidirectional and zero-width characters out, runs of white space one space, and cut at `max` code points
 * with an ellipsis. It is only ever passed to a text node, so `<b>` and `[a](b)` stay the characters they are.
 */
export function plain(text: string, max: number): string {
  const clean = text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const points = [...clean];
  return points.length <= max
    ? clean
    : `${points
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}

/** Only an https address with a host, nothing else typed in a field: what the Continue of the URL step needs before it enables. */
export function parseUrl(text: string): { ok: true; url: string; host: string } | { ok: false } {
  const typed = text.trim();
  if (typed.length === 0 || typed.length > 2048 || /\s/.test(typed)) return { ok: false };
  let parsed: URL;
  try {
    parsed = new URL(typed);
  } catch {
    return { ok: false };
  }
  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "" || parsed.hostname === "" || parsed.hash !== "") return { ok: false };
  return { ok: true, url: parsed.href, host: parsed.host };
}

/** The accounts of a server named as rule 11 names equal labels: ` #1`, ` #2` in the order they were connected. */
export function namedAccounts(server: CustomServer): CustomAccount[] {
  const labels = numberedLabels(server.accounts.map((a) => ({ connection: a.id, provider: server.server, label: a.label, connectedAt: a.connectedAt })));
  return server.accounts.map((a) => ({ ...a, label: labels.get(a.id) ?? a.label }));
}

export function toolsCount(count: number): string {
  return plural(count, { one: "# tool", other: "# tools" });
}

/** Every account has lapsed: the server is of no use until one is connected again. */
export function allLapsed(server: CustomServer): boolean {
  return server.accounts.length > 0 && server.accounts.every((a) => a.lapsed);
}

export type CustomRow = { server: string; title: string; mark: string; line: string; lapsed: boolean };

/** The second line of a server's row. */
export function serverLine(server: CustomServer): { line: string; lapsed: boolean } {
  if (allLapsed(server)) return { line: t`Connect again`, lapsed: true };
  const tools = toolsCount(server.tools.length);
  const accounts = server.accounts.length;
  return { line: accounts > 1 ? `${plural(accounts, { one: "# account", other: "# accounts" })} · ${tools}` : `${server.host} · ${tools}`, lapsed: false };
}

/** Whether a search matches a server: its title, its host or one of its tool names (the words typed in any case). */
export function matchesServer(server: CustomServer, query: string): boolean {
  const words = query.trim().toLowerCase();
  if (words === "") return true;
  return [server.title, server.host, ...server.tools.map((tool) => tool.name)].some((text) => text.toLowerCase().includes(words));
}

/** The group's rows, from the servers' records, and none for a server that has no account (a record is a connection). */
export function customRows(servers: readonly CustomServer[], query = ""): CustomRow[] {
  return servers
    .filter((server) => server.accounts.length > 0 && matchesServer(server, query))
    .toSorted((a, b) => a.title.localeCompare(b.title) || a.server.localeCompare(b.server))
    .map((server) => {
      const { line, lapsed } = serverLine(server);
      const title = plain(server.title, TITLE_CUT);
      return { server: server.server, title, mark: title.slice(0, 1).toUpperCase() || "?", line, lapsed };
    });
}

export function customWords() {
  return {
    group: t`Custom connectors`,
    add: t`Add a custom connector`,
    none: t`Connect any app that has an MCP server, or ask your Sylo to find one.`,
    view: t`View`,
  };
}

/** Where the server runs, in the device's words. */
export function runsWords(runs: CustomServer["runs"]): string {
  if (runs === "computer") return t`Your Sylo’s cloud computer`;
  if (runs === "this-computer") return t`This computer`;
  return t`Sylo’s cloud`;
}

/** Who added it, and when (a date already formatted). `host` is the page the server was found on. */
export function addedWords(added: CustomServer["added"], date: string): string {
  if (added.by === "person") return t`Added by you`;
  const host = added.source === undefined ? undefined : hostOf(added.source);
  return host === undefined ? t`Added by your Sylo on ${date}` : t`Added by your Sylo on ${date}, found at ${host}`;
}

/** The host of an address the server's page gave, shown instead of the address itself (never a link). */
export function hostOf(address: string): string | undefined {
  try {
    const url = new URL(address);
    return url.protocol === "https:" ? plain(url.host, 80) : undefined;
  } catch {
    return undefined;
  }
}

export function levelWords(level: CustomLevel): string {
  return level === "read" ? t`Read only` : t`Can make changes`;
}

export function toolClassWords(cls: CustomLevel): string {
  return cls === "read" ? t`Read` : t`Changes`;
}

export function markWords(mark: "new" | "changed"): string {
  return mark === "new" ? t`New` : t`Changed`;
}

/** The Review step's line about who proposed the connector. */
export function proposedByWords(proposal: Pick<CustomProposal, "by" | "source" | "forTask">): string {
  if (proposal.by === "person") return t`You asked for this`;
  const host = proposal.source === undefined ? undefined : hostOf(proposal.source);
  const task = proposal.forTask === undefined ? undefined : plain(proposal.forTask, 80);
  if (task !== undefined && host !== undefined) return t`Your Sylo found this for ${task}, at ${host}`;
  if (task !== undefined) return t`Your Sylo found this for ${task}`;
  if (host !== undefined) return t`Your Sylo found this at ${host}`;
  return t`Your Sylo found this`;
}

/** The name an Add card in the chat is drawn under: `add-` and the proposal's 22 lower case letters and digits (client protocol, rule 291). */
const ADD_CARD = /^add-([a-z2-7]{22}|sample[a-z0-9-]*)$/u;

/** The proposal id a Connect card's name stands for, or undefined when the name is some other app's. */
export function addCardProposal(name: string): string | undefined {
  return ADD_CARD.exec(name)?.[1];
}

/** What an Add card in the chat says and offers, from the proposal it names and how far the person's tap has got. */
export type AddCardView =
  | { phase: "ended"; line: string; detail: string }
  | { phase: "ask"; line: string; facts: readonly { name: string; value: string }[]; by: string; connect: string }
  | { phase: "working"; line: string; detail: string }
  | { phase: "done"; line: string; detail: string }
  | { phase: "failed"; line: string; retry: boolean };

export type AddCardProgress =
  | { step: "ask" }
  | { step: "working"; phase: "preparing" | "browser" | "connecting" }
  | { step: "done"; tools: number }
  | { step: "failed"; code: string };

export function addCardView(proposal: CustomProposal | undefined, progress: AddCardProgress): AddCardView {
  if (proposal === undefined) {
    return { phase: "ended", line: t`This offer has ended`, detail: t`Ask your Sylo to add it again.` };
  }
  const title = plain(proposal.title, TITLE_CUT);
  if (progress.step === "done") return { phase: "done", line: t`${title} is added`, detail: usableWords(progress.tools) };
  if (progress.step === "failed") return { phase: "failed", ...failureWords(progress.code) };
  if (progress.step === "working") {
    const detail =
      progress.phase === "browser"
        ? t`Finish signing in on the page that opened.`
        : progress.phase === "connecting"
          ? t`Your Sylo is finishing the connection.`
          : t`Getting ready.`;
    return { phase: "working", line: t`Adding ${title}`, detail };
  }
  const facts = [
    { name: t`Server`, value: plain(proposal.endpointHost, 80) },
    ...(proposal.authHost === undefined ? [] : [{ name: t`You sign in at`, value: plain(proposal.authHost, 80) }]),
  ];
  return { phase: "ask", line: t`Add ${title}?`, facts, by: proposedByWords(proposal), connect: t`Add` };
}

/** What each way of not connecting says, and whether Try again is of any use. */
export function failureWords(code: string): { line: string; retry: boolean } {
  switch (code) {
    case "not_mcp":
      return { line: t`That address isn’t an MCP server.`, retry: true };
    case "registration_unavailable":
      return { line: t`This server needs a key your Sylo can’t take yet.`, retry: false };
    case "declined":
      return { line: t`The sign-in was declined, so nothing was connected.`, retry: true };
    case "expired":
      return { line: t`That took too long, so nothing was connected.`, retry: true };
    case "cancelled":
      return { line: t`Nothing was connected.`, retry: true };
    case "limit_reached":
      return { line: t`You have as many custom connectors as there is room for. Remove one first.`, retry: false };
    case "wrong_endpoint":
    case "wrong_redirect":
      return { line: t`The sign-in page wasn’t the one this server named, so it wasn’t opened. Nothing was connected.`, retry: false };
    case "not_available":
      return { line: t`Custom connectors aren’t available yet.`, retry: false };
    default:
      return { line: t`Your Sylo couldn’t reach that server. Try again in a moment.`, retry: true };
  }
}

/** The tools a server's page shows: the first 20, or all of them. */
export function shownTools(tools: readonly CustomTool[], all: boolean): { shown: readonly CustomTool[]; hidden: number } {
  if (all || tools.length <= TOOLS_SHOWN) return { shown: tools, hidden: 0 };
  return { shown: tools.slice(0, TOOLS_SHOWN), hidden: tools.length - TOOLS_SHOWN };
}

export function removeWords(server: CustomServer): { title: string; body: string; confirm: string } {
  const title = plain(server.title, TITLE_CUT);
  return {
    title: t`Remove ${title}?`,
    body: t`Your Sylo disconnects every account of this server and forgets its tools. To use it again, you add it again.`,
    confirm: t`Remove connector`,
  };
}

/** The date a record was written, in the person's language. */
export function dateWords(at: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(at));
  } catch {
    return new Date(at).toISOString().slice(0, 10);
  }
}

export function packageWords(pkg: { name: string; version: string; published: number }, locale = i18n.locale): string {
  const name = plain(pkg.name, 80);
  const version = plain(pkg.version, 20);
  const date = dateWords(pkg.published, locale);
  return t`${name} ${version}, published ${date}`;
}

export function showAllWords(count: number): string {
  return t`Show all ${count}`;
}

export function viewWords(title: string): string {
  return t`View ${title}`;
}

export function usableWords(tools: number): string {
  if (tools === 0) return t`Your Sylo can use it now.`;
  const count = toolsCount(tools);
  return t`Your Sylo can use ${count} of it.`;
}
