// Connecting the person's accounts from this device (connectors spec, rules 13 and 16; client protocol, rules 105 to 110): the `connectors`
// epoch made sure of, a sub-intent and `connect_account` sent, the consent URL checked against this build before it opens, the provider's page
// shown, and the result taken. It also keeps the person's connections as their records say, for the screens to show. No screen of its own: the
// hooks in use-connect.ts hand all of it to whichever screen connects accounts.
import { connectorFor } from "@sylo/connectors/providers";
import type { PermissionsResultFrame } from "@sylo/protocol/client/connector-permissions";
import type { AccountConsentFrame, CatalogueOffer, ListedConnector } from "@sylo/protocol/client/frames";
import type { PreapprovalItem, PreapprovalResultFrame } from "@sylo/protocol/client/preapproval";
import type { AccountReturn } from "@sylo/protocol/client/session";
import type { PermissionLevel, RecordBackend } from "@sylo/protocol/connectors/record";
import type { AccountEvent } from "../chat/store.ts";
import type { ConnectDevice, ConnectionView, PermissionsSigned } from "./accounts.ts";
import { consentProblem } from "./consent.ts";

/** How connecting an account ended, as the screen tells it. A failure's `code` is the connectors spec's, or the app's own. */
export type ConnectOutcome =
  | { readonly kind: "connected"; readonly connection: string; readonly level: PermissionLevel }
  /** The person said no on the provider's page. */
  | { readonly kind: "declined" }
  /** No answer came before the flow lapsed, or before the patience for the provider's page ran out. */
  | { readonly kind: "expired" }
  /** The person closed the provider's page before it answered, pressed Cancel, or began another connection. */
  | { readonly kind: "cancelled" }
  | { readonly kind: "failed"; readonly code: string };

export type DisconnectOutcome = { readonly kind: "disconnected" } | { readonly kind: "failed"; readonly code: string };

/**
 * How a change of a connection's permissions ended (client protocol, rule 798): the classes on now and their version, or a code, the
 * connectors spec's (`grant_lacks`: the account is connected again at that level first) or the device's own (`cancelled`, `not_signed`).
 */
export type PermissionsOutcome =
  | { readonly kind: "changed"; readonly allow: readonly PermissionLevel[]; readonly version: number }
  | { readonly kind: "failed"; readonly code: string };

/** The words a raise is asked and signed with: the prompt of the device's check, and each class's own words. */
export interface PermissionsWords {
  readonly prompt: string;
  readonly label: (cls: PermissionLevel) => string;
}

/** How setting or dismissing a pre-approval ended (client protocol, rule 805): done, or a code, your Sylo's or the device's own. */
export type PreapprovalOutcome = { readonly kind: "done" } | { readonly kind: "failed"; readonly code: string };

/** What the person picked for a pre-approval: how many days it lasts before a renewal, and how many actions a day it covers. */
export interface PreapprovalChoice {
  readonly days: number;
  readonly perDay: number;
}

/** Getting ready (the epoch, your Sylo's consent URL), on the provider's page, or the person back and your Sylo finishing the connection. */
export type ConnectPhase = "preparing" | "consent" | "connecting";

export interface ConnectAttempt {
  readonly provider: string;
  readonly phase: ConnectPhase;
  /** On the provider's page for the quiet time with nothing back: the person may have closed it, so the screen says Cancel or connect again. */
  readonly quiet?: true;
}

export interface ConnectSnapshot {
  /** The connection being made from this device, if one is. */
  readonly attempt: ConnectAttempt | undefined;
  readonly accounts: readonly ConnectionView[];
  /** `loading` until the first read, `unavailable` while the last read failed. */
  readonly status: "loading" | "ready" | "unavailable";
  /**
   * The connectors new connections can be made with here, as your Sylo says (client protocol, rule 783), in its order, each one this build
   * lists: undefined while your Sylo hasn't said (an older one never does), when the screen falls back to this build's own table.
   */
  readonly offered?: readonly OfferedConnector[] | undefined;
  /** What of the Composio catalogue connects here, as your Sylo says: absent where none does. */
  readonly catalogue?: CatalogueOffer | undefined;
  /** The pre-approvals your Sylo holds now, one a connection, as its latest `preapprovals` said (rule 805). */
  readonly preapprovals: readonly PreapprovalItem[];
  /** This is a browser's login (client protocol, rule 1039): it connects through your Sylo, and lists connections without their addresses or levels. */
  readonly companion?: true;
}

