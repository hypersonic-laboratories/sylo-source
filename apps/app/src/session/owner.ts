// biome-ignore-all lint/correctness/useHookAtTopLevel: the bodies below are the bridge's hooks run by a host (./host.ts), under the names they had as React's, so the guards that read them stand
/**
 * The session owner: what SessionBridge held in React state, held once for the life of the process instead. It reads what this device kept (the
 * credential, your Sylo's profile, the phone check), keeps the session's tokens, asks about the phone check and whether this device is on the
 * account (it joins with the recovery words when it isn't), connects the chat once you're past both, keeps the profile in step with your Sylo, and
 * publishes all of it to useSession (session/session.ts `sessionPhase` decides what the routes show from there).
 *
 * Why not a component: Android removes the app's task while its process lives on, and the root layout then mounts again. A session held by the layout's
 * own hooks starts over on that return (the sign-in read again, the device's chain adopted again, new tokens, a new socket, every store linked again, and
 * a send typed meanwhile finds no chat). The body is the same hooks, run by a host (./host.ts) that nothing unmounts: the layout's SessionBridge only draws.
 *
 * Two hosts. The install's (`#base`) holds what outlives a sign-out, as it did within one mount: the device, the endpoints, the companion core, the wipes,
 * what the kept read found. The account's (`#run`) holds all the rest and is thrown away whole by `#adopt`, the one place the credential changes: its
 * every effect cleanup runs, in that call, before the next credential exists, so nothing of one account can be reached under another.
 *
 * A browser under the switch (core/companion/web-login.ts) makes no device and has no sign-in of its own: it logs in through a phone on its
 * sign-in page, and the chat connects under the login it kept, proving it on each connection, until the login ends, however it ends.
 *
 * Started once at module scope in the root layout, in every build that talks to a backend (never in the prototype's MOCK).
 */

import { decodeBase64url } from "@sylo/protocol/base64url";
import { NO_AUDIT } from "@sylo/protocol/client/audit-sink";
import { type Href, router } from "expo-router";
import { AppState, Platform } from "react-native";
import { endDeletedSession, endErasedSession, endSession } from "@/auth/endSession";
import { startPaint } from "@/boot/keep/app";
import { appPresence } from "@/core/app-presence-platform";
import { accountReader } from "@/core/auth/account-facts";
import { type Credential, edgeTokens, forgetCredential, heldEdgeToken, saveCredential, sessionTokens } from "@/core/auth/credentials";
import { forgetPendingSignIn } from "@/core/auth/pending-sign-in";
import { forgetPhoneChecked, savePhoneChecked } from "@/core/auth/phone-step";
import { SessionRefusals } from "@/core/auth/refusals";
import { enrollOrSignInAgain } from "@/core/auth/sign-in-again";
import { SignInClient } from "@/core/auth/sign-in-client";
import { phoneStep } from "@/core/auth/use-phone-step";
import { postOnReturn } from "@/core/billing/apple/app-return";
import { appleInbox } from "@/core/billing/apple/live";
import { billingApi, billingSessions } from "@/core/billing/billing-api";
import { BillingClient } from "@/core/billing/billing-client";
import { liveTrace } from "@/core/browser/live-trace";
import type { SealedViewDevice } from "@/core/browser/sealed";
import { closeCache, openCache, openCacheSealedAtRest, prepareShelf, readCached, wipeKeptShelf, writeCached } from "@/core/cache/cache";
import { firstFrame } from "@/core/chat/first-frame";
import { type ChatInput, chatStore } from "@/core/chat/use-chat";
import { chatsHere } from "@/core/chats/chats";
import { openPhoneSocket, openWindowSocket } from "@/core/chats/phone-socket";
import { type KeyPageState, keyPageOf, webChainOf, webChatsSource } from "@/core/chats/web-chats";
import { endWebLogin } from "@/core/companion/end-login";
import { takeStorageNotice } from "@/core/companion/storage-notice";
import { companionCore as buildCompanionCore, companion, companionChatInput } from "@/core/companion/use-companion";
import { thisPageLogin } from "@/core/companion/web-login";
import { buildSettings, firebaseBuildSettings, keyReleaseBuildSetting } from "@/core/config/build-settings";
import { ConfigError, type Platform as EndpointPlatform, type Endpoints, endpointsFor } from "@/core/config/endpoints";
import { type FirebaseSettings, firebaseFor } from "@/core/config/firebase";
import { connectCore } from "@/core/connect/use-connect";
import { takeDeletedNotice } from "@/core/deletion/deleted-notice";
import { deletionCore } from "@/core/deletion/use-deletion";
import { showDesktopNotice } from "@/core/desktop/app";
import { windowHome } from "@/core/desktop/home";
import { backTeller } from "@/core/desktop/home-back";
import { carriesRotationAtHome, type TakeInSource } from "@/core/desktop/home-commands";
import { desktopDrop } from "@/core/desktop/home-drop";
import { askHostFacts } from "@/core/desktop/home-facts";
import { windowNative } from "@/core/desktop/native-window";
import { openCrypto } from "@/core/device/crypto";
import { dropEarlyOpen } from "@/core/device/early-open";
import type { FetchFn } from "@/core/device/enroll";
import { retireInterimDevice } from "@/core/device/interim";
import { watchDeviceMaking } from "@/core/device/making";
import { keptAsked, linkRemoteGrant } from "@/core/device/remote-grant";
import { type RotationStake, type ThisDevice, thisDevice } from "@/core/device/this-device";
import type { DevicesCore } from "@/core/devices/devices-core";
import { linkDevices } from "@/core/devices/link";
import { devicesCore } from "@/core/devices/use-devices";
import { appLog } from "@/core/diagnostics/app-log";
import { linkClientLog } from "@/core/diagnostics/client-log-link";
import { forgetPersonsDetail } from "@/core/diagnostics/forget-person";
import { reportError, stopErrorReporting } from "@/core/errors/reporting";
import { feedbackSenderOf } from "@/core/feedback/use-feedback";
import { isGuest, onGuestChange } from "@/core/guest";
import { routeRecordsThrough } from "@/core/home/records";
import { TicketShelf } from "@/core/home/tickets";
import { onLinkArrived, routeNotice } from "@/core/links/held-link";
import { keepAlertKeys } from "@/core/notifications/alert-keys";
import { askWhenRoutineSigned } from "@/core/notifications/ask-on-routine";
import { readNoticeLink, TASKS_ROUTE } from "@/core/notifications/notice-link";
import { keepNoticeLook } from "@/core/notifications/notice-look";
import { type NotificationsCore, tappedPlace } from "@/core/notifications/notifications-core";
import { offerWhenItMatters } from "@/core/notifications/offer";
import { keepPreviewsOn } from "@/core/notifications/previews";
import { alertKeysHere, settleAlertKeys, wipeNoticeKeys } from "@/core/notifications/push-module";
import { TapRouting } from "@/core/notifications/tap-routing";
import { notificationsCore } from "@/core/notifications/use-notifications";
import { chosen, forgetProfile, type KnownProfile, type Profile, saveProfile } from "@/core/onboarding/profile";
import { profileSync } from "@/core/onboarding/use-profile-sync";
import { linkHostFor } from "@/core/pairing/backend";
import { JoinAskWatch, joinNoticeRoutes } from "@/core/pairing/join-notice";
import { placeForCode } from "@/core/pairing/open-approvers";
import type { PairingSources } from "@/core/pairing/use-pairing";
import { ContactsClient } from "@/core/people/contacts-client";
import { Mismatched } from "@/core/people/mismatched";
import { readOwnRecord } from "@/core/people/own-line";
import { createPeople } from "@/core/people/people";
import { photoShelf } from "@/core/people/photo-shelf";
import { PinFollows } from "@/core/people/pin-follows";
import { startPinKeeper } from "@/core/people/pin-keeper";
import { RequestsClient } from "@/core/people/requests-client";
import { blocksTellSylo } from "@/core/people/told-blocks";
import {
  deviceStore,
  eraseServerNamespace,
  installPins,
  leaveStore,
  leavesKept,
  rawStore,
  replaceStore,
  serverStore,
  sharesPhone,
  signedInHere,
} from "@/core/platform/storage";
import { standingOf } from "@/core/recovery/standing";
import { lockRecipient } from "@/core/routines/key-set";
import { routinesCore } from "@/core/routines/use-routines";
import { openServerCore, type ProvenPin, type ProvenServer, pinOf, type ServerCore } from "@/core/server/core";
import { type GateOutcome, type ServerGate, serverGate } from "@/core/server/gate";
import { forgetPin, type Pin, saveLeft, savePin } from "@/core/server/pin";
import { gateCore, provedSocket } from "@/core/server/socket";
import { unlockLogCore } from "@/core/unlock-log/use-unlock-log";
import { setVaultAudit } from "@/core/vault/audit";
import { cardStore, payCore } from "@/core/vault/use-cards";
import { podCopy, signinCore, vaultCore } from "@/core/vault/use-vault";
import { linkAutonomy } from "@/features/autonomy/live-link";
import { linkKeptCalls } from "@/features/calls/link";
import { bindVault } from "@/features/chat/cards/browser/vault-bind";
import { linkChat } from "@/features/chat/link";
import { dropHeld, liveChat } from "@/features/chat/live-chat";
import { linkDetailReceipts } from "@/features/chat/noted/detail-receipts-link";
import { linkReceipts } from "@/features/chat/noted/live-link";
import { linkPageReceipts } from "@/features/chat/noted/page-receipts-link";
import { linkTodoReceipts } from "@/features/chat/noted/todo-receipts-link";
import { offerPlace } from "@/features/chat/notice/offer-store";
import { linkOnboarding } from "@/features/chat/onboarding/live";
import { useOpenMessage } from "@/features/chat/open-message-store";
import { releaseHostSession } from "@/features/hands/host-session";
import { leaveSignedOut } from "@/features/hands/store";
import { custodyBeside } from "@/features/library/locked/lock-custody";
import { platformLockCustody } from "@/features/library/locked/lock-custody-platform";
import { lockVault } from "@/features/library/locked/lock-vault";
import { noLockHost, registerLockHost } from "@/features/library/locked/locked-store";
import { nativeLockHost } from "@/features/library/locked/native-lock-host";
import { passwordOnlyKeys, webLockHost } from "@/features/library/locked/web-lock-host";
import { linkDreams } from "@/features/mepedia/dreams/live-link";
import { linkKeeping } from "@/features/mepedia/keeping/live-link";
import { linkNotes } from "@/features/mepedia/noted/live-link";
import { linkPictures } from "@/features/mepedia/pictures";
import { linkRebuild } from "@/features/mepedia/rebuild/live-link";
import { linkDesktopNotices } from "@/features/notify/desktop-link";
import { desktopClickLink } from "@/features/notify/desktop-notices";
import { linkGreeting } from "@/features/onboarding/greeting";
import { ASKED_ROUTE, DEVICES_ROUTE } from "@/features/pairing/here";
import { heardOnDesktop, joinAsk } from "@/features/pairing/join-ask";
import { createRequestDeck } from "@/features/people/requests/request-deck";
import { peopleTapped } from "@/features/people/requests/request-open";
import { CHATS_LINK, type DeskAlerts, deskAlertsHere } from "@/features/people-chats/desk-alerts-here";
import { useActivity } from "@/features/settings/activity/store";
import { customCore } from "@/features/settings/custom/use-custom-core";
import { linkDownload } from "@/features/settings/data/live-download";
import { linkDetails, useDetails } from "@/features/settings/details/store";
import { useLearned } from "@/features/settings/learned/store";
import { linkModel } from "@/features/settings/model-link";
import { chatAccountOf } from "@/features/sidechats/kept";
import { hydrateSideChats } from "@/features/sidechats/store";
import { linkStickers } from "@/features/stickers/live-link";
import { useBrowserRecords } from "@/features/sylo/browserRecords";
import { linkSoul } from "@/features/sylo/customize/soul/live";
import { useJournalItems } from "@/features/sylo/journal/items/store";
import { linkJournal, liveJournal } from "@/features/sylo/journal/live-link";
import { warmJournal } from "@/features/sylo/journal/warm";
import { forgetTaskStills, linkTaskStills, linkTaskThumbs } from "@/features/sylo/linkThumbs";
import { useTaskThumbs } from "@/features/sylo/taskThumbs";
import { isKeptRuns, RUNS_SLOT, type RunKeeper } from "@/features/things/kept-runs";
import { linkReminders } from "@/features/things/live-reminders-link";
import { linkTodos } from "@/features/things/live-todos-link";
import { type BrowserRecords, linkRuns } from "@/features/things/run-link";
import { linkVault } from "@/features/vault/live";
import { linkCards } from "@/features/vault/live-cards";
import { linkVoice } from "@/features/voice/live";
import { lockedKeyPage } from "@/features/web-device/locked-keys";
import { linkLockedRelay } from "@/features/web-device/locked-relay";
import { keyPage } from "@/features/web-device/use-key-page";
import { DESKTOP, onNotificationClick } from "@/nav/desktop";
import { characterOf } from "@/presence/looks";
import { chatsDesktopHolds, RELEASE } from "@/release";
import { heardDeviceMaking, onboardingOver, showKeptProfile, useOnboarding } from "@/state/onboarding";
import { shell, shellOwnerOf } from "@/state/shell";
import { i18n } from "../i18n";
import { createHost, type Hooks, type Host, Slot } from "./host";
import { type Loaded, readKept, settleKept } from "./kept";
import { type HeldWipes, heldWipes, isSignedOutLaunch } from "./launch-wipe";
import { useSession, WEB_LOGIN_ROUTE } from "./session";

