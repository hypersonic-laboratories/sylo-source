/**
 * The connect screens on the person's real accounts: a `ConnectorsSource` over the session's connect core (src/core/connect). The core
 * connects, removes and reads; this only turns its snapshot into what the screens show, and remembers what the core doesn't keep once
 * it's done: how the last connection ended, and which disconnects are under way or failed.
 *
 *   const source = new LiveConnectors(core, tableProviders(PROVIDERS), tell);
 *   source.connect("gmail", "draft");        // straight from the press: the core readies the sign-in window before anything waits
 *   source.connect("gmail", "draft", 500);   // a phone, from a sheet that must go down first: held, shown as getting ready, then started
 *   source.disconnect(id);                   // final; the screens ask first
 *
 * - A connection waiting on the provider's page never holds another back: a press on another Connect ends it (`cancelled`, said nowhere) and
 *   goes ahead, and `cancel()` ends it alone. Only one still getting ready holds the others, for the moments before the provider's page is known.
 * - The providers are the ones your Sylo offers (its `connectors` frame), each one this build's table lists; until it says, this build's
 *   own table. One the table doesn't have is never offered.
 * - A connection whose provider the table doesn't have is still the person's: it is listed, and can be disconnected.
 * - An account is said to be disconnected only when it is: your Sylo said so, or it said it has no such connection and the person's
 *   records, read again, agree. An answer that never came is said as that, not as a failure, because the removal may still land.
 * - Nothing here is written anywhere: no address, label or id goes to a log or a report.
 */

import { connectorFor } from "@sylo/connectors/providers";
import { ENFORCED } from "@sylo/connectors/scopes";
import type { PermissionLevel } from "@sylo/protocol/connectors/record";
import type {
  ConnectOutcome,
  ConnectSnapshot,
  DisconnectOutcome,
  OfferedConnector,
  PermissionsOutcome,
  PermissionsWords,
  PreapprovalChoice,
  PreapprovalOutcome,
} from "@/core/connect/connect-core";
import { RELEASE } from "@/release";
import { catalogueProvider } from "./catalogue/connectable";
import { lookOf } from "./look";
import {
  type ConnectorEnd,
  type ConnectorPreapproval,
  type ConnectorProvider,
  type ConnectorsSource,
  type ConnectorsState,
  LEVELS,
  type PermissionsAskWords,
  type PermissionsEnd,
  type PreapprovalEnd,
  type PreapprovalPick,
} from "./source";
import { type RemovalEnd, tellEnd, tellRemoval } from "./view";

/** What this needs of the connect core (`ConnectCore` is one). */
export interface ConnectCoreLike {
  subscribe(listener: () => void): () => void;
  getSnapshot(): ConnectSnapshot;
  connect(provider: string, level: PermissionLevel): Promise<ConnectOutcome>;
  reconnect(connection: string): Promise<ConnectOutcome>;
  /** Ends the connection under way as cancelled. */
  cancel(): void;
  disconnect(connection: string): Promise<DisconnectOutcome>;
  refresh(): Promise<void>;
  setPermissions?(connection: string, allow: readonly PermissionLevel[], words: PermissionsWords): Promise<PermissionsOutcome>;
  setPreapproval?(connection: string, choice: PreapprovalChoice, prompt: string): Promise<PreapprovalOutcome>;
  dismissPreapproval?(connection: string): Promise<PreapprovalOutcome>;
}

/** A row of the provider table, as much as the screens need of it. */
type TableRow = {
  id: string;
  name: string;
  namespaces: readonly string[];
  revoke?: string;
  family?: string;
  scopes: Partial<Record<PermissionLevel, unknown>>;
};

/** This build's providers, in the table's order. */
export function tableProviders(table: ReadonlyMap<string, TableRow>): ConnectorProvider[] {
  return [...table.values()].map((row) => ({
    id: row.id,
    name: row.name,
    levels: LEVELS.filter((level) => row.scopes[level] !== undefined),
    revokes: row.revoke !== undefined,
    mail: row.namespaces.includes("mail"),
    calendar: row.namespaces.includes("calendar"),
    ...(row.family === undefined ? {} : { family: row.family }),
  }));
}

const readableMemo = new WeakMap<readonly ConnectorProvider[], ConnectorProvider[]>();

/** What a browser may connect: a browser's connect gives `read` and no more, so only that level is offered, and a provider with none is left out. */
function readableOnly(providers: readonly ConnectorProvider[]): readonly ConnectorProvider[] {
  let readable = readableMemo.get(providers);
  if (readable === undefined) {
    readable = providers.filter((provider) => provider.levels.includes("read")).map((provider) => ({ ...provider, levels: ["read" as const] }));
    readableMemo.set(providers, readable);
  }
  return readable;
}