/** A connector the person can connect an account with here, and what the screen tells them before they do. */
export interface OfferedConnector {
  readonly id: string;
  /** What the apps call it, from this build's table. */
  readonly name: string;
  /** Where new connections go through: our own client, or Composio. */
  readonly backend: RecordBackend;
  /** The levels that can be asked for, lowest first. */
  readonly levels: readonly PermissionLevel[];
  /** Composio's own OAuth app: the provider's consent screen names Composio, which the app says before it opens (rule 784). */
  readonly namesComposio: boolean;
  /** Its connections want connecting again through another backend: never yet, as every connector's `move` is `off`. */
  readonly moving: boolean;
}

/** What the core needs of the chat's connection: the frames of connected accounts, and hearing about them. */
export interface ConnectChat {
  readonly takesAccounts: boolean;
  /** What each connector offers here, as the latest sync said: undefined until a Sylo of minor 74 or more says. */
  readonly connectors?: readonly ListedConnector[] | undefined;
  /** What of the Composio catalogue connects here, as the latest sync said (client protocol, rule 1143). */
  readonly catalogue?: CatalogueOffer | undefined;
  connectAccount(connectId: string, provider: string, level: PermissionLevel, returnTo: AccountReturn): void;
  /** Stops a connection that was started (client protocol, rule 1042); absent on a chat that cannot, where the flow lapses on its own. */
  cancelConnect?(connectId: string): void;
  disconnectAccount(connectId: string, connection: string): void;
  /** Whether your Sylo takes a change of permissions (minor 79 or more); absent on a chat that never does. */
  readonly takesPermissions?: boolean;
  changePermissions?(
    requestId: string,
    connection: string,
    allow: readonly PermissionLevel[],
    from: number,
    signed?: { readonly action: string; readonly approval: string },
  ): void;
  /** Whether your Sylo takes pre-approvals (minor 80 or more); absent on a chat that never does. */
  readonly takesPreapprovals?: boolean;
  setPreapproval?(requestId: string, connection: string, preapproval: string): void;
  renewPreapproval?(requestId: string, connection: string, renewal: string): void;
  dismissPreapproval?(requestId: string, connection: string): void;
  onAccounts(listener: (event: AccountEvent) => void): () => void;
}

/**
 * Where the provider's page shows: a window opened in the person's tap on the web, the system's sign-in sheet on phones, and the person's own
 * browser in the desktop app (which opens no window of its own).
 */
export interface ConsentBrowser {
  /** Readies a page at once, inside the person's tap: browsers open a window only from one. */
  begin(): ConsentTab;
}

export interface ConsentTab {
  /**
   * Shows `url`, and settles once the person is back: `returned` through the return address, `closed` when they closed the page first, `unopened`
   * when there was no browser to show it in (the system would not open one). Only a page that can really tell says `closed` (the phones' sign-in
   * sheet does). A browser that can't tell when the person is back, or whether the page was closed (the web, the desktop's own browser), never
   * settles once it opened: the result, the patience and Cancel end the wait then. `returnScheme` is the scheme the native return comes back
   * in when it is not the app's own, which only the phones' sheet reads. A Sylo from before builds named their scheme returns in the app's, which
   * the sheet then does not see: the result ends the wait all the same.
   */
  show(url: string, returnScheme?: string): Promise<"returned" | "closed" | "unopened">;
  /** Closes the page, shown or not. */
  close(): void;
}

