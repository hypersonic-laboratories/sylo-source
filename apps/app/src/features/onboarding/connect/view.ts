/**
 * What the connect screens say, from a `ConnectorsState`: the rows of Settings → Connectors (an account, or a provider to connect), the words
 * for each phase and each way a connection ends, the levels, and the question before a disconnect. Words only, no drawing, so every state
 * is tested without a screen (./view.test.ts).
 *
 *   Available | Connected                          two tabs
 *   Email                                          Available: every provider, in groups: Email, Calendar, Files and documents,
 *   [G] Gmail                            View      Notes and to-dos, Code, then any other app
 *       2 accounts connected                       one with an account says how many, and its button is View
 *   [O] Outlook                       Connect      one with none says what it covers, and its button is Connect
 *       Outlook.com and Microsoft 365              phases and outcomes are said on the row, where they happened
 *   Connected: the providers that have an account, each the same row (accounts of providers this build doesn't list too).
 *   A provider's detail (`connectorDetail`): its accounts (address, what it allows, a lapsed one said in words with both ways on),
 *   each with its own Disconnect, and "Connect another account" (or "Connect Gmail" while it has none).
 */
import { plural, t } from "@lingui/core/macro";
import { connectorOf } from "@sylo/connectors/catalogue-entry";
import { offeredClasses } from "@sylo/connectors/permissions";
import { type PermissionLevel, reachBeyond } from "@sylo/protocol/connectors/record";

import { CATALOGUE_TITLES, type CatalogueApp, catalogueAppOf } from "./catalogue/catalogue";
import { catalogueProvider, connectable } from "./catalogue/connectable";
import { GROUP_ORDER, GROUP_TITLES, lookOf, type ProviderGroup } from "./look";
import { type ConnectorAccount, type ConnectorEnd, type ConnectorPhase, type ConnectorProvider, type ConnectorsState, LEVELS } from "./source";

type Tone = "secondary" | "danger";

/** The providers whose draft level can change what is already in the account (Notion's pages, a task): the others' only adds. */
const CHANGES_ACCOUNT: readonly string[] = ["notion", "google-tasks"];

/** A level as the connect sheet offers it: its name, and for a mailbox what it adds. `offered`: the provider's levels; `provider`: its id. */
export function levelChoice(
  level: PermissionLevel,
  mail = true,
  offered: readonly PermissionLevel[] = LEVELS,
  provider?: string,
): { title: string; line?: string } {
  if (level === "read") return { title: t`Read`, line: mail ? t`Search your mail and read messages.` : undefined };
  // outside a mailbox, a provider whose top level is draft changes things in the account itself: it is said as writing
  if (level === "draft" && !mail && !offered.includes("act"))
    return {
      title: t`Read and write`,
      line: CHANGES_ACCOUNT.includes(provider ?? "") ? t`Also add and change things in the account.` : t`Also add things to the account.`,
    };
  if (level === "draft") return { title: t`Read and draft`, line: mail ? t`Also save drafts in the account, for you to send.` : undefined };
  if (mail) return { title: t`Read, draft and send`, line: t`Also send for you, each time only after your yes in Chat.` };
  return { title: offered.includes("draft") ? t`Read, draft and act` : t`Read and act`, line: t`Also act for you, each time only after your yes in Chat.` };
}

/** "1 account connected", "2 accounts connected"; accounts that lapsed are said after them. Empty when there are none of either. */
export function accountsWords(connected: number, lapsed = 0): string {
  if (connected > 0 && lapsed === 0) return plural(connected, { one: "# account connected", other: "# accounts connected" });
  if (connected === 0 && lapsed === 0) return "";
  if (connected === 0) return plural(lapsed, { one: "Needs connecting again", other: "# accounts need connecting again" });
  const first = plural(connected, { one: "# account connected", other: "# accounts connected" });
  const second = plural(lapsed, { one: "# needs connecting again", other: "# need connecting again" });
  return t`${first}, ${second}`;
}

/** A provider's row command: View once it has an account (to see them, and add another), else Connect. */
export function rowAction(accounts: number): string {
  return accounts > 0 ? t`View` : t`Connect`;
}

/** The detail's command that connects an account: another once there is one. */
export function addWords(accounts: number, name: string): string {
  return accounts > 0 ? t`Connect another account` : t`Connect ${name}`;
}

/**
 * What an account allows, as its detail says it, from the classes that are on (what the connector offers is the panel's to say), in the connect
 * sheet's words for each: "Read only", "Read and draft", "Read, draft and send" for a mailbox; "Read and write" where a draft changes the
 * account itself and is its top class, or for a connector this build doesn't know; "Write only" without reading; "Nothing allowed". A class the grant doesn't reach, above its `level`, is not said.
 */