const offeredMemo = new WeakMap<readonly OfferedConnector[], ConnectorProvider[]>();

/**
 * What your Sylo offers, as the screens list it, in its order. A Composio connection is deleted at Composio with its grant revoked
 * (managed auth); a native one is revoked where this build's table has the provider's revoke endpoint.
 */
export function offeredProviders(offered: readonly OfferedConnector[]): ConnectorProvider[] {
  let providers = offeredMemo.get(offered);
  if (providers === undefined) {
    providers = offered.map((connector) => {
      const serves = connectorFor(connector.id)?.serves ?? [];
      const family = connectorFor(connector.id)?.native?.family;
      const revokes = connector.backend === "composio" || connectorFor(connector.id)?.native?.revoke !== undefined;
      // a connector whose levels are held to a table, on Composio's managed app (Slack): the grant cannot be narrowed and other products share it, so your Sylo
      // takes it back at a disconnect only where it asked for more than the narrowest level (the account's reach says)
      const entry = connectorFor(connector.id);
      const revokesWhenWider = connector.backend === "composio" && entry?.composio?.auth === "managed" && ENFORCED.has(connector.id);
      return {
        id: connector.id,
        name: connector.name,
        levels: LEVELS.filter((level) => connector.levels.includes(level)),
        revokes,
        ...(revokesWhenWider ? { revokesWhenWider } : {}),
        mail: serves.includes("mail"),
        calendar: serves.includes("calendar"),
        ...(family === undefined ? {} : { family }),
        backend: connector.backend,
        namesComposio: connector.namesComposio,
      };
    });
    offeredMemo.set(offered, providers);
  }
  return providers;
}

/** Something to say aloud and feel when it happens: a connection made or not, a disconnect done or failed. */
export type Telling = { words: string; tone: "good" | "plain" | "bad" };

const NO_REMOVALS: ConnectorsState["removals"] = Object.freeze({});

/** How long a browser's connection may be finishing before the screen says it may be waiting on a phone or the desktop app. */
const SLOW_MS = 8000;

export class LiveConnectors implements ConnectorsSource {
  readonly #core: ConnectCoreLike | undefined;
  readonly #providers: readonly ConnectorProvider[];
  readonly #tell: (telling: Telling) => void;
  readonly #listeners = new Set<() => void>();
  #stopCore: (() => void) | undefined;
  #ended: ConnectorsState["ended"];
  /** The connection `#ended` made has been listed: once it has, its going (disconnected here or elsewhere) ends the news of it. */
  #endedListed = false;
  /** A connection held back until the sheet that asked for it has gone down. One at a time, as the core's own. */
  #held: { provider: string; timer: ReturnType<typeof setTimeout> } | undefined;
  /** Which connection began last: one that ends `cancelled` after another began was put aside by it and says nothing. */
  #run = 0;
  #removals: ConnectorsState["removals"] = NO_REMOVALS;
  /** Disconnected here, and so left out even if a read that started earlier still lists them. A connection's id is never used again. */
  #gone: ReadonlySet<string> = new Set();
  #told: string | undefined;
  /** The account `#told` is about, when it says a disconnect didn't go through: the words go when that account does. */
  #toldOf: string | undefined;
  #state: ConnectorsState | undefined;
  #from: ConnectSnapshot | undefined;
  /** A browser's connection that has been finishing for `SLOW_MS`, and the timer that says so. */
  #slow = false;
  #slowTimer: ReturnType<typeof setTimeout> | undefined;