type Config = { ok: true; value: Endpoints; firebase: FirebaseSettings | undefined } | { ok: false; problem: string };

/** Today's finished tasks, kept in the cache beside the chat (features/things/kept-runs.ts). */
const RUN_KEEPER: RunKeeper = {
  read: () => readCached(RUNS_SLOT, isKeptRuns)?.runs,
  write: (kept) => void writeCached(RUNS_SLOT, kept),
};

/** Which finished tasks were browser tasks: your Sylo's record of them (features/sylo/browserRecords.ts), which a task read back from the journal cannot say itself. */
const BROWSER_RECORDS: BrowserRecords = {
  sites: () => new Map(useBrowserRecords.getState().records.map((record) => [record.runId, record.sites.at(-1)] as const)),
  onChange: (run) => useBrowserRecords.subscribe((state, before) => (state.records !== before.records ? run() : undefined)),
  load: () => useBrowserRecords.getState().load(),
};

// the web reads its cache's shelf from IndexedDB from the app's first moment, while the bundle still starts and the device opens: on a slow
// machine the chat's wait for the cache (`CACHE_WAIT_MS`) is then spent on the device alone (a phone's shelf is ready at once)
// (a web login's shelf is read with its own login's key, once that is known: it makes no raw read, which its codec would have to throw away)
if (thisPageLogin(Platform.OS) !== "companion") void prepareShelf();

/** How long the chat waits for this device's cache to open before it starts without it. */
const CACHE_WAIT_MS = 400;

/** The edge token for a pinned install's socket, then a fresh proof of the server: the upgrade follows the proof at once. */
function provedToken(token: () => Promise<string>, gate: ServerGate): () => Promise<string> {
  return async () => {
    const edgeToken = await token();
    await gate.prove();
    return edgeToken;
  };
}

/** The platform's fetch, for the report sender behind a pinned install's gate. */
const feedbackFetch = (url: string, init: RequestInit): Promise<Response> => fetch(url, init);

/** How long the start waits before it reads a pin the store refused again, and the longest it waits between reads. */
const PIN_RETRY_MS = 1000;
const PIN_RETRY_MAX_MS = 30_000;

/** How long a dropped Locked host registration waits before it asks the device again. */
const LOCK_HOST_RETRY_MS = 10_000;

/**
 * Whether this computer may have chats in the desktop app's window (release.ts `chatsDesktopHolds`: on a Mac, macOS 26 or later): the app's facts read once,
 * from the app itself, and only in a build that has them in the window at all, so no other build asks the app anything for it.
 */
const WINDOW_HOLDS_CHATS: boolean = DESKTOP && RELEASE.chatsDesktop && chatsDesktopHolds(askHostFacts(windowNative()?.door));

/** What the person would like to be called, as onboarding holds it: Mepedia reads a fact said of them by it as theirs. */
const personName = (): string | undefined => useOnboarding.getState().personName ?? undefined;

const TAPPED_ROUTES = { conversation: "/chat", devices: DEVICES_ROUTE, approve: ASKED_ROUTE, tasks: TASKS_ROUTE } as const;

function readEndpoints(pin: Pin | undefined): Config {
  try {
    const platform = platformName();
    const value = endpointsFor(buildSettings(), platform, pin);
    return { ok: true, value, firebase: pin === undefined ? firebaseFor(value.env, firebaseBuildSettings(), platform) : undefined };
  } catch (error) {
    if (error instanceof ConfigError) return { ok: false, problem: error.message };
    throw error;
  }
}

function platformName(): EndpointPlatform {
  return Platform.OS === "web" || Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : "other";
}

/**
 * What belongs to the install, not to an account: never thrown away by a sign-out, and made again only when the person chooses, changes or
 * leaves a server of their own (`SessionOwner.chooseServer` and the two after it).
 */
type Install = {
  /** The server the install is pinned to, which its store's namespace, its endpoints and every crypto instance follow; none for the cloud. */
  readonly pin: Pin | undefined;
  /** The pinned install's gate (core/server/gate.ts): every credential-bearing burst waits for a fresh proof of the server. None for the cloud. */
  readonly gate: ServerGate | undefined;
  /** How the install's own calls go out: watched for refusals, and through the gate on a pinned install. */
  readonly send: FetchFn;
  readonly store: ReturnType<typeof deviceStore>;
  readonly homeTickets: TicketShelf;
  readonly endpoints: Config;
  readonly isCompanion: boolean;
  readonly refusals: SessionRefusals;
  readonly client: SignInClient | undefined;
  readonly device: ReturnType<typeof thisDevice> | undefined;
  readonly wipes: HeldWipes;
  readonly enroll: ReturnType<typeof enrollOrSignInAgain> | undefined;
  /** The sign-in the session publishes: a session this install's backend made signs in here alone (`SessionOwner.signInFrom`). */
  readonly signIn: (credential: Credential) => void;
};

/** The same person on the same account: a credential that is another session of it is not another person's. */
const sameAccount = (was: Credential | undefined, next: Credential | undefined): boolean =>
  was?.kind === "session" && next?.kind === "session" && was.user === next.user;

class SessionOwner {
  /** What the device kept and what the person has signed in with since: undefined until the kept read ends. */
  readonly loaded = new Slot<Loaded | undefined>(undefined);
  /** The app signed the person out to sign in once more, naming the device this phone has now (core/auth/sign-in-again.ts). */
  readonly signInAgain = new Slot(false);
  /** Their account was deleted and they haven't been told yet: at this launch, or at the next one if the app ended before it could say so. */
  readonly deletedNotice = new Slot(false);
  /** The browser would not promise to keep the web login through a full disk: said once, when it is known (core/companion/storage-notice.ts). */
  readonly storageNotice = new Slot(false);
  /** On an account in this run counts as signed in before, for sign-in's welcome back after a sign-out. */
  readonly wasOn = new Slot(false);
  /** The account run's notifications core, for the push token's goodbye at a sign-out (the run sets it, `#adopt` reads it first). */
  readonly notificationsRef: { current: NotificationsCore | undefined } = { current: undefined };
  /** The account run's chat, for what is heard outside its render: an ask, a tap on a notification. */
  readonly chatRef: { current: ReturnType<typeof chatStore> } = { current: undefined };
  /**
   * A notification's tap opens its place once the app can take it: the one that launched the app is heard before the session is published and the
   * routes are up, and waits for them (core/notifications/tap-routing.ts). The layout's bridge says when the routes are up.
   */
  readonly taps = new TapRouting((kind, link) => {
    peopleTapped(kind, () => this.chatRef.current?.answerPeers());
    // a link the activity's record told (core/links/held-link.ts): its target opens once, whichever channel heard it first
    const route = link === undefined ? undefined : routeNotice(link, (target) => useOpenMessage.getState().open(target));
    router.navigate((route ?? TAPPED_ROUTES[tappedPlace(kind)]) as Href);
  });
  companionCore: ReturnType<typeof buildCompanionCore>;
  #install: Install | undefined;
  #base: Host | undefined;
  #run: Host | undefined;
  #runs = 0;
  #startedAt = 0;

  /** The server the install is pinned to, for the screens that name it: undefined for the cloud, and until the pin is read. */
  readonly server = new Slot<Pin | undefined>(undefined);
  /** What the pinned install's last proof came to, for the stop screen; undefined for the cloud and before the first proof. */
  readonly serverCheck = new Slot<GateOutcome | undefined>(undefined);
  #unwatchGate: (() => void) | undefined;
  #isStarting = false;

