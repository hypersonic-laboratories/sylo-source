/**
 * A stand-in for the connect core, for the tests and for the sample-data build's dev states: it holds a snapshot the caller sets, and
 * each connect and disconnect waits until the caller says how it went. Nothing here reaches a network or a real account.
 *
 *   const core = new FakeConnectCore({ status: "ready", accounts: [account("a", "gmail", "you@example.com")] });
 *   source.connect("gmail", "draft");  core.phase("consent");  core.endConnect({ kind: "declined" });
 *
 * `devCore(state)` is one that plays itself, for a look at each state in a browser (/settings/connectors?state=…, ./use-connectors).
 */

import { levelAllows } from "@sylo/connectors/definition";
import { allowedClasses, offeredClasses } from "@sylo/connectors/permissions";
import { connectorFor } from "@sylo/connectors/providers";
import type { PermissionLevel } from "@sylo/protocol/connectors/record";
import type { ConnectionView } from "@/core/connect/accounts";
import type {
  ConnectOutcome,
  ConnectPhase,
  ConnectSnapshot,
  DisconnectOutcome,
  OfferedConnector,
  PermissionsOutcome,
  PreapprovalChoice,
  PreapprovalOutcome,
} from "@/core/connect/connect-core";

import { named } from "../../../core/connect/numbered";
import type { ConnectCoreLike } from "./live";
import type { ConnectorsSource } from "./source";

export function account(id: string, provider: string, label: string, more: Partial<ConnectionView> = {}): ConnectionView {
  const entry = connectorFor(provider);
  const level = more.level ?? "draft";
  const offered = entry === undefined ? [] : offeredClasses(entry, more.backend ?? (entry.native === undefined ? "composio" : "native"));
  const allowed = allowedClasses(offered, level, undefined);
  const classes = { offered, allow: allowed.allow, permissionsVersion: allowed.version };
  return { id, provider, providerName: entry?.name ?? provider, label, level, lapsed: false, connectedAt: 1, ...classes, ...more };
}

export class FakeConnectCore implements ConnectCoreLike {
  readonly connects: { provider: string; level: PermissionLevel }[] = [];
  /** The connections asked to be connected again, in order (each also counted in `connects`). */
  readonly reconnects: string[] = [];
  readonly disconnects: string[] = [];
  refreshes = 0;
  /** Called on each connect and disconnect, so a dev state can play it out. */
  onConnect: ((provider: string, level: PermissionLevel) => void) | undefined;
  onDisconnect: ((connection: string) => void) | undefined;
  onRefresh: (() => Promise<void>) | undefined;
  #snapshot: ConnectSnapshot;
  readonly #listeners = new Set<() => void>();
  #endConnect: ((outcome: ConnectOutcome) => void) | undefined;
  readonly #endDisconnect = new Map<string, (outcome: DisconnectOutcome) => void>();

  constructor(snapshot: Partial<ConnectSnapshot> = {}) {
    this.#snapshot = { attempt: undefined, accounts: [], status: "loading", preapprovals: [], ...snapshot };
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): ConnectSnapshot => this.#snapshot;

  get listeners(): number {
    return this.#listeners.size;
  }

