import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { AppState, Platform } from "react-native";
import { accountOf, type Enroll, sessionOf } from "../auth/session-tokens.ts";
import { type BackupsSource, listPackages } from "../backups/packages.ts";
import type { SealedViewDevice } from "../browser/sealed.ts";
import { deviceCacheSealer } from "../cache/device-sealer.ts";
import type { CacheSealer } from "../cache/sealed-cache.ts";
import { readBlob } from "../calls/blobs.ts";
import type { CallsDevice } from "../calls/device.ts";
import { wipeChatsOf } from "../chats/chat-shelf.ts";
import { namedApp, ownApplicationId } from "../config/build-identity.ts";
import { keyReleaseBuildSetting } from "../config/build-settings.ts";
import type { Environment } from "../config/endpoints.ts";
import { type ConnectDevice, connectDevice } from "../connect/accounts.ts";
import { ConnectionLabels } from "../connect/labels.ts";
import type { DeletionSource } from "../deletion/deletion-core.ts";
import { sweepKept } from "../deletion/kept.ts";
import type { TakeInSource } from "../desktop/home-commands.ts";
import { devicesRoutes } from "../devices/backend.ts";
import type { DevicesSource } from "../devices/devices-core.ts";
import { removedAt } from "../devices/removed.ts";
import { appLog } from "../diagnostics/app-log.ts";
import type { ExportSource } from "../export/export-core.ts";
import { type AlertCandidate, alertCandidate } from "../notifications/alert-keys.ts";
import { type PushDevice, pushDevice } from "../notifications/push-device.ts";
import type { PairingDevices } from "../pairing/devices.ts";
import { type PeopleBackend, peopleBackend } from "../people/backend.ts";
import { contactOf } from "../people/contact-store.ts";
import { contactNotes, heldTalk } from "../people/contact-talk.ts";
import { FurthestPins } from "../people/furthest-pins.ts";
import { JoinedLinks } from "../people/joined-links.ts";
import { noteBeforeFirst } from "../people/line-over.ts";
import { recordPrompt } from "../people/line-words.ts";
import type { LinksContext } from "../people/link-context.ts";
import { CONTACT_KIND, parseContact, readKind } from "../people/link-records.ts";
import { linkRoutes } from "../people/links-backend.ts";
import {
  type LineReader,
  type OnLine,
  type Published,
  type PublishInput,
  publishRecord,
  readFirstKept,
  readOwnRecord,
  type TakenLine,
  takeLine,
} from "../people/own-line.ts";
import { forgetPeopleNotes } from "../people/people-notes.ts";
import { pinnedLines } from "../people/pin-history.ts";
import { type PinSource, pinSource, readPins } from "../people/pin-keeper.ts";
import { TalkKeeper } from "../people/talk-keeper.ts";
import type { TalkDevice, TalkLook } from "../people/talk-keys.ts";
import { lookAndNote, lookAtOwedAndNote, noteInChats, owedToChats } from "../people/talk-owed.ts";
import { talkRoutes, talkWrapRoutes, writeTalkOff } from "../people/talk-routes.ts";
import { keepTalkWraps, postTalkWraps, takeChatsBack } from "../people/talk-wraps.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import { type BackendTarget, fetchChain, postHead } from "../recovery/backend.ts";
import { type PlatformKitStore, savedKit } from "../recovery/kit-store.ts";
import { createRecovery, type Recovery } from "../recovery/recovery.ts";
import { reportSaveFailure } from "../recovery/save-report.ts";
import { standingAccount } from "../recovery/standing.ts";
import { placeOf } from "../rotation/standing.ts";
import { depositRecipient, receiptKeySet } from "../routines/key-set.ts";
import { type RoutineDevice, routineDevice } from "../routines/routine-device.ts";
import type { ServerCore } from "../server/core.ts";
import type { Pin } from "../server/pin.ts";
import { LogKeeper } from "../unlock-log/keeper.ts";
import type { UnlockLogChat, UnlockLogSource } from "../unlock-log/unlock-log-core.ts";
import { deviceVaultCopy } from "../vault/device-copy.ts";
import { type VaultRecords, vaultRecords } from "../vault/records.ts";
import type { CardInput } from "../vault/use-cards.ts";
import type { VaultCoreInput } from "../vault/vault-core.ts";
import { AppDevice, type Custody, type DeviceSigner, DeviceUnavailable, type HostDeviceView, type JoiningDevice } from "./app-device.ts";
import { chainAccount } from "./chain-account.ts";
import { CurrentDevice } from "./current-device.ts";
import { seeCustody } from "./custody-state.ts";
import { takeEarlyOpen } from "./early-open.ts";
import { type DevicePlatform, devicePlatform, deviceProblemOf, type EnrollResult, enrollDevice, type FetchFn } from "./enroll.ts";
import { hostFollowed } from "./host-followed.ts";
import { deviceMakingReport, type MakingReport } from "./making.ts";
import { reportMoveFailure, reportOpenFailure, reportScopesFailure, reportSetAside } from "./move-report.ts";
import type { ChatsSource } from "./phone-chats.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes platform-kit.native.ts on phones and platform-kit.ts on the web.
import { platformKit } from "./platform-kit";
import type { RemoteGrantDevice } from "./remote-grant.ts";
import { DEVICE_KEY, SPARE_KEY, shelve, shelved, slotsOf, unshelve } from "./shelf.ts";
import { appendIntent, unlockLog } from "./unlock-log.ts";

/** This device's part in phone calls for the signed-in session: undefined from `device()` while it isn't the session's account's. */
export interface CallsSource {
  device(): Promise<CallsDevice | undefined>;
}

/** This device's part in turning Remote on and off for the signed-in session: undefined from `device()` while it isn't the session's account's. */
export interface RemoteGrantSource {
  device(): Promise<RemoteGrantDevice | undefined>;
}