  /**
   * Starts the install's body and the first account run, once for the process; every later call returns at once. A build that offers a server
   * of the person's own reads the pin first (core/server/install-pin.ts); every other starts at once, as it always did.
   */
  start(): void {
    if (this.#base !== undefined || this.#isStarting) return;
    this.#startedAt = Date.now();
    const now = installPins.now();
    if (now.known) {
      this.#build(now.pin);
      return;
    }
    this.#isStarting = true;
    // nothing is built until the pin is read: an install built for the cloud over a pinned namespace would send that server's sign-in to ours
    const reading = (wait: number): void => {
      installPins.read().then(
        (pin) => {
          this.#isStarting = false;
          this.#build(pin);
        },
        () => setTimeout(() => reading(Math.min(wait * 2, PIN_RETRY_MAX_MS)), wait),
      );
    };
    void now.reading.catch(() => undefined);
    reading(PIN_RETRY_MS);
  }

  #build(pin: Pin | undefined): void {
    // the alert keys an install before this one, or a run with chats on, left behind go before anything is written (core/notifications/push-module.native.ts)
    settleAlertKeys(RELEASE.chats);
    const store = deviceStore();
    const endpoints = readEndpoints(pin);
    const isCompanion = thisPageLogin(Platform.OS) === "companion";
    // A 401 on the session's renewal or on any call this device makes is the app's first sign of a purge: the deletion's core hears each one
    const refusals = new SessionRefusals();
    // the device made below, for the gate: a proof checked on its own instance marks it there (crypto objects spec, rule 369)
    let opened: ThisDevice | undefined;
    const gate = pin === undefined ? undefined : this.#gateFor(pin, () => opened?.serverCore());
    // a pinned install's calls wait for the gate; every other install's go as they always did
    const watched = gate === undefined ? refusals.watching() : gate.fetch(refusals.watching());
    // a server of the person's own takes letter codes, and its client sends it nothing holding a digit: digits are Sylo's own service's codes
    const codes = pin === undefined ? "digits" : "letters";
    const client = endpoints.ok && endpoints.value.apiOrigin !== undefined ? new SignInClient(endpoints.value.apiOrigin, watched, codes) : undefined;
    // a browser under the switch logs in through a phone and makes no device; the desktop window and the phones keep theirs (web-login.ts)
    const device = (() => {
      if (endpoints.ok && !isCompanion) {
        return thisDevice(store, endpoints.value.env, endpoints.value.apiOrigin, {
          fetch: watched,
          ...(pin === undefined ? {} : { pin }),
          edgeOrigin: endpoints.value.edgeOrigin,
          // the one switch for "Remove and lock out" and putting recovery words on record (release.ts)
          lockOut: RELEASE.lockOut,
          // and on the computer that hosts the person's Sylo too (release.ts)
          lockOutAtHome: RELEASE.lockOutAtHome,
          // the one switch for the account's card and line (release.ts)
          peers: RELEASE.peers,
          // and for its talk keys (release.ts)
          talkKeys: RELEASE.talkKeys,
          // and for chats, whose browsers a full device gives the talk secrets and turns the card for (release.ts); 15h adds a browser's own switch
          chats: RELEASE.chats,
        });
      }
      dropEarlyOpen();
      return undefined;
    })();
    opened = device;
    // What the phone keeps outside the store is another environment's until someone signs in to this one here: its wipes wait for that (./launch-wipe.ts)
    const wipes = heldWipes({
      wipeCache: (isUnsure) => closeCache({ wipe: true, isUnsure }),
      wipeNoticeKeys,
      forgetLog: () => {
        forgetPersonsDetail();
        appLog.clear();
      },
    });
    // a sign-in that named no device, or another, starts no account: once this phone has its device, the person signs in once more, naming it
    const enroll =
      device === undefined
        ? undefined
        : enrollOrSignInAgain(device.enroll, {
            store,
            identity: () => device.identity(),
            signInAgain: () => {
              this.signInAgain.set(true);
              this.signOut({ again: true });
            },
          });
    this.#unwatchGate?.();
    this.serverCheck.set(undefined);
    this.#unwatchGate = gate?.subscribe(() => this.serverCheck.set(gate.last()));
    const signIn = (credential: Credential) => this.#signInFrom({ pin, client, store }, credential);
    const homeTickets = new TicketShelf(store);
    this.#install = { pin, gate, send: watched, store, homeTickets, endpoints, isCompanion, refusals, client, device, wipes, enroll, signIn };
    this.server.set(pin);
    this.#base = createHost((h) => installBody(h, this, this.#install as Install));
    this.#base.run();
    this.#run = this.#newRun();
    liveTrace("owner:start");
    appLog.record("session.owner", { step: "start", runs: this.#runs, ms: Date.now() - this.#startedAt });
  }

  /**
   * The gate of an install pinned to `pin`. A passing proof that states a newer release, API version or code delivery is kept in the pin; one
   * that names other addresses on the server's host rebuilds the install for them, as an address change does.
   */
  #gateFor(pin: Pin, deviceCore: () => ServerCore | undefined): ServerGate {
    return serverGate({
      pin,
      core: gateCore(deviceCore, () => openServerCore(pin.env, pin.keyId, openCrypto)),
      onNewer: (server) => void this.#keepNewer(pin, server),
      onMoved: (server) => void this.changeServer(pinOf(pin.env, server)).catch(() => undefined),
    });
  }

  async #keepNewer(pin: Pin, server: ProvenServer): Promise<void> {
    // only the pinned server's own newer word: a proof under another key never reaches here, and is never written over the pin if it did
    if (this.#install?.pin !== pin || server.keyId !== pin.keyId || server.identity !== pin.identity) return;
    const next = pinOf(pin.env, server).pin;
    await savePin(rawStore(), next).catch(() => undefined);
    installPins.adopt(next);
    this.server.set(next);
  }

  /**
   * Throws the install away whole and builds it again from `pin`, which the caller wrote first: the account's run ends first (every effect
   * cleaned up), then the install's, the device's keys leave memory, and the store is made again for the namespace `pin` names.
   */
  #rebuild(pin: Pin | undefined, newStore: () => void = replaceStore): void {
    const was = this.#install;
    this.#leaveStopped = undefined;
    this.#run?.dispose();
    this.#run = undefined;
    this.notificationsRef.current = undefined;
    this.#base?.dispose();
    this.#base = undefined;
    this.#install = undefined;
    void was?.device?.close();
    dropEarlyOpen();
    installPins.adopt(pin);
    newStore();
    this.loaded.set(undefined);
    this.wasOn.set(false);
    useSession.setState({ ...useSession.getInitialState() });
    this.#startedAt = Date.now();
    this.#build(pin);
  }

