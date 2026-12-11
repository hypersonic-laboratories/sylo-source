/**
 * Where the connect screens get what they show, and how they act: one small interface with two sources behind it.
 *
 *   live    the signed-in session's connect core (src/core/connect): the person's real connections, and this build's provider table
 *   sample  the sample store (./connectors), in the sample-data build and its dev states
 *
 * The screens (Settings → Connectors, the connect sheet, the question before a disconnect) read a `ConnectorsState` and call a
 * `ConnectorsSource`; they never ask which one they were handed (./use-connectors picks).
 */
import type { GrantReach, PermissionLevel, RecordBackend } from "@sylo/protocol/connectors/record";

/** What a connection lets your Sylo do, lowest first: each holds the ones before it. */
export const LEVELS: readonly PermissionLevel[] = ["read", "draft", "act"];

/** A service this build can connect an account of. */
export type ConnectorProvider = {
  id: string;
  /** What the apps call it ("Gmail"). */
  name: string;
  /** The levels it offers, lowest first. */
  levels: readonly PermissionLevel[];
  /** Whether a disconnect also asks the provider to take its permission back. One that can't keeps it until the person removes it there. */
  revokes: boolean;
  /**
   * Whether a disconnect asks the provider to take its permission back only where your Sylo asked it for more than the connection's level (Slack, whose
   * grant is one per person and app and cannot be narrowed, on an app other products share): then `revokes` is about the account's `reach`.
   */
  revokesWhenWider?: boolean;
  /** Whether it is a mailbox: the words about mail are said only of these. */
  mail: boolean;
  /** Whether it serves calendars: listed under Calendar, and while one is offered Calendar's "Coming soon" row goes. */
  calendar?: boolean;
  /** The family of providers whose grant the provider ends all at once when it is revoked (Google's calendars and mail): a disconnect asks for it back only with the last. */
  family?: string;
  /** Where new connections go through, as your Sylo offers it: our own client, or Composio. */
  backend?: RecordBackend;
  /** The provider's page names Composio (its own OAuth app), which the sheet says before it opens. */
  namesComposio?: boolean;
};

/** One connected account: how the person knows it and what it allows. Never its tokens. */
export type ConnectorAccount = {
  id: string;
  provider: string;
  /** The provider's name, or its id for one this build doesn't list. */
  providerName: string;
  /** The account's address. */
  label: string;
  level: PermissionLevel;
  /** The provider stopped taking its access: it is connected again to be used. */
  lapsed: boolean;
  connectedAt: number;
  /** Where its calls go through: a Composio connection says so on its row. */
  backend?: RecordBackend;
  /** The classes its connector offers, the ones the person allows your Sylo, and that set's version (its permissions panel). */
  offered?: readonly PermissionLevel[];
  allow?: readonly PermissionLevel[];
  permissionsVersion?: number;
  /** How wide the provider's grant may be by what your Sylo asked it for (connectors 1.32): whether a disconnect takes it back, for a provider that says `revokesWhenWider`. */
  reach?: GrantReach;
  /** The provider showed a grant wider than the account's level (connectors 1.34): said in one grey line; what the account may do is its level's. */
  wider?: boolean;
  /** A browser's account, as your Sylo tells it (no address, level or permissions): it is only listed here, and changed on a phone or the desktop app. */
  held?: true;
};

/**
 * An account's pre-approval as your Sylo holds it (client protocol, rule 805): until when the window in force runs, the latest a renewal may
 * take it, how many actions a day it covers and how many went out under it today, and the window the person picked, in milliseconds.
 */
export type ConnectorPreapproval = { exp: number; ceiling: number; perDay: number; used: number; period: number };

/** What the person picks for a pre-approval: 1, 3 or 7 days, and how many actions a day (20 unless they set another, at most 100). */
export type PreapprovalPick = { days: number; perDay: number };

/** How setting or dismissing a pre-approval ended: done, or a code (`cancelled`, `not_signed`: the device's check wasn't passed). */
export type PreapprovalEnd = { kind: "done" } | { kind: "failed"; code: string };

/** How a change of an account's permissions ended: made, or a code (`grant_lacks`: it is connected again at that level first). */
export type PermissionsEnd = { kind: "changed" } | { kind: "failed"; code: string };

/** What turning a class on is asked with: the device's check's prompt, and its words for each class. */
export type PermissionsAskWords = { prompt: string; label: (cls: PermissionLevel) => string };

/**
 * What a press hands the connect sheet it opens: a provider (and the lapsed account being connected again, if it is one), or the person's
 * email wherever they keep it (`email`). For email the sheet reads the mailboxes their Sylo offers: with one it opens on it, as a press on
 * that provider would; with more it asks which first, so no caller picks a mailbox for the person.
 */