export function accessWords(account: Pick<ConnectorAccount, "level" | "allow" | "offered" | "provider" | "backend">): string {
  const reach = LEVELS.indexOf(account.level);
  // a connector this build doesn't know offers no classes to turn on or off: the level it was connected at is all there is to say
  const classes = account.offered?.length === 0 ? undefined : account.allow;
  const on = (classes ?? LEVELS).filter((cls) => LEVELS.indexOf(cls) <= reach);
  const entry = connectorOf(account.provider);
  // a record listed without its classes is said as its connector offers them, so Notion at draft stays "Read and write"
  const listed = account.offered ?? (entry === undefined ? undefined : offeredClasses(entry, account.backend ?? "native"));
  const offered = listed?.length ? listed : LEVELS;
  const mail = entry?.serves.includes("mail") === true;
  const read = on.includes("read");
  const writes = on.filter((cls) => cls !== "read");
  if (writes.length === 0) return read ? t`Read only` : t`Nothing allowed`;
  if (!read) return t`Write only`;
  // a connector this build doesn't know: what its write is can't be told, so nothing is said of sending
  if (account.offered?.length === 0) return t`Read and write`;
  // a draft is said as writing where it changes the account itself and nothing acts above it, as the connect sheet names that level
  if (!mail && !offered.includes("act")) return t`Read and write`;
  const draft = writes.includes("draft");
  const other = writes.some((cls) => cls !== "draft");
  if (draft && other) return mail ? t`Read, draft and send` : t`Read, draft and act`;
  if (draft) return t`Read and draft`;
  return mail ? t`Read and send` : t`Read and act`;
}

/**
 * Whether nothing else can be connected now: no connection can be made from this device, or one is still getting ready (the first moments,
 * before the provider's page is known). One that waits on the provider's page or on the person's return holds nothing back: pressing another
 * Connect ends it and goes ahead, and Cancel ends it alone.
 */
export function holding(state: Pick<ConnectorsState, "attempt" | "status">): boolean {
  return state.status === "off" || state.attempt?.phase === "preparing";
}

/** `slow`: a browser's connection that has taken a while. `quiet`: the provider's page has been waited on for about a minute with nothing back. */
export function phaseWords(phase: ConnectorPhase, company: string, slow = false, quiet = false): string {
  if (phase === "preparing") return t`Getting ready…`;
  if (phase === "consent") return quiet ? quietWords() : t`Waiting for you on ${company}’s page…`;
  return slow ? t`Still connecting…` : t`Connecting…`;
}

/** Said after about a minute on the provider's page with nothing back: the page may be closed, and both ways out are here. */
export const quietWords = () => t`You may have closed the page. Cancel, or connect again.`;

/** What a connected account says here when only the person's phone or the desktop app can change it: this browser lists it and nothing more. */
export const heldLine = () => t`Change or remove it on your phone or desktop`;
const heldLapsedLine = () => t`Needs connecting again. Remove it on your phone or desktop`;

/**
 * The level a refused flow says fits, from the code the edge ends it with (`grant_fits_<level>`), when the grant went beyond the level chosen but is held by
 * another level's table.
 */
function fitOf(code: string): PermissionLevel | undefined {
  const named = code.startsWith("grant_fits_") ? code.slice("grant_fits_".length) : undefined;
  return LEVELS.find((level) => level === named);
}

/**
 * How a connection ended, on its provider's row. `again`: the row's command becomes "Try again". `offered`: the provider's levels, which name the one a grant fits.
 * `composio`: the provider's page names Composio, so its own settings list Composio's app and not ours, which ending the access there ends for every product on it.
 */
export function endWords(
  end: ConnectorEnd,
  company: string,
  offered: readonly PermissionLevel[] = LEVELS,
  composio = false,
): { text: string; tone: Tone; again: boolean; generic?: true } {
  switch (end.kind) {
    case "connected":
      return end.level === end.asked
        ? { text: t`Connected.`, tone: "secondary", again: false }
        : { text: t`Connected. ${company}’s page allowed less than you chose.`, tone: "secondary", again: false };
    case "declined":
    case "cancelled":
      return { text: t`Nothing was connected.`, tone: "secondary", again: false };
    case "expired":
      return { text: t`That took too long, so nothing was connected.`, tone: "secondary", again: true };
    case "failed": {
      if (end.code === "scopes_missing") {
        return { text: t`Nothing was connected: reading wasn’t allowed on ${company}’s page.`, tone: "danger", again: true };
      }
      if (end.code === "wrong_endpoint" || end.code === "wrong_redirect") {
        return { text: t`The sign-in link didn’t pass this app’s check, so it wasn’t opened.`, tone: "danger", again: true };
      }
      // the sign-in link passed, and the system had no browser to open it in (the desktop app hands it to the person's own)
      if (end.code === "browser_unopened") {
        return { text: t`Couldn’t open your browser. Try again.`, tone: "danger", again: true };
      }
      // the edge's own refusals, said as they are (a flow that fails for none of these reads as the generic line)
      if (end.code === "limit_reached") {
        return { text: t`Too much going on just now, so nothing was connected. Try again in a little while.`, tone: "danger", again: true };
      }
      if (end.code === "grant_wider") {
        return {
          text: composio
            ? t`Nothing is connected. ${company} still held the wider access you gave it before, so that access was ended, and with it the access of any other product you connected through Composio. Connect again at the level you want.`
            : t`Nothing is connected. ${company} still held the wider access you gave it before, so that access was ended. Connect again at the level you want.`,
          tone: "danger",
          again: true,
        };
      }
      // A grant that went beyond the level is kept by its provider until it is ended there, so waiting changes nothing: what works is said, a level that holds it or ending it.
      if (end.code === "grant_beyond") {
        return {
          text: composio
            ? t`Nothing is connected. ${company} gave a kind of access that can’t be used here. End the access in ${company}’s own settings, then connect again. ${company} lists the app there as Composio, and ending it also ends the access of any other product you connected through Composio.`
            : t`Nothing is connected. ${company} gave a kind of access that can’t be used here. End the access in ${company}’s own settings, then connect again.`,
          tone: "danger",
          again: true,
        };
      }
      const fit = fitOf(end.code);
      if (fit !== undefined) {
        const title = levelChoice(fit, false, offered).title;
        return {
          text: composio
            ? t`Nothing is connected. What ${company} allowed went beyond the level you chose, and it fits ${title}. Connect at ${title}, or end the access in ${company}’s own settings and connect again. ${company} lists the app there as Composio, and ending it also ends the access of any other product you connected through Composio.`
            : t`Nothing is connected. What ${company} allowed went beyond the level you chose, and it fits ${title}. Connect at ${title}, or end the access in ${company}’s own settings and connect again.`,
          tone: "danger",
          again: true,
        };
      }
      if (end.code === "limit_reached") {
        return { text: t`Too many tries just now. Wait a little, then try again.`, tone: "danger", again: true };
      }
      if (end.code === "level_not_offered" || end.code === "unknown_provider") {
        return { text: t`This can’t be connected from here yet.`, tone: "danger", again: false };
      }
      return { text: t`Couldn’t connect. Try again.`, tone: "danger", again: true, generic: true };
    }
  }
}

