/**
 * The session as the screens see it: who is signed in, whether the phone check waits, your Sylo's name and
 * character, and the chat's connection. SessionBridge builds all of it from src/core and publishes it here,
 * so routes and stores read one place (and code outside React can reach the chat). Where onboarding goes from
 * here is the walk's (features/onboarding/path.ts, read through state/onboarding.ts).
 *
 *   const phase = useSession(sessionPhase);
 *   useSession.getState().chat?.send("hi");
 */
import { create } from "zustand";
import type { AccountRead } from "@/core/auth/account-facts";
import type { Credential } from "@/core/auth/credentials";
import type { PhoneCheck } from "@/core/auth/phone-check";
import type { PhoneGate, PhoneHandoff } from "@/core/auth/phone-step";
import type { SignInClient } from "@/core/auth/sign-in-client";
import type { BackupsSource } from "@/core/backups/packages";
import type { BillingApi } from "@/core/billing/billing-api";
import type { SealedViewDevice } from "@/core/browser/sealed";
import type { ChatStore } from "@/core/chat/store";
import type { Chats } from "@/core/chats/face";
import type { CompanionCore, CompanionSnapshot } from "@/core/companion/companion-core";
import type { Endpoints } from "@/core/config/endpoints";
import type { ConnectCore } from "@/core/connect/connect-core";
import type { DeletionCore } from "@/core/deletion/deletion-core";
import type { TakeInSource } from "@/core/desktop/home-commands";
import type { TalkSource } from "@/core/device/this-device";
import type { DevicesCore } from "@/core/devices/devices-core";
import type { ExportSource } from "@/core/export/export-core";
import type { FeedbackSender } from "@/core/feedback/feedback";
import type { NotificationsCore } from "@/core/notifications/notifications-core";
import type { KnownProfile, Profile } from "@/core/onboarding/profile";
import type { PairingSources } from "@/core/pairing/use-pairing";
import type { PeopleBackend } from "@/core/people/backend";
import type { People } from "@/core/people/people";
import type { Recovery } from "@/core/recovery/recovery";
import type { Standing } from "@/core/recovery/standing";
import type { RoutinesCore } from "@/core/routines/routines-core";
import type { UnlockLogCore } from "@/core/unlock-log/unlock-log-core";
import type { CardStore } from "@/core/vault/card-store";
import type { PayCore } from "@/core/vault/pay-core";
import type { SigninCore } from "@/core/vault/signin-core";
import type { VaultCore } from "@/core/vault/vault-core";
import type { RequestDeck } from "@/features/people/requests/request-deck";
import type { CustomSource } from "@/features/settings/custom/custom-source";

/**
 * loading: what this device kept is still being read, or the phone check is being asked about, or whether this
 * device is on the account · broken: this build's settings can't reach a backend · signed-out · sign-in-again:
 * signed out by the app to sign in once more, as this phone's sign-in named no device it could start the account
 * with · verify: signed in, the phone check is next · join: signed in to an account another device started, which
 * this one joins with the recovery words · web-login: a browser that logs in through a phone (a companion) with no
 * login now, on its sign-in page · meet: signed in, and your Sylo has no name or character yet · ready.
 */
export type SessionPhase = "loading" | "broken" | "signed-out" | "sign-in-again" | "verify" | "join" | "web-login" | "meet" | "ready";

/** The page a browser logs in on through a phone: its code and, once approved there, on to the chat. */
export const WEB_LOGIN_ROUTE = "/web-login";