  /** What the core would show next. */
  set(change: Partial<ConnectSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...change };
    for (const listener of [...this.#listeners]) listener();
  }

  /** How many times a connection under way was cancelled (by `cancel`, or by another connection beginning). */
  cancels = 0;

  connect(provider: string, level: PermissionLevel): Promise<ConnectOutcome> {
    // as the core does: one still getting ready holds the next, one waiting on the provider's page is ended by it
    if (this.#snapshot.attempt?.phase === "preparing") return Promise.resolve({ kind: "failed", code: "busy" });
    if (this.#snapshot.attempt !== undefined) this.cancel();
    this.connects.push({ provider, level });
    this.set({ attempt: { provider, phase: "preparing" } });
    const made = new Promise<ConnectOutcome>((resolve) => {
      this.#endConnect = resolve;
    });
    this.onConnect?.(provider, level);
    return made;
  }

  /** Ends the connection under way as cancelled. */
  cancel(): void {
    if (this.#snapshot.attempt === undefined) return;
    this.cancels += 1;
    this.endConnect({ kind: "cancelled" });
  }

  /** Connects again the account of `connection` at its level, as the core does: `not_found` for one it doesn't list. */
  reconnect(connection: string): Promise<ConnectOutcome> {
    const view = this.#snapshot.accounts.find((a) => a.id === connection);
    if (view === undefined) return Promise.resolve({ kind: "failed", code: "not_found" });
    this.reconnects.push(connection);
    return this.connect(view.provider, view.level);
  }

  /** The connection under way moves on. */
  phase(phase: ConnectPhase): void {
    const attempt = this.#snapshot.attempt;
    if (attempt) this.set({ attempt: { provider: attempt.provider, phase } });
  }

  /** The connection under way has waited on the provider's page for about a minute with nothing back. */
  quiet(): void {
    const attempt = this.#snapshot.attempt;
    if (attempt?.phase === "consent") this.set({ attempt: { provider: attempt.provider, phase: "consent", quiet: true } });
  }

  /** The connection under way ends: `listed` is what the person's accounts are afterwards (a connected one is there once they're read again). */
  endConnect(outcome: ConnectOutcome, listed?: readonly ConnectionView[]): void {
    const end = this.#endConnect;
    this.#endConnect = undefined;
    this.set(listed ? { attempt: undefined, accounts: listed, status: "ready" } : { attempt: undefined });
    end?.(outcome);
  }

  disconnect(connection: string): Promise<DisconnectOutcome> {
    this.disconnects.push(connection);
    const removed = new Promise<DisconnectOutcome>((resolve) => {
      this.#endDisconnect.set(connection, resolve);
    });
    this.onDisconnect?.(connection);
    return removed;
  }

  /** A disconnect ends. */
  endDisconnect(connection: string, outcome: DisconnectOutcome): void {
    const end = this.#endDisconnect.get(connection);
    this.#endDisconnect.delete(connection);
    end?.(outcome);
  }

  refresh(): Promise<void> {
    this.refreshes += 1;
    return this.onRefresh?.() ?? Promise.resolve();
  }

  /** The changes of permissions asked for, in order; each waits until `endPermissions`, or `onPermissions` plays it out. */
  readonly permissionChanges: { connection: string; allow: readonly PermissionLevel[] }[] = [];
  onPermissions: ((connection: string, allow: readonly PermissionLevel[]) => void) | undefined;
  readonly #endPermissions = new Map<string, (outcome: PermissionsOutcome) => void>();

  setPermissions(connection: string, allow: readonly PermissionLevel[]): Promise<PermissionsOutcome> {
    this.permissionChanges.push({ connection, allow });
    const ended = new Promise<PermissionsOutcome>((resolve) => {
      this.#endPermissions.set(connection, resolve);
    });
    this.onPermissions?.(connection, allow);
    return ended;
  }

  /** A change of permissions ends; made, the account's classes are the ones asked for, at the next version. */
  endPermissions(connection: string, outcome: PermissionsOutcome): void {
    const end = this.#endPermissions.get(connection);
    this.#endPermissions.delete(connection);
    if (outcome.kind === "changed") {
      const accounts = this.#snapshot.accounts.map((a) => (a.id === connection ? { ...a, allow: outcome.allow, permissionsVersion: outcome.version } : a));
      // any change of the classes ends the account's pre-approval, as your Sylo does (connectors spec, rule 92)
      this.set({ accounts, preapprovals: this.#snapshot.preapprovals.filter((item) => item.connection !== connection) });
    }
    end?.(outcome);
  }

  /** The pre-approvals set and dismissed, in order: each set one is held for a beat, then listed. */
  readonly preapprovalChanges: { connection: string; choice?: PreapprovalChoice }[] = [];

  setPreapproval(connection: string, choice: PreapprovalChoice): Promise<PreapprovalOutcome> {
    this.preapprovalChanges.push({ connection, choice });
    return new Promise((resolve) => {
      setTimeout(() => {
        const now = Date.now();
        const period = choice.days * DAY;
        const item = {
          connection,
          id: DEV_PREAPPROVAL_ID,
          perDay: choice.perDay,
          used: 0,
          perms: 0,
          first: now,
          period,
          ceiling: now + 30 * DAY,
          exp: now + period,
        };
        this.set({ preapprovals: [...this.#snapshot.preapprovals.filter((each) => each.connection !== connection), item] });
        resolve({ kind: "done" });
      }, BEAT);
    });
  }

  dismissPreapproval(connection: string): Promise<PreapprovalOutcome> {
    this.preapprovalChanges.push({ connection });
    this.set({ preapprovals: this.#snapshot.preapprovals.filter((item) => item.connection !== connection) });
    return Promise.resolve({ kind: "done" });
  }
}

const DAY = 24 * 60 * 60_000;
const DEV_PREAPPROVAL_ID = "o0XTOfa6eTMQSKZ4ZUSzu-ZhLuZLUczVO1rR0rkFxhw";

/** The sample-data build's dev states of Settings → Connectors: each one a state the sample store can't show. */
export const DEV_STATES = [
  "loading",
  "unavailable",
  "empty",
  "one",
  "two",
  "drafts",
  "many",
  "lapsed",
  "unlisted",
  "preparing",
  "consent",
  "connecting",
  "declined",
  "expired",
  "unopened",
  "refused",
  "unchecked",
  "less",
  "removing",
  "remove-failed",
  "remove-unsure",
  "offered",
  "composio",
  "composio-lapsed",
  "catalogue",
  "catalogue-none",
  "twins",
  "preapproved",
  "made",
  "wider",
  "browser",
  "browser-empty",
  "browser-pending",
  "browser-waiting",
] as const;
export type DevState = (typeof DEV_STATES)[number];

const WORK = account("dev-work", "gmail", "yasmin@example.com", { level: "act", connectedAt: 1 });
const HOME = account("dev-home", "gmail", "y.haddad@example.com", { level: "read", connectedAt: 2 });
// A mailbox connected at draft through Composio: it saves drafts and sends nothing until its Send email switch is turned on.
const DRAFTS = account("dev-drafts", "gmail", "y.haddad@example.com", { level: "draft", connectedAt: 2, backend: "composio" });
// An app of the Composio catalogue, connected: it is in no list of the build's own
const RAMP = account("dev-ramp", "ramp-mcp", "finance@example.com", { level: "act", connectedAt: 9, backend: "composio" });
const OLD = account("dev-old", "gmail", "yasmin.old@example.com", { lapsed: true, connectedAt: 0 });
const ELSEWHERE = account("dev-else", "fastmail", "yasmin@example.invalid", { connectedAt: 3 });
const CALENDAR = account("dev-cal", "google-calendar", "yasmin@example.com", { level: "act", connectedAt: 4, backend: "composio" });
// Two tools connections of one connector carry its name alike; the apps number them in the order they were connected.
const TWIN_A = account("dev-twin-a", "github", "GitHub", { level: "act", connectedAt: 5, backend: "composio" });
const TWIN_B = account("dev-twin-b", "github", "GitHub", { level: "read", connectedAt: 6, backend: "composio" });
const NOTES = account("dev-notes", "notion", "Yasmin’s workspace", { level: "read", connectedAt: 4, backend: "composio" });
const CODE = account("dev-code", "github", "yasmin-h", { level: "act", connectedAt: 5, backend: "composio" });
const REPOS = account("dev-repos", "github", "yasmin-h", { level: "act", connectedAt: 5, backend: "composio", lapsed: true });

// Slack on Composio's shared app: the grant holds more than the level (another product's scopes, or an earlier Read and act connect of the person's own), which is said once and never refuses
const SLACK_WIDER = account("dev-slack-wider", "slack", "Acme (Ana)", { level: "read", connectedAt: 7, backend: "composio", reach: "read", wider: true });
const SLACK_AFTER_ACT = account("dev-slack-act", "slack", "Studio (Ana)", { level: "read", connectedAt: 8, backend: "composio", reach: "act" });

/** The launch set, as a Sylo that connects all of them through Composio offers it (its `connectors` frame), in its order. */
const LAUNCH = [
  "gmail",
  "google-calendar",
  "google-drive",
  "google-docs",
  "google-sheets",
  "google-tasks",
  "outlook",
  "onedrive",
  "notion",
  "dropbox",
  "todoist",
  "github",
  "slack",
];
export const DEV_OFFERED: readonly OfferedConnector[] = LAUNCH.flatMap((id) => {
  const entry = connectorFor(id);
  if (entry?.composio === undefined) return [];
  const { levels, auth } = entry.composio;
  return [{ id, name: entry.name, backend: "composio" as const, levels, namesComposio: auth === "managed", moving: false }];
});

// What a browser's login is told: the connector, its backend and whether it lapsed, and nothing else.
const HELD_MAIL = account("dev-held-mail", "gmail", "Account 1", {
  held: true,
  connectedAt: 0,
  offered: undefined,
  allow: undefined,
  permissionsVersion: undefined,
});
const HELD_MAIL_TWO = account("dev-held-mail-2", "gmail", "Account 2", {
  held: true,
  connectedAt: 1,
  offered: undefined,
  allow: undefined,
  permissionsVersion: undefined,
});
const HELD_CALENDAR = account("dev-held-cal", "google-calendar", "Account", {
  held: true,
  connectedAt: 2,
  backend: "composio",
  offered: undefined,
  allow: undefined,
  permissionsVersion: undefined,
});
const HELD_LAPSED = account("dev-held-notion", "notion", "Account", {
  held: true,
  lapsed: true,
  connectedAt: 3,
  backend: "composio",
  offered: undefined,
  allow: undefined,
  permissionsVersion: undefined,
});

const BEAT = 900;

/**
 * A core in dev state `state` that plays connects and disconnects out by itself: a connect walks its phases and ends as the state says
 * (connected unless the state names another end), a disconnect takes a beat and succeeds (or is refused in `remove-failed`, or gets no
 * answer in `remove-unsure`). `start`, when there is one, is what to do once a screen is watching: the states that show an end or a
 * disconnect under way begin it themselves.
 */
export function devCore(state: DevState): { core: FakeConnectCore; start: ((source: Pick<ConnectorsSource, "connect" | "disconnect">) => void) | undefined } {
  const accounts: Record<DevState, readonly ConnectionView[]> = {
    loading: [],
    unavailable: [WORK],
    empty: [],
    one: [WORK],
    two: [WORK, HOME],
    drafts: [WORK, DRAFTS],
    many: [WORK, HOME, CALENDAR, NOTES, CODE],
    lapsed: [OLD, HOME],
    unlisted: [WORK, ELSEWHERE],
    preparing: [],
    consent: [WORK],
    connecting: [],
    declined: [],
    expired: [WORK],
    unopened: [],
    refused: [],
    unchecked: [],
    less: [],
    removing: [WORK, HOME],
    "remove-failed": [WORK],
    "remove-unsure": [WORK],
    offered: [],
    composio: [WORK, CALENDAR],
    "composio-lapsed": [WORK, REPOS],
    catalogue: [WORK, RAMP],
    "catalogue-none": [WORK],
    twins: named([TWIN_A, TWIN_B]),
    preapproved: [WORK, HOME],
    made: [],
    wider: [SLACK_WIDER, SLACK_AFTER_ACT, HOME],
    browser: [HELD_MAIL, HELD_MAIL_TWO, HELD_CALENDAR, HELD_LAPSED],
    "browser-empty": [],
    "browser-pending": [HELD_MAIL],
    "browser-waiting": [HELD_MAIL],
  };
  const browser = state.startsWith("browser");
  const core = new FakeConnectCore({
    status: state === "loading" ? "loading" : state === "unavailable" ? "unavailable" : "ready",
    accounts: accounts[state],
    ...(state === "offered" ||
    state === "many" ||
    state === "composio" ||
    state === "composio-lapsed" ||
    state === "catalogue" ||
    state === "catalogue-none" ||
    state === "twins" ||
    state === "wider" ||
    browser
      ? { offered: DEV_OFFERED }
      : {}),
    ...(state === "catalogue" || state === "catalogue-none" ? { catalogue: { access: ["managed", "open"], off: [] } } : {}),
    ...(browser ? { companion: true as const } : {}),
    ...(state === "preapproved" ? { preapprovals: [devPreapproval(WORK.id)] } : {}),
  });
  const held =
    state === "preparing" || state === "consent" || state === "connecting"
      ? state
      : state === "browser-pending"
        ? "consent"
        : state === "browser-waiting"
          ? "connecting"
          : undefined;
  const ends: Partial<Record<DevState, ConnectOutcome>> = {
    declined: { kind: "declined" },
    expired: { kind: "expired" },
    unopened: { kind: "failed", code: "browser_unopened" },
    refused: { kind: "failed", code: "scopes_missing" },
    unchecked: { kind: "failed", code: "wrong_redirect" },
  };
  let made = 0;
  let reconnected = 0;
  core.onConnect = (provider, level) => {
    made += 1;
    const first = made === 1;
    if (first && held) {
      // held in its phase, for a still look
      if (held !== "preparing") core.phase(held);
      return;
    }
    const end = first ? ends[state] : undefined;
    if (end) {
      core.endConnect(end);
      return;
    }
    const granted: PermissionLevel = first && state === "less" ? "read" : level;
    // connected again, the lapsed account comes back under its own id
    const again = core.reconnects.length > reconnected ? core.reconnects[core.reconnects.length - 1] : undefined;
    reconnected = core.reconnects.length;
    const next = account(again ?? `dev-new-${made}`, provider, "hello@example.com", { level: granted, connectedAt: 10 + made });
    const listed = () => {
      const now = core.getSnapshot().accounts;
      return again === undefined ? [...now, next] : now.map((a) => (a.id === again ? { ...a, lapsed: false } : a));
    };
    setTimeout(() => core.phase("consent"), BEAT);
    setTimeout(() => core.phase("connecting"), BEAT * 3);
    setTimeout(() => core.endConnect({ kind: "connected", connection: next.id, level: granted }, listed()), BEAT * 4);
  };
  // a class turned on that a native grant lacks needs the provider's page again; anything else goes through after a beat
  core.onPermissions = (connection, allow) => {
    const held = core.getSnapshot().accounts.find((a) => a.id === connection);
    if (held === undefined) return;
    const raised = allow.filter((cls) => !(held.allow ?? []).includes(cls));
    const lacks = held.backend !== "composio" && raised.some((cls) => !levelAllows(held.level, cls));
    setTimeout(() => {
      core.endPermissions(
        connection,
        lacks ? { kind: "failed", code: "grant_lacks" } : { kind: "changed", allow, version: (held.permissionsVersion ?? 0) + 1 },
      );
    }, BEAT);
  };
  core.onDisconnect = (connection) => {
    if (state === "removing" && connection === WORK.id) return;
    setTimeout(() => {
      // refused by your Sylo, or never answered (the core's word for that is `unavailable`)
      if (state === "remove-failed" || state === "remove-unsure") {
        core.endDisconnect(connection, { kind: "failed", code: state === "remove-failed" ? "expired" : "unavailable" });
        return;
      }
      core.set({ accounts: core.getSnapshot().accounts.filter((a) => a.id !== connection) });
      core.endDisconnect(connection, { kind: "disconnected" });
    }, BEAT);
  };
  // a read tried again goes through after a beat
  core.onRefresh = () =>
    new Promise((resolve) => {
      setTimeout(() => {
        core.set({ status: "ready" });
        resolve();
      }, BEAT);
    });
  const begins = held !== undefined || ends[state] !== undefined || state === "less" || state === "made";
  if (begins) return { core, start: (source) => source.connect("gmail", "act") };
  if (state === "removing" || state === "remove-failed" || state === "remove-unsure") return { core, start: (source) => source.disconnect(WORK.id) };
  return { core, start: undefined };
}

/** A pre-approval of `connection` signed two days ago for 3 days, 4 of 20 sent today: the dev state `preapproved`. */
function devPreapproval(connection: string) {
  const now = Date.now();
  const first = now - 2 * DAY;
  return { connection, id: DEV_PREAPPROVAL_ID, perDay: 20, used: 4, perms: 0, first, period: 3 * DAY, ceiling: first + 30 * DAY, exp: first + 3 * DAY };
}