export interface ConnectCoreOptions {
  readonly chat: ConnectChat;
  readonly device: ConnectDevice;
  readonly browser: ConsentBrowser;
  /** The edge's callback, from this build (endpoints' `connectCallback`). */
  readonly callback: string;
  /** Where the browser comes back to: `web` in the browser, `native` on phones. */
  readonly returnTo: AccountReturn;
  /** This build's own URL scheme where it is not the app's (`namedScheme`), which its `hello` names: the scheme the native return comes back in. */
  readonly scheme?: string | undefined;
  /** A fresh random id: a request's `connectId`. */
  readonly newId: () => string;
  /** This is a browser's login, which connects through your Sylo's keys and holds none of its own. */
  readonly companion?: boolean;
  readonly now?: () => number;
  /** How long to wait for your Sylo's consent URL. */
  readonly consentWaitMs?: number;
  /** How long, once the person closed the page, a result may still come before it counts as cancelled. */
  readonly graceMs?: number;
  /** How long the provider's page may stay open with nothing coming back before the attempt ends `expired` (well under the flow's own lifetime). */
  readonly consentPatienceMs?: number;
  /** How long the provider's page may stay open with nothing back before the attempt is marked `quiet` (about a minute). */
  readonly quietMs?: number;
}

const CONSENT_WAIT_MS = 30_000;
const GRACE_MS = 10_000;
/** The provider's page may be open this long with nothing back: the edge's flow itself lives 10 minutes (connectors' FLOW_MS). */
const CONSENT_PATIENCE_MS = 5 * 60_000;
/** Nothing back this long after the provider's page opened: the person may have closed it. */
const QUIET_MS = 60_000;
const DISCONNECT_WAIT_MS = 30_000;
const PERMISSIONS_WAIT_MS = 30_000;
const PREAPPROVAL_WAIT_MS = 30_000;
/** The least time between two renewals of one pre-approval from this device (client protocol, rule 803). */
const RENEW_EVERY_MS = 60 * 60_000;

type Waited<T extends AccountEvent["kind"]> = Extract<AccountEvent, { readonly kind: T }>;

interface Hearing<E> {
  wait(ms: number): Promise<E | undefined>;
  stop(): void;
}

/** One connection under way from this device: what ends it early (Cancel, or another connection) and what that has to let go of. */
interface Ticket {
  readonly provider: string;
  readonly tab: ConsentTab;
  cancelled: boolean;
  closed: boolean;
  /** The request's id once it is sent: what a cancel tells your Sylo to stop (rule 1042). */
  connectId?: string;
  /** What listens for this attempt's events, to stop when it is over. */
  readonly stops: Set<() => void>;
  /** Settles with `cancelled` once the attempt is abandoned. */
  readonly signal: Promise<ConnectOutcome>;
  readonly abandon: () => void;
}

export class ConnectCore {
  readonly #options: ConnectCoreOptions;
  readonly #listeners = new Set<() => void>();
  readonly #stopHearing: () => void;
  #snapshot: ConnectSnapshot;
  #reading: Promise<void> | undefined;
  /** The connection under way from this device, if any: one at a time, and only its first part (`preparing`) holds the next one back. */
  #ticket: Ticket | undefined;
  /** The connections as the device last read them, before the names `connectors` gives are put on those this build can't name. */
  #read: readonly ConnectionView[] = [];
  /** Each connector as the latest `connectors` listed it: its name for a connection whose connector this build lacks. */
  #listed: readonly ListedConnector[] | undefined;
  /** When this device last sent a renewal of each pre-approval, by its id: memory only, so a restart of the app renews once more. */
  readonly #renewed = new Map<string, number>();

