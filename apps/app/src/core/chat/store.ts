// The chat as the screen reads it: the session, its thread and its connection behind one snapshot that changes only when something did, so React
// can subscribe to it. Every input goes through the session and every step through the connection, which sends its frames.

import { type AppsChange, type AppsRecord, type HubStatus, sameRecord } from "@sylo/protocol/client/apps";
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { type AttachView, attachMax } from "@sylo/protocol/client/attachments";
import type { AuditEvent } from "@sylo/protocol/client/audit";
import type { CallSettings, CallSettingsFrame, EnvelopeFrame, VoiceCloneFrame } from "@sylo/protocol/client/call";
import type { HeldCall } from "@sylo/protocol/client/call-held";
import type { VoiceCloneTake } from "@sylo/protocol/client/call-kept";
import { speaks } from "@sylo/protocol/client/caps";
import type { ClientLogApp, ClientLogEntry } from "@sylo/protocol/client/client-log";
import type { DetailChange, PersonChange } from "@sylo/protocol/client/details";
import type { FeedView } from "@sylo/protocol/client/feed-held";
import type {
  AppActivityFrame,
  AppGrantFrame,
  AppGrantsFrame,
  AppResultFrame,
  AppRoutinesFrame,
  ApprovalCardFrame,
  AppSecretsFrame,
  AutonomyLevel,
  BuiltinSkillsFrame,
  BundleDataFrame,
  BundlesFrame,
  CardFrame,
  ChatEntry,
  ClientFrame,
  ConfirmCardFrame,
  ConnectionsHeldFrame,
  ContactsFrame,
  DevicesFrame,
  GhostLine,
  GhostLostFrame,
  GhostReplyFrame,
  HubDataFrame,
  HubStateFrame,
  JournalFrame,
  ListedConnector,
  ListedHost,
  LookBrief,
  LookRecipeResultFrame,
  NoteSubject,
  OnboardingFrame,
  OnboardingStep,
  PayFrame,
  PayRequestFrame,
  PodLoginCopyFrame,
  PodLoginPutFrame,
  PodLoginsFrame,
  PrefsFrame,
  PresenceFrame,
  RemoteFileFrame,
  RemoteFoldersFrame,
  RemoteGrantInfo,
  RemoteInterruptFrame,
  RemoteListFrame,
  RemoteMarkFrame,
  RemoteMarksFrame,
  RemoteModelsFrame,
  RemoteReadFrame,
  RemoteSendFrame,
  RemoteSetupFrame,
  RemoteStartFrame,
  RoutineCardFrame,
  RoutinesFrame,
  SessionFrame,
  SigninFrame,
  SigninHold,
  SigninHoldWord,
  SourceKind,
  SourceOrigin,
  SourceRecognition,
  StickersFrame,
  SyloProfileFrame,
  ThreadFrame,
  TodosFrame,
} from "@sylo/protocol/client/frames";
import { ACTS_FIRST_MARK, CHATS_SYNC_LIMIT, LITERAL_MARK, MAX_CHATS_GET, PROTOCOL_MINOR, schemeMark } from "@sylo/protocol/client/frames";
import { HOME_BACK_MARK } from "@sylo/protocol/client/home";
import type { IdeasView } from "@sylo/protocol/client/ideas-held";
import type { KeepingSetting } from "@sylo/protocol/client/keeping";
import type { LinkProvider, ModelLinkGiveFrame, ModelProvider, ModelSetFrame, ModelSettingsFrame } from "@sylo/protocol/client/model";
import type { ImportTask, NotesView } from "@sylo/protocol/client/notes";
import type { PageEditTarget, PagesView, PageWhich } from "@sylo/protocol/client/pages";
import type { PayAnswer, PayStopView } from "@sylo/protocol/client/pay-held";
import { MAX_PICTURE_GET } from "@sylo/protocol/client/pictures";
import type { PrefsChange } from "@sylo/protocol/client/prefs";
import type { RemindersFrame } from "@sylo/protocol/client/reminders";
import type { PeersReason, RequestActFrame, RequestEvidenceGetFrame, RequestsGetFrame, RequestsServerFrame } from "@sylo/protocol/client/requests";
import {
  type AccountReturn,
  type AutonomyView,
  type ChatEvent,
  ChatSession,
  type InputProblem,
  type KeepingView,
  keptPending,
  type MusicClientFrame,
  type NotesTarget,
  type OpOptions,
  type Pending,
  type Run,
  type ServerProofs,
  type SessionSigner,
  type SigninHow,
  type SigninKept,
  type SigninReply,
  type SigninReplyKind,
  type SigninStale,
  type Step,
  type ThreadChange,
  type Where,
} from "@sylo/protocol/client/session";
import type { SourcesView } from "@sylo/protocol/client/sources";
import type { UncensoredFrame } from "@sylo/protocol/client/uncensored";
import type { VaultAnswerFrame, VaultRequestFrame } from "@sylo/protocol/client/vault-requests";
import type { CustomWord } from "@sylo/protocol/client/voice";
import type { PermissionLevel } from "@sylo/protocol/connectors/record";
import app from "../../../app.json";
import type { CompanionEnd, CompanionProving } from "../companion/companion-core.ts";
import { namedScheme, ownApplicationId } from "../config/build-identity.ts";
import { thisMachineMark } from "../desktop/this-machine.ts";
import type { DeviceSigner } from "../device/app-device.ts";
import { presenceRole } from "../device/custody-state.ts";
import { appLog } from "../diagnostics/app-log.ts";
import { fileLibrary } from "../files/files.ts";
import { KnownFiles, withFileNotes } from "../files/provenance.ts";
import { setGuest } from "../guest.ts";
import type { HomeDevice } from "../home/device.ts";
import { TicketShelf } from "../home/tickets.ts";
import { HomeReach, type HomeView } from "../home/transport.ts";
import type { ContactList, ContactsChange, ContactsEvent } from "../people/contacts-client.ts";
import { newId as randomId } from "../platform/random.ts";
import type { ApprovalDevice, ApprovalSigned, ApprovalWords, EmailParts } from "./approval.ts";
import {
  Connection,
  type ConnectionObserver,
  type ConnectionOptions,
  type ConnectionStatus,
  type DataServerFrame,
  type NetworkEvents,
  type ProbeResult,
  type ProvingToken,
  platformSocket,
  type SocketFactory,
} from "./connection.ts";
import { forgetOpened, type HistoryMemory, type HistoryRequest, type HistoryResult, nothingKept, planRead, takePage } from "./history-reads.ts";
import { fitOpen, isCurrentKept, KEEP_MAIN, type KeptChat, keptEvents, keptTop, OPEN_BYTES } from "./kept-chat.ts";
import { tellOutdated } from "./outdated.ts";
import { shownEvents, shownStep } from "./shown-refs.ts";
import { type DeletedMessage, type HistoryWindow, type StepView, Thread, type ThreadItem } from "./thread.ts";
import { createThumbTap, type ThumbWire } from "./thumb-wire.ts";

/**
 * The app's name and version in `hello`, for your Sylo's logs: the version in the app's config, which the stores get too. Its marks say this build draws
 * a literal line as one (rule 982), which a held call's line needs for the person's yes to lift it, that it shows a Sylo back from a computer
 * (`home_back`, rule 997), and, last, that it speaks the words of
 * Transcendence acting first (rule 224): your Sylo acts first only for a level chosen from a connection that carries it.
 */
export const CLIENT_NAME = named((scheme) => `sylo-app/${app.expo.version}${LITERAL_MARK}${HOME_BACK_MARK}${scheme}${ACTS_FIRST_MARK}`);

/**
 * A `hello`'s name with this build's own scheme among its marks (`+s.`, client protocol rule 105) where the build is not the app itself, so the
 * return from connecting an account comes back to this build. Left out where the name would pass the 64 characters a `hello` takes.
 */
function named(name: (schemeMark: string) => string): string {
  const marked = name(schemeMark(namedScheme(ownApplicationId())));
  return marked.length <= 64 ? marked : name("");
}

/**
 * `CLIENT_NAME` as each `hello` says it: a desktop app on a Mac adds which computer it is (`+m.`, client protocol rule 824) before the acts-first mark, so
 * the person's Sylo knows which of their Macs "this computer" is. Read at each connection, since the Mac says who it is a moment after the app starts.
 */
export function clientName(): string {
  return named((scheme) => `sylo-app/${app.expo.version}${LITERAL_MARK}${HOME_BACK_MARK}${thisMachineMark()}${scheme}${ACTS_FIRST_MARK}`);
}

/** Something to tell the person once, about what they just did. */
/** What a ghost chat hears of the connection (client protocol, rules 1128 and 1129). */
export type GhostEvent =
  | { readonly kind: "reply"; readonly reply: GhostReplyFrame }
  | { readonly kind: "lost"; readonly lost: GhostLostFrame }
  /** The object refused a frame (`device_required`, `invalid_frame`): an error frame names no ghost, so a message still waiting for its reply is the one refused. */
  | { readonly kind: "refused"; readonly code: string };

export type Notice =
  | { readonly kind: "not_sent"; readonly problem: InputProblem }
  | { readonly kind: "stop_not_sent" }
  | { readonly kind: "steered_as_message" }
  /** A pause or an unlink of a linked computer (a Mac's hands) wasn't sent: the connection isn't open, or your Sylo takes no hosts. Never sent late. */
  | { readonly kind: "host_not_sent"; readonly action: "pause" | "forget" }
  /**
   * This device signed no approval of the card: it can't read it, the card's time has passed, or the card isn't the one the screen showed
   * when the yes was given (it changed, or another came under its id).
   */
  | { readonly kind: "approval_not_signed" };

/**
 * This device's answer to an approval card: none yet, on its way until the card shows what became of it, refused by your Sylo, or a yes that
 * went nowhere on this device.
 */
export type ApprovalAnswer =
  | { readonly kind: "none" }
  /** `confirming` while this device asks the person first (Face ID, a fingerprint, the passcode): nothing is signed or sent until they do. */
  | { readonly kind: "sending"; readonly decision: "approve" | "decline"; readonly confirming?: true }
  /** With the crypto objects spec's code, such as `expired`: the card stays open, and the person may approve again (rule 98). */
  | { readonly kind: "refused"; readonly code: string }
  /**
   * Nothing was signed or sent, and the card stays open: the person dismissed the check (`cancelled`), none is set up on this device
   * (`unavailable`), this phone's keys haven't moved into its secure hardware yet (`keys_moving`), or this device couldn't sign for the card,
   * or the chat wouldn't send what it signed (`not_signed`).
   */
  | { readonly kind: "unconfirmed"; readonly reason: Unconfirmed };

/** Why a yes on an approval card went nowhere: see `ApprovalAnswer`. */
export type Unconfirmed = "cancelled" | "unavailable" | "keys_moving" | "not_signed";

/** An approval card waiting for the person (client protocol, rules 94 to 101), as the screen shows it. */
export interface ApprovalView {
  readonly cardId: string;
  /** When your Sylo stops waiting for an answer. */
  readonly expires: number;
  /** The background run that asked; absent when a turn asked. */
  readonly runId?: string;
  /** The side thread of the turn or run that asked; absent for the main thread. */
  readonly thread?: string;
  /** What the card says, written on this device from the action object; undefined when this device can't read it, and signs nothing. */
  readonly words: ApprovalWords | undefined;
  /**
   * Names what this device read to write `words`: one card's action and time limit. It holds nothing of either. `approve` takes it back, so
   * a yes signs only what the screen that gave it showed. Absent when there is nothing here to approve.
   */
  readonly reading?: string;
  /**
   * Your Sylo sent this card again changed while it was open: another action, time limit, thread or run (client protocol, rule 96). This
   * device shows no words for it and approves nothing under it; `decline` still answers it.
   */
  readonly isChanged?: true;
  /**
   * The first card this one stands in for: a card the person revised is withdrawn and a new one opens (client protocol, rule 748), which
   * the screen shows in the same place, as the same card. Its own id when it was never revised.
   */
  readonly root?: string;
  /** Whether this device may revise it now: an email, on a connection of a full device that takes `revise` (rule 748). */
  readonly canRevise?: boolean;
  /** This device's `revise` of it is on its way. */
  readonly isRevising?: true;
  readonly answer: ApprovalAnswer;
  /** A pre-approval could cover its action: the card offers Always approve, which opens that account's settings (client protocol, rule 807). */
  readonly always?: true;
  /** A purchase that repeats one that ended at this time (epoch milliseconds), as your Sylo knows it (client protocol, rule 1001). */
  readonly repeat?: number;
  /** A reply's card names who it left off its recipients because only a message's text names them (capability `card_left_off`): shown with a way to add them. */
  readonly leftOff?: readonly string[];
  /** The connected account its action acts through, as this device read it; undefined when it can't read the card. */
  readonly connection?: string;
}

/**
 * An action held under a pre-approval (client protocol, rule 806): going out at `until` unless a device cancels it, then how it ended. Its
 * words are this device's own, written from the action object as an approval card's are.
 */
export interface HeldView {
  readonly heldId: string;
  readonly state: "holding" | "cancelled" | "sent" | "stopped";
  readonly outcome?: "done" | "failed" | "interrupted";
  readonly until: number;
  readonly thread?: string;
  readonly runId?: string;
  readonly words: ApprovalWords | undefined;
  readonly connection: string | undefined;
}

/** How many holds the chat remembers for a listener that comes late (`onHeld`): the server's sync brings those of the last 24 hours. */
export const HELD_KEPT = 20;

/** What came of this device's revision of an email: the card that stands in its place, or why none does. */
export type ReviseOutcome =
  | { readonly ok: true; readonly cardId: string }
  | { readonly ok: false; readonly code: "unavailable" | "busy" | "timeout" | "not_sent" | "not_open" | "not_revisable" | "invalid_message" | "unchanged" };

/** How long a revision waits for your Sylo's answer before the screen says it didn't come. */
const REVISE_WAIT_MS = 15_000;
// A Sylo refuses approvals signed in its storage's first two minutes (crypto objects spec, rule 78), and that start precedes the refusal:
// so a yes signed this long after the refusal passes.
const RESIGN_MS = 125_000;
/** How long a signer call may stay unanswered before the next connection attempt asks again (the connection gives an attempt up after 20 s). */
const SIGNER_WAIT_MS = 15_000;

/** What became of an approval card this device saw open: approved (with how carrying it out ended, once it has), declined, expired or withdrawn. */
export interface ApprovalReceipt {
  readonly cardId: string;
  readonly state: Exclude<ApprovalCardFrame["state"], "open">;
  readonly outcome?: ApprovalCardFrame["outcome"];
  readonly words: ApprovalWords | undefined;
}

/** This device's answer to a routine card: none yet, on its way until the card shows what became of it, or refused by your Sylo. */
export type RoutineAnswer =
  | { readonly kind: "none" }
  | { readonly kind: "sending"; readonly decision: "sign" | "decline" }
  /** With the crypto objects spec's code or `wrong_routine`: the card stays open (client protocol, rule 114). */
  | { readonly kind: "refused"; readonly code: string };

/** A routine card waiting for a device (client protocol, rules 111 to 114), as the screen shows it: its words come from its schedule and scopes. */
export interface RoutineCardView {
  /** The card as it opened: the only schedule and scopes this device writes words from or signs. */
  readonly card: RoutineCardFrame;
  /** Names that card to the screen: `signRoutine` takes it back, so a yes signs only the card the screen showed. Absent on a card that changed. */
  readonly reading?: string;
  /** Your Sylo sent this card again changed while it was open (client protocol, rule 113): this device signs nothing under it, and still declines. */
  readonly isChanged?: true;
  /**
   * Drawn from what the last launch kept, and no connection has named it yet (the session's `isNamed`): it may have ended while this device was away. Whatever
   * acts with no person's tap acts on a card without this mark only; the person's own tap is held until the sync anyway.
   */
  readonly isUnconfirmed?: true;
  readonly answer: RoutineAnswer;
}

/** What became of a routine card this device saw open: signed, declined, expired or withdrawn. */
export interface RoutineReceipt {
  readonly cardId: string;
  /** The chat the card was asked in (absent for the main chat): its receipt stands there and in no other. */
  readonly thread?: string;
  readonly state: Exclude<RoutineCardFrame["state"], "open">;
}

/** The receipts a snapshot keeps: the latest few, newest last. */
const MAX_RECEIPTS = 3;
/** How many answered questions `ChatSnapshot.answeredCards` keeps: more than the open ones can be (rule 35), so one still drawn is never missed. */
const ANSWERED_CARDS_KEPT = 16;

/** What this device read for an open approval card: its words, and the very frame they were written from. */
interface ApprovalReading {
  /** The frame the chat held when the words were written: an approval is signed for this frame's action, and only while the chat still holds it. */
  readonly card: ApprovalCardFrame;
  readonly token: string;
  readonly words: ApprovalWords | undefined;
  /** Which of the device's readings of its account labels the words were written with. */
  readonly labels: number;
}

// A reading's name for the screen: a count, so it holds nothing of the card, and none is used twice while the app runs.
let readingCount = 0;
function nextReading(): string {
  readingCount += 1;
  return `reading-${readingCount}`;
}

/** A side thread's title, pin and archive as your Sylo keeps them (client protocol, rule 90): no title until the person gives one. */
export interface KeptThread {
  readonly title?: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  /** When the chat began and its newest message, from your Sylo's chat entry (capability `chats`, rule 1105); absent where the connection keeps none. */
  readonly made?: number;
  readonly last?: number;
}

export type { HistoryRequest, HistoryResult };

/** What the screen needs to know of the history behind the thread on screen. */
export interface HistoryView {
  /** The thread shows this run of messages in place of its live end. */
  readonly window: HistoryWindow | undefined;
  /** In the window: whether messages are kept before its first and after its last. */
  readonly more: { readonly before: boolean; readonly after: boolean };
  /** The threads (the main thread as "") known to have nothing earlier than what they show. */
  readonly exhausted: ReadonlySet<string>;
  /** The threads (the main thread as "") whose newest page was read on this connection and are not read again until a message of theirs arrives. */
  readonly opened: ReadonlySet<string>;
  /** Whether the transcript holds a message of the thread's own (the main thread as undefined): cards and chips drawn there are not one. */
  readonly holds: (thread: string | undefined) => boolean;
  /** A read of history is waiting for its answer. */
  readonly reading: boolean;
  /**
   * Which connection the store is on: one more each time your Sylo's `welcome` arrives. A read that was answered "offline" or "unsupported" can
   * only come out differently on another connection, so the screen asks it again only when this has changed.
   */
  readonly connection: number;
}

/** How long a read of history waits for its page. */
const HISTORY_WAIT_MS = 12_000;
/** The least time between two tells of the chat's listeners while a sync replays. */
const CATCH_UP_NOTIFY_MS = 150;
/** How many side threads (pinned first) are read in the background after a sync, and how long apart: each is one list of the record's 300 a minute. */
const WARM_SIDES = 30;
const WARM_GAP_MS = 250;

/** A sign-in request that waits on the person: its task, the request, and the side chat the task is in (none for the main chat). */
export interface SigninAsk {
  readonly runId: string;
  readonly requestId: string;
  readonly thread?: string;
}

export interface ChatSnapshot {
  readonly items: readonly ThreadItem[];
  /** The documents your Sylo wrote that this device knows of (client protocol, rules 427 to 446), not those gone, the latest change first. */
  readonly documents: readonly ArtifactRef[];
  /** What the running turn has done before its first message lands (client protocol, rules 57 to 60). */
  readonly steps: readonly StepView[];
  readonly presence: PresenceFrame | undefined;
  readonly runs: readonly Run[];
  /**
   * The open cards, oldest first, leaving out the ones this device settled (`settledCards`): a question the person answered or turned down
   * here is no longer waiting, whatever your Sylo still holds. Every count of what waits reads this.
   */
  readonly cards: readonly CardFrame[];
  /**
   * The cards this device settled, until your Sylo refuses the answer; kept after your Sylo closes them, for the receipts. Questions: answered, turned
   * down, or answered in words. Approvals: with a decision on its way (`answer.kind` is `sending`, the check for a yes included), until a refusal or a
   * check the person dismissed opens them again. An approval stays in `approvals` for its card to show where it stands, but it is not waiting: every
   * count and mark of what waits (core/chat/asks-by-chat.ts) leaves out what is in here.
   */
  readonly settledCards: ReadonlySet<string>;
  /**
   * The questions your Sylo marked answered, from any device, with the option ids chosen (client protocol, rule 36): the card leaves `cards` as
   * it ends, so this is what tells an answer given on another device from a question closed unanswered. The newest few are kept.
   */
  readonly answeredCards: ReadonlyMap<string, readonly string[]>;
  /** The approval cards waiting for the person, oldest first. */
  readonly approvals: readonly ApprovalView[];
  /** What became of the latest approval cards this device saw open, newest last. */
  readonly approvalReceipts: readonly ApprovalReceipt[];
  /** The routine cards waiting for a device, oldest first. */
  readonly routineCards: readonly RoutineCardView[];
  /** The confirm cards your Sylo holds (client protocol, rules 228 to 231), oldest first; the asks count the open ones. */
  readonly confirmCards: readonly ConfirmCardFrame[];
  /**
   * The sign-in requests that wait on the person, one for each task, oldest first, each with the chat its task is in (client protocol, rules 591 and 596): open, and
   * not answered or declined on this device. What the sidebar's dots, the Chat tab's badge and "Needs you" count (./asks-by-chat.ts).
   */
  readonly signinAsks: readonly SigninAsk[];
  /** What became of the latest routine cards this device saw open, newest last. */
  readonly routineReceipts: readonly RoutineReceipt[];
  /** Every routine your Sylo holds, as it last listed them, or undefined until a connection that takes routines says (client protocol, rule 116). */
  readonly routines: RoutinesFrame | undefined;
  /** This device's pauses (true) and resumes (false) the list doesn't show yet, by routine. */
  readonly routinesPausing: ReadonlyMap<string, boolean>;
  /** The routines this device sent a renewal for that the list doesn't show yet. */
  readonly routinesRenewing: ReadonlySet<string>;
  readonly status: ConnectionStatus;
  /** What lies behind the transcript beyond the sync's latest messages, and whether a window around an old message is shown. */
  readonly history: HistoryView;
  /** The connection has its `welcome`: messages go straight out. */
  readonly isOpen: boolean;
  /**
   * The phone can't reach its Sylo, whatever the connection is doing: the edge doesn't answer, the platform says there is no network, or an
   * open socket has gone quiet and its ping is unanswered. The connection is the one place that knows (./connection.ts); absent while the link is up.
   */
  readonly isLinkDown?: true;
  /** Your Sylo speaks a newer protocol: the app needs updating. */
  readonly isOutdated: boolean;
  /**
   * Where the person's Sylo lives and whether it can be reached (client protocol, rules 946 to 956): its computer's online state, the messages
   * waiting for it and a disk nearly full there. Every chat's store gives it; a snapshot made elsewhere (a sample) may leave it out.
   */
  readonly home?: HomeView;
  /**
   * This chat is a browser's companion (client protocol, rules 250 to 260): it reads and chats, and leaves what a device signs (approvals,
   * routines, connecting accounts, the autonomy level) to a full device, whose cards it shows as waiting there.
   */
  readonly isCompanion?: true;
  /**
   * The login this chat spoke under is over and it connects no more: a companion's grant ended or was refused (rules 251 and 255), or this
   * device was removed (rule 258). The connection's status is then `stopped`.
   */
  readonly hasEnded?: true;
  /** A turn is running or a reply is being written, so there is something for stop to stop. */
  readonly isReplying: boolean;
  readonly notice: (Notice & { readonly id: number }) | undefined;
  /** Your Sylo's name and character as it last said them, if it has any. */
  readonly profile: SyloProfileFrame | undefined;
  /**
   * The person's apps, saved skills and soul in use as this device shows them: your Sylo's last word with this device's own change over it until it
   * shows it back (client protocol, rules 837 and 838). Undefined until a device sets a record, when the build's defaults stand (apps spec, rule 5).
   */
  readonly appsRecord: AppsRecord | undefined;
  /** How each Hub tool app of the record stands on your Sylo, as it last said (client protocol, rule 837); undefined from a Sylo below 1.234. */
  readonly hubStatus: HubStatus | undefined;
  /**
   * The person's display preferences as this device shows them: your Sylo's last word with this device's own change over it until it shows it back
   * (client protocol, rule 1000). Undefined until a device sets one.
   */
  readonly prefsView: PrefsChange | undefined;
  /** The same as your Sylo last said them, without this device's own change over them: what tells a change has been taken (rule 1000). */
  readonly prefsHeld: PrefsChange | undefined;
  /** The side threads this device asked to erase whose erasure hasn't come yet (client protocol, rule 65). */
  readonly erasing: readonly string[];
  /** The side threads erased, on this device or another, and not written in since (rule 64). */
  readonly erased: readonly string[];
  /** The messages your Sylo deleted for good while this device was connected, with their words (client protocol, rule 646). */
  readonly deletedMessages: readonly DeletedMessage[];
  /** Each side thread's latest erasure this device heard of, by seq, kept after the thread is written in again (rules 64 and 68). */
  readonly erasures: ReadonlyMap<string, number>;
  /** Your Sylo said the history it keeps apart lags (rule 67): what the backend holds may lack its newest messages and erasures. */
  readonly historyLagging: boolean;
  /** The replay after the first welcome has landed: the thread shows everything your Sylo kept. */
  readonly hasSynced: boolean;
  /** Before that, the thread shows what this device kept from its last launch (./kept-chat.ts), which the sync brings up to date. */
  readonly isRestored: boolean;
  /** This connection's sync is over: what the snapshot shows is your Sylo's, reactions included (client protocol, rule 71). */
  readonly isSynced: boolean;
  /** Your Sylo keeps side threads' titles, pins and archives: the connection's `welcome` said minor 2 or more (client protocol, rule 89). */
  readonly keepsThreads: boolean;
  /** A sealed Sylo without keys has sent only its presence so far: `threads` isn't all it keeps until the rest of the sync comes (rule 48). */
  readonly isSyncHeld: boolean;
  /** Each side thread's title, pin and archive as your Sylo last showed them, by thread (rules 90 to 92). */
  readonly threads: ReadonlyMap<string, KeptThread>;
  /** This device's changes to side threads your Sylo hasn't shown back yet, by thread: the list shows them over `threads` (rule 93). */
  readonly threadChanges: ReadonlyMap<string, ThreadChange>;
  /** The account's linked hosts as your Sylo last listed them: none until a connection that takes hosts says (rule 79). */
  readonly hosts: readonly ListedHost[];
}

/** What your Sylo says of routines: a card's change, a refusal of this device's intent, or the list (client protocol, rules 111 to 120). */
export type RoutineEvent = Extract<
  ChatEvent,
  { readonly kind: "routine_card" | "routine_refused" | "routines" | "routine_run" | "routine_run_end" | "routine_set" | "synced" }
>;

/** What your Sylo says of a task's own key (client protocol, rules 1022 to 1027): the request to sign one, that it is held, that the task is over, or that the request is. */
export type TaskKeyEvent = Extract<ChatEvent, { readonly kind: "task_key" }>;

/** What your Sylo says of the person's own model: the choice changed, or what became of this device's key check or change (client protocol, rules 901, 904 and 905). */
export type ModelEvent = Extract<ChatEvent, { readonly kind: "model_settings" | "model_op" | "model_link" }>;

/** What your Sylo says of the person's devices and web logins: the list, and a device removed (client protocol, rules 256 and 258). */
/** Your Sylo's answers to Remote's requests (client protocol, rule 844): the sessions, the lines, how a call ended; or that one wasn't sent. */
export type RemoteEvent = Extract<ChatEvent, { readonly kind: "remote" | "remote_not_sent" }>;

export type DevicesEvent = Extract<ChatEvent, { readonly kind: "devices" | "device_removed" }>;

/**
 * What your Sylo says of a background run: it started, its state or label changed, or it ended, how and when (client protocol, rules 27, 28
 * and 154); or the session let go of one past the most it follows (`run_dropped`), which may still be going. The snapshot's `runs` holds
 * only the runs still followed, so how one ended is heard here or not at all.
 */
export type RunEvent = Extract<ChatEvent, { readonly kind: "run_start" | "run_update" | "run_end" | "run_dropped" }>;

/**
 * What became of this device's ask to watch a browser task (`view`: offered, refused, offline or unsupported), and the end of a view it was
 * offered (client protocol, rules 338 to 345). An offer holds the view's one-time session and relay credential: whoever hears it keeps them
 * in memory and never logs them (rule 346).
 */
export type ViewEvent = Extract<ChatEvent, { readonly kind: "view" | "view_end" }>;

/** The sign-in replies a device still holds, by request (client protocol, rule 594): what is kept across a restart of the app. */
export type SigninReplies = Readonly<Record<string, SigninReply>>;

/**
 * What your Sylo says of sign-in requests (client protocol, rules 591 to 600 and 739): one opened or changed (`signin`), one a reconnect's sync
 * no longer names (`signin_gone`), what became of this device's answer or decline (`signin_sent`), how its look for an emailed code goes
 * (`signin_mail`) and what became of this device's ask for one (`signin_mail_sent`). Their seals and origins are never logged.
 */
export type SigninEvent = Extract<
  ChatEvent,
  { readonly kind: "signin" | "signin_gone" | "signin_released" | "signin_sent" | "signin_mail" | "signin_mail_sent" }
>;
/** Your Sylo's request to change the vault or the level opened or ended (client protocol, rules 819 to 824). */
export type VaultRequestEvent = Extract<ChatEvent, { readonly kind: "vault_request" }>;

/**
 * What your Sylo says of paying from the card store (client protocol, rules 655 to 664): a request opened or changed (`pay`), one a sync no
 * longer names (`pay_gone`), the held request to this device (`pay_request`), an approval refused (`pay_refused`), the stop (`pay_stop`), and
 * what became of what this device sent (`pay_sent`). A held request and an answer hold a merchant's keys for its processor: never logged.
 */
export type PayEvent = Extract<ChatEvent, { readonly kind: "pay" | "pay_gone" | "pay_request" | "pay_refused" | "pay_stop" | "pay_sent" }>;

const PAY_EVENTS: ReadonlySet<string> = new Set(["pay", "pay_gone", "pay_request", "pay_refused", "pay_stop", "pay_sent"]);

/** What a companion is told of a payment request that waits on the person's phone (rule 747): it opened or moved on, or it ended. */
export type PayWaitEvent = Extract<ChatEvent, { readonly kind: "pay_waiting" | "pay_waiting_gone" }>;

function isOfPayWaits(event: ChatEvent): event is PayWaitEvent {
  return event.kind === "pay_waiting" || event.kind === "pay_waiting_gone";
}

/**
 * What your Sylo says of phone calls (client protocol, rules 697 to 724): a call opened or changed or a line of it (`call`, read whole from
 * `ChatStore.calls`), one let go (`call_gone`), what became of a note, an End or a listen-in (`call_op`), a listen-in's offer and its end. A
 * call's words are the person's content, and an offer's relay credential is the listener's alone: none of it is logged.
 */
export type CallEvent = Extract<ChatEvent, { readonly kind: "call" | "call_gone" | "call_op" | "call_listen" | "call_listen_end" }>;

const CALL_EVENTS: ReadonlySet<string> = new Set(["call", "call_gone", "call_op", "call_listen", "call_listen_end"]);

function isOfCalls(event: ChatEvent): event is CallEvent {
  return CALL_EVENTS.has(event.kind);
}

/**
 * What your Sylo says of the kept calls and the choices around them (client protocol, rules 708 to 720): a page of the history, one call, the
 * call settings, the person's own voice and the Transcendence envelope changed (read them again from `ChatStore`), and what became of an op.
 */
export type KeptCallsEvent = Extract<
  ChatEvent,
  { readonly kind: "calls_page" | "call_record" | "call_settings" | "voice_clone" | "envelope" | "call_kept_op" }
>;

const KEPT_CALL_EVENTS: ReadonlySet<string> = new Set(["calls_page", "call_record", "call_settings", "voice_clone", "envelope", "call_kept_op"]);

function isOfKeptCalls(event: ChatEvent): event is KeptCallsEvent {
  return KEPT_CALL_EVENTS.has(event.kind);
}

function isOfPays(event: ChatEvent): event is PayEvent {
  return PAY_EVENTS.has(event.kind);
}

/**
 * What your Sylo says of the person's notes (client protocol, rules 137 to 153): `notes`, what `ChatStore.notes` gives changed; `note`, one
 * note kept, corrected, removed or put back, by a device or by your Sylo; `note_result`, what became of an op this device made. A `note`
 * for your Sylo's own change carries `was`, the words before it: it is handed on as it came and kept nowhere here.
 */
export type NoteEvent = Extract<ChatEvent, { readonly kind: "notes" | "note" | "note_result" }>;

/**
 * What your Sylo says of the sources facts cite and of a paste brought in (client protocol, rules 359 to 386 and 447 to 466): `sources`, what
 * `ChatStore.sources` gives changed; `source`, one source made or changed; `source_view`, one source read whole that this device asked for;
 * `source_import_result`, what became of a part of a paste this device sent. Counts, ids and fixed words; a pasted part is read only
 * through `source_view` and kept nowhere here.
 */
export type SourceEvent = Extract<ChatEvent, { readonly kind: "sources" | "source" | "source_view" | "source_import_result" }>;

/**
 * What your Sylo answers to this device's `askMessagesAround` (rules 387 to 395): the page of messages around one `seq`, or why not. Held
 * nowhere: whoever asked draws it.
 */
export type AroundEvent = Extract<ChatEvent, { readonly kind: "messages_around" }>;

/**
 * What your Sylo answers to this device's `askSearch` (rules 509 to 517): the messages of every thread that hold the query's words, newest first,
 * or why not. Held nowhere: whoever asked draws it.
 */
export type SearchEvent = Extract<ChatEvent, { readonly kind: "search" }>;

/** A page's picture as your Sylo holds it, or why one this device put was not kept (rules 618 to 623). Held nowhere here: the pictures' store keeps them. */
export type PictureEvent = Extract<ChatEvent, { readonly kind: "picture" }>;
/** Where a move to the person's computer stands, as the cloud Sylo tells this connection (client protocol, rules 958 and 959). */
export type HomeMoveEvent = Extract<ChatEvent, { readonly kind: "home_move" }>;
export type ThumbEvent = Extract<ChatEvent, { readonly kind: "thumb" }>;
/** A task's page at near full size, sealed, as your Sylo answers `getStill` (rules 890 and 891). */
export type StillEvent = Extract<ChatEvent, { readonly kind: "still" }>;
/** Your Sylo holds no page still for the task `getStill` asked about (rule 892). */
export type StillNoneEvent = Extract<ChatEvent, { readonly kind: "still_none" }>;
/** Which pictures your Sylo holds and at which version, told in each sync (rule 621). */
export type PicturesEvent = Extract<ChatEvent, { readonly kind: "pictures" }>;
/** What your Sylo answers to this device's `askSparks` (rules 576 to 583): the person's week of Sparks, or that it can't be asked. Held nowhere. */
export type SparksEvent = Extract<ChatEvent, { readonly kind: "sparks" }>;

/**
 * What your Sylo says of the person's Mepedia pages (client protocol, rules 186 to 195): `pages`, what `ChatStore.pages` gives changed;
 * `page`, one page changed or gone, whoever changed it; `page_article`, one page whole that this device asked for; `page_shown`, the page
 * as it is, before an edit or a removal of this device's is refused for a change meanwhile; `page_result`, what became of one;
 * `page_receipt`, a page your Sylo made, wrote or forgot in a turn of the conversation (rules 201 to 203), to show under that turn's reply:
 * ids, numbers and fixed words, never a word of the page. An article is handed on as it came and kept nowhere here.
 */