  /** Whether the install is signed out: the one state a server may be chosen or left in. */
  #isSignedOut(): boolean {
    const loaded = this.loaded.get();
    return loaded !== undefined && loaded.credential === undefined;
  }

  /**
   * The person confirmed the server a passing proof described (`pin`, the core's verdict): its pin is written last, as nothing else of the cloud's
   * is touched (it waits in its own namespace), then the install is built again on the server's. Only signed out, and only where it is offered.
   */
  readonly chooseServer = async (proven: ProvenPin): Promise<void> => {
    const { pin } = proven;
    if (!installPins.offered || this.install.pin !== undefined || !this.#isSignedOut()) {
      throw new Error("a server is chosen only on a signed-out install that has none");
    }
    // nothing more goes to our error tracker in this run: the install is the person's server's from here
    stopErrorReporting();
    // nobody is signed in on a server just chosen: a sign-in an earlier build left under its name is the cloud's, and would be sent to it
    const server = serverStore(pin.keyId);
    await forgetCredential(server);
    await forgetPendingSignIn(server);
    await savePin(rawStore(), pin);
    this.#rebuild(pin);
  };

  /**
   * The same server at a new address (or with new addresses on its host): a proof signed by the pinned key passed there. The device and the
   * sign-in stay, as the namespace is the same; the install is built again for the new endpoints.
   */
  readonly changeServer = async (proven: ProvenPin): Promise<void> => {
    const { pin } = proven;
    const was = this.install.pin;
    if (was === undefined || was.keyId !== pin.keyId || was.identity !== pin.identity) {
      throw new Error("an address change keeps the server's key");
    }
    await savePin(rawStore(), pin);
    this.#rebuild(pin);
  };

  /**
   * The last leave on this run that stopped at its devices, in memory only: the one thing that offers leaving anyway. A restart or a rebuild
   * forgets it, so nothing stored or sent can offer it.
   */
  #leaveStopped: LeaveStopped | undefined;

  /** The last stopped leave on this run, or undefined when none stopped: the screens offer leaving anyway only where `anyway` says. */
  leaveStopped(): LeaveStopped | undefined {
    return this.#leaveStopped;
  }

  /**
   * Leaves the server, signed out only: its devices and their hardware keys (whose tags its items name, so they go first), the rest of its
   * namespace, the notice keys and the desktop host's copy of a session, and the pin last, so a crash half way leaves a pin that offers this
   * again. The address and fingerprint are kept beside it, and the install is built again on the cloud's namespace as it was.
   */
  readonly leaveServer = async (): Promise<void> => {
    const pin = this.#leavable();
    try {
      await this.install.device?.forgetHere();
    } catch (error) {
      const code = codeOf(error);
      const stops = (this.#leaveStopped?.stops ?? 0) + 1;
      // a kept key rotation won't change by trying again; anything else may be a passing failure, so it is offered only once a second leave
      // in a row stopped too: no hiccup steers the person to erasing keys
      const anyway = code === "rotation_kept" || stops >= 2;
      // read at every stop, whatever stopped it: a later device may keep a rotation that leaving anyway would erase; one that won't be read is the worst
      const device = this.install.device;
      const stake = device === undefined ? "none" : await device.rotationStake().catch(() => "unknown" as const);
      this.#leaveStopped = { code, stops, anyway, stake };
      throw error;
    }
    await this.#leaveAfterDevices(pin);
  };

  /**
   * Leaves the server anyway: only after a leave stopped at its devices on this run, and only as the person confirmed on this device (the
   * stop screen's or the sign-in screen's confirmation, opened by nothing else). Every device goes with its keys, a key rotation it hadn't seen
   * through included, and one that doesn't open by its record's tag (this-device.ts `forgetHereAnyway`); then the rest as a leave, the pin last.
   */
  readonly leaveServerAnyway = async (): Promise<void> => {
    if (this.#leaveStopped?.anyway !== true) {
      throw new Error("a server is left anyway only after a leave stopped for a cause that won't change, or twice");
    }
    const pin = this.#leavable();
    await this.install.device?.forgetHereAnyway();
    await this.#leaveAfterDevices(pin);
  };

  /** The pin of a server the install may leave now: it has one, and is signed out. */
  #leavable(): Pin {
    const pin = this.install.pin;
    if (pin === undefined || !this.#isSignedOut()) {
      throw new Error("a server is left only signed out, on an install that has one");
    }
    return pin;
  }

  /** A leave once the devices are gone: the rest of the namespace, the notice keys, the host's copy, the left record, and the pin last. */
  async #leaveAfterDevices(pin: Pin): Promise<void> {
    await eraseServerNamespace();
    wipeNoticeKeys();
    await releaseHostSession().catch(() => undefined);
    const raw = rawStore();
    await saveLeft(raw, { origin: pin.origin, fingerprint: pin.fingerprint });
    await forgetPin(raw);
    this.#rebuild(undefined, leaveStore);
  }

  get install(): Install {
    if (this.#install === undefined) throw new Error("the session owner has not started");
    return this.#install;
  }

  #newRun(): Host {
    this.#runs += 1;
    const run = createHost((h) => accountBody(h, this, this.install));
    this.#run = run;
    run.run();
    return run;
  }

  /**
   * The one boundary for the credential: the only code that changes `loaded.credential`. A credential that goes or changes ends the whole account
   * run in this call (every effect cleanup, so the socket is closed, the cores disposed, the links dropped), publishes the signed-out session, and
   * only then makes the next run, so nothing account-scoped outlives it. What is learned about the profile or the phone check changes no credential
   * and resets nothing. Returns what the push token's goodbye needs.
   */
  #adopt(next: Loaded | undefined): { leaving: Promise<unknown>; notifications: NotificationsCore | undefined } {
    const was = this.loaded.get();
    if (was?.credential === next?.credential) {
      this.loaded.set(next);
      this.#run?.flush();
      return { leaving: Promise.resolve(), notifications: undefined };
    }
    const started = Date.now();
    // the backend forgets this device's push token while the session still lasts, so nothing reaches it once the session ends
    const notifications = this.notificationsRef.current;
    const leaving =
      !sameAccount(was?.credential, next?.credential) && was?.credential !== undefined
        ? (notifications?.forget().catch(() => undefined) ?? Promise.resolve())
        : Promise.resolve();
    // words that waited for a chat go with an account that was signed in or a sign-in that ends: a cold start's own (nobody yet, then the kept sign-in) stay
    if (next?.credential === undefined || (was?.credential !== undefined && !sameAccount(was.credential, next.credential))) dropHeld();
    this.#run?.dispose();
    this.#run = undefined;
    this.notificationsRef.current = undefined;
    useSession.setState({ ...useSession.getInitialState(), loaded: true });
    this.loaded.set(next);
    this.#newRun();
    liveTrace("owner:adopt");
    appLog.record("session.owner", { step: "adopt", runs: this.#runs, ms: Date.now() - started });
    return { leaving, notifications };
  }

  /** What the kept read found (the install's body calls it once). */
  loadKept(kept: Loaded): void {
    this.#adopt(kept);
  }

  /** A session that comes once the person moved to another server, or left it, signs nobody in there: it is ended where it was made. */
  #signInFrom({ pin, client, store }: Pick<Install, "pin" | "client" | "store">, credential: Credential): void {
    if (this.#install !== undefined && this.#install.pin?.keyId !== pin?.keyId) {
      forgetCredential(store).catch(() => undefined);
      if (credential.kind === "session") void client?.signOut(credential.session);
      return;
    }
    this.signIn(credential);
  }

  readonly signIn = (credential: Credential): void => {
    // a build that reads a pin builds its install once the pin is read: nothing can sign in before, and nothing throws for asking
    if (this.#install === undefined) return;
    const { isCompanion, wipes, store } = this.install;
    // a browser that logs in through a phone takes no sign-in of its own (backend API spec, rule 134)
    if (isCompanion) return;
    this.signInAgain.set(false);
    // the wipe a launch with nobody signed in left undone, as what it would have wiped was another environment's
    wipes.signedIn();
    void signedInHere();
    // another account than the last one's finds none of the last one's bar (the snapshot goes unless it is theirs)
    shell.adopt(shellOwnerOf(credential));
    const current = this.loaded.get();
    this.#adopt({ profile: current?.profile, phoneCheckedFor: current?.phoneCheckedFor, hasStood: current?.hasStood ?? false, credential });
    saveCredential(store, credential).catch(() => undefined);
  };

  readonly learned = (known: KnownProfile): void => {
    const current = this.loaded.get();
    if (current) this.#adopt({ ...current, profile: known });
    if (this.#install !== undefined) saveProfile(this.#install.store, known).catch(() => undefined);
  };

  readonly meet = (met: Profile): void => this.learned(chosen(met));

  readonly phoneChecked = (user: string): void => {
    const current = this.loaded.get();
    // a late word from a run that has ended names its own account: it is never put on another's
    if (current?.credential?.kind === "session" && current.credential.user !== user) return;
    if (current) this.#adopt({ ...current, phoneCheckedFor: user });
    if (this.#install !== undefined) savePhoneChecked(this.#install.store, user).catch(() => undefined);
  };

  /** Ends the session here. `again` when it isn't the person who leaves: the app sends them back to sign in, and what can't be had again waits for them. */
  readonly signOut = ({ again = false }: { readonly again?: boolean } = {}): void => {
    if (this.#install === undefined) return;
    const { store, client } = this.install;
    const ending = this.loaded.get()?.credential;
    const { leaving, notifications } = this.#adopt({
      credential: undefined,
      profile: undefined,
      phoneCheckedFor: undefined,
      hasStood: this.loaded.get()?.hasStood ?? false,
      hasLeft: !again,
    });
    const companionCore = this.companionCore;
    if (companionCore !== undefined) {
      // the person logs this browser out: its key, grant and session go, and the session is signed out at the backend (rule 255)
      if (companionCore.getSnapshot().state === "kept") void companionCore.end({ reason: "signed_out" });
      forgetProfile(store).catch(() => undefined);
      forgetPersonsDetail();
      return;
    }
    // the person's choices on this device go with them; ending the session is a courtesy, as it lapses unused anyway
    Promise.all([
      // once the credential is gone no notice task draws any more: what one drew meanwhile goes too
      forgetCredential(store).then(() => notifications?.clearShade()),
      forgetProfile(store),
      forgetPhoneChecked(store),
      forgetPendingSignIn(store),
      // the desktop host forgets the session first, so it asks for no token with a session the backend is about to end
      leaving.then(() => (ending?.kind === "session" ? releaseHostSession().then(() => client?.signOut(ending.session)) : undefined)),
    ]).catch(() => undefined);
  };

  readonly tellDeleted = (): void => {
    void takeDeletedNotice(this.install.store).then((isDue) => {
      if (isDue) this.deletedNotice.set(true);
    });
  };

  /** Ends everything (development's fast refresh only: a process has one owner). */
  dispose(): void {
    this.#run?.dispose();
    this.#base?.dispose();
    this.#run = undefined;
    this.#base = undefined;
  }
}

export const sessionOwner = new SessionOwner();

/**
 * The install's body: what a person's device does whoever is signed in, and what reads the kept sign-in at the process's first moment. It is never
 * thrown away by a sign-out; it keeps the companion core and the notices, and starts the account's run through `loadKept`.
 */
function installBody(h: Hooks, o: SessionOwner, install: Install) {
  const { effect: useEffect, ref: useRef } = h;
  const { store, endpoints, isCompanion, client, device, wipes } = install;
  const companionCore = buildCompanionCore(h, store, isCompanion && endpoints.ok ? endpoints.value : undefined, client);
  o.companionCore = companionCore;
  const { login: companionLogin } = companion(h, companionCore);
  useEffect(() => companionCore?.watchExpiry(), [companionCore]);
  // A browser under the switch learns whose it is when the companion core has read its kept login, which the routes wait for (sessionPhase: "loading"). The
  // bar's snapshot and the side chats' list are settled for that account in the same commit that lets the routes draw, before the browser paints: a layout
  // effect, so what listens to them draws their first frame from them. No login (signed out) deletes the snapshot, as a phone's sign-out does.
  const companionOwner = companionLogin.state === "kept" ? companionLogin.user : undefined;
  useEffect(() => {
    if (!isCompanion || companionLogin.state === "loading") return;
    shell.adopt(shellOwnerOf(companionOwner === undefined ? undefined : { kind: "session", user: companionOwner }));
    if (companionOwner !== undefined) hydrateSideChats(companionOwner);
  }, [isCompanion, companionLogin.state, companionOwner]);
  useEffect(o.tellDeleted, [o]);
  const isEvictable = companionLogin.state === "kept" && companionLogin.evictable === true;
  useEffect(() => {
    if (isEvictable) {
      void takeStorageNotice(store).then((isDue) => {
        if (isDue) o.storageNotice.set(true);
      });
    }
  }, [isEvictable, store]);

  // src/core's report of the device being made for the account: the Keys step is due where it was made here (state/onboarding.ts). Heard,
  // never asked: the report is told by the device code after each step's own work (core/device/making.ts)
  useEffect(() => watchDeviceMaking(heardDeviceMaking), []);
  // The App Store's transactions are heard from the process's first moment, whoever is signed in, and posted only under an account that attaches
  // (core/billing/apple/inbox.ts); off the iPhone there is no App Store, and this hears nothing.
  useEffect(() => appleInbox.start(), []);
  useEffect(() => postOnReturn(appPresence, appleInbox), []);

  useEffect(() => {
    // a browser under the switch first drops the device it made before, its keys with it, and signs in with no credential of its own
    const retired = isCompanion ? retireInterimDevice(store, client === undefined ? undefined : (session) => client.signOut(session)) : undefined;
    const loading = Promise.resolve(retired)
      .catch(() => undefined)
      // each value read on its own, the sign-in read again before it counts as gone: one refused read never opens the app signed out (kept.ts)
      .then(async () => ({ kept: await readKept(store, { isCompanion }), leaves: !isCompanion && (await leavesKept().catch(() => false)) }));
    loading.then(
      ({ kept, leaves }) => {
        const isSettled = wipes.launched({ leaves, credential: kept.credential });
        // a sign-in kept by a launch that ended before it was marked
        if (kept.credential !== undefined) void signedInHere();
        // The bar's last known state (core/cache/shell-snapshot.ts) is this account's or it is deleted, before the sign-in is published and any route draws.
        // A browser under the switch has no credential to read here (its login is read by the companion core, below): it must not be taken for a launch with
        // none, which deleted the snapshot at every load and left the web drawing the build's default order.
        if (!isCompanion) {
          if (isSettled) shell.adopt(shellOwnerOf(kept.credential));
          if (kept.credential?.kind !== "session") dropEarlyOpen();
          // and the sidebar's list of side chats (their names and pins) as it last showed for this account, drawn from the first frame (features/sidechats/store.ts)
          hydrateSideChats(chatAccountOf(kept.credential) ?? "");
        }
        // what the device kept shows before any route draws, taken by your Sylo or not: a reinstall's store holds only the defaults
        if (kept.profile) showKeptProfile(kept.profile);
        o.loadKept(kept);
        void settleKept(store, kept);
        // an account this phone left while its deletion waited is erased here once it was purged; the one it is on, with nobody signed in, is then told of
        const swept = device?.sweepPurged?.({ signedIn: kept.credential !== undefined });
        swept?.then((isOwnGone) => (isOwnGone ? o.tellDeleted() : undefined)).catch(() => undefined);
      },
      () => {
        if (!isCompanion) shell.adopt(undefined);
        o.loadKept({ credential: undefined, profile: undefined, phoneCheckedFor: undefined, hasStood: false });
      },
    );
  }, [store, isCompanion, client, device, wipes, o]);
  // a notification's link that reaches the activity after the app started (Android bringing the killed app's task back) is a tap too; any other link is the router's
  useEffect(
    () =>
      onLinkArrived((link) => {
        if (readNoticeLink(link) !== undefined) o.taps.heard({ id: undefined, kind: undefined, link });
      }),
    [o],
  );

  // A browser's login kept: it has no recovery words to show, as a phone holds the account's keys. Ended from elsewhere (End on a device, the
  // grant's end, a refused proof): what this browser held of the account goes, as at a log-out, and it shows its sign-in page again
  const wasKept = useRef(false);
  useEffect(() => {
    if (companionLogin.state === "kept") {
      wasKept.current = true;
      if (!useOnboarding.getState().recoveryAnswered) useOnboarding.getState().set({ recoveryAnswered: true });
      return;
    }
    if (companionLogin.state !== "none" || !wasKept.current) return;
    wasKept.current = false;
    if (companionLogin.ended?.reason === "signed_out") return;
    void endSession({ navigate: false }).then(() => router.replace(WEB_LOGIN_ROUTE as Href));
  }, [companionLogin]);
}

/**
 * The account's body: everything that exists because a credential does. One run per credential (`SessionOwner.#adopt`); a hook here is a cell of its host.
 */
function accountBody(h: Hooks, o: SessionOwner, install: Install) {
  const { memo: useMemo, effect: useEffect, state: useState, callback: useCallback, ref: useRef, external: useExternal } = h;
  const { store, homeTickets, endpoints, isCompanion, refusals, client, device, wipes, enroll, gate, send } = install;
  const { signIn } = install;
  const { signOut, meet, learned, tellDeleted, taps, notificationsRef, chatRef, companionCore } = o;
  const { login: companionLogin } = companion(h, companionCore);
  const signInAgain = useExternal(o.signInAgain.subscribe, o.signInAgain.get);
  const loaded = useExternal(o.loaded.subscribe, o.loaded.get);
  const sessions = useMemo(() => sessionTokens(loaded?.credential, client, enroll), [loaded?.credential, client, enroll]);
  const token = useMemo(() => edgeTokens(loaded?.credential, sessions), [loaded?.credential, sessions]);
  const heldToken = useMemo(() => heldEdgeToken(loaded?.credential, sessions), [loaded?.credential, sessions]);
  const phoneChecked = o.phoneChecked;
  const phone = phoneStep(h, {
    credential: loaded?.credential,
    checkedFor: loaded?.phoneCheckedFor,
    firebase: endpoints.ok ? endpoints.firebase : undefined,
    sessions,
    client,
    desktop: DESKTOP,
    onChecked: phoneChecked,
  });
  const identity = useCallback(() => device?.identity() ?? Promise.resolve(undefined), [device]);

  const isSignedIn = loaded?.credential !== undefined && phone.gate === "none";
  // a browser's companion session is not a user session of the backend's sign-in routes, so it reads no account facts
  const readAccount = useMemo(() => (isSignedIn && !isCompanion ? accountReader(sessions, client) : undefined), [isSignedIn, isCompanion, sessions, client]);
  // a device that signed in to an account another device started joins it with the recovery words before the chat connects
  const sessionUser = isSignedIn && loaded?.credential?.kind === "session" ? loaded.credential.user : undefined;
  // a browser's companion login reaches billing with its own session, the one it sends the report route (backend API spec, rules 134 and 177)
  const companionTokens = useMemo(() => (companionLogin.state === "kept" ? companionCore?.tokens() : undefined), [companionLogin, companionCore]);
  // Plans are Sylo's own backend's: a server of the person's own is asked nothing of billing, as the token it answered would have the App Store's
  // transactions that name no account posted to it, for whoever runs it to claim.
  const isPinned = install.pin !== undefined;
  const billing = useMemo(() => {
    if (isPinned) return undefined;
    const billingTokens = billingSessions({ isCompanion, signedIn: isSignedIn ? sessions : undefined, companion: companionTokens });
    return billingTokens !== undefined && endpoints.ok && endpoints.value.apiOrigin !== undefined
      ? billingApi(billingTokens, new BillingClient(endpoints.value.apiOrigin, send))
      : undefined;
  }, [isPinned, isCompanion, isSignedIn, sessions, companionTokens, endpoints, send]);
  // this account takes what the App Store holds for it (or for no account) while it is signed in here, and lets go before the next account exists
  useEffect(() => (billing === undefined ? undefined : appleInbox.attach(billing)), [billing]);
  // the phone keeps a device for each account it was on: the session's account's is taken up before the standing is known
  const standingSources = useMemo(
    () =>
      sessions === undefined || device === undefined
        ? undefined
        : {
            account: () => device.account(),
            edgeToken: () => sessions.edgeToken(),
            useAccount: (account: string) => device.useAccount(account),
            isRemoved: () => device.isRemoved(),
          },
    [sessions, device],
  );
  const { standing, joined, lookAgain } = standingOf(h, { user: sessionUser, store, sources: standingSources });
  // a removal found while the person is still on the way in leads to joining again; an app that is open stays so, as Settings tells of it there
  const removedOnTheWay = useCallback(() => {
    if (!onboardingOver()) lookAgain();
  }, [lookAgain]);
  // one found with no connection, or while a rotation was still to be seen through, is looked at again as the person comes back
  useEffect(
    () =>
      appPresence.subscribe((event) => {
        if (event === "back" || event === "front") removedOnTheWay();
      }),
    [removedOnTheWay],
  );
  // joined with the words in this run: the device list, made for the device before, reads the new one's
  const devicesRef = useRef<DevicesCore | undefined>(undefined);
  const joinedHere = useCallback(() => {
    joined();
    void devicesRef.current?.joined();
  }, [joined]);
  const recovery = useMemo(
    () => (sessions === undefined ? undefined : device?.recovery(() => sessions.backendToken(), joinedHere)),
    [sessions, device, joinedHere],
  );
  const isOnAccount = standing !== "checking" && standing !== "off";
  // What this device kept of the person's data (core/cache) opens with the device, before the chat connects, so the chat and every tab start
  // from it; signed out, it is wiped. A device that can't open (the web's companion, no crypto core) keeps nothing.
  const [cacheFor, setCacheFor] = useState<string | undefined>(undefined);
  // a browser under the switch holds no credential, its login is the companion core's: it is not signed out while that is read or kept (./launch-wipe.ts)
  const signedOut = isSignedOutLaunch({ loaded, isCompanion, companion: companionLogin.state });
  const isUnsure = loaded?.hasLeft !== true;
  useEffect(() => {
    if (signedOut) wipes.signedOut(isUnsure);
  }, [signedOut, isUnsure, wipes]);
  // only on an account this device knows it is on ("unknown" is a standing it couldn't check: then it keeps nothing, and the chat starts bare)
  const keepsCache = standing === "on";
  useEffect(() => {
    if (device === undefined || sessionUser === undefined || !keepsCache) return;
    let isLive = true;
    // the chat waits for the cache no longer than this: a device slow to open starts the chat bare, and the tabs restore when it opens
    const late = setTimeout(() => isLive && setCacheFor(sessionUser), CACHE_WAIT_MS);
    // the web's shelf (IndexedDB) is read into memory while the device opens; the phone's is ready at once
    void Promise.all([device.cache().catch(() => undefined), prepareShelf()]).then(([sealer]) => {
      if (!isLive) return;
      const isSealer = typeof sealer === "object";
      // keys that won't open, or a device that keeps nothing, leave the launch screen no kept chat to wait for (core/chat/first-frame.ts)
      if (!(isSealer && openCache(sealer))) firstFrame.send({ kind: "none" });
      // a device that keeps nothing (removed, no crypto core) wipes what an earlier run kept: what can't be had again only when it's known to be removed
      if (!isSealer) closeCache({ wipe: true, isUnsure: sealer !== "removed" });
      setCacheFor(sessionUser);
    });
    return () => {
      isLive = false;
      clearTimeout(late);
    };
  }, [device, sessionUser, keepsCache]);
  // A web login (a companion) has no device: its cache opens with the login's own key (core/companion/companion-cache.ts), kept for as long as the login is.
  // The chat waits for it no longer than the device's, so it is built with the kept rows and its first `hello` asks only for what is newer.
  const companionKey = isCompanion && companionLogin.state === "kept" ? companionLogin.id : undefined;
  useEffect(() => {
    if (companionCore === undefined || companionKey === undefined) return;
    let isLive = true;
    // the web's paint slot (src/boot/paint): the keeper writes it once this login's cache is open, the handoff carries words typed in the painted chat; a device's login starts neither
    const stopPaint = startPaint();
    const late = setTimeout(() => isLive && setCacheFor(companionKey), CACHE_WAIT_MS);
    void companionCore
      .cache()
      .then((opened) => (opened === undefined ? false : openCacheSealedAtRest(opened)))
      .catch(() => false)
      .then((isOpen) => {
        if (!isLive) return;
        // no key (a login that ends within a day, a browser with no WebCrypto or IndexedDB) leaves no kept chat to wait for, and no leftover shelf
        if (!isOpen) {
          wipeKeptShelf();
          firstFrame.send({ kind: "none" });
        }
        setCacheFor(companionKey);
      });
    return () => {
      isLive = false;
      clearTimeout(late);
      stopPaint();
    };
  }, [companionCore, companionKey]);
  const companionCacheTried = companionKey === undefined || cacheFor === companionKey;
  // a signed-in launch whose device keeps no cache (a dev token, no device, a standing it couldn't check) draws nothing from it
  const keepsNothing = isSignedIn && (device === undefined || sessionUser === undefined || (standing !== "checking" && !keepsCache));
  useEffect(() => {
    if (keepsNothing) firstFrame.send({ kind: "none" });
  }, [keepsNothing]);
  // the chat starts once this account's cache was tried, so it never reads another account's (a dev token or no device keeps none)
  const cacheTried = device === undefined || sessionUser === undefined || cacheFor === sessionUser || (standing !== "checking" && !keepsCache);
  // on an account in this run counts as signed in before, for sign-in's welcome back after a sign-out
  const wasOn = useExternal(o.wasOn.subscribe, o.wasOn.get);
  const setWasOn = o.wasOn.set.bind(o.wasOn);
  if (standing === "on" && !wasOn) setWasOn(true);
  const returning = (loaded?.hasStood ?? false) || wasOn;
  const chatInput = useMemo<ChatInput | undefined>(() => {
    if (isCompanion) {
      return companionCore !== undefined && companionLogin.state === "kept" && endpoints.ok && companionCacheTried
        ? companionChatInput(companionCore, endpoints.value.connectUrl)
        : undefined;
    }
    if (!isSignedIn || !isOnAccount || !endpoints.ok || !cacheTried) return undefined;
    const backendToken = sessions === undefined ? undefined : () => sessions.backendToken();
    // a pinned install's socket opens only right after a proof of the server, its upgrade carrying the edge token: never on a token held from before
    const proved = gate === undefined || token === undefined ? token : provedToken(token, gate);
    // the chat asks until it is given one, so a token is the connection's return: a removed phone launched without it is sent to join now
    const opening = async () => {
      const given = await proved();
      removedOnTheWay();
      return given;
    };
    // and is a proven connection by that proof's word alone (client protocol, rule 1168), checked on the device's instance once it is open
    const pinned = install.pin;
    const server =
      gate === undefined || pinned === undefined || token === undefined
        ? undefined
        : { origin: pinned.origin, socket: provedSocket({ token, gate, open: async () => device?.account() }) };
    return {
      url: endpoints.value.connectUrl,
      token: opening,
      heldToken: gate === undefined ? heldToken : undefined,
      ...(server === undefined ? {} : { server }),
      tokenFailed: (failed) => sessions?.letGo(failed),
      renewAhead: () => sessions?.renewAhead(),
      signer: () => device?.signer(backendToken) ?? Promise.resolve(undefined),
      tickets: homeTickets,
    };
  }, [
    isCompanion,
    companionCore,
    companionLogin,
    companionCacheTried,
    isSignedIn,
    isOnAccount,
    endpoints,
    token,
    heldToken,
    sessions,
    device,
    cacheTried,
    homeTickets,
    gate,
    install.pin,
    removedOnTheWay,
  ]);
  const chat = chatStore(h, chatInput);
  // the language the person set the app to goes to your Sylo, now and whenever they change it, so what it writes on its own is in it
  useEffect(() => {
    if (chat === undefined) return;
    chat.setLanguage(i18n.locale);
    return i18n.on("change", () => chat.setLanguage(i18n.locale));
  }, [chat]);
  // the person's records on a home account are read through this chat's channel to their computer (client protocol, rule 956)
  useEffect(() => {
    routeRecordsThrough(() => chat?.home?.records);
    return () => routeRecordsThrough(() => undefined);
  }, [chat]);
  chatRef.current = chat;
  const heardPerson = useCallback((person: string) => {
    // only while this device knows no name for the person: one typed here, or kept, stands
    if ((useOnboarding.getState().personName ?? "").trim() === "") useOnboarding.getState().set({ personName: person });
  }, []);
  profileSync(h, chat, loaded?.profile, learned, heardPerson);
  const connect = connectCore(h, { chat, device, endpoints: endpoints.ok ? endpoints.value : undefined, sessions });
  const custom = customCore(h, { chat, device, endpoints: endpoints.ok ? endpoints.value : undefined, sessions });
  // the vault on this device and the sign-in requests your Sylo opens: a companion holds no vault, so it gets neither
  const vaultInput = { device: isCompanion ? undefined : device, sessions: isSignedIn && isOnAccount ? sessions : undefined, presence: appPresence };
  const vault = vaultCore(h, vaultInput);
  const routines = routinesCore(h, { chat, device, endpoints: endpoints.ok ? endpoints.value : undefined, sessions, vault });
  const unlockLog = unlockLogCore(h, { chat, device, sessions: isSignedIn && isOnAccount ? sessions : undefined });
  const signins = signinCore(h, isCompanion ? undefined : chat, vault);
  // the copies of "On its own" logins your Sylo keeps follow the Vault, on a full device alone
  podCopy(h, isCompanion ? undefined : chat, vault);
  // the person's cards and the payments your Sylo asks this device to approve: on a full device alone, as the vault
  const cards = cardStore(h, vault, vaultInput);
  const pays = payCore(h, isCompanion ? undefined : chat, cards);
  // once the purge is done and this account's keys are erased here, the person starts again from the beginning, with nothing under them:
  // everything local of theirs cleared as at Log out (auth/endSession.ts), then told, once, that their account was deleted
  const deleted = useCallback(() => {
    void endDeletedSession().finally(tellDeleted);
  }, [tellDeleted]);
  const deletion = deletionCore(h, { device, sessions: isSignedIn ? sessions : undefined, onDeleted: deleted, refusals });
  // your Sylo saying the backend holds no such account is the same cue as a 401: the deletion's core reads at once (client protocol, rule 263)
  useEffect(() => chat?.onAccountGone(() => refusals.tell()), [chat, refusals]);
  // the person's devices and web logins, End for a login through the companion's cancel; a device another one removed erases its keys
  // once the person says so, and is signed out as Log out does (everything local of theirs cleared: auth/endSession.ts)
  const webLogins = endWebLogin(h, { device, endpoints: endpoints.ok ? endpoints.value : undefined, sessions: isSignedIn ? sessions : undefined });
  const erased = useCallback(() => void endErasedSession(), []);
  // an iPhone's notice keys go with it at once (core/notifications/notice-keys.ts): the extension opens nothing of the account's from then on
  const removed = useCallback(() => {
    wipeNoticeKeys();
    closeCache({ wipe: true });
    removedOnTheWay();
  }, [removedOnTheWay]);
  // awaited by the erase, for a few seconds at most (devices-core.ts)
  const lockedOut = useCallback(() => leaveSignedOut(), []);
  // a computer ended on any device stops being a view's target (the sealed view's device is made further down, once this one is on the account)
  const sealedViewRef = useRef<SealedViewDevice | undefined>(undefined);
  const loginEnded = useCallback((grant: string) => sealedViewRef.current?.forget(grant), []);
  // on a desktop the app's own native code signs a head that drops the home (keys/native_kinds.rs refuses the page one): this device's key
  // set's name and chain go to `home_leave`, which asks the person with its own sheet (client protocol, rule 997)
  const takeInRef = useRef<TakeInSource | undefined>(undefined);
  const nativeDrop = useMemo(() => (DESKTOP ? desktopDrop(async () => takeInRef.current?.who()) : undefined), []);
  // on the computer that hosts, a lock-out is begun only while the agent running there says its keeper follows it (home spec, rule 49)
  const homeFollows = useMemo(() => (DESKTOP ? async () => carriesRotationAtHome(await windowHome(true).status()) : undefined), []);
  // this device's own "Remove and lock out" is stored and it holds the new root key: its next session is signed now, naming the new head
  const rotated = useCallback(() => chatRef.current?.signAgain(), []);
  const devices = devicesCore(h, {
    device,
    endpoints: endpoints.ok ? endpoints.value : undefined,
    sessions: isSignedIn ? sessions : undefined,
    refusals,
    ...(webLogins.isAvailable ? { endLogin: webLogins.end } : {}),
    onLoginEnded: loginEnded,
    onErased: erased,
    onRemoved: removed,
    // a computer a rotation signed out lets its host's link go before its keys are erased (features/hands/store.ts)
    ...(DESKTOP ? { onLockedOut: lockedOut } : {}),
    onRotated: rotated,
    ...(nativeDrop === undefined ? {} : { nativeDrop }),
    ...(homeFollows === undefined ? {} : { homeFollows }),
  });
  devicesRef.current = devices;
  // "Download your data" reads the whole account as this device, with the session's backend token, once it is on the account
  const exports = useMemo(
    () => (isSignedIn && isOnAccount && sessions !== undefined ? device?.exports(() => sessions.backendToken()) : undefined),
    [isSignedIn, isOnAccount, sessions, device],
  );
  // backups of a Sylo that lives on a computer: whether this device's chain says it does, and what the backend stores of them (Settings › Backups)
  const backups = useMemo(
    () => (isSignedIn && isOnAccount && sessions !== undefined ? device?.backups(() => sessions.backendToken()) : undefined),
    [isSignedIn, isOnAccount, sessions, device],
  );
  // taking this account's Sylo in on this computer (the desktop app's window): this device's key set's name and chain, and the head it posts
  const takeIn = useMemo(
    () =>
      isSignedIn && isOnAccount && sessions !== undefined && endpoints.ok
        ? device?.takeIn(() => sessions.backendToken(), endpoints.value.edgeOrigin)
        : undefined,
    [isSignedIn, isOnAccount, sessions, device, endpoints],
  );
  takeInRef.current = takeIn;
  // the computer that left for the cloud keeps its folder until the cloud says it has the Sylo back (client protocol, rule 997; the home spec,
  // rule 67): the window passes that word to its agent once, only for this computer's own leave, and the agent wipes its copy
  // (core/desktop/home-back.ts)
  useEffect(() => {
    if (!DESKTOP || chat === undefined) return;
    const teller = backTeller({ back: () => chat.getSnapshot().home?.back, home: windowHome(true), who: async () => takeInRef.current?.who() });
    teller.look();
    const unsubscribe = chat.subscribe(teller.look);
    return () => {
      unsubscribe();
      teller.stop();
    };
  }, [chat]);
  // the kept calls, the call settings, your voice and the envelope, from the same connection: this device signs the consent and the envelope
  // and opens a call's recording with the session's backend token, once it is on the account (features/calls/link.ts)
  // Locked (spec 2.3.3): this phone's or computer's own check guards its copy of the lock's secret; the host is registered once the device is the account's and dropped with the session
  const lockSource = useMemo(
    () => (isSignedIn && isOnAccount && sessions !== undefined ? device?.lock?.(() => sessions.backendToken()) : undefined),
    [isSignedIn, isOnAccount, sessions, device],
  );
  useEffect(() => {
    // signed in on the account with a build that has no Locked custody: nothing will ever be registered, so say so (not before sign-in, when it is just not known yet)
    if (lockSource === undefined) {
      if (isSignedIn && isOnAccount && sessions !== undefined) noLockHost();
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // a cold start can find the session token not yet usable or the backend slow: `device()` then rejects or answers nothing, and the host is asked for again every 10 s
    // (never a tight loop) until it answers, so the Locked screens never wait on a registration that was dropped
    const attempt = () => {
      Promise.all([lockSource.device(), sharesPhone()]).then(
        ([lockDevice, shares]) => {
          if (!live) return;
          if (lockDevice === undefined) return again();
          // a phone that holds another environment's state leaves the one native copy of the lock's secret to it (lock-custody.ts)
          const where = custodyBeside(platformLockCustody(lockDevice), shares);
          if (where === undefined) return noLockHost();
          const workerPk = endpoints.ok ? lockRecipient(endpoints.value.env, keyReleaseBuildSetting(), install.pin) : undefined;
          const vault = lockVault({ device: lockDevice, records: lockSource.records, now: () => Date.now() });
          registerLockHost(nativeLockHost({ device: lockDevice, ...where, workerPk, vault, activationKey: () => liveChat()?.chat.activationKey }));
        },
        () => {
          if (live) again();
        },
      );
    };
    const again = () => {
      appLog.record("locked.world", { step: "host_retry" });
      timer = setTimeout(attempt, LOCK_HOST_RETRY_MS);
    };
    attempt();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
      registerLockHost(undefined);
    };
  }, [lockSource, endpoints, isSignedIn, isOnAccount, sessions]);
  // Locked in a browser (spec 2.3.8): the app's own core and the web login's account, and the key page's passkey as the check; the relay carries the writes that page signs
  const webKeyPage = isCompanion && companionLogin.state === "kept" ? keyPage() : undefined;
  const webLockKeys = useMemo(() => (webKeyPage === undefined ? undefined : lockedKeyPage(webKeyPage)), [webKeyPage]);
  const webLockLogin = companionLogin.state === "kept" ? companionLogin.id : undefined;
  useEffect(() => {
    if (!isCompanion || companionLogin.state === "loading") return;
    // a browser with no login to read, or whose core cannot build the lock's crypto, has no Locked: it ends in a known state, never in "checking"
    if (companionCore === undefined || webLockLogin === undefined) return noLockHost();
    let live = true;
    void Promise.all([companionCore.load(), companionCore.lockCrypto()]).then(
      ([login, crypto]) => {
        const account = login === undefined ? undefined : decodeBase64url(login.account);
        if (!live) return;
        if (crypto === undefined || account === undefined) return noLockHost();
        const workerPk = endpoints.ok ? lockRecipient(endpoints.value.env, keyReleaseBuildSetting(), install.pin) : undefined;
        // a browser with no key page lists Locked and opens it by password, read-only (spec 2.3.8)
        registerLockHost(
          webLockHost({ crypto, account, keys: webLockKeys ?? passwordOnlyKeys, workerPk, activationKey: () => liveChat()?.chat.activationKey }),
        );
      },
      () => {
        if (live) noLockHost();
      },
    );
    return () => {
      live = false;
      registerLockHost(undefined);
    };
  }, [isCompanion, companionCore, companionLogin.state, webLockKeys, webLockLogin, endpoints]);
  useEffect(() => (chat !== undefined && webKeyPage !== undefined ? linkLockedRelay(chat, webKeyPage.client) : undefined), [chat, webKeyPage]);
  const callsDevice = useMemo(
    () => (isSignedIn && isOnAccount && sessions !== undefined ? device?.calls(() => sessions.backendToken()) : undefined),
    [isSignedIn, isOnAccount, sessions, device],
  );
  useEffect(() => (chat ? linkKeptCalls(chat, callsDevice) : undefined), [chat, callsDevice]);
  const remoteGrantSource = useMemo(
    () => (isSignedIn && isOnAccount && sessions !== undefined ? device?.remote?.(() => sessions.backendToken()) : undefined),
    [isSignedIn, isOnAccount, sessions, device],
  );
  useEffect(() => (chat ? linkRemoteGrant(chat, remoteGrantSource, keptAsked(store)) : undefined), [chat, remoteGrantSource, store]);
  // the person's own model: the choice from the same connection, and what the Model page sets (features/settings/model-link.ts)
  useEffect(() => (chat ? linkModel(chat) : undefined), [chat]);
  const notifications = notificationsCore(h, {
    isSignedIn: isSignedIn && isOnAccount,
    device,
    endpoints: endpoints.ok ? endpoints.value : undefined,
    sessions,
    openThread: (kind, id, link) => taps.heard({ kind, id, ...(link === undefined ? {} : { link }) }),
    pinned: install.pin !== undefined,
    chats: RELEASE.chats,
  });
  useEffect(() => {
    notificationsRef.current = notifications;
    return () => {
      if (notificationsRef.current === notifications) notificationsRef.current = undefined;
    };
  }, [notifications]);
  // the system's permission is asked when the person signs a routine, which is the moment they chose something that notifies them, never by itself
  useEffect(() => (routines ? askWhenRoutineSigned(routines, () => notificationsRef.current) : undefined), [routines]);
  // the first time the person starts something that will want to tell them later (a task, work in a turn, a question for them), one in-app card
  // offers notifications; the system's prompt shows only if they press its button (features/chat/notice/NotifyDock.tsx), and the card never returns
  useEffect(() => (chat ? offerWhenItMatters(chat, () => notificationsRef.current, offerPlace) : undefined), [chat]);
  // in the desktop app, what the connection brings while the person isn't looking at the window is told by the system's own notifications,
  // as your Sylo then notifies no phone (features/notify/desktop-link.ts); a click opens its place as a phone's tap does
  useEffect(
    () =>
      chat && DESKTOP
        ? linkDesktopNotices(chat, {
            signins,
          })
        : undefined,
    [chat, signins],
  );
  // notification previews are always on (core/notifications/previews.ts): a device an earlier version left off goes back on
  useEffect(() => void keepPreviewsOn(DESKTOP), []);
  // the face a phone's notification draws is the creature the person chose, told to the notification module now and whenever the look changes
  useEffect(() => {
    let told: string | undefined;
    const tell = (state: Parameters<typeof characterOf>[0]) => {
      const look = characterOf(state);
      if (look !== told) {
        told = look;
        keepNoticeLook(look);
      }
    };
    tell(useOnboarding.getState());
    return useOnboarding.subscribe(tell);
  }, []);
  // the desktop's alerts for the chats with people, while there are any (below): a click on one opens the chat it told of
  const deskAlertsRef = useRef<DeskAlerts | undefined>(undefined);
  const chatClickLink = (kind: string) => (kind === "chat" ? (deskAlertsRef.current?.clickLink() ?? CHATS_LINK) : undefined);
  useEffect(() => onNotificationClick((kind) => taps.heard({ kind, id: undefined, link: desktopClickLink(kind) ?? chatClickLink(kind) })), [taps]);
  // the desktop app has no push token: it hears a device asking to join by asking the backend every 20 seconds while it is on the account, and
  // puts a sheet over the conversation for each new ask (backend API spec, rules 154 and 156; features/pairing/JoinAskSheet.tsx)
  const joinApiOrigin = endpoints.ok ? endpoints.value.apiOrigin : undefined;
  useEffect(() => {
    if (!DESKTOP || !isSignedIn || !isOnAccount || sessions === undefined || joinApiOrigin === undefined) return;
    const routes = joinNoticeRoutes({ apiOrigin: joinApiOrigin, backendToken: () => sessions.backendToken() });
    const watch = new JoinAskWatch({
      newest: routes.newest,
      none: () => joinAsk.cleared(),
      heard: (at) =>
        heardOnDesktop(at, {
          place: () => placeForCode().place,
          looking: () => typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus(),
          show: (notice) => void showDesktopNotice(notice),
          name: chatRef.current?.getSnapshot().profile?.name,
        }),
    });
    watch.start();
    return () => watch.stop();
  }, [isSignedIn, isOnAccount, sessions, joinApiOrigin]);
  // a report needs no device on the account, only a session: one stuck before the chat can still say so. A browser's companion session
  // reaches the backend for this and billing alone (backend API spec, rules 134 and 177)
  // a report carries what the person typed: on a pinned install it waits for a proof of its own
  const reportSend = useMemo(() => gate?.proving(feedbackFetch), [gate]);
  const feedback = feedbackSenderOf(h, endpoints.ok ? endpoints.value : undefined, isCompanion ? companionTokens : sessions, reportSend);
  // the person's lists at their Sylo (core/people/contacts-client.ts): read and changed through one client for each chat, where the build
  // keeps contacts (`RELEASE.peers`); a companion's connection is refused each frame of them (client protocol, rule 1113), so it gets none
  const contacts = useMemo(() => (RELEASE.peers && !isCompanion && chat !== undefined ? new ContactsClient(chat) : undefined), [chat, isCompanion]);
  useEffect(() => (contacts === undefined ? undefined : () => contacts.dispose()), [contacts]);
  // the person's own blocks, standing and Terms record (core/people): each write is signed by this device, so only once it is on the account;
  // a block or an unblock tells the Sylo once the backend took it (core/people/told-blocks.ts, rule 1113), and nudges the account's own
  // object to ask the backend again where this device has chats (`chats` below; chats spec, rule 25)
  const freshRef = useRef<(() => void) | undefined>(undefined);
  const people = useMemo(() => {
    const backend = isSignedIn && isOnAccount && sessions !== undefined ? device?.people?.(() => sessions.backendToken()) : undefined;
    return backend !== undefined && contacts !== undefined
      ? blocksTellSylo(
          backend,
          () => contacts,
          () => freshRef.current?.(),
        )
      : backend;
  }, [isSignedIn, isOnAccount, sessions, device, contacts]);
  // the contact pins handed to the Sylo after a move home or back, a fresh cloud object or a rotation (core/people/pin-keeper.ts): on a full
  // device alone, which `pins` gives only where the build keeps contacts
  const pinSource = useMemo(
    () => (isSignedIn && isOnAccount && sessions !== undefined && !isCompanion ? device?.pins?.(() => sessions.backendToken()) : undefined),
    [isSignedIn, isOnAccount, sessions, device, isCompanion],
  );
  // the contacts whose keys the keeper finds not to match, which their pages say
  const mismatched = useMemo(() => (pinSource === undefined ? undefined : new Mismatched()), [pinSource]);
  // what the chats ask of whichever pin keeper there is (core/people/pin-follows.ts)
  const follows = useMemo(() => (RELEASE.chats ? new PinFollows() : undefined), []);
  useEffect(
    () => startPinKeeper({ keeps: RELEASE.peers, chat, client: contacts, source: pinSource, mismatched, follows }),
    [chat, contacts, pinSource, mismatched, follows],
  );
  const peoplePlace = Platform.OS === "ios" || Platform.OS === "android" ? "phone" : DESKTOP ? "desktop" : "web";
  // a browser's key page, as its chats reach it: whether it holds a web device, kept current here, so a page set up or signed out makes its chats anew;
  // a lock and an unlock are the chats' own to follow (chats spec, rule 55.2)
  const onWebKeys = useCallback((listener: () => void) => webKeyPage?.client.onState(listener) ?? (() => undefined), [webKeyPage]);
  const webKeyState = useExternal(
    onWebKeys,
    useCallback((): KeyPageState | undefined => webKeyPage?.client.state, [webKeyPage]),
  );
  const isWebPaired = webKeyState === "locked" || webKeyState === "unlocked";
  // nobody's keys are found not to match in a browser, which keeps no pins (rule 55.4)
  const webMismatched = useMemo(() => new Mismatched(), []);
  const webAccount = companionLogin.state === "kept" ? companionCore : undefined;
  // a browser's chats, behind `RELEASE.chatsWeb` too: a web device the person gave its chats, its keys in its key page (core/chats/web-chats.ts); the line
  // and the cards it reads from the backend with the web login's session, its chain the one its login's pin verified, its core the page's own
  const webSource = useMemo(() => {
    const apiOrigin = endpoints.ok ? endpoints.value.apiOrigin : undefined;
    // a plain tab, whose key page holds no device, has none (core/chats/web-chats.ts holds to it too)
    if (!RELEASE.chatsWeb || !isWebPaired || webKeyPage === undefined || webAccount === undefined || companionTokens === undefined || apiOrigin === undefined) {
      return undefined;
    }
    const target = { origin: apiOrigin, backendToken: () => companionTokens.backendToken() };
    const record = (account: Uint8Array) => readOwnRecord(target, account).catch(() => undefined);
    return () =>
      webChatsSource({
        keyPage: keyPageOf(webKeyPage.client),
        account: async () => {
          const login = await webAccount.load().catch(() => undefined);
          return login === undefined ? undefined : decodeBase64url(login.account);
        },
        core: () => webAccount.lockCrypto(),
        chain: async () => {
          const [core, own] = await Promise.all([webAccount.lockCrypto(), webAccount.ownChain()]);
          return core === undefined || own === undefined ? undefined : webChainOf(core, own);
        },
        line: async (account) => {
          const read = await record(account);
          return read?.ok === true ? read.line : undefined;
        },
        talkCard: async (account) => {
          const read = await record(account);
          return read?.ok === true ? (read.talk ?? "none") : undefined;
        },
        edgeOrigin: endpoints.ok ? endpoints.value.edgeOrigin : "",
      });
  }, [webKeyPage, webAccount, companionTokens, endpoints, isWebPaired]);
  const isWebChats = peoplePlace === "web" && webSource !== undefined;
  // the person's chats with other people (core/chats/chats.ts), behind `RELEASE.chats`: on a phone, in the desktop app's window only behind
  // `RELEASE.chatsDesktop` too and on a Mac from macOS 26 alone, in a browser only behind `RELEASE.chatsWeb` too and only as a web device given them,
  // and never in a plain companion
  const chats = useMemo(
    () =>
      follows === undefined || (mismatched === undefined && !isWebChats)
        ? undefined
        : chatsHere({
            enabled: RELEASE.chats && (isWebChats ? isCompanion : isSignedIn && isOnAccount && !isCompanion),
            desktop: RELEASE.chatsDesktop && WINDOW_HOLDS_CHATS,
            web: RELEASE.chatsWeb,
            place: peoplePlace,
            source: () =>
              isWebChats
                ? webSource?.()
                : sessions === undefined || !endpoints.ok
                  ? undefined
                  : device?.chats?.(() => sessions.backendToken(), endpoints.value.edgeOrigin),
            // the desktop window and a browser offer their pass or proof as a subprotocol, as neither sets a socket's header (chats spec, rules 37 and 55.7)
            open: DESKTOP || isWebChats ? openWindowSocket : openPhoneSocket,
            presence: appPresence,
            follow: follows.follow,
            mismatched: (isWebChats ? webMismatched : mismatched) ?? webMismatched,
          }),
    [follows, mismatched, webMismatched, isWebChats, webSource, isSignedIn, isOnAccount, isCompanion, peoplePlace, sessions, endpoints, device],
  );
  useEffect(() => chats?.start(), [chats]);
  // the nudge after a block, an unblock or a removal: only where there are chats, so never in a plain companion; a browser with chats blocks and removes
  // nobody, so never sends it either (chats spec, rules 25 and 55.4)
  freshRef.current = chats === undefined ? undefined : () => chats.fresh();
  // linking two people (core/people/people.ts): on a phone it makes and joins invites and completes links at start; the desktop app removes
  // and blocks; a web device reads alone (people spec, rule 51). Behind `RELEASE.people`; never in a companion
  const contactsRef = useRef(contacts);
  contactsRef.current = contacts;
  const links = useMemo(() => {
    const source = isSignedIn && isOnAccount && sessions !== undefined && !isCompanion ? device?.links?.(() => sessions.backendToken()) : undefined;
    if (source === undefined || !endpoints.ok) return undefined;
    return createPeople({
      enabled: RELEASE.people,
      place: peoplePlace,
      ...source,
      store,
      linkHost: linkHostFor(endpoints.value.env),
      photos: photoShelf,
      client: () => contactsRef.current,
      ...(chat === undefined ? {} : { chat }),
      ...(mismatched === undefined ? {} : { mismatched }),
      ...(chats === undefined ? {} : { keepListed: (account: string) => chats.keepListed(account), fresh: () => chats.fresh() }),
    });
  }, [isSignedIn, isOnAccount, sessions, device, isCompanion, peoplePlace, endpoints, store, chat, mismatched, chats]);
  useEffect(() => links?.start(), [links]);
  // in the desktop app's window, a new message from a person or a group shows the system's own notification while the app runs, as a phone's push would
  // (features/people-chats/desk-alerts.ts; chats spec, rule 54): only where the window has chats, which `RELEASE.chatsDesktop` decides
  useEffect(() => {
    if (!DESKTOP || chats === undefined) return;
    const alerts = deskAlertsHere(chats, links);
    deskAlertsRef.current = alerts;
    return () => {
      alerts.stop();
      if (deskAlertsRef.current === alerts) deskAlertsRef.current = undefined;
    };
  }, [chats, links]);
  // the alert keys of the person's chats (core/notifications/alert-keys.ts), for the code that draws a chat's alert on this phone: in a build where chats are open
  // and that code is there, made again when the contacts change and when the app comes forward, and held by the notifications core, which wipes them at
  // sign-out (every other way out of a session wipes them too: wipeNoticeKeys)
  useEffect(() => {
    // an install pinned to a person's server gets no push at all, so none either: there is no notifications core
    const host = chats === undefined || notifications === undefined ? undefined : alertKeysHere(RELEASE.chats);
    if (chats === undefined || notifications === undefined || host === undefined) return;
    // the contacts' changes, and a group's (its name, members, own names, or the person's alerts for it: rule 388)
    const onChange = (listener: () => void): (() => void) => {
      const stops = [chats.onAlertChange(listener), ...(links === undefined ? [] : [links.subscribe(listener)])];
      return () => {
        for (const stop of stops) stop();
      };
    };
    const keeper = keepAlertKeys(host, { item: () => chats.alertItem(), onChange }, (failure) => appLog.record("push.alert_keys", { failure }));
    notifications.holdAlertKeeper(keeper);
    const foreground = AppState.addEventListener("change", (state) => {
      if (state === "active") keeper.refresh();
    });
    return () => {
      foreground.remove();
      keeper.stop();
    };
  }, [chats, links, notifications]);
  // what the screens may say of the account's talk keys (core/people/talk-words.ts): nothing while chats are closed
  const talk = useMemo(
    () => (RELEASE.chats && isSignedIn && isOnAccount && sessions !== undefined && !isCompanion ? device?.talk?.(() => sessions.backendToken()) : undefined),
    [isSignedIn, isOnAccount, sessions, device, isCompanion],
  );
  // the requests and questions between two people, as cards in the main chat (features/people/requests): held for as long as the chat's connection is this session's
  const reportEnv = endpoints.ok ? endpoints.value.env : undefined;
  const requests = useMemo(
    () =>
      contacts !== undefined && chat !== undefined && reportEnv !== undefined
        ? createRequestDeck(new RequestsClient(chat), contacts, { reader: () => openCrypto(reportEnv) })
        : undefined,
    [chat, contacts, reportEnv],
  );
  useEffect(() => (requests === undefined ? undefined : () => requests.dispose()), [requests]);
  useEffect(() => (requests === undefined || links === undefined ? undefined : requests.withPeople(links)), [requests, links]);
  // this device's side of a sealed view of a task in the person's own Chrome: made once this device is on the account
  const [deviceSealedView, setSealedView] = useState<SealedViewDevice | undefined>(undefined);
  // a browser's web login watches the person's own Chrome as well: its session key signs the offer under its grant (core/companion/view-device.ts)
  const companionSealedView = useMemo(
    () => (companionCore !== undefined && companionLogin.state === "kept" ? companionCore.sealedView() : undefined),
    [companionCore, companionLogin.state],
  );
  const sealedView = isCompanion ? companionSealedView : deviceSealedView;
  useEffect(() => {
    if (!isSignedIn || !isOnAccount || sessions === undefined || device?.sealedView === undefined) {
      sealedViewRef.current = undefined;
      setSealedView(undefined);
      return;
    }
    let current = true;
    void device
      .sealedView(() => sessions.backendToken())
      .then(
        (made) => {
          if (current) {
            sealedViewRef.current = made;
            setSealedView(made);
          }
        },
        () => undefined,
      );
    return () => {
      current = false;
    };
  }, [device, isSignedIn, isOnAccount, sessions]);
  // joining through another device needs no session, and signs in with the one it claims (only the signed-in user's, once signed in);
  // adding a device needs this one on the account
  const pairingDevices = useMemo(() => device?.pairing(), [device]);
  const pairing = useMemo((): PairingSources | undefined => {
    const apiOrigin = endpoints.ok ? endpoints.value.apiOrigin : undefined;
    if (pairingDevices === undefined || !endpoints.ok || apiOrigin === undefined) return undefined;
    const linkHost = linkHostFor(endpoints.value.env);
    const backendToken = isSignedIn && isOnAccount && sessions !== undefined ? () => sessions.backendToken() : undefined;
    // where the build reads the account's line, an approval that changes who may hand the account on is made with its statement
    const takeLine = backendToken === undefined ? undefined : device?.line(backendToken);
    // signed in to an account this device isn't on yet: as its code shows, it asks the account's devices to look (backend API spec, rule 154)
    const askDevices =
      isSignedIn && !isOnAccount && sessions !== undefined
        ? () => joinNoticeRoutes({ apiOrigin, backendToken: () => sessions.backendToken() }).ask()
        : undefined;
    return {
      devices: pairingDevices,
      apiOrigin,
      edgeOrigin: endpoints.value.edgeOrigin,
      ...(linkHost === undefined ? {} : { linkHost }),
      ...(backendToken === undefined ? {} : { backendToken, edgeToken: token }),
      ...(sessionUser === undefined ? {} : { signedInAs: sessionUser }),
      ...(askDevices === undefined ? {} : { askDevices }),
      ...(takeLine === undefined ? {} : { takeLine }),
      signIn: (credential) => {
        useOnboarding.getState().set({ recoveryAnswered: true });
        signIn(credential);
      },
      fetch: send,
      // a device or a browser this one approved is in the list at once, not at its next read, and its notice is for others to see
      changed: (id) =>
        void devices?.refresh().then(
          () => devices.seen(id),
          () => undefined,
        ),
    };
  }, [pairingDevices, endpoints, isSignedIn, isOnAccount, sessions, sessionUser, signIn, send, devices, device]);

  // the chat screen reads our own chat store: it mirrors this connection for as long as it's open. What it keeps on the device is stamped
  // with the account; a dev token names nobody, so every dev user is one
  const account = companionLogin.state === "kept" ? companionLogin.user : (chatAccountOf(loaded?.credential) ?? "dev");
  // the run book first: a chat drawn from what was kept draws its finished tasks in its first frame (features/things/kept-runs.ts), not a frame later
  useEffect(() => (chat ? linkRuns(chat, Date.now, liveJournal, RUN_KEEPER, BROWSER_RECORDS) : undefined), [chat]);
  useEffect(() => (chat ? linkChat(chat, account) : undefined), [chat, account]);
  // the Vault's screens read the vault on this device while there is one (features/vault/live.ts)
  useEffect(() => (vault ? linkVault(vault) : undefined), [vault]);
  // and the Wallet the card store on this device (features/vault/live-cards.ts)
  useEffect(() => (cards ? linkCards(cards) : undefined), [cards]);
  // the device list takes your Sylo's live list and each removal it tells from the same connection (core/devices/use-devices.ts)
  useEffect(() => (chat && devices ? linkDevices(chat, devices) : undefined), [chat, devices]);
  // Things reads the same connection's background runs, for as long as it's open (features/things/run-link.ts)
  // Mepedia reads and changes the notes your Sylo keeps over the same connection (features/mepedia/noted/live-link.ts)
  useEffect(() => (chat ? linkNotes(chat, (error) => reportError(error, "mepedia.article"), personName) : undefined), [chat]);
  // The person's setting for what their Sylo keeps comes over it as well: its own page changes it, and Mepedia's sentence and Chat's
  // receipts read it (features/mepedia/keeping/live-link.ts)
  useEffect(() => (chat ? linkKeeping(chat) : undefined), [chat]);
  // and so does the answer to Rebuild Mepedia, on its page (features/mepedia/rebuild/live-link.ts)
  useEffect(() => (chat ? linkRebuild(chat) : undefined), [chat]);
  // and so do the nightly tidy's cards (features/mepedia/dreams/live-link.ts)
  useEffect(() => (chat ? linkDreams(chat) : undefined), [chat]);
  // Sylo's personality, Your Sylo → Customize → Soul, is read and changed over it too (features/sylo/customize/soul)
  useEffect(() => (chat ? linkSoul(chat) : undefined), [chat]);
  // and the person's autonomy level: onboarding's last step sets it, Settings and Your Sylo change it (features/autonomy/live-link.ts)
  useEffect(() => (chat ? linkAutonomy(chat) : undefined), [chat]);
  // a browser's web login shows a Vault step by that level (features/chat/cards/browser/vault-step.ts)
  useEffect(() => (chat ? bindVault(chat) : undefined), [chat]);
  // Chat's receipts for what your Sylo noted, changed or forgot in a reply come over it too (features/chat/noted/live-link.ts)
  useEffect(() => (chat ? linkReceipts(chat) : undefined), [chat]);
  // and its receipts for the Mepedia pages your Sylo writes in a reply (features/chat/noted/page-receipts-link.ts)
  useEffect(() => (chat ? linkPageReceipts(chat) : undefined), [chat]);
  // and its receipts for the details your Sylo keeps for the person (features/chat/noted/detail-receipts-link.ts)
  useEffect(() => (chat ? linkDetailReceipts(chat) : undefined), [chat]);
  // and the to-dos and reminders the server saved in a reply (features/chat/noted/todo-receipts-link.ts)
  useEffect(() => (chat ? linkTodoReceipts(chat) : undefined), [chat]);
  // An export's file holds the whole account: one left in the cache goes when a session starts and ends, and an export packing at a
  // sign-out stops (features/settings/data/live-download.ts)
  useEffect(() => (chat ? linkDownload() : undefined), [chat]);
  // Where the person has just set their Sylo up, Chat opens with your Sylo writing first: asked for once onboarding is over
  // (features/onboarding/greeting.ts)
  useEffect(() => (chat ? linkGreeting(chat) : undefined), [chat]);
  // The person's sticker book comes over it too: the book and the celebrations read it, and a kept card or a claim goes
  // back over it (features/stickers/live-link.ts)
  useEffect(() => (chat ? linkStickers(chat) : undefined), [chat]);
  // and the voice messages it sends, and the clips of those it plays (features/voice)
  useEffect(() => (chat ? linkVoice(chat) : undefined), [chat]);
  // the stills of the person's cloud browser tasks come from the chat while a screen shows them, and are opened with this device's keys: held in
  // memory only, gone with the chat (core/browser/thumbs.ts). A browser under the web switch holds no keys, so asks for none
  useEffect(() => (chat && exports ? linkTaskThumbs(chat, () => exports.device()) : undefined), [chat, exports]);
  // and so are the closed tasks' last pages at near full size, asked for as the closed live view opens (core/browser/stills.ts)
  useEffect(() => (chat && exports ? linkTaskStills(chat, () => exports.device()) : undefined), [chat, exports]);
  // the pictures of the person's pages come from the chat, and go with it (features/mepedia/pictures)
  useEffect(() => (chat ? linkPictures(chat) : undefined), [chat]);
  // Where the guided start stands comes over it too: the cards in the conversation draw their step from it (features/chat/onboarding)
  useEffect(() => (chat ? linkOnboarding(chat) : undefined), [chat]);
  // and so does the person's to-do list: Tasks reads it, and a tick or a move goes back over it (features/things/live-todos-link.ts)
  useEffect(() => (chat ? linkTodos(chat) : undefined), [chat]);
  // and the reminders it keeps, which Tasks lists and the person cancels from there (features/things/live-reminders-link.ts)
  useEffect(() => (chat ? linkReminders(chat) : undefined), [chat]);
  // and so does the journal: Your Sylo's Journal tab reads it, and the entries and summaries come as they are written (features/sylo/journal/live-link.ts)
  useEffect(() => (chat ? linkJournal(chat) : undefined), [chat]);
  // and its first page is read once the connection is open, so Your Sylo opens with its days (features/sylo/journal/warm.ts)
  useEffect(
    () =>
      chat
        ? warmJournal(chat, {
            load: () => void useJournalItems.getState().warm(),
            after: (ms, run) => {
              const timer = setTimeout(run, ms);
              return () => clearTimeout(timer);
            },
          })
        : undefined,
    [chat],
  );
  // the vault's events (a login or card added, changed or removed) go to your Sylo's Activity log from a full device alone (rule 654)
  useEffect(() => {
    if (chat === undefined || isCompanion) {
      return undefined;
    }
    setVaultAudit({ emit: (event) => void chat.sendAudit(event) });
    return () => setVaultAudit(NO_AUDIT);
  }, [chat, isCompanion]);
  // this device's own diagnostic log goes to the person's Sylo over it, from a companion's connection too (core/diagnostics/log-upload.ts)
  useEffect(() => (chat ? linkClientLog(chat, account) : undefined), [chat, account]);
  // the Computer tab's earlier browser tasks are this chat's person’s: gone when the chat is, so the next person to sign in starts empty
  useEffect(
    () =>
      chat
        ? () => {
            useBrowserRecords.getState().reset();
            useTaskThumbs.getState().reset();
            forgetTaskStills();
          }
        : undefined,
    [chat],
  );
  // so is the person's Activity log (Settings → Data controls → Activity)
  useEffect(() => (chat ? () => useActivity.getState().reset() : undefined), [chat]);
  // and the notes its Sylo keeps on working with them (Settings → What your Sylo learned)
  useEffect(() => (chat ? () => useLearned.getState().reset() : undefined), [chat]);
  // so are the person's details (Settings → Personal Info), and the list pushed after any change is heard for as long as the chat lasts
  useEffect(() => {
    if (!chat) return undefined;
    const unlink = linkDetails(chat);
    return () => {
      unlink();
      useDetails.getState().reset();
    };
  }, [chat]);

  const guest = useExternal(onGuestChange, isGuest);
  useEffect(() => {
    useSession.setState({
      guest,
      loaded: loaded !== undefined,
      companion: isCompanion ? companionLogin : undefined,
      companionCore,
      cacheSettled: isCompanion ? companionCacheTried : true,
      problem: endpoints.ok ? null : endpoints.problem,
      endpoints: endpoints.ok ? endpoints.value : null,
      client,
      identity,
      credential: loaded?.credential,
      profile: loaded?.profile,
      gate: phone.gate,
      phoneCheck: phone.gate === "step" ? phone.check : undefined,
      verified: phone.verified,
      readAccount,
      billing,
      chat,
      edgeToken: isCompanion ? undefined : chatInput?.token,
      hostDevice: isCompanion || device === undefined || chatInput === undefined ? undefined : () => device.hostDevice(),
      standing,
      recovery,
      connect,
      custom,
      routines,
      unlockLog,
      vault,
      signins,
      cards,
      pays,
      deletion,
      exports,
      notifications,
      feedback,
      people,
      links,
      talk,
      chats,
      requests,
      sealedView,
      pairing,
      devices,
      backups,
      takeIn,
      signInAgain,
      returning,
      signIn,
      signOut,
      meet,
    });
  }, [
    guest,
    loaded,
    isCompanion,
    companionLogin,
    companionCore,
    companionCacheTried,
    endpoints,
    client,
    identity,
    phone.gate,
    phone.check,
    phone.verified,
    readAccount,
    billing,
    chat,
    chatInput,
    device,
    standing,
    recovery,
    connect,
    custom,
    routines,
    unlockLog,
    vault,
    signins,
    cards,
    pays,
    deletion,
    exports,
    notifications,
    feedback,
    people,
    links,
    talk,
    chats,
    requests,
    sealedView,
    pairing,
    devices,
    backups,
    takeIn,
    signInAgain,
    returning,
    signIn,
    signOut,
    meet,
  ]);
}

// development's fast refresh replaces this module: the old owner's run ends with it, so refreshes do not stack owners
declare const module: { hot?: { dispose(callback: () => void): void } } | undefined;
if (typeof module !== "undefined") module.hot?.dispose(() => sessionOwner.dispose());

/**
 * A leave that stopped at its devices: the device's code (`rotation_kept` for a key rotation not seen through), how many leaves in a row
 * stopped, whether leaving anyway is offered for it, and what a kept rotation puts at stake (this-device.ts `RotationStake`).
 */
export interface LeaveStopped {
  readonly code: string;
  readonly stops: number;
  readonly anyway: boolean;
  readonly stake: RotationStake;
}

/** An error's code, as the device's errors carry one; "failed" for anything else. */
function codeOf(error: unknown): string {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : "failed";
}