/** The same, spoken for a screen reader when it happens (the row may be off screen). */
export function tellEnd(
  name: string,
  end: ConnectorEnd,
  company: string,
  offered: readonly PermissionLevel[] = LEVELS,
  composio = false,
): { words: string; tone: "good" | "plain" | "bad" } {
  if (end.kind === "connected") return { words: t`${name} connected.`, tone: "good" };
  if (end.kind === "failed") {
    const said = endWords(end, company, offered, composio);
    return { words: said.generic ? t`Couldn’t connect ${name}. Try again.` : said.text, tone: "bad" };
  }
  return { words: endWords(end, company, offered, composio).text, tone: "plain" };
}

/** How a disconnect ended: done, refused, or never answered (the removal may still land, so nothing is claimed either way). */
export type RemovalEnd = "removed" | "failed" | "unsure";

const REMOVAL_LINE = {
  get failed() {
    return t`Couldn’t disconnect. Try again.`;
  },
  get unsure() {
    return t`Couldn’t confirm it was disconnected. Try again.`;
  },
} as const;

export function tellRemoval(name: string, end: RemovalEnd): { words: string; tone: "good" | "plain" | "bad" } {
  if (end === "removed") return { words: t`${name} disconnected.`, tone: "plain" };
  return { words: end === "failed" ? t`Couldn’t disconnect ${name}. Try again.` : t`Couldn’t confirm ${name} was disconnected. Try again.`, tone: "bad" };
}

export type AccountRowView = {
  kind: "account";
  key: string;
  id: string;
  provider: string;
  /** The provider's name. */
  name: string;
  /** The account's address, whole. */
  address: string;
  /** connected · lapsed (needs connecting again) · removing (a disconnect under way) · unsure (a disconnect that got no answer) */
  state: "connected" | "lapsed" | "removing" | "unsure";
  line: string;
  tone: Tone;
  /** Offers "Connect again": a lapsed account of a provider this build can connect. */
  reconnect: boolean;
  /** "Connect again" can't be pressed now: a connection is under way (one at a time), or none can be started from this device yet. */
  waiting: boolean;
  /** What a screen reader calls the row's words. */
  label: string;
  /** Told by your Sylo to this browser alone: it has no address or permissions to show, and can't be removed or changed from here. */
  held?: true;
};

export type ConnectRowView = {
  kind: "connect";
  key: string;
  provider: string;
  name: string;
  /** "Gmail": the provider's name. */
  title: string;
  /** Under the name: how many accounts are connected, else what it covers, the phase under way, or how the last connection ended. */
  line: string;
  /** Changes when the line's meaning does (the line swaps in place). */
  lineKey: string;
  tone: Tone;
  /** idle: a press connects · busy: this provider's connection is under way · waiting: another's is, or nothing can be connected yet */
  state: "idle" | "busy" | "waiting";
  /** Its connection waits on the provider's page or the person's return: the row offers Cancel, which ends it alone. */
  cancel: boolean;
  /** The wait has been quiet for about a minute: the row also offers Connect again, which ends it and begins another. */
  again: boolean;
  /** The row's command: View once it has an account, else Connect (Try again after a connection that failed). */
  action: string;
  /** Its accounts, connected or lapsed. */
  count: number;
  label: string;
};

export type ConnectorsTab = "available" | "connected";

export type ConnectorsView = {
  /** A line over the rows when the accounts aren't known: being read, couldn't be read (with Try again), or not possible on this device. */
  notice: { kind: "loading" | "unavailable" | "off"; text: string } | undefined;
  /** The Available tab: every provider this build offers, in groups (those the search keeps, while there is one). */
  available: { key: ProviderGroup; title: string; rows: ConnectRowView[] }[];
  /** Under Featured: up to `FEATURED` connectors with no account yet, from the providers this build offers, best ranked first. None while searching. */
  featured: ConnectRowView[];
  /** The Connected tab: a row for each provider with an account, offered or not (those the search keeps, while there is one). */
  connected: ConnectRowView[];
  /** The words searched for, as written, and whether it kept nothing on the tab asked about (Available has no rows, or Connected has none). */
  search: { query: string; none: { available: boolean; connected: boolean } };
  /** Every account, each provider's in the order they were connected, then those of providers this build doesn't list. */
  accounts: AccountRowView[];
  /** Read, and none connected. */
  empty: boolean;
  /** What is happening now, for a live region: a phase, or how the last connection or disconnect went. Empty when nothing is. */
  live: string;
};