export type PageEvent = Extract<ChatEvent, { readonly kind: "pages" | "page" | "page_article" | "page_shown" | "page_result" | "page_receipt" }>;

/**
 * A receipt your Sylo left in a turn, told again in a sync (client protocol, rules 860 to 866): the card that stood under that turn's reply, where
 * it stood, and how the note or page it is about stands now. The snapshot holds nothing of it: each kind's holder (features/chat/noted) hears it here.
 */
export type ReceiptEvent = Extract<ChatEvent, { readonly kind: "receipt" }>;

/**
 * What your Sylo says of the person's feed (client protocol, rules 326 to 336): `feed`, what `ChatStore.feed` gives changed (the posts,
 * the brief, or where the list stands); `feed_result`, what became of an update, a brief, a delete, a restore or a move this device asked for;
 * `feed_media`, one picture's bytes (rule 484), or word that it is gone, busy or could not be asked for.
 */
export type FeedEvent = Extract<ChatEvent, { readonly kind: "feed" | "feed_result" | "feed_media" }>;

/**
 * What your Sylo says of the person's attachments (client protocol, rules 546 to 575): `attach_result`, what became of a part this device sent
 * (a part taken, the attachment kept, or refused); `attach_body`, a picture's bytes or a file's words an ask named, or word that it is gone, busy
 * or has none of that view. Ids, counts and codes; the bytes and words are handed on as they came and kept nowhere here.
 */
/** One part of an attachment as `putAttachment` takes it (client protocol, rule 549). */
export type AttachPart = Parameters<ChatSession["putAttachment"]>[0];

export type AttachEvent = Extract<ChatEvent, { readonly kind: "attach_result" | "attach_body" }>;

/**
 * What your Sylo says of the person's ideas (client protocol, rules 493 to 503): `ideas`, what `ChatStore.ideas` gives changed (the list, or
 * whether a round is going); `idea_result`, what became of a state change or a thumb this device made.
 */
export type IdeasEvent = Extract<ChatEvent, { readonly kind: "ideas" | "idea_result" }>;

/** What your Sylo says of a voice message this device sent or asked to play (client protocol, rules 521 to 537). */
export type VoiceEvent = Extract<ChatEvent, { readonly kind: "voice_not_sent" | "voice_refused" | "voice_text" | "voice_clip" | "voice_clip_missing" }>;
/** The finished recording `sendVoice` takes, and why a message was not sent, read off the session (its own module is not exported). */
export type VoiceTake = Parameters<ChatSession["sendVoice"]>[0];
export type VoiceProblem = Extract<ChatEvent, { readonly kind: "voice_not_sent" }>["problem"];

/**
 * What your Sylo says of the person's setting for what it keeps (client protocol, rules 155 to 165): `keeping`, what `ChatStore.keeping`
 * gives changed (the setting, or the changes of it waiting); `keeping_result`, what became of a change this device made.
 */
export type KeepingEvent = Extract<ChatEvent, { readonly kind: "keeping" | "keeping_result" }>;
/** What your Sylo answered to a rebuild of the person's pages (client protocol, rules 969 to 971). */
export type RebuildEvent = Extract<ChatEvent, { readonly kind: "pages_rebuild" }>;

/** What became of this device's answer to a card of the nightly tidy (client protocol, rule 1021). The cards themselves come as receipts of the kind `dream`. */
export type DreamEvent = Extract<ChatEvent, { readonly kind: "dream_answer" }>;

/**
 * What your Sylo says of the person's autonomy level and its confirm cards (client protocol, rules 222 to 233): `autonomy`, what
 * `ChatStore.autonomy` gives changed; `autonomy_result`, what became of a change this device made; `confirm_card`, a confirm card that
 * opened, changed state, or came again changed while open (`ChatStore.confirmCards` holds the open ones).
 */
export type AutonomyEvent = Extract<ChatEvent, { readonly kind: "autonomy" | "autonomy_result" | "confirm_card" }>;

/**
 * What your Sylo says of the person's sticker book (client protocol, rules 238 to 249): `stickers`, what `ChatStore.stickers` gives
 * changed (the book as last said, or none held any more); `sticker_result`, what became of this device's `stickers_seen` or
 * `sticker_claim`.
 */
/**
 * What your Sylo says of the documents it wrote (client protocol, rules 427 to 440). `artifacts_page` (the library, a page), `artifact_body` (one
 * document's words, or why not) and `artifact_result` (what became of a delete or a keep) answer this device's asks. `artifact` and `artifact_gone`
 * come for every connection when a document is written, changed or gone (rule 433): the Library, which stays mounted and reads its list once, takes
 * them as it takes a file's. They are also in the snapshot's `documents` and on the messages that carry them.
 */
export type DocumentsEvent = Extract<ChatEvent, { readonly kind: "artifacts_page" | "artifact_body" | "artifact_result" | "artifact" | "artifact_gone" }>;

/**
 * What your Sylo says of the person's Files (client protocol, rules 767 to 780): `files_page`, `usage`, `file_body` and `files_result` answer this
 * device's asks; `file` and `file_gone` come for every connection when one is kept, changed or deleted. Nothing of them is in the snapshot.
 */
export type FilesEvent = Extract<
  ChatEvent,
  {
    readonly kind:
      | "files_page"
      | "file"
      | "file_gone"
      | "folder"
      | "folder_gone"
      | "files_result"
      | "file_put_ack"
      | "usage"
      | "file_body"
      | "locked_page"
      | "lock_pw_result"
      | "lock_open_request"
      | "lock_put_request";
  }
>;

export type StickersEvent = Extract<ChatEvent, { readonly kind: "stickers" | "sticker_result" }>;

/**
 * What your Sylo says of the guided start in the conversation (client protocol, rules 284 to 296): `onboarding`, what `ChatStore.onboarding`
 * gives changed (the marker as last said, or none held any more); `onboarding_answer`, what became of this device's `skipOnboarding`.
 */
export type OnboardingEvent = Extract<ChatEvent, { readonly kind: "onboarding" | "onboarding_answer" }>;

/**
 * What your Sylo says of the person's to-do list (client protocol, rules 347 to 358): `todos`, what `ChatStore.todos` gives changed (the list
 * as last said, or none held any more); `todo_result`, what became of this device's `todo_op`.
 */
export type TodosEvent = Extract<ChatEvent, { readonly kind: "todos" | "todo_result" }>;

/** What your Sylo says of the person's reminders (client protocol, rules 877 to 881): `reminders`, what `ChatStore.reminders` gives changed. */
export type RemindersEvent = Extract<ChatEvent, { readonly kind: "reminders" }>;

/**
 * What your Sylo says of its journal (client protocol, rules 312 to 325): `journal`, what `ChatStore.journal` gives changed; `journal_entry`
 * and `journal_summary`, one entry written and one day's summary changed; `journal_page`, `run_detail` and `journal_result`, the answer to a
 * read this device made, or why it got none.
 */
export type JournalEvent = Extract<
  ChatEvent,
  {
    readonly kind:
      | "journal"
      | "journal_entry"
      | "journal_summary"
      | "journal_page"
      | "journal_items"
      | "journal_period"
      | "journal_changed"
      | "run_detail"
      | "browser_tasks"
      | "activity_page"
      | "know_how"
      | "details"
      | "journal_result";
  }
>;

/** The answer to this device's ask for a page of your Sylo's record (client protocol, rules 166 to 171), or why there is none. */
export type DiagnosticsEvent = Extract<ChatEvent, { readonly kind: "diagnostics" }>;

/** What became of this device's ask for your Sylo's greeting (client protocol, rules 213 and 215). */
export type GreetingEvent = Extract<ChatEvent, { readonly kind: "greeting" }>;

/** What your Sylo says about connected accounts, the sub-intents they need and what each connector offers (client protocol, rules 102 to 110 and 783). */
/** The events about connected accounts the connect core hears (`onAccounts`). */
const ACCOUNT_KINDS: ReadonlySet<string> = new Set([
  "intent_request",
  "account_consent",
  "custom_proposed",
  "custom_consent",
  "account_result",
  "account_not_sent",
  "connectors",
  "connections_held",
  "permissions_result",
  "permissions_not_sent",
  "preapproval_result",
  "preapprovals",
  "preapproval_not_sent",
]);

function isAccountEvent(event: ChatEvent): event is AccountEvent {
  return ACCOUNT_KINDS.has(event.kind);
}

export type AccountEvent = Extract<
  ChatEvent,
  {
    readonly kind:
      | "intent_request"
      | "account_consent"
      | "custom_proposed"
      | "custom_consent"
      | "account_result"
      | "account_not_sent"
      | "connectors"
      | "connections_held"
      | "permissions_result"
      | "permissions_not_sent"
      | "preapproval_result"
      | "preapprovals"
      | "preapproval_not_sent";
  }
>;

/**
 * A browser's companion login (core/companion): what proves each connection, and what hears the login end. A chat given one signs nothing and
 * takes no signer.
 */
export interface CompanionLink {
  /** The `companion` frame's members for the connection whose `welcome` carried `activationKey` and `challenge`, or why there are none. */
  prove(activationKey: string, challenge: string): Promise<CompanionProving>;
  /** Your Sylo ended the login, or refused its proof for good: the browser forgets it. */
  ended(how: CompanionEnd): void;
  /**
   * The browser's part in reaching a Sylo on the person's computer (core/companion/home-device.ts), read before each connection opens; none
   * for a login whose transfer carried no head, which reaches a Sylo in the cloud only (client protocol, rules 967 and 968).
   */
  home?(): Promise<HomeDevice | undefined>;
}

/** The person's messages your Sylo hasn't taken (the session's queue, in the order they go), and those shown not sent as taken back too old to go. */
export interface Outbox {
  readonly pending: readonly Pending[];
  readonly unsent: readonly Pending[];
}

/** A pinned install's server, for its connections' proofs (`ChatStoreOptions.server`). */
export interface ChatServer {
  readonly origin: string;
  /** Each socket's edge token, with the word of its own proof of the server, asked just before it: whether that socket is a proven connection. */
  readonly socket: () => Promise<ProvingToken>;
}

export interface ChatStoreOptions {
  readonly url: string;
  /** What this device kept of the chat at its last launch (./kept-chat.ts): shown at once, and the first `hello` asks only for what is newer. */
  readonly kept?: KeptChat;
  readonly token: () => Promise<string>;
  /**
   * The edge token already in hand, if one is valid for more than a minute (core/auth/session-tokens.ts `held`): a connection that is given one
   * opens at once, and the view's endpoint is read without a wait. A device's chat is given it only once its signer has answered, so the first
   * connection still finds the signer before its welcome.
   */
  readonly heldToken?: () => string | undefined;
  /** Lets go of a token the edge may have refused, so the next connection asks for a new one (core/auth/session-tokens.ts `letGo`). */
  readonly tokenFailed?: (token: string) => void;
  /** Renews the token held, if it is near its end, as the app goes to the background (core/auth/session-tokens.ts `renewAhead`). */
  readonly renewAhead?: () => void;
  /** The browser's companion login, for a chat that is a companion's (client protocol, rules 250 to 260); never beside a signer. */
  readonly companion?: CompanionLink;
  /**
   * This device's signer for a sealed Sylo, asked once, before the first connection opens, so the first `welcome` finds it. Undefined, or one
   * that resolves undefined, speaks only to a Sylo that keeps nothing sealed, and signs no approval.
   */
  readonly signer?: () => Promise<DeviceSigner | undefined>;
  /**
   * The server a pinned install's chat connects to (client protocol, rules 1168 and 1169): its origin as the pin keeps it, and each socket's token with its own
   * proof's word, which opens the connection in place of `token`. None for every other install, whose connections are as before.
   */
  readonly server?: ChatServer;
  readonly socket?: SocketFactory;
  /** The newest home ticket this device took, kept in its store (core/home/tickets.ts); kept in memory for this run when absent. */
  readonly tickets?: TicketShelf;
  readonly newId?: () => string;
  /** What `hello` names the app as; `CLIENT_NAME` when absent. */
  readonly client?: string;
  readonly random?: () => number;
  readonly now?: () => number;
  readonly keepaliveMs?: number;
  /** Whether the edge answers at all (./health.ts), asked while the connection isn't open; the connection's word on the link reads it. */
  readonly probe?: () => Promise<ProbeResult>;
  /** The platform's network events, where it has any (./network-events.ts). */
  readonly network?: NetworkEvents;
  /** How many of a thread's messages the transcript keeps drawn when read far back or far on (history-reads.ts `KEEP_ROWS`); the sample data sets fewer. */
  readonly keepRows?: number;
  /** Hears the connection for the app's own log (core/diagnostics). */
  readonly observer?: ConnectionObserver;
  /**
   * Reports an error a listener of the chat threw (core/errors/reporting.ts, content-free), once per listener: the chat and the other listeners go on
   * without it, and a dev build shows it too. Without one, the error is thrown again on its own, where the platform's handler, or a test, sees it.
   */
  readonly reportError?: (error: unknown) => void;
  /** Marks the steps of the way to a welcome, content-free (core/browser/live-trace.ts); see `ConnectionOptions.trace`. */
  readonly trace?: (mark: string) => void;
  /**
   * The time zone the device is in now, by its IANA name, read as each connection opens: `hello` carries it, for the person's days and the
   * zone your Sylo sets times in (rule 246). The device's own zone where absent.
   */
  readonly zone?: () => string | undefined;
  /** The language and region the device is set to as a BCP 47 tag, read as each connection opens: `hello` carries it (rule 990). The device's own where absent. */
  readonly locale?: () => string | undefined;
}

/** A listener's error with no reporter to take it: thrown on its own, after the chat and the other listeners went on. */
function throwApart(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

/** The edge's `/view` on the host a client connection's address names (client protocol, rule 340). */
export function viewUrlOf(url: string): string {
  const parsed = URL.parse(url);
  return parsed === null ? url : `${parsed.protocol}//${parsed.host}/view`;
}

/** The device's time zone by its IANA name, or none when the platform can't say (`hello` then carries none). */
export function deviceZone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" && zone !== "" ? zone : undefined;
  } catch {
    return undefined;
  }
}

/** The device's language and region as a BCP 47 tag such as `en-US`, or none when the platform can't say (`hello` then carries none). */
function deviceLocale(): string | undefined {
  try {
    const locale = Intl.DateTimeFormat().resolvedOptions().locale;
    return typeof locale === "string" && locale !== "" ? locale : undefined;
  } catch {
    return undefined;
  }
}

/** What the Hub's reader hears from the person's Sylo (capability `hub_live`, rule 1110): the head it reads, and the parts of the files that head names. */
export type HubLiveEvent = { readonly kind: "state"; readonly state: HubStateFrame } | { readonly kind: "data"; readonly data: HubDataFrame };

/** What a pod app's screen hears from the pod (client protocol, rules 1087 and 1088). */
export type PodAppEvent =
  | { readonly kind: "data"; readonly data: BundleDataFrame }
  | { readonly kind: "result"; readonly result: AppResultFrame }
  | { readonly kind: "grants"; readonly grants: AppGrantsFrame }
  | { readonly kind: "activity"; readonly activity: AppActivityFrame }
  | { readonly kind: "routines"; readonly routines: AppRoutinesFrame }
  | { readonly kind: "secrets"; readonly secrets: AppSecretsFrame };

/** What the store gives the connection to learn the link by: the edge's health check and the platform's network events, where there are any. */
function linkOptions(options: ChatStoreOptions): Pick<ConnectionOptions, "probe" | "network"> {
  return {
    ...(options.probe === undefined ? {} : { probe: options.probe }),
    ...(options.network === undefined ? {} : { network: options.network }),
  };
}

export class ChatStore {
  readonly #session: ChatSession;
  readonly #thread: Thread;
  readonly #connection: Connection;
  readonly #listeners = new Set<() => void>();
  #lastTold = 0;
  /** Frames of a replay changed the chat since the snapshot was built: the next read of it, or the next tell, builds it. */
  #isStale: boolean = false;
  /** The snapshot moved and the listeners haven't been told. */
  #isUntold: boolean = false;
  #catchUpTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #accountListeners = new Set<(event: AccountEvent) => void>();
  #status: ConnectionStatus = { kind: "stopped" };
  #isLinkDown: boolean = false;
  #notice: ChatSnapshot["notice"];
  #noticeCount = 0;
  #synced: boolean = false;
  /** When a connection last spoke for what is open: now while one is open, else when the chat was kept (`openAt`) or last was. */
  #heardAt: number | undefined;
  /** The chat began from what the last launch kept (./kept-chat.ts), at its start or once the cache opened. */
  #restored: boolean;
  /**
   * What was kept has rows no sync vouched for (an older app's, or a launch's that showed such a copy and never synced): its `lastSeq` isn't
   * kept again until a sync replaced them.
   */
  #restoredOlder: boolean = false;
  /** The chat heard a `welcome`: what it shows came from your Sylo, and what was kept no longer goes under it. */
  #welcomed: boolean = false;
  /**
   * The `lastSeq` of kept rows the first `hello` didn't carry (an older app's, or rows restored late): the session can't tell a reset from
   * it (rule 41), so a `welcome` below it is taken as one here.
   */
  #keptBelow: number | undefined;
  #snapshot: ChatSnapshot;
  #pendingBefore: readonly Pending[] = [];
  /** The question cards this device settled (`settleCard`, `answer`); the snapshot holds a copy, made again only when it differs. */
  readonly #settled = new Set<string>();
  #settledView: ReadonlySet<string> = new Set();
  /** The questions your Sylo marked answered and the options chosen, newest last (`ChatSnapshot.answeredCards`); the snapshot holds this one map, replaced when it changes. */
  #answeredCards: ReadonlyMap<string, readonly string[]> = new Map();
  /** A step of this device's own is being applied, not one the connection heard. */
  #isActing: boolean = false;
  // The session's unconfirmed reactions, read again only when they may have changed: its getter copies them.
  #reacting: ReadonlyMap<number, string | undefined> = new Map();
  // The messages this device asked to delete whose deletion hasn't come back, hidden at once; the same set until it changes (client protocol, rule 647).
  #deleting: ReadonlySet<number> = new Set();
  // Side threads as your Sylo keeps them, and the snapshot's copy, made again only when they changed and a snapshot is built.
  readonly #kept = new Map<string, KeptThread>();
  /** The chat entries this connection's sync held, and the oldest entry it holds so far, which the next `chats_get` reads after (rule 1106). */
  #chatsSynced: number = 0;
  #chatsSyncing: boolean = false;
  #chatsOldest: { readonly last: number; readonly id: string } | undefined;
  #keptView: ReadonlyMap<string, KeptThread> = new Map();
  #keptMoved: boolean = false;
  // The session's own map changes in place, so the snapshot holds a copy of it.
  #threadChanges: ReadonlyMap<string, ThreadChange> = new Map();
  /** The device behind the signer, once it opened on the first connection's way in. */
  #device: DeviceSigner | undefined;
  /** A companion's login, which proves each connection: no device signs anything for this chat. */
  readonly #companion: CompanionLink | undefined;
  /** Where the connections go: the person's Sylo in the cloud, or on their computer through a channel (core/home). */
  readonly #home: HomeReach;
  /** The device behind the signer, on its way in with the first connection's token. */
  #opening: Promise<DeviceSigner | undefined> | undefined;
  /** Whether the signer call in `#opening` has answered, and when it was asked: a call that has waited `SIGNER_WAIT_MS` is not waited on again. */
  #openingDone = false as boolean;
  #openingAt = 0;
  /** A companion's part in reaching a Sylo on the person's computer, read again with each connection's token. */
  #companionHome: HomeDevice | undefined;
  /**
   * What this device read for each open approval card, or `changed` for one your Sylo sent again changed while open. A reading belongs to
   * the frame it was read from, never to the card's id alone: another frame under the id is read afresh, under another name.
   */
  readonly #readings = new Map<string, ApprovalReading | "changed">();
  /** Counts the times the device said what its cards say may have changed: words written before the latest are written again. */
  #labels = 0;
  /** Stops hearing from the device that what its cards say changed: read again then, as when it learns an account's label. */
  #unwatch: (() => void) | undefined;
  /** Your Sylo's refusals of this device's approvals, by card, until the person answers again or the card settles. */
  readonly #refusals = new Map<string, string>();
  /** The cards whose yes this device is confirming with the person now: signed only once they pass the check. */
  readonly #confirming = new Set<string>();
  /** The cards this device sent its signed yes for, until your Sylo answers it or the card settles. */
  readonly #yesSent = new Set<string>();
  /** The cards whose yes waits to be signed again because your Sylo's storage began too recently to take it (`RESIGN_MS`). */
  readonly #resigning = new Map<string, ReturnType<typeof setTimeout>>();
  /** The cards whose yes went nowhere, by card, until the person answers again or the card settles. */
  readonly #unconfirmed = new Map<string, Unconfirmed>();
  /** This device's revisions waiting for your Sylo's answer, by the card revised. */
  readonly #revisions = new Map<string, { readonly done: (outcome: ReviseOutcome) => void; readonly timer: ReturnType<typeof setTimeout> }>();
  /** Which first card each revised card stands in for, so the screen keeps it in the same place (`ApprovalView.root`). */
  readonly #roots = new Map<string, string>();
  /** The cards withdrawn because this device revised them: they leave no receipt, the card that took their place is the answer. */
  readonly #revisedAway = new Set<string>();
  #receipts: readonly ApprovalReceipt[] = [];
  /** Your Sylo's refusals of this device's routine intents, by card, until the person answers again or the card settles. */
  readonly #routineRefusals = new Map<string, string>();
  /** The routine cards this device saw open, so a settled one leaves a receipt. */
  readonly #routinesSeen = new Set<string>();
  /** Each open routine card's name for the screen, with the frame it names: another frame under the id gets another name. */
  readonly #routineReadings = new Map<string, { readonly card: RoutineCardFrame; readonly token: string }>();
  #routineReceipts: readonly RoutineReceipt[] = [];
  readonly #routineListeners = new Set<(event: RoutineEvent) => void>();
  readonly #taskKeyListeners = new Set<(event: TaskKeyEvent) => void>();
  readonly #bundlesListeners = new Set<(frame: BundlesFrame) => void>();
  readonly #builtinSkillsListeners = new Set<(frame: BuiltinSkillsFrame) => void>();
  readonly #lookRecipeListeners = new Set<(result: LookRecipeResultFrame) => void>();
  readonly #ghostListeners = new Set<(event: GhostEvent) => void>();
  readonly #uncensoredListeners = new Set<(frame: UncensoredFrame) => void>();
  readonly #secretsHeard = new Map<string, AppSecretsFrame>();
  readonly #routinesHeard = new Map<string, AppRoutinesFrame>();
  readonly #podLoginsListeners = new Set<(frame: PodLoginsFrame) => void>();
  readonly #contactsListeners = new Set<(event: ContactsEvent) => void>();
  readonly #requestListeners = new Set<(frame: RequestsServerFrame) => void>();
  readonly #podLoginCopyListeners = new Set<(frame: PodLoginCopyFrame) => void>();
  #loginsLease: boolean = false;
  #loginsEpoch: (() => Promise<boolean>) | undefined;
  readonly #podAppListeners = new Set<(event: PodAppEvent) => void>();
  readonly #hubLiveListeners = new Set<(event: HubLiveEvent) => void>();
  /** The runs that keep working while no device is there, by run id, with when that stops (rule 1024). An open request is kept nowhere: it is heard live or not at all (rule 1022). */
  #heldTasks: ReadonlyMap<string, number> = new Map();
  /** The `ended` frames heard, by run: a core that starts late still cancels their intents. */
  readonly #endedTasks = new Map<string, TaskKeyEvent["key"]>();
  readonly #devicesListeners = new Set<(event: DevicesEvent) => void>();
  readonly #runListeners = new Set<(event: RunEvent) => void>();
  readonly #viewListeners = new Set<(event: ViewEvent) => void>();
  readonly #closedListeners = new Set<() => void>();
  readonly #signinListeners = new Set<(event: SigninEvent) => void>();
  readonly #vaultRequestListeners = new Set<(event: VaultRequestEvent) => void>();
  readonly #payListeners = new Set<(event: PayEvent) => void>();
  readonly #payWaitListeners = new Set<(event: PayWaitEvent) => void>();
  readonly #callListeners = new Set<(event: CallEvent) => void>();
  readonly #modelListeners = new Set<(event: ModelEvent) => void>();
  readonly #keptCallListeners = new Set<(event: KeptCallsEvent) => void>();
  /** Where a live view's connection goes, and the token it offers: the client connection's own (client protocol, rule 340). */
  readonly #viewUrl: string;
  /** Where the connection goes: the edge's own address, which its health check sits beside (./health.ts). */
  readonly url: string;
  readonly #viewToken: () => Promise<string>;
  readonly #heldView: (() => string | undefined) | undefined;
  readonly #renewAhead: (() => void) | undefined;
  readonly #reportError: ((error: unknown) => void) | undefined;
  /** The listeners that threw already: each is reported once, however many frames it throws on. */
  readonly #faulted = new WeakSet<object>();
  readonly #noteListeners = new Set<(event: NoteEvent) => void>();
  readonly #remoteListeners = new Set<(event: RemoteEvent) => void>();
  readonly #pageListeners = new Set<(event: PageEvent) => void>();
  readonly #receiptListeners = new Set<(event: ReceiptEvent) => void>();
  readonly #sourceListeners = new Set<(event: SourceEvent) => void>();
  readonly #aroundListeners = new Set<(event: AroundEvent) => void>();
  // The reads of history made for the transcript itself, by request: what each was for and how to answer whoever waits.
  readonly #historyAsks = new Map<
    string,
    { readonly request: HistoryRequest; readonly thread: string | undefined; readonly quiet: boolean; readonly done: (result: HistoryResult) => void }
  >();
  // The background reading of side threads' newest pages after a sync (`#warmSides`).
  #warming: ReturnType<typeof setTimeout> | undefined;
  readonly #memory: HistoryMemory = { exhausted: new Set(), opened: new Set(), more: { before: false, after: false }, keep: undefined };
  #historyView: HistoryView | undefined;
  #welcomes = 0;
  /** The latest `welcome` said `view_late_session`: kept across a dropped connection, so the way back to the app can open a view's connection with the chat's. */
  #lateViewsSaid = false;
  readonly #searchListeners = new Set<(event: SearchEvent) => void>();
  readonly #sparksListeners = new Set<(event: SparksEvent) => void>();
  readonly #pictureListeners = new Set<(event: PictureEvent) => void>();
  readonly #moveListeners = new Set<(event: HomeMoveEvent) => void>();
  readonly #thumbListeners = new Set<(event: ThumbEvent) => void>();
  readonly #stillListeners = new Set<(event: StillEvent | StillNoneEvent) => void>();
  readonly #picturesListeners = new Set<(event: PicturesEvent) => void>();
  readonly #feedListeners = new Set<(event: FeedEvent) => void>();
  readonly #attachListeners = new Set<(event: AttachEvent) => void>();
  readonly #ideasListeners = new Set<(event: IdeasEvent) => void>();
  readonly #voiceListeners = new Set<(event: VoiceEvent) => void>();
  readonly #keepingListeners = new Set<(event: KeepingEvent) => void>();
  readonly #rebuildListeners = new Set<(event: RebuildEvent) => void>();
  readonly #dreamListeners = new Set<(event: DreamEvent) => void>();
  readonly #autonomyListeners = new Set<(event: AutonomyEvent) => void>();
  readonly #diagnosticsListeners = new Set<(event: DiagnosticsEvent) => void>();
  readonly #greetingListeners = new Set<(event: GreetingEvent) => void>();
  readonly #stickerListeners = new Set<(event: StickersEvent) => void>();
  readonly #documentListeners = new Set<(event: DocumentsEvent) => void>();
  readonly #fileListeners = new Set<(event: FilesEvent) => void>();
  readonly #musicListeners = new Set<(event: MusicEvent) => void>();
  readonly #heldListeners = new Set<(held: HeldView) => void>();
  /** The latest of each hold heard, oldest first, the newest `HELD_KEPT`: told again to a listener that comes late. */
  readonly #helds = new Map<string, HeldView>();
  /** The person's Files as this device has read them, for the quiet line under each file an email card attaches. */
  readonly #knownFiles = new KnownFiles();
  #readingFiles = false;
  readonly #onboardingListeners = new Set<(event: OnboardingEvent) => void>();
  readonly #todoListeners = new Set<(event: TodosEvent) => void>();
  readonly #reminderListeners = new Set<(event: RemindersEvent) => void>();
  readonly #journalListeners = new Set<(event: JournalEvent) => void>();
  readonly #accountGoneListeners = new Set<() => void>();
  readonly #now: () => number;
  /** Wakes the session when the next op kept is to be given up (client protocol, rule 174): the session has no clock of its own. */
  #giveUpTimer: ReturnType<typeof setTimeout> | undefined;
  /** The one more try of each request for the `peers` secret this device put off, once its wait is over (people spec, rule 67). */
  readonly #peersTimers = new Map<PeersReason, ReturnType<typeof setTimeout>>();
  /** What the person did before the device behind this chat opened: told to it then. */
  #inFront: boolean | undefined;
  #hasActed: boolean = false;