export type SessionState = {
  loaded: boolean;
  /**
   * A browser that logs in through a phone (core/companion/web-login.ts), and its login: what it kept, as the companion core says. Absent
   * where this page keeps a device of its own: a phone, the desktop window, or a browser before the switch.
   */
  companion: CompanionSnapshot | undefined;
  /** The companion core of this browser, for its sign-in page (useBrowserJoin), where `companion` is given. */
  companionCore: CompanionCore | undefined;
  /**
   * Whether this launch's cache was tried (core/cache): opened, or found to hold nothing. A browser's web login holds the first frame until then, a moment
   * at most, so the shell draws with the chat's kept rows; true everywhere the cache needs no wait (a phone's launch screen holds its own).
   */
  cacheSettled: boolean;
  /** Why this build can't start (its settings name no backend it can use). */
  problem: string | null;
  endpoints: Endpoints | null;
  client: SignInClient | undefined;
  identity: () => Promise<string | undefined>;
  credential: Credential | undefined;
  /** Your Sylo's name and character: what it holds, or a change made here on its way to it. */
  profile: KnownProfile | undefined;
  /** The edge says this browser's connection is a guest's (core/guest.ts): it is synced with no profile, and is ready without one. */
  guest: boolean;
  gate: PhoneGate;
  phoneCheck: PhoneCheck | undefined;
  verified: (idToken: string) => Promise<PhoneHandoff>;
  /** Reads the signed-in account's sign-in address and phone-verified time for Settings › Account; undefined where no session reaches a backend. */
  readAccount: AccountRead | undefined;
  /**
   * Plan & Sparks' billing calls (core/billing): Stripe's amounts, Checkout, the portal and a creator code; undefined where no session reaches a backend, and on
   * a server of the person's own.
   */
  billing: BillingApi | undefined;
  /** The chat with your Sylo, connected from sign-in (past the phone check, this device on the account) until sign-out. */
  chat: ChatStore | undefined;
  /** The signed-in session's edge tokens, while the chat may connect with them: what the Mac's own connection is handed (features/hands). */
  edgeToken: (() => Promise<string>) | undefined;
  /**
   * What the Mac's own host signs as, handed with each token (client protocol, rule 972): this device's keys' tag and its newest verified head,
   * while the chat may connect. Undefined on a companion, and where this device's keys are the page's.
   */
  hostDevice: (() => Promise<{ readonly tag: string; readonly head: Uint8Array; readonly heads?: readonly Uint8Array[] } | undefined>) | undefined;
  /** Whether this device is on the signed-in account (src/core/recovery/standing.ts). */
  standing: Standing;
  /** Recovery words: shown on a device on the account, entered on one joining it. */
  recovery: Recovery | undefined;
  /** Connecting the person's accounts, and their connections (src/core/connect: useConnections, connect, disconnect), once the chat is up. */
  connect: ConnectCore | undefined;
  /** The person's custom connectors (features/settings/custom), once the chat is up and your Sylo speaks `custom_connectors`; undefined elsewhere. */
  custom: CustomSource | undefined;
  /** Signing, pausing and stopping the person's routines (src/core/routines: useRoutineCards, useRoutines), once the chat is up. */
  routines: RoutinesCore | undefined;
  /** Reading the person's Unlock Log, checked on this device (src/core/unlock-log: useUnlockLog). */
  unlockLog: UnlockLogCore | undefined;
  /** The person's vault on this device (src/core/vault: useVault): its logins and never-fill sites, kept sealed; none on a companion. */
  vault: VaultCore | undefined;
  /** The sign-in requests your Sylo opens, each as its card's state (src/core/vault: useSigninCard), once the chat and the vault are up. */
  signins: SigninCore | undefined;
  /** The person's cards on this device (src/core/vault: useCards): kept sealed, listed from their labels alone; none on a companion. */
  cards: CardStore | undefined;
  /** The payment requests your Sylo opens, each as its card's state (src/core/vault: usePayCard), once the chat and the cards are up. */
  pays: PayCore | undefined;
  /** Deleting the account: asked for, waited for and cancelled with this phone's Face ID or passcode (src/core/deletion: useDeletion). */
  deletion: DeletionCore | undefined;
  /** Reading the whole account as this device, for "Download your data" (src/core/export), once this device is on the signed-in account. */
  exports: ExportSource | undefined;
  /**
   * Notifications on a phone (src/core/notifications: useNotifications for the permission, `ask()` to ask it), once the chat is up. The
   * core never asks by itself: the system's prompt comes when the person signs a routine (core/notifications/ask-on-routine.ts), presses Turn on
   * on the one card a first task brings (features/chat/notice/NotifyDock.tsx), or presses Notifications in Settings.
   */
  notifications: NotificationsCore | undefined;
  /** Reports to the team: a reply the person reports, or an issue with the app (src/core/feedback), while someone is signed in to a backend. */
  feedback: FeedbackSender | undefined;
  /** The person's own blocks, standing and Terms record at the backend (src/core/people), once this device is on the signed-in account. */
  people: PeopleBackend | undefined;
  /**
   * Linking two people (src/core/people/people.ts): invites, joining, contacts, cards, removal and Stop all sharing, behind `RELEASE.people`;
   * none in a companion, before this device is on the account, or where the build keeps no contacts.
   */
  links: People | undefined;
  /**
   * The account's own talk keys on this phone (core/people/talk-keeper.ts), which its chats with people go by, behind `RELEASE.chats`: while chats are
   * closed no screen is given them, so nothing is said of them.
   */
  talk: TalkSource | undefined;
  /**
   * The person's chats with other people (core/chats/face.ts, with the hooks beside it), behind `RELEASE.chats`: none in a browser unless `RELEASE.chatsWeb`
   * is on too, in the desktop app unless `RELEASE.chatsDesktop` is on too (and on a Mac before macOS 26 never), in a plain companion, and before this device
   * is on the account.
   */
  chats: Chats | undefined;
  /**
   * The requests and questions between the person and their contacts, as their cards (features/people/requests), once the chat is up and where the build keeps
   * contacts; none in a companion. On a connection that doesn't speak them there are no cards.
   */
  requests: RequestDeck | undefined;
  /** This device's side of a sealed view of a task in the person's own Chrome (src/core/browser/sealed-device.ts); none until this device is on the account. */
  sealedView: SealedViewDevice | undefined;
  /** Pairing (src/core/pairing: useJoinPairing, useApprovePairing): joining through another device, and adding one once on the account. */
  pairing: PairingSources | undefined;
  /** The person's devices and web logins (src/core/devices: useDevices): listing, removing a device, and this device's own removal. */
  devices: DevicesCore | undefined;
  /** Backups of a Sylo that lives on a computer, as this device reads them (src/core/backups), once it is on the signed-in account. */
  backups: BackupsSource | undefined;
  /** Taking this account's Sylo in on this computer, in the desktop app (features/onboarding/where/host.ts), once this device is on the account. */
  takeIn: TakeInSource | undefined;
  /**
   * Set when the app signed the person out to sign in once more: this phone's sign-in named no device (it couldn't make one then) or another,
   * and starts no account (backend API spec, rule 22). Cleared by the next sign-in.
   */
  signInAgain: boolean;
  /** This device has been on an account before (it keeps that it was, through sign-outs), so sign-in says welcome back. Nothing says whose. */
  returning: boolean;
  signIn: (credential: Credential) => void;
  signOut: (how?: { readonly again?: boolean }) => void;
  /** A name and character given here: kept on this device until your Sylo shows it took them. */
  meet: (profile: Profile) => void;
};