/** This device's keys and what they're used for at sign-in, opened once, on first use. */
export interface ThisDevice {
  /**
   * The identity key a sign-in names, base64url, or undefined where this device can't enroll: this device's, or, once it is in use on an
   * account, the spare's, which starts the account of a person who has none.
   */
  identity(): Promise<string | undefined>;
  readonly enroll: Enroll;
  /**
   * Makes the device this phone keeps for `account` (base64url) the current one, setting the current one aside for its own account: true when
   * this device is that account's now, false when the phone keeps none for it, which then joins with the recovery words. One another device
   * removed is taken only when the phone keeps no other for the account.
   */
  useAccount(account: string): Promise<boolean>;
  /**
   * Whether another device removed this one, as the chain it verified told it (core/devices/removed.ts). Never one that made a rotation it still has
   * to see through, or that its own rotation kept: that is the account's device under a new id.
   */
  isRemoved(): Promise<boolean>;
  /**
   * What signs sessions for your Sylo, writing each intent to the Unlock Log with the person's backend token, and approvals of its cards, or
   * undefined where this device can't sign, or isn't the account's the token names: a sealed Sylo then stays asleep for it.
   */
  signer(backendToken: (() => Promise<string>) | undefined): Promise<DeviceSigner | undefined>;
  /** The account this device's chain is, or undefined where it can't run the crypto core. */
  account(): Promise<Uint8Array | undefined>;
  /**
   * The core's part for a proof of the pinned server on the open device's own instance, so a proof that marks it marks this device (crypto objects spec,
   * rule 369); undefined while none is open.
   */
  serverCore(): ServerCore | undefined;
  /**
   * What the Mac's own host signs as (client protocol, rule 972): this device's keys' tag and the newest head it verified, or undefined for a
   * device whose keys the page holds, or one another device removed.
   */
  hostDevice(): Promise<HostDeviceView | undefined>;
  /**
   * This device's side of a sealed view of a task in the person's own Chrome, with the person's backend token: its offers are signed with the
   * biometric key to the extension key of a `hands` grant this device made. Undefined where this build has no backend or the session is not
   * this device's account's.
   */
  sealedView?(backendToken: () => Promise<string>): Promise<SealedViewDevice | undefined>;
  /**
   * Recovery words with the person's backend token: shown here when this device holds the account's root key, or entered here to join the
   * account. `onJoined` hears when it joined. Undefined where this build has no backend.
   */
  recovery(backendToken: () => Promise<string>, onJoined: () => void): Recovery | undefined;
  /**
   * This device's part in the person's connected accounts, with their backend token: the `connectors` epoch it makes sure of before connecting
   * one, and reading their connections. Undefined where this build has no backend.
   */
  connections(backendToken: () => Promise<string>): ConnectDevice | undefined;
  /**
   * This device's part in routines, with the person's backend token and the edge's origin: routine intents for cards, their deposits sealed to
   * the key-release Worker's key this build carries, renewals and cancel statements. Undefined where this build has no backend.
   */
  routines(backendToken: () => Promise<string>, edgeOrigin: string): RoutineDevice | undefined;
  /**
   * Reading the person's Unlock Log with their backend token: opened and checked in the crypto core, receipts checked with the key set this
   * build carries, the receipt chain's head from the chat when there is one. Undefined where this build has no backend.
   */
  unlockLog(backendToken: () => Promise<string>, chat: UnlockLogChat | undefined): UnlockLogSource | undefined;
  /**
   * Reading the person's whole account for "Download your data", with their backend token: this device, only when it is the session's
   * account's, opens each record with its own keys. Read-only: it signs nothing and writes nothing. Undefined where this build has no backend.
   */
  exports(backendToken: () => Promise<string>): ExportSource | undefined;
  /**
   * Backups, for a Sylo that lives on a computer (home spec, rules 45 and 46), with the person's backend token: whether this device's verified
   * chain names a home, and the account's package blobs the backend stores (backend API spec, rule 168), which open nothing. Undefined where
   * this build has no backend.
   */
  backups(backendToken: () => Promise<string>): BackupsSource | undefined;
  /** Lets go of the device this run opened: its keys leave the core's memory and nothing it stored changes (the install is being rebuilt). */
  close(): Promise<void>;
  /**
   * Erases every device this store keeps, with its keys: the current one, the spare and each one set aside. For leaving a server the person
   * chose, whose namespace the store is. A device that keeps a rotation it hasn't seen through refuses, as every erase but an account's deletion
   * refuses it, and this rejects there with that device and everything after it kept, so the leave stops.
   */
  forgetHere(): Promise<void>;
  /**
   * Leaving the server anyway, once `forgetHere` stopped and the person confirmed it on this phone (session/owner.ts `leaveServerAnyway`):
   * the same devices in the same order, each erased with its keys, a kept rotation's new key included; one that doesn't open is erased by the
   * tag its record names (AppDevice.forgetUnopened). Only a record that doesn't read leaves keys behind. Rejects, with the rest kept, where a
   * record can't be erased.
   */
  forgetHereAnyway(): Promise<void>;
  /**
   * What leaving anyway would put at stake, read from every device this store keeps without opening one: the worst of their kept rotations
   * (AppDevice.rotationStake), or "none" where none keeps one.
   */
  rotationStake(): Promise<RotationStake>;
  /**
   * Taking this account's Sylo in on this computer, in the desktop app (features/onboarding/where/host.ts): this device's key set's name and
   * the account's chain, both public, and posting the head the computer signed with the person's backend token, then sending it to the
   * account's objects. Only while this device is the session's account's; undefined where this build has no backend.
   */
  takeIn(backendToken: () => Promise<string>, edgeOrigin: string): TakeInSource | undefined;
  /**
   * What seals and opens this device's own cache of the person's data (core/cache), with keys that never leave the crypto core, or undefined
   * where it can't run the core, holds no device, or can't say now whether it was removed. `removed` when it knows that another device removed it. Opening the
   * device is local: nothing is asked of the network.
   */
  cache(): Promise<CacheSealer | "removed" | undefined>;
  /**
   * This device's part in phone calls, with the person's backend token: the voice consent and the Transcendence envelope it signs, and a kept
   * call's recording read and opened here, only while this device is the session's account's. Undefined where this build has no backend.
   */
  calls(backendToken: () => Promise<string>): CallsSource | undefined;
  /** This device's part in turning Remote on and off, with the person's backend token. Undefined where this build has no backend. */
  remote?(backendToken: () => Promise<string>): RemoteGrantSource | undefined;
  /** This device's push token at the backend, with the person's backend token. Undefined where this build has no backend. */
  push(backendToken: () => Promise<string>): PushDevice | undefined;
  /**
   * The person's own blocks, standing and Terms record at the backend (core/people), each write signed by this device while it is the session's
   * account's, with the person's backend token. Undefined where this build has no backend.
   */
  people?(backendToken: () => Promise<string>): PeopleBackend | undefined;
  /**
   * What the pin keeper works with (core/people/pin-keeper.ts), with the person's backend token: this device while it is the session's
   * account's full device, the `core` records, and a contact's record. Undefined where this build keeps no contacts (`RELEASE.peers` off) or
   * has no backend.
   */
  pins?(backendToken: () => Promise<string>): PinSource | undefined;
  /**
   * What linking two people works with (core/people/people.ts), with the person's backend token: this device while it is the session's
   * account's full device, the link routes, the blocks, the `core` records, a contact's record and the account's first id as this device
   * remembers it. Undefined where this build keeps no contacts (`RELEASE.peers` off) or has no backend.
   */
  links?(backendToken: () => Promise<string>): LinksSource | undefined;
  /**
   * This device for its notice keys (core/notifications/notice-keys.ts), with the person's backend token: it opens only while this device is the
   * session's account's, so one account's keys are never handed to the extension under another's session, and is `removed` once another device
   * removed it. Undefined where this build has no backend.
   */
  noticeKeys?(backendToken: () => Promise<string>): { readonly device: () => Promise<AppDevice | "removed" | undefined> } | undefined;
  /** This device for the Locked folder, with the person's backend token: it opens only while this device is the session's account's. Undefined where this build has no backend. */
  lock?(backendToken: () => Promise<string>): { readonly device: () => Promise<AppDevice | undefined>; readonly records: VaultRecords } | undefined;
  /**
   * The person's vault on this device, with their backend token (core/vault): its keys while this device is the session's account's, the
   * backend's `vault` records, and where the versions met are kept; with `cards`, the card store's keys on the same records. Undefined where
   * this build has no backend.
   */
  vault(
    backendToken: () => Promise<string>,
  ): (Pick<VaultCoreInput, "keys" | "records" | "target" | "store" | "copy"> & { readonly cards: CardInput }) | undefined;
  /**
   * Deleting the account with the person's backend token: this device signs the request and its cancel, checks the deletion, and once the
   * purge is done erases this account's devices and keys on the phone, never another account's. Undefined where this build has no backend.
   */
  deletion(backendToken: () => Promise<string>, onDeleted: () => void): DeletionSource | undefined;
  /**
   * At a launch: erases the devices and keys of each account this phone left before its purge, once the backend's record says it was purged
   * (core/deletion/kept.ts). The account the phone is on is looked at only when nobody is signed in: a session's is its deletion core's. Whether
   * that one was erased, which the person is then told.
   */
  sweepPurged?(at: { readonly signedIn: boolean }): Promise<boolean>;
  /** Where this device's keys are and what an approval asks for, or undefined where it can't run the crypto core. */
  custody(): Promise<Custody | undefined>;
  /**
   * Pairing (crypto objects spec, rules 105 to 113): a new device joining through one of the account's devices, kept as this device the way
   * a device that joined with the recovery words is, and this device approving one. Undefined where this build has no backend.
   */
  pairing(): PairingDevices | undefined;
  /**
   * The person's devices and web logins, with their backend token and the edge's origin: this device listing them, removing another, and
   * noticing its own removal, after which it gives itself to nothing that signs. Undefined where this build has no backend.
   */
  devices(
    backendToken: () => Promise<string>,
    edgeOrigin: string,
  ):
    | Pick<
        DevicesSource,
        | "device"
        | "current"
        | "target"
        | "store"
        | "platform"
        | "erase"
        | "reopen"
        | "offersLockOut"
        | "offersLockOutAtHome"
        | "takeLine"
        | "lookAgain"
        | "reportLine"
        | "takeChatsBack"
        | "talkAgain"
      >
    | undefined;
  /**
   * How an act takes this account's served line before it signs (core/people/own-line.ts), with the person's backend token: read, checked
   * against the device's own chain, and held to the statement 0 this device remembers. Undefined where this build reads none
   * (`RELEASE.peers` off) or has no backend.
   */
  line(backendToken: () => Promise<string>): ((device: LineReader, lockOut?: boolean) => Promise<TakenLine>) | undefined;
  /**
   * The account's own talk keys on this phone (core/people/talk-keeper.ts), with the person's backend token. Undefined off a phone, where this build
   * keeps none up (`RELEASE.talkKeys` off) or has no backend.
   */
  talk?(backendToken: () => Promise<string>): TalkSource | undefined;
  /** What the person's chats (core/chats) work with on this device, with the person's backend token and the edge that serves them; undefined with no backend. */
  chats?(backendToken: () => Promise<string>, edgeOrigin: string): ChatsSource | undefined;
}

/** What the last look at the account's talk keys came to, one now, and word of each that ends. */
export interface TalkSource {
  /** Undefined before a look ended, and where this device has no part in talk keys. */
  seen(): Promise<TalkLook | undefined>;
  look(): Promise<TalkLook | undefined>;
  subscribe(listener: () => void): () => void;
}

/** What goes before a first statement on a phone that keeps talk keys up (core/people/line-over.ts); nothing on any other. */
function beforeFirstOf(store: DeviceStore, talk: TalkDevice | undefined): Pick<PublishInput, "beforeFirst"> {
  return talk === undefined ? {} : { beforeFirst: noteBeforeFirst(store, talk) };
}