  constructor(options: ChatStoreOptions) {
    this.#now = options.now ?? Date.now;
    this.#thread = new Thread(options.now);
    this.#memory.keep = options.keepRows;
    // The session takes its signer now; the device behind it opens on the first connection's way in.
    const signer: SessionSigner = {
      session: (activationKey) => this.#device?.session(activationKey),
      // `logins` is signed in two cases only: the device holds its lease (`holdLoginsLease`, the person has an "On its own" login), or the person just passed the device's own
      // check for the making of a login (`grantLogins`, which says `confirmed`). No request of a Sylo makes this device sign it.
      subIntent: (activationKey, scope, confirmed, reason) => {
        if (scope === "logins" && !this.#loginsLease && confirmed !== true) {
          return undefined;
        }
        const asked = this.#device?.subIntent?.(activationKey, scope, confirmed, reason);
        return reason === undefined ? asked : this.#peersAsked(reason, asked);
      },
    };
    this.#companion = options.companion;
    this.#viewUrl = viewUrlOf(options.url);
    this.url = options.url;
    this.#viewToken = options.token;
    this.#heldView = options.heldToken;
    this.#renewAhead = options.renewAhead;
    this.#reportError = options.reportError;
    this.#session = new ChatSession({
      ...this.#serverProofs(options),
      // an older app's copy asks for the whole replay, whose fresh copies take the place of its rows
      afterSeq: options.kept !== undefined && isCurrentKept(options.kept) ? options.kept.lastSeq : 0,
      client: options.client ?? clientName,
      newId: options.newId ?? randomId,
      zone: options.zone ?? deviceZone,
      locale: options.locale ?? deviceLocale,
      ...(options.companion === undefined ? { signer } : { companion: true }),
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    const token = this.#tokenFor(options);
    const { home, socket } = routedSockets(options, () => this.#device?.home ?? this.#companionHome, this.#session);
    this.#home = home;
    const thumbTap = createThumbTap(() => this.#session.serverMinor, {
      companion: options.companion !== undefined,
      media: () => speaks(this.#session.speech, "drive_media"),
    });
    this.thumbWire = thumbTap.wire;
    this.#connection = new Connection({
      url: options.url,
      token,
      heldToken: this.#heldFor(options),
      tokenFailed: (failed) => options.tokenFailed?.(failed),
      session: this.#session,
      onStep: (step) => this.#stepped(step),
      speaksData: () => this.takesDataPlane,
      onStatus: (status) => {
        this.#status = status;
        // an open connection closing under the app (the system took its socket, the server let go): told, so the app's presence can end a grace that has nothing left to keep.
        // After the connection has finished with the close (its retry is armed after this returns), so a listener that stops it is not undone by it.
        if (status.kind === "retrying" && status.wasOpened) {
          queueMicrotask(() => {
            this.#tellEach([...this.#closedListeners], undefined);
          });
        }
        // every status is one of a connection that is not open: what changed while it was away is not known, so the Files are read again
        const wasKnown = this.#knownFiles.read || this.#readingFiles;
        this.#knownFiles.forget();
        // the cards that note their files are written again, as unread (and read the list again when the connection is back)
        if (wasKnown) {
          this.#labels += 1;
        }
        this.#changed();
      },
      onLink: (isDown) => {
        this.#isLinkDown = isDown;
        this.#changed();
      },
      socket: thumbTap.wrap(socket),
      ...linkOptions(options),
      ...(options.random === undefined ? {} : { random: options.random }),
      ...(options.keepaliveMs === undefined ? {} : { keepaliveMs: options.keepaliveMs }),
      ...(options.observer === undefined ? {} : { observer: options.observer }),
      ...(options.trace === undefined ? {} : { trace: options.trace }),
    });
    this.#restored = false;
    if (options.kept !== undefined) {
      this.#restore(options.kept, false);
    }
    this.#snapshot = this.#build();
    if (options.kept !== undefined) {
      this.#restoreOpen(options.kept);
    }
    this.#home.subscribe(() => this.#changed());
  }

  /**
   * A pinned install's connection proofs, on the device's own core (client protocol, rules 1168 and 1169): the session asks for a nonce only for a socket
   * its own proof said is proven; with no device to draw one, that connection proves nothing and is taken no further. The checks and what they prove are the
   * core's.
   */
  #serverProofs(options: ChatStoreOptions): { readonly serverProofs?: ServerProofs } {
    const { server } = options;
    if (server === undefined || options.companion !== undefined) {
      return {};
    }
    const serverProofs: ServerProofs = {
      opened: () => this.#device?.connection?.opened(server.origin),
      check: (activationKey, proof) => this.#device?.connection?.check(activationKey, proof) ?? { ok: false, code: "no_connection" },
      closed: () => this.#device?.connection?.closed(),
    };
    return { serverProofs };
  }

  /** The Library's stored thumbnails, put and read on this connection (./thumb-wire.ts). */
  readonly thumbWire: ThumbWire;

  /** Where the connections go and the asks for records made through the channel. */
  get home(): HomeReach {
    return this.#home;
  }

  /**
   * The token a connection opens with at once, where one is held. A device's chat has its signer asked before its first connection opens, so
   * that its first `welcome` finds it: until the signer has answered (`#openingDone`, with the call it answered still in `#opening`) none is
   * given, and that connection waits for `#tokenFor`'s chain as ever. A companion's part in reaching a Sylo on the person's computer is read
   * on each attempt, so its attempts always take that chain.
   */
  #heldFor(options: ChatStoreOptions): () => string | undefined {
    const held = options.heldToken;
    if (held === undefined || options.companion !== undefined) {
      return () => undefined;
    }
    if (options.signer === undefined) {
      return held;
    }
    return () => (this.#openingDone && this.#opening !== undefined ? held() : undefined);
  }

  /**
   * Each connection's token: for a device's chat, its signer is asked once, before the first connection opens, so the first `welcome` finds
   * it; for a companion's, its part in reaching a Sylo on the person's computer is read again, as its pin may have moved.
   */
  #tokenFor(options: ChatStoreOptions): () => Promise<string | ProvingToken> {
    const askSigner = options.companion === undefined ? options.signer : undefined;
    if (askSigner !== undefined) {
      const token = options.server?.socket ?? options.token;
      return async () => {
        const value = await token();
        // A signer call that has not answered is not carried from one attempt to the next: the connection gives an attempt up after its wait and
        // tries again, and a call that hung once would hang every later attempt on the same promise. One that failed is asked again too.
        if (this.#opening === undefined || (!this.#openingDone && this.#now() - this.#openingAt >= SIGNER_WAIT_MS)) {
          this.#openingDone = false;
          this.#openingAt = this.#now();
          const asked: Promise<DeviceSigner | undefined> = askSigner()
            .catch(() => undefined)
            .then((device) => {
              if (this.#opening === asked) {
                this.#openingDone = true;
                if (device === undefined) {
                  this.#opening = undefined;
                }
              }
              return device;
            });
          this.#opening = asked;
        }
        this.#device = await this.#opening;
        if (this.#inFront !== undefined) {
          this.#device?.peers?.front(this.#inFront);
        }
        if (this.#hasActed) {
          this.#hasActed = false;
          this.#device?.peers?.acted();
        }
        this.#watchApprovals();
        return value;
      };
    }
    const companionHome = options.companion?.home?.bind(options.companion);
    if (companionHome === undefined) {
      return options.token;
    }
    return async () => {
      const value = await options.token();
      this.#companionHome = await companionHome().catch(() => undefined);
      return value;
    };
  }

  /** The chat as the last launch kept it, in place before the connection opens: its side threads, messages and reactions, as a sync gives them. */
  #restore(kept: KeptChat, isLate: boolean): void {
    this.#restored = true;
    this.#restoredOlder = !isCurrentKept(kept);
    this.#keptBelow = isLate || this.#restoredOlder ? keptTop(kept) : undefined;
    const step = { frames: [], events: shownEvents(keptEvents(kept)), shouldReconnect: false };
    this.#thread.apply(step.events, []);
    this.#keepThreads(step);
  }

  /**
   * The first `welcome` after rows its `hello` didn't carry: below them, your Sylo's transcript started over, and they go (rule 41). Any
   * `welcome` also ends what the cache may still pour in (`canRestore`).
   */
  #asReset(step: Step): Step {
    if (!step.events.some((event) => event.kind === "welcome")) {
      return step;
    }
    this.#welcomed = true;
    const below = this.#keptBelow;
    if (below === undefined) {
      return step;
    }
    this.#keptBelow = undefined;
    const events = step.events.map((event) => (event.kind === "welcome" && !event.isReset && event.latestSeq < below ? { ...event, isReset: true } : event));
    return { ...step, events };
  }

  /** Whether the chat can still take what the last launch kept: it has shown nothing yet, neither kept nor synced, and hasn't its `welcome`. */
  get canRestore(): boolean {
    return !this.#restored && !this.#synced && !this.#welcomed && !this.#session.isOpen && this.#thread.lastSeq === 0;
  }

  /**
   * Shows what the last launch kept, for a chat that started before the cache opened (./use-chat.ts). Its first `hello` asked for the whole
   * replay, so the sync puts fresh copies in place of these rows.
   */
  restoreKept(kept: KeptChat): void {
    if (!this.canRestore) {
      return;
    }
    this.#restore(kept, true);
    this.#changed();
    this.#restoreOpen(kept);
  }

  /**
   * Draws what was open when the chat was kept (./kept-chat.ts `open`): the runs, the browser tasks they are and the request cards on them, as last
   * heard, so a launch with no connection shows the card the person was looking at, not only the words around it. The first sync settles them.
   */
  #restoreOpen(kept: KeptChat): void {
    if (kept.open !== undefined && kept.open.length > 0) {
      this.#heardAt = kept.openAt;
      this.#run(() => this.#session.restoreOpen(kept.open ?? [], kept.openAt));
    }
  }

  /** What to keep for the next launch (./kept-chat.ts), with up to `side` of each side thread's newest messages. */
  keepable(side: number, openBudget: number = OPEN_BYTES): Omit<KeptChat, "v" | "minor"> {
    // a chat entry's times aren't kept for the next launch: its sync says them again (the list keeps its own order, features/sidechats/kept.ts)
    const threads = [...this.#kept].map(([thread, { made: _made, last: _last, ...kept }]): ThreadFrame => ({ type: "thread", thread, at: 0, ...kept }));
    const messages = this.#thread.keepable(KEEP_MAIN, side);
    // what is open goes with the words, so the next launch draws its cards before any connection (the session's `keepableOpen`)
    // (bounded, so the words always survive: ./kept-chat.ts `fitOpen`)
    const open = fitOpen(this.#session.keepableOpen, openBudget);
    if (this.#session.isOpen) {
      this.#heardAt = this.#now();
    }
    // rows no sync has replaced yet keep asking for the whole replay at the next launch, too
    return {
      ...messages,
      threads,
      ...(this.#restoredOlder && !this.#synced ? { lastSeq: 0 } : {}),
      ...(open.length === 0 ? {} : { open, ...(this.#heardAt === undefined ? {} : { openAt: this.#heardAt }) }),
    };
  }

  /** Raised when the thread's stored messages or their reactions change, and not by a reply being written (./use-chat.ts `keepChat`). */
  get storedChanges(): number {
    return this.#thread.storedChanges;
  }

  /** Whether there is anything worth keeping: the chat has synced once, or shows what was kept, since an empty chat before its sync is no news. */
  get isKeepable(): boolean {
    return this.#synced || this.#restored;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): ChatSnapshot => {
    if (this.#isStale) {
      this.#refresh();
    }
    return this.#snapshot;
  };

  start(): void {
    // after a trip to the background the connection may open with a token held, which skips the way the device is first heard on
    this.#watchApprovals();
    this.#connection.start();
  }

  /** Hears the device say what its cards say may have changed (an account's label learnt), once its signer has answered; `stop` stops it. */
  #watchApprovals(): void {
    this.#unwatch ??= this.#device?.approvals?.subscribe?.(() => {
      // The same actions, read again: each card keeps its reading's name, since what a yes to it signs hasn't changed.
      this.#labels += 1;
      this.#changed();
    });
  }

  stop(): void {
    this.#unwatch?.();
    this.#unwatch = undefined;
    clearTimeout(this.#warming);
    this.#warming = undefined;
    clearTimeout(this.#catchUpTimer);
    this.#catchUpTimer = undefined;
    for (const timer of this.#peersTimers.values()) {
      clearTimeout(timer);
    }
    this.#peersTimers.clear();
    for (const cardId of [...this.#resigning.keys()]) {
      this.#letYesGo(cardId);
    }
    this.#connection.stop();
  }

  retryNow(quick = false): void {
    this.#connection.retryNow(quick);
  }

  /**
   * Lets go of the connection and opens another now, so the session it sends is signed afresh: after this device's own "Remove and lock
   * out" (crypto objects spec, rule 340), its next session intent names the rotation head and the new epochs straight away, which is how
   * your Sylo's object comes to the rotation when the head sent on the edge's route didn't reach it (backend API spec, rule 202).
   */
  signAgain(): void {
    this.#connection.restart();
    this.#connection.retryNow(true);
  }

  /** Sends `text` in a side thread, or the main thread without one (client protocol, rule 54). */
  send(text: string, where: Where = {}): void {
    this.#run(() => this.#session.send(text, where));
    this.#acted();
    this.#reachForMessage();
  }

  /**
   * Sends again the message of row `key` that your Sylo refused (it stays in the chat as "Not sent" until then): a new send of the same words
   * in the same thread, with the attachments and the quote it had. One that was steered at a run goes to the chat as it is, since the run may
   * be over by now and the chat is where a message always starts a turn. The refused row stays until the new send is taken (queued under its own
   * id): one the session turns away (`not_sent`) leaves the row where it was, so the words are never lost. False when the row is no refused message.
   */
  resend(key: string): boolean {
    // one taken back too old to go by itself goes again under its own id, so a copy your Sylo stored after all is stored once (rule 18)
    if (this.#thread.isUnsent(key)) {
      const unsent = this.#thread.takeRefused(key);
      const before = this.#session.pending.length;
      if (unsent !== undefined) {
        this.#run(() => this.#session.restorePending([unsent]));
        this.#thread.settleRefused(key, this.#session.pending.length > before);
        this.#tellOutbox();
        this.#changed();
        this.#reachForMessage();
      }
      return unsent !== undefined;
    }
    const pending = this.#thread.takeRefused(key);
    const frame = pending?.frame;
    if (pending === undefined || frame === undefined || frame.type === "card_answer") {
      return false;
    }
    const where: Where = {
      ...(frame.thread === undefined ? null : { thread: frame.thread }),
      ...(frame.type === "send" && frame.replyTo !== undefined ? { replyTo: frame.replyTo } : null),
    };
    const before = this.#session.pending.length;
    try {
      if (frame.type === "send" && frame.attachments !== undefined) {
        this.sendAttached(pending.text, frame.attachments, where);
      } else {
        this.send(pending.text, where);
      }
    } finally {
      this.#thread.settleRefused(key, this.#session.pending.length > before);
      this.#changed();
    }
    return true;
  }

  /** Deletes the refused message of row `key`, which stayed in the chat as "Not sent", from this device. False when the row is no refused message. */
  discardRefused(key: string): boolean {
    const gone = this.#thread.discardRefused(key);
    if (gone) {
      this.#tellOutbox();
      this.#changed();
    }
    return gone;
  }

  /**
   * Hears the person's messages your Sylo hasn't taken (the session's queue, in the order they go) and those shown not sent because they were taken back
   * too old to go (`restoreOutbox`): now, and on every change, a new message's before its frame goes on the wire (./kept-outbox.ts keeps them on the device).
   */
  watchOutbox(listener: (outbox: Outbox) => void): () => void {
    this.#outboxWatchers.add(listener);
    this.#outboxTold = { pending: this.#session.pending, unsent: this.#thread.unsent };
    listener(this.#outboxTold);
    return () => this.#outboxWatchers.delete(listener);
  }

  /**
   * Takes back what a previous launch kept unsent (./kept-outbox.ts): `fresh` goes again under its own ids after the next welcome (rule 19), and `stale` is
   * shown not sent until the person's Retry or Delete. A card's answer taken back stands as the answer, as when it was chosen; a stale one is not shown, as
   * its card is a day gone (the session's `OPEN_KEEP_MS`).
   */
  restoreOutbox(fresh: readonly unknown[], stale: readonly unknown[]): void {
    // a cache that opens after the sync: what the sync already showed stored is not taken back, or one message would stand twice
    const stored = (pending: Pending | undefined): boolean => pending !== undefined && this.#thread.holdsPerson(pending.frame.clientMessageId);
    this.#thread.showUnsent(
      stale.flatMap((value) => {
        const pending = keptPending(value);
        return pending === undefined || pending.frame.type === "card_answer" || stored(pending) ? [] : [pending];
      }),
    );
    const before = new Set(this.#session.pending.map((pending) => pending.frame.clientMessageId));
    const unstored = fresh.filter((value) => !stored(keptPending(value)));
    this.#run(() => this.#session.restorePending(unstored));
    for (const { frame } of this.#session.pending) {
      if (frame.type === "card_answer" && !before.has(frame.clientMessageId)) {
        this.#settled.add(frame.cardId);
      }
    }
    this.#changed();
    this.#reachForMessage();
  }

  readonly #outboxWatchers = new Set<(outbox: Outbox) => void>();
  #outboxTold: Outbox = { pending: [], unsent: [] };

  #tellOutbox(): void {
    if (this.#outboxWatchers.size === 0) {
      return;
    }
    const pending = this.#session.pending;
    const unsent = this.#thread.unsent;
    if (sameItems(pending, this.#outboxTold.pending) && sameItems(unsent, this.#outboxTold.unsent)) {
      return;
    }
    this.#outboxTold = { pending, unsent };
    this.#tellEach(this.#outboxWatchers, this.#outboxTold);
  }

  /** Aims `text` at run `runId`, written in a side thread or, without one, the main thread (client protocol, rules 30 and 54). */
  steer(runId: string, text: string, where: Where = {}): void {
    this.#run(() => this.#session.steer(text, runId, where));
    this.#reachForMessage();
  }

  /** A message written while the connection is away tries to reach your Sylo now, rather than waiting out the backoff. */
  #reachForMessage(): void {
    if (!this.#session.isOpen) {
      this.#connection.retryNow();
    }
  }

  /** Stops the reply being written; runs carry on. */
  stopTurn(): void {
    this.#run(() => this.#session.stop());
  }

  stopRun(runId: string): void {
    this.#run(() => this.#session.stop(runId));
  }

  /** "Not now" on a card a run waits on: the run is stopped, and the decision is kept until your Sylo has it (client protocol, rule 342). */
  declineRun(runId: string): void {
    this.#run(() => this.#session.declineWait(runId));
    this.#tellDeclined();
  }

  /** Hears the "Not now"s still held (rule 342) whenever they change, to keep them across a restart of the app (./use-chat.ts); heard once now, too. */
  watchDeclinedWaits(listener: (waits: Readonly<Record<string, string>>) => void): () => void {
    this.#declineWatchers.add(listener);
    listener(this.#session.declinedWaits);
    return () => this.#declineWatchers.delete(listener);
  }

  /** Takes back the "Not now"s a previous launch kept (client protocol, rule 342). */
  restoreDeclinedWaits(waits: Readonly<Record<string, string>>): void {
    // told again, so what was held before the cache opened is written with what came back
    this.#declinedTold = "";
    this.#run(() => this.#session.restoreDeclinedWaits(waits));
    this.#tellDeclined();
  }

  readonly #declineWatchers = new Set<(waits: Readonly<Record<string, string>>) => void>();
  #declinedTold = "{}";

  #tellDeclined(): void {
    if (this.#declineWatchers.size === 0) {
      return;
    }
    const waits = this.#session.declinedWaits;
    const now = JSON.stringify(waits);
    if (now !== this.#declinedTold) {
      this.#declinedTold = now;
      this.#tellEach(this.#declineWatchers, waits);
    }
  }

  /**
   * Pauses the linked host `hostId` at once, as Pause on that computer does (client protocol, rule 85): sent once, now, or not at all (a notice
   * says so), never later. Nothing resumes a host from here: only the person can, on that computer.
   */
  pauseHost(hostId: string): void {
    this.#run(() => this.#session.pauseHost(hostId));
  }

  /** Unlinks the host `hostId` (rule 78), sent as a pause is. It leaves `hosts` once your Sylo lists the hosts again. */
  forgetHost(hostId: string): void {
    this.#run(() => this.#session.forgetHost(hostId));
  }

  answer(cardId: string, chosen: readonly string[]): void {
    // settled before the answer is built, so the snapshot never shows the answer on its way beside the card still open
    this.#settled.add(cardId);
    this.#run(() => this.#session.answerCard(cardId, chosen));
    this.#acted();
    if (!this.#session.pending.some((pending) => pending.frame.type === "card_answer" && pending.frame.cardId === cardId)) {
      this.#settled.delete(cardId);
      this.#changed();
    }
  }

  /**
   * Settles question `cardId` on this device: turned down ("Not now"), or answered in the person's own words. It stops counting as waiting
   * everywhere at once. Your Sylo is told nothing here (an answer goes through `answer`); a refused answer opens the card again.
   */
  settleCard(cardId: string): void {
    if (!this.#settled.has(cardId)) {
      this.#settled.add(cardId);
      this.#changed();
    }
  }

  /**
   * Approves approval card `cardId` as the screen showed it: `reading` is the one its view carried when the person said yes. This device
   * signs an approval of that reading's action object with its presence key (client protocol, rule 96) and sends it, again after each sync
   * that still shows the card open, until the card shows what became of it.
   *
   * It signs only the action whose words it wrote, and only while that is still the card the chat holds: a yes without a reading, with
   * another card's or an earlier one's, or to a card that changed while open signs nothing, and the notice says so.
   *
   * The presence key asks the person first, so the approval comes later: meanwhile the card's answer is `sending`, `confirming`. It goes
   * only if the card is still the one read when the check passes; a check the person dismisses, or none set up, leaves it `unconfirmed`.
   */
  approve(cardId: string, reading: string | undefined): void {
    const card = this.#session.approvals.get(cardId);
    if (card === undefined) {
      this.#tell({ kind: "not_sent", problem: "no_card" });
      return;
    }
    this.#acted();
    const read = this.#readings.get(cardId);
    const device = this.#device?.approvals;
    const isShown =
      read !== undefined &&
      read !== "changed" &&
      read.words !== undefined &&
      read.token === reading &&
      read.card === card &&
      !this.#session.changedApprovals.has(cardId);
    if (!isShown || device === undefined) {
      appLog.record("approval.signed", { card: cardId, outcome: device === undefined ? "no_device" : "not_as_shown" });
      this.#tell({ kind: "approval_not_signed" });
      return;
    }
    this.#sign(cardId, read, device);
  }

  /** Asks the device to sign a yes to the card `read` was written from, and sends it once the person passes the check. */
  #sign(cardId: string, read: ApprovalReading, device: ApprovalDevice): void {
    // While payments are stopped, or the person asked here to stop them, this device signs no purchase of any kind (rule 662).
    const stop = this.#session.payStop;
    if (read.words?.kind === "purchase" && (stop.on === true || stop.wanted === true)) {
      appLog.record("approval.signed", { card: cardId, outcome: "stopped" });
      this.#tell({ kind: "approval_not_signed" });
      return;
    }
    if (this.#confirming.has(cardId)) {
      return;
    }
    this.#letYesGo(cardId);
    this.#confirming.add(cardId);
    this.#unconfirmed.delete(cardId);
    this.#changed();
    // Signed from the frame the words were written from, never from whatever the id holds by now. A device that throws as it starts is
    // taken as one that couldn't sign, as one whose promise fails is.
    let signing: Promise<ApprovalSigned>;
    try {
      signing = device.sign({ action: read.card.action, expires: read.card.expires });
    } catch {
      signing = Promise.resolve({ ok: false, reason: "not_signed" });
    }
    const isPurchase = read.words?.kind === "purchase";
    signing.then(
      (signed) => this.#signed(read.card, signed, isPurchase),
      () => this.#signed(read.card, { ok: false, reason: "not_signed" }, isPurchase),
    );
  }

  /** What became of the check for `card`'s yes: sent while the chat still holds that very card unchanged, or nothing, said so. */
  #signed(card: ApprovalCardFrame, given: ApprovalSigned, isPurchase: boolean): void {
    const { cardId } = card;
    // Payments stopped while the check was up: the purchase's approval is never sent (rule 662).
    const stop = this.#session.payStop;
    const signed: ApprovalSigned = isPurchase && given.ok && (stop.on === true || stop.wanted === true) ? { ok: false, reason: "not_signed" } : given;
    appLog.record("approval.signed", { card: cardId, role: presenceRole(), outcome: signed.ok ? "signed" : signed.reason });
    this.#confirming.delete(cardId);
    const isHeld = this.#session.approvals.get(cardId) === card && !this.#session.changedApprovals.has(cardId);
    if (signed.ok && isHeld) {
      this.#refusals.delete(cardId);
      this.#yesSent.add(cardId);
      this.#run(() => this.#session.approve(cardId, signed.approval));
      if (this.#session.answering.has(cardId)) {
        return;
      }
    }
    if (!this.#session.approvals.has(cardId)) {
      this.#changed();
      return;
    }
    this.#unconfirmed.set(cardId, signed.ok ? "not_signed" : signed.reason);
    if (signed.ok || signed.reason === "not_signed") {
      this.#tell({ kind: "approval_not_signed" });
      return;
    }
    this.#changed();
  }

  /**
   * Revises the email on approval card `cardId` to the message as the person left it (client protocol, rules 748 to 752). The card is withdrawn
   * and a new one opens for the revised message, which still needs this device's own yes; the answer names it. Never an approval.
   */
  revise(cardId: string, edit: EmailParts): Promise<ReviseOutcome> {
    if (!this.#session.approvals.has(cardId) || !this.#session.canRevise) {
      return Promise.resolve({ ok: false, code: "unavailable" });
    }
    if (this.#revisions.has(cardId)) {
      return Promise.resolve({ ok: false, code: "busy" });
    }
    const step = this.#session.revise(cardId, { to: [...edit.to], cc: [...edit.cc], subject: edit.subject, text: edit.text });
    if (step.events.some((event) => event.kind === "not_sent")) {
      return Promise.resolve({ ok: false, code: "not_sent" });
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.#revised(cardId, { ok: false, code: "timeout" }), REVISE_WAIT_MS);
      this.#revisions.set(cardId, { done: resolve, timer });
      this.#pendingBefore = this.#session.pending;
      this.#act(step);
      this.#changed();
    });
  }

  /** Settles this device's revision of `cardId`, and tells the screen. */
  #revised(cardId: string, outcome: ReviseOutcome): void {
    const waiting = this.#revisions.get(cardId);
    if (waiting === undefined) {
      return;
    }
    clearTimeout(waiting.timer);
    this.#revisions.delete(cardId);
    waiting.done(outcome);
    this.#changed();
  }

  /** Declines approval card `cardId` (rule 99): nothing runs under it. */
  decline(cardId: string): void {
    this.#letYesGo(cardId);
    this.#refusals.delete(cardId);
    this.#unconfirmed.delete(cardId);
    this.#run(() => this.#session.decline(cardId));
  }

  /** Your Sylo's refusal of an answer to `cardId`: shown on the card, but for this device's yes refused as used up, which it holds and signs again. */
  #approvalRefused(cardId: string, code: string): void {
    if (code === "approval_used_up" && this.#resigning.has(cardId)) {
      // The same refused approval, sent again after a sync: the hold already answers it.
      return;
    }
    if (code === "approval_used_up" && this.#yesSent.has(cardId)) {
      this.#holdYes(cardId);
      return;
    }
    this.#letYesGo(cardId);
    this.#refusals.set(cardId, code);
  }

  // A new Sylo's refusal passes on its own, so the yes stays on its way and is signed again after `RESIGN_MS`; a card whose time ends
  // first can't wait, and shows the refusal.
  #holdYes(cardId: string): void {
    this.#letYesGo(cardId);
    const card = this.#session.approvals.get(cardId);
    if (card === undefined || card.expires <= this.#now() + RESIGN_MS) {
      this.#refusals.set(cardId, "approval_used_up");
      return;
    }
    const timer = setTimeout(() => {
      this.#resigning.delete(cardId);
      this.#signAgain(cardId);
      this.#changed();
    }, RESIGN_MS);
    this.#resigning.set(cardId, timer);
  }

  /** Signs a held yes again, for the very card this device read, while the chat still holds it unchanged. */
  #signAgain(cardId: string): void {
    const card = this.#session.approvals.get(cardId);
    const read = this.#readings.get(cardId);
    const device = this.#device?.approvals;
    if (card === undefined || read === undefined || read === "changed" || read.card !== card || this.#session.changedApprovals.has(cardId)) {
      return;
    }
    if (device === undefined) {
      this.#refusals.set(cardId, "approval_used_up");
      return;
    }
    this.#sign(cardId, read, device);
  }

  /** Forgets this device's yes to `cardId`, sent or held. */
  #letYesGo(cardId: string): void {
    this.#yesSent.delete(cardId);
    clearTimeout(this.#resigning.get(cardId));
    this.#resigning.delete(cardId);
  }

  /** Whether your Sylo takes routines on this connection (client protocol, rules 111 to 120): open, and minor 4 or more. */
  get takesRoutines(): boolean {
    return this.#session.takesRoutines;
  }

  /** Whether this connection is told how a run now ended (capability `routine_run_end`, rule 134): when not, a run started here is never said to have ended. */
  get takesRoutineRunEnd(): boolean {
    return this.#session.takesRoutineRunEnd;
  }

  /**
   * Answers routine card `cardId` with a routine intent this device signed for it (rule 113), sent until the card shows what became of it.
   * `reading` is the one the card's view carried when the device signed: the intent goes only if that is still the card the chat holds,
   * unchanged. Whether it is on its way.
   */
  signRoutine(cardId: string, intent: string, reading: string | undefined): boolean {
    const card = this.#session.routineCards.get(cardId);
    const read = this.#routineReadings.get(cardId);
    if (card !== undefined && (read === undefined || read.token !== reading || read.card !== card || this.#session.changedRoutineCards.has(cardId))) {
      return false;
    }
    this.#routineRefusals.delete(cardId);
    this.#run(() => this.#session.signRoutine(cardId, intent));
    return this.#session.routineAnswering.get(cardId) === "sign";
  }

  /** Declines routine card `cardId` (rule 113). */
  declineRoutine(cardId: string): void {
    this.#routineRefusals.delete(cardId);
    this.#run(() => this.#session.declineRoutine(cardId));
  }

  /** Sends a renewal of `routine`'s root this device signed (rule 114), until the list names it. */
  renewRoutine(routine: string, intent: string, intentId: string): void {
    this.#run(() => this.#session.renewRoutine(routine, intent, intentId));
  }

  /** Pauses or resumes `routine` (rule 115), until the list shows it. */
  pauseRoutine(routine: string, paused: boolean): void {
    this.#run(() => this.#session.pauseRoutine(routine, paused));
  }

  /** Asks your Sylo to run `routine` now, naming the request `requestId` (rule 132): its answer comes to `onRoutines` as `routine_run`. */
  runRoutine(routine: string, requestId: string): void {
    this.#run(() => this.#session.runRoutine(routine, requestId));
  }

  /** Changes `routine` as the person asked on this device, naming the op `opId` (rule 992): its answer comes to `onRoutines` as `routine_set`. */
  setRoutine(
    opId: string,
    routine: string,
    change: { readonly replaces: string; readonly title?: string; readonly instructions?: string; readonly intent?: string },
  ): void {
    this.#run(() => this.#session.setRoutine(opId, routine, change));
  }

  /** Tells your Sylo where the person is, or takes it back with no `text` (rule 994): the routine that shows it is listed again with it. False when this connection can never carry it; while offline it is kept and sent after the next connection opens. */
  setPlace(text?: string): boolean {
    return this.#noteOp(() => this.#session.setPlace(text));
  }

  /** Tells your Sylo the language the person set the app to, a BCP 47 tag: it is sent when it changes and after every connection opens (capability `reply_language`). */
  setLanguage(tag: string | undefined): void {
    this.#run(() => this.#session.setLanguage(tag));
  }

  /** Hears the device list your Sylo sends and each removal it tells (core/devices), until the returned function is called. */
  readonly onDevices = (listener: (event: DevicesEvent) => void): (() => void) => {
    this.#devicesListeners.add(listener);
    return () => this.#devicesListeners.delete(listener);
  };

  /** The device list your Sylo last sent on this chat's connections, or undefined before one (rule 256). */
  get devices(): DevicesFrame | undefined {
    return this.#session.devices;
  }

  /** Hears what your Sylo says of routines, a card's or the list's, until the returned function is called. */
  readonly onRoutines = (listener: (event: RoutineEvent) => void): (() => void) => {
    this.#routineListeners.add(listener);
    return () => this.#routineListeners.delete(listener);
  };

  /** Hears what your Sylo says of task keys, until the returned function is called. */
  readonly onTaskKeys = (listener: (event: TaskKeyEvent) => void): (() => void) => {
    this.#taskKeyListeners.add(listener);
    return () => this.#taskKeyListeners.delete(listener);
  };

  /** Hears the registry of pod bundles (client protocol, rule 1087) each time your Sylo brings it, until the returned function is called. */
  readonly onBundles = (listener: (frame: BundlesFrame) => void): (() => void) => {
    this.#bundlesListeners.add(listener);
    return () => this.#bundlesListeners.delete(listener);
  };

  /** Hears each reply and each loss of a ghost chat on this connection (client protocol, rules 1128 and 1129), until the returned function is called. Nothing of a ghost passes through the chat's own record. */
  readonly onGhost = (listener: (event: GhostEvent) => void): (() => void) => {
    this.#ghostListeners.add(listener);
    return () => this.#ghostListeners.delete(listener);
  };

  /** Hears each answer to a `lookRecipeAsk` of this connection (client protocol, rule 1116), until the returned function is called. */
  readonly onLookRecipe = (listener: (result: LookRecipeResultFrame) => void): (() => void) => {
    this.#lookRecipeListeners.add(listener);
    return () => this.#lookRecipeListeners.delete(listener);
  };

  /** Hears what the server says of Uncensored (client protocol, rule 1136), each time it says it, until the returned function is called. */
  readonly onUncensored = (listener: (frame: UncensoredFrame) => void): (() => void) => {
    this.#uncensoredListeners.add(listener);
    return () => this.#uncensoredListeners.delete(listener);
  };

  /** Hears the skills built into your Sylo (client protocol, rule 1096) each time it brings them, until the returned function is called. */
  readonly onBuiltinSkills = (listener: (frame: BuiltinSkillsFrame) => void): (() => void) => {
    this.#builtinSkillsListeners.add(listener);
    return () => this.#builtinSkillsListeners.delete(listener);
  };

  /** Hears what a pod app's screen waits for (rules 1087 and 1088): a bundle's file parts, an app call's answer and the grants, until the returned function is called. */
  readonly onPodApp = (listener: (event: PodAppEvent) => void): (() => void) => {
    this.#podAppListeners.add(listener);
    return () => this.#podAppListeners.delete(listener);
  };

  /** The capabilities each pod app holds, as this connection was told last (rule 1088). */
  get appGrants(): AppGrantsFrame | undefined {
    return this.#session.appGrantsHeard;
  }

  /** Hears the Hub's head and files as the Sylo sends them (capability `hub_live`). */
  readonly onHubLive = (listener: (event: HubLiveEvent) => void): (() => void) => {
    this.#hubLiveListeners.add(listener);
    return () => this.#hubLiveListeners.delete(listener);
  };

  /** Whether the Hub is read through this Sylo on the open connection (capability `hub_live`). */
  get takesHubLive(): boolean {
    return this.#session.takesHubLive;
  }

  /** Asks for the head the Sylo reads (answered as a `state` through `onHubLive`); false when the connection does not speak `hub_live`. */
  hubGet(seq?: number): boolean {
    if (!this.#session.takesHubLive) {
      return false;
    }
    this.#run(() => this.#session.hubGet(seq));
    return true;
  }

  /** Asks for the Hub file `hash` (answered as `data` through `onHubLive`); false when the connection does not speak `hub_live`. */
  hubBlob(hash: string): boolean {
    if (!this.#session.takesHubLive) {
      return false;
    }
    this.#run(() => this.#session.hubBlob(hash));
    return true;
  }

  /** Asks for the files of the installed item `id` (answered as `bundle_data` through `onPodApp`); false when the connection does not speak `pod_bundles`. */
  bundleGet(id: string): boolean {
    if (!this.#session.takesPodBundles) {
      return false;
    }
    this.#run(() => this.#session.bundleGet(id));
    return true;
  }

  /** Forwards one call of a pod app's screen (answered as `app_result` through `onPodApp`); false when the connection does not speak `pod_bundles`. */
  appCall(appId: string, call: string, method: string, args?: Readonly<Record<string, unknown>>): boolean {
    if (!this.#session.takesPodBundles) {
      return false;
    }
    this.#run(() => this.#session.appCall(appId, call, method, args));
    return true;
  }

  /** Tells the pod what the person allowed an app at `version`, the whole set (the pod answers with the grants); false when the connection does not speak `pod_bundles`. */
  appGrant(appId: string, version: number, capabilities: readonly string[], folders?: AppGrantFrame["folders"]): boolean {
    if (!this.#session.takesPodBundles) {
      return false;
    }
    this.#run(() => this.#session.appGrant(appId, version, capabilities, folders));
    return true;
  }

  /** Asks what a pod app did lately (answered as `activity` through `onPodApp`); false when the connection does not speak `pod_bundles`. */
  appActivityList(appId: string): boolean {
    if (!this.#session.takesPodBundles) {
      return false;
    }
    this.#run(() => this.#session.appActivityList(appId));
    return true;
  }

  /** Which keys of an app are set, as this connection was told last: for a sheet that opens after the sync brought it. */
  appSecrets(appId: string): AppSecretsFrame | undefined {
    return this.#secretsHeard.get(appId);
  }

  /** Where each signed schedule entry of an app stands, as this connection was told last (rule 1094). */
  appRoutines(appId: string): AppRoutinesFrame | undefined {
    return this.#routinesHeard.get(appId);
  }

  /** Whether this connection takes an app's signed schedules (capability `pod_app_routines`). */
  get takesAppRoutines(): boolean {
    return this.#session.takesPodAppRoutines;
  }

  /** Gives your Sylo the routine intent this device signed for one schedule entry of an app (answered as `routines` through `onPodApp`); false when the connection does not speak `pod_app_routines`. */
  appRoutine(appId: string, version: number, run: string, intent: string): boolean {
    if (!this.#session.takesPodAppRoutines) {
      return false;
    }
    this.#run(() => this.#session.appRoutine(appId, version, run, intent));
    return true;
  }

  /** Whether this connection takes the keys of pod apps (capability `pod_app_server`). */
  get takesAppKeys(): boolean {
    return this.#session.takesPodAppServer;
  }

  /** Gives your Sylo one key typed on this device (answered as `secrets` through `onPodApp`); the value is held nowhere here. False when the connection does not speak `pod_app_server`. */
  appSecretSet(appId: string, name: string, value: string): boolean {
    if (!this.#session.takesPodAppServer) {
      return false;
    }
    this.#run(() => this.#session.appSecretSet(appId, name, value));
    return true;
  }

  /** Clears one key of an app; false when the connection does not speak `pod_app_server`. */
  appSecretClear(appId: string, name: string): boolean {
    if (!this.#session.takesPodAppServer) {
      return false;
    }
    this.#run(() => this.#session.appSecretClear(appId, name));
    return true;
  }

  /** The registry this connection brought last, for a listener that starts after it came (the events are not replayed). */
  get bundles(): BundlesFrame | undefined {
    return this.#session.bundlesHeard;
  }

  /** The built-in skills this connection brought last, for a listener that starts after it came. */
  get builtinSkills(): BuiltinSkillsFrame | undefined {
    return this.#session.builtinSkillsHeard;
  }

  /** What the server last said of Uncensored, for a listener that starts after it came; undefined where the connection does not speak `uncensored`. */
  get uncensored(): UncensoredFrame | undefined {
    return this.#session.uncensoredHeard;
  }

  /** Whether this connection speaks Uncensored (rule 1135); whether the control exists is `uncensored.offered`. */
  get takesUncensored(): boolean {
    return this.#session.takesUncensored;
  }

  /** The tap of Continue on the click-through (rule 1137); false when the connection does not speak `uncensored`. The answer comes to `onUncensored` with `ref` = `opId`. */
  uncensoredAccept(opId: string, termsVersion: string): boolean {
    return this.#uncensoredOp(() => this.#session.uncensoredAccept(opId, termsVersion));
  }

  /** The Settings switch (rule 1138); answered as `uncensoredAccept` is. */
  uncensoredSet(opId: string, on: boolean): boolean {
    return this.#uncensoredOp(() => this.#session.uncensoredSet(opId, on));
  }

  /** Fixes a new side chat to Uncensored before its first message (rule 1140); answered as `uncensoredAccept` is. */
  uncensoredChat(opId: string, thread: string): boolean {
    return this.#uncensoredOp(() => this.#session.uncensoredChat(opId, thread));
  }

  #uncensoredOp(send: () => Step): boolean {
    if (!this.#session.takesUncensored) {
      return false;
    }
    this.#run(send);
    return true;
  }

  /** Whether a ghost chat can be spoken in now: the connection is open and speaks `ghost` (rule 1127). */
  get takesGhost(): boolean {
    return this.#session.takesGhost;
  }

  /** Says `text` in a ghost (rule 1127); false when the connection does not speak `ghost`: nothing was sent, and nothing is kept to send later. */
  ghostSend(ghost: string, id: string, text: string, before: number, memory: boolean, uncensored: boolean, context?: readonly GhostLine[]): boolean {
    if (!this.#session.takesGhost) {
      return false;
    }
    this.#run(() => this.#session.ghostSend(ghost, id, text, before, memory, uncensored, context));
    return true;
  }

  /** Asks for a ghost's reply after the connection was lost (rule 1130). */
  ghostSync(ghost: string, id: string): boolean {
    if (!this.#session.takesGhost) {
      return false;
    }
    this.#run(() => this.#session.ghostSync(ghost, id));
    return true;
  }

  /** Tells your Sylo to let go of its copy of a ghost (rule 1132); best effort. */
  ghostClose(ghost: string): void {
    if (this.#session.takesGhost) {
      this.#run(() => this.#session.ghostClose(ghost));
    }
  }

  /** Whether your Sylo can be asked for a recipe for the picture behind the app now: the connection is open and speaks `look_recipe` (rule 1116). */
  get takesLookRecipe(): boolean {
    return this.#session.takesLookRecipe;
  }

  /**
   * Asks your Sylo for a recipe for the picture behind the app (rule 1116): the answer comes to `onLookRecipe` with the same `ask`. False when the
   * connection does not speak `look_recipe` (or is not open): nothing was sent, and nothing is sent later.
   */
  lookRecipeAsk(ask: string, brief: LookBrief, picture: { readonly mime: "image/jpeg" | "image/png"; readonly data: string }): boolean {
    if (!this.#session.takesLookRecipe) {
      return false;
    }
    this.#run(() => this.#session.lookRecipeAsk(ask, brief, picture));
    return true;
  }

  /** Turns the built-in skill `id` off or back on (the list comes back whole); false when the connection does not speak `builtin_skills`. */
  builtinSkillSet(id: string, on: boolean): boolean {
    if (!this.#session.takesBuiltinSkills) {
      return false;
    }
    this.#run(() => this.#session.builtinSkillSet(id, on));
    return true;
  }

  /** Says which computer this browser runs on (rule 1103); false when the connection does not speak `companion_where`. */
  companionWhere(machine: string, computer?: string): boolean {
    if (!this.#session.takesCompanionWhere) {
      return false;
    }
    this.#run(() => this.#session.companionWhere(machine, computer));
    return true;
  }

  /** Takes the installed item `id` out; false when the connection does not speak `pod_bundles`. The registry comes back whole. */
  bundleRemove(id: string): boolean {
    if (!this.#session.takesPodBundles) {
      return false;
    }
    this.#run(() => this.#session.bundleRemove(id));
    return true;
  }

  /** Whether the copies of "On its own" logins are put, dropped and listed on this connection (capability `vault_pod`, client protocol rule 1091). */
  get takesVaultPod(): boolean {
    return this.#session.takesVaultPod;
  }

  /** The copies this connection was told last (rule 1091), ids and numbers; none before the sync brought it. */
  get podLoginsHeard(): PodLoginsFrame | undefined {
    return this.#session.podLoginsHeard;
  }

  /** Hears each list of the copies your Sylo keeps, and the answer to every put and drop (rule 1091), until the returned function is called. */
  readonly onPodLogins = (listener: (frame: PodLoginsFrame) => void): (() => void) => {
    this.#podLoginsListeners.add(listener);
    return () => this.#podLoginsListeners.delete(listener);
  };

  /** Whether the blocked, muted and contacts lists are read and changed on this connection (capability `contacts`, client protocol rules 1112 and 1113). */
  get takesContacts(): boolean {
    return this.#session.takesContacts;
  }

  /** The lists' sizes and what waits, as this connection was told last (rule 1112); none before the sync brought it. */
  get contactsHeard(): ContactsFrame | undefined {
    return this.#session.contactsHeard;
  }

  /** Hears each `contacts` frame, each page of a list and each answer to a change (rules 1112 and 1113), until the returned function is called. */
  readonly onContacts = (listener: (event: ContactsEvent) => void): (() => void) => {
    this.#contactsListeners.add(listener);
    return () => this.#contactsListeners.delete(listener);
  };

  /** Asks for a page of `list` past `after` (rule 1112); false when the connection does not speak `contacts`. The answer is a `contacts_page`. */
  contactsGet(list: ContactList, limit: number, after?: string): boolean {
    if (!this.#session.takesContacts) {
      return false;
    }
    this.#run(() => this.#session.contactsGet(list, limit, after));
    return true;
  }

  /** Changes a list (rule 1113); false when the connection does not speak `contacts`. The answer is a `contacts_result` under the change's `requestId`. */
  contactsSet(change: ContactsChange): boolean {
    if (!this.#session.takesContacts) {
      return false;
    }
    this.#run(() => this.#session.contactsSet(change));
    return true;
  }

  /** Whether request and question cards are told and acted on, on this connection (capability `requests`, client protocol rules 1170 to 1175). */
  get takesRequests(): boolean {
    return this.#session.takesRequests;
  }

  /** Hears each frame of the cards (rules 1171 to 1174), until the returned function is called. The store keeps none of it: the words live with the cards alone. */
  readonly onRequests = (listener: (frame: RequestsServerFrame) => void): (() => void) => {
    this.#requestListeners.add(listener);
    return () => this.#requestListeners.delete(listener);
  };

  /**
   * Acts on a card, or asks for older ones or a report's items (rules 1172 and 1174); false when the connection does not speak `requests`. A button pressed is an act
   * of the person's (people spec, rule 67); the same act sent `again` is not another one.
   */
  requestSend(frame: RequestActFrame | RequestsGetFrame | RequestEvidenceGetFrame, again = false): boolean {
    if (!this.#session.takesRequests) {
      return false;
    }
    this.#run(() => this.#session.requestSend(frame));
    if (frame.type === "request_act" && !again) {
      this.#acted();
    }
    return true;
  }

  /** Whether the login your Sylo made is listed and its copy asked for on this connection (capability `pod_made`, client protocol rules 1165 and 1166). */
  get takesPodMade(): boolean {
    return this.#session.takesPodMade;
  }

  /** Hears the copy of a login your Sylo made, as it answers `podLoginGet` (rule 1166), until the returned function is called. */
  readonly onPodLoginCopy = (listener: (frame: PodLoginCopyFrame) => void): (() => void) => {
    this.#podLoginCopyListeners.add(listener);
    return () => this.#podLoginCopyListeners.delete(listener);
  };

  /** Asks for the copy of the login your Sylo made as `item` (rule 1166); false when the connection does not speak `pod_made`. The answer is a copy, or a list with `refused` `not_made`. */
  podLoginGet(item: string): boolean {
    if (!this.#session.takesPodMade) {
      return false;
    }
    this.#run(() => this.#session.podLoginGet(item));
    return true;
  }

  /** Puts the copy of one "On its own" login (rule 1091); false when the connection does not speak `vault_pod`. The answer is a `pod_logins`. */
  podLoginPut(put: Omit<PodLoginPutFrame, "type">): boolean {
    if (!this.#session.takesVaultPod) {
      return false;
    }
    this.#run(() => this.#session.podLoginPut(put));
    return true;
  }

  /** Takes the copy of `item` away (rule 1091); false when the connection does not speak `vault_pod`. The answer is a `pod_logins`. */
  podLoginDrop(item: string): boolean {
    if (!this.#session.takesVaultPod) {
      return false;
    }
    this.#run(() => this.#session.podLoginDrop(item));
    return true;
  }

  /**
   * Keeps a sub-intent for `logins` signed for this connection while `on` (rule 1092): the Vault holds a login that says "On its own", so your Sylo can open the copies
   * while this device is connected. Turned off, none is signed.
   */
  holdLoginsLease(on: boolean): void {
    this.#loginsLease = on;
    this.#run(() => this.#session.holdLoginsLease(on));
  }

  /** The `ended` frames heard on this chat, whose intents a device cancels (rule 1024). */
  get endedTaskKeys(): readonly TaskKeyEvent["key"][] {
    return [...this.#endedTasks.values()];
  }

  /** The runs that keep working while no device is there, by run id, with the time their key ends. Cleared by `ended`. */
  get heldTasks(): ReadonlyMap<string, number> {
    return this.#heldTasks;
  }

  /**
   * Answers an open `task_key` with the task intent this device signed (rule 1023), whose deposit is already put. False when the connection cannot carry it now
   * (nothing was sent), so the caller cancels the intent it signed (rule 1024).
   */
  sendTaskIntent(requestId: string, intent: string): boolean {
    const sendable = this.#session.takesTaskKeys;
    this.#run(() => this.#session.sendTaskIntent(requestId, intent));
    return sendable;
  }

  /** Says no to an open `task_key` (rule 1022): the person cancelled the check, or this device cannot make it. */
  declineTaskKey(requestId: string): void {
    this.#run(() => this.#session.declineIntent(requestId));
  }

  /** Hears each background run start, change, end and let go, before the snapshot that shows it, until the returned function is called. */
  readonly onRuns = (listener: (event: RunEvent) => void): (() => void) => {
    this.#runListeners.add(listener);
    return () => this.#runListeners.delete(listener);
  };

  /** Whether your Sylo takes notes on this connection (client protocol, rules 137 to 153): open, and minor 7 or more. */
  get takesNotes(): boolean {
    return this.#session.takesNotes;
  }

  /**
   * Whether your Sylo takes a note's subjects on this connection (client protocol, rules 179 to 185): it takes notes, at the minor that
   * added subjects. Elsewhere an op goes without them, and a correction of subjects alone isn't sent.
   */
  get takesSubjects(): boolean {
    return this.#session.takesSubjects;
  }

  /** Whether your Sylo files an import on this connection (`labelNotes`): it takes notes, at the minor that added filing. */
  get takesLabels(): boolean {
    return this.#session.takesLabels;
  }

  /** Whether an import that is a task shows as one, and files itself, on this connection (client protocol, rule 297). */
  get takesImportTasks(): boolean {
    return this.#session.takesImportTasks;
  }

  /**
   * The person's notes as the session holds them now: where the list stands, the marker of the store they belong to, the notes paged in,
   * and the ops not yet answered. Read it again after each `notes` event of `onNotes`; the snapshot holds nothing of it. The list is a
   * copy: the session changes its own in place.
   */
  get notes(): NotesView {
    const view = this.#session.notes;
    return { ...view, notes: [...view.notes] };
  }

  /** A screen shows the notes: they are listed now, and again whenever your Sylo says the ones held are stale (rule 140). */
  listNotes(): void {
    this.#run(() => this.#session.listNotes());
  }

  /** Asks for the page below the notes held, when older ones are left and no page is on its way. */
  moreNotes(): void {
    this.#run(() => this.#session.moreNotes());
  }

  /** No screen shows the notes any more: the ones held are let go. Ops on their way stay. */
  forgetNotes(): void {
    this.#run(() => this.#session.forgetNotes());
  }

  /**
   * Keeps `text` as a note of the person's, as the op `opId`, a random id the caller makes (rule 144): its answer comes to `onNotes` as a
   * `note_result`. False when the session would send nothing for it, as the words or the id can't go in a frame: nothing was sent, no
   * result will come, and the chat's own notice says nothing of it.
   *
   * `about` names who or what it is about, the main subject first (rule 182): the note's `note` event says how your Sylo kept each.
   */
  addNote(opId: string, text: string, topic?: string, about?: readonly NoteSubject[]): boolean {
    return this.#noteOp(() => this.#session.addNote(opId, text, topic, {}, about));
  }

  /**
   * Corrects note `note` from the copy at `version` (rule 144): new words, a new topic, new subjects (an empty list takes them away), or
   * any of them; subjects left out stay as they are (rule 182). Answered and refused as `addNote` is.
   *
   * `store` is the marker the caller read the note under (`notes.store`, or a `note` event's), kept with the note since then: never
   * `notes.store` read afresh when the person presses. An id means a note only in its store (rule 138), so an op under a marker the
   * session no longer holds is sent nowhere, and its result is refused, `stale`. The same holds for `removeNotes` and `restoreNote`.
   *
   * `options.giveUpAt` is the time, by this store's clock, at which the caller lets go of the words the op carries: the op is given up
   * then, connected or not, and told as never answered (rule 174). One whose time has come already is not sent: false.
   */
  editNote(
    opId: string,
    store: string,
    note: number,
    version: number,
    change: {
      readonly text?: string;
      readonly topic?: string;
      readonly about?: readonly NoteSubject[];
      readonly sensitive?: boolean;
      readonly importance?: number;
      readonly faded?: boolean;
    },
    options?: OpOptions,
  ): boolean {
    return this.#noteOp(() => this.#session.editNote(opId, store, note, version, change, options));
  }

  /** Removes notes (rules 144 and 145): those named, each at the version the person saw, or for good. Answered and refused as `addNote` is. */
  removeNotes(opId: string, store: string, target: NotesTarget): boolean {
    return this.#noteOp(() => this.#session.removeNotes(opId, store, target));
  }

  /**
   * Puts back note `note`, removed by its id less than ten minutes ago, with the words, and the subjects, the caller still holds (rules 144
   * and 182). With `options.giveUpAt`, the op is given up when the caller lets go of those words, as `editNote` says.
   */
  restoreNote(
    opId: string,
    store: string,
    note: number,
    words: { readonly text: string; readonly topic?: string; readonly about?: readonly NoteSubject[] },
    options?: OpOptions,
  ): boolean {
    return this.#noteOp(() => this.#session.restoreNote(opId, store, note, words, options));
  }

  /**
   * Brings `lines` in as notes of the import `batch`, from `from`, a fixed word for where they came from (rule 146): one op of at most 50
   * lines and 16000 code points. A longer import goes as one op for each of the protocol's `importChunks(lines)`, each under an `opId` of
   * its own and the one batch; an op sent again under its `opId` is done once (rule 148). Answered and refused as `addNote` is, and a done
   * result says how many lines your Sylo skipped as already kept (`same`) and how many it held back (`leftOut`). With `task` (rule 297) the
   * import shows as a task and files itself, on a connection that `takesImportTasks`; on any other it goes as a plain import.
   */
  importNotes(opId: string, batch: string, from: string, lines: readonly string[], options: { readonly task?: ImportTask } = {}): boolean {
    return this.#noteOp(() => this.#session.importNotes(opId, batch, from, lines, options));
  }

  /**
   * Asks your Sylo to file the notes the import `batch` brought in that name no subject yet, as the op `opId`: one pass that says who or
   * what each is about. Its answer comes to `onNotes` as a `note_result` once the filing has ended, with how many notes it filed, under
   * how many subjects, how many subjects the notes name now and how many lines it couldn't read; each note it files comes as a `note`
   * before it. `store` is the marker the import was answered under. Only where `takesLabels`; elsewhere false, and nothing is sent.
   */
  labelNotes(opId: string, store: string, batch: string): boolean {
    return this.#noteOp(() => this.#session.labelNotes(opId, store, batch));
  }

  /** The highest minor the Sylo of the latest `welcome` speaks (client protocol, rule 10), or undefined before any. */
  get serverMinor(): number | undefined {
    return this.#session.serverMinor;
  }

  /** Whether your Sylo shows its record on this connection: open, and minor 10 or more (client protocol, rules 166 to 171). */
  get takesDiagnostics(): boolean {
    return this.#session.takesDiagnostics;
  }

  /**
   * Asks for a page of your Sylo's record, the newest or those numbered below `before`, naming the request `requestId` (rule 167): its
   * answer comes to `onDiagnostics`, at once when it can't be sent.
   */
  askDiagnostics(requestId: string, before?: number): void {
    this.#run(() => this.#session.askDiagnostics(requestId, before));
  }

  /** Hears the answers to this device's asks for your Sylo's record, until the returned function is called. */
  readonly onDiagnostics = (listener: (event: DiagnosticsEvent) => void): (() => void) => {
    this.#diagnosticsListeners.add(listener);
    return () => this.#diagnosticsListeners.delete(listener);
  };

  /** Whether your Sylo can be asked for its greeting on this connection: open, and minor 16 or more (client protocol, rule 213). */
  get takesGreeting(): boolean {
    return this.#session.takesGreeting;
  }

  /**
   * Asks your Sylo to write the conversation's first message, naming the op `opId` (rule 213): its answer comes to `onGreeting`, at once when
   * it can't be sent. Whether to ask is the caller's (rule 219); your Sylo greets each person once whoever asks.
   */
  greet(opId: string): void {
    this.#run(() => this.#session.greet(opId));
  }

  /**
   * Hears your Sylo say that the backend holds no such account (client protocol, rule 262), as after the account's purge, until the returned
   * function is called: a cue to read the account's deletion at once, and nothing more (rule 263).
   */
  readonly onAccountGone = (listener: () => void): (() => void) => {
    this.#accountGoneListeners.add(listener);
    return () => this.#accountGoneListeners.delete(listener);
  };

  /** Hears the answers to this device's asks for the greeting, until the returned function is called. */
  readonly onGreeting = (listener: (event: GreetingEvent) => void): (() => void) => {
    this.#greetingListeners.add(listener);
    return () => this.#greetingListeners.delete(listener);
  };

  /** Hears what your Sylo says of the person's notes, before the snapshot that follows, until the returned function is called. */
  readonly onNotes = (listener: (event: NoteEvent) => void): (() => void) => {
    this.#noteListeners.add(listener);
    return () => this.#noteListeners.delete(listener);
  };

  /** Hears your Sylo's answers to Remote's requests, before the snapshot that follows, until the returned function is called. */
  readonly onRemote = (listener: (event: RemoteEvent) => void): (() => void) => {
    this.#remoteListeners.add(listener);
    return () => this.#remoteListeners.delete(listener);
  };

  /** Whether Remote's requests travel on this connection (client protocol, rule 844): a full device's, open, at minor 85 or more. */
  get takesRemote(): boolean {
    return this.#session.takesRemote;
  }

  /** Whether a session can be read from its end and upwards on this connection (client protocol, rule 844). */
  get takesRemoteTail(): boolean {
    return this.#session.takesRemoteTail;
  }

  /** Whether a read can ask for a background task's lines on this connection (client protocol, rule 844). */
  get takesRemoteTasks(): boolean {
    return this.#session.takesRemoteTasks;
  }

  /** Whether words to a run may carry attachments on this connection (capability `remote_attach`): the connection's welcome settled it. */
  get takesRemoteAttach(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "remote_attach");
  }

  /** Whether words to a session of the person's own, and the first words of a new one, may carry attachments on this connection (capability `remote_session_attach`). */
  get takesRemoteSessionAttach(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "remote_session_attach");
  }

  /** Whether a passkey-confirmed device may let a computer's Claude accept other sessions' messages (capability `remote_peer_allow`). */
  get takesRemotePeerAllow(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "remote_peer_allow");
  }

  /** Whether a start may name the session's id (capability `code_session_first`). */
  get takesCodeSessionFirst(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "code_session_first");
  }

  /** Whether a send may carry attachments with no words on this connection (capability `remote_attach_alone`). */
  get takesRemoteAttachAlone(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "remote_attach_alone");
  }

  /** Whether a read of a session may ask to follow it on this connection (capability `remote_follow`): the connection's welcome settled it. */
  get takesRemoteFollow(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "remote_follow");
  }

  /** Whether a model picked on a live session of the person's own carries it on as a new session on this connection (capability `remote_fork_live`): the welcome settled it. */
  get takesRemoteFork(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "remote_fork_live");
  }

  /** Whether a running session of another program of Sylo can be moved here on this connection (capability `remote_move`): the welcome settled it, and a full device's alone. */
  get takesRemoteMove(): boolean {
    return this.#session.takesRemoteMove;
  }

  /**
   * Whether the pictures of a session's transcript can be asked for on this connection (capability `remote_transcript_pictures`): the welcome settled it.
   */
  get takesRemotePictures(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "remote_transcript_pictures");
  }

  /** Whether the entries of a folder of a session's folders can be asked for on this connection (capability `remote_folder_list`): the welcome settled it. */
  get takesRemoteFolderList(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "remote_folder_list");
  }

  /** Whether the files a bare name is in a session's folders can be asked for on this connection (capability `remote_file_find`): the welcome settled it. */
  get takesRemoteFileFind(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "remote_file_find");
  }

  /** Whether a send may be asked again under the key it first went with, or only checked (capability `remote_send_once`): the welcome settled it. */
  get takesRemoteSendOnce(): boolean {
    return this.#session.takesRemote && this.#session.takesRemoteSendOnce;
  }

  /** Whether a picked file may be handed to the computer at once for a session (capability `remote_attach_stage`): the welcome settled it. */
  get takesRemoteAttachStage(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "remote_attach_stage");
  }

  /** Whether the data plane travels on this connection (capability `data_plane`): a full device's, open, and the welcome named it. */
  get takesDataPlane(): boolean {
    return this.#session.takesRemote && speaks(this.#session.speech, "data_plane");
  }

  /** Sends one data-plane frame now, and never later; false when the connection can't carry it. Nothing of it is kept, so no snapshot changes. */
  dataSend(frame: Record<string, unknown>): boolean {
    return this.#connection.sendData(frame as ClientFrame);
  }

  /** When your Sylo last said anything on this connection (ms since the epoch); the data plane's liveness reads it. */
  get heardAt(): number {
    return this.#connection.heardAt;
  }

  /** Hears the data plane's JSON frames, which never enter the chat's state, until the returned function is called. */
  readonly onData = (listener: (frame: DataServerFrame) => void): (() => void) => this.#connection.onDataFrame(listener);

  /** Hears the data plane's binary parts (a 12-byte header, then the bytes), which never enter the chat's state, until the returned function is called. */
  readonly onBinary = (listener: (data: Uint8Array) => void): (() => void) => this.#connection.onDataPart(listener);

  /** The Remote grant that stands (capability `remote_grant`), as the Remote entry of the apps record tells it. */
  get remoteGrant(): RemoteGrantInfo | undefined {
    return this.#session.remoteGrant;
  }

  /** Whether the apps record has come in, so that no grant in it means none was set. */
  get appsHeard(): boolean {
    return this.#session.appsHeard;
  }

  /** Whether this connection may send a Remote grant: open, a full device's, and the Sylo speaks `remote_grant`. */
  get takesRemoteGrant(): boolean {
    return this.#session.takesRemoteGrant;
  }

  /** Sends the signed Remote grant (base64url), now and never later; false when the connection takes none. */
  remoteGrantSet(grant: string): boolean {
    if (!this.#session.takesRemoteGrant) {
      return false;
    }
    this.#run(() => this.#session.remoteGrantSet(grant));
    return true;
  }

  /** Whether a session's name, archive and delete are kept by your Sylo for every device on this connection (capability `remote_marks`, rules 1079 and 1080). */
  get takesRemoteMarks(): boolean {
    return this.#session.takesRemoteMarks;
  }

  /** Whether the marks carry what the person has read on this connection (capability `remote_read`). */
  get takesRemoteRead(): boolean {
    return this.#session.takesRemoteRead;
  }

  /** The set of marks this connection brought last, or none: the sync of marks reads it when it starts after the set came (the events are not replayed). */
  get remoteMarks(): RemoteMarksFrame | undefined {
    return this.#session.remoteMarksHeard;
  }

  /** Sends one change to a session's mark, now and never later; false when the connection does not speak `remote_marks`. */
  remoteMark(frame: RemoteMarkFrame): boolean {
    if (!this.#session.takesRemoteMarks) {
      return false;
    }
    this.#run(() => this.#session.remoteMark(frame));
    return true;
  }

  /** Whether the ask for a computer's models travels on this connection (client protocol, rule 1044): open, at minor 227 or more. */
  get takesRemoteModels(): boolean {
    return this.#session.takesRemoteModels;
  }

  /** Sends one of Remote's requests, now and never later; false when the connection can't carry it (its answer would never come). */
  remoteSend(
    frame:
      | RemoteListFrame
      | RemoteReadFrame
      | RemoteSendFrame
      | RemoteStartFrame
      | RemoteInterruptFrame
      | RemoteFileFrame
      | RemoteModelsFrame
      | RemoteSetupFrame
      | RemoteFoldersFrame,
  ): boolean {
    if (!this.#session.takesRemote || (frame.type === "remote_models" && !this.#session.takesRemoteModels)) {
      return false;
    }
    if (frame.type === "remote_read" && (frame.last !== undefined || frame.before !== undefined) && !this.#session.takesRemoteTail) {
      return false;
    }
    if (frame.type === "remote_read" && frame.task !== undefined && !this.#session.takesRemoteTasks) {
      return false;
    }
    if (this.#unsaid(frame)) {
      return false;
    }
    this.#run(() => this.#session.remote(frame));
    return true;
  }

  /**
   * Whether a send or a start uses what its connection did not say it speaks, so an older Sylo would refuse the frame whole: attachments go only where it said
   * `remote_attach` (to a run) or `remote_session_attach` (to a session, or with a new one's first words), and no words only where it said `remote_attach_alone`.
   */
  #unsaid(frame: Parameters<ChatStore["remoteSend"]>[0]): boolean {
    if (frame.type === "remote_start") {
      return (frame.attachments !== undefined && !this.takesRemoteSessionAttach) || (frame.session !== undefined && !this.takesCodeSessionFirst);
    }
    if (frame.type !== "remote_send") {
      return false;
    }
    if (frame.again !== undefined && !this.takesRemoteSendOnce) {
      return true;
    }
    if (frame.attachments !== undefined && !(frame.run !== undefined ? this.takesRemoteAttach : this.takesRemoteSessionAttach)) {
      return true;
    }
    return frame.text === "" && !this.takesRemoteAttachAlone;
  }

  /** Whether your Sylo takes sources on this connection (client protocol, rules 359 to 386): open, and of the minor that brought them. */
  get takesSources(): boolean {
    return this.#session.takesSources;
  }

  /** Whether your Sylo takes a paste as a source on this connection (rules 447 to 477): open, and of the minor that brought it. */
  get takesImports(): boolean {
    return this.#session.takesImports;
  }

  /** Whether your Sylo takes a deep import's history on this connection and carries one on (capability `history_import`): open, and its welcome said so. */
  get takesHistoryImport(): boolean {
    return this.#session.takesHistoryImport;
  }

  /** Whether a deep import's lines may carry the other side's answers on this connection (capability `history_replies`): it takes a history, and said so. */
  get takesHistoryReplies(): boolean {
    return this.#session.takesHistoryReplies;
  }

  /**
   * The sources facts cite as the session holds them now: where the list stands, the marker of the store they belong to, the sources paged
   * in, newest first. Read it again after each `sources` event of `onSources`; the snapshot holds nothing of it.
   */
  get sources(): SourcesView {
    const view = this.#session.sources;
    return { ...view, sources: [...view.sources] };
  }

  /** A screen shows the sources, of one kind or all: they are listed now, and again whenever the ones held are stale (rule 363). */
  listSources(kind?: SourceKind): void {
    this.#run(() => this.#session.listSources(kind));
  }

  /** Asks for the sources after the last one held, when more are left and nothing is on its way. */
  moreSources(): void {
    this.#run(() => this.#session.moreSources());
  }

  /** No screen shows the sources any more: the ones held are let go. */
  forgetSources(): void {
    this.#run(() => this.#session.forgetSources());
  }

  /**
   * Reads one source whole as `requestId`, a random id the caller makes (rule 365), under `store`, the marker it read the source under:
   * answered by a `source_view` on `onSources`, at once when it can't be asked. With `part` (rule 462) an import's pasted words come too,
   * one part of them; they are the person's own and are kept nowhere here.
   */
  getSource(requestId: string, source: string, store: string, part?: number): void {
    this.#run(() => this.#session.getSource(requestId, source, store, part));
  }

  /**
   * Forgets everything that rests on `source`, as the op `opId` (rule 367): answered by a `note_result` on `onNotes`. `facts` is the count the
   * person saw when they were asked. False when the session would send nothing for it.
   */
  forgetSource(opId: string, store: string, source: string, facts: number, options?: OpOptions): boolean {
    return this.#noteOp(() => this.#session.forgetSource(opId, store, source, facts, options));
  }

  /**
   * Brings in a paste as the import `importId`, a random id the caller makes (rule 448): its parts are kept and sent until each is answered
   * by a `source_import_result` on `onSources`. `from` and `recognised` are how the caller classified it. False when it can't go.
   */
  importPaste(
    importId: string,
    paste: {
      readonly from: SourceOrigin;
      readonly recognised: SourceRecognition;
      readonly text: string;
      readonly store?: string;
      /** A deep import's body (`historyOf`), where `takesHistoryImport`. */
      readonly history?: true;
      /** Only these parts are sent now (1-based `first`, `count` of them): a history goes in windows, within the parts a minute your Sylo takes. */
      readonly window?: { readonly first: number; readonly count: number };
    },
  ): boolean {
    return this.#noteOp(() => this.#session.importPaste(importId, paste));
  }

  /** Carries a history import on after it stopped for want of its allowance, as the op `opId`: answered by a `note_result` on `onNotes`. */
  resumeSource(opId: string, store: string, source: string): boolean {
    return this.#noteOp(() => this.#session.resumeSource(opId, store, source));
  }

  /** Deletes the pasted words of an import, as the op `opId` (rule 463), after the person was asked. Answered by a `note_result` on `onNotes`. */
  deleteImportBody(opId: string, store: string, source: string): boolean {
    return this.#noteOp(() => this.#session.deleteImportBody(opId, store, source));
  }

  /**
   * Asks for the messages around `seq` of a thread (rule 388), as the request `requestId`: answered by a `messages_around` on `onAround`, at once
   * when it can't be asked. A device holds only the latest messages, so this is how a link to an older one is read.
   */
  askMessagesAround(
    requestId: string,
    request:
      | { readonly seq: number; readonly thread?: string; readonly before: number; readonly after: number }
      | { readonly newest: true; readonly thread?: string; readonly before: number; readonly after: 0 },
  ): void {
    this.#run(() => this.#session.askMessagesAround(requestId, request));
  }

  /**
   * Reads history for the transcript itself (rules 387 to 395, 40): the page before the oldest message shown, the page after the newest of a
   * window, or the messages around one that is older than the replay. The page is held beside the replay's messages and shown in its place;
   * `hello.afterSeq` never moves for it (rule 394). One read of a kind at a time: asking again while one waits answers the same read.
   */
  readHistory(request: HistoryRequest, options: { readonly quiet?: boolean } = {}): Promise<HistoryResult> {
    if (!(request.kind === "latest" ? this.#session.takesNewest : this.#session.takesMessagesAround)) {
      this.#cannotAsk(request);
      return Promise.resolve(this.#session.isOpen ? "unsupported" : "offline");
    }
    const planned = planRead(request, this.#thread, this.#memory);
    if (typeof planned === "string") {
      return Promise.resolve(planned);
    }
    const joined = this.#joinRead(request, planned.thread, options.quiet === true);
    if (joined !== undefined) {
      return joined;
    }
    const requestId = randomId();
    return new Promise<HistoryResult>((resolve) => {
      const timer = setTimeout(() => finish("later"), HISTORY_WAIT_MS);
      const finish = (result: HistoryResult): void => {
        clearTimeout(timer);
        if (this.#historyAsks.delete(requestId)) {
          this.#historyViewChanged();
          this.#changed();
        }
        resolve(result);
      };
      this.#historyAsks.set(requestId, { request, thread: planned.thread, quiet: options.quiet === true, done: finish });
      this.#historyViewChanged();
      this.#changed();
      if (planned.newest === true) {
        this.askMessagesAround(requestId, {
          newest: true,
          ...(planned.thread === undefined ? {} : { thread: planned.thread }),
          before: planned.before,
          after: 0,
        });
      } else if (planned.seq !== undefined) {
        this.askMessagesAround(requestId, {
          seq: planned.seq,
          ...(planned.thread === undefined ? {} : { thread: planned.thread }),
          before: planned.before,
          after: planned.after,
        });
      }
    });
  }

  /**
   * A side thread this device has just begun: nothing of it is kept anywhere, so its newest page is known empty without a round trip (the same fact
   * a `gone` answer gives, `nothingKept`). Its first message ends it like any other (`#forgetOpened`), and a new connection reads it again.
   */
  startedThread(thread: string): void {
    if (this.#memory.opened.has(thread) || this.#thread.edge(thread, "newest") !== undefined) {
      return;
    }
    nothingKept({ kind: "latest", thread }, this.#memory);
    this.#historyViewChanged();
    this.#changed();
  }

  /** A connection that cannot be asked for a thread's newest page has nothing more to ask of it: the screen knows its end is as the sync left it. */
  #cannotAsk(request: HistoryRequest): void {
    if (request.kind === "latest" && this.#session.isOpen && !this.#memory.opened.has(request.thread ?? "")) {
      nothingKept(request, this.#memory);
      this.#historyViewChanged();
      this.#changed();
    }
  }

  /** The read of the same kind and thread that is waiting, answered to this asker too (a person's ask joining a background read is waited on); undefined when none. */
  #joinRead(request: HistoryRequest, thread: string | undefined, quiet: boolean): Promise<HistoryResult> | undefined {
    for (const waiting of this.#historyAsks.values()) {
      if (waiting.request.kind !== request.kind || waiting.thread !== thread) {
        continue;
      }
      if (waiting.quiet && !quiet) {
        (waiting as { quiet: boolean }).quiet = false;
        this.#historyViewChanged();
        this.#changed();
      }
      return new Promise((resolve) => {
        const done = waiting.done;
        (waiting as { done: (result: HistoryResult) => void }).done = (result) => {
          done(result);
          resolve(result);
        };
      });
    }
    return undefined;
  }

  /**
   * After a sync, reads the newest page of each side thread the transcript shows nothing of, one at a time and a moment apart, so that opening one
   * draws its messages at once instead of waiting for a read. A device holds only the latest messages of the whole conversation (rule 39), so a side
   * thread not written in lately is held with none of its own, and a web build (the browser, the desktop window) keeps nothing between launches
   * (core/cache/cache.ts). A person's own read of a thread goes ahead of this (it joins the read in flight, or asks at once).
   */
  #warmSides(): void {
    clearTimeout(this.#warming);
    this.#warming = undefined;
    if (!this.#session.takesNewest) {
      return;
    }
    const threads = [...this.#kept]
      .filter(([thread, kept]) => !kept.archived && this.#thread.edge(thread, "newest") === undefined)
      .sort(([, a], [, b]) => Number(b.pinned) - Number(a.pinned))
      .slice(0, WARM_SIDES)
      .map(([thread]) => thread);
    let next = 0;
    const step = (): void => {
      this.#warming = undefined;
      while (next < threads.length && this.#session.takesNewest) {
        const thread = threads[next] as string;
        next += 1;
        if (this.#memory.opened.has(thread) || this.#thread.edge(thread, "newest") !== undefined) {
          continue;
        }
        void this.readHistory({ kind: "latest", thread }, { quiet: true }).then((result) => {
          // busy, or not reachable: the rest wait for the person to open them, which asks again
          if (result === "later" || result === "offline" || result === "unsupported") {
            next = threads.length;
          }
        });
        this.#warming = setTimeout(step, WARM_GAP_MS);
        return;
      }
    };
    this.#warming = setTimeout(step, WARM_GAP_MS);
  }

  /** The thread goes back to its live end: the window around an old message is let go. */
  closeHistoryWindow(): void {
    if (this.#thread.window !== undefined) {
      this.#thread.closeWindow();
      this.#historyViewChanged();
      this.#changed();
    }
  }

  #historyViewChanged(): void {
    this.#historyView = undefined;
  }

  #historyNow(): HistoryView {
    this.#historyView ??= {
      window: this.#thread.window,
      more: this.#memory.more,
      exhausted: this.#memory.exhausted,
      opened: this.#memory.opened,
      holds: (thread) => this.#thread.edge(thread, "newest") !== undefined,
      // a background read of a thread nobody has opened is not one the screen waits on
      reading: [...this.#historyAsks.values()].some((ask) => !ask.quiet),
      connection: this.#welcomes,
    };
    return this.#historyView;
  }

  /** What a read of a thread's newest page found is a fact as of then: a new message or erasure of the thread, or a new connection, ends it. */
  #forgetOpened(events: readonly ChatEvent[]): void {
    if (events.some((event) => event.kind === "welcome")) {
      this.#welcomes += 1;
      this.#lateViewsSaid = this.opensViewEarly;
      setGuest(speaks(this.#session.speech, "guest_view"));
      this.#historyViewChanged();
    }
    if (this.#memory.opened.size === 0) {
      return;
    }
    const threads: (string | undefined)[] = [];
    for (const event of events) {
      if (event.kind === "welcome") {
        if (forgetOpened(this.#memory, undefined)) {
          this.#historyViewChanged();
        }
        return;
      }
      if (event.kind === "message") {
        threads.push(event.message.thread);
      } else if (event.kind === "erased") {
        threads.push(event.thread);
      }
    }
    if (threads.length > 0 && forgetOpened(this.#memory, threads)) {
      this.#historyViewChanged();
    }
  }

  /** Takes the pages that answer this store's own reads of history into the thread; true when the thread shows something new. */
  #heardHistory(events: readonly ChatEvent[]): boolean {
    if (this.#historyAsks.size === 0) {
      return false;
    }
    let moved = false;
    for (const event of events) {
      if (event.kind !== "messages_around") {
        continue;
      }
      const ask = this.#historyAsks.get(event.requestId);
      if (ask === undefined) {
        continue;
      }
      let result: HistoryResult;
      if (event.outcome === "answered") {
        result = takePage(ask.request, ask.thread, event.page, this.#thread, this.#memory);
        this.#historyViewChanged();
        moved = true;
      } else if (event.outcome === "refused") {
        result = event.code === "gone" ? nothingKept(ask.request, this.#memory) : "later";
        this.#historyViewChanged();
      } else {
        result = event.outcome;
      }
      ask.done(result);
    }
    return moved;
  }

  /** Whether your Sylo can search the conversation on this connection (rule 515): open, and of minor 41 or more. */
  get takesSearch(): boolean {
    return this.#session.takesSearch;
  }

  /**
   * Searches the conversation, every thread, for `query`'s words (rule 509), as the request `requestId`, from the newest message or below
   * `before` (a page's `next`): answered by a `search` on `onSearch`, at once when it can't be asked.
   */
  askSearch(requestId: string, query: string, before?: number): void {
    this.#run(() => this.#session.askSearch(requestId, query, before));
  }

  /** The person sets how much a page matters, as the op `opId` (rule 386). Answered by a `page_result` on `onPages`. */
  setPageImportance(opId: string, store: string, page: string, version: number, importance: number): boolean {
    return this.#noteOp(() => this.#session.setPageImportance(opId, store, page, version, importance));
  }

  /** Hears what your Sylo says of sources and of a paste, before the snapshot that follows, until the returned function is called. */
  readonly onSources = (listener: (event: SourceEvent) => void): (() => void) => {
    this.#sourceListeners.add(listener);
    return () => this.#sourceListeners.delete(listener);
  };

  /** Whether this connection can watch a browser task (client protocol, rules 338 and 345): open, of the minor that brought views, a full device's. */
  get takesViews(): boolean {
    return this.#session.takesViews;
  }

  /** Whether this connection speaks `view_late_session`: a cloud view's connection may open with `view_open` and present its session on the offer (rule 340). */
  get opensViewEarly(): boolean {
    return this.#session.takesViews && speaks(this.#session.speech, "view_late_session");
  }

  /** Whether the latest welcome said `view_late_session`, even if the connection has dropped since (the app's return opens a view's connection with the chat's). */
  get lateViewsSaid(): boolean {
    return this.#lateViewsSaid;
  }

  /** The edge's `/view` and the token in hand for it, with no promise; none when no token is held (nothing is renewed on this path). */
  heldViewEndpoint(): { readonly url: string; readonly token: string } | undefined {
    const token = this.#heldView?.();
    return token === undefined ? undefined : { url: this.#viewUrl, token };
  }

  /** The host browser task `runId` works on, as its last update named it: the id of the `hands` grant the person's own Chrome was paired under; none for a cloud box's. */
  hostOf(runId: string): string | undefined {
    return this.#session.runs.get(runId)?.hostId;
  }

  /** Whether your Sylo said, on task `runId`'s last update, that no full device that can answer its request for the Vault is connected (`holder` false, capability `vault_holder`). */
  noHolder(runId: string): boolean {
    return this.#session.runs.get(runId)?.holder === false;
  }

  /** What the full devices said of task `runId`'s open request for the Vault, on its last update (capability `signin_hold`); `undefined` where the edge does not say it. */
  holdOf(runId: string): SigninHold | undefined {
    return this.#session.runs.get(runId)?.hold;
  }

  /** Why task `runId`'s sign-in waits on the person to type a code, on its last update (capability `signin_code_ask`): `texted` or `missing`; `undefined` otherwise. */
  codeAskOf(runId: string): "texted" | "missing" | undefined {
    return this.#session.runs.get(runId)?.codeAsk;
  }

  /** A value that changes whenever task `runId` has an update: its record is replaced, never changed in place. */
  runStamp(runId: string): unknown {
    return this.#session.runs.get(runId);
  }

  /** Whether the host `hostId` is in the list your Sylo last sent and not offline. */
  hostOnline(hostId: string): boolean {
    return this.#session.hosts.some((host) => host.hostId === hostId && host.state !== "offline");
  }

  /**
   * Asks to watch browser task `runId`, as the request `requestId` (rule 338): answered by a `view` on `onViews`, at once when it can't be asked. The screen's `shape`
   * goes with it only to a server that welcomed this connection at 1.152 or more (the session leaves it out below that).
   */
  openView(requestId: string, runId: string, shape?: { readonly width: number; readonly height: number }, screen?: string): void {
    this.#run(() => this.#session.openView(requestId, runId, shape, screen));
  }

  /** Takes the browser over in `view` (`take` true), or hands it back (rule 341). */
  controlView(view: string, take: boolean): void {
    this.#run(() => this.#session.controlView(view, take));
  }

  /** Ends `view` (rule 343): its end comes as a `view_end` on `onViews`. */
  closeView(view: string): void {
    this.#run(() => this.#session.closeView(view));
  }

  /** Hears an open connection close under the app (not one the app let go of), until the returned function is called. */
  readonly onClosed = (listener: () => void): (() => void) => {
    this.#closedListeners.add(listener);
    return () => this.#closedListeners.delete(listener);
  };

  /** Hears the answers to this device's views and their ends, until the returned function is called. */
  readonly onViews = (listener: (event: ViewEvent) => void): (() => void) => {
    this.#viewListeners.add(listener);
    return () => this.#viewListeners.delete(listener);
  };

  /** Whether this connection takes sign-in requests (client protocol, rule 599): open, of minor 45 or more, a full device's. */
  get takesSignins(): boolean {
    return this.#session.takesSignins;
  }

  /** The sign-in requests open or filling, as their latest `signin` said them (rule 591). */
  get signins(): ReadonlyMap<string, SigninFrame> {
    return this.#session.signins;
  }

  /**
   * The sign-in requests this device's kept words (rule 594) are for that the server has not named on this connection: each as the device last saw it,
   * for a card to be drawn as sent when the app opens with no connection. The server's first frame for one replaces it.
   */
  get keptSignins(): ReadonlyMap<string, SigninFrame> {
    return this.#session.keptSignins;
  }

  /**
   * Where run `runId` is carried out, as this device's chat holds it (the run's update and the computers your Sylo listed, kept with the chat): the person's own
   * Chrome by the name its computer is listed under, or the cloud's browser, which names no host. Undefined for a run this chat does not hold. Never a check: a card
   * that can verify its own request says what it verified instead.
   */
  placeOf(runId: string): { readonly kind: "cloud" } | { readonly kind: "chrome"; readonly label: string | null } | undefined {
    const run = this.#session.runs.get(runId);
    if (run === undefined) {
      return undefined;
    }
    if (run.hostId === undefined) {
      return { kind: "cloud" };
    }
    return { kind: "chrome", label: this.#session.hosts.find((host) => host.hostId === run.hostId)?.label ?? null };
  }

  /** Whether a connection of this launch has named the sign-in request `requestId`, as the sync or a live frame: not one only drawn from what was kept. */
  isSigninNamed(requestId: string): boolean {
    return this.#session.isNamed("signin", requestId);
  }

  /** Answers the open sign-in request `requestId` with the fill seal, base64url (rule 594): what came of it is a `signin_sent` on `onSignins`. */
  answerSignin(requestId: string, sealed: string, how?: SigninHow, kept?: SigninKept): void {
    this.#run(() => this.#session.answerSignin(requestId, sealed, how, kept));
  }

  /** The answer held for `requestId` whose seal has run out while the request is still open: the choice behind it, to be sealed again or let go (rule 594). */
  signinStale(requestId: string): SigninStale | undefined {
    return this.#session.signinStale(requestId);
  }

  /** Replaces the stale answer for `requestId` with one sealed again from the same choice (rule 594). */
  resealSignin(requestId: string, sealed: string, kept: SigninKept): void {
    this.#run(() => this.#session.resealSignin(requestId, sealed, kept));
  }

  /** Lets go of the stale answer for `requestId` that could not be sealed again, so the person can answer the open request again (rule 594). */
  releaseSignin(requestId: string): void {
    this.#run(() => this.#session.releaseSignin(requestId));
  }

  /** The person closed the open sign-in request `requestId` without choosing (rule 594). */
  declineSignin(requestId: string): void {
    this.#run(() => this.#session.declineSignin(requestId));
  }

  /** What this device has said to the sign-in request `requestId` that your Sylo has not yet settled (rule 594), if anything. */
  signinReplyOf(requestId: string): SigninReplyKind | undefined {
    return this.#session.signinReplyOf(requestId);
  }

  /** How this device gave the answer it still holds for `requestId` (saved, seed or typed). */
  signinHowOf(requestId: string): SigninHow | undefined {
    return this.#session.signinHowOf(requestId);
  }

  /** Whether the connection to your Sylo is open now: the live state the sign-in card's connection note follows. */
  get online(): boolean {
    return this.#session.isOpen;
  }

  /** Hears the connection open and close (and everything else the chat tells): a listener compares `online` itself. */
  readonly onConnection = (listener: () => void): (() => void) => this.subscribe(listener);

  /** Hears the sign-in replies still held (rule 594) whenever they change, to keep them across a restart of the app (./use-chat.ts); heard once now, too. */
  watchSigninReplies(listener: (replies: SigninReplies) => void): () => void {
    this.#signinReplyWatchers.add(listener);
    listener(this.#session.signinReplies);
    return () => this.#signinReplyWatchers.delete(listener);
  }

  /** Takes back the sign-in replies a previous launch kept (client protocol, rule 594). */
  restoreSigninReplies(replies: SigninReplies): void {
    this.#signinRepliesTold = "";
    // a step like any other: a restore after the first sync settles what came back, and a card hears of it
    this.#run(() => this.#session.restoreSigninReplies(replies));
    this.#tellSigninReplies();
  }

  readonly #signinReplyWatchers = new Set<(replies: SigninReplies) => void>();
  #signinRepliesTold = "{}";

  #tellSigninReplies(): void {
    if (this.#signinReplyWatchers.size === 0) {
      return;
    }
    const replies = this.#session.signinReplies;
    const now = JSON.stringify(replies);
    if (now !== this.#signinRepliesTold) {
      this.#signinRepliesTold = now;
      this.#tellEach(this.#signinReplyWatchers, replies);
    }
  }

  /** Whether this connection takes your Sylo's requests to change the vault or the level (client protocol, rule 824): a full device's of minor 83 or more. */
  get takesVaultRequests(): boolean {
    return this.#session.takesVaultRequests;
  }

  /** Your Sylo's open requests to change the vault or the level, by request id (rule 820): each as it opened. */
  get vaultRequests(): ReadonlyMap<string, VaultRequestFrame> {
    return this.#session.vaultRequests;
  }

  /**
   * Answers the open request `requestId` (rule 822): `done` once this device wrote what it asked for after the person's own check, or
   * `declined`. Nothing the person typed goes with it. Whether the answer was taken: false when the session no longer holds the request (it
   * ended, or a sync dropped it), so a card never says an answer went that didn't.
   */
  answerVaultRequest(requestId: string, outcome: VaultAnswerFrame["outcome"]): boolean {
    const held = this.#session.vaultRequests.has(requestId);
    this.#run(() => this.#session.answerVaultRequest(requestId, outcome));
    return held;
  }

  /**
   * The person says yes to the card of a login your Sylo is making (`vault_make`), the one place this device signs `logins` for a make: `confirm` is the device's own check (Face ID,
   * Touch ID, the passcode or a passkey) and nothing follows a result but `ok`; then the Vault's chain gets its `logins` epoch if it has none, a `logins` sub-intent is signed and sent
   * and the card is answered `done`, in that order. A device with no check answers `unable`, which leaves the card open for another. `cancelled` and `failed` send nothing; `gone`
   * says the request is no longer an open make here.
   */
  async grantLogins(
    requestId: string,
    confirm: () => Promise<"ok" | "unable" | "failed" | "cancelled">,
  ): Promise<"done" | "unable" | "failed" | "cancelled" | "gone"> {
    const open = (): boolean => {
      const request = this.#session.vaultRequests.get(requestId);
      return request?.state === "open" && request.ask.what === "login" && request.ask.op === "make";
    };
    if (!open() || !this.#session.takesVaultRequests) {
      return "gone";
    }
    const checked = await confirm();
    if (!open()) {
      return "gone";
    }
    if (checked === "unable") {
      this.answerVaultRequest(requestId, "unable");
      return "unable";
    }
    if (checked !== "ok") {
      return checked;
    }
    if ((await this.#loginsEpoch?.().catch(() => false)) !== true || !open()) {
      return open() ? "failed" : "gone";
    }
    this.#run(() => this.#session.grantVaultMake(requestId));
    return "done";
  }

  /** The Vault's way to make sure its chain lists an epoch of `logins`, which `grantLogins` runs after the check; set where this device holds a Vault. */
  setLoginsEpoch(make: (() => Promise<boolean>) | undefined): void {
    this.#loginsEpoch = make;
  }

  /** Hears your Sylo's requests open and end, until the returned function is called. */
  readonly onVaultRequests = (listener: (event: VaultRequestEvent) => void): (() => void) => {
    this.#vaultRequestListeners.add(listener);
    return () => this.#vaultRequestListeners.delete(listener);
  };

  /** "Fill the emailed code" for the open request `requestId` (rule 739): how it goes comes as `signin_mail` and `signin_mail_sent` on `onSignins`. */
  askSigninMail(requestId: string): void {
    this.#run(() => this.#session.askSigninMail(requestId));
  }

  /** Says to its Sylo that this device found the open request `requestId` not on the person's never-fill sites (rule 739): whether it could be said now. */
  clearSignin(requestId: string): boolean {
    if (!this.#session.signinClearable(requestId)) {
      return false;
    }
    this.#run(() => this.#session.clearSignin(requestId));
    return true;
  }

  /** Says to its Sylo that this device is signing in by itself for the open request `requestId`, or that the person has to and why (capability `signin_hold`): whether it could be said now. */
  holdSignin(requestId: string, hold: SigninHoldWord): boolean {
    if (!this.#session.signinHoldable(requestId)) {
      return false;
    }
    this.#run(() => this.#session.holdSignin(requestId, hold));
    return true;
  }

  /** Whether your Sylo ends a request by itself on the device's `never_fill` or `vault_unreadable` word (capability `signin_vault_unreadable`); false when it does not or the connection is down. */
  get takesSigninVaultUnreadable(): boolean {
    return this.#session.takesSigninVaultUnreadable;
  }

  /** Hears sign-in requests open and change, and what came of this device's answers, until the returned function is called. */
  readonly onSignins = (listener: (event: SigninEvent) => void): (() => void) => {
    this.#signinListeners.add(listener);
    return () => this.#signinListeners.delete(listener);
  };

  /**
   * Says whether this device can answer a sign-in from its Vault now (capability `signin_answers`): its `hello` names the capability only then, so your Sylo
   * counts only such devices as ones that can finish a task's sign-in. A connection open with the other word is made again, as a `welcome` settles the
   * capabilities once.
   */
  answersSignins(can: boolean): void {
    if (this.#session.setSigninAnswers(can)) {
      this.stop();
      this.start();
    }
  }

  /** Whether this connection takes payments (client protocol, rule 663): open, of minor 54 or more, a full device's. */
  get takesPays(): boolean {
    return this.#session.takesPays;
  }

  /** The payment requests open, approved or paying, as their latest `pay` said them (rule 655). */
  get pays(): ReadonlyMap<string, PayFrame> {
    return this.#session.pays;
  }

  /** The held requests relayed to this device for a payment it approved, until it answers (rule 659). */
  get payRequests(): ReadonlyMap<string, PayRequestFrame> {
    return this.#session.payRequests;
  }

  /** Whether payments are stopped, as your Sylo last said it, and this device's own word not yet said back (rule 662). */
  get payStop(): PayStopView {
    return this.#session.payStop;
  }

  /** Approves the open payment request with the action object and approval this device made, base64url (rule 657). */
  approvePay(requestId: string, action: string, approval: string): void {
    this.#run(() => this.#session.approvePay(requestId, action, approval));
  }

  /** The person closed the payment request without paying (rule 657). */
  declinePay(requestId: string): void {
    this.#run(() => this.#session.declinePay(requestId));
  }

  /** The processor's answer to the held request, as this device's core rewrote it (rule 660): once. */
  answerPay(requestId: string, answer: PayAnswer): void {
    this.#run(() => this.#session.answerPay(requestId, answer));
  }

  /** The held request refused by this device's core, or sent with no answer to hand back (rule 660): once. */
  failPay(requestId: string, code: string, sent: boolean): void {
    this.#run(() => this.#session.failPay(requestId, code, sent));
  }

  /** One tap stops your Sylo paying; `false` lets it pay again (rule 662). */
  setPayStop(on: boolean): void {
    this.#run(() => this.#session.setPayStop(on));
  }

  /** Hears payment requests, the held request, the stop and what came of this device's frames, until the returned function is called. */
  readonly onPays = (listener: (event: PayEvent) => void): (() => void) => {
    this.#payListeners.add(listener);
    return () => this.#payListeners.delete(listener);
  };

  /** On a browser's web login, the payment requests that wait on the person's phone, by request id (rule 747); empty on a full device. */
  get payWaits(): ReadonlyMap<string, { readonly runId: string; readonly state: string }> {
    return this.#session.payWaits;
  }

  /** Hears a payment request begin or stop waiting on the person's phone, until the returned function is called. */
  readonly onPayWaits = (listener: (event: PayWaitEvent) => void): (() => void) => {
    this.#payWaitListeners.add(listener);
    return () => this.#payWaitListeners.delete(listener);
  };

  /** Whether this connection carries phone calls (client protocol, rule 723): open, of `CALL_MINOR` or more. */
  get takesCalls(): boolean {
    return this.#session.takesCalls;
  }

  /** The phone calls held, each as its latest `call` said it with its lines in order (rules 698 to 703). */
  get calls(): ReadonlyMap<string, HeldCall> {
    return this.#session.calls;
  }

  /** Tell Sylo (rule 706): a note only your Sylo hears on the call. */
  noteCall(callId: string, text: string): void {
    this.#run(() => this.#session.noteCall(callId, text));
  }

  /**
   * End (rule 707): sent again after each reconnect until its result comes or the call ends. While the person's computer is away, it also goes
   * straight to the relay that runs the call, so a call can always be stopped (the home spec, rule 63).
   */
  endCall(callId: string): void {
    this.#run(() => this.#session.endCall(callId));
    void this.#home.stopWhileAway(callId);
  }

  /** Asks to hear a call (rule 721): the offer comes as a `call_listen` on `onCalls`. */
  listenCall(callId: string): void {
    this.#run(() => this.#session.listenCall(callId));
  }

  /** This device's session description for the listen-in's offer (rule 721). */
  answerCallListen(listen: string, sdp: string): void {
    this.#run(() => this.#session.answerCallListen(listen, sdp));
  }

  /** Stops the listen-in (rule 722). */
  closeCallListen(): void {
    this.#run(() => this.#session.closeCallListen());
  }

  /** Hears calls open, change and go, what became of this device's ops on them, and the listen-in, until the returned function is called. */
  readonly onCalls = (listener: (event: CallEvent) => void): (() => void) => {
    this.#callListeners.add(listener);
    return () => this.#callListeners.delete(listener);
  };

  /** Hears the model choice change and the answers to this device's key checks and changes, until the returned function is called. */
  readonly onModel = (listener: (event: ModelEvent) => void): (() => void) => {
    this.#modelListeners.add(listener);
    return () => this.#modelListeners.delete(listener);
  };

  /** The person's model choice as your Sylo last sent it (rule 901), or undefined before its sync names it. */
  get modelSettings(): ModelSettingsFrame | undefined {
    return this.#session.modelSettings;
  }

  /** Whether your Sylo takes the person's own model on this connection (rules 904 and 905): open, a full device's, minor 98 or more. */
  get takesModel(): boolean {
    return this.#session.takesModel;
  }

  /** Checks an API key, naming the operation `opId` (rule 904): its answer comes to `onModel` as `model_op`. The key is passed on, never kept. Without one, the models of that provider are listed again (rule 922). */
  checkModelKey(provider: ModelProvider, apiKey: string | undefined, opId: string): void {
    this.#run(() => this.#session.checkModelKey(provider, apiKey, opId));
  }

  /** Sets the person's model choice whole, from the version read (rule 905): its answer comes to `onModel` as `model_op`. */
  setModel(set: Omit<ModelSetFrame, "type" | "opId">, opId: string): void {
    this.#run(() => this.#session.setModel(set, opId));
  }

  /** Whether your Sylo signs the person in to a provider on this connection (rule 941): it takes their model, at minor 110 or more. */
  get takesModelLink(): boolean {
    return this.#session.takesModelLink;
  }

  /** Starts signing the person in to `provider` with a device code (rule 941): the code, then the end, come to `onModel` as `model_link`. */
  startModelLink(provider: LinkProvider, opId: string): void {
    this.#run(() => this.#session.startModelLink(provider, opId));
  }

  /** Hands over a sign-in this device ran on its loopback address (rule 942). The tokens are passed on, never kept. */
  giveModelLink(link: Omit<ModelLinkGiveFrame, "type" | "opId">, opId: string): void {
    this.#run(() => this.#session.giveModelLink(link, opId));
  }

  /** Stops a sign-in this device started (rule 941). */
  cancelModelLink(opId: string): void {
    this.#run(() => this.#session.cancelModelLink(opId));
  }

  /** The call settings as your Sylo last sent them (rule 714), or undefined before its sync names them. */
  get callSettings(): CallSettingsFrame | undefined {
    return this.#session.callSettings;
  }

  /** Whether this connection carries the numbers the person allows in those settings (rules 919 to 921): of minor 103 or more. */
  get takesAllowedLines(): boolean {
    return this.#session.takesAllowedLines;
  }

  /** Where the person's own voice stands (rule 717), or undefined before the sync names it. */
  get voiceClone(): VoiceCloneFrame | undefined {
    return this.#session.voiceClone;
  }

  /** The Transcendence envelope as your Sylo holds it (rule 720), or undefined before the sync names it. */
  get envelope(): EnvelopeFrame | undefined {
    return this.#session.envelope;
  }

  /** A page of the kept calls, those opened before `before` (rule 710): its answer comes to `onKeptCalls`. */
  listCalls(before?: number, limit?: number): void {
    this.#run(() => this.#session.listCalls(before, limit));
  }

  /** One kept call, its transcript from line `from` on (rule 711): its answer comes to `onKeptCalls`. */
  getCall(callId: string, from?: number): void {
    this.#run(() => this.#session.getCall(callId, from));
  }

  /** Deletes a kept call with its recording (rule 713); `call_gone` comes to `onCalls` once it is gone. */
  deleteCall(callId: string): void {
    this.#run(() => this.#session.deleteCall(callId));
  }

  /** Sets the call settings whole, from those read at `version` (rule 715). */
  setCallSettings(version: number, settings: CallSettings): void {
    this.#run(() => this.#session.setCallSettings(version, settings));
  }

  /** Sends a take of the person's voice with its signed consent (rule 716). */
  putVoiceClone(take: VoiceCloneTake): void {
    this.#run(() => this.#session.putVoiceClone(take));
  }

  /** Deletes the person's own voice, which waits for an undo (rule 718). */
  deleteVoiceClone(): void {
    this.#run(() => this.#session.deleteVoiceClone());
  }

  /** Brings back the voice being deleted, while its undo lasts (rule 718). */
  restoreVoiceClone(): void {
    this.#run(() => this.#session.restoreVoiceClone());
  }

  /** Sets the signed Transcendence envelope (base64url), or withdraws the one held when `envelope` is undefined (rule 719). */
  setEnvelope(envelope: string | undefined): void {
    this.#run(() => this.#session.setEnvelope(envelope));
  }

  /** Hears the kept calls, the settings, the voice and the envelope, and what became of this device's ops on them, until the returned function is called. */
  readonly onKeptCalls = (listener: (event: KeptCallsEvent) => void): (() => void) => {
    this.#keptCallListeners.add(listener);
    return () => this.#keptCallListeners.delete(listener);
  };

  /** Where a view's connection goes, the edge's `/view` on the client connection's host, and a session token for it (rule 340). */
  async viewEndpoint(): Promise<{ readonly url: string; readonly token: string }> {
    // a token in hand is used with no promise hop; none, the source renews as ever
    return { url: this.#viewUrl, token: this.#heldView?.() ?? (await this.#viewToken()) };
  }

  /** As the app goes to the background with the network up: the token held is renewed if it is near its end, so the return opens with a fresh one. */
  renewAhead(): void {
    this.#renewAhead?.();
  }

  /** Whether your Sylo keeps the pictures of the person's pages on this connection (rule 627): open, and of minor 50 or more. */
  get takesPictures(): boolean {
    return this.#session.takesPictures;
  }

  /**
   * Gives a page its picture (rule 619), `data` being the small JPEG in base64url: told back on `onPicture`, or refused there. For a page your Sylo
   * has not written yet, `subject` names it instead of its key, and your Sylo makes the page.
   */
  putPicture(key: string, data: string, subject?: NoteSubject): void {
    this.#run(() => this.#session.putPicture(key, data, subject));
  }

  /** Takes a page's picture away (rule 620). */
  removePicture(key: string): void {
    this.#run(() => this.#session.removePicture(key));
  }

  /** Asks for the pictures of `keys` (rule 621), at most eight at once: each is answered on `onPicture`. */
  getPictures(keys: readonly string[]): void {
    for (let from = 0; from < keys.length; from += MAX_PICTURE_GET) {
      const batch = keys.slice(from, from + MAX_PICTURE_GET);
      this.#run(() => this.#session.getPictures(batch));
    }
  }

  /** Hears which pictures your Sylo holds and at which version, in each sync, until the returned function is called. */
  readonly onPictures = (listener: (event: PicturesEvent) => void): (() => void) => {
    this.#picturesListeners.add(listener);
    return () => this.#picturesListeners.delete(listener);
  };

  /** Begins a move to the person's computer with its move statement (client protocol, rule 958); its answers come to `onHomeMove`. */
  beginMove(statement: string): void {
    this.#run(() => this.#session.beginMove(statement));
  }

  /** Ends the move of the statement of id `move` (rule 959). */
  abortMove(move: string): void {
    this.#run(() => this.#session.abortMove(move));
  }

  /** Hears where a move to the person's computer stands, until the returned function is called. */
  readonly onHomeMove = (listener: (event: HomeMoveEvent) => void): (() => void) => {
    this.#moveListeners.add(listener);
    return () => this.#moveListeners.delete(listener);
  };

  /** Hears the pictures of the pages, in each sync and as they change on any device, until the returned function is called. */
  readonly onPicture = (listener: (event: PictureEvent) => void): (() => void) => {
    this.#pictureListeners.add(listener);
    return () => this.#pictureListeners.delete(listener);
  };

  /** Whether your Sylo sends the stills of browser tasks on this connection (rule 868): open, and of minor 90 or more. */
  get takesThumbs(): boolean {
    return this.#session.takesThumbs;
  }

  /**
   * Says whether this device shows a screen with task stills and the app is in front (rule 868). The session keeps it and asks again after each
   * connection's welcome; nothing is sent to a server below minor 90.
   */
  watchThumbs(on: boolean): void {
    this.#run(() => this.#session.watchThumbs(on));
  }

  /** Whether the connection is open and the server counts it as hidden when told so (rule 1018): what the app keeps it through a trip to the background for. */
  get takesVisibility(): boolean {
    return this.#session.takesVisibility;
  }

  /** Whether the connection is open (its `welcome` read). */
  get isOpen(): boolean {
    return this.#session.isOpen;
  }

  /** Whether a message of the person's waits for your Sylo's ack: the connection is kept through a trip to the background for it (./follow-presence.ts). */
  get hasUnconfirmed(): boolean {
    return this.#session.pending.length > 0;
  }

  /**
   * Says whether the app is out of sight (rule 1018): the connection is kept for a short trip to the background, and the server counts it as nobody looking.
   * The session keeps it and says it again after each connection's welcome; nothing is sent to a server below minor 189.
   */
  setHidden(hidden: boolean): void {
    this.#run(() => this.#session.setHidden(hidden));
  }

  /** The app came to the front, or left it: this device may then release the `peers` secret once to open what waits (people spec, rule 67). */
  setInFront(inFront: boolean): void {
    this.#inFront = inFront;
    this.#device?.peers?.front(inFront);
    if (inFront) {
      this.answerPeers();
    }
  }

  /** Offers the device again what your Sylo waits for the `peers` secret for: something the person did just now may allow a release it put off. */
  answerPeers(): void {
    this.#run(() => this.#session.answerPeers());
  }

  /** The person wrote a message or tapped a card's button on this device: the newest is good for one release that sends (people spec, rule 67). */
  #acted(): void {
    if (this.#device === undefined) {
      this.#hasActed = true;
      return;
    }
    this.#device.peers?.acted();
    this.answerPeers();
  }

  /** A request for the `peers` secret the device puts off is tried once more when its wait is over: one timer for each reason, and none that repeats. */
  #peersAsked(reason: PeersReason, asked: ReturnType<NonNullable<SessionSigner["subIntent"]>>): typeof asked {
    const settled = (frame: SessionFrame | undefined): SessionFrame | undefined => {
      clearTimeout(this.#peersTimers.get(reason));
      this.#peersTimers.delete(reason);
      const at = frame === undefined ? this.#device?.peers?.dueAt(reason) : undefined;
      if (at !== undefined) {
        this.#peersTimers.set(
          reason,
          setTimeout(() => this.answerPeers(), Math.max(0, at - this.#now())),
        );
      }
      return frame;
    };
    return asked instanceof Promise ? asked.then(settled) : settled(asked);
  }

  /** Hears each still of a browser task as it comes, sealed (rule 869), until the returned function is called. */
  readonly onThumb = (listener: (event: ThumbEvent) => void): (() => void) => {
    this.#thumbListeners.add(listener);
    return () => this.#thumbListeners.delete(listener);
  };

  /** Whether your Sylo answers a page still on this connection (rule 890): open, and of minor 95 or more. */
  get takesStills(): boolean {
    return this.#session.takesStills;
  }

  /**
   * Asks for the best page still your Sylo holds for a browser task (rule 890), at near full size when it took one at the task's end. Answered by a
   * `still` or a `still_none` event naming the run; nothing is sent below minor 95.
   */
  getStill(runId: string): void {
    this.#run(() => this.#session.getStill(runId));
  }

  /** Hears each page still a `getStill` asked for, sealed (rule 891), or that your Sylo holds none (rule 892), until the returned function is called. */
  readonly onStill = (listener: (event: StillEvent | StillNoneEvent) => void): (() => void) => {
    this.#stillListeners.add(listener);
    return () => this.#stillListeners.delete(listener);
  };

  /** Whether your Sylo can say the person's Sparks on this connection (rule 581): open, and of minor 44 or more. */
  get takesSparks(): boolean {
    return this.#session.takesSparks;
  }

  /**
   * Asks for the person's week of Sparks (rule 576), as the request `requestId`: answered by a `sparks` on `onSparks`, at once when it can't be asked.
   * With `breakdown` the answer also tells the week by category (rule 932) where your Sylo can, and tells none where it can't.
   */
  askSparks(requestId: string, breakdown = false): void {
    this.#run(() => this.#session.askSparks(requestId, breakdown));
  }

  /** Whether your Sylo can say the week's Sparks by category on this connection (rule 932): open, and of minor 106 or more. */
  get takesSparksBreakdown(): boolean {
    return this.#session.takesSparksBreakdown;
  }

  /** Hears the answers to this device's `askSparks`, until the returned function is called. */
  readonly onSparks = (listener: (event: SparksEvent) => void): (() => void) => {
    this.#sparksListeners.add(listener);
    return () => this.#sparksListeners.delete(listener);
  };

  /** Hears the answers to this device's `askSearch`, until the returned function is called. */
  readonly onSearch = (listener: (event: SearchEvent) => void): (() => void) => {
    this.#searchListeners.add(listener);
    return () => this.#searchListeners.delete(listener);
  };

  /** Hears the answers to this device's `askMessagesAround`, until the returned function is called. */
  readonly onAround = (listener: (event: AroundEvent) => void): (() => void) => {
    this.#aroundListeners.add(listener);
    return () => this.#aroundListeners.delete(listener);
  };

  /** Whether your Sylo takes the person's Mepedia pages on this connection (client protocol, rules 186 to 195): open, and of the minor that brought them. */
  get takesPages(): boolean {
    return this.#session.takesPages;
  }

  /**
   * The person's pages as the session holds them now: where the list stands, the marker of the store they belong to, the pages paged in
   * (who and what each is, never its article), and the edits and removals not yet answered. Read it again after each `pages` event of
   * `onPages`; the snapshot holds nothing of it.
   */
  get pages(): PagesView {
    const view = this.#session.pages;
    return { ...view, pages: [...view.pages] };
  }

  /** A screen shows the pages: they are listed now, and again whenever your Sylo says the ones held are stale (rule 188). */
  listPages(): void {
    this.#run(() => this.#session.listPages());
  }

  /** Asks for the pages after the last one held, when more are left and nothing is on its way. */
  morePages(): void {
    this.#run(() => this.#session.morePages());
  }

  /** No screen shows the pages any more: the ones held are let go. Ops on their way stay. */
  forgetPages(): void {
    this.#run(() => this.#session.forgetPages());
  }

  /**
   * Reads one page whole, by its id or its address, as the request `requestId`, a random id the caller makes (rule 189): its answer comes
   * to `onPages` as a `page_article`, at once when it can't be asked. The article is the store's, and nothing derived: whoever draws it
   * derives the rest with `@sylo/mepedia`.
   */
  getPage(requestId: string, which: PageWhich): void {
    this.#run(() => this.#session.getPage(requestId, which));
  }

  /**
   * Writes the person's own article for a page, whole, as the op `opId` (rule 191): a page by its id from the version the screen drew it
   * at, or a subject's page, or theirs, not made yet. `store` is the marker the page was read under (`pages.store`, or a read's), kept
   * with what was drawn. Answered by a `page_result` on `onPages`; a `page_shown` comes first when the page changed meanwhile. False when
   * the session would send nothing for it, as an article past the store's ceiling or an id in use.
   */
  editPage(opId: string, store: string, target: PageEditTarget, article: string): boolean {
    return this.#noteOp(() => this.#session.editPage(opId, store, target, article));
  }

  /** Removes a page's article at the version the screen drew it at (rule 192); the notes it cites stay. Answered as `editPage` is. */
  removePage(opId: string, store: string, page: string, version: number): boolean {
    return this.#noteOp(() => this.#session.removePage(opId, store, page, version));
  }

  /** Hears what your Sylo says of the person's pages, before the snapshot that follows, until the returned function is called. */
  readonly onPages = (listener: (event: PageEvent) => void): (() => void) => {
    this.#pageListeners.add(listener);
    return () => this.#pageListeners.delete(listener);
  };

  /**
   * Hears the receipts a sync tells again (rules 860 to 866), before the snapshot that follows, until the returned function is called. Each holder
   * takes its own kind and skips the rest, so a kind this build does not know passes by.
   */
  readonly onReceipts = (listener: (event: ReceiptEvent) => void): (() => void) => {
    this.#receiptListeners.add(listener);
    return () => this.#receiptListeners.delete(listener);
  };

  /** Whether your Sylo takes the person's feed on this connection (client protocol, rules 326 to 336): open, and of the minor that brought it. */
  get takesFeed(): boolean {
    return this.#session.takesFeed;
  }

  /** Whether your Sylo keeps the feed's order and pictures on this connection (rules 481 to 485): a post can be moved and a picture asked for. */
  get takesFeedVisuals(): boolean {
    return this.#session.takesFeedVisuals;
  }

  /** Whether your Sylo takes a thumbs up or down on a post (rule 964): the post's thumbs show only then. */
  get takesFeedRate(): boolean {
    return this.#session.takesFeedRate;
  }

  /**
   * The person's feed as the session holds it now: where the list stands, the posts paged in, the brief, whether an update is going, and
   * the ops not yet answered. Read it again after each `feed` event of `onFeed`; the snapshot holds nothing of it.
   */
  get feed(): FeedView {
    const view = this.#session.feed;
    return { ...view, posts: [...view.posts] };
  }

  /** A screen shows the feed: it is listed now, and again whenever your Sylo says the posts held are stale (rule 328). */
  listFeed(): void {
    this.#run(() => this.#session.listFeed());
  }

  /** Asks for the posts after the last one held, when more are left and nothing is on its way. */
  moreFeed(): void {
    this.#run(() => this.#session.moreFeed());
  }

  /** No screen shows the feed any more: the posts held are let go. Ops on their way stay. */
  forgetFeed(): void {
    this.#run(() => this.#session.forgetFeed());
  }

  /** Asks for an update as the app opens or the person pulls to refresh, as the op `opId` (rule 331). Answered by a `feed_result` on `onFeed`. */
  refreshFeed(opId: string, trigger: "open" | "pull"): void {
    this.#run(() => this.#session.refreshFeed(opId, trigger));
  }

  /** Sets what the feed covers to the person's own words, as the op `opId` (rule 331). Answered as `refreshFeed` is. */
  setFeedBrief(opId: string, text: string): void {
    this.#run(() => this.#session.setFeedBrief(opId, text));
  }

  /** Deletes a post, as the op `opId` (rule 332). Answered as `refreshFeed` is. */
  deleteFeedPost(opId: string, post: string): void {
    this.#run(() => this.#session.deleteFeedPost(opId, post));
  }

  /** Puts a deleted post back within its 30 days, as the op `opId` (rule 332). Answered as `refreshFeed` is. */
  restoreFeedPost(opId: string, post: string): void {
    this.#run(() => this.#session.restoreFeedPost(opId, post));
  }

  /** A thumbs up or down on a post, or neither again, as the op `opId` (rule 964); a thumbs down deletes it. Answered as `refreshFeed` is. */
  rateFeedPost(opId: string, post: string, rating: "up" | "down" | "none"): void {
    this.#run(() => this.#session.rateFeedPost(opId, post, rating));
  }

  /** Moves a post one place towards the newest or the oldest, or to the top, as the op `opId` (rule 482). Answered as `refreshFeed` is; sent once. */
  moveFeedPost(opId: string, post: string, how: "up" | "down" | "top"): void {
    this.#run(() => this.#session.moveFeedPost(opId, post, how));
  }

  /**
   * Asks for the pictures the posts held name, at most eight ids at once (rule 484). Each is answered by a `feed_media` event on `onFeed`:
   * its bytes, or `gone`, `busy` or `unavailable`.
   */
  requestFeedMedia(ids: readonly string[]): void {
    this.#run(() => this.#session.requestFeedMedia(ids));
  }

  /** Hears what your Sylo says of the person's feed, before the snapshot that follows, until the returned function is called. */
  readonly onFeed = (listener: (event: FeedEvent) => void): (() => void) => {
    this.#feedListeners.add(listener);
    return () => this.#feedListeners.delete(listener);
  };

  /** The most pictures and files one message holds over this connection: 8 where its welcome named `attach_eight`, else 6 (capability `attach_eight`). */
  get attachLimit(): number {
    return attachMax(this.#session.speech);
  }

  /** The most one Remote send holds over this connection: 8 where its welcome named `attach_eight`, else 4. */
  get remoteAttachLimit(): number {
    return attachMax(this.#session.speech, true);
  }

  /** Whether your Sylo takes attachments on this connection (client protocol, rules 546 to 575): open, and of the minor that brought them. */
  get takesAttachments(): boolean {
    return this.#session.takesAttachments;
  }

  /** Sends one part of an attachment; the next goes once an `attach_result` on `onAttachments` says this one was taken (rule 549). */
  putAttachment(part: AttachPart): void {
    this.#run(() => this.#session.putAttachment(part));
  }

  /** Asks for the pictures or the words attachments name, at most eight ids at once (rule 556). Each is answered by an `attach_body` on `onAttachments`. */
  requestAttachments(ids: readonly string[], view: AttachView): void {
    this.#run(() => this.#session.requestAttachments(ids, view));
  }

  /** Sends `text`, which may be empty, with the attachments `ids` name, each already kept by your Sylo (rule 548), in a side thread or the main one. */
  sendAttached(text: string, ids: readonly string[], where: Where = {}): void {
    this.#run(() => this.#session.sendAttached(text, ids, where));
    this.#acted();
  }

  /** Hears what your Sylo says of the person's attachments, before the snapshot that follows, until the returned function is called. */
  readonly onAttachments = (listener: (event: AttachEvent) => void): (() => void) => {
    this.#attachListeners.add(listener);
    return () => this.#attachListeners.delete(listener);
  };

  /** Whether your Sylo takes the person's ideas on this connection (client protocol, rules 493 to 503): open, and of the minor that brought them. */
  get takesIdeas(): boolean {
    return this.#session.takesIdeas;
  }

  /**
   * The person's ideas as the session holds them now: where the list stands, the ideas on offer, whether a round is going and when the next may
   * begin, and the ops not yet answered. Read it again after each `ideas` event of `onIdeas`; the snapshot holds nothing of it.
   */
  get ideas(): IdeasView {
    const view = this.#session.ideas;
    return { ...view, ideas: [...view.ideas] };
  }

  /** A screen shows the ideas: they are listed now, which also asks your Sylo for a round when one is due (rule 496). */
  listIdeas(): void {
    this.#run(() => this.#session.listIdeas());
  }

  /** No screen shows the ideas any more: the list held is let go. Ops on their way stay. */
  forgetIdeas(): void {
    this.#run(() => this.#session.forgetIdeas());
  }

  /** Puts an idea in a state, as the op `opId` (rule 499). Answered by an `idea_result` on `onIdeas`. */
  setIdeaState(opId: string, idea: string, state: "open" | "chatted" | "dismissed"): void {
    this.#run(() => this.#session.setIdeaState(opId, idea, state));
  }

  /** Gives an idea a thumb, or takes it back with `none`, as the op `opId` (rule 499). Answered as `setIdeaState` is. */
  rateIdea(opId: string, idea: string, rating: "up" | "down" | "none"): void {
    this.#run(() => this.#session.rateIdea(opId, idea, rating));
  }

  /** Whether your Sylo takes voice messages on this connection (rule 521): open, and of the minor that brought them. */
  get takesVoice(): boolean {
    return this.#session.takesVoice;
  }

  /**
   * Sends a take as a message of the person's, in a side thread or the main one: kept, and sent again after each sync, until your Sylo
   * acknowledges it or refuses it (`onVoice`). The id it will be acknowledged under, or undefined when the take can't go (`voice_not_sent`).
   */
  sendVoice(take: VoiceTake, where: Where = {}): string | undefined {
    const sent = this.#session.sendVoice(take, where);
    this.#pendingBefore = this.#session.pending;
    this.#connection.apply(sent.step);
    this.#acted();
    return sent.clientMessageId;
  }

  /** Whether your Sylo writes a take down without sending it on this connection (rule 789): open, and of the minor that brought it. */
  get transcribesVoice(): boolean {
    return this.#session.transcribesVoice;
  }

  /**
   * Has your Sylo write a take down and send the words back, as no message (rule 789): `onVoice` hears `voice_text` under the id this returns, or
   * `voice_refused` with why not. Undefined when the take can't go (`voice_not_sent`).
   */
  draftVoice(take: VoiceTake, where: Where = {}): string | undefined {
    const drafted = this.#session.draftVoice(take, where);
    this.#connection.apply(drafted.step);
    return drafted.clientMessageId;
  }

  /** The person let a drafted take go: it is not waited for or sent again. */
  dropVoiceDraft(clientMessageId: string): void {
    this.#session.dropVoiceDraft(clientMessageId);
  }

  /** Asks for the clip of a voice message to play it: the request's id, whose answer comes to `onVoice`, or undefined when it can't be asked. */
  getVoice(clip: string): string | undefined {
    const asked = this.#session.getVoice(clip);
    this.#connection.apply(asked.step);
    return asked.requestId;
  }

  /** Hears what your Sylo says of voice messages, before the snapshot that follows, until the returned function is called. */
  readonly onVoice = (listener: (event: VoiceEvent) => void): (() => void) => {
    this.#voiceListeners.add(listener);
    return () => this.#voiceListeners.delete(listener);
  };

  /** The person's custom words as your Sylo last told them (rule 540): none before it has told a profile. */
  get words(): readonly CustomWord[] {
    return this.#session.words;
  }

  /**
   * Keeps the person's custom words, whole (rule 538): sent now on a connection that carries them and again after a sync that doesn't show
   * them, until your Sylo's profile does. Whether the session took them; one it wouldn't keep says nothing here.
   */
  setWords(words: readonly CustomWord[]): boolean {
    return this.#noteOp(() => this.#session.setWords(words));
  }

  /** Your Sylo's personality as it last told it (rule 616): the text in effect, the default, and whether it is the person's own. None before it has told one. */
  get personality(): { readonly text: string; readonly default: string; readonly edited: boolean } | undefined {
    return this.#session.personality;
  }

  /**
   * Keeps the person's personality for your Sylo (rule 615), or with `null` returns it to the default: sent now on a connection that carries it and
   * again after a sync that doesn't show it, until your Sylo's profile does. Whether the session took it; a text it wouldn't keep says nothing here.
   */
  setPersonality(personality: string | null): boolean {
    return this.#noteOp(() => this.#session.setPersonality(personality));
  }

  /** Hears what your Sylo says of the person's ideas, before the snapshot that follows, until the returned function is called. */
  readonly onIdeas = (listener: (event: IdeasEvent) => void): (() => void) => {
    this.#ideasListeners.add(listener);
    return () => this.#ideasListeners.delete(listener);
  };

  /** Whether your Sylo takes the person's setting for what it keeps on this connection (client protocol, rules 155 to 165): open, and of the minor that brought it. */
  get takesKeeping(): boolean {
    return this.#session.takesKeeping;
  }

  /**
   * The person's setting for what their Sylo keeps, as the session holds it now: whether one was read on this connection (and if not,
   * why), the setting and the version a change of it names, and the changes this device sent that your Sylo hasn't answered. Read it
   * again after each `keeping` event of `onKeeping`; the snapshot holds nothing of it, and nothing of it is kept here.
   */
  get keeping(): KeepingView {
    return this.#session.keeping;
  }

  /**
   * Sets the person's setting to `setting`, the whole of it, as the change `opId`, a random id the caller makes (rule 158): its answer
   * comes to `onKeeping` as a `keeping_result`.
   *
   * `version` is the one the screen drew the setting at (`keeping.version` as it was read then), kept with what was drawn since: never
   * `keeping.version` read afresh when the person presses. Your Sylo carries the change out only from the version it keeps, so a change
   * made from a setting that has moved on is refused, `changed`, and the setting as it is comes first.
   *
   * `store` is the marker the setting was drawn under (`keeping.store` as it was read then), kept with the version the same way (rule
   * 170). A version counts in one store: a change drawn under a marker the session no longer holds is sent nowhere, and its result is
   * refused, `stale`. A Sylo of the minor before marks none, and the change goes by its version alone.
   *
   * False when the session would send nothing for it, as a topic your Sylo would refuse or the id can't go in a frame: nothing was
   * sent, no result will come, and the chat's own notice says nothing of it.
   */
  setKeeping(opId: string, setting: KeepingSetting, version: number, store?: string): boolean {
    return this.#noteOp(() => this.#session.setKeeping(opId, setting, version, store));
  }

  /** Hears what your Sylo says of the person's setting, before the snapshot that follows, until the returned function is called. */
  readonly onKeeping = (listener: (event: KeepingEvent) => void): (() => void) => {
    this.#keepingListeners.add(listener);
    return () => this.#keepingListeners.delete(listener);
  };

  /** Whether your Sylo takes a rebuild of the person's pages on this connection (client protocol, rule 969): a full device's, open, minor 118 or more. */
  get takesRebuild(): boolean {
    return this.#session.takesRebuild;
  }

  /** Whether your Sylo tells how a rebuild stands on this connection (client protocol, rule 969): minor 203 or more. */
  get takesRebuildProgress(): boolean {
    return this.#session.takesRebuildProgress;
  }

  /** Asks only how the rebuild stands, naming the operation `opId` (rule 969): its answer comes to `onRebuild` with the counts. */
  checkRebuild(opId: string): void {
    this.#run(() => this.#session.checkRebuild(opId));
  }

  /** Asks your Sylo to write the person's Mepedia pages again, naming the operation `opId` (rule 969): its answer comes to `onRebuild`. */
  rebuildPages(opId: string): void {
    this.#run(() => this.#session.rebuildPages(opId));
  }

  /** Hears the answer to a rebuild, until the returned function is called. */
  readonly onRebuild = (listener: (event: RebuildEvent) => void): (() => void) => {
    this.#rebuildListeners.add(listener);
    return () => this.#rebuildListeners.delete(listener);
  };

  /** Whether your Sylo takes an answer to a card of the nightly tidy on this connection (client protocol, rule 1020): a full device's, open, minor 204 or more. */
  get takesDreams(): boolean {
    return this.#session.takesDreams;
  }

  /** Keeps (`kept` true) or drops the card `proposal`, naming the operation `opId` (rule 1020): the result comes to `onDream`. */
  answerDream(opId: string, proposal: string, kept: boolean): void {
    this.#run(() => this.#session.answerDream(opId, proposal, kept));
  }

  /** Hears what became of an answer to a card, until the returned function is called. */
  readonly onDream = (listener: (event: DreamEvent) => void): (() => void) => {
    this.#dreamListeners.add(listener);
    return () => this.#dreamListeners.delete(listener);
  };

  /** Whether your Sylo takes the person's autonomy level on this connection (client protocol, rules 222 to 233): open, and of the minor that brought it. */
  get takesAutonomy(): boolean {
    return this.#session.takesAutonomy;
  }

  /**
   * The person's autonomy level, as the session holds it now: whether one was read on this connection (and if not, why), the level chosen
   * and the level your Sylo acts at (they differ for transcendence until its envelope exists: a screen says so), the version and marker a
   * change names, and the changes this device sent that your Sylo hasn't answered. Read it again after each `autonomy` event of
   * `onAutonomy`; the snapshot holds nothing of it.
   */
  get autonomy(): AutonomyView {
    return this.#session.autonomy;
  }

  /**
   * Sets the person's autonomy level as the change `opId`, a random id the caller makes (rule 225): its answer comes to `onAutonomy` as an
   * `autonomy_result`. `version` and `store` are the ones the screen drew the level at (`autonomy.version` and `autonomy.store` as they
   * were read then), never read afresh when the person presses. False when nothing was sent.
   */
  setAutonomy(opId: string, level: AutonomyLevel, version: number, store: string): boolean {
    return this.#noteOp(() => this.#session.setAutonomy(opId, level, version, store));
  }

  /**
   * The open confirm cards, by card id (rules 228 to 231): each as it opened, the only frame a screen writes a card's words from. A card in
   * `changedConfirmCards` came again changed while open: a screen shows only that it changed, and offers no yes.
   */
  get confirmCards(): ReadonlyMap<string, ConfirmCardFrame> {
    return this.#session.confirmCards;
  }

  get changedConfirmCards(): ReadonlySet<string> {
    return this.#session.changedConfirmCards;
  }

  /**
   * The person's yes or no to confirm card `cardId` (rule 229). A confirm card signs nothing: no key is asked. False when nothing was sent,
   * as for a card the session doesn't hold, or a yes under a card that changed.
   */
  confirm(cardId: string, yes: boolean): boolean {
    return this.#noteOp(() => this.#session.confirm(cardId, yes));
  }

  /** Whether your Sylo keeps the person's sticker book on this connection (client protocol, rules 238 to 249): open, and of the minor that brought it. */
  get takesStickers(): boolean {
    return this.#session.takesStickers;
  }

  /**
   * The person's sticker book as their Sylo last said it on this connection (rule 242), or undefined before one came, after the connection
   * closed, and while the book can't be read. Read it again after each `stickers` event of `onStickers`; the snapshot holds nothing of it.
   */
  get stickers(): StickersFrame | undefined {
    return this.#session.stickers;
  }

  /**
   * Says the stickers `ids` were celebrated on this device, and with `introduced` that the person met the book (rule 243), as the op `opId`:
   * its answer comes to `onStickers` as a `sticker_result`, at once when it can't be sent. False when nothing was sent (malformed ids).
   */
  markStickersSeen(opId: string, ids: readonly string[], introduced?: true): boolean {
    return this.#noteOp(() => this.#session.markStickersSeen(opId, ids, introduced));
  }

  /** Claims the sticker `id`, one only a device witnesses (rule 244), as the op `opId`: its answer comes to `onStickers` as a `sticker_result`. */
  claimSticker(opId: string, id: string): boolean {
    return this.#noteOp(() => this.#session.claimSticker(opId, id));
  }

  /** Whether your Sylo keeps the guided start on this connection (client protocol, rules 284 to 296): open, and of the minor that brought it. */
  get takesOnboarding(): boolean {
    return this.#session.takesOnboarding;
  }

  /**
   * Where the guided start stands as your Sylo last said it on this connection (rule 285), or undefined before one came, after the connection
   * closed, and for a person who was never offered it. Read it again after each `onboarding` event of `onOnboarding`; the snapshot holds nothing of it.
   */
  get onboarding(): OnboardingFrame | undefined {
    return this.#session.onboarding;
  }

  /**
   * Skips a step of the guided start as the op `opId` (rule 290): its answer comes to `onOnboarding` as an `onboarding_answer`, at once when it
   * can't be sent. False when nothing was sent (a malformed id).
   */
  skipOnboarding(opId: string, step: OnboardingStep): boolean {
    return this.#noteOp(() => this.#session.skipOnboarding(opId, step));
  }

  /** Hears what your Sylo says of the guided start, before the snapshot that follows. */
  readonly onOnboarding = (listener: (event: OnboardingEvent) => void): (() => void) => {
    this.#onboardingListeners.add(listener);
    return () => this.#onboardingListeners.delete(listener);
  };

  /** Whether your Sylo writes documents on this connection (client protocol, rules 427 to 446): open, and of the minor that brought them. */
  get takesDocuments(): boolean {
    return this.#session.takesArtifacts;
  }

  /** Asks for a page of the library, newest change first, after `cursor` (rule 434). Answered by an `artifacts_page` on `onDocuments`, at once as offline or unsupported when it can't be. */
  listDocuments(requestId: string, cursor?: string): void {
    this.#run(() => this.#session.listArtifacts(requestId, cursor));
  }

  /** Asks for a document's body, `have` being the version already held (rule 436). Answered by an `artifact_body` on `onDocuments`. */
  readDocument(requestId: string, id: string, have?: number): void {
    this.#run(() => this.#session.readArtifact(requestId, id, have));
  }

  /** Deletes a document for good, as the op `opId` (rule 439). Answered by an `artifact_result` on `onDocuments`, then the document is gone everywhere. */
  deleteDocument(opId: string, id: string): void {
    this.#run(() => this.#session.deleteArtifact(opId, id));
  }

  /** Keeps a document in the Library, or lets it be released with the rest (rule 440), as the op `opId`. Answered by an `artifact_result` on `onDocuments`. */
  keepDocument(opId: string, id: string, kept: boolean): void {
    this.#run(() => this.#session.keepArtifact(opId, id, kept));
  }

  /** Hears what your Sylo says to this device's asks about documents, before the snapshot that follows, until the returned function is called. */
  readonly onDocuments = (listener: (event: DocumentsEvent) => void): (() => void) => {
    this.#documentListeners.add(listener);
    return () => this.#documentListeners.delete(listener);
  };

  /** Whether your Sylo keeps the person's Files on this connection (client protocol, rules 767 to 780): open, and of the minor that brought them. */
  get takesFiles(): boolean {
    return this.#session.takesFiles;
  }

  /** Asks for a page of the person's Files, newest first, after `cursor` (rule 775). Answered by a `files_page` on `onFiles`, at once as offline or unsupported when it can't be. */
  listFiles(requestId: string, cursor?: string, folder?: string): void {
    this.#run(() => this.#session.listFiles(requestId, cursor, folder));
  }

  /** Asks for the person's storage (rule 780). Answered by a `usage` on `onFiles`. */
  askUsage(requestId: string): void {
    this.#run(() => this.#session.askUsage(requestId));
  }

  /** Asks for one file's bytes (rule 777). Answered by a `file_body` on `onFiles` holding all of them. */
  readFile(requestId: string, id: string, pieces?: { readonly from: number; readonly count: number }): void {
    this.#run(() => this.#session.readFile(requestId, id, pieces));
  }

  /** Deletes a file for good, as the op `opId` (rule 778). Answered by a `files_result` on `onFiles`, then `file_gone` for every connection. */
  deleteFile(opId: string, id: string): void {
    this.#run(() => this.#session.deleteFile(opId, id));
  }

  /** Whether your Sylo keeps, clears and copies an app's files for this device (change `app_folders`). */
  get takesAppFolders(): boolean {
    return this.#session.takesAppFolders;
  }

  /** Moves an app's own files into the person's Files, as the op `opId`. Answered by a `files_result` on `onFiles`. */
  keepAppFiles(opId: string, appId: string): void {
    this.#run(() => this.#session.keepAppFiles(opId, appId));
  }

  /** Deletes an app's files and saved items, leaving it installed, as the op `opId`. Answered by a `files_result` on `onFiles`. */
  clearAppData(opId: string, appId: string): void {
    this.#run(() => this.#session.clearAppData(opId, appId));
  }

  /** Saves a copy of one file of an app's folder as the person's own, as the op `opId`. Answered by a `files_result` on `onFiles`. */
  copyFile(opId: string, id: string): void {
    this.#run(() => this.#session.copyFile(opId, id));
  }

  /** Whether your Sylo takes the Drive's folder frames on this connection (capability `drive_folders`). */
  get takesDriveFolders(): boolean {
    return this.#session.takesDriveFolders;
  }

  /** Whether your Sylo takes files past 10 MiB, uploads paced by `file_put_ack` and reads by piece (capability `drive_big_files`). */
  get takesBigFiles(): boolean {
    return this.#session.takesBigFiles;
  }

  /** Whether your Sylo takes an upload from this device (capability `drive_folders`). */
  get takesDriveUpload(): boolean {
    return this.#session.takesDriveUpload;
  }

  /** Makes a folder as the op `opId`. Answered by a `files_result` on `onFiles` carrying the folder's `id` and `name`. */
  makeFolder(opId: string, name: string, parent?: string): void {
    this.#run(() => this.#session.makeFolder(opId, name, parent));
  }

  /** Moves files and folders into a folder (the top when `to` is left out), as the op `opId`. Answered by a `files_result` on `onFiles`. */
  moveItems(opId: string, items: readonly string[], to?: string, lock?: Parameters<ChatSession["moveItems"]>[3]): void {
    this.#run(() => this.#session.moveItems(opId, items, to, lock));
  }

  /** Renames a file or a folder as the op `opId`. Answered by a `files_result` on `onFiles` with the name used. */
  renameItem(opId: string, id: string, name: string): void {
    this.#run(() => this.#session.renameItem(opId, id, name));
  }

  /** Deletes files and folders for good, as the op `opId`. Answered by a `files_result` on `onFiles`. */
  deleteItems(opId: string, items: readonly string[]): void {
    this.#run(() => this.#session.deleteItems(opId, items));
  }

  /** Moves files and folders to Trash as the op `opId` (capability `drive_trash`), and documents with `docs` (`doc_trash`). Answered by a `files_result` on `onFiles`. */
  trashItems(opId: string, items: readonly string[], docs?: readonly string[]): void {
    this.#run(() => this.#session.trashItems(opId, items, docs));
  }

  /** Puts trash roots back as the op `opId`, documents with `docs`. Answered by a `files_result` on `onFiles` with the name used when it is one item. */
  restoreItems(opId: string, items: readonly string[], docs?: readonly string[]): void {
    this.#run(() => this.#session.restoreItems(opId, items, docs));
  }

  /** Deletes every trash root for good (Locked's with `locked`) as the op `opId`. Answered by a `files_result` on `onFiles`. */
  emptyTrash(opId: string, locked?: true): void {
    this.#run(() => this.#session.emptyTrash(opId, locked));
  }

  /** Whether your Sylo takes the Trash frames on this connection (capability `drive_trash`). */
  get takesDriveTrash(): boolean {
    return this.#session.takesDriveTrash;
  }

  /** Whether documents and pictures go to Trash too on this connection (capability `doc_trash`): a delete of one is then a move to Trash, and Trash lists them. */
  get takesDocTrash(): boolean {
    return this.#session.takesDocTrash;
  }

  /** Sends one part of a file to add, as the op `opId`; part 1 carries `first`. One `files_result` on `onFiles` answers the whole file. */
  putFile(
    opId: string,
    part: number,
    parts: number,
    data: string,
    first?: Parameters<ChatSession["putFile"]>[4],
    last?: Parameters<ChatSession["putFile"]>[5],
  ): void {
    this.#run(() => this.#session.putFile(opId, part, parts, data, first, last));
  }

  /** The activation key object (base64url) of the connection's Durable Object, which a Locked opening's statement names; undefined before the `welcome`. */
  get activationKey(): string | undefined {
    return this.#session.activationKey;
  }

  /** Whether this device may use Locked on this connection (capability `drive_locked`): a full device's alone. */
  get takesLocked(): boolean {
    return this.#session.takesLocked;
  }

  /** Whether the password's frames are taken too (capability `drive_locked`). */
  get takesLockedPassword(): boolean {
    return this.#session.takesLockedPassword;
  }

  /** Whether Locked's writes can go: a full device's connection, or a browser's with its key page attached as the relay. */
  get takesLockedWrites(): boolean {
    return this.#session.takesLockedWrites;
  }

  /** Attaches (or detaches) a browser's key page as the road for the Locked writes that carry its passkey's statement (features/web-device/locked-relay). */
  attachLockedRelay(send: ((wire: string) => void) | undefined): void {
    this.#session.attachLockedRelay(send);
  }

  /** An answer the key page's connection heard for a relayed frame, handed in as wire text (only a `files_result` is taken). */
  relayed(wire: string): void {
    this.#run(() => this.#session.relayed(wire));
  }

  /** The key page could not take a relayed frame: its op is told refused. */
  relayRefused(opId: string, code: string): void {
    this.#run(() => this.#session.relayRefused(opId, code));
  }

  /**
   * The Locked frames, each one call of the session: reads answer on `onFiles` with a `locked_page` or `lock_pw_result` of their request id, ops with a `files_result` of their
   * `opId`. The sealed members pass through as the device made them; nothing here opens or keeps one.
   */
  readonly locked = {
    list: (requestId: string, after?: string): void => this.#run(() => this.#session.lockedList(requestId, after)),
    setUp: (opId: string, lock: string, kid: string, lp: string): void => this.#run(() => this.#session.lockSetUp(opId, lock, kid, lp)),
    deleteAll: (opId: string): void => this.#run(() => this.#session.lockDelete(opId)),
    update: (opId: string, id: string, sealed: string): void => this.#run(() => this.#session.lockedUpdate(opId, id, sealed)),
    make: (opId: string, made: Parameters<ChatSession["lockedMake"]>[1]): void => this.#run(() => this.#session.lockedMake(opId, made)),
    open: (request: string, statement: string, releases: readonly { item: string; sealed: string }[]): void =>
      this.#run(() => this.#session.lockOpen(request, statement, releases)),
    decline: (request: string): void => this.#run(() => this.#session.lockOpenDeclined(request)),
    passwordOpen: (requestId: string, generation: number, request: string): void =>
      this.#run(() => this.#session.lockPasswordOpen(requestId, generation, request)),
    passwordState: (requestId: string): void => this.#run(() => this.#session.lockPasswordState(requestId)),
    passwordSet: (requestId: string, generation: number, statement: string, request: string): void =>
      this.#run(() => this.#session.lockPasswordSet(requestId, generation, statement, request)),
    passwordKeep: (opId: string, record: { generation: number; salt: string; wrap: string }): void =>
      this.#run(() => this.#session.lockPasswordKeep(opId, record)),
    passwordRemove: (opId: string, generation: number, statement: string): void =>
      this.#run(() => this.#session.lockPasswordRemove(opId, generation, statement)),
    abandon: (requestId: string): void => this.#session.abandonLocked(requestId),
  };

  /** The asker of a Files read or delete gave up: what came of it so far is let go and a later answer is dropped (no frame goes). */
  abandonFiles(requestId: string): void {
    this.#session.abandonFiles(requestId);
  }

  /** Hears what your Sylo says of the person's Files until the returned function is called. */
  readonly onFiles = (listener: (event: FilesEvent) => void): (() => void) => {
    this.#fileListeners.add(listener);
    return () => this.#fileListeners.delete(listener);
  };

  /** Whether your Sylo keeps the person's Music on this connection (capability `music`). */
  get takesMusic(): boolean {
    return this.#session.takesMusic;
  }

  /** Sends one of the Music frames. Answered by `music` events on `onMusic`; nothing goes where the connection does not take them. */
  sendMusic(frame: MusicClientFrame): void {
    this.#run(() => this.#session.sendMusic(frame));
  }

  /** Hears the Music frames your Sylo sends (the library's pages and changes, a making song's progress, a refusal) until the returned function is called. */
  readonly onMusic = (listener: (event: MusicEvent) => void): (() => void) => {
    this.#musicListeners.add(listener);
    return () => this.#musicListeners.delete(listener);
  };

  /** Hears what your Sylo says of the person's sticker book, before the snapshot that follows. */
  readonly onStickers = (listener: (event: StickersEvent) => void): (() => void) => {
    this.#stickerListeners.add(listener);
    return () => this.#stickerListeners.delete(listener);
  };

  /** Whether your Sylo keeps the person's to-do list on this connection (client protocol, rules 347 to 358): open, and of the minor that brought it. */
  get takesTodos(): boolean {
    return this.#session.takesTodos;
  }

  /**
   * The person's to-do list as their Sylo last said it on this connection (rule 350), or undefined before one came, after the connection
   * closed, and while the list can't be read. Read it again after each `todos` event of `onTodos`; the snapshot holds nothing of it.
   */
  get todos(): TodosFrame | undefined {
    return this.#session.todos;
  }

  /** Sets the to-do `id` done or not, as the op `opId` (rule 352): its answer comes to `onTodos` as a `todo_result`, at once when it can't be sent. */
  setTodo(opId: string, id: string, done: boolean, via: "hand" | "chat"): boolean {
    return this.#noteOp(() => this.#session.setTodo(opId, id, done, via));
  }

  /** Replaces the To Do section's order with `keys`, as the op `opId` (rule 351): its answer comes to `onTodos` as a `todo_result`. */
  orderTodos(opId: string, keys: readonly string[]): boolean {
    return this.#noteOp(() => this.#session.orderTodos(opId, keys));
  }

  /** Whether your Sylo keeps the person's own names for to-dos on this connection (rule 613): open, and of the minor that brought it. */
  get takesTodoNames(): boolean {
    return this.#session.takesTodoNames;
  }

  /** Gives the to-do `id` the person's own name, or takes it back (`undefined`), as the op `opId` (rule 612): its answer comes to `onTodos` as a `todo_result`. */
  renameTodo(opId: string, id: string, name: string | undefined): boolean {
    return this.#noteOp(() => this.#session.renameTodo(opId, id, name));
  }

  /** Whether Undo on a to-do's capsule and Try again on a task's card are silent ops on this connection (capability `task_card_ops`). */
  get takesTaskCardOps(): boolean {
    return this.#session.takesTaskCardOps;
  }

  /** Takes the to-do `id` off the list with no message, as the op `opId`: its answer comes to `onTodos` as a `todo_result`. */
  removeTodo(opId: string, id: string): boolean {
    return this.#noteOp(() => this.#session.removeTodo(opId, id));
  }

  /** Starts the run `runId` that failed or was stopped again as a new task, with no message: the new task arrives as a run, and nothing answers. */
  retryRun(runId: string): boolean {
    return this.#noteOp(() => this.#session.retryRun(runId));
  }

  /** Hears what your Sylo says of the person's to-do list, before the snapshot that follows. */
  readonly onTodos = (listener: (event: TodosEvent) => void): (() => void) => {
    this.#todoListeners.add(listener);
    return () => this.#todoListeners.delete(listener);
  };

  /** Whether your Sylo keeps the person's reminders on this connection (client protocol, rules 877 to 881): open, and of the minor that brought them. */
  get takesReminders(): boolean {
    return this.#session.takesReminders;
  }

  /** The person's active reminders as their Sylo last said them on this connection (rule 878), or undefined before they came and after the connection closed. Read it again after each `reminders` event of `onReminders`. */
  get reminders(): RemindersFrame | undefined {
    return this.#session.reminders;
  }

  /** Cancels the reminder `id` (rule 879): its answer is the next `reminders` event. False when nothing was sent (a connection below the minor, or not open). */
  cancelReminder(id: string): boolean {
    return this.takesReminders && this.#noteOp(() => this.#session.cancelReminder(id));
  }

  /** Hears what your Sylo says of the person's reminders, before the snapshot that follows. */
  readonly onReminders = (listener: (event: RemindersEvent) => void): (() => void) => {
    this.#reminderListeners.add(listener);
    return () => this.#reminderListeners.delete(listener);
  };

  /** Whether your Sylo keeps a journal on this connection (client protocol, rules 312 to 325): open, and of the minor that brought it. */
  get takesJournal(): boolean {
    return this.#session.takesJournal;
  }

  /** The journal's counts as their Sylo last said them on this connection (rule 317), or undefined before they came. Read it again after each `journal` event of `onJournal`. */
  get journal(): JournalFrame | undefined {
    return this.#session.journal;
  }

  /** Asks for seven days of the journal, newest first, from today or the day after `before` (rule 320), as the read `opId`: answered on `onJournal` by a `journal_page` or a `journal_result`. */
  listJournal(opId: string, before?: string): boolean {
    return this.#noteOp(() => this.#session.listJournal(opId, before));
  }

  /** Asks for one day's entries, newest first, from the entry after the one numbered `before` (rule 321), as the read `opId`. Answered as `listJournal` is; false when nothing was sent. */
  readJournalDay(opId: string, day: string, before?: number): boolean {
    return this.#noteOp(() => this.#session.readJournalDay(opId, day, before));
  }

  /** Asks for a day's items, oldest first, after the item numbered `after` (rule 1046), as the read `opId`: answered on `onJournal` by a `journal_items` or a `journal_result`. */
  readJournalItems(opId: string, day: string, after?: number): boolean {
    return this.#noteOp(() => this.#session.readJournalItems(opId, day, after));
  }

  /** Asks for a week, month or year (rule 1048), as the read `opId`: answered on `onJournal` by a `journal_period` or a `journal_result`. */
  readJournalPeriod(opId: string, kind: "week" | "month" | "year", key: string): boolean {
    return this.#noteOp(() => this.#session.readJournalPeriod(opId, kind, key));
  }

  /** Asks what a run did (rule 322), as the read `opId`: answered on `onJournal` by a `run_detail` or a `journal_result`. With `before`, the steps just older than that one (rule 849). */
  readRunDetail(opId: string, runId: string, before?: string): boolean {
    return this.#noteOp(() => this.#session.readRunDetail(opId, runId, before));
  }

  /** Whether your Sylo can read back the person's ended browser tasks on this connection (rule 639): open, and of minor 49 or more. */
  get takesBrowserTasks(): boolean {
    return this.#session.takesBrowserTasks;
  }

  /** Asks for the browser tasks that ended most recently (rule 637), as the read `opId`: answered on `onJournal` by a `browser_tasks` or a `journal_result`. */
  readBrowserTasks(opId: string): boolean {
    return this.#noteOp(() => this.#session.readBrowserTasks(opId));
  }

  /** Sends one event of the audit trail (rule 654) to your Sylo, which keeps it in the person's Activity log: nothing from a companion or on an older connection. */
  sendAudit(event: AuditEvent): boolean {
    return this.#noteOp(() => this.#session.sendAudit(event));
  }

  /** Whether your Sylo keeps the devices' own diagnostic log on this connection: open, and of minor 81 or more (rule 814). Companions send too. */
  get takesClientLog(): boolean {
    return this.#session.takesClientLog;
  }

  /** Sends entries of this device's own diagnostic log, oldest first, at most 25 (rules 809 to 811); whether they went. Never answered. */
  sendClientLog(from: ClientLogApp, lines: readonly ClientLogEntry[]): boolean {
    return this.#session.takesClientLog && this.#noteOp(() => this.#session.sendClientLog(from, lines));
  }

  /** Whether your Sylo keeps the person's own activity log on this connection: open, and of minor 59 or more (rule 686). */
  get takesActivity(): boolean {
    return this.#session.takesActivity;
  }

  /** Asks for a page of the person's activity log, newest first, from the event before `before` or from the newest (rule 682): answered on `onJournal` by an `activity_page` or a `journal_result`. */
  readActivity(opId: string, before?: number, limit?: number): boolean {
    return this.#noteOp(() => this.#session.readActivity(opId, before, limit));
  }

  /** Whether your Sylo shows what it learned about working with the person on this connection (rule 817): open, and of minor 82 or more. */
  get takesKnowHow(): boolean {
    return this.#session.takesKnowHow;
  }

  /** Asks what your Sylo has learned about working with the person (rule 817), as the read `opId`: answered on `onJournal` by a `know_how` or a `journal_result`. */
  readKnowHow(opId: string): boolean {
    return this.#noteOp(() => this.#session.readKnowHow(opId));
  }

  /** Has one line, or all of them, forgotten (rule 817), as the op `opId`: answered on `onJournal` by a `know_how` with the lines left, or a `journal_result`. */
  forgetKnowHow(opId: string, target: number | "all"): boolean {
    return this.#noteOp(() => this.#session.forgetKnowHow(opId, target));
  }

  /** Whether your Sylo keeps the person's details on this connection (rule 830): open, and of minor 86 or more. A companion's too. */
  get takesDetails(): boolean {
    return this.#session.takesDetails;
  }

  /** Asks for the person's details (rule 830), as the read `opId`: answered on `onJournal` by a `details` or a `journal_result`. */
  readDetails(opId: string): boolean {
    return this.#noteOp(() => this.#session.readDetails(opId));
  }

  /** Keeps, changes or takes away a detail, or makes one the primary (rule 830), as the op `opId`: answered on `onJournal` by a `details` with the list after, or a `journal_result`. */
  changeDetail(opId: string, change: DetailChange): boolean {
    return this.#noteOp(() => this.#session.changeDetail(opId, change));
  }

  /** Whether your Sylo keeps the people the person books for on this connection (rule 1017): open, and of minor 186 or more. */
  get takesPeople(): boolean {
    return this.#session.takesPeople;
  }

  /** Keeps, changes or takes away someone they book for (rule 1017), as the op `opId`: answered on `onJournal` by a `details` with the list and the people after, or a `journal_result`. */
  changePerson(opId: string, change: PersonChange): boolean {
    return this.#noteOp(() => this.#session.changePerson(opId, change));
  }

  /** Hears what your Sylo says of its journal, before the snapshot that follows. */
  readonly onJournal = (listener: (event: JournalEvent) => void): (() => void) => {
    this.#journalListeners.add(listener);
    return () => this.#journalListeners.delete(listener);
  };

  /** Hears what your Sylo says of the person's autonomy level and its confirm cards, before the snapshot that follows. */
  readonly onAutonomy = (listener: (event: AutonomyEvent) => void): (() => void) => {
    this.#autonomyListeners.add(listener);
    return () => this.#autonomyListeners.delete(listener);
  };

  typing(): void {
    this.#run(() => this.#session.typing());
  }

  /** Erases a side thread from your Sylo on every device: sent now when connected, and after each welcome until it's done (rules 61 to 65). */
  eraseThread(thread: string): void {
    this.#run(() => this.#session.eraseThread(thread));
  }

  /** Whether the open connection takes `delete_message` (client protocol, rule 643): the menu offers Delete only then. */
  get canDeleteMessages(): boolean {
    return this.#session.canDeleteMessages;
  }

  /**
   * Deletes message `seq`, the person's or your Sylo's, for good: hidden here at once, sent now when connected and after each welcome until your
   * Sylo shows it deleted (client protocol, rules 643 to 648).
   */
  deleteMessage(seq: number): void {
    this.#run(() => {
      const step = this.#session.deleteMessage(seq);
      this.#deleting = new Set(this.#session.deleting);
      return step;
    });
  }

  /**
   * The person reacts to message `seq`, or takes their reaction back without `emoji`: shown at once, and sent until your Sylo shows it back
   * (client protocol, rules 69 to 73).
   */
  react(seq: number, emoji: string | undefined, where: Where = {}): void {
    this.#run(() => {
      const step = this.#session.react(seq, emoji, where);
      this.#reacting = this.#session.reacting;
      return step;
    });
  }

  /**
   * The person renames, pins or archives a side thread: shown at once, and sent until your Sylo shows it back; kept here meanwhile, also
   * while your Sylo keeps none (client protocol, rules 89 to 93).
   */
  setThread(thread: string, change: ThreadChange): void {
    this.#run(() => this.#session.setThread(thread, change));
  }

  /** Names your Sylo and picks its character: sent now when connected, and after each sync that doesn't show it, until your Sylo does. */
  setProfile(profile: { readonly name: string; readonly character: string; readonly personName?: string | null }): void {
    this.#run(() => this.#session.setProfile(profile.name, profile.character, profile.personName));
  }

  /**
   * The person changed their apps, the skills they saved or the soul they use (client protocol, rules 836 to 840): shown at once, and sent until your Sylo
   * shows it back; kept here meanwhile, also on a connection that doesn't carry it yet.
   */
  setApps(change: AppsChange): void {
    this.#run(() => this.#session.setApps(change));
  }

  /** Whether `setApps(change)` would be refused on this connection (client protocol, rules 253 and 836): a browser's companion adding an app it may not, or the soul. */
  refusesApps(change: AppsChange): "device_required" | undefined {
    return this.#session.refusesApps(change);
  }

  /** Whether the record of apps travels on this connection (client protocol, rule 842): open, and minor 85 or more. */
  get takesApps(): boolean {
    return this.#session.takesApps;
  }

  /** Whether the server on this connection keeps more than five docked apps in the record (client protocol, rule 836): false only once it is open and below 1.232. */
  get docksMany(): boolean {
    return this.#session.docksMany;
  }

  /** The person changed a display preference (client protocol, rule 1000): shown at once, and sent until your Sylo shows it back; kept here meanwhile. */
  setPrefs(change: PrefsChange): void {
    this.#run(() => this.#session.setPrefs(change));
  }

  /** Whether the preferences travel on this connection (client protocol, rule 1000): open, and minor 158 or more. */
  get takesPrefs(): boolean {
    return this.#session.takesPrefs;
  }

  /** Whether the person's number of tasks at once travels on this connection (client protocol, rule 1000): open, and minor 248 or more. */
  get takesTasksAtOnce(): boolean {
    return this.#session.takesTasksAtOnce;
  }

  /** Whether a browser's companion takes the pod-app frames on this connection (capability `pod_apps_any_client`, lab only). */
  get takesPodAppsAnyClient(): boolean {
    return this.#session.takesPodAppsAnyClient;
  }

  /** Whether the Remote journal switch travels on this connection (client protocol, rule 1076): open, and minor 257 or more. */
  get takesRemoteJournal(): boolean {
    return this.#session.takesRemoteJournal;
  }

  /** Whether your Sylo takes connected accounts on this connection (client protocol, rule 105): open, and minor 3 or more. */
  get takesAccounts(): boolean {
    return this.#session.takesAccounts;
  }

  /**
   * The connections your Sylo holds, in the clear, as a browser's companion is told them (client protocol, rule 1038): their ids, connectors,
   * backends and lapsed marks, never a label or a level; undefined until it says, and never on a full device, which reads the records.
   */
  get heldConnections(): ConnectionsHeldFrame | undefined {
    return this.#session.heldConnections;
  }

  /** What each connector offers here, as your Sylo's latest sync told it (rule 783): undefined until a Sylo of minor 74 or more says. */
  get connectors(): readonly ListedConnector[] | undefined {
    return this.#session.connectors;
  }

  /** Connects an account: this device's sub-intent naming `connectors`, then `connect_account` (rule 105). Never sent late. */
  connectAccount(connectId: string, provider: string, level: PermissionLevel, returnTo: AccountReturn): void {
    this.#run(() => this.#session.connectAccount(connectId, provider, level, returnTo));
  }

  /** Whether your Sylo takes custom connectors on this connection (capability `custom_connectors`). */
  get takesCustomConnectors(): boolean {
    return this.#session.takesCustomConnectors;
  }

  /** Asks your Sylo to look at an address the person typed; the answer is a `custom_proposed` event with the same `probeId`. */
  customProbe(probeId: string, url: string): void {
    this.#run(() => this.#session.customProbe(probeId, url));
  }

  /** The person's tap on a proposal, or on another account of a server: sent as connecting one is. */
  customConnect(connectId: string, target: { readonly proposalId: string } | { readonly server: string }, returnTo: AccountReturn): void {
    this.#run(() => this.#session.customConnect(connectId, target, returnTo));
  }

  /** Stops the connection `connectId` the person started (rule 1042), so finishing at the provider later connects nothing. Sent on a connection of minor 225 or more; never late. */
  cancelConnect(connectId: string): void {
    this.#run(() => this.#session.cancelConnect(connectId));
  }

  /** Removes a connected account (rule 108), sent as connecting one is. */
  disconnectAccount(connectId: string, connection: string): void {
    this.#run(() => this.#session.disconnectAccount(connectId, connection));
  }

  /** Whether your Sylo takes a change of a connection's permissions on this connection (rules 797 to 800): open at minor 79 or more. */
  get takesPermissions(): boolean {
    return this.#session.takesPermissions;
  }

  /** Changes what your Sylo may do through a connected account (rule 797), sent as connecting one is; a raise carries its signed object. */
  changePermissions(
    requestId: string,
    connection: string,
    allow: readonly PermissionLevel[],
    from: number,
    signed?: { readonly action: string; readonly approval: string },
  ): void {
    this.#run(() => this.#session.changePermissions(requestId, connection, allow, from, signed));
  }

  /** Whether your Sylo takes pre-approvals on this connection (rules 801 to 806): open at minor 80 or more. */
  get takesPreapprovals(): boolean {
    return this.#session.takesPreapprovals;
  }

  /** Sets a connection's pre-approval (rule 801), signed by this device's presence key, sent as a change of permissions is. */
  setPreapproval(requestId: string, connection: string, preapproval: string): void {
    this.#run(() => this.#session.setPreapproval(requestId, connection, preapproval));
  }

  /** Renews a connection's pre-approval (rule 802) with a renewal this device's background key signed. */
  renewPreapproval(requestId: string, connection: string, renewal: string): void {
    this.#run(() => this.#session.renewPreapproval(requestId, connection, renewal));
  }

  /** Dismisses a connection's pre-approval (rule 804): nothing is signed. */
  dismissPreapproval(requestId: string, connection: string): void {
    this.#run(() => this.#session.dismissPreapproval(requestId, connection));
  }

  /** Stops an action held under a pre-approval before it goes out (rule 806). */
  cancelHeld(heldId: string): void {
    this.#run(() => this.#session.cancelHeld(heldId));
  }

  /**
   * Hears each action held under a pre-approval, and how it ends, from any device, until the returned function is called (rule 806). The latest of
   * each hold already heard is told first, at once: Chat's screen may first draw after a hold began, or ended.
   */
  readonly onHeld = (listener: (held: HeldView) => void): (() => void) => {
    this.#heldListeners.add(listener);
    for (const held of [...this.#helds.values()]) {
      if (!this.#heldListeners.has(listener)) {
        break;
      }
      this.#tellEach([listener], held);
    }
    return () => this.#heldListeners.delete(listener);
  };

  /** Says no to your Sylo's request for a sub-intent (rule 104). */
  declineIntent(requestId: string): void {
    this.#run(() => this.#session.declineIntent(requestId));
  }

  /** Hears what your Sylo says about connected accounts, from this device or another, until the returned function is called. */
  readonly onAccounts = (listener: (event: AccountEvent) => void): (() => void) => {
    this.#accountListeners.add(listener);
    return () => this.#accountListeners.delete(listener);
  };

  #run(input: () => Step): void {
    this.#pendingBefore = this.#session.pending;
    const step = input();
    // a message written is on the device before its frame goes on the wire (./kept-outbox.ts)
    this.#tellOutbox();
    this.#act(step);
  }

  /** Applies what this device did: a step that says nothing may still have changed what the snapshot shows, so it is always built. */
  #act(step: Step): void {
    this.#isActing = true;
    try {
      this.#connection.apply(step);
    } finally {
      this.#isActing = false;
    }
  }

  /**
   * Runs an op on the person's notes, or a change of their setting; whether the session took it. One it wouldn't send says `not_sent`,
   * which is the asking screen's to say from what this returns: it never becomes the chat's notice.
   */
  #noteOp(input: () => Step): boolean {
    const step = input();
    // Nothing was sent and nothing changed: there is no step to apply, and nothing for the chat to say.
    if (step.events.some((event) => event.kind === "not_sent")) {
      return false;
    }
    this.#pendingBefore = this.#session.pending;
    this.#act(step);
    return true;
  }

  /**
   * Sets the one timer that wakes the session when the next op kept is due to be given up (rule 174), so a put-back's words, or the
   * words before a correction, leave the session when their holder said they would: with or without a connection, and while the store
   * is stopped. The session looks at the time as every input ends, so a timer that runs late, as in the background, loses nothing more.
   */
  #armGiveUp(): void {
    clearTimeout(this.#giveUpTimer);
    this.#giveUpTimer = undefined;
    const at = this.#session.nextGiveUpAt;
    if (at !== undefined) {
      this.#giveUpTimer = setTimeout(() => this.#run(() => this.#session.timePassed()), Math.max(0, at - this.#now()));
    }
  }

  /** Refused as too old: the desktop window of the Mac that hosts your Sylo has its agent update the app (./outdated.ts). */
  #tellOutdated(events: Step["events"]): void {
    if (events.some((event) => event.kind === "outdated")) {
      tellOutdated();
    }
  }

  #stepped(heard: Step): void {
    const step = shownStep(this.#asReset(heard));
    this.#tellOutdated(step.events);
    // a message written while the computer is away goes to the relay's mailbox at once
    this.#home.outboxChanged();
    this.#armGiveUp();
    this.#tellCompanion(step.events);
    this.#tellAccounts(step.events);
    this.#tellRoutines(step.events);
    this.#tellTaskKeys(step.events);
    this.#tellBundles(step.events);
    this.#tellPodLogins(step.events);
    this.#tellContacts(step.events);
    this.#tellRequests(step.events);
    this.#tellDevices(step.events);
    this.#tellRuns(step.events);
    this.#tellViews(step.events);
    this.#tellSignins(step.events);
    this.#tellSigninReplies();
    this.#tellOutbox();
    this.#tellVaultRequests(step.events);
    this.#tellPays(step.events);
    this.#tellPayWaits(step.events);
    this.#tellCalls(step.events);
    this.#tellModel(step.events);
    this.#tellNotes(step.events);
    this.#tellRemote(step.events);
    this.#tellPages(step.events);
    this.#tellReceipts(step.events);
    this.#tellSources(step.events);
    this.#tellFeed(step.events);
    this.#tellAttach(step.events);
    this.#tellIdeas(step.events);
    this.#tellVoice(step.events);
    this.#tellKeeping(step.events);
    this.#tellRebuild(step.events);
    this.#tellDream(step.events);
    this.#tellAutonomy(step.events);
    this.#tellDiagnostics(step.events);
    this.#tellGreeting(step.events);
    this.#tellStickers(step.events);
    this.#tellDocuments(step.events);
    this.#tellFiles(step.events);
    this.#tellMusic(step.events);
    this.#tellHeld(step.events);
    this.#tellOnboarding(step.events);
    this.#tellTodos(step.events);
    this.#tellReminders(step.events);
    this.#tellJournal(step.events);
    this.#tellAccountGone(step.events);
    // A pong, a ping going out, or any frame the session took without a word: nothing the snapshot shows moved, so nothing is built.
    if (this.#saysNothing(step)) {
      return;
    }
    // a thread's newest page is read again only if something new came of the thread (a message or an erasure) or a connection began
    this.#forgetOpened(step.events);
    // the pages that answer this store's own reads of history are the transcript's (rule 394)
    if (this.#heardHistory(step.events)) {
      this.#changed();
    }
    // The snapshot shows nothing of notes, of pages, of the setting, of the autonomy level, of your Sylo's record or of an ask for its
    // greeting, so a step that speaks only of them builds none and calls no subscriber: a note your Sylo keeps, fifty brought in on another
    // device, a page an import wrote or a topic left out there costs the chat on screen nothing. Whoever hears them was told just above.
    if (step.events.length > 0 && step.events.every(showsNothing)) {
      return;
    }
    this.#unsettleRefused(step.events);
    const changed = this.#thread.apply(step.events, this.#pendingBefore);
    // a message shown not sent goes when your Sylo shows it stored after all, or its side thread is erased
    this.#tellOutbox();
    this.#pendingBefore = this.#session.pending;
    for (const event of step.events) {
      this.#took(event);
    }
    this.#tellDeclined();
    if (this.#reacting.size > 0 && step.events.some((event) => event.kind === "reaction" || event.kind === "welcome" || event.kind === "erased")) {
      this.#reacting = this.#session.reacting;
    }
    if (this.#deleting.size > 0 && step.events.some((event) => event.kind === "message_deleted")) {
      this.#deleting = new Set(this.#session.deleting);
    }
    const threadsChanged = this.#keepThreads(step);
    // Each sync repeats every reaction your Sylo keeps, the person's and its own, and up to 500 side threads' titles, a frame each: one the
    // snapshot already shows changes nothing, so nothing is built or told; and the threads a sync brings are built once, when it's over.
    const isRepeat = (event: ChatEvent): boolean =>
      event.kind === "reaction" || event.kind === "sylo_reaction" || event.kind === "thread" || event.kind === "chat" || event.kind === "chats_page";
    if (!changed && step.events.length > 0 && step.events.every(isRepeat)) {
      const threadsOnly = step.events.every((event) => event.kind === "thread" || event.kind === "chat" || event.kind === "chats_page");
      if (!threadsChanged || (threadsOnly && this.#session.isSyncing)) {
        return;
      }
    }
    this.#changed();
  }

  /**
   * Whether a step the connection heard (or a keepalive it sent) changed nothing the snapshot shows: no event, the same queue, and the
   * session's own state as the snapshot has it. One of this device's own is always built, since an answer or a pause may change a map
   * the session keeps without saying so.
   */
  #saysNothing(step: Step): boolean {
    if (this.#isActing || step.events.length > 0 || !sameItems(this.#session.pending, this.#pendingBefore)) {
      return false;
    }
    const was = this.#snapshot;
    const session = this.#session;
    return (
      was.isOpen === session.isOpen &&
      (was.isLinkDown === true) === this.#isLinkDown &&
      was.isSynced === (session.isOpen && !session.isSyncing) &&
      was.isSyncHeld === session.isSyncHeld &&
      was.isOutdated === session.isOutdated &&
      was.hasEnded === (session.hasEnded ? true : undefined) &&
      was.keepsThreads === session.keepsThreads &&
      was.historyLagging === session.historyLagging &&
      samePresence(was.presence, session.presence) &&
      sameProfile(was.profile, session.profile) &&
      sameAppsView(was.appsRecord, session.appsView) &&
      sameHubStatus(was.hubStatus, session.hubStatus) &&
      samePrefs(was.prefsView, session.prefsView) &&
      samePrefs(was.prefsHeld, heldPrefs(session.prefsRecord)) &&
      was.hosts === session.hosts &&
      was.routines === session.routines &&
      sameItems(was.erasing, session.erasing)
    );
  }

  /**
   * A companion's connection: its proof made for each challenge and sent once made, on the connection that asked for it alone (the session
   * sends none made for another); and its login's end, told to the browser's login, which forgets it.
   */
  #tellCompanion(events: readonly ChatEvent[]): void {
    const companion = this.#companion;
    if (companion === undefined) {
      return;
    }
    for (const event of events) {
      if (event.kind === "challenge") {
        void companion.prove(event.activationKey, event.challenge).then(
          (proving) => this.#proven(event.challenge, proving),
          () => this.#proven(event.challenge, { ok: false, problem: "failed" }),
        );
      } else if (event.kind === "companion_end") {
        companion.ended({ reason: event.reason });
      } else if (event.kind === "companion_refused" && event.code !== "unavailable") {
        companion.ended({ reason: "refused", code: event.code });
      }
    }
  }

  /**
   * The proof for `challenge`, or none: a browser whose login is over connects no more, and one that couldn't make a proof this time drops
   * this connection and tries again after the backoff.
   */
  #proven(challenge: string, proving: CompanionProving): void {
    if (proving.ok) {
      this.#run(() => this.#session.prove(challenge, proving.proof));
    } else if (proving.problem === "ended") {
      this.#connection.stop();
    } else {
      this.#connection.restart();
    }
  }

  /** What one event changes beside the thread: the sync's end, a notice, an approval card's state or a refusal of this device's approval. */
  #took(event: ChatEvent): void {
    switch (event.kind) {
      case "synced":
        this.#synced = true;
        this.#warmSides();
        return;
      case "not_sent":
      case "stop_not_sent":
      case "steered_as_message":
      case "host_not_sent":
        this.#noticeCount += 1;
        this.#notice = { ...event, id: this.#noticeCount };
        return;
      case "card":
        this.#cardEnded(event.card);
        return;
      case "approval":
        this.#approvalChanged(event.card);
        return;
      case "approval_refused":
        this.#approvalRefused(event.cardId, event.code);
        return;
      case "revise_result":
        if (!this.#revisions.has(event.cardId)) {
          // Nobody here asked for it: a revision is only ever the answer to this device's own request.
          return;
        }
        if (event.revised !== undefined && (event.revised === event.cardId || this.#session.approvals.has(event.revised))) {
          // A new card is a card this device has not seen: one it already holds is not the answer to an edit, and no yes is held on it.
          this.#revised(event.cardId, { ok: false, code: "unavailable" });
        } else if (event.revised !== undefined) {
          // Before the cards themselves: your Sylo answers first, so the new card is known as the old one's place when it arrives.
          this.#roots.set(event.revised, this.#roots.get(event.cardId) ?? event.cardId);
          this.#revisedAway.add(event.cardId);
          this.#revised(event.cardId, { ok: true, cardId: event.revised });
        } else {
          this.#revised(event.cardId, { ok: false, code: event.code ?? "not_open" });
        }
        return;
      case "approval_changed":
        // What was read for it is let go: the card says nothing here from now on, and its receipt will name no action.
        if (this.#readings.has(event.cardId)) {
          this.#readings.set(event.cardId, "changed");
        }
        this.#letYesGo(event.cardId);
        this.#refusals.delete(event.cardId);
        return;
      case "routine_card":
        this.#routineCardChanged(event.card);
        return;
      case "routine_card_changed":
        this.#routineReadings.delete(event.cardId);
        this.#routineRefusals.delete(event.cardId);
        return;
      case "routine_refused":
        if (event.cardId !== undefined) {
          this.#routineRefusals.set(event.cardId, event.code);
        }
        return;
      default:
        return;
    }
  }

  /** Takes in what a step says of side threads' titles, pins and archives; whether anything the snapshot shows of them changed. */
  #keepThreads(step: Step): boolean {
    let moved = false;
    for (const event of step.events) {
      moved = this.#keepChats(event) || moved;
      if (event.kind === "thread") {
        moved = this.#keepThread(event.thread) || moved;
      } else if (event.kind === "erased") {
        // Erasing a side thread takes its title, pin and archive with it (rule 91).
        moved = this.#kept.delete(event.thread) || moved;
      } else if (event.kind === "welcome" && event.isReset && this.#kept.size > 0) {
        // Your Sylo's transcript started over: its sync says again what it keeps.
        this.#kept.clear();
        moved = true;
      }
    }
    this.#keptMoved ||= moved;
    const changes = this.#session.threadChanges;
    if (!sameChanges(changes, this.#threadChanges)) {
      this.#threadChanges = new Map(changes);
      moved = true;
    }
    return moved;
  }

  #keepThread(frame: ThreadFrame): boolean {
    const was = this.#kept.get(frame.thread);
    if (was !== undefined && was.title === frame.title && was.pinned === frame.pinned && was.archived === frame.archived) {
      return false;
    }
    // what a chat entry said of when it began stays: a `thread` says nothing of it
    const times = was?.made === undefined ? {} : { made: was.made, ...(was.last === undefined ? {} : { last: was.last }) };
    this.#kept.set(frame.thread, {
      ...(frame.title === undefined ? {} : { title: frame.title }),
      pinned: frame.pinned,
      archived: frame.archived,
      ...times,
    });
    return true;
  }

  /**
   * A chat entry (capability `chats`, rule 1105): a side chat's title, pin and archive, and when it began and was last written in. An entry of a kind
   * this build can't open (a group, a chat with another person, or a kind of a later version) is skipped.
   */
  #keepEntry(entry: ChatEntry): boolean {
    if (entry.kind !== "side") {
      return false;
    }
    const was = this.#kept.get(entry.id);
    if (
      was !== undefined &&
      was.title === entry.title &&
      was.pinned === entry.pinned &&
      was.archived === entry.archived &&
      was.made === entry.made &&
      was.last === entry.last
    ) {
      return false;
    }
    this.#kept.set(entry.id, {
      ...(entry.title === undefined ? {} : { title: entry.title }),
      pinned: entry.pinned,
      archived: entry.archived,
      made: entry.made,
      last: entry.last,
    });
    return true;
  }

  /**
   * What an event says of the chats list (capability `chats`, rules 1105 and 1106): an entry kept, a page kept and the next asked while more follow,
   * and once a sync that held as many entries as a sync holds is over, the rest asked page by page. Whether anything the snapshot shows changed.
   */
  #keepChats(event: ChatEvent): boolean {
    switch (event.kind) {
      case "welcome":
        // a new connection: its own sync says what it holds
        this.#chatsSynced = 0;
        this.#chatsOldest = undefined;
        this.#chatsSyncing = true;
        return false;
      case "chat":
        if (this.#chatsSyncing) {
          this.#chatsSynced += 1;
          this.#chatsOldest = { last: event.chat.last, id: event.chat.id };
        }
        return this.#keepEntry(event.chat);
      case "chats_page":
        return this.#keepPage(event.page.entries, event.page.more);
      case "synced":
        if (this.#chatsSynced >= CHATS_SYNC_LIMIT) {
          this.#askChats();
        }
        this.#chatsSynced = 0;
        this.#chatsSyncing = false;
        return false;
      default:
        return false;
    }
  }

  /** A page of the chats list kept, and the next asked after its oldest entry while more follow (rule 1106). */
  #keepPage(entries: readonly ChatEntry[], more: boolean): boolean {
    let moved = false;
    for (const entry of entries) {
      moved = this.#keepEntry(entry) || moved;
    }
    const oldest = entries.at(-1);
    if (oldest !== undefined) {
      this.#chatsOldest = { last: oldest.last, id: oldest.id };
      if (more) {
        this.#askChats();
      }
    }
    return moved;
  }

  /** Asks for the chat entries past the oldest this connection holds (rule 1106), once the step that told of them is applied. */
  #askChats(): void {
    const before = this.#chatsOldest;
    if (before === undefined) {
      return;
    }
    queueMicrotask(() => {
      if (this.#session.takesChats) {
        this.#run(() => this.#session.chatsGet(MAX_CHATS_GET, before));
      }
    });
  }

  #tellAccounts(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isAccountEvent(event)) {
        this.#tellEach(this.#accountListeners, event);
      }
    }
  }

  #tellRoutines(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (
        event.kind === "routine_card" ||
        event.kind === "routine_refused" ||
        event.kind === "routines" ||
        event.kind === "routine_run" ||
        event.kind === "routine_run_end" ||
        event.kind === "routine_set" ||
        event.kind === "synced"
      ) {
        this.#tellEach(this.#routineListeners, event);
      }
    }
  }

  #tellPodLogins(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "pod_logins") {
        this.#tellEach(this.#podLoginsListeners, event.podLogins);
      }
      if (event.kind === "pod_login_copy") {
        this.#tellEach(this.#podLoginCopyListeners, event.copy);
      }
    }
  }

  #tellContacts(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "contacts" || event.kind === "contacts_page" || event.kind === "contacts_result") {
        this.#tellEach(this.#contactsListeners, event);
      }
    }
  }

  #tellRequests(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "requests") {
        this.#tellEach(this.#requestListeners, event.frame);
      }
    }
  }

  #tellHubLive(event: ChatEvent): void {
    let heard: HubLiveEvent;
    if (event.kind === "hub_state") {
      heard = { kind: "state", state: event.state };
    } else if (event.kind === "hub_data") {
      heard = { kind: "data", data: event.data };
    } else {
      return;
    }
    this.#tellEach(this.#hubLiveListeners, heard);
  }

  #tellBundles(events: readonly ChatEvent[]): void {
    for (const event of events) {
      this.#tellHubLive(event);
      const heard = this.#podAppEventOf(event);
      if (heard !== undefined) {
        this.#tellPodApp(heard);
      }
      if (event.kind === "bundles") {
        this.#tellEach(this.#bundlesListeners, event.bundles);
      }
      if (event.kind === "builtin_skills") {
        this.#tellEach(this.#builtinSkillsListeners, event.builtinSkills);
      }
      this.#tellUncensored(event);
      this.#tellLookRecipe(event);
      this.#tellGhost(event);
    }
  }

  /** What the server says of Uncensored (rule 1136), to whoever listens. */
  #tellUncensored(event: ChatEvent): void {
    if (event.kind !== "uncensored") {
      return;
    }
    this.#tellEach(this.#uncensoredListeners, event.uncensored);
  }

  /** A ghost's reply or loss (rules 1128 and 1129), or a refusal of its frame, to the ghost's own store alone. */
  #tellGhost(event: ChatEvent): void {
    let told: GhostEvent;
    if (event.kind === "ghost_reply") {
      told = { kind: "reply", reply: event.reply };
    } else if (event.kind === "ghost_lost") {
      told = { kind: "lost", lost: event.lost };
    } else if (event.kind === "refused") {
      told = { kind: "refused", code: event.code };
    } else {
      return;
    }
    this.#tellEach(this.#ghostListeners, told);
  }

  /** An answer to a recipe asked of your Sylo (rule 1116), to whoever asked. */
  #tellLookRecipe(event: ChatEvent): void {
    if (event.kind !== "look_recipe") {
      return;
    }
    this.#tellEach(this.#lookRecipeListeners, event.result);
  }

  /** What a pod app's screen hears of one chat event, if it is about pod apps; the latest `app_secrets` of each app is kept for a sheet that opens after it came. */
  #podAppEventOf(event: ChatEvent): PodAppEvent | undefined {
    switch (event.kind) {
      case "bundle_data":
        return { kind: "data", data: event.data };
      case "app_result":
        return { kind: "result", result: event.result };
      case "app_grants":
        return { kind: "grants", grants: event.grants };
      case "app_activity":
        return { kind: "activity", activity: event.activity };
      case "app_routines":
        this.#routinesHeard.set(event.routines.app, event.routines);
        return { kind: "routines", routines: event.routines };
      case "app_secrets":
        this.#secretsHeard.set(event.secrets.app, event.secrets);
        return { kind: "secrets", secrets: event.secrets };
      default:
        return undefined;
    }
  }

  #tellPodApp(event: PodAppEvent): void {
    this.#tellEach(this.#podAppListeners, event);
  }

  /** Keeps what task keys say (the open requests, the held runs) and tells the listeners. `ended` lets go of a run's key (rule 1024). */
  #tellTaskKeys(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "task_key") {
        this.#keepTaskKey(event.key);
        this.#tellEach(this.#taskKeyListeners, event);
      }
    }
  }

  #keepTaskKey(key: TaskKeyEvent["key"]): void {
    switch (key.state) {
      case "held":
        if (key.run !== undefined && key.until !== undefined) {
          this.#heldTasks = new Map([...this.#heldTasks, [key.run, key.until]]);
        }
        break;
      case "ended":
        if (key.run !== undefined) {
          this.#endedTasks.set(key.run, key);
          this.#heldTasks = new Map([...this.#heldTasks].filter(([run]) => run !== key.run));
        }
        break;
    }
  }

  #tellDevices(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "devices" || event.kind === "device_removed") {
        this.#tellEach(this.#devicesListeners, event);
      }
    }
  }

  #tellRuns(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "run_start" || event.kind === "run_update" || event.kind === "run_end" || event.kind === "run_dropped") {
        this.#tellEach(this.#runListeners, event);
      }
    }
  }

  #tellViews(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "view" || event.kind === "view_end") {
        this.#tellEach(this.#viewListeners, event);
      }
    }
  }

  #tellSignins(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfSignins(event)) {
        this.#tellEach(this.#signinListeners, event);
      }
    }
  }

  #tellVaultRequests(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "vault_request") {
        this.#tellEach(this.#vaultRequestListeners, event);
      }
    }
  }

  #tellPayWaits(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfPayWaits(event)) {
        this.#tellEach(this.#payWaitListeners, event);
      }
    }
  }

  #tellPays(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfPays(event)) {
        this.#tellEach(this.#payListeners, event);
      }
    }
  }

  #tellCalls(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfCalls(event)) {
        this.#tellEach(this.#callListeners, event);
      } else if (isOfKeptCalls(event)) {
        this.#tellEach(this.#keptCallListeners, event);
      }
    }
  }

  #tellModel(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "model_settings" || event.kind === "model_op" || event.kind === "model_link") {
        this.#tellEach(this.#modelListeners, event);
      }
    }
  }

  #tellDiagnostics(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "diagnostics") {
        this.#tellEach(this.#diagnosticsListeners, event);
      }
    }
  }

  /** Each listener reads the deletion at once; a read asked for while one runs joins it (core/deletion/deletion-core.ts). */
  #tellAccountGone(events: readonly ChatEvent[]): void {
    if (events.some((event) => event.kind === "refused" && event.code === "unknown_account")) {
      this.#tellEach(this.#accountGoneListeners, undefined);
    }
  }

  #tellGreeting(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "greeting") {
        this.#tellEach(this.#greetingListeners, event);
      }
    }
  }

  #tellNotes(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfNotes(event)) {
        this.#tellEach(this.#noteListeners, event);
      }
    }
  }

  #tellRemote(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfRemote(event)) {
        this.#tellEach(this.#remoteListeners, event);
      }
    }
  }

  #tellPages(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfPages(event)) {
        this.#tellEach(this.#pageListeners, event);
      }
    }
  }

  #tellReceipts(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "receipt") {
        this.#tellEach(this.#receiptListeners, event);
      }
    }
  }

  #tellSources(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfSources(event)) {
        this.#tellEach(this.#sourceListeners, event);
      } else if (event.kind === "messages_around") {
        this.#tellEach(this.#aroundListeners, event);
      }
    }
    this.#tellSearch(events);
    this.#tellSparks(events);
    this.#tellPictures(events);
    this.#tellMoves(events);
    this.#tellThumbs(events);
    this.#tellStills(events);
  }

  #tellPictures(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "pictures") {
        this.#tellEach(this.#picturesListeners, event);
      } else if (event.kind === "picture") {
        this.#tellEach(this.#pictureListeners, event);
      }
    }
  }

  #tellMoves(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "home_move") {
        this.#tellEach(this.#moveListeners, event);
      }
    }
  }

  #tellThumbs(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "thumb") {
        this.#tellEach(this.#thumbListeners, event);
      }
    }
  }

  #tellStills(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "still" || event.kind === "still_none") {
        this.#tellEach(this.#stillListeners, event);
      }
    }
  }

  #tellSparks(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "sparks") {
        this.#tellEach(this.#sparksListeners, event);
      }
    }
  }

  #tellSearch(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "search") {
        this.#tellEach(this.#searchListeners, event);
      }
    }
  }

  #tellFeed(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfFeed(event)) {
        this.#tellEach(this.#feedListeners, event);
      }
    }
  }

  #tellAttach(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfAttach(event)) {
        this.#tellEach(this.#attachListeners, event);
      }
    }
  }

  #tellIdeas(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfIdeas(event)) {
        this.#tellEach(this.#ideasListeners, event);
      }
    }
  }

  #tellVoice(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfVoice(event)) {
        this.#tellEach(this.#voiceListeners, event);
      }
    }
  }

  #tellAutonomy(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfAutonomy(event)) {
        this.#tellEach(this.#autonomyListeners, event);
      }
    }
  }

  #tellDocuments(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (
        event.kind === "artifacts_page" ||
        event.kind === "artifact_body" ||
        event.kind === "artifact_result" ||
        event.kind === "artifact" ||
        event.kind === "artifact_gone"
      ) {
        this.#tellEach(this.#documentListeners, event);
      }
    }
  }

  #tellHeld(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind !== "held") {
        continue;
      }
      const { held } = event;
      const device = this.#device?.approvals;
      const view: HeldView = {
        heldId: held.heldId,
        state: held.state,
        ...(held.outcome === undefined ? {} : { outcome: held.outcome }),
        until: held.until,
        ...(held.thread === undefined ? {} : { thread: held.thread }),
        ...(held.runId === undefined ? {} : { runId: held.runId }),
        words: device?.read(held.action),
        connection: device?.connectionOf?.(held.action),
      };
      this.#helds.delete(view.heldId);
      this.#helds.set(view.heldId, view);
      for (const old of this.#helds.keys()) {
        if (this.#helds.size <= HELD_KEPT) {
          break;
        }
        this.#helds.delete(old);
      }
      this.#tellEach(this.#heldListeners, view);
    }
  }

  #tellFiles(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfFiles(event)) {
        this.#knownFiles.see(event);
        // a card that attaches a file says what it is in the Library: it is written again when a file comes or goes
        if (this.#knownFiles.read && (event.kind === "file" || event.kind === "file_gone") && this.#readings.size > 0) {
          this.#labels += 1;
        }
        this.#tellEach(this.#fileListeners, event);
      }
    }
  }

  #tellMusic(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "music") {
        this.#tellEach(this.#musicListeners, event);
      }
    }
  }

  #tellStickers(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfStickers(event)) {
        this.#tellEach(this.#stickerListeners, event);
      }
    }
  }

  #tellOnboarding(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfOnboarding(event)) {
        this.#tellEach(this.#onboardingListeners, event);
      }
    }
  }

  #tellTodos(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfTodos(event)) {
        this.#tellEach(this.#todoListeners, event);
      }
    }
  }

  #tellReminders(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "reminders") {
        this.#tellEach(this.#reminderListeners, event);
      }
    }
  }

  #tellJournal(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfJournal(event)) {
        this.#tellEach(this.#journalListeners, event);
      }
    }
  }

  #tellKeeping(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (isOfKeeping(event)) {
        this.#tellEach(this.#keepingListeners, event);
      }
    }
  }

  #tellRebuild(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "pages_rebuild") {
        this.#tellEach(this.#rebuildListeners, event);
      }
    }
  }

  #tellDream(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "dream_answer") {
        this.#tellEach(this.#dreamListeners, event);
      }
    }
  }

  /** A settled routine card leaves the open ones with a receipt, if this device saw it open. */
  #routineCardChanged(card: RoutineCardFrame): void {
    if (card.state === "open") {
      this.#routinesSeen.add(card.cardId);
      return;
    }
    this.#routineRefusals.delete(card.cardId);
    this.#routineReadings.delete(card.cardId);
    if (this.#routinesSeen.delete(card.cardId)) {
      this.#routineReceipts = [
        ...this.#routineReceipts.filter((each) => each.cardId !== card.cardId),
        { cardId: card.cardId, ...(card.thread === undefined ? {} : { thread: card.thread }), state: card.state },
      ].slice(-MAX_RECEIPTS);
    }
  }

  /** What an open routine card shows: the card as it opened, its name for the screen, and this device's answer. */
  #routineView(card: RoutineCardFrame, answering: ReadonlyMap<string, "sign" | "decline">): RoutineCardView {
    const decision = answering.get(card.cardId);
    const refused = this.#routineRefusals.get(card.cardId);
    let answer: RoutineAnswer = { kind: "none" };
    if (decision !== undefined) {
      answer = { kind: "sending", decision };
    } else if (refused !== undefined) {
      answer = { kind: "refused", code: refused };
    }
    const unconfirmed = this.#session.isNamed("routine", card.cardId) ? {} : { isUnconfirmed: true as const };
    if (this.#session.changedRoutineCards.has(card.cardId)) {
      this.#routineReadings.delete(card.cardId);
      return { card, isChanged: true, ...unconfirmed, answer };
    }
    let read = this.#routineReadings.get(card.cardId);
    if (read?.card !== card) {
      read = { card, token: nextReading() };
      this.#routineReadings.set(card.cardId, read);
    }
    return { card, reading: read.token, ...unconfirmed, answer };
  }

  /** A settled card leaves the open ones with a receipt, if this device saw it open; its refusal and reading go with it. */
  #approvalChanged(card: ApprovalCardFrame): void {
    if (card.state === "open") {
      return;
    }
    this.#letYesGo(card.cardId);
    this.#refusals.delete(card.cardId);
    this.#unconfirmed.delete(card.cardId);
    const read = this.#readings.get(card.cardId);
    const earlier = this.#receipts.find((receipt) => receipt.cardId === card.cardId);
    // A card this device revised was withdrawn for the one that took its place: that card is the answer, and this one leaves no receipt.
    const wasRevised = card.state === "closed" && this.#revisedAway.delete(card.cardId);
    if (!wasRevised && (read !== undefined || earlier !== undefined)) {
      // The words of the card that just settled when this device read it; an earlier receipt's only for the same card settling further.
      // A card that changed while open names no action: this device can't say which one the answer was to.
      const readWords = read === "changed" ? undefined : read?.words;
      const words = read === undefined ? earlier?.words : readWords;
      const receipt: ApprovalReceipt = { cardId: card.cardId, state: card.state, ...(card.outcome === undefined ? {} : { outcome: card.outcome }), words };
      this.#receipts = [...this.#receipts.filter((each) => each.cardId !== card.cardId), receipt].slice(-MAX_RECEIPTS);
    }
    this.#readings.delete(card.cardId);
    this.#roots.delete(card.cardId);
  }

  /**
   * This device's reading of an open card: made once for the frame the chat holds, made again under another name for any other frame, and
   * its words written again when the device's labels changed. Undefined before the device opened, and for a card that changed while open.
   */
  #read(card: ApprovalCardFrame): ApprovalReading | undefined {
    if (this.#session.changedApprovals.has(card.cardId)) {
      if (this.#readings.has(card.cardId)) {
        this.#readings.set(card.cardId, "changed");
      }
      return undefined;
    }
    const device = this.#device?.approvals;
    if (device === undefined) {
      return undefined;
    }
    const known = this.#readings.get(card.cardId);
    const isSameCard = known !== undefined && known !== "changed" && known.card === card;
    if (isSameCard && known.labels === this.#labels) {
      return known;
    }
    const read = device.read(card.action);
    const reading = {
      card,
      token: isSameCard ? known.token : nextReading(),
      words: read && withFileNotes(read, this.#knownFiles, this.#now()),
      labels: this.#labels,
    };
    this.#readings.set(card.cardId, reading);
    return reading;
  }

  /**
   * Starts the one read of the person's Files that a card which attaches a file waits on for the line under it (`withFileNotes`), when none is known or
   * on its way and a connection can be asked: once, and again after a lost connection. Until it is read the card says nothing of the files rather than
   * a wrong thing. It sends, so it follows a tell and is never part of building the snapshot, which a React render may do.
   */
  #readFilesForCards(): void {
    if (this.#knownFiles.read || this.#readingFiles || !this.#session.takesFiles) {
      return;
    }
    if (!this.#snapshot.approvals.some((view) => view.words?.rows.some((row) => row.of !== undefined))) {
      return;
    }
    this.#readingFiles = true;
    const token = this.#knownFiles.begin();
    void fileLibrary(this).then((files) => {
      this.#readingFiles = false;
      if (files !== undefined) {
        // a read that the connection's loss made stale is not taken (`complete` says so): the cards are written again and read the list once more
        this.#knownFiles.complete(files, token);
        this.#labels += 1;
        this.#changed();
      }
    });
  }

  /** This device's answer to an open card: on its way (a yes held to be signed again included), refused, unconfirmed, or none. */
  #answerOf(cardId: string, decision: "approve" | "decline" | undefined): ApprovalAnswer {
    const refused = this.#refusals.get(cardId);
    const unconfirmed = this.#unconfirmed.get(cardId);
    if (decision !== undefined) {
      return { kind: "sending", decision };
    }
    if (this.#confirming.has(cardId)) {
      return { kind: "sending", decision: "approve", confirming: true };
    }
    if (this.#resigning.has(cardId)) {
      return { kind: "sending", decision: "approve" };
    }
    if (refused !== undefined) {
      return { kind: "refused", code: refused };
    }
    return unconfirmed === undefined ? { kind: "none" } : { kind: "unconfirmed", reason: unconfirmed };
  }

  /** What an open approval card shows: its words, read once the device can, and this device's answer. */
  #approvalView(card: ApprovalCardFrame, answering: ReadonlyMap<string, "approve" | "decline">): ApprovalView {
    const read = this.#read(card);
    const answer = this.#answerOf(card.cardId, answering.get(card.cardId));
    return {
      cardId: card.cardId,
      expires: card.expires,
      ...(card.runId === undefined ? {} : { runId: card.runId }),
      ...(card.thread === undefined ? {} : { thread: card.thread }),
      words: read?.words,
      ...(read?.words === undefined ? {} : { reading: read.token }),
      ...(this.#session.changedApprovals.has(card.cardId) ? { isChanged: true } : {}),
      root: this.#roots.get(card.cardId) ?? card.cardId,
      canRevise: this.#session.canRevise && read?.words?.email !== undefined,
      ...(this.#revisions.has(card.cardId) ? { isRevising: true as const } : {}),
      answer,
      ...(card.always === true ? { always: true as const } : {}),
      ...(card.repeat === undefined ? {} : { repeat: card.repeat }),
      ...(card.leftOff === undefined ? {} : { leftOff: card.leftOff }),
      ...(read?.words === undefined ? {} : connectionOf(this.#device?.approvals, card.action)),
    };
  }

  #tell(notice: Notice): void {
    this.#noticeCount += 1;
    this.#notice = { ...notice, id: this.#noticeCount };
    this.#changed();
  }

  /** Tells each listener in turn: one that throws is reported and the rest are told still, so a fault in one feature never costs the chat a frame. */
  #tellEach<T>(listeners: Iterable<(value: T) => void>, value: T): void {
    for (const listener of listeners) {
      try {
        listener(value);
      } catch (error) {
        this.#listenerThrew(listener, error);
      }
    }
  }

  /** Reported once per listener; a dev build, which sends no reports, also shows it, as the platform shows an uncaught error, and goes on. */
  #listenerThrew(listener: object, error: unknown): void {
    if (this.#faulted.has(listener)) {
      return;
    }
    this.#faulted.add(listener);
    if (this.#reportError === undefined) {
      throwApart(error);
      return;
    }
    this.#reportError(error);
    if (typeof __DEV__ !== "undefined" && __DEV__) {
      // biome-ignore lint/suspicious/noConsole: a dev build's error overlay and console are where a developer sees it; a release build reports it alone
      console.error(error);
    }
  }

  /**
   * Builds the snapshot again and tells whoever listens, unless every part of it is what it was: then React is told nothing. While a sync replays
   * (from a connection's welcome to the sync's end, the first or a reconnect's) every frame would project the whole transcript and render the chat's
   * consumers again: it is done at most once per CATCH_UP_NOTIFY_MS, with a trailing one, at once when the sync ends and for what this device did.
   */
  #changed(): void {
    this.#isStale = true;
    // the opening itself is said at once: until it is, the snapshot has no open connection
    if (this.#snapshot.isOpen && this.#session.isOpen && this.#session.isSyncing && !this.#isActing) {
      const wait = this.#lastTold + CATCH_UP_NOTIFY_MS - Date.now();
      if (wait > 0) {
        // a card let go and opened again under its id between two builds must not find what was read for the first
        this.#forgetLetGo();
        this.#catchUpTimer ??= setTimeout(() => this.#tellChanged(), wait);
        return;
      }
    }
    this.#tellChanged();
  }

  /** Brings the snapshot up to what the session and the thread hold. */
  #refresh(): void {
    this.#isStale = false;
    const next = this.#build();
    if (!sameSnapshot(this.#snapshot, next)) {
      this.#snapshot = next;
      this.#isUntold = true;
    }
  }

  #tellChanged(): void {
    clearTimeout(this.#catchUpTimer);
    this.#catchUpTimer = undefined;
    if (this.#isStale) {
      this.#refresh();
    }
    if (this.#isUntold) {
      this.#isUntold = false;
      this.#lastTold = Date.now();
      this.#tellEach(this.#listeners, undefined);
    }
    this.#readFilesForCards();
  }

  /**
   * The chat lets a card go without a word when a sync no longer shows it, or to hold another: what this device read for it goes too, so
   * the id starts afresh, and so does a refusal kept under the id. A refusal is of an answer to a card the chat holds: one your Sylo sends
   * for any other id says nothing of a card that opens under that id later.
   */
  #forgetLetGo(): void {
    const approvals = this.#session.approvals;
    for (const kept of [this.#readings, this.#refusals, this.#unconfirmed]) {
      for (const cardId of kept.keys()) {
        if (!approvals.has(cardId)) {
          kept.delete(cardId);
        }
      }
    }
    for (const cardId of [...this.#yesSent, ...this.#resigning.keys()]) {
      if (!approvals.has(cardId)) {
        this.#letYesGo(cardId);
      }
    }
    const routineCards = this.#session.routineCards;
    for (const kept of [this.#routineReadings, this.#routineRefusals]) {
      for (const cardId of kept.keys()) {
        if (!routineCards.has(cardId)) {
          kept.delete(cardId);
        }
      }
    }
  }

  /**
   * The snapshot as the session and the thread stand. Each list or map in it is the last snapshot's own object while what it holds is the
   * same, and so is each approval's and routine card's view, so a screen that reads one part re-renders only when that part changed: a
   * streamed word changes the thread's items and nothing else.
   */
  /** An answer to a question that your Sylo refused is not settled: the card is open again, for the person to answer once more. */
  #unsettleRefused(events: readonly ChatEvent[]): void {
    for (const event of events) {
      if (event.kind === "refused" && event.pending?.frame.type === "card_answer") {
        this.#settled.delete(event.pending.frame.cardId);
      }
    }
  }

  /** The questions this device settled and the approvals it has answered: one fact for every reader of what waits (`ChatSnapshot.settledCards`). */
  #settledSnapshot(approvals: readonly ApprovalView[]): ReadonlySet<string> {
    const settled = new Set(this.#settled);
    for (const view of approvals) {
      if (view.answer.kind === "sending") {
        settled.add(view.cardId);
      }
    }
    if (!sameSet(this.#settledView, settled)) {
      this.#settledView = settled;
    }
    return this.#settledView;
  }

  /** A question's frame: kept as answered, with its choices, once your Sylo says so; forgotten if it opens again. */
  #cardEnded(card: CardFrame): void {
    const known = this.#answeredCards.get(card.cardId);
    if (card.state !== "answered" || card.chosen === undefined) {
      if (known !== undefined) {
        const rest = new Map(this.#answeredCards);
        rest.delete(card.cardId);
        this.#answeredCards = rest;
      }
      return;
    }
    const next = new Map(this.#answeredCards);
    next.delete(card.cardId);
    next.set(card.cardId, card.chosen);
    while (next.size > ANSWERED_CARDS_KEPT) {
      next.delete(next.keys().next().value as string);
    }
    this.#answeredCards = next;
  }

  /** The open sign-in requests this device has not answered, the newest of each task, in the chat its task was started in. */
  #signinAsks(): readonly SigninAsk[] {
    const byRun = new Map<string, SigninAsk>();
    for (const frame of this.#session.signins.values()) {
      if (frame.state !== "open" || this.#session.signinReplyOf(frame.requestId) !== undefined) {
        continue;
      }
      const thread = this.#session.runs.get(frame.runId)?.thread;
      byRun.delete(frame.runId);
      byRun.set(frame.runId, { runId: frame.runId, requestId: frame.requestId, ...(thread === undefined ? {} : { thread }) });
    }
    return [...byRun.values()];
  }

  #build(): ChatSnapshot {
    // undefined only while the constructor builds the first one
    const was = this.#snapshot as ChatSnapshot | undefined;
    const presence = this.#session.presence;
    if (this.#keptMoved) {
      this.#keptMoved = false;
      this.#keptView = new Map(this.#kept);
    }
    const answering = this.#session.answering;
    const routineAnswering = this.#session.routineAnswering;
    this.#forgetLetGo();
    const views = [...this.#session.approvals.values()].map((card) => this.#approvalView(card, answering));
    return {
      items: this.#thread.items(this.#session.pending, this.#reacting, this.#deleting),
      documents: keep(was?.documents, this.#thread.documents, sameItems),
      steps: keep(was?.steps, this.#thread.pendingSteps, sameItems),
      presence: keep(was?.presence, presence, samePresence),
      runs: keep(was?.runs, [...this.#session.runs.values()], sameItems),
      cards: keep(
        was?.cards,
        [...this.#session.cards.values()].filter((card) => !this.#settled.has(card.cardId)),
        sameItems,
      ),
      settledCards: this.#settledSnapshot(views),
      answeredCards: this.#answeredCards,
      approvals: shareEach(was?.approvals, views),
      approvalReceipts: this.#receipts,
      routineCards: shareEach(
        was?.routineCards,
        [...this.#session.routineCards.values()].map((card) => this.#routineView(card, routineAnswering)),
      ),
      confirmCards: keep(was?.confirmCards, [...this.#session.confirmCards.values()], sameItems),
      signinAsks: keep(was?.signinAsks, this.#signinAsks(), sameSigninAsks),
      routineReceipts: this.#routineReceipts,
      routines: this.#session.routines,
      // the session's own map changes in place: the snapshot holds a copy, made again only when it differs
      routinesPausing: was !== undefined && sameMap(was.routinesPausing, this.#session.pausing) ? was.routinesPausing : new Map(this.#session.pausing),
      routinesRenewing: keep(was?.routinesRenewing, this.#session.renewing, sameSet),
      status: this.#status,
      history: this.#historyNow(),
      isOpen: this.#session.isOpen,
      ...(this.#isLinkDown ? { isLinkDown: true as const } : {}),
      isOutdated: this.#session.isOutdated,
      home: this.#home.view,
      ...(this.#session.isCompanion ? { isCompanion: true } : {}),
      ...(this.#session.hasEnded ? { hasEnded: true } : {}),
      isReplying: this.#session.isOpen && (presence?.state === "thinking" || this.#thread.isStreaming),
      notice: this.#notice,
      profile: keep(was?.profile, this.#session.profile, sameProfile),
      appsRecord: keep(was?.appsRecord, this.#session.appsView, sameAppsView),
      hubStatus: keep(was?.hubStatus, this.#session.hubStatus, sameHubStatus),
      prefsView: keep(was?.prefsView, this.#session.prefsView, samePrefs),
      prefsHeld: keep(was?.prefsHeld, heldPrefs(this.#session.prefsRecord), samePrefs),
      erasing: keep(was?.erasing, this.#session.erasing, sameItems),
      deletedMessages: this.#thread.deletedMessages,
      erased: keep(was?.erased, this.#thread.erased, sameItems),
      erasures: keep(was?.erasures, this.#thread.erasures, sameMap),
      historyLagging: this.#session.historyLagging,
      hasSynced: this.#synced,
      isRestored: this.#restored && !this.#synced,
      isSynced: this.#session.isOpen && !this.#session.isSyncing,
      keepsThreads: this.#session.keepsThreads,
      isSyncHeld: this.#session.isSyncHeld,
      threads: this.#keptView,
      threadChanges: this.#threadChanges,
      hosts: this.#session.hosts,
    };
  }
}

/** Whether an event speaks of the person's notes and of nothing the chat's snapshot shows. */
/** An event the snapshot shows nothing of : a step of only these builds no new snapshot. */
function showsNothing(event: ChatEvent): boolean {
  return (
    isOfNotes(event) ||
    isOfRemote(event) ||
    isOfPages(event) ||
    event.kind === "receipt" ||
    event.kind === "dream_answer" ||
    isOfSources(event) ||
    event.kind === "messages_around" ||
    event.kind === "search" ||
    event.kind === "sparks" ||
    event.kind === "picture" ||
    event.kind === "pictures" ||
    event.kind === "home_move" ||
    // the person's lists at their Sylo: told to their own listeners above, shown nowhere in the chat
    event.kind === "contacts" ||
    event.kind === "contacts_page" ||
    event.kind === "contacts_result" ||
    // another person's cards are no part of the conversation: their own listeners draw them
    event.kind === "requests" ||
    event.kind === "thumb" ||
    event.kind === "still" ||
    event.kind === "still_none" ||
    isOfFeed(event) ||
    isOfAttach(event) ||
    isOfIdeas(event) ||
    isOfVoice(event) ||
    isOfKeeping(event) ||
    // a confirm card opening or settling changes what waits on the person where (./asks-by-chat.ts), so it builds a snapshot
    (isOfAutonomy(event) && event.kind !== "confirm_card") ||
    isOfStickers(event) ||
    isOfFiles(event) ||
    event.kind === "artifact_body" ||
    event.kind === "artifact_result" ||
    isOfOnboarding(event) ||
    isOfTodos(event) ||
    event.kind === "reminders" ||
    isOfJournal(event) ||
    event.kind === "diagnostics" ||
    event.kind === "greeting" ||
    event.kind === "view" ||
    event.kind === "view_end" ||
    // a sign-in request opening, ending or answered changes what waits on the person where (./asks-by-chat.ts), so none of its events is among these
    event.kind === "vault_request" ||
    isOfPays(event) ||
    isOfPayWaits(event) ||
    isOfCalls(event) ||
    isOfKeptCalls(event)
  );
}

function isOfSignins(event: ChatEvent): event is SigninEvent {
  return (
    event.kind === "signin" ||
    event.kind === "signin_gone" ||
    event.kind === "signin_released" ||
    event.kind === "signin_sent" ||
    event.kind === "signin_mail" ||
    event.kind === "signin_mail_sent"
  );
}

function isOfRemote(event: ChatEvent): event is RemoteEvent {
  return event.kind === "remote" || event.kind === "remote_not_sent";
}

function isOfNotes(event: ChatEvent): event is NoteEvent {
  return event.kind === "notes" || event.kind === "note" || event.kind === "note_result";
}

/** Whether an event speaks of the person's pages and of nothing the chat's snapshot shows. */
function isOfPages(event: ChatEvent): event is PageEvent {
  return (
    event.kind === "pages" ||
    event.kind === "page" ||
    event.kind === "page_article" ||
    event.kind === "page_shown" ||
    event.kind === "page_result" ||
    event.kind === "page_receipt"
  );
}

/** Whether an event speaks of sources or of a paste brought in and of nothing the chat's snapshot shows. */
function isOfSources(event: ChatEvent): event is SourceEvent {
  return event.kind === "sources" || event.kind === "source" || event.kind === "source_view" || event.kind === "source_import_result";
}

/** Whether an event speaks of the person's feed and of nothing the chat's snapshot shows. */
function isOfFeed(event: ChatEvent): event is FeedEvent {
  return event.kind === "feed" || event.kind === "feed_result" || event.kind === "feed_media";
}

/** Whether an event speaks of the person's attachments' bytes and uploads and of nothing the chat's snapshot shows. */
function isOfAttach(event: ChatEvent): event is AttachEvent {
  return event.kind === "attach_result" || event.kind === "attach_body";
}

/** Whether an event speaks of the person's ideas and of nothing the chat's snapshot shows. */
function isOfVoice(event: ChatEvent): event is VoiceEvent {
  return (
    event.kind === "voice_not_sent" ||
    event.kind === "voice_refused" ||
    event.kind === "voice_text" ||
    event.kind === "voice_clip" ||
    event.kind === "voice_clip_missing"
  );
}

function isOfIdeas(event: ChatEvent): event is IdeasEvent {
  return event.kind === "ideas" || event.kind === "idea_result";
}

/** Whether an event speaks of the person's setting for what their Sylo keeps and of nothing the chat's snapshot shows. */
function isOfAutonomy(event: ChatEvent): event is AutonomyEvent {
  return event.kind === "autonomy" || event.kind === "autonomy_result" || event.kind === "confirm_card";
}

/** What your Sylo says of the person's Music. */
export type MusicEvent = Extract<ChatEvent, { readonly kind: "music" }>;

function isOfFiles(event: ChatEvent): event is FilesEvent {
  return (
    event.kind === "files_page" ||
    event.kind === "file" ||
    event.kind === "file_gone" ||
    event.kind === "folder" ||
    event.kind === "folder_gone" ||
    event.kind === "files_result" ||
    event.kind === "file_put_ack" ||
    event.kind === "usage" ||
    event.kind === "file_body" ||
    event.kind === "locked_page" ||
    event.kind === "lock_pw_result" ||
    event.kind === "lock_open_request" ||
    event.kind === "lock_put_request"
  );
}

function isOfStickers(event: ChatEvent): event is StickersEvent {
  return event.kind === "stickers" || event.kind === "sticker_result";
}

function isOfOnboarding(event: ChatEvent): event is OnboardingEvent {
  return event.kind === "onboarding" || event.kind === "onboarding_answer";
}

function isOfTodos(event: ChatEvent): event is TodosEvent {
  return event.kind === "todos" || event.kind === "todo_result";
}

function isOfJournal(event: ChatEvent): event is JournalEvent {
  return (
    event.kind === "journal" ||
    event.kind === "journal_entry" ||
    event.kind === "journal_summary" ||
    event.kind === "journal_page" ||
    event.kind === "journal_items" ||
    event.kind === "journal_period" ||
    event.kind === "journal_changed" ||
    event.kind === "run_detail" ||
    event.kind === "browser_tasks" ||
    event.kind === "activity_page" ||
    event.kind === "know_how" ||
    event.kind === "details" ||
    event.kind === "journal_result"
  );
}

function isOfKeeping(event: ChatEvent): event is KeepingEvent {
  return event.kind === "keeping" || event.kind === "keeping_result";
}

/** Whether two views of the apps record say the same, or both say nothing. */
function sameAppsView(a: AppsRecord | undefined, b: AppsRecord | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && sameRecord(a, b));
}

/** Whether two accounts of how the Hub tool apps stand say the same, or both say nothing. */
function sameHubStatus(a: HubStatus | undefined, b: HubStatus | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));
}

/** Whether two views of the preferences say the same, or both say nothing. */
function samePrefs(a: PrefsChange | undefined, b: PrefsChange | undefined): boolean {
  return (
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.mepediaGraph === b.mepediaGraph &&
      a.tasksAtOnce === b.tasksAtOnce &&
      a.remoteJournal === b.remoteJournal &&
      a.driveView === b.driveView)
  );
}

/** What a `prefs` frame holds, without its type and time. */
function heldPrefs(frame: PrefsFrame | undefined): PrefsChange | undefined {
  if (frame === undefined) {
    return undefined;
  }
  return {
    ...(frame.mepediaGraph === undefined ? {} : { mepediaGraph: frame.mepediaGraph }),
    ...(frame.tasksAtOnce === undefined ? {} : { tasksAtOnce: frame.tasksAtOnce }),
    ...(frame.remoteJournal === undefined ? {} : { remoteJournal: frame.remoteJournal }),
    ...(frame.driveView === undefined ? {} : { driveView: frame.driveView }),
  };
}

/**
 * Whether two presence frames say the same. Your Sylo repeats its presence when a connection opens or syncs; a repeat is a new object
 * with the same state, label and time, and the chat shows nothing different for it.
 */
function samePresence(a: PresenceFrame | undefined, b: PresenceFrame | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.state === b.state && a.since === b.since && a.label === b.label);
}

/** Whether two profile frames say the same name, character, words and personality: a repeat that only carries a later `at` is the same profile. */
function sameProfile(a: SyloProfileFrame | undefined, b: SyloProfileFrame | undefined): boolean {
  if (a === b) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  const { at: _a, ...rest } = a;
  const { at: _b, ...other } = b;
  return JSON.stringify(rest) === JSON.stringify(other);
}

/** `was` while it holds what `now` holds, so the snapshot's part stays the same object; otherwise `now`. */
function keep<T>(was: T | undefined, now: T, same: (a: T, b: T) => boolean): T {
  return was !== undefined && same(was, now) ? was : now;
}

function sameSigninAsks(a: readonly SigninAsk[], b: readonly SigninAsk[]): boolean {
  return a.length === b.length && a.every((each, at) => each.requestId === b[at]?.requestId && each.thread === b[at]?.thread);
}

/** Whether two lists hold the same objects in the same order. */
function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((each, at) => each === b[at]));
}

function sameMap<K, V>(a: ReadonlyMap<K, V>, b: ReadonlyMap<K, V>): boolean {
  if (a === b) {
    return true;
  }
  if (a.size !== b.size) {
    return false;
  }
  for (const [key, value] of a) {
    if (b.get(key) !== value || !b.has(key)) {
      return false;
    }
  }
  return true;
}

function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
  return a === b || (a.size === b.size && [...a].every((each) => b.has(each)));
}

/** Whether two views say the same: each member the same value, or a plain object (an answer) whose members are. */
function sameView(a: object, b: object): boolean {
  if (a === b) {
    return true;
  }
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) {
    return false;
  }
  return keys.every((key) => {
    const x: unknown = (a as Record<string, unknown>)[key];
    const y: unknown = (b as Record<string, unknown>)[key];
    return x === y || (isPlain(x) && isPlain(y) && Object.keys(x).length === Object.keys(y).length && Object.keys(x).every((inner) => x[inner] === y[inner]));
  });
}

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

/** The new views, each the old one where it says the same, and the old list itself where every one does. */
function shareEach<T extends object>(was: readonly T[] | undefined, now: readonly T[]): readonly T[] {
  if (was === undefined) {
    return now;
  }
  const shared = now.map((view, at) => (was[at] !== undefined && sameView(was[at], view) ? was[at] : view));
  return sameItems(was, shared) ? was : shared;
}

/** Whether every part of two snapshots is the same object or value: then nothing a screen reads changed. */
/**
 * Where a chat's sockets go: wherever the person's own chain says their Sylo lives, the cloud or their computer through a channel (core/home),
 * by a device's chain or, for a companion's chat, by the chain its browser verified against its pin.
 */
function routedSockets(
  options: ChatStoreOptions,
  device: () => HomeDevice | undefined,
  session: ChatSession,
): { readonly home: HomeReach; readonly socket: SocketFactory } {
  const home = new HomeReach({
    device,
    tickets: options.tickets ?? new TicketShelf(),
    pending: () => session.pending,
    minor: PROTOCOL_MINOR,
    client: options.client ?? CLIENT_NAME,
    newId: options.newId ?? randomId,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return { home, socket: home.wrap(options.socket ?? platformSocket) };
}

function sameSnapshot(a: ChatSnapshot, b: ChatSnapshot): boolean {
  const keys = Object.keys(a) as (keyof ChatSnapshot)[];
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}

function sameChanges(a: ReadonlyMap<string, ThreadChange>, b: ReadonlyMap<string, ThreadChange>): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [thread, change] of a) {
    const other = b.get(thread);
    if (other === undefined || other.title !== change.title || other.pinned !== change.pinned || other.archived !== change.archived) {
      return false;
    }
  }
  return true;
}

/** The connection an approval card's action acts through, as a view member: none when the device can't tell. */
function connectionOf(device: ApprovalDevice | undefined, action: string): { readonly connection?: string } {
  const connection = device?.connectionOf?.(action);
  return connection === undefined ? {} : { connection };
}