const NOTICE = {
  get loading() {
    return t`Reading your accounts…`;
  },
  get unavailable() {
    return t`Couldn’t read your accounts.`;
  },
  get off() {
    return t`Accounts can’t be connected from this device yet.`;
  },
} as const;

function accountRow(account: ConnectorAccount, state: ConnectorsState, provider: ConnectorProvider | undefined): AccountRowView {
  const removal = state.removals[account.id];
  const waiting = holding(state);
  const name = account.providerName;
  const address = account.label;
  const base = {
    kind: "account",
    key: account.id,
    id: account.id,
    provider: account.provider,
    name: account.providerName,
    address: account.label,
    waiting,
    ...(account.held === true ? { held: true as const } : {}),
  } as const;
  if (removal === "removing") {
    return { ...base, state: "removing", line: t`Disconnecting…`, tone: "secondary", reconnect: false, label: t`${name}, ${address}. Disconnecting` };
  }
  const failed = removal === undefined ? undefined : REMOVAL_LINE[removal];
  if (account.held) {
    const line = account.lapsed ? heldLapsedLine() : heldLine();
    return {
      ...base,
      state: account.lapsed ? "lapsed" : "connected",
      line,
      tone: account.lapsed ? "danger" : "secondary",
      reconnect: false,
      label: account.lapsed ? t`${name}, ${address}. ${line}` : t`${name}, ${address}, connected. ${line}`,
    };
  }
  if (account.lapsed) {
    // a provider this build doesn't list can't be connected from it: the row says so instead of offering it
    const line = failed ?? (provider ? t`Needs connecting again` : t`Needs connecting again, which this version of the app can’t do`);
    return { ...base, state: "lapsed", line, tone: "danger", reconnect: !!provider, label: t`${name}, ${address}. ${line}` };
  }
  if (removal === "unsure") {
    // whether it is still connected isn't known: neither the check nor the word "connected" is said of it
    const unsure = REMOVAL_LINE.unsure;
    return {
      ...base,
      state: "unsure",
      line: REMOVAL_LINE.unsure,
      tone: "danger",
      reconnect: false,
      label: t`${name}, ${address}. ${unsure}`,
    };
  }
  // The provider may hold more than the level lets Sylo use (its app is shared with other products, or an earlier, wider connect): said once, calmly, and never a reason to refuse.
  const wider = reachBeyond(account.reach ?? account.level, account.level) || account.wider === true;
  const access = accessWords(account);
  const company = lookOf(account.provider, account.providerName).company;
  const line = failed ?? (wider ? t`${access}. ${company} allowed more than this uses.` : access);
  return {
    ...base,
    state: "connected",
    line,
    tone: failed ? "danger" : "secondary",
    reconnect: false,
    label: t`${name}, ${address}, connected. ${line}`,
  };
}

/** How the last connection of `provider` ended, when the row should say it: not a plain "Connected." while its account's own row is the news. */
function endNote(provider: ConnectorProvider, state: ConnectorsState) {
  const look = lookOf(provider.id, provider.name, provider.backend ?? "native");
  const end = state.ended?.provider === provider.id ? state.ended.end : undefined;
  // connected, the account's own row is the news: the line is kept only while that row isn't here yet, or when less was allowed than chosen
  const said = end && !(end.kind === "connected" && end.level === end.asked && state.accounts.some((a) => a.id === end.connection));
  if (!end || !said) return undefined;
  return { ...endWords(end, look.company, provider.levels, provider.namesComposio === true), key: end.kind === "failed" ? `failed:${end.code}` : end.kind };
}

function connectRow(provider: ConnectorProvider, state: ConnectorsState, mine: readonly ConnectorAccount[]): ConnectRowView {
  const look = lookOf(provider.id, provider.name, provider.backend ?? "native");
  const count = mine.length;
  const base = {
    kind: "connect",
    key: `connect:${provider.id}`,
    provider: provider.id,
    name: provider.name,
    title: provider.name,
    count,
    cancel: false,
    again: false,
  } as const;
  if (state.attempt?.provider === provider.id) {
    const quiet = state.attempt.quiet === true;
    const line = phaseWords(state.attempt.phase, look.company, state.slow === true, quiet);
    const providerName = provider.name;
    return {
      ...base,
      line,
      lineKey: state.attempt.phase === "connecting" && state.slow ? "connecting:slow" : quiet ? "consent:quiet" : state.attempt.phase,
      again: quiet,
      tone: "secondary",
      state: "busy",
      cancel: state.attempt.phase !== "preparing",
      action: rowAction(count),
      label: t`${providerName}. ${line}`,
    };
  }
  const providerName = provider.name;
  const waiting = holding(state);
  if (count > 0) {
    // an account is there: the row says how many, and View opens them (and "Connect another account"); how a connection ended is said there
    const live = mine.filter((a) => !a.lapsed).length;
    const line = accountsWords(live, count - live);
    return {
      ...base,
      line,
      lineKey: `accounts:${line}`,
      tone: live === 0 ? "danger" : "secondary",
      state: "idle",
      action: t`View`,
      label: t`${providerName}. ${line}`,
    };
  }
  const note = endNote(provider, state);
  if (note) {
    const noteText = note.text;
    return {
      ...base,
      line: noteText,
      lineKey: note.key,
      tone: note.tone,
      state: waiting ? "waiting" : "idle",
      action: note.again ? t`Try again` : t`Connect`,
      label: t`${providerName}. ${noteText}`,
    };
  }
  const covers = look.covers;
  const resting = covers ? t`Connect ${providerName}, ${covers}` : t`Connect ${providerName}`;
  return { ...base, line: covers, lineKey: "covers", tone: "secondary", state: waiting ? "waiting" : "idle", action: t`Connect`, label: resting };
}