export type ConnectIntent = { provider: string; again?: string } | { email: true };

/** Getting ready, the person on the provider's page, or back from it with the connection being finished. */
export type ConnectorPhase = "preparing" | "consent" | "connecting";

/** How the last connection made from this device ended. `asked` is the level the person chose; the provider may allow less. */
export type ConnectorEnd =
  | { kind: "connected"; connection: string; level: PermissionLevel; asked: PermissionLevel }
  | { kind: "declined" }
  | { kind: "cancelled" }
  | { kind: "expired" }
  | { kind: "failed"; code: string };

export type ConnectorsState = {
  /**
   * `off`: accounts can't be connected from this device yet · `loading`: the first read · `ready` · `unavailable`: the last read failed
   * (the accounts are the ones last read).
   */
  status: "off" | "loading" | "ready" | "unavailable";
  providers: readonly ConnectorProvider[];
  accounts: readonly ConnectorAccount[];
  /** The connection being made from this device, if one is. */
  attempt: { provider: string; phase: ConnectorPhase; quiet?: true } | undefined;
  /** How the last one ended, until the next begins. */
  ended: { provider: string; end: ConnectorEnd } | undefined;
  /**
   * Accounts being disconnected, ones whose disconnect was refused (`failed`), and ones whose disconnect got no answer (`unsure`: the
   * removal may still land, so the account is not said to be still connected, nor gone).
   */
  removals: Readonly<Record<string, "removing" | "failed" | "unsure">>;
  /** The last thing that ended, in words (a connection made or not, a disconnect done or failed), until something else begins. */
  told?: string;
  /** What of the Composio catalogue connects here, as your Sylo says (client protocol, rule 1144); absent where none does. */
  catalogue?: { readonly access: readonly string[]; readonly off: readonly string[] };
  /** The accounts whose pre-approval holds now, by account. */
  preapprovals?: Readonly<Record<string, ConnectorPreapproval>>;
  /** This is a browser's login: it connects through your Sylo, and removing or changing an account stays on a phone or the desktop app. */
  companion?: true;
  /** The connection made from this browser has been finishing for a while: it may be waiting on a phone or the desktop app. */
  slow?: true;
};

export interface ConnectorsSource {
  subscribe(listener: () => void): () => void;
  getState(): ConnectorsState;
  /**
   * Connects an account of `provider` at `level`. Call it straight from the press: a browser opens the sign-in window only from one.
   * `after` (a phone, where the system's sign-in sheet needs no press but can't rise over a sheet still going down): the connection
   * starts that many milliseconds on, and until then the state shows it as getting ready, so nothing else can be started meanwhile.
   * `again`: the lapsed account being connected again; at its own level it is reconnected as that account (the core's `reconnect`).
   */
  connect(provider: string, level: PermissionLevel, after?: number, again?: string): void;
  /**
   * Ends the connection waiting on the provider's page, or on the person's return, as cancelled: the page is closed and every Connect is free
   * again. Nothing happens when none is. (Pressing another Connect while one waits ends it the same way.)
   */
  cancel(): void;
  /** Disconnects for good: nothing brings the connection back but connecting again. The screens ask first. */
  disconnect(account: string): void;
  /** Reads the person's accounts again; settles when the read has ended, whichever way. */
  refresh(): Promise<void>;
  /**
   * Sets the classes your Sylo may use through `account` to `allow`: off at once, on after this device's presence check. Absent where
   * permissions can't be changed (the sample store).
   */
  setPermissions?(account: string, allow: readonly PermissionLevel[], words: PermissionsAskWords): Promise<PermissionsEnd>;
  /** Sets `account`'s pre-approval after this device's presence check, which shows `prompt`. Absent where there are none (the sample store). */
  setPreapproval?(account: string, pick: PreapprovalPick, prompt: string): Promise<PreapprovalEnd>;
  /** Dismisses `account`'s pre-approval at once: nothing is signed. */
  dismissPreapproval?(account: string): Promise<PreapprovalEnd>;
}

/**
 * The level a connect sheet starts on: the most the provider offers, which is the read-and-write one ("Read and act", or "Read and write" where that is
 * the top, as Notion's). The person chose to have a Sylo that does things, so it starts where it can; Read is one tap down, and the line under each
 * choice says what it adds. The same for every connector, so no sheet starts on a different level than its neighbours.
 */
export function startingLevel(offered: readonly PermissionLevel[]): PermissionLevel {
  for (const level of [...LEVELS].reverse()) {
    if (offered.includes(level)) return level;
  }
  return offered[0] ?? "read";
}