/**
 * Whether a line taken here hands on the talk card served with it, which has a lock-out make the next talk keys (crypto objects spec, rule 383): a
 * phone's always, where it keeps them up; the home computer's for its own lock-out alone; nothing on any other device.
 */
function talkTaken(keepsTalk: boolean, owesTalkAtHome: boolean, lockOut: boolean | undefined): { readonly talk?: true } {
  return keepsTalk || (owesTalkAtHome && lockOut === true) ? { talk: true } : {};
}

/** `takeLine` as a member, where the build reads the account's line; nothing where it doesn't. */
function withTaker<T>(taker: T | undefined): { readonly takeLine?: T } {
  return taker === undefined ? {} : { takeLine: taker };
}

/**
 * The app enrolls as a device through the crypto core: WebAssembly in the page on the web, the native binding on phones, where the device's
 * keys are the phone's own. Where the core can't run (a browser without WebAssembly, a page without the module, a phone build without the
 * binding or the key module, a phone with no secure hardware or no passcode), it signs in without enrolling.
 *
 * The phone holds one account at a time and keeps a device for each account it was on (shelf.ts): another account's session sets the
 * current one aside for its own account and takes up the one kept for it, and a person with no account starts it with the spare, so one
 * account's device never signs for another's and nothing a phone kept is written over.
 *
 * `making` hears the device being made for the account (making.ts), for the onboarding's Keys step: told after each step's own work (a device
 * made, an enrolment's start and its result, a join kept), never asked anything, so what it does can't change what happens here. Every call
 * this device makes to the backend goes through `fetch` (the session's watch for 401s, core/auth/refusals.ts), the platform's unless given.
 */
/**
 * What a key rotation this phone hadn't seen through puts at stake if leaving anyway erases its new key (crypto objects rule 340): `typed`,
 * its wrap is under the recovery words the person typed for it; `new_words`, it made new words, never shown yet; `no_wrap`, it wrote no wrap;
 * `unknown`, a new key or key store that won't read now. In each, the danger is only if its head had reached the server.
 */
export type RotationStake = "none" | "typed" | "new_words" | "no_wrap" | "unknown";

/** The worse of two stakes: new words never shown, then no wrap, then one that can't be read, then words the person typed. */
function worse(a: RotationStake, b: RotationStake): RotationStake {
  const order: readonly RotationStake[] = ["new_words", "no_wrap", "unknown", "typed", "none"];
  return order.indexOf(a) <= order.indexOf(b) ? a : b;
}

/** What linking two people works with (core/people/people.ts): everything of `LinksContext` this device's backend gives. */
export type LinksSource = Pick<
  LinksContext,
  "device" | "reader" | "routes" | "blocks" | "records" | "person" | "firstId" | "setUp" | "furthest" | "joined" | "notes"
>;