/** The live line: the phase under way, else a disconnect under way, else the last thing that ended (the source says which, in `told`). */
function liveWords(state: ConnectorsState): string {
  const nameOf = (id: string) => state.providers.find((p) => p.id === id)?.name ?? id;
  if (state.attempt) {
    const attempting = nameOf(state.attempt.provider);
    const phase = phaseWords(state.attempt.phase, lookOf(state.attempt.provider, attempting).company, state.slow === true, state.attempt.quiet === true);
    return t`${attempting}. ${phase}`;
  }
  const removing = state.accounts.find((a) => state.removals[a.id] === "removing");
  if (removing) {
    const removingName = removing.providerName;
    return t`Disconnecting ${removingName}…`;
  }
  return state.told ?? "";
}

/** The group a provider is listed in: a mailbox is Email and a calendar Calendar (as the provider says it), else the group its look names. */
function groupOf(provider: ConnectorProvider): ProviderGroup {
  if (provider.mail) return "mail";
  if (provider.calendar) return "calendar";
  const group = lookOf(provider.id, provider.name).group;
  return group === "mail" || group === "calendar" ? "more" : group;
}

const oldestFirst = (a: ConnectorAccount, b: ConnectorAccount) => a.connectedAt - b.connectedAt || a.label.localeCompare(b.label);

/** The accounts of a provider (or of one id this build doesn't list), the first connected first. */
function accountsOf(state: ConnectorsState, id: string): ConnectorAccount[] {
  return state.accounts.filter((a) => a.provider === id).sort(oldestFirst);
}

/** How many connectors Featured shows: one row of cards. */
export const FEATURED = 3;

const plain = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