  /** `core` undefined: accounts can't be connected from this device yet (no chat, no backend, or a device that can't open the records). */
  constructor(core: ConnectCoreLike | undefined, providers: readonly ConnectorProvider[], tell: (telling: Telling) => void = () => {}) {
    this.#core = core;
    this.#providers = providers;
    this.#tell = tell;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    if (this.#listeners.size === 1) this.#stopCore = this.#core?.subscribe(this.#changed);
    return () => {
      this.#listeners.delete(listener);
      if (this.#listeners.size === 0) {
        this.#stopCore?.();
        this.#stopCore = undefined;
        clearTimeout(this.#slowTimer);
        this.#slowTimer = undefined;
        this.#slow = false;
      }
    };
  };

  readonly getState = (): ConnectorsState => {
    const snapshot = this.#core?.getSnapshot();
    if (this.#state === undefined || snapshot !== this.#from) {
      this.#from = snapshot;
      this.#state = this.#read(snapshot);
    }
    return this.#state;
  };

  connect(provider: string, level: PermissionLevel, after = 0, again?: string): void {
    const core = this.#core;
    // only a connection still getting ready (or held back for a sheet to go down) holds this one: one waiting on the provider's page is ended by it
    if (core === undefined || this.#held !== undefined || core.getSnapshot().attempt?.phase === "preparing") return;
    this.#forget();
    if (after <= 0) {
      // nothing waits before this call: the core opens the sign-in window inside the press
      this.#begin(core, provider, level, again);
      return;
    }
    // held, and shown as getting ready, so nothing else starts meanwhile and a second press finds it under way
    const timer = setTimeout(() => {
      this.#held = undefined;
      // nobody is watching any more (Settings was closed, or the session ended): a sign-in page mustn't rise over another screen
      if (this.#listeners.size === 0) {
        this.#changed();
        return;
      }
      this.#begin(core, provider, level, again);
    }, after);
    this.#held = { provider, timer };
    this.#changed();
  }

  #begin(core: ConnectCoreLike, provider: string, level: PermissionLevel, again?: string): void {
    // a lapsed account asked for at its own level is that account connected again; at another level it is a new connection's ask
    const same = again !== undefined && core.getSnapshot().accounts.some((a) => a.id === again && a.provider === provider && a.level === level);
    const run = ++this.#run;
    const made = same ? core.reconnect(again) : core.connect(provider, level);
    this.#changed();
    const ended = (outcome: ConnectOutcome): void => {
      // one already under way (another screen began it): its own end is the one to say
      if (outcome.kind === "failed" && outcome.code === "busy") return;
      // ended by another connection that began after it: that one's words are the news, never "nothing was connected" over it
      if (outcome.kind === "cancelled" && run !== this.#run) return;
      const end: ConnectorEnd = outcome.kind === "connected" ? { ...outcome, asked: level } : outcome;
      this.#ended = { provider, end };
      this.#endedListed = false;
      const listed = this.#providersOf(core.getSnapshot()).find((p) => p.id === provider) ?? catalogueProvider(provider);
      const name = listed?.name ?? provider;
      this.#say(tellEnd(name, end, lookOf(provider, name).company, listed?.levels, listed?.namesComposio === true));
      this.#changed();
    };
    // a core that threw is one that couldn't connect: said, never left unsaid
    void made.then(ended, () => ended({ kind: "failed", code: "unavailable" }));
  }

  cancel(): void {
    const held = this.#held;
    if (held !== undefined) {
      // not begun yet (a phone's sheet is still going down): nothing to end but the wait
      clearTimeout(held.timer);
      this.#held = undefined;
      this.#changed();
      return;
    }
    this.#core?.cancel();
  }

  disconnect(account: string): void {
    const core = this.#core;
    const known = this.getState().accounts.find((a) => a.id === account);
    // a browser's listed account is removed on a phone or the desktop app, never from here
    if (core === undefined || known === undefined || known.held === true || this.#removals[account] === "removing") return;
    this.#removals = { ...this.#removals, [account]: "removing" };
    // how the last connection ended stays on its provider's row; only the last thing told gives way
    this.#told = undefined;
    this.#toldOf = undefined;
    this.#changed();
    const ended = (end: RemovalEnd): void => {
      const { [account]: _done, ...rest } = this.#removals;
      if (end === "removed") {
        this.#removals = rest;
        this.#gone = new Set([...this.#gone, account]);
      } else {
        this.#removals = { ...rest, [account]: end };
      }
      // read again after a removal, and after an answer that never came: if that one landed, the list will show it
      if (end !== "failed") void core.refresh().catch(() => {});
      this.#say(tellRemoval(known.providerName, end), end === "removed" ? undefined : account);
      this.#changed();
    };
    void core
      .disconnect(account)
      .then((outcome) => this.#removalEnd(core, account, outcome))
      .then(ended, () => ended("unsure"));
  }

  /**
   * How a disconnect ended. `disconnected` is your Sylo's word that the record is deleted. `not_found` is its word that it has no such
   * connection, which is also what a Sylo that couldn't read the person's records answers: the account is gone only if those records, read
   * again, no longer list it. `unavailable` is an answer that never came, a request that couldn't be sent, or a removal your Sylo couldn't
   * finish: whether the account is still connected isn't known.
   */
  async #removalEnd(core: ConnectCoreLike, account: string, outcome: DisconnectOutcome): Promise<RemovalEnd> {
    if (outcome.kind === "disconnected") return "removed";
    if (outcome.code === "unavailable") return "unsure";
    if (outcome.code !== "not_found") return "failed";
    await core.refresh();
    const read = core.getSnapshot();
    if (read.status !== "ready") return "unsure";
    return read.accounts.some((a) => a.id === account) ? "failed" : "removed";
  }

  refresh(): Promise<void> {
    return this.#core?.refresh() ?? Promise.resolve();
  }

  async setPermissions(account: string, allow: readonly PermissionLevel[], words: PermissionsAskWords): Promise<PermissionsEnd> {
    const change = this.#core?.setPermissions;
    if (change === undefined) return { kind: "failed", code: "unavailable" };
    try {
      const outcome = await change.call(this.#core, account, allow, words);
      return outcome.kind === "changed" ? { kind: "changed" } : outcome;
    } catch {
      return { kind: "failed", code: "unavailable" };
    }
  }

  async setPreapproval(account: string, pick: PreapprovalPick, prompt: string): Promise<PreapprovalEnd> {
    const set = this.#core?.setPreapproval;
    if (set === undefined) return { kind: "failed", code: "unavailable" };
    try {
      return await set.call(this.#core, account, pick, prompt);
    } catch {
      return { kind: "failed", code: "unavailable" };
    }
  }

  async dismissPreapproval(account: string): Promise<PreapprovalEnd> {
    const dismiss = this.#core?.dismissPreapproval;
    if (dismiss === undefined) return { kind: "failed", code: "unavailable" };
    try {
      return await dismiss.call(this.#core, account);
    } catch {
      return { kind: "failed", code: "unavailable" };
    }
  }

  /** Tells what just ended, and keeps its words for the page's live line. `about`: the account they are about, when they last only as long as it does. */
  #say(telling: Telling, about?: string): void {
    this.#told = telling.words;
    this.#toldOf = about;
    this.#tell(telling);
  }

  /** Something new begins: how the last connection ended, and the last thing told, are no longer the news. */
  #forget(): void {
    this.#ended = undefined;
    this.#endedListed = false;
    this.#told = undefined;
    this.#toldOf = undefined;
  }

  /** A browser's connection that is finishing (the person back from the provider's page) is slow once it has taken `SLOW_MS`: the screen then says where it may be waiting. */
  #watchSlow(): void {
    const snapshot = this.#core?.getSnapshot();
    if (snapshot?.companion !== true || snapshot.attempt?.phase !== "connecting") {
      clearTimeout(this.#slowTimer);
      this.#slowTimer = undefined;
      this.#slow = false;
      return;
    }
    if (this.#slowTimer === undefined && !this.#slow) {
      this.#slowTimer = setTimeout(() => {
        this.#slowTimer = undefined;
        this.#slow = true;
        this.#changed();
      }, SLOW_MS);
    }
  }

  readonly #changed = (): void => {
    this.#watchSlow();
    this.#state = undefined;
    for (const listener of [...this.#listeners]) listener();
  };

  /** What your Sylo offers once it has said, else this build's own table. */
  #providersOf(snapshot: ConnectSnapshot | undefined): readonly ConnectorProvider[] {
    const providers = snapshot?.offered === undefined ? this.#providers : offeredProviders(snapshot.offered);
    return snapshot?.companion === true ? readableOnly(providers) : providers;
  }

  #read(snapshot: ConnectSnapshot | undefined): ConnectorsState {
    if (snapshot === undefined) {
      return { status: "off", providers: this.#providers, accounts: [], attempt: undefined, ended: undefined, removals: NO_REMOVALS };
    }
    const accounts = snapshot.accounts.filter((a) => !this.#gone.has(a.id));
    const listed = (id: string) => accounts.some((a) => a.id === id);
    // a connection made here is news until its account has been listed and then went: "Connected." beside nothing would be untrue
    const made = this.#ended?.end.kind === "connected" ? this.#ended.end.connection : undefined;
    if (made !== undefined && listed(made)) this.#endedListed = true;
    else if (made !== undefined && this.#endedListed) {
      this.#ended = undefined;
      this.#endedListed = false;
    }
    // a failed disconnect is said on its row only while the row is there, and on the live line only as long
    const removals = Object.fromEntries(Object.entries(this.#removals).filter(([id]) => listed(id)));
    const told = this.#toldOf !== undefined && !listed(this.#toldOf) ? undefined : this.#told;
    // one held back for a sheet to go down is under way already, as far as anyone looking can tell
    const attempt = snapshot.attempt ?? (this.#held ? ({ provider: this.#held.provider, phase: "preparing" } as const) : undefined);
    const preapprovals: Record<string, ConnectorPreapproval> = {};
    for (const item of snapshot.preapprovals ?? []) {
      preapprovals[item.connection] = { exp: item.exp, ceiling: item.ceiling, perDay: item.perDay, used: item.used, period: item.period };
    }
    return {
      status: snapshot.status,
      providers: this.#providersOf(snapshot),
      accounts,
      attempt,
      ended: this.#ended,
      removals,
      told,
      preapprovals,
      ...(snapshot.catalogue === undefined || !RELEASE.settings.catalogueConnect ? {} : { catalogue: snapshot.catalogue }),
      ...(snapshot.companion === true ? { companion: true as const } : {}),
      ...(this.#slow ? { slow: true as const } : {}),
    };
  }
}