export function thisDevice(
  store: DeviceStore,
  environment: Environment,
  apiOrigin: string | undefined,
  options: {
    readonly making?: MakingReport;
    readonly fetch?: FetchFn;
    /**
     * The server the install is pinned to: its key set is the pin's (none in this version, key release rule 5), and the Emergency Kit is
     * looked up only by the account of a chain the crypto core opened, never by what a token the server minted names.
     */
    readonly pin?: Pin;
    readonly kit?: PlatformKitStore;
    readonly edgeOrigin?: string;
    /**
     * Whether this build offers "Remove and lock out" and puts recovery words on record (the app's `RELEASE.lockOut`): the one switch for
     * the three ways in (the offer on Devices, and through the recovery, the commitment when words are saved or asked for and the
     * trust statement of a words-join).
     * Left out, none is offered. Nothing that defends an account reads it.
     */
    readonly lockOut?: boolean;
    /**
     * Whether this build offers "Remove and lock out" on the computer that hosts the person's Sylo too (the app's `RELEASE.lockOutAtHome`,
     * beside `lockOut`): there the desktop app signs its handoff, and the card that goes again after it, as a phone does (client protocol
     * change `rotation-at-home`). Left out, the desktop app signs no line statement.
     */
    readonly lockOutAtHome?: boolean;
    /**
     * Whether this build keeps up the account's card and line (the app's `RELEASE.peers`). Left out, nothing is read or published, no
     * `peers` scope is named, and every head is made as it always was.
     */
    readonly peers?: boolean;
    /**
     * Whether this build keeps up the account's talk keys (the app's `RELEASE.talkKeys`, beside `peers`): a phone makes them and publishes their card,
     * at its start and after a lock-out, the computer that hosts the person's Sylo only after its own lock-out, and a full device notes what the chats
     * with a contact go by. Left out, no epoch, record or card is made, and a lock-out is as it was.
     */
    readonly talkKeys?: boolean;
    /**
     * Whether this build has chats between people (the app's `RELEASE.chats`, beside `talkKeys`): a full device then posts talk wraps for the person's
     * browsers given chats (crypto objects spec, change `web-talk`), a phone turns the account's talk card when a browser leaves, and Devices takes a
     * browser's chats back. Left out, nothing of a browser's chats is made or sent, and the pairing sheet offers none.
     */
    readonly chats?: boolean;
  } = {},
): ThisDevice {
  const making = options.making ?? deviceMakingReport;
  const backendFetch: FetchFn = options.fetch ?? ((url, init) => fetch(url, init));
  const backend = (origin: string, backendToken: () => Promise<string>): BackendTarget => ({ origin, backendToken, fetch: backendFetch });
  const platform = devicePlatform(Platform.OS);
  // Where the Emergency Kit can be saved for the person (iCloud Keychain, Google Block Store): undefined on the web and the desktop app.
  const kitStore = "kit" in options ? options.kit : platformKit();
  const opening = { onSetAside: reportSetAside, onMade: (made: { readonly id: Uint8Array; readonly ms: number }) => making.keysMade(made.id, made.ms) };
  // A phone signs line statements; the desktop app and a browser sign none, and say to use the phone (crypto objects spec, rule 357).
  const signsLine = placeOf(platform) === "phone";
  // The desktop app on the computer that hosts the person's Sylo signs them too where the build offers a lock-out there (client protocol
  // change `rotation-at-home`): the lock-out's handoff, whose head the core makes only at the home (rule 340, step 3), and the card look.
  const signsAtHome = options.lockOutAtHome === true && options.lockOut === true && placeOf(platform) === "desktop";
  // Only a phone keeps talk keys up: it makes the account's first card, and a next one (crypto objects spec, rules 357 and 374).
  const keepsTalk = options.talkKeys === true && options.peers === true && signsLine;
  // Any full device posts a browser's talk wraps at its pairing; only a phone, which makes the account's cards, turns the card and wraps the new one.
  const wrapsTalk = isWrappingTalk(options);
  // The home computer makes the next card at its own lock-out, and no other (rule 383): the rotation is begun with word of the card, and its looks
  // see through the keys it made, at each start until the card is out. It never makes a first card, which needs a line statement it doesn't sign.
  const talkAtHome = homeTalk(store, platform, options.talkKeys === true && options.peers === true && signsAtHome);
  // What the chats with a contact go by is noted on any device that signs or checks pins, since nothing else can give a pin's place again.
  const notes = options.talkKeys === true ? contactNotes(store) : undefined;
  const lineTaker = (target: BackendTarget): ((device: LineReader, lockOut?: boolean) => Promise<TakenLine>) | undefined =>
    options.peers === true
      ? (device, lockOut) =>
          takeLine({
            device,
            store,
            target,
            here: signsLine || (signsAtHome && lockOut === true),
            ...(lockOut === true ? { lockOut } : {}),
            ...talkTaken(keepsTalk, talkAtHome !== undefined, lockOut),
          })
      : undefined;
  // On the home computer the look runs only after a rotation made here owes its card (lock-out.ts `cardOwed`, told through `lookAgain`),
  // never on its own, and it asks for no presence check. That look is the whole of publishRecord: where the account still lacks them it
  // can add a `peers` epoch head and sign the first line statement with the identity key, besides sending the card. Held in memory only.
  let isCardOwedAtHome = false;
  const talk = keepsTalk
    ? new TalkKeeper<AppDevice>({
        look: async (device, target) => {
          if (!(await isSessionOf(device, target))) {
            // signed in to another account, or to none: nothing of this device's account is asked for or sent
            return { state: "waiting", why: "session" };
          }
          const part = device.talkDevice();
          if (part === undefined) {
            // keys of its own and no part in talk keys: a crypto core from before them
            return device.custody().keys.kind === "platform" ? { state: "update" } : undefined;
          }
          const look = () => lookAndNote(store, { device: part, target, records: vaultRecords(target), routes: talkRoutes(target, device, platform) });
          return lookWithWraps(store, device, target, look, wrapsTalk);
        },
        report: (code) => reportScopesFailure(`talk:${code}`),
        // a browser that leaves owes the card a turn at any time, which a later look makes
        ...keepsLookingFor(wrapsTalk),
      })
    : undefined;
  // a phone's looks or the home computer's, never both: one is a phone, the other a computer
  const talkLooks = talk ?? talkAtHome;
  const current = new CurrentDevice({
    // The look that publishes the account's first statement and card where they are missing: a phone's; and the home computer's, only
    // after its own lock-out owes the card, in a build that does. Only a phone names `peers` in what it signs for the chat (sub-intents).
    ...(options.peers === true && (signsLine || signsAtHome)
      ? {
          peers: signsLine,
          publish: async (device: AppDevice, target: BackendTarget): Promise<Published> => {
            if (!looksHere(signsLine, isCardOwedAtHome, () => isHome(device))) {
              // a computer signs no statement and sends no card, but the card its own lock-out at the home owes
              return { state: "waiting", why: "use_phone" };
            }
            const token = await target.backendToken().catch(() => undefined);
            if (token === undefined || accountOf(token) !== encodeBase64url(device.account())) {
              // signed in to another account, or to none: nothing of this device's account is asked for or sent
              return { state: "waiting", why: "session" };
            }
            const published = await publishRecord({
              device,
              store,
              target,
              prompt: recordPrompt(),
              // nobody is shown a check for an app they aren't looking at; the home computer, sending its owed card, asks for none
              mayAsk: () => signsLine && AppState.currentState !== "background" && AppState.currentState !== "inactive",
              ...beforeFirstOf(store, keepsTalk ? device.talkDevice() : undefined),
              routes: {
                chain: () => fetchChain(target).catch(() => undefined),
                postHead: async (head) => {
                  const posted = await postHead(target, head).catch(() => undefined);
                  return posted === "stored" || posted === "conflict" ? posted : "failed";
                },
                registrations: async () => {
                  const listed = await devicesRoutes({ ...target, edgeOrigin: options.edgeOrigin ?? "" }).devices();
                  return listed.ok ? listed.value.devices : undefined;
                },
              },
            });
            if (published.state === "published") {
              isCardOwedAtHome = false;
            }
            return published;
          },
          ...(talkLooks === undefined ? {} : { talk: talkLooks }),
          // told where the upkeep of the account's bundle is, under its own code (`record:line_mismatch`): content-free, as that is
          reportRecord: reportScopesFailure,
        }
      : {}),
    open: () => AppDevice.open(store, environment, opening),
    early: () => takeEarlyOpen(environment),
    move: (device, target) => AppDevice.move(device, target, platform),
    // The desktop's Mac moves from software keys to the system's, and then removes the device it replaced, which needs the edge to be told.
    ...(options.edgeOrigin === undefined
      ? {}
      : {
          retire: (device: AppDevice, target: BackendTarget) =>
            AppDevice.retire(device, { ...target, edgeOrigin: options.edgeOrigin ?? "", hostFollowed: () => hostFollowed() }),
        }),
    report: reportMoveFailure,
    reportOpen: reportOpenFailure,
    reportScopes: reportScopesFailure,
    observe: seeCustody,
  });
  const open = () => current.open();
  /** The current device where one is kept: `open` makes one where none is. */
  const openKept = async () => ((await store.get(DEVICE_KEY)) === undefined ? undefined : open());
  /** This device, moved to the phone's keys first when it is a phone's dev device and the backend can be reached; tried again until it moves. */
  const ready = (target: BackendTarget) => current.ready(target);
  /**
   * This device, ready, when the session `target` is for is its account's; undefined otherwise, so it signs and proves for no other account,
   * and once another device removed it, for none (client protocol, rule 258).
   */
  /**
   * This device as kept now. An instance that completed "Remove and lock out" holds a root key the phone no longer keeps: the device is
   * opened again from its vault, which holds the new one, and takes its place; until that works there is no device to give, and nothing
   * is erased for it (crypto objects spec, rule 340).
   */
  const settled = async (): Promise<AppDevice | undefined> => {
    const opened = await open();
    if (opened?.superseded !== true) {
      return opened;
    }
    const next = await AppDevice.reopen(store, environment, opening).catch(() => undefined);
    if (next !== undefined) {
      await current.replace(next);
    }
    return next;
  };
  const forSession = async (target: BackendTarget): Promise<AppDevice | undefined> => {
    const opened = await settled();
    if (opened === undefined || (await removedAt(store, opened.id)) !== undefined || !(await isSessionOf(opened, target))) {
      return undefined;
    }
    const device = await ready(target);
    return device !== undefined && (await isSessionOf(device, target)) ? device : undefined;
  };
  // Which device is the current one changes one change at a time: a new person's account starting, another account's device taken up, a join.
  let changing: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(change: () => Promise<T>): Promise<T> => {
    const next = changing.then(change, change);
    changing = next.catch(() => undefined);
    return next;
  };
  /** Whether `device` is in use on an account, so a person with none can't start theirs with it: past its genesis, or the account last on. */
  const inUse = async (device: AppDevice): Promise<boolean> => device.isPastGenesis || (await standingAccount(store)) === encodeBase64url(device.account());
  /**
   * Whether `device` may start an account: not in use, and either never sent or sent under this very backend session `sid` (a retry of the same enrolment,
   * which sends the same genesis). A device ever sent is never named by a sign-in (`sid` undefined) nor sent for another session: its account may be on the
   * backend whether or not an answer was heard (a standing never kept, as a lost token leaves), and another person's sign-in would be refused it. The one
   * place that says so.
   */
  const startable = async (device: AppDevice, sid: string | undefined): Promise<boolean> =>
    !(await inUse(device)) && (device.sentUnder === undefined || device.sentUnder === sid);
  /** Whether setting `device` aside keeps it for its account: in use as above, or its genesis was sent, so its account may be on the backend. */
  const holdsAccount = async (device: AppDevice): Promise<boolean> => device.sentUnder !== undefined || (await inUse(device));
  /**
   * The device kept in `slot`, opened, when its own chain names `account`. The index names a slot's account, but the device's chain says whose it is: one
   * that names another's is left where it is, never taken up for this one.
   */
  const keptFor = async (slot: string, account: string): Promise<AppDevice | undefined> => {
    const kept = await AppDevice.reopen(store, environment, { slot });
    if (kept !== undefined && encodeBase64url(kept.account()) !== account) {
      kept.close();
      return undefined;
    }
    return kept;
  };
  /** The device that starts a new person's account on a phone whose device is in use: kept apart until then. */
  const spare = () => AppDevice.open(store, environment, { ...opening, slot: SPARE_KEY });
  /** Moves the current device out of its slot: kept for its account when it is in use, or as the spare while there is none. */
  const setAside = async (device: AppDevice | undefined, isInUse: boolean): Promise<void> => {
    if (device === undefined) {
      return;
    }
    if (!isInUse && (await store.get(SPARE_KEY)) === undefined) {
      await device.keepAt(SPARE_KEY);
      return;
    }
    await shelve(store, encodeBase64url(device.account()), (slot) => device.keepAt(slot));
  };
  const wasRemoved = async (device: AppDevice): Promise<boolean> => {
    if ((await removedAt(store, device.id)) === undefined) {
      return false;
    }
    const own = device.devices();
    return (await own.rotation?.()?.pending()) === undefined && own.keptByRotation?.() !== true;
  };
  /** As `wasRemoved`, where one that can't be told now (a store or a kept rotation that won't be read) counts as not removed. */
  const knownRemoved = (device: AppDevice): Promise<boolean> => wasRemoved(device).catch(() => false);
  /** The device kept aside for `account`: the newest nobody removed, or the newest removed one where there is no other. */
  const asideFor = async (account: string): Promise<{ readonly kept: AppDevice; readonly slot: string; readonly isRemoved: boolean } | undefined> => {
    let removed: { readonly kept: AppDevice; readonly slot: string; readonly isRemoved: true } | undefined;
    for (const slot of await slotsOf(store, account)) {
      const kept = await keptFor(slot, account);
      if (kept !== undefined && !(await knownRemoved(kept))) {
        removed?.kept.close();
        return { kept, slot, isRemoved: false };
      }
      if (removed === undefined && kept !== undefined) {
        removed = { kept, slot, isRemoved: true };
      } else {
        kept?.close();
      }
    }
    return removed;
  };
  /** Makes `next` the current device in place of `before`, which is set aside. */
  const takeUp = async (next: AppDevice, before: AppDevice | undefined, isInUse: boolean): Promise<void> => {
    await setAside(before, isInUse);
    await next.keepAt(DEVICE_KEY);
    await current.replace(next);
  };
  /** The device a person with no account starts it with: this one, or the spare in its place when this one is in use on another account. */
  const starter = async (sid: string): Promise<AppDevice | undefined> => {
    const device = await open();
    if (device === undefined || (await startable(device, sid))) {
      return device;
    }
    const next = await spare();
    await takeUp(next, device, true);
    return next;
  };
  // Where the pins of the contacts stand, as this device knows it itself: one note for the pin keeper and for the links.
  const furthest = new FurthestPins(store);
  // The links this phone joined while the Sylo's list couldn't be read, which it alone finishes: they go with the notes.
  const joined = new JoinedLinks(store);
  // The approval cards name each account by the label of its record, as this device reads them for the connected accounts too.
  const labels = new ConnectionLabels();
  // What this device keeps of the log: the entries it appended, which the reader checks the log against.
  const keeper = new LogKeeper(store);
  /**
   * Erases this phone's devices of `account` (base64url), deleted at the backend: the current one when it is that account's, and each one the
   * index keeps aside for it, with their keys; the index forgets their slots. Nothing of another account's, or of the spare, is touched.
   * `kit`: the account is deleted, so the Kit saved for it goes too. A removed device leaves it: the item is synced to every phone on the
   * Apple or Google account, and the account lives on for the others. What this device noted of the account's contacts goes with it either way.
   */
  const eraseAccount = (account: string, { kit = false }: { kit?: boolean } = {}): Promise<void> =>
    inTurn(async () => {
      if (kit) {
        await kitStore?.forget(account).catch(() => undefined);
        // while the device is still here to name the account, so a stop is taken up again; its keys go whatever becomes of the notes
        await furthest.forget(account).catch(() => undefined);
        await joined.forget(account).catch(() => undefined);
        await forgetPeopleNotes(store, account).catch(() => undefined);
      }
      // Only an account that is deleted takes a rotation its device kept with it: there is no account left for the new root key to be
      // the only copy of. Any other erase is refused while one is kept (app-device.ts `forget`).
      const how = kit ? ({ rotation: "abandon" } as const) : {};
      const device = await openKept();
      if (device !== undefined && encodeBase64url(device.account()) === account) {
        await current.forget(how);
      }
      await forgetAside(account, how);
      wipeChatsOf(account);
      if (!kit) {
        // after the device, whose erase may be refused: one that stays keeps them
        await furthest.forget(account).catch(() => undefined);
        await joined.forget(account).catch(() => undefined);
        await notes?.left(account);
      }
    });
  /**
   * Whether the phone is still on `account`, which the kept standing names: another account's device may hold the phone by then, its own standing
   * never kept (an app that ended, an enrolment that failed), and with no device kept it is. Throws where the device doesn't open now: whose it is can't be told.
   */
  const isPhoneOn = async (account: string): Promise<boolean> => {
    if ((await store.get(DEVICE_KEY)) === undefined) {
      return true;
    }
    const kept = await AppDevice.reopen(store, environment);
    if (kept === undefined) {
      throw new DeviceUnavailable("the device this phone keeps didn't open", { code: "unopened" });
    }
    const holder = encodeBase64url(kept.account());
    kept.close();
    return holder === account;
  };
  /** Erases each device the index keeps aside for `account`, with its keys; the index forgets their slots. */
  const forgetAside = async (account: string, how: { readonly rotation?: "abandon" }): Promise<void> => {
    for (const slot of await slotsOf(store, account)) {
      const kept = await AppDevice.reopen(store, environment, { slot }).catch(() => undefined);
      // A device that doesn't open now and keeps a new root key is left whole, as `forget` leaves one that opens: that key may be the
      // account's only copy. Only an account that is gone takes it.
      if (kept === undefined && how.rotation !== "abandon" && (await AppDevice.keepsRotation(store, slot))) {
        throw new DeviceUnavailable("a device kept aside keeps a rotation it hasn't seen through", { code: "rotation_kept" });
      }
      // A record that doesn't open now leaves its keys where the platform keeps them; without it, nothing can use them.
      await (kept === undefined ? store.delete(slot) : kept.forget(how));
      await unshelve(store, slot);
    }
  };
  /**
   * A device that joined the account, kept as this device from now on; the one before is set aside for its account, or as the spare. `how`:
   * the recovery words added it, or another of the person's devices (the Keys step says which, and never the words for a pairing).
   */
  const keepJoined = (joining: JoiningDevice, how: "join" | "pair" = "join"): Promise<void> =>
    inTurn(async () => {
      const before = await open();
      await setAside(before, before !== undefined && (await holdsAccount(before)));
      const kept = await joining.keep();
      await current.replace(kept);
      making.joined({ id: kept.id, custody: () => kept.custody() }, how);
    });
  const keepAppended = (account: Uint8Array, entry: { readonly seq: number; readonly hash: Uint8Array }) =>
    void keeper.appended(account, entry).catch(() => undefined);
  /** What each append keeps and carries: the entries this device appended, and its log pin (backend API spec, rules 71 and 75). */
  const logged = { kept: keepAppended, pin: async (account: Uint8Array) => (await keeper.read(account)).pin };
  /** The starter, or why there is none: the code of a failed open or of a spare the phone couldn't make. */
  const starterOrProblem = async (sid: string): Promise<AppDevice | EnrollResult | undefined> => {
    try {
      const device = await starter(sid);
      if (device !== undefined) {
        return device;
      }
    } catch (error) {
      return { ok: false, problem: "no_device", code: error instanceof DeviceUnavailable && error.code !== undefined ? error.code : "spare" };
    }
    const failure = current.openFailure();
    return failure === undefined ? undefined : { ok: false, problem: "no_device", code: failure };
  };
  /**
   * The backend holds `taken`'s genesis as another person's account, though nothing here said it was in use: it stays that account's, and the
   * spare takes its place. The sign-in named `taken`, so the spare's enrollment asks the person to sign in once more.
   */
  const replaceTaken = async (taken: AppDevice, send: (device: AppDevice) => Promise<EnrollResult>, refused: EnrollResult): Promise<EnrollResult> => {
    try {
      const next = await spare();
      await takeUp(next, taken, true);
      return await send(next);
    } catch {
      return refused;
    }
  };
  /** Enrolls the device that starts the account; `sending` hears each device it sends, the last being the one its result is for. */
  const enroll = async (backendToken: string, sending: (device: AppDevice) => void): Promise<EnrollResult | undefined> => {
    if (apiOrigin === undefined) {
      return undefined;
    }
    // A token that names no session says no session this enrolment is of: nothing is sent.
    const sid = sessionOf(backendToken);
    if (sid === undefined) {
      return { ok: false, problem: "network" };
    }
    const device = await starterOrProblem(sid);
    if (!(device instanceof AppDevice)) {
      return device;
    }
    const send = async (enrolling: AppDevice): Promise<EnrollResult> => {
      sending(enrolling);
      // The record says which session the genesis goes under before it goes, never after: an answer lost may still have been a genesis that landed. Not kept,
      // not sent: nothing could say it was.
      const unsent = enrolling.sentUnder === undefined;
      try {
        await enrolling.setSentUnder(sid);
      } catch {
        return { ok: false, problem: "network" };
      }
      const result = await enrollDevice({ origin: apiOrigin, backendToken, device: enrolling, platform });
      // Refused for its identity (rule 22), a genesis cannot have landed under this session: the device is free again, and the next sign-in names it.
      if (!result.ok && result.problem === "identity_mismatch" && unsent) {
        await enrolling.setSentUnder(undefined).catch(() => undefined);
      }
      return result;
    };
    const enrolled = await send(device);
    return !enrolled.ok && enrolled.problem === "account_taken" ? replaceTaken(device, send, enrolled) : enrolled;
  };
  /** `enroll`, told to `making` as it starts and once it ended: what it does and returns is enroll's own, the report only hears it. */
  const enrollTold = async (backendToken: string): Promise<EnrollResult | undefined> => {
    if (apiOrigin === undefined) {
      return undefined;
    }
    const since = making.enrolling();
    let sent: AppDevice | undefined;
    const result = await enroll(backendToken, (device) => {
      sent = device;
    });
    const told = sent;
    making.enrolled(result, since, told === undefined ? undefined : { id: told.id, custody: () => told.custody() });
    return result;
  };
  const cache = async (): Promise<CacheSealer | "removed" | undefined> => {
    const device = await open().catch(() => undefined);
    if (device === undefined) {
      return undefined;
    }
    // a device another one removed is given to nothing (client protocol, rule 258): it keeps nothing, and what it kept is wiped
    const removed = await removedAt(store, device.id).catch(() => "unknown" as const);
    if (removed !== undefined) {
      return removed === "unknown" ? undefined : "removed";
    }
    return deviceCacheSealer(device);
  };
  const cacheSealer = async (): Promise<CacheSealer | undefined> => {
    const now = await cache();
    return now === "removed" ? undefined : now;
  };
  return {
    close: () => inTurn(() => current.close()),
    forgetHere: () =>
      inTurn(async () => {
        // Each device goes with its keys, or the whole leave stops: the names erased after this hold each device's key tag, and a key
        // whose tag is gone can never be found to erase. A refusal (a rotation not seen through) or a record that won't open rejects here.
        // only what is kept: opening the current device where none is would make one
        if ((await store.get(DEVICE_KEY)) !== undefined) {
          await current.forget();
          await mustBeGone(store, DEVICE_KEY);
        }
        for (const { slot } of await shelved(store)) {
          const kept = await AppDevice.reopen(store, environment, { slot });
          await kept?.forget();
          await mustBeGone(store, slot);
          await unshelve(store, slot);
        }
        if ((await store.get(SPARE_KEY)) !== undefined) {
          const waiting = await AppDevice.reopen(store, environment, { slot: SPARE_KEY });
          await waiting?.forget();
          await mustBeGone(store, SPARE_KEY);
        }
      }),
    rotationStake: () =>
      inTurn(async () => {
        let stake: RotationStake = "none";
        const slots = [DEVICE_KEY, ...(await shelved(store)).map(({ slot }) => slot), SPARE_KEY];
        for (const slot of slots) {
          stake = worse(stake, await AppDevice.rotationStake(store, slot));
        }
        return stake;
      }),
    forgetHereAnyway: () =>
      inTurn(async () => {
        // the one place this reason is given: the person confirmed that this phone's keys for the server go, a kept rotation's new key too
        const left = { rotation: "left_server" } as const;
        // A device that opens is forgotten. One that is read and doesn't open for a cause that won't change (a record that doesn't read, a
        // vault or key the phone doesn't hold, no key module: `reopen` gives none) is erased by its record's tag, its keys before its record.
        // A failure that may pass (a key store that won't be read now, a locked keychain among them, a crypto core that won't start, a store
        // that fails) throws out of `reopen` or `forget`: it stops here with nothing more erased, and the person may try again. Each
        // record is gone before the next device is touched, so a stop anywhere leaves only what is still to erase, with the pin.
        const anyway = async (slot: string): Promise<void> => {
          await (await AppDevice.reopen(store, environment, { slot }))?.forget(left);
          if ((await store.get(slot)) !== undefined) {
            await AppDevice.forgetUnopened(store, slot);
          }
          await mustBeGone(store, slot);
        };
        if ((await store.get(DEVICE_KEY)) !== undefined) {
          // the run's own instance lets go first: the current device's holder takes a failure to open for none, where this must stop
          await current.close();
          await anyway(DEVICE_KEY);
        }
        for (const { slot } of await shelved(store)) {
          await anyway(slot);
          await unshelve(store, slot);
        }
        if ((await store.get(SPARE_KEY)) !== undefined) {
          await anyway(SPARE_KEY);
        }
      }),
    identity: () =>
      inTurn(async () => {
        const device = await open();
        if (device === undefined) {
          return undefined;
        }
        if (await startable(device, undefined)) {
          return encodeBase64url(device.identity);
        }
        // A phone that can't make the spare names its own: a new person's sign-in then starts no account here, an existing one's goes on.
        const next = await spare().catch(() => undefined);
        next?.close();
        return encodeBase64url((next ?? device).identity);
      }),
    enroll: (backendToken) => inTurn(() => enrollTold(backendToken)),
    useAccount: (account) =>
      inTurn(async () => {
        const before = await open();
        const isOwn = before !== undefined && encodeBase64url(before.account()) === account;
        if (isOwn && !(await knownRemoved(before))) {
          return true;
        }
        const aside = await asideFor(account);
        // with none but removed ones, the current one stays, or the newest is taken up: the device list tells of it and erases it
        if (aside === undefined || (isOwn && aside.isRemoved)) {
          aside?.kept.close();
          return isOwn;
        }
        await takeUp(aside.kept, before, before !== undefined && (await holdsAccount(before)));
        await unshelve(store, aside.slot);
        return true;
      }),
    isRemoved: async () => {
      const device = await open();
      return device !== undefined && (await wasRemoved(device));
    },
    serverCore: () => current.serverCore(),
    signer: async (backendToken) => {
      if (apiOrigin === undefined || backendToken === undefined) {
        return (await open())?.signer(undefined, labels);
      }
      const target = backend(apiOrigin, backendToken);
      if ((await forSession(target)) === undefined) {
        return undefined;
      }
      const signer = await current.signer(target, labels, unlockLog({ ...target, ...logged }, current.logging()));
      if (signer !== undefined) {
        labels.readWith(() => connectDevice({ device: () => forSession(target), target }).list());
      }
      return signer;
    },
    account: async () => {
      const device = await open();
      return device?.account();
    },
    hostDevice: async () => {
      const device = await open().catch(() => undefined);
      if (device === undefined || (await removedAt(store, device.id).catch(() => "unknown")) !== undefined) {
        return undefined;
      }
      return device.hostDevice();
    },
    sealedView: async (backendToken) => (apiOrigin === undefined ? undefined : (await forSession(backend(apiOrigin, backendToken)))?.sealedView()),
    cache,
    lock: (backendToken) => {
      if (apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      return { device: () => forSession(target), records: vaultRecords(target) };
    },
    routines: (backendToken, edgeOrigin) =>
      apiOrigin === undefined
        ? undefined
        : routineDevice(() => forSession(backend(apiOrigin, backendToken)), {
            ...backend(apiOrigin, backendToken),
            edgeOrigin,
            recipient: depositRecipient(environment, keyReleaseBuildSetting(), options.pin),
            store,
            ...logged,
          }),
    unlockLog: (backendToken, chat) => {
      if (apiOrigin === undefined) {
        return undefined;
      }
      const keySet = receiptKeySet(environment, keyReleaseBuildSetting(), options.pin);
      return {
        device: async () => {
          const device = await forSession(backend(apiOrigin, backendToken));
          return device === undefined
            ? undefined
            : { id: device.id, logReader: () => device.logReader(keySet), adoptChain: (heads) => device.adoptChain(heads) };
        },
        target: backend(apiOrigin, backendToken),
        keeper,
        ...(chat === undefined ? {} : { chat }),
      };
    },
    exports: (backendToken) => {
      if (apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      return {
        device: async () => {
          const device = await forSession(target);
          return device === undefined
            ? undefined
            : { id: device.id, account: () => device.account(), openRecord: (scope, ctx, envelope) => device.openRecord(scope, ctx, envelope) };
        },
        target,
      };
    },
    backups: (backendToken) => {
      if (apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      return { livesAtHome: async () => (await forSession(target))?.livesAtHome(), packages: () => listPackages(target) };
    },
    takeIn: (backendToken, edgeOrigin) => {
      if (apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      return {
        who: async () => (await forSession(target))?.takeInParts(),
        post: async (head) => {
          const device = await forSession(target);
          if (device === undefined) {
            return "failed";
          }
          const routes = devicesRoutes({ ...target, edgeOrigin });
          const stored = await routes.postHead(head);
          if (stored === "stored") {
            // The account's objects take it now rather than at the next proof (backend API spec, rule 22): the cloud's becomes the relay.
            await routes.pushHead(device.account(), head).catch(() => undefined);
            return "stored";
          }
          if (stored === "conflict") {
            return "conflict";
          }
          return stored === "network" ? "offline" : "failed";
        },
      };
    },
    vault: (backendToken) => {
      if (apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      const records = vaultRecords(target);
      const cards: CardInput = { keys: async () => (await forSession(target))?.cardKeys(), records, store };
      // what this device keeps of the vault between launches: sealed by this device's keys, on a shelf of its own, and none where there is no shelf (the web);
      // signing out wipes the shelf (core/cache/cache.ts `closeCache`), and from then on a copy writes nothing to it
      const copy = () => deviceVaultCopy(cacheSealer);
      return { keys: async () => (await forSession(target))?.vaultKeys(), records, target, store, cards, copy };
    },
    calls: (backendToken) => {
      if (apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      return { device: async () => (await forSession(target))?.calls((blob) => readBlob(target, blob)) };
    },
    remote: (backendToken) => {
      if (apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      return { device: async () => (await forSession(target))?.remoteGrant() };
    },
    noticeKeys: (backendToken) =>
      apiOrigin === undefined
        ? undefined
        : {
            // `removed` once another device removed this one: what it handed the extension goes, whatever the session says.
            device: async () => {
              const opened = await open();
              if (opened !== undefined && (await removedAt(store, opened.id)) !== undefined) {
                return "removed";
              }
              return forSession(backend(apiOrigin, backendToken));
            },
          },
    push: (backendToken) =>
      apiOrigin === undefined
        ? undefined
        : pushDevice(() => forSession(backend(apiOrigin, backendToken)), backend(apiOrigin, backendToken), {
            platform,
            environment,
            app: namedApp(ownApplicationId()),
          }),
    people: (backendToken) =>
      apiOrigin === undefined ? undefined : peopleBackend(() => forSession(backend(apiOrigin, backendToken)), backend(apiOrigin, backendToken)),
    pins: (backendToken) => {
      if (options.peers !== true || apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      // a web device gives none: it signs no pin (core/device/app-device.ts, `pinsDevice`)
      return pinSource(
        target,
        async () => (await forSession(target))?.pinsDevice(),
        async () => {
          const listed = await peopleBackend(() => forSession(target), target).listBlocks();
          return listed.ok ? { ok: true, value: new Set(listed.value.map((block) => block.account)) } : { ok: false, code: listed.reason };
        },
        furthest,
        notes,
      );
    },
    links: (backendToken) => {
      if (options.peers !== true || apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      const people = peopleBackend(() => forSession(target), target);
      return {
        // a web device gives none: it holds no `peers` key and changes nothing of the person's contacts (people spec, rule 51)
        device: async () => (await forSession(target))?.linksDevice(),
        reader: async () => {
          const opened = await forSession(target);
          return opened === undefined
            ? undefined
            : { account: () => opened.account(), openRecord: (scope, context, envelope) => opened.openRecord(scope, context, envelope) };
        },
        routes: linkRoutes(() => forSession(target), target),
        blocks: people,
        records: devicesRoutes({ ...target, edgeOrigin: "" }),
        person: async (account) => {
          const read = await readOwnRecord(target, account);
          return read.ok ? { ok: true, line: read.line, card: read.card, talk: read.talk } : { ok: false, code: read.code };
        },
        ...(notes === undefined ? {} : { notes }),
        firstId: async (account) => (await readFirstKept(store, account))?.id,
        setUp: () => current.publishNow(target),
        furthest,
        joined,
      };
    },
    deletion: (backendToken, onDeleted) =>
      apiOrigin === undefined
        ? undefined
        : {
            target: backend(apiOrigin, backendToken),
            device: () => forSession(backend(apiOrigin, backendToken)),
            account: async () => {
              const device = await open();
              return device === undefined ? undefined : encodeBase64url(device.account());
            },
            erase: (account: string) => eraseAccount(account, { kit: true }),
            onDeleted,
            store,
          },
    sweepPurged: async ({ signedIn }) => {
      if (apiOrigin === undefined) {
        return false;
      }
      // Named by what the store keeps: `open()` makes a device where none is, and remembers a failed one for the sign-in that follows.
      const own = await standingAccount(store);
      const accounts = (await shelved(store)).flatMap(({ account }) => (account === undefined || account === own ? [] : [account]));
      const erase = async (account: string): Promise<boolean> => {
        const isOn = account === own && (await isPhoneOn(account));
        await eraseAccount(account, { kit: true });
        return isOn;
      };
      return sweepKept({ store, target: { origin: apiOrigin, fetch: backendFetch }, accounts, current: signedIn ? undefined : own, erase });
    },
    connections: (backendToken) =>
      apiOrigin === undefined
        ? undefined
        : labels.watching(connectDevice({ device: () => forSession(backend(apiOrigin, backendToken)), target: backend(apiOrigin, backendToken) })),
    recovery: (backendToken, onJoined) => {
      if (apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      return createRecovery({
        target,
        platform,
        onJoined,
        reportSave: reportSaveFailure,
        commits: options.lockOut === true,
        ...withTaker(lineTaker(target)),
        // a device joining by the words has no chain of its own yet: the line is read by the session's account, and the core checks it
        ...(options.peers === true
          ? {
              joinLine: async (): Promise<OnLine | { readonly code: string }> => {
                const token = await backendToken().catch(() => undefined);
                if (token === undefined) {
                  return { code: "network" };
                }
                const account = decodeBase64url(accountOf(token) ?? "");
                if (account === undefined || account.length === 0) {
                  // a session that names no account: there is no record to read, and nothing is signed on a guess
                  return { code: "no_account" };
                }
                const read = await readOwnRecord(target, account);
                return read.ok ? { statements: read.line, here: signsLine } : { code: read.code };
              },
            }
          : {}),
        ...(kitStore === undefined
          ? {}
          : { kit: savedKit(kitStore, options.pin === undefined ? async () => accountOf(await backendToken()) : () => chainAccount(target, environment)) }),
        devices: {
          // Words for the session's account only: another account's device shows none.
          current: async () => {
            const device = await open();
            return device !== undefined && (await isSessionOf(device, target)) ? device : undefined;
          },
          join: (input) => {
            making.joining();
            return AppDevice.join(store, environment, input);
          },
          joined: keepJoined,
        },
        custody: () => current.custody(),
        deviceProblem: async () => {
          const device = await open();
          const failure = current.openFailure();
          return device === undefined && failure !== undefined ? deviceProblemOf(failure) : undefined;
        },
      });
    },
    custody: () => current.custody(),
    devices: (backendToken, edgeOrigin) => {
      if (apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      return {
        device: async () => (await forSession(target))?.devices(),
        current: async () => (await settled())?.devices(),
        target: { ...target, edgeOrigin },
        store,
        platform,
        erase: (account: string) => eraseAccount(account),
        offersLockOut: options.lockOut === true,
        offersLockOutAtHome: options.lockOutAtHome === true,
        ...withTaker(lineTaker(target)),
        lookAgain: () => {
          isCardOwedAtHome = signsAtHome;
          current.lookAgain();
        },
        // a browser's chats, taken back where this device turns the account's card (a phone, in a build with chats), and the turn after a removal
        ...chatsBack(wrapsTalk, store, target, talk, () => forSession(target)),
        // content-free, under the site the account's upkeep reports to: which mismatch a lock-out signed past
        reportLine: (code: string) => reportScopesFailure(`record:lock_out:${code}`),
        // After "Remove and lock out" this device's record names the new root key's vault and the rotation head: opened again from it, it
        // takes the place of the instance that held the old key, which closed itself (crypto objects spec, rule 340).
        reopen: () =>
          inTurn(async () => {
            await settled();
            return (await forSession(target))?.devices();
          }),
      };
    },
    line: (backendToken) => (apiOrigin === undefined ? undefined : lineTaker(backend(apiOrigin, backendToken))),
    talk: (backendToken) => {
      if (apiOrigin === undefined || talk === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      return {
        seen: async () => talk.seen(await open()),
        look: async () => {
          const device = await forSession(target);
          return device === undefined || device.movable ? undefined : talk.lookNow(device, target);
        },
        subscribe: (listener) => talk.subscribe(listener),
      };
    },
    chats: (backendToken, edgeOrigin) => {
      if (options.peers !== true || apiOrigin === undefined) {
        return undefined;
      }
      const target = backend(apiOrigin, backendToken);
      return {
        phone: async () => {
          const device = await settled().catch(() => undefined);
          const removed = device === undefined ? undefined : await removedAt(store, device.id).catch(() => "unknown" as const);
          if (device === undefined || removed === "unknown") {
            return undefined;
          }
          return (removed === undefined ? device.phoneChats() : undefined) ?? "none";
        },
        signer: async () => (await forSession(target))?.phoneChats(),
        talkRecords: () => vaultRecords(target).list("talk"),
        line: async (account) => {
          const read = await readOwnRecord(target, account);
          return read.ok ? read.line : undefined;
        },
        talkCard: async (account) => {
          const read = await readOwnRecord(target, account);
          return read.ok ? (read.talk ?? "none") : undefined;
        },
        // the card held of a contact is the one of the link their `contact` record names: one of a link that was ended is none
        contactCard: async (me, contact) => {
          const device = await forSession(target);
          const read = device === undefined ? undefined : await readKind(device, devicesRoutes({ ...target, edgeOrigin: "" }), CONTACT_KIND, parseContact);
          if (read?.ok !== true) {
            return undefined;
          }
          const record = contactOf(read.value, encodeBase64url(contact));
          if (record === undefined) {
            return "none";
          }
          const held = await heldTalk(store, encodeBase64url(me), record.body.account, record.body.invite);
          return { ...(held.held === undefined ? {} : { card: held.held.card }), conflict: held.conflict };
        },
        livesAtHome: async () => {
          const device = await settled().catch(() => undefined);
          try {
            return device?.livesAtHome();
          } catch {
            return undefined;
          }
        },
        pins: (me, contact) => pinnedLines(store, encodeBase64url(me), encodeBase64url(contact)),
        // the card the account's chats may not have yet, as the look at its talk keys noted it in this device's own store, and the note that they all have it
        cardOwed: (me) => owedToChats(store, encodeBase64url(me)),
        cardInChats: (me, number) => noteInChats(store, encodeBase64url(me), number),
        cardLooked: (listener) => talkLooks?.subscribe(listener) ?? (() => undefined),
        // the contacts as this device holds them, for the alert keys (core/notifications/alert-keys.ts): each `contact` record's name, the card held under the link
        // it names, the identity of the pin kept of them where it passes its check here, and the backend's list of blocks; nothing an alert brought
        alertPeople: async (me) => {
          const device = await forSession(target);
          const pinsDevice = device?.pinsDevice();
          if (device === undefined || pinsDevice === undefined || encodeBase64url(device.account()) !== encodeBase64url(me)) {
            return undefined;
          }
          const routes = devicesRoutes({ ...target, edgeOrigin: "" });
          const [contacts, pins, blocks] = await Promise.all([
            readKind(device, routes, CONTACT_KIND, parseContact),
            readPins(pinsDevice, routes),
            peopleBackend(() => forSession(target), target).listBlocks(),
          ]);
          if (!contacts.ok || !pins.ok || !blocks.ok) {
            return undefined;
          }
          const pinOf = new Map(pins.value.map((kept) => [kept.account, kept.pin]));
          const candidates: AlertCandidate[] = [];
          for (const { body } of contacts.value) {
            const pin = pinOf.get(body.account);
            const held = await heldTalk(store, encodeBase64url(me), body.account, body.invite);
            candidates.push(alertCandidate(body, held, pin === undefined ? undefined : pinsDevice.checkContactPin(pin)));
          }
          return { candidates, blocked: new Set(blocks.value.map((block) => block.account)) };
        },
        edgeOrigin,
      };
    },
    pairing: () =>
      apiOrigin === undefined
        ? undefined
        : {
            platform,
            joiner: () => AppDevice.pairingJoiner(store, environment).catch(() => undefined),
            joined: (joining) => keepJoined(joining, "pair"),
            approver: async (backendToken) => {
              const target = backend(apiOrigin, backendToken);
              const device = await forSession(target);
              // A web login's grant is logged as a routine's intent is: a record, never a gate.
              const log = async (intent: Uint8Array) => {
                if (device !== undefined) {
                  await appendIntent({ ...target, ...logged }, device, intent).catch(() => 0);
                }
              };
              return device?.approver({ recipient: depositRecipient(environment, keyReleaseBuildSetting(), options.pin), log });
            },
            // a browser given chats at its pairing is wrapped every talk record of the account before the pairing counts done (crypto objects spec, rule 389)
            ...pairingWraps(wrapsTalk, store, (backendToken) => backend(apiOrigin, backendToken), forSession),
          },
  };
}

/**
 * Whether the look at the account's line and card runs on this device now: always on a phone (`signsLine`); on a computer only for the
 * card a lock-out made there owes (`owedAtHome`), and only while its chain names it as the home. Never a look of a computer's own.
 */
export function looksHere(signsLine: boolean, owedAtHome: boolean, isHomeNow: () => boolean): boolean {
  return signsLine || (owedAtHome && isHomeNow());
}

/** The home computer's looks at the account's talk keys (`lookAtHome`), in a build that has them (`owes`); none on any other device. */
function homeTalk(store: DeviceStore, platform: DevicePlatform, owes: boolean): TalkKeeper<AppDevice> | undefined {
  return owes
    ? new TalkKeeper<AppDevice>({
        look: (device, target) => lookAtHome(store, device, target, platform),
        report: (code) => reportScopesFailure(`talk:${code}`),
      })
    : undefined;
}

/**
 * The home computer's look at the account's talk keys: the keys its own lock-out made, seen through and their card noted (crypto objects spec, rule 383;
 * the chats spec, rule 18), and nothing more. No first card and no next one: those stay a phone's (rule 357). On a computer that isn't the home, nothing
 * is read or sent. Undefined where there is nothing for it to do.
 */
export async function lookAtHome(store: DeviceStore, device: AppDevice, target: BackendTarget, platform: DevicePlatform): Promise<TalkLook | undefined> {
  if (!isHome(device)) {
    return undefined;
  }
  if (!(await isSessionOf(device, target))) {
    // signed in to another account, or to none: nothing of this device's account is asked for or sent
    return { state: "waiting", why: "session" };
  }
  const part = device.talkDevice();
  return part === undefined
    ? undefined
    : lookAtOwedAndNote(store, { device: part, target, records: vaultRecords(target), routes: talkRoutes(target, device, platform) });
}

/**
 * Whether a ready look lets later ones run, an hour apart (core/people/talk-keeper.ts `keepsLooking`): in a build with chats, on a core that turns the card for a
 * browser, while the chain lists one. A phone with no browser looks only at its start and connections, as before.
 */
function keepsLookingFor(wrapsTalk: boolean): { readonly keepsLooking?: (device: AppDevice) => boolean } {
  return wrapsTalk ? { keepsLooking: (device) => (device.talkWrapDevice()?.webEntries().length ?? 0) > 0 } : {};
}

/** Whether a build posts a browser's talk wraps: one with chats, which has the talk keys and the card and line they need. */
function isWrappingTalk(options: { readonly chats?: boolean; readonly talkKeys?: boolean; readonly peers?: boolean }): boolean {
  return options.chats === true && options.talkKeys === true && options.peers === true;
}

/**
 * The phone's look at the account's talk keys with a browser's chats (core/people/talk-wraps.ts `keepTalkWraps`): `look`, then the turn a browser that left
 * owes the card, and the wraps of the newest record for the browsers given chats. Where the core wraps nothing (below version 7), `look` alone.
 */
async function lookWithWraps(
  store: DeviceStore,
  device: AppDevice,
  target: BackendTarget,
  look: () => Promise<TalkLook>,
  wrapsTalk: boolean,
): Promise<TalkLook> {
  const wraps = wrapsTalk ? device.talkWrapDevice() : undefined;
  if (wraps === undefined) {
    return look();
  }
  const routes = talkWrapRoutes(target, device, wraps);
  const kept = await keepTalkWraps({ store, device: wraps, routes, now: Date.now, look, dropLapsed: () => device.dropLapsedAt(target) });
  if (kept.problem !== undefined) {
    appLog.record("people.talk", { outcome: "wraps", code: kept.problem });
  }
  return kept.look;
}

/** Devices' part in a browser's chats on a phone: taking them back (core/people/talk-wraps.ts `takeChatsBack`), and the look after a removal. */
function chatsBack(
  wrapsTalk: boolean,
  store: DeviceStore,
  target: BackendTarget,
  talk: TalkKeeper<AppDevice> | undefined,
  forSession: () => Promise<AppDevice | undefined>,
): Pick<DevicesSource, "takeChatsBack" | "talkAgain"> {
  if (!wrapsTalk || talk === undefined) {
    // a computer, or a build without chats: no card is turned here, so no browser's chats are taken back here
    return {};
  }
  return {
    takeChatsBack: async (browser) => {
      const device = await forSession();
      const wraps = device?.talkWrapDevice();
      if (device === undefined || wraps === undefined) {
        return { ok: false, code: "unavailable_here" };
      }
      return takeChatsBack({
        store,
        device: wraps,
        routes: talkWrapRoutes(target, device, wraps),
        now: Date.now,
        browser,
        writeOff: () => writeTalkOff(target, device, browser),
        // a look begun after the note, never one under way that read what this device kept before it
        look: () => talk.lookAfter(device, target),
      });
    },
    talkAgain: () => {
      void forSession()
        .then((device) => (device === undefined ? undefined : talk.lookAfter(device, target)))
        .catch(() => undefined);
    },
  };
}

/** The talk wraps a browser given chats is posted at its pairing, every record of the account, by this device as the session `target` is for. */
function pairingWraps(
  wrapsTalk: boolean,
  store: DeviceStore,
  backendOf: (backendToken: () => Promise<string>) => BackendTarget,
  forSession: (target: BackendTarget) => Promise<AppDevice | undefined>,
): Pick<PairingDevices, "talkWraps"> {
  if (!wrapsTalk) {
    return {};
  }
  return {
    talkWraps: (backendToken) => async (browser) => {
      const target = backendOf(backendToken);
      const device = await forSession(target);
      const wraps = device?.talkWrapDevice();
      if (device === undefined || wraps === undefined) {
        return { ok: false, code: "unavailable_here" };
      }
      return postTalkWraps({ store, device: wraps, routes: talkWrapRoutes(target, device, wraps), now: Date.now }, { to: browser, records: "all" });
    },
  };
}

/** Whether the session `target` is for names `device`'s account. */
async function isSessionOf(device: AppDevice, target: BackendTarget): Promise<boolean> {
  const token = await target.backendToken().catch(() => undefined);
  return token !== undefined && accountOf(token) === encodeBase64url(device.account());
}

/** Whether the last head of `device`'s own chain names it as the computer that hosts the person's Sylo (crypto objects spec, rule 265). */
function isHome(device: AppDevice): boolean {
  let home: Uint8Array | null | undefined;
  try {
    home = device.devices().home?.();
  } catch {
    // a chain that won't read names no home
    return false;
  }
  return home != null && home.length === device.id.length && home.every((byte, index) => byte === device.id[index]);
}

/** Rejects while `slot` still holds a device's record: a device that wasn't erased with its keys keeps the leave from going on. */
async function mustBeGone(store: DeviceStore, slot: string): Promise<void> {
  if ((await store.get(slot)) !== undefined) {
    throw new DeviceUnavailable("a device kept here wasn't erased with its keys", { code: "not_erased" });
  }
}