  constructor(options: ConnectCoreOptions) {
    this.#options = options;
    this.#listed = options.chat.connectors;
    this.#snapshot = {
      attempt: undefined,
      accounts: [],
      status: "loading",
      offered: offeredOf(options.chat.connectors),
      catalogue: options.chat.catalogue,
      preapprovals: [],
      ...(options.companion === true ? { companion: true as const } : {}),
    };
    // A result from any device can change the list: one this device connected, another's, or a removal.
    this.#stopHearing = options.chat.onAccounts((event) => {
      const changed = event.kind === "permissions_result" && event.result.outcome === "changed";
      if (changed || (event.kind === "account_result" && (event.result.outcome === "connected" || event.result.outcome === "disconnected"))) {
        void this.refresh();
      } else if (event.kind === "connections_held") {
        void this.refresh();
      } else if (event.kind === "connectors") {
        this.#listed = event.connectors;
        this.#set({ offered: offeredOf(event.connectors), catalogue: event.catalogue, accounts: serverNamed(this.#read, event.connectors) });
      } else if (event.kind === "preapprovals") {
        this.#set({ preapprovals: event.items });
        void this.#renew(event.items);
      }
    });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): ConnectSnapshot => this.#snapshot;

  /** Reads the person's connections again; one read at a time. */
  refresh(): Promise<void> {
    this.#reading ??= this.#options.device
      .list()
      .then(
        (accounts) => {
          this.#read = accounts;
          this.#set({ accounts: serverNamed(accounts, this.#listed), status: "ready" });
        },
        () => this.#set({ status: "unavailable" }),
      )
      .finally(() => {
        this.#reading = undefined;
      });
    return this.#reading;
  }

  /**
   * Connects an account of `provider` at `level`. Call it straight from the person's tap: the page the provider's consent shows in is readied
   * before anything waits. A connection that waits on the provider's page, or on the person's return, never holds another back: the new one
   * ends it `cancelled` and goes ahead. Only one still getting ready (before your Sylo has sent the provider's address) holds the next one, `busy`.
   */
  async connect(provider: string, level: PermissionLevel): Promise<ConnectOutcome> {
    const waiting = this.#ticket;
    if (waiting !== undefined) {
      if (this.#snapshot.attempt?.phase === "preparing") {
        return { kind: "failed", code: "busy" };
      }
      this.#abandon(waiting);
    }
    const tab = this.#options.browser.begin();
    const ticket = this.#open(provider, tab);
    this.#set({ attempt: { provider, phase: "preparing" } });
    try {
      return await Promise.race([this.#connect(ticket, provider, level), ticket.signal]);
    } catch {
      return ticket.cancelled ? { kind: "cancelled" } : { kind: "failed", code: "unavailable" };
    } finally {
      this.#closeTab(ticket);
      if (this.#ticket === ticket) {
        this.#ticket = undefined;
        this.#set({ attempt: undefined });
      }
    }
  }

  /** Ends the connection under way, if any, as `cancelled`: its page is closed, and nothing waits for it any more. A result that still comes is taken as ever. */
  cancel(): void {
    const ticket = this.#ticket;
    if (ticket !== undefined) {
      this.#abandon(ticket);
    }
  }

  #open(provider: string, tab: ConsentTab): Ticket {
    let wake: (outcome: ConnectOutcome) => void = () => {};
    const signal = new Promise<ConnectOutcome>((resolve) => {
      wake = resolve;
    });
    const ticket: Ticket = {
      provider,
      tab,
      cancelled: false,
      closed: false,
      stops: new Set(),
      signal,
      abandon: () => wake({ kind: "cancelled" }),
    };
    this.#ticket = ticket;
    return ticket;
  }

  #abandon(ticket: Ticket): void {
    if (ticket.cancelled) {
      return;
    }
    ticket.cancelled = true;
    this.#stopFlow(ticket);
    ticket.abandon();
    for (const stop of [...ticket.stops]) {
      stop();
    }
    this.#closeTab(ticket);
    if (this.#ticket === ticket) {
      this.#ticket = undefined;
      this.#set({ attempt: undefined });
    }
  }

  /** Tells your Sylo the person has stopped this attempt (rule 1042), so finishing at the provider afterwards connects nothing; once the request has been sent. */
  #stopFlow(ticket: Ticket): void {
    if (ticket.connectId !== undefined) {
      this.#options.chat.cancelConnect?.(ticket.connectId);
    }
  }

  /** The attempt's page closed, once: a later attempt's own sheet must not be dismissed by an earlier one's end. */
  #closeTab(ticket: Ticket): void {
    if (!ticket.closed) {
      ticket.closed = true;
      ticket.tab.close();
    }
  }

  /** The provider's page has been waited on for the quiet time: the attempt says so, unless it has ended or moved on (the person is back). */
  #quiet(ticket: Ticket): void {
    const attempt = this.#snapshot.attempt;
    if (this.#ticket === ticket && !ticket.cancelled && attempt?.phase === "consent") {
      this.#set({ attempt: { provider: ticket.provider, phase: "consent", quiet: true } });
    }
  }

  /** Moves the attempt to `phase`, unless it has been abandoned or replaced: then the screens are another attempt's. */
  #phase(ticket: Ticket, phase: ConnectPhase): void {
    if (this.#ticket === ticket) {
      this.#set({ attempt: { provider: ticket.provider, phase } });
    }
  }

  async #connect(ticket: Ticket, provider: string, level: PermissionLevel): Promise<ConnectOutcome> {
    const { chat } = this.#options;
    if (!chat.takesAccounts) {
      return { kind: "failed", code: "unavailable" };
    }
    if (!(await this.#options.device.ensureEpoch())) {
      return { kind: "failed", code: "no_current_epoch" };
    }
    if (ticket.cancelled) {
      return { kind: "cancelled" };
    }
    const connectId = this.#options.newId();
    ticket.connectId = connectId;
    const result = this.#hear(connectId, ["account_result"]);
    const consent = this.#hear(connectId, ["account_consent", "account_result", "account_not_sent"]);
    ticket.stops.add(result.stop);
    ticket.stops.add(consent.stop);
    try {
      chat.connectAccount(connectId, provider, level, this.#options.returnTo);
      const first = await consent.wait(this.#options.consentWaitMs ?? CONSENT_WAIT_MS);
      if (ticket.cancelled) {
        return { kind: "cancelled" };
      }
      if (first?.kind !== "account_consent") {
        return first?.kind === "account_result" ? outcomeOf(first) : { kind: "failed", code: "unavailable" };
      }
      // Opened only once this build's own check passes, whatever your Sylo sent (rule 16).
      const problem = consentProblem(provider, first.consent.url, this.#options.callback);
      return problem === undefined ? await this.#consent(ticket, first.consent, result) : { kind: "failed", code: problem };
    } finally {
      consent.stop();
      result.stop();
      ticket.stops.delete(consent.stop);
      ticket.stops.delete(result.stop);
    }
  }

  /**
   * The provider's page, shown until the person is back or your Sylo's result comes; then the result, or how long to wait for one. With nothing
   * coming back for the patience (`consentPatienceMs`) the attempt ends `expired`, and where no browser could be opened at all, `browser_unopened`
   * at once: neither leaves the screens waiting on a page nobody is on.
   */
  async #consent(ticket: Ticket, consent: AccountConsentFrame, result: Hearing<Waited<"account_result">>): Promise<ConnectOutcome> {
    this.#phase(ticket, "consent");
    const lapse = Math.max(0, consent.expires - this.#now()) + (this.#options.graceMs ?? GRACE_MS);
    const patience = Math.min(lapse, this.#options.consentPatienceMs ?? CONSENT_PATIENCE_MS);
    const quiet = setTimeout(() => this.#quiet(ticket), this.#options.quietMs ?? QUIET_MS);
    const ended = await Promise.race([
      result.wait(patience).then((event) => ({ event })),
      ticket.tab.show(consent.url, this.#options.returnTo === "native" ? this.#options.scheme : undefined).then((browser) => ({ browser })),
    ]).finally(() => clearTimeout(quiet));
    if (ticket.cancelled) {
      return { kind: "cancelled" };
    }
    if ("event" in ended) {
      if (ended.event === undefined) {
        // the patience is out: the flow would live on at the edge and could still finish later, so it is stopped now
        this.#stopFlow(ticket);
        return { kind: "expired" };
      }
      return outcomeOf(ended.event);
    }
    if (ended.browser === "unopened") {
      return { kind: "failed", code: "browser_unopened" };
    }
    this.#phase(ticket, "connecting");
    // Back through the return address, your Sylo is finishing; closed first, a result may still be on its way.
    const late = await result.wait(ended.browser === "returned" ? lapse : (this.#options.graceMs ?? GRACE_MS));
    if (ticket.cancelled) {
      return { kind: "cancelled" };
    }
    if (late === undefined) {
      // The person closed the page and nothing came: that is a cancel, and the flow ends with it. Back and nothing finished before the lapse: stopped too.
      this.#stopFlow(ticket);
      return ended.browser === "returned" ? { kind: "expired" } : { kind: "cancelled" };
    }
    return outcomeOf(late);
  }

  /**
   * Connects again the account of connection `connection`, at its level (connectors spec, rules 20 and 77): the way back for a lapsed one. The
   * same account comes back under the same id; another account the person picks on the provider's page is a connection of its own.
   */
  reconnect(connection: string): Promise<ConnectOutcome> {
    const view = this.#snapshot.accounts.find((account) => account.id === connection);
    return view === undefined ? Promise.resolve({ kind: "failed", code: "not_found" }) : this.connect(view.provider, view.level);
  }

  /** Removes the connection `connection` (rule 108): its grant revoked at the provider where it takes that, and its record deleted. */
  async disconnect(connection: string): Promise<DisconnectOutcome> {
    if (!this.#options.chat.takesAccounts) {
      return { kind: "failed", code: "unavailable" };
    }
    const connectId = this.#options.newId();
    const ended = this.#hear(connectId, ["account_result", "account_not_sent"]);
    this.#options.chat.disconnectAccount(connectId, connection);
    const event = await ended.wait(DISCONNECT_WAIT_MS);
    ended.stop();
    if (event?.kind === "account_result" && event.result.outcome === "disconnected") {
      return { kind: "disconnected" };
    }
    return { kind: "failed", code: event?.kind === "account_result" ? (event.result.code ?? event.result.outcome) : "unavailable" };
  }

  /**
   * Sets the classes your Sylo may use through the connection `connection` to `allow` (client protocol, rule 797). Turning classes off is
   * sent at once; turning one on is signed first with this device's presence key, its check showing `words.prompt`. One read again after.
   */
  async setPermissions(connection: string, allow: readonly PermissionLevel[], words: PermissionsWords): Promise<PermissionsOutcome> {
    const { chat } = this.#options;
    const view = this.#snapshot.accounts.find((account) => account.id === connection);
    if (view === undefined) {
      return { kind: "failed", code: "not_found" };
    }
    if (chat.takesPermissions !== true || chat.changePermissions === undefined) {
      return { kind: "failed", code: "unavailable" };
    }
    const requestId = this.#options.newId();
    const signed = await this.#signRaise(view, requestId, allow, words);
    if (signed !== undefined && !signed.ok) {
      return { kind: "failed", code: signed.reason };
    }
    const ended = this.#hear(requestId, ["permissions_result", "permissions_not_sent"]);
    let event: Waited<"permissions_result" | "permissions_not_sent"> | undefined;
    try {
      // Only the two members the frame carries: the signing result's own `ok` is not one of them.
      const raise = signed === undefined ? undefined : { action: signed.action, approval: signed.approval };
      chat.changePermissions(requestId, connection, allow, view.permissionsVersion ?? 0, raise);
      event = await ended.wait(PERMISSIONS_WAIT_MS);
    } finally {
      ended.stop();
    }
    const outcome = event?.kind === "permissions_result" ? permissionsOutcomeOf(event.result) : ({ kind: "failed", code: "unavailable" } as const);
    // made, or refused as made from a version that is gone: either way the record is read again
    if (outcome.kind === "changed" || outcome.code === "stale") {
      await this.refresh();
    }
    return outcome;
  }

  /**
   * Sets the pre-approval of the connection `connection` (client protocol, rule 801): signed with this device's presence key, its check
   * showing `prompt`, naming the permissions version this device read, for the days and the cap a day the person picked.
   */
  async setPreapproval(connection: string, choice: PreapprovalChoice, prompt: string): Promise<PreapprovalOutcome> {
    const { chat, device } = this.#options;
    const view = this.#snapshot.accounts.find((account) => account.id === connection);
    if (view === undefined) {
      return { kind: "failed", code: "not_found" };
    }
    if (chat.takesPreapprovals !== true || chat.setPreapproval === undefined || device.signPreapproval === undefined) {
      return { kind: "failed", code: "unavailable" };
    }
    const signed = await device.signPreapproval({ connection, perms: view.permissionsVersion ?? 0, ...choice, prompt });
    if (!signed.ok) {
      return { kind: "failed", code: signed.reason };
    }
    const requestId = this.#options.newId();
    const ended = this.#hear(requestId, ["preapproval_result", "preapproval_not_sent"]);
    chat.setPreapproval(requestId, connection, signed.preapproval);
    return this.#ended(ended, "set");
  }

  /** Dismisses the pre-approval of `connection` (rule 804): nothing is signed, and it ends at once. */
  async dismissPreapproval(connection: string): Promise<PreapprovalOutcome> {
    const { chat } = this.#options;
    if (chat.takesPreapprovals !== true || chat.dismissPreapproval === undefined) {
      return { kind: "failed", code: "unavailable" };
    }
    const requestId = this.#options.newId();
    const ended = this.#hear(requestId, ["preapproval_result", "preapproval_not_sent"]);
    chat.dismissPreapproval(requestId, connection);
    return this.#ended(ended, "dismissed");
  }

  async #ended(ended: Hearing<Waited<"preapproval_result" | "preapproval_not_sent">>, wanted: PreapprovalResultFrame["outcome"]): Promise<PreapprovalOutcome> {
    const event = await ended.wait(PREAPPROVAL_WAIT_MS);
    ended.stop();
    if (event?.kind === "preapproval_result") {
      return event.result.outcome === wanted ? { kind: "done" } : { kind: "failed", code: event.result.code ?? "unavailable" };
    }
    return { kind: "failed", code: "unavailable" };
  }

  /**
   * Renews each pre-approval your Sylo holds while its window holds and its ceiling is ahead (rule 803): silently, with the background key,
   * at most once an hour each, and only when the renewal would end later than the window in force.
   */
  async #renew(items: readonly PreapprovalItem[]): Promise<void> {
    const { chat, device } = this.#options;
    if (chat.takesPreapprovals !== true || chat.renewPreapproval === undefined || device.signPreapprovalRenewal === undefined) {
      return;
    }
    const now = this.#now();
    for (const item of items) {
      const last = this.#renewed.get(item.id);
      const later = Math.min(now + item.period, item.ceiling) > item.exp;
      if (item.exp <= now || item.ceiling <= now || !later || (last !== undefined && now - last < RENEW_EVERY_MS)) {
        continue;
      }
      this.#renewed.set(item.id, now);
      const signed = await device.signPreapprovalRenewal({ parent: item.id, period: item.period, ceiling: item.ceiling });
      if (signed.ok) {
        chat.renewPreapproval(this.#options.newId(), item.connection, signed.renewal);
      }
    }
  }

  /** A raise signed by this device (rule 90), or undefined when the change turns nothing on and needs no signature. */
  async #signRaise(
    view: ConnectionView,
    requestId: string,
    allow: readonly PermissionLevel[],
    words: PermissionsWords,
  ): Promise<PermissionsSigned | undefined> {
    if (allow.every((cls) => (view.allow ?? []).includes(cls))) {
      return undefined;
    }
    const sign = this.#options.device.signPermissions;
    if (sign === undefined) {
      return { ok: false, reason: "not_signed" };
    }
    const from = view.permissionsVersion ?? 0;
    return sign({ connector: view.provider, connection: view.id, requestId, offered: view.offered ?? [], wanted: allow, from, ...words });
  }

  /** Stops hearing the chat: the core is done with. */
  dispose(): void {
    this.#stopHearing();
  }

  /** Hears, from now on, the first event of one of `kinds` for `connectId`: `wait` gives it, or undefined once `ms` pass without it. */
  #hear<K extends AccountEvent["kind"]>(connectId: string, kinds: readonly K[]): Hearing<Waited<K>> {
    let heard: Waited<K> | undefined;
    const waiting = new Set<(event: Waited<K> | undefined) => void>();
    const unsubscribe = this.#options.chat.onAccounts((event) => {
      if (heard === undefined && (kinds as readonly string[]).includes(event.kind) && connectIdOf(event) === connectId) {
        heard = event as Waited<K>;
        for (const settle of [...waiting]) {
          settle(heard);
        }
      }
    });
    // Stopped, it hears no more, and whatever still waits settles at once.
    const stop = (): void => {
      unsubscribe();
      for (const settle of [...waiting]) {
        settle(undefined);
      }
    };
    const wait = (ms: number): Promise<Waited<K> | undefined> =>
      heard !== undefined
        ? Promise.resolve(heard)
        : new Promise((resolve) => {
            const settle = (event: Waited<K> | undefined): void => {
              clearTimeout(timer);
              waiting.delete(settle);
              resolve(event);
            };
            const timer = setTimeout(() => settle(undefined), ms);
            waiting.add(settle);
          });
    return { wait, stop };
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  #set(change: Partial<ConnectSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...change };
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

/** What the sync's `connectors` frame offers, as the screen shows it: the offered connectors this build lists, with their names from it. */
export function offeredOf(listed: readonly ListedConnector[] | undefined): readonly OfferedConnector[] | undefined {
  return listed?.flatMap((connector) => {
    const entry = connectorFor(connector.id);
    if (entry === undefined || !connector.offered || connector.backend === undefined || connector.levels === undefined) {
      return [];
    }
    const namesComposio = connector.backend === "composio" && entry.composio?.auth === "managed";
    return [{ id: entry.id, name: entry.name, backend: connector.backend, levels: connector.levels, namesComposio, moving: connector.move !== "off" }];
  });
}

/**
 * The connections with the name `connectors` gives (capability `connector_names`, rule 784) on each one this build can't name, whose view carries its
 * connector's id as its name (`viewOf`, `heldView`): one connected from a newer device, of a connector added after this build. Without a name, the id stays.
 */
export function serverNamed(accounts: readonly ConnectionView[], listed: readonly ListedConnector[] | undefined): readonly ConnectionView[] {
  const names = new Map(listed?.flatMap((connector) => (connector.name === undefined ? [] : [[connector.id, connector.name] as const])));
  if (names.size === 0) {
    return accounts;
  }
  return accounts.map((account) => {
    const name = account.providerName === account.provider ? names.get(account.provider) : undefined;
    return name === undefined ? account : { ...account, providerName: name };
  });
}

function connectIdOf(event: AccountEvent): string | undefined {
  switch (event.kind) {
    case "account_consent":
      return event.consent.connectId;
    case "account_result":
      return event.result.connectId;
    case "account_not_sent":
      return event.connectId;
    case "permissions_result":
      return event.result.requestId;
    case "permissions_not_sent":
      return event.requestId;
    case "preapproval_result":
      return event.result.requestId;
    case "preapproval_not_sent":
      return event.requestId;
    default:
      return undefined;
  }
}

function permissionsOutcomeOf(result: PermissionsResultFrame): PermissionsOutcome {
  if (result.outcome === "changed" && result.allow !== undefined && result.version !== undefined) {
    return { kind: "changed", allow: result.allow, version: result.version };
  }
  return { kind: "failed", code: result.code ?? "unavailable" };
}

function outcomeOf(event: Waited<"account_result">): ConnectOutcome {
  const { result } = event;
  switch (result.outcome) {
    case "connected":
      return { kind: "connected", connection: result.connection ?? "", level: result.level ?? "read" };
    case "declined":
      return { kind: "declined" };
    case "expired":
      return { kind: "expired" };
    default:
      return { kind: "failed", code: result.code ?? "unavailable" };
  }
}