const unready = async () => "unexpected" as const;

export const useSession = create<SessionState>()(() => ({
  loaded: false,
  companion: undefined,
  companionCore: undefined,
  cacheSettled: true,
  problem: null,
  endpoints: null,
  client: undefined,
  identity: async () => undefined,
  credential: undefined,
  profile: undefined,
  guest: false,
  gate: "none",
  phoneCheck: undefined,
  verified: unready,
  readAccount: undefined,
  billing: undefined,
  chat: undefined,
  edgeToken: undefined,
  hostDevice: undefined,
  standing: "unknown",
  recovery: undefined,
  connect: undefined,
  custom: undefined,
  routines: undefined,
  unlockLog: undefined,
  vault: undefined,
  signins: undefined,
  cards: undefined,
  pays: undefined,
  deletion: undefined,
  exports: undefined,
  notifications: undefined,
  feedback: undefined,
  people: undefined,
  links: undefined,
  talk: undefined,
  chats: undefined,
  requests: undefined,
  sealedView: undefined,
  pairing: undefined,
  devices: undefined,
  backups: undefined,
  takeIn: undefined,
  signInAgain: false,
  returning: false,
  signIn: () => {},
  signOut: () => {},
  meet: () => {},
}));

export function sessionPhase(s: SessionState): SessionPhase {
  if (s.problem) return "broken";
  // a browser's login has no phone check (that was the phone's, at sign-up) and no device of its own to stand on the account
  if (s.companion !== undefined) {
    if (!s.loaded || s.companion.state === "loading") return "loading";
    if (s.companion.state === "none") return "web-login";
    // a guest is synced with no profile (it is told no more than the computers), and the walk's "meet" is for a Sylo not yet made the person's own
    return s.profile || s.guest ? "ready" : "meet";
  }
  if (!s.loaded || s.gate === "ask" || s.gate === "wait" || s.standing === "checking") return "loading";
  if (!s.credential) return s.signInAgain ? "sign-in-again" : "signed-out";
  if (s.gate === "step") return "verify";
  if (s.standing === "off") return "join";
  return s.profile ? "ready" : "meet";
}

/**
 * Whether the routes still wait for the cache's first read: only on the web, only for a kept web login (the first frame draws the kept rows with the
 * shell), and only until the cache is tried, which is capped. A phone's launch screen is its own hold (core/chat/first-frame.ts).
 */
export function holdsForCache(s: Pick<SessionState, "companion" | "cacheSettled">, platform: string): boolean {
  return platform === "web" && s.companion?.state === "kept" && !s.cacheSettled;
}

/** Where the app goes once the session ends (Log out, Delete account): signing in, the start; a browser that logs in through a phone to its sign-in page. */
export function signedOutRoute(s: Pick<SessionState, "companion"> = useSession.getState()): string {
  return s.companion === undefined ? "/sign-in" : WEB_LOGIN_ROUTE;
}