/** Whether a search keeps something: every word typed is somewhere in what is said of it (its name, what it covers, its group). Nothing typed keeps all. */
export function matchesSearch(query: string, ...said: string[]): boolean {
  const words = plain(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = plain(said.join(" "));
  return words.every((word) => hay.includes(word));
}

/**
 * The page's rows: the Available tab (every provider in its group, a connected one saying how many accounts it has, with View), the
 * Connected tab (a row for each provider that has an account), and the accounts themselves (the detail's).
 */
export function connectorsView(state: ConnectorsState, query = ""): ConnectorsView {
  const held = [...new Set(state.accounts.map((a) => a.provider))];
  // the build's providers in their order, then any other app that holds an account
  const accounts = [...state.providers.map((p) => p.id), ...held.filter((id) => !state.providers.some((p) => p.id === id))].flatMap((id) => {
    const provider = offeredProvider(state, id);
    return accountsOf(state, id).map((a) => accountRow(a, state, provider));
  });
  const rowOf = (p: ConnectorProvider) => connectRow(p, state, accountsOf(state, p.id));
  const searching = query.trim() !== "";
  const kept = (p: ConnectorProvider) => matchesSearch(query, p.name, lookOf(p.id, p.name, p.backend ?? "native").covers, GROUP_TITLES[groupOf(p)]);
  const available: ConnectorsView["available"] = [];
  for (const group of GROUP_ORDER) {
    const rows = state.providers.filter((p) => groupOf(p) === group && kept(p)).map(rowOf);
    if (rows.length) available.push({ key: group, title: GROUP_TITLES[group], rows });
  }
  // the providers to feature are the offered ones with no account, by the rank their look gives them: what the card says is the row's own words
  const featured = searching
    ? []
    : state.providers
        .filter((p) => accountsOf(state, p.id).length === 0)
        .map((p) => ({ p, look: lookOf(p.id, p.name, p.backend ?? "native") }))
        .filter(({ look }) => look.feature !== undefined && look.covers !== "")
        .sort((a, b) => (a.look.feature ?? 0) - (b.look.feature ?? 0))
        .slice(0, FEATURED)
        .map(({ p }) => rowOf(p));
  // Connected: one row per app that has an account, from the row builder Available uses, whichever list the app is from (the build's table or the catalogue)
  const connected = state.providers
    .filter((p) => accountsOf(state, p.id).length > 0 && kept(p))
    .map(rowOf)
    .concat(
      held
        .filter((id) => !state.providers.some((p) => p.id === id))
        .map((id) => rowOf(providerOf(state, id)))
        .filter((row) => matchesSearch(query, row.name)),
    );
  return {
    notice: state.status === "ready" ? undefined : { kind: state.status, text: NOTICE[state.status] },
    available,
    featured,
    connected,
    search: { query, none: { available: searching && available.length === 0, connected: searching && connected.length === 0 } },
    accounts,
    empty: state.status === "ready" && state.accounts.length === 0,
    live: liveWords(state),
  };
}

/**
 * The provider an app id stands for, whichever list it is from: the one your Sylo offers, else the catalogue's own connector for it, else (an app this build
 * has neither of, which still holds an account) a stand-in made of its account, which can be seen and disconnected but not connected again from here.
 */
function providerOf(state: ConnectorsState, id: string): ConnectorProvider {
  return (
    offeredProvider(state, id) ?? {
      id,
      name: catalogueAppOf(id)?.name ?? accountsOf(state, id)[0]?.providerName ?? id,
      levels: [],
      revokes: false,
      mail: false,
    }
  );
}

/** The provider your Sylo offers for an app id, from the build's list or the catalogue (where this deployment connects it), else undefined. */
function offeredProvider(state: ConnectorsState, id: string): ConnectorProvider | undefined {
  const app = catalogueAppOf(id);
  return state.providers.find((p) => p.id === id) ?? (app !== undefined && connectable(app, state.catalogue) ? catalogueProvider(id) : undefined);
}

/**
 * A catalogue app's row on the Available tab: the same row a listed connector has (its accounts and View once connected, the phase while connecting, how it
 * ended), and for one with no account, its group and a Connect this deployment offers, else "Soon" or "Not available yet".
 */
export function catalogueRowView(app: CatalogueApp, state: ConnectorsState): ConnectRowView {
  const row = connectRow({ ...providerOf(state, app.connector), name: app.name }, state, accountsOf(state, app.connector));
  if (row.count > 0 || row.state === "busy") return row;
  const group = CATALOGUE_TITLES[app.group];
  if (connectable(app, state.catalogue)) return { ...row, line: row.line || group, lineKey: row.lineKey === "covers" ? app.id : row.lineKey };
  const away = state.catalogue === undefined ? t`Soon` : t`Not available yet`;
  const name = app.name;
  return { ...row, line: group, lineKey: app.id, state: "waiting", action: away, label: t`${name}. ${group}. Can’t be connected from here yet` };
}

/** A provider's detail: its accounts, what each allows, and the command that connects another. */
export type ConnectorDetailView = {
  provider: string;
  name: string;
  /** What it covers, under the name. */
  covers: string;
  /** "2 accounts connected", or empty with none. */
  status: string;
  accounts: AccountRowView[];
  /**
   * The command that connects an account; absent for a provider this build doesn't list, which can't be connected from it, and in a browser for one that already has a
   * working account: a browser reads, so connecting it again from there would add nothing (rule 1039), and what it holds is changed on a phone or desktop.
   */
  add:
    | {
        /** "Connect another account", "Connect Gmail" while there is none, or "Try again" after a connection that failed. */
        label: string;
        state: "idle" | "busy" | "waiting";
        /** The connection under way waits on the provider's page or the person's return: the command is Cancel. */
        cancel: boolean;
        /** The wait has been quiet for about a minute: Connect again is offered beside Cancel. */
        again: boolean;
        /** The phase under way or how the last connection ended; empty otherwise. */
        note: string;
        tone: Tone;
        /** Changes when the note's meaning does. */
        noteKey: string;
        /** What a screen reader calls the command. */
        name: string;
      }
    | undefined;
  /** The provider isn't offered by this build and holds no account: there is nothing to show. */
  unknown: boolean;
};

export function connectorDetail(state: ConnectorsState, id: string): ConnectorDetailView {
  const app = catalogueAppOf(id);
  const provider = offeredProvider(state, id);
  const mine = accountsOf(state, id);
  const live = mine.filter((a) => !a.lapsed).length;
  const name = provider?.name ?? app?.name ?? mine[0]?.providerName ?? id;
  const look = lookOf(id, name, provider?.backend ?? mine[0]?.backend ?? "native");
  const accounts = mine.map((a) => accountRow(a, state, provider));
  let add: ConnectorDetailView["add"];
  const heldHere = mine.some((a) => a.held === true && !a.lapsed);
  if (provider && (!heldHere || state.attempt?.provider === id)) {
    const row = connectRow(provider, state, mine);
    const note = state.attempt?.provider === id ? undefined : endNote(provider, state);
    const busy = row.state === "busy";
    const again = note?.again === true;
    const label = again ? t`Try again` : addWords(mine.length, name);
    add = {
      label,
      state: busy ? "busy" : holding(state) ? "waiting" : "idle",
      cancel: busy && row.cancel,
      again: busy && row.again,
      note: busy ? row.line : (note?.text ?? ""),
      tone: busy ? "secondary" : (note?.tone ?? "secondary"),
      noteKey: busy ? `${state.attempt?.phase ?? ""}${state.slow ? ":slow" : ""}${state.attempt?.quiet ? ":quiet" : ""}` : (note?.key ?? ""),
      name: mine.length > 0 && !again ? t`Connect another ${name} account` : again ? t`Try connecting ${name} again` : t`Connect ${name}`,
    };
  }
  return {
    provider: id,
    name,
    covers: look.covers,
    status: accountsWords(live, mine.length - live),
    accounts,
    add,
    unknown: provider === undefined && mine.length === 0,
  };
}

/**
 * The words under the list: what your Sylo does with mail in a connected account, that a send waits for a yes in Chat, that it never sees
 * a password, and that an account is removed here. `name` is your Sylo's, as a sentence starts with it. With nothing connected there is
 * no account to change or remove, so the line says only how a connection starts and what it can never do.
 */
export function connectorsNote(name: string, empty: boolean, companion = false): string {
  if (!empty && companion) {
    return t`${name} uses each app only as you allowed, and sends nothing until you say yes in Chat. It never sees your passwords. Change what it may do, or remove an account, on your phone or desktop.`;
  }
  if (empty) return t`${name} never sees your passwords: you sign in on each app’s own page. It sends nothing until you say yes in Chat.`;
  // true of every connector, not only mail (files, documents, to-dos, calendars, GitHub are listed too), and of every backend: you sign in on the provider's own page. Where the access is kept differs (sealed with your Sylo, or by Composio), so it isn't said here.
  return t`${name} uses each app only as you allowed, and sends nothing until you say yes in Chat. ${name} never sees your passwords. Change what it may do under an account’s Permissions, or disconnect it here to remove it.`;
}

/** The Connected tab with nothing on it: what that means, and the way to what can be connected. `name` is your Sylo's. */
export function emptyConnectedWords(name: string) {
  return { title: t`Nothing is connected yet`, line: t`Connect an app and ${name} can use it when you ask.`, action: t`See what’s available` };
}

/** A search that kept nothing on the tab asked about. */
export function noMatchWords(query: string) {
  const searched = query.trim();
  return { title: t`No connectors match “${searched}”`, line: t`Try another name, or a kind of app such as email or files.`, action: t`Clear search` };
}

/** Settings' row for this page: the connected providers by name, "None", or nothing while that isn't known. */
export function connectorsSummary(state: ConnectorsState): string | undefined {
  if (state.status !== "ready") return undefined;
  const names = [...new Set(state.accounts.map((a) => a.providerName))];
  return names.length ? names.join(", ") : t`None`;
}

/**
 * The connect sheet's first step, for a provider your Sylo connects through Composio (a new account or one connected again), else
 * undefined. It is shown at every Connect, and says only what the code and the architecture doc make true of a connection through Composio:
 * Composio holds the grant (its tokens: no token of it is in your Sylo, its records or its storage), your Sylo calls only under what the person
 * allows on the next step, and every request and answer passes through Composio's servers. It never says what Composio does beyond that
 * (whom it shares with, how long it keeps a call): that is Composio's to say, not ours. `named`, where the provider's page names
 * Composio's own app.
 */
export function composioIntroWords(provider: ConnectorProvider, name: string) {
  if (provider.backend !== "composio") return undefined;
  const company = lookOf(provider.id, provider.name).company;
  const providerName = provider.name;
  const Name = sentence(name);
  return {
    title: t`${Name} uses Composio to connect ${providerName}`,
    facts: [
      { key: "keeps", text: t`Composio keeps your ${providerName} sign-in. ${Name} never holds your password or a token for it.` },
      { key: "asks", text: t`${Name} uses it only for what you ask, and only as far as you allow on the next step.` },
      { key: "through", text: t`What ${name} asks of ${providerName}, and what comes back, goes through Composio’s servers on the way.` },
    ] as const,
    ...(provider.namesComposio ? { named: t`${company}’s page will say Composio is asking for access. That’s expected.` } : {}),
    go: t`Continue`,
    cancel: t`Cancel`,
  };
}

/** The mailboxes among `providers`, in their order (the order the person's Sylo offers them). */
export function mailboxes(providers: readonly ConnectorProvider[]): ConnectorProvider[] {
  return providers.filter((provider) => provider.mail);
}

/** "Gmail", "Gmail or Outlook", "Gmail, Outlook or Fastmail". Hermes has no Intl.ListFormat, so the joining word is a message. */
export function eitherOf(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  const rest = names.slice(0, -1).join(", ");
  const last = names.at(-1) ?? "";
  return t`${rest} or ${last}`;
}

/**
 * The connect sheet's first step when the person's email could be in more than one mailbox: which one. A row for each of `mail`, in its
 * order, by its name and what it covers. The rows are told apart by nothing else: none comes chosen, and each goes on to its own steps.
 * `name` is your Sylo's.
 */
export function mailboxPickWords(mail: readonly ConnectorProvider[], name: string) {
  return {
    title: t`Connect your email`,
    lede: t`Choose where your email is.`,
    rows: mail.map((provider) => {
      const covers = lookOf(provider.id, provider.name).covers;
      return { id: provider.id, name: provider.name, covers, label: covers === "" ? provider.name : `${provider.name}, ${covers}` };
    }),
    hint: t`Next, you choose what ${name} may do with it`,
    cancel: t`Cancel`,
  };
}

/**
 * The connect sheet's words for `provider`, or for connecting `again` an account that lapsed. `before`, when there is something to know
 * before the provider's page: what the person picks there (Notion's pages), which connecting again adds to.
 */
export function connectWords(provider: ConnectorProvider, name: string, again?: ConnectorAccount, browser = false) {
  const look = lookOf(provider.id, provider.name, provider.backend ?? "native");
  const company = look.company;
  const providerName = provider.name;
  const where = t`You sign in on ${company}’s page, so ${name} never sees your password.`;
  const before = look.picks ? t`There you choose which pages ${name} can see. To share more later, connect ${providerName} again.` : undefined;
  const addressed = again?.label ?? "";
  const small = provider.mail
    ? browser
      ? t`${company}’s page may list more than you choose here, but ${name} keeps to your choice. What ${name} reads in the account is sent to the same companies as your messages, to write replies. From a browser ${name} can only read. To let it do more, raise it on your phone or desktop.`
      : t`${company}’s page may list more than you choose here, but ${name} keeps to your choice. What ${name} reads in the account is sent to the same companies as your messages, to write replies.`
    : browser
      ? t`${company}’s page may list more than you choose here, but ${name} keeps to your choice. From a browser ${name} can only read. To let it do more, raise it on your phone or desktop.`
      : t`${company}’s page may list more than you choose here, but ${name} keeps to your choice.`;
  return {
    title: again ? t`Connect ${providerName} again` : t`Connect ${providerName}`,
    lede: again ? t`Sign in to ${addressed} to connect it again. ${where}` : where,
    ...(before ? { before } : {}),
    choose: t`What ${name} may do`,
    // the provider's page words its permissions its own way, and for a mailbox what is read goes where the person's messages go
    small,
    go: t`Continue to ${company}`,
    goHint: t`Opens ${company}’s sign-in`,
    cancel: t`Cancel`,
  };
}

/**
 * Whether disconnecting `account` leaves another connection of the person's holding the same permission at its provider: one of the
 * provider's family (which the provider takes back all at once) for the same account (the address), still working, and not one through
 * Composio. The family is the table's, not the backend now offered, as an older connection keeps the one it was made with.
 */
export function sharesGrant(account: ConnectorAccount, accounts: readonly ConnectorAccount[], providers: readonly ConnectorProvider[]): boolean {
  const family = providers.find((p) => p.id === account.provider)?.family;
  if (family === undefined || account.backend === "composio") return false;
  const address = account.label.toLowerCase();
  return accounts.some(
    (other) =>
      other.id !== account.id &&
      !other.lapsed &&
      other.backend !== "composio" &&
      other.label.toLowerCase() === address &&
      providers.find((p) => p.id === other.provider)?.family === family,
  );
}

/**
 * The question before a disconnect, which is final: what stops, what is asked of the provider (only where this build knows the provider
 * takes its permission back, and the account still has access to take back), and that only connecting again undoes it.
 */
export function disconnectWords(account: ConnectorAccount, provider: ConnectorProvider | undefined, name: string, shared = false) {
  const company = lookOf(account.provider, account.providerName).company;
  const Name = sentence(name);
  let body: string;
  if (account.lapsed) {
    body = t`This account already needs connecting again, so ${name} can’t use it. Disconnecting removes it from this list. This can’t be undone: to use the account again, you connect it again.`;
  } else if (provider?.revokesWhenWider) {
    // Slack's grant cannot be narrowed and its managed app is shared with other products, so it is taken back only where your Sylo asked for more than the
    // narrowest level: the account's reach says whether (a record from before it says the level).
    const others = provider.namesComposio === true;
    body = reachBeyond(account.reach ?? account.level, provider.levels[0] ?? "read")
      ? others
        ? t`${Name} stops using this account. It asks ${company} to take back the permission you gave, which also ends the access of any other product you connected through Composio, and deletes the access it kept. This can’t be undone: to use the account again, you connect it again.`
        : t`${Name} stops using this account. It asks ${company} to take back the permission you gave, and deletes the access it kept. This can’t be undone: to use the account again, you connect it again.`
      : others
        ? t`${Name} stops using this account and deletes the access it kept. ${company} keeps the permission you gave until you remove it there, where ${company} lists the app as Composio, which ${name} connects through, so removing it there also ends the access of any other product you connected through Composio. This can’t be undone: to use the account again, you connect it again.`
        : t`${Name} stops using this account and deletes the access it kept. ${company} keeps the permission you gave until you remove it there. This can’t be undone: to use the account again, you connect it again.`;
  } else if (provider?.revokes && shared) {
    body = t`${Name} stops using this account and deletes the access it kept. ${company} holds one permission for all of this ${company} account’s connections, so ${name} asks ${company} to take it back when the last of them is disconnected. This can’t be undone: to use the account again, you connect it again.`;
  } else if (provider?.revokes) {
    body = t`${Name} stops using this account. It asks ${company} to take back the permission you gave, and deletes the access it kept. This can’t be undone: to use the account again, you connect it again.`;
  } else if (provider) {
    body = t`${Name} stops using this account and deletes the access it kept. ${company} keeps the permission you gave until you remove it there. This can’t be undone: to use the account again, you connect it again.`;
  } else {
    body = t`${Name} stops using this account and deletes the access it kept. This can’t be undone: to use the account again, you connect it again.`;
  }
  const accountName = account.providerName;
  return { title: t`Disconnect ${accountName}?`, address: account.label, body, confirm: t`Disconnect`, keep: t`Not now` };
}

function sentence(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}
