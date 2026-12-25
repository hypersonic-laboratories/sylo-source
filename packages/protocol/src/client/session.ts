// The client's side of the client protocol (docs/specs/client-protocol/v1.md), apart from any socket: what to send when a connection opens, what
// each frame from your Sylo changes, and what the person's messages become. The connection feeds it; the client shows its events. Every client
// shares it, the terminal client and the apps, so they speak the protocol alike.

import { decodeBase64url } from "../base64url.ts";
import type { PermissionLevel } from "../connectors/record.ts";
import { parseStrictJson } from "../json.ts";
import { estimateTokens } from "../tokens.ts";
import {
  APPS_MINOR,
  type AppsChange,
  type AppsRecord,
  addsOrChangesSoul,
  applyChange,
  appsSetOf,
  cappedApps,
  DOCK_MINOR,
  emptyAppsRecord,
  HUB_SHOWN_MINOR,
  type HubStatus,
  type Soul,
  sameRecord,
} from "./apps.ts";
import type { ArtifactRef } from "./artifacts.ts";
import { ATTACH_MINOR, type AttachKind, type AttachView, attachMax } from "./attachments.ts";
import { type AttachPart, HeldAttachments } from "./attachments-held.ts";
import type { AuditEvent } from "./audit.ts";
import type { BuiltinSkillsFrame } from "./builtin-skills.ts";
import type { CallRef, CallResultFrame, CallSettings, CallSettingsFrame, EnvelopeFrame, VoiceCloneFrame } from "./call.ts";
import { type CallListenOffer, type CallOp, type HeldCall, HeldCalls } from "./call-held.ts";
import { type CallRecord, type KeptCallOp, type KeptCallOutcome, KeptCalls, type VoiceCloneTake } from "./call-kept.ts";
import { ADVERTISED_CAPS, CAPS_MINOR, type Cap, type Speech, speaks } from "./caps.ts";
import {
  CLIENT_LOG_MINOR,
  type ClientLogApp,
  type ClientLogEntry,
  type ClientLogListFrame,
  type ClientLogPageFrame,
  MAX_CLIENT_LOG_BATCH,
} from "./client-log.ts";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, FrameError, rereadOwn, type WireMessage } from "./codec.ts";
import { PERMISSIONS_MINOR, type PermissionsResultFrame } from "./connector-permissions.ts";
import type {
  ContactList,
  ContactsFrame,
  ContactsPageFrame,
  ContactsResultFrame,
  PeerItemFrame,
  PeerItemsFrame,
  PeerKind,
  PeerResultFrame,
} from "./contacts.ts";
import type { CustomConsentFrame, CustomProposedFrame } from "./custom-connectors.ts";
import { DETAILS_MINOR, type DetailChange, type DetailOpFrame, type DetailsFrame, type DetailsGetFrame, type PersonChange } from "./details.ts";
import type { DriveAppUsage, DrivePart, DrivePlace } from "./drive.ts";
import type { LockedPageFrame, LockPutRequestFrame } from "./drive-locked.ts";
import type { LockPwResultFrame } from "./drive-locked-pw.ts";
import { type FeedOpResult, type FeedView, HeldFeed } from "./feed-held.ts";
import type { FileRef, FolderNode, FolderRef, StorageOverage } from "./files.ts";
import { HeldFiles } from "./files-held.ts";
import type {
  AccountConsentFrame,
  AccountResultFrame,
  ArtifactBodyFrame,
  ArtifactDeleteFrame,
  ArtifactGetFrame,
  ArtifactKeepFrame,
  ArtifactResultFrame,
  ArtifactsListFrame,
  ArtifactsPageFrame,
  AttachResultFrame,
  AutonomyFrame,
  AutonomyLevel,
  AutonomyResultFrame,
  AutonomySetFrame,
  accountReturns,
  CompanionEndReason,
  ConfirmAnswerFrame,
  ConfirmCardFrame,
  DeviceRemovedFrame,
  DevicesFrame,
  DiagnosticsFrame,
  IntentRequestFrame,
  KeepingFrame,
  KeepingResultFrame,
  KeepingSetFrame,
  NoteFrame,
  NoteOpFrame,
  NoteOrSourceOpFrame,
  NoteResultFrame,
  NoteSubject,
  NotesFrame,
  NotesPageFrame,
  RoutineCardFrame,
  RoutineIntentFrame,
  RoutineRefusedFrame,
  RoutineRunEndFrame,
  RoutineRunResultFrame,
  RoutineSetResultFrame,
  RoutinesFrame,
  SessionFrame,
  TaskKeyFrame,
  ViewEndFrame,
  ViewEndReason,
  ViewOfferFrame,
  ViewRefusedFrame,
} from "./frames.ts";
import {
  ACTIVITY_MINOR,
  type AckFrame,
  type ActivityListFrame,
  type ActivityPageFrame,
  type ApprovalCardFrame,
  type ApprovalRefusedFrame,
  type ApproveFrame,
  type AppsFrame,
  ARTIFACTS_MINOR,
  AUDIT_MINOR,
  AUTONOMY_MINOR,
  appsSetFrameSchema,
  BROWSER_TASKS_MINOR,
  BROWSER_VIEW_MINOR,
  type BrowserTasksFrame,
  type BrowserTasksGetFrame,
  type CardAnswerFrame,
  type CardFrame,
  type CatalogueOffer,
  CHAT_SEARCH_MINOR,
  type ChatEntry,
  type ChatFrame,
  type ChatsPageFrame,
  type ClientFrame,
  COMPANION_CONNECT_MINOR,
  COMPANION_VIEW_MINOR,
  type ConnectionsHeldFrame,
  clientFrameSchema,
  type DeclineFrame,
  type DeltaFrame,
  DIAGNOSTICS_MINOR,
  DREAM_MINOR,
  type DreamAnswerResultFrame,
  type ErrorCode,
  type ErrorFrame,
  GREETING_MINOR,
  HIDDEN,
  type HistoryFrame,
  HOST_UNIT_MINOR,
  ID_PATTERN,
  IMPORT_TASK_MINOR,
  JOURNAL_ITEMS_MINOR,
  JOURNAL_MINOR,
  type JournalChangedFrame,
  type JournalDayFrame,
  type JournalEntryFrame,
  type JournalFrame,
  type JournalItemsFrame,
  type JournalItemsGetFrame,
  type JournalListFrame,
  type JournalPageFrame,
  type JournalPeriodFrame,
  type JournalPeriodGetFrame,
  type JournalResultFrame,
  type KeptReactionFrame,
  LABELS_MINOR,
  type ListedConnector,
  type ListedHost,
  LOOK_MINOR,
  MAX_AROUND,
  MAX_LOCALE,
  MAX_PERSON_NAME,
  MAX_PERSONALITY,
  MAX_PERSONALITY_TOKENS,
  MAX_REACTION,
  MAX_RUN_STEPS,
  MAX_SEARCH_QUERY,
  MAX_STICKERS_SEEN,
  MAX_SYLO_NAME,
  MAX_TEXT,
  MAX_THREAD_TITLE,
  MAX_ZONE,
  MESSAGE_DELETE_MINOR,
  MESSAGES_AROUND_MINOR,
  MESSAGES_NEWEST_MINOR,
  type MessageDeletedFrame,
  type MessageFrame,
  type MessagesPageFrame,
  MODEL_LINK_MINOR,
  MODEL_LOCAL_MINOR,
  MODEL_MINOR,
  MODEL_OPENAI_MINOR,
  MUSE_ORIGIN_MINOR,
  NOTE_SUBJECTS_MINOR,
  ONBOARDING_MINOR,
  type OnboardingFrame,
  type OnboardingResultFrame,
  type OnboardingStep,
  type PageFrame,
  type PageReceiptFrame,
  type PagesRebuildResultFrame,
  type PayFrame,
  type PayRequestFrame,
  type PayWaitingFrame,
  PEOPLE_MINOR,
  PERSON_NAME_MINOR,
  PERSONALITY_MINOR,
  PICTURES_MINOR,
  PING_WIRE,
  type PictureFrame,
  type PicturesFrame,
  PREFS_MINOR,
  type PrefsFrame,
  type PresenceFrame,
  type ProfileFrame,
  prefsSetFrameSchema,
  REBUILD_MINOR,
  REBUILD_PROGRESS_MINOR,
  REMOTE_ANY_CLIENT_TYPES,
  REMOTE_FILES_MINOR,
  REMOTE_FOLDERS_MINOR,
  REMOTE_MODELS_MINOR,
  REMOTE_SETUP_MINOR,
  REMOTE_TAIL_MINOR,
  REMOTE_TASKS_MINOR,
  REPLAY_LIMIT,
  REPLY_MINOR,
  REVISE_MINOR,
  type ReceiptFrame,
  type RekeyFrame,
  type RemoteAttachStageFrame,
  type RemoteFileFindFrame,
  type RemoteFileFoundFrame,
  type RemoteFileFrame,
  type RemoteFilePartFrame,
  type RemoteFolderFrame,
  type RemoteFolderListFrame,
  type RemoteFolderOpenFrame,
  type RemoteFoldersFrame,
  type RemoteGrantInfo,
  type RemoteInterruptFrame,
  type RemoteLinesFrame,
  type RemoteListFrame,
  type RemoteMarkFrame,
  type RemoteMarksFrame,
  type RemoteModelListFrame,
  type RemoteModelsFrame,
  type RemoteMovedFrame,
  type RemoteMoveFrame,
  type RemotePeerAllowFrame,
  type RemotePictureFrame,
  type RemoteReadFrame,
  type RemoteResultFrame,
  type RemoteSendFrame,
  type RemoteSessionsFrame,
  type RemoteSetupFrame,
  type RemoteSetupResultFrame,
  type RemoteStartFrame,
  type ReplyTo,
  type ReviseFrame,
  type ReviseResultFrame,
  ROUTINE_SET_MINOR,
  type RunApp,
  type RunDetailFrame,
  type RunDetailGetFrame,
  type RunEndFrame,
  type RunPlace,
  type RunStartFrame,
  type RunStepFrame,
  type RunUpdateFrame,
  type SearchPageFrame,
  type SendFrame,
  type ServerFrame,
  SIGNIN_CODE_MINOR,
  SIGNIN_LINK_MINOR,
  SIGNIN_MINOR,
  type SigninFrame,
  type SigninHold,
  type SigninHoldWord,
  type SigninMailServerFrame,
  type SigninMailState,
  SOURCE_IMPORT_MINOR,
  SOURCES_MINOR,
  type SourceFrame,
  type SourceImportResultFrame,
  type SourceKind,
  type SourceOrigin,
  type SourceRecognition,
  SPARKS_BREAKDOWN_MINOR,
  SPARKS_MINOR,
  type SparksFrame,
  STEP_HISTORY_MINOR,
  STICKERS_MINOR,
  type SteerFrame,
  type StepFrame,
  type StickerClaimFrame,
  type StickerResultFrame,
  type StickersFrame,
  type StickersSeenFrame,
  type SyloProfileFrame,
  type SyloReactionFrame,
  screenId,
  TAPPED_MINOR,
  TASK_KEY_MINOR,
  type ThreadErasedFrame,
  type ThreadFrame,
  TODO_NAME_MINOR,
  TODOS_MINOR,
  type TodoOpFrame,
  type TodoResultFrame,
  type TodosFrame,
  TURN_NAMES_MINOR,
  VIEW_WHY_MINOR,
  type ViewRefusedReason,
  VOICE_MINOR,
  viewShapeSchema,
  type WelcomeFrame,
  withWords,
} from "./frames.ts";
import type { GhostLine, GhostLostFrame, GhostReplyFrame } from "./ghost.ts";
import { HOME_MINOR, type HomeMoveFrame } from "./home.ts";
import type { HubDataFrame, HubStateFrame } from "./hub-live.ts";
import { HeldIdeas, type IdeaOpResult, type IdeasView } from "./ideas-held.ts";
import { historyProblem, pasteProblem, splitHistory, splitPaste } from "./imports.ts";
import { type KeepingProblem, type KeepingSetting, keepingProblem } from "./keeping.ts";
import type { KnowHowForgetFrame, KnowHowFrame, KnowHowGetFrame } from "./know-how.ts";
import { KNOW_HOW_MINOR } from "./know-how.ts";
import { HeldLocked } from "./locked-held.ts";
import type { LookBrief, LookRecipeResultFrame } from "./look-recipe.ts";
import type { MessageState } from "./message-states.ts";
import type {
  LinkProvider,
  ModelChoice,
  ModelCode,
  ModelLinkFrame,
  ModelLinkGiveFrame,
  ModelProvider,
  ModelResultFrame,
  ModelSetFrame,
  ModelSettingsFrame,
  ModelSource,
} from "./model.ts";
import type { MUSIC_CLIENT_TYPES, MUSIC_SERVER_TYPES } from "./music.ts";
import {
  type ForgottenSource,
  HeldNotes,
  type ImportTask,
  importTaskProblem,
  type NotesStatus,
  type NotesView,
  namesNote,
  noteTextProblem,
  noteTopicProblem,
  type RemovedNotes,
} from "./notes.ts";
import { HeldPages, type PageEditTarget, type PageOpResult, type PageRead, type PagesView, type PageWhich } from "./pages.ts";
import { HeldPays, type PayAnswer, type PayStopView } from "./pay-held.ts";
import { MAX_PICTURE_GET } from "./pictures.ts";
import type {
  AppActivityFrame,
  AppGrantFrame,
  AppGrantsFrame,
  AppResultFrame,
  AppRoutinesFrame,
  AppSecretsFrame,
  BundleDataFrame,
  BundlesFrame,
} from "./pod-bundles.ts";
import type { PodLoginCopyFrame, PodLoginPutFrame, PodLoginsFrame } from "./pod-logins.ts";
import { type HeldFrame, PREAPPROVAL_MINOR, type PreapprovalItem, type PreapprovalResultFrame } from "./preapproval.ts";
import { mergePrefs, type PrefsChange, prefsShown, TASKS_AT_ONCE_MINOR } from "./prefs.ts";
import type { RebuildWhy } from "./rebuild.ts";
import { REMINDER_ID, REMINDERS_MINOR, type RemindersFrame } from "./reminders.ts";
import {
  isPeersReason,
  type PeersReason,
  type RequestActFrame,
  type RequestEvidenceGetFrame,
  type RequestsGetFrame,
  type RequestsServerFrame,
  speaksRequests,
} from "./requests.ts";
import { HeldSources, type SourceRead, type SourcesView } from "./sources.ts";
import { MAX_STICKER_ID, STICKER_ID } from "./stickers.ts";
import { STILL_MINOR, type StillFrame, type StillNoneFrame, THUMB_MINOR, type ThumbFrame } from "./thumbs.ts";
import { cleanTodoName, MAX_TODO_ORDER, TODO_ID, TODO_ORDER_KEY } from "./todos.ts";
import type { UncensoredFrame } from "./uncensored.ts";
import { VAULT_REQUEST_MINOR, type VaultAnswerFrame, type VaultRequestFrame } from "./vault-requests.ts";
import { VISIBILITY_MINOR } from "./visibility.ts";
import { type CustomWord, type VoiceAudioCode, type VoiceFormat, type VoiceResultCode, wordsProblem } from "./voice.ts";
import { HeldVoice, type VoiceProblem, type VoiceTake } from "./voice-held.ts";
import type { WorkSource } from "./work-source.ts";

/** What this device said to a sign-in request: its fill seal (`answer`) or "Not now" (`decline`). */
export type SigninReplyKind = "answer" | "decline";
/** How an answer was given, for the card's own words once it is kept across a restart: no secret, never what was typed. */
export type SigninHow = "saved" | "seed" | "typed";
/**
 * What a saved login or seed answer remembers of the person's choice for its one request, so the answer can be sealed again when its seal runs out before
 * the request is settled (rule 594): `item`, the id of the login or seed they chose; `exp`, when the seal the answer holds stops being good; and `checked`,
 * when their check passed, which bounds the sealing again to the hour that check covers (rule 593); and `byItself`, set when the device answered with no tap
 * as the level allows, so that every later seal of it is held to the level again (rule 593). Ids, times and one mark; no secret.
 */
export type SigninKept = { readonly item?: string; readonly exp: number; readonly checked: number; readonly byItself?: true };
/**
 * What this device kept of its reply to a sign-in request: its kind, how an answer was given, and the frame itself; `kept`, the choice behind an answer
 * for the one request it was given to; and `request`, the request as the server last said it (every member of its `signin`, none of them a secret), so an
 * app opened with no connection draws the card as sent (rule 594).
 */
export type SigninReply = {
  readonly kind: SigninReplyKind;
  readonly how?: SigninHow;
  readonly wire: string;
  readonly kept?: SigninKept;
  readonly request?: SigninFrame;
};
/** Whether `now` is the request `seen` was, in every member that decides where a seal made for it would go: the box's key, the frame and the page. */
function sameRequest(seen: SigninFrame, now: SigninFrame): boolean {
  return (
    seen.requestId === now.requestId &&
    seen.runId === now.runId &&
    seen.fill === now.fill &&
    seen.key === now.key &&
    seen.signed === now.signed &&
    seen.grant === now.grant &&
    seen.origin === now.origin &&
    seen.top === now.top &&
    seen.field === now.field
  );
}
/** The answer held for an open request whose seal has run out, with the choice behind it and whether the request is still the one answered. */
export interface SigninStale {
  readonly how: SigninHow | undefined;
  readonly kept: SigninKept | undefined;
  readonly same: boolean;
}
/** A seal is sent again by its device when it has less than this long to run: the box opens it after its network time. */
const SEAL_MARGIN_MS = 15_000;

/**
 * The device's half of a sealed Sylo (rules 45 to 49): a `session` signed for the activation `activationKey` names, with its keys sealed to it,
 * or undefined when the device can't sign one now. A client without one speaks only to a Sylo that keeps nothing sealed.
 */
export interface SessionSigner {
  /**
   * A signer whose key answers after a while (the phone's hardware key) returns a promise: the connection awaits it off this thread and
   * hands the answer back to `signed`, which sends it only if that connection and activation key are still the current ones.
   */
  session(activationKey: string): SessionFrame | Promise<SessionFrame | undefined> | undefined;
  /**
   * A sub-intent naming `scope` for the activation `activationKey` names, with its keys sealed to it (rules 102 and 103), or undefined when the
   * device won't sign one now: by its own policy, it signs for some scopes without asking the person. `confirmed` says the person has just passed the device's own check
   * for this very sub-intent (`ChatSession.grantVaultMake`): a bare `intent_request` never says it, so a scope the device signs only on that check is refused to one.
   * `reason` is why the scope `peers` is asked for (rule 1170), and comes with that scope alone: the session says it with what the device signed.
   */
  subIntent?(activationKey: string, scope: string, confirmed?: true, reason?: PeersReason): SessionFrame | Promise<SessionFrame | undefined> | undefined;
}

/**
 * A connection's proofs of a server a person runs for themselves (client protocol, capability `server_proof`, rules 1168 and 1169), made and checked by the
 * device's crypto core: this session only carries their bytes and acts on the core's answer, comparing nothing itself.
 */
export interface ServerProofs {
  /**
   * A proven connection's nonce (`connected` with `serverProof`), base64url, which the core drew and keeps until `closed`: `hello` carries it with
   * `server_proof`, and the connection's `welcome` and each `rekey` must then carry a proof for it. Undefined where the core drew none: the connection is
   * then taken no more than one whose proof failed. Never asked for a connection that is not proven, whose `hello` is as it always was.
   */
  opened(): string | undefined;
  /**
   * The core's check of a `welcome`'s or a `rekey`'s proof for the activation key object it carries (crypto objects spec, rule 364): what the device
   * signs for that activation next is sealed to the activation this check proved (rule 369). The code is the core's.
   */
  check(activationKey: string, proof: string): { readonly ok: true } | { readonly ok: false; readonly code: string };
  /** The connection closed: its nonce and every activation its proofs proved go with it. */
  closed(): void;
}

/** A signature a step asked for and has not got yet: `pending` settles with the frame (undefined when the device won't sign), which goes back through `signed(token, …)`. */
export interface AskedSign {
  readonly token: number;
  readonly pending: Promise<SessionFrame | undefined>;
}

/** Where the browser comes back to after a provider's consent page: the web app, or the native apps (rule 105). */
export type AccountReturn = (typeof accountReturns)[number];

/**
 * The minor this session speaks in `hello`, `CAPS_MINOR`, the last: the numeric minors closed there (specs README, Versions), so it never changes again. What a
 * change to the wire adds from here is a capability named in `caps.ts`, which the session says in `hello.caps`, learns from `welcome.caps` and gates on with
 * `speaks` (`speech`). Each gate below it is in `CAPS` with the minor that added it.
 */
export const SESSION_MINOR = CAPS_MINOR;
// What an op may carry that only a connection of `SOURCES_MINOR` takes (rules 371 and 382).
const WEIGHT_OP_MEMBERS = ["sensitive", "importance", "faded"] as const;

/**
 * What refusing a proven connection's `hello` means the server can't prove it (rule 1169): `invalid_frame`, a server that doesn't know `serverNonce` or `caps`
 * (rule 246). Any other refusal goes the way of a lost connection, whose next socket takes a proof and a nonce of its own.
 */
const UNPROVABLE_HELLO: readonly string[] = ["invalid_frame"];
/** The minor that brought routines (rules 111 to 120). */
const ROUTINES_MINOR = 4;
/** The minor that brought running a routine now (rules 132 to 136). */
const RUN_NOW_MINOR = 6;
/** The minor that brought the person's notes (rules 137 to 153). */
const NOTES_MINOR = 7;
/** The minor that brought the person's setting for what their Sylo keeps (rules 155 to 165). */
const KEEPING_MINOR = 9;
/** How long a client goes on sending an op your Sylo hasn't answered: half the time your Sylo remembers one it did (rule 148). */
export const NOTE_OP_GIVE_UP_MS = 12 * 60 * 60_000;

/** The `remote_*` requests kept as waiting for an answer, at most: the oldest are forgotten (their wait ends by its own timeout). */
const MAX_REMOTE_ASKED = 256;
/** A signed approval in base64url: at most 2048 bytes (the `approve` frame's rule). */
const APPROVAL_TEXT = /^[A-Za-z0-9_-]{1,2731}$/;
/** The most approval cards a session keeps open: their frames carry whole action objects. */
const MAX_APPROVALS = 64;
/** The most ends of moves a connection not open yet keeps to send at its welcome (rule 959): a page ends one, or one and the move before it. */
const MOVES_WAITING = 4;
/** A signed routine intent or renewal in base64url: at most 4096 bytes (the `routine_intent` frame's rule). */
const ROUTINE_INTENT_TEXT = /^[A-Za-z0-9_-]{1,5462}$/;
/** A routine's id (the crypto objects spec, rule 29), and an intent's id in base64url (32 bytes). */
const ROUTINE_ID = /^[A-Za-z0-9_-]{22}$/;
const INTENT_ID = /^[A-Za-z0-9_-]{43}$/;
/** An id of the client protocol's Terms. */
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** How long what a client kept of what is open, with no time of its own (a run, a choice card), is drawn without a connection: a day. */
export const OPEN_KEEP_MS = 24 * 60 * 60 * 1000;

/** The kinds of frame a client keeps of what is open (`keepableOpen`), and takes back with nothing else (`restoreOpen`). */
const OPEN_KINDS: ReadonlySet<ServerFrame["type"]> = new Set(["hosts", "run_start", "run_update", "card", "confirm_card", "vault_request", "signin", "pay"]);

/** `value` as the codec reads a frame of a kept kind off the wire, or undefined: what it would refuse, or any other kind, is not taken. */
function keptOpenFrame(value: unknown): ServerFrame | undefined {
  if (typeof value !== "object" || value === null || !OPEN_KINDS.has(Reflect.get(value, "type") as ServerFrame["type"])) {
    return undefined;
  }
  try {
    const decoded = rereadOwn(value as ServerFrame);
    return decoded.ok && OPEN_KINDS.has(decoded.frame.type) ? decoded.frame : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `value` as one of the person's messages a client kept unsent across a restart (`pending`, `restorePending`), or undefined: its frame read as the codec reads
 * one off the wire, so nothing the codec would refuse rides through, with the words the person sees and the chat it was written in.
 */
export function keptPending(value: unknown): Pending | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { frame, text, thread } = value as Record<string, unknown>;
  if (typeof text !== "string" || (thread !== undefined && typeof thread !== "string") || typeof frame !== "object" || frame === null) {
    return undefined;
  }
  let decoded: ReturnType<typeof decodeClientFrame>;
  try {
    decoded = decodeClientFrame(encodeClientFrame(frame as ClientFrame));
  } catch {
    return undefined;
  }
  if (!decoded.ok || (decoded.frame.type !== "send" && decoded.frame.type !== "steer" && decoded.frame.type !== "card_answer")) {
    return undefined;
  }
  return { frame: decoded.frame, text, ...(thread === undefined ? {} : { thread }) };
}

/** A request kept beside the person's word (rule 594): the still open `signin` of exactly that request, read by the frame codec; undefined for anything else. */
function keptRequest(requestId: string, request: unknown): SigninFrame | undefined {
  let decoded: ReturnType<typeof decodeServerFrame>;
  try {
    // Written as the server writes it for this build and read as a client reads it: what the codec would refuse is not kept.
    decoded = rereadOwn(request as ServerFrame);
  } catch {
    return undefined;
  }
  return decoded.ok && decoded.frame.type === "signin" && decoded.frame.requestId === requestId && decoded.frame.state === "open" ? decoded.frame : undefined;
}
/** The choice a previous launch kept behind an answer (`SigninKept`): ids and times of the right kind; undefined for anything else. */
function keptChoice(value: unknown): SigninKept | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { item, exp, checked, byItself } = value as Record<string, unknown>;
  if (typeof exp !== "number" || typeof checked !== "number" || (item !== undefined && (typeof item !== "string" || item.length === 0 || item.length > 200))) {
    return undefined;
  }
  return { ...(item === undefined ? {} : { item: item as string }), exp, checked, ...(byItself === true ? { byItself: true as const } : {}) };
}
// A query of white space alone, as rule 509 counts white space.
const ALL_WHITE_SPACE = /^\p{White_Space}*$/u;
/** The most routine cards a session keeps open. */
const MAX_ROUTINE_CARDS = 64;

/**
 * The minor from which a Sylo knows an op at all (rules 196, 367, 448 and 466): filing an import, forgetting a source, bringing in a paste and deleting
 * its words are nothing an older one knows, and no part of them goes.
 */
function minorOfOp(frame: NoteOrSourceOpFrame): number {
  switch (frame.type) {
    case "notes_label":
      return LABELS_MINOR;
    case "source_forget":
      return SOURCES_MINOR;
    case "source_import":
    case "source_delete":
    case "source_resume":
      return SOURCE_IMPORT_MINOR;
    default:
      return 0;
  }
}

/** A note's subjects as an op carries them: `about` with each name and kind and nothing else, or nothing for none (rule 182). */
function subjectsOf(about: readonly NoteSubject[] | undefined): { readonly about?: NoteSubject[] } {
  return about === undefined || about.length === 0 ? {} : { about: about.map(({ name, kind }) => ({ name, kind })) };
}

/** Not the exact keepalive text, so the runtime can't answer it alone: your Sylo answers it after everything sent before it, the sync included. */
export const BARRIER_WIRE = '{"v":1,"type":"ping" }';
const TYPING_EVERY_MS = 1000;
const MAX_STREAMS = 8;
const MAX_STREAM_LENGTH = 4 * MAX_TEXT;
/** The most runs that haven't ended a session follows: your Sylo runs a few at once, so only a server gone wrong passes it (`run_dropped`). */
export const MAX_RUNS = 64;

export type PersonFrame = SendFrame | SteerFrame | CardAnswerFrame;

/**
 * An op kept until your Sylo answers it (rule 148): when it was first sent, and whether it went again after a session this device sent.
 * `giveUpAt` is the time its sender set to give it up, words and all, answered or not (rule 174).
 */
/** A profile this device set (rules 51 and 236): `personName` only when it set what the person would like to be called, `null` taking it away. */
interface WantedProfile {
  readonly name: string;
  readonly character: string;
  readonly personName?: string | null;
  readonly words?: readonly CustomWord[];
  /** Your Sylo's personality (rule 615): a text sets it, `null` returns it to the default. */
  readonly personality?: string | null;
}

interface KeptNoteOp {
  readonly frame: NoteOrSourceOpFrame;
  readonly sentAt: number;
  readonly giveUpAt?: number;
  waiting: "result" | "keys";
  triedSession: boolean;
}

/**
 * What the sender of an op sets beside it. `giveUpAt`: the time, by the session's clock, from which the session no longer keeps the op:
 * until when the sender promised to hold the words it carries, as for a put-back (rule 174). Without it rule 148's twelve hours hold.
 */
export interface OpOptions {
  readonly giveUpAt?: number;
}

/** An `autonomy_set` kept until your Sylo answers it (rule 225), as a `keeping_set` is. */
interface KeptAutonomySet {
  readonly frame: AutonomySetFrame;
  readonly sentAt: number;
  waiting: "result" | "keys";
  triedSession: boolean;
}

/**
 * What a client shows of the person's autonomy level (rule 224). `offline`: no open connection. `unsupported`: the connection's Sylo is an
 * older one, which sends none: the level isn't available there, and isn't `proactive` for all the client knows. `waiting`: this connection
 * has read no `autonomy` yet. `unavailable`: your Sylo can't read the level it keeps, and acts as under `conservative` (rule 227); a
 * `setAutonomy` at `version` writes it anew. `set`: the level chosen, `level`, and the level your Sylo acts at, `acts`, which differ for
 * `transcendence` until its envelope exists: a screen says so wherever they differ.
 */
export interface AutonomyView {
  readonly state: "offline" | "unsupported" | "waiting" | "unavailable" | "set";
  /** With `set` and `unavailable`: what a `setAutonomy` names, with `store`. */
  readonly version?: number;
  readonly store?: string;
  /** With `set`. */
  readonly level?: AutonomyLevel;
  /** With `set` and `unavailable`: what your Sylo does. */
  readonly acts?: AutonomyFrame["acts"];
  /**
   * With `set` at `transcendence`, told to a client whose `hello.client` carries `ACTS_FIRST_MARK`: whether the level was chosen with the wording
   * that says Sylo acts first and tells after. `false`: it was chosen under the older wording and your Sylo still asks first, until the person chooses it again.
   */
  readonly actsFirst?: boolean;
  /** When it was last set; absent until it ever was. */
  readonly at?: number;
  /** The changes this device sent that your Sylo hasn't answered, by `opId`. */
  readonly ops: ReadonlyMap<string, { readonly level: AutonomyLevel; readonly version: number; readonly waiting: "result" | "keys" }>;
}

/** What became of a change of the level this device made (rule 225), told as a change of the setting is (`KeepingSetResult`). */
export interface AutonomySetResult {
  readonly opId: string;
  readonly outcome: "done" | "refused" | "offline" | "unknown";
  readonly code?: string;
}

/** A `keeping_set` kept until your Sylo answers it (rule 158), as an op on the notes is. */
interface KeptKeepingSet {
  readonly frame: KeepingSetFrame;
  readonly sentAt: number;
  waiting: "result" | "keys";
  triedSession: boolean;
}

/**
 * What a client shows of the person's setting for what their Sylo keeps (rule 157). `offline`: no open connection. `unsupported`: the
 * connection's Sylo is an older one, which sends none: the screen says the setting isn't available there. `waiting`: this connection has
 * read no `keeping` yet, as while a sealed Sylo holds no keys. `unavailable`: your Sylo can't read the setting it keeps (rule 162); a
 * `setKeeping` at `version` writes it anew. `set`: the setting, as the latest `keeping` gave it. Nothing but `set` is ever shown as a setting.
 */
export interface KeepingView {
  readonly state: "offline" | "unsupported" | "waiting" | "unavailable" | "set";
  /** With `set` and `unavailable`: what a `setKeeping` names. */
  readonly version?: number;
  /**
   * With `set` and `unavailable`, from a Sylo that says it: the marker of the store `version` counts in (rule 176). Whoever draws the
   * setting keeps it with the version, and hands both to `setKeeping`.
   */
  readonly store?: string;
  /** With `set`. */
  readonly setting?: KeepingSetting;
  /** When it was last set; absent until it ever was. */
  readonly at?: number;
  /** The changes this device sent that your Sylo hasn't answered, by `opId`. */
  readonly ops: ReadonlyMap<string, { readonly setting: KeepingSetting; readonly version: number; readonly waiting: "result" | "keys" }>;
}

/**
 * What became of a change of the setting this device made (rule 158). `done`: the setting is as asked. `refused` with `changed`: it was
 * changed meanwhile, and the view holds the setting as it is. `offline`: it wasn't sent, as no connection that takes it was open.
 * `unknown`: sent and never answered, so the view says, once it is current. A `refused` with `stale` may be this client's own: the
 * change was drawn under the marker of a store your Sylo no longer has (rule 176).
 */
export interface KeepingSetResult {
  readonly opId: string;
  readonly outcome: "done" | "refused" | "offline" | "unknown";
  readonly code?: string;
}

/**
 * Which notes to remove: these, each at the version of the copy the person saw, which can be put back for ten minutes; or for good, an
 * import's, or every note up to an id (rules 144 and 145).
 */
export type NotesTarget =
  | { readonly notes: readonly { readonly note: number; readonly version: number }[] }
  | { readonly batch: string }
  | { readonly through: number };

/**
 * What became of an op this device made (rules 143 to 148). `done` and `refused` are your Sylo's answer, with what its `note_result` held.
 * `offline`: it wasn't sent, as no connection that takes notes was open, and nothing changed. `unknown`: it was sent and never answered, so
 * the change may or may not have been made; the list says which, once it is current. A `refused` with `stale` may be this client's own: the
 * op named a note of a store your Sylo no longer has (rule 138).
 *
 * An op given up at the time its sender set is told `unknown` then, and may be told once more: when your Sylo's answer still comes on the
 * connection the op last went on, it is passed on as it is, though the session kept nothing of the op but its id (rule 174).
 */
export interface NoteOpResult {
  readonly opId: string;
  readonly outcome: "done" | "refused" | "offline" | "unknown";
  readonly code?: string;
  readonly notes?: readonly number[];
  readonly count?: number;
  readonly same?: number;
  readonly leftOut?: number;
  /** A filing's, beside `count` (the batch's notes that name a subject): the subjects they are under, the subjects the notes kept name now, and the lines it couldn't read. */
  readonly subjects?: number;
  readonly inUse?: number;
  readonly missed?: number;
}

/**
 * What became of a part of a paste this device sent (rules 449 to 451): as an op's result is told, with what the `source_import_result` held. `import` and
 * `part` say which part the op was, when the session still kept it; `received` is how many different parts of the import your Sylo holds, and `source`
 * (under `store`) the source it made once it held them all.
 */
export interface ImportOpResult {
  readonly opId: string;
  readonly outcome: "done" | "refused" | "offline" | "unknown";
  readonly code?: string;
  readonly import?: string;
  readonly part?: number;
  readonly received?: number;
  readonly source?: string;
  readonly store?: string;
}

/** One of the person's messages your Sylo hasn't acknowledged: resent with the same id on each new connection until it is. */
export interface Pending {
  readonly frame: PersonFrame;
  /** What the person sees for it: their text, or the labels of the options they picked. */
  readonly text: string;
  /**
   * The chat it was made in: a side chat's id, absent for the main chat. Set once when the message is made, so a row drawn for it (sending,
   * refused, offline) and the dots that wait for its answer stand in that chat. A `card_answer` frame names none, so it takes its card's.
   */
  readonly thread?: string;
}

export interface Run {
  readonly runId: string;
  readonly title: string;
  readonly state: "running" | "waiting";
  readonly label?: string;
  /** The side thread of the turn that started it; absent for the main thread (rule 55). */
  readonly thread?: string;
  /** When it started, by your Sylo's clock (`run_start`'s `at`). */
  readonly startedAt: number;
  /** How far along it is, 0 to 100, the highest heard (rule 277); absent when it has no bar. */
  readonly progress?: number;
  /** What it was asked to do, for the person (rule 278). */
  readonly brief?: string;
  /** What kind of run it is (rule 279); absent is a task. */
  readonly kind?: RunKind;
  /** Its latest steps, oldest first, each as last heard (rules 280 and 281); at most `MAX_RUN_STEPS`. */
  readonly steps?: readonly RunStep[];
  /** A browser task's site, the host its page is on, as its last update named it (rule 504). */
  readonly site?: string;
  /** A browser task asks the person to take over (rule 342), as its last update said. */
  readonly handover?: true;
  /** Its hand-over waits on a request only a full device's Vault answers (rule 915), as its last update said. */
  readonly vault?: true;
  /** Whether a full device that can answer that request is connected to your Sylo (capability `vault_holder`), as its last update said; `false` means none is, and the step says so at once. */
  readonly holder?: boolean;
  /** What the full devices said of that request (capability `signin_hold`): `waiting`, `answering`, or `needs_you` with the one word that says why; absent from an edge that does not say it. */
  readonly hold?: SigninHold;
  /** The sign-in waits on the person to type a code (capability `signin_code_ask`): `texted` to their phone, or `missing` from every inbox, as its last update said. */
  readonly codeAsk?: "texted" | "missing";
  /** The person holds a browser task's browser (rule 341), as its last update said. */
  readonly control?: "person";
  /** The screen that holds it (capability `screen_holds`), as the same update said; set and cleared with `control`, absent for a hold that does not name its screen. */
  readonly heldBy?: string;
  /** The host a browser task runs on, when it is the person's own Chrome: the id of the `hands` grant it was paired under, as its last update said. */
  readonly hostId?: string;
  /**
   * The browser a browser task is in (rule 766), as its updates said it: kept once told, so an update with none leaves it. Absent while no update has said, which a screen
   * words neutrally and never as the cloud.
   */
  readonly place?: RunPlace;
  /** A browser task that opened the person's browser for them (rule 505), as its last update said. */
  readonly open?: true;
  /** The emoji your Sylo picked for it (rule 692), as its start said. */
  readonly emoji?: string;
  /** Where it came from (rule 1029), as its start said; absent reads as the conversation, by the person. */
  readonly source?: WorkSource;
  /** The turn that started it (rule 172, capability `reply_tasks`), as its start said; absent for a routine, an app, an import or a helper, and on a server without it. */
  readonly turn?: string;
  /** The message that opened the reply it was started in (rule 172, capability `reply_opener`), as its start said; absent when none had been written, and on a server without it. */
  readonly opener?: string;
  /** The document a lab page job owns (rule 172, capability `run_page`), as its start said: its card shows on the task's chip while no message carries it. */
  readonly page?: string;
  /** The app the task is making (rule 172, capability `run_app`), as its start, last update or end said: the chat draws the app in place of the task's chip. */
  readonly app?: RunApp;
  /** The helper this one works for (rule 633), as its start said. */
  readonly parent?: string;
  /** What a helper waiting on the person asks (rule 633), as its last update said; gone once it goes on. */
  readonly question?: string;
  /** The Sparks it has used so far, its own cost alone, as each helper it starts reports its own (rule 634), the highest heard. */
  readonly sparks?: number;
  /** The helper's own account of what happened (rule 874), on the run of a `run_end` event when its end carried one; a run still going has none. */
  readonly debrief?: string;
}

/** What the task kept for the person at its end, as the frame carries it (rule 634), as members to spread. */
function taskEndOf(frame: Pick<RunEndFrame, "next" | "notes" | "blockers">): {
  next?: readonly string[];
  notes?: readonly string[];
  blockers?: readonly string[];
} {
  return {
    ...(frame.next === undefined ? {} : { next: frame.next }),
    ...(frame.notes === undefined ? {} : { notes: frame.notes }),
    ...(frame.blockers === undefined ? {} : { blockers: frame.blockers }),
  };
}

/** What a browser task's update says it waits on the person for: a hand-over, one a device's Vault answers, or the person's hold of its browser (rules 341, 342 and 915). */
/** What a run waits on, as one key: the same key before and after means the same wait still stands (a hand-over, the person holding the browser, or a request for the Vault). */
function waitOf(run: Pick<Run, "handover" | "control" | "vault">): string {
  return [run.handover === true ? "handover" : "", run.control === undefined ? "" : "control", run.vault === true ? "vault" : ""].join("|");
}

function waitMembers(frame: RunUpdateFrame): Pick<Run, "handover" | "vault" | "holder" | "hold" | "codeAsk" | "control" | "heldBy"> {
  return {
    ...(frame.handover === undefined ? {} : { handover: frame.handover }),
    ...(frame.vault === undefined ? {} : { vault: frame.vault }),
    ...(frame.holder === undefined ? {} : { holder: frame.holder }),
    ...(frame.hold === undefined ? {} : { hold: frame.hold }),
    ...(frame.codeAsk === undefined ? {} : { codeAsk: frame.codeAsk }),
    ...(frame.control === undefined ? {} : { control: frame.control }),
    ...(frame.heldBy === undefined ? {} : { heldBy: frame.heldBy }),
  };
}

/** Where a run is after `frame` (rule 766): told once and kept, so an update with no `place` leaves the place held, and the host with it unless the frame names one. */
function whereAfter(known: Run, frame: RunUpdateFrame): { readonly hostId: string | undefined; readonly place: RunPlace | undefined } {
  const place = frame.place ?? known.place;
  return { place, hostId: frame.hostId ?? (place === "chrome" && known.place === "chrome" ? known.hostId : undefined) };
}

function whereMembers(where: { readonly hostId: string | undefined; readonly place: RunPlace | undefined }): Pick<Run, "hostId" | "place"> {
  return { ...(where.hostId === undefined ? {} : { hostId: where.hostId }), ...(where.place === undefined ? {} : { place: where.place }) };
}

/** Whether `frame` tells a run as held `known` nothing new, with the progress and Sparks the held run would have after it (rules 277 and 634). */
/** The run as its end leaves it: the helper's own account (rule 874) and the app the task made or failed to make (rule 172) when the end carried them. */
function endedRun(run: Run, frame: RunEndFrame): Run {
  if (frame.debrief === undefined && frame.app === undefined) {
    return run;
  }
  return { ...run, ...(frame.debrief === undefined ? {} : { debrief: frame.debrief }), ...(frame.app === undefined ? {} : { app: frame.app }) };
}

/** Whether two sayings of the app a task is making are the same. */
function sameApp(a: RunApp | undefined, b: RunApp | undefined): boolean {
  return a?.id === b?.id && a?.state === b?.state && a?.why === b?.why;
}

function sameUpdate(
  known: Run,
  frame: RunUpdateFrame,
  progress: number,
  sparks: number,
  where: { readonly hostId: string | undefined; readonly place: RunPlace | undefined },
): boolean {
  return (
    known.state === frame.state &&
    known.label === frame.label &&
    progress === (known.progress ?? -1) &&
    sparks === (known.sparks ?? -1) &&
    known.site === frame.site &&
    known.hostId === where.hostId &&
    known.place === where.place &&
    known.handover === frame.handover &&
    known.vault === frame.vault &&
    known.holder === frame.holder &&
    known.hold?.state === frame.hold?.state &&
    known.hold?.why === frame.hold?.why &&
    known.codeAsk === frame.codeAsk &&
    known.control === frame.control &&
    known.heldBy === frame.heldBy &&
    known.open === frame.open &&
    known.question === frame.question &&
    (frame.title === undefined || frame.title === known.title) &&
    (frame.app === undefined || sameApp(known.app, frame.app))
  );
}

/** A view of a browser task this connection was offered (rules 339 and 340): what its stream is reached with, held in memory only (rule 346). */
export type ViewOffer = Pick<ViewOfferFrame, "view" | "runId" | "session" | "expires" | "ice" | "iceExpires" | "sealed" | "hands" | "pictures">;

/** One step of a run (rule 280). */
export type RunStep = Pick<RunStepFrame, "stepId" | "state" | "label" | "at" | "kind" | "site" | "detail" | "words" | "call" | "result">;
export type RunKind = NonNullable<RunStartFrame["kind"]>;

/** `card_changed`: the card came again changed while it was open, so nothing is signed under it (rules 96 and 113). */
export type InputProblem = "empty" | "too_long" | "malformed" | "no_run" | "no_card" | "bad_choice" | "card_changed" | "no_attachments" | KeepingProblem;

/** What the person changed about a side thread (rules 89 to 93): its title, whether it's pinned, whether it's archived; at least one. */
export interface ThreadChange {
  readonly title?: string;
  readonly pinned?: boolean;
  readonly archived?: boolean;
}

/** The Music frames a device sends and the ones it is told (`music.ts`). */
export type MusicClientFrame = Extract<ClientFrame, { readonly type: (typeof MUSIC_CLIENT_TYPES)[number] }>;
export type MusicServerFrame = Extract<ServerFrame, { readonly type: (typeof MUSIC_SERVER_TYPES)[number] }>;

export type ChatEvent =
  | { readonly kind: "welcome"; readonly latestSeq: number; readonly isReset: boolean }
  /**
   * A companion's connection waits for its proof (rule 250): the `companion` frame `prove` sends, for the activation `activationKey` names
   * and this connection's `challenge`. Nothing else goes until it does.
   */
  | { readonly kind: "challenge"; readonly activationKey: string; readonly challenge: string }
  /**
   * Your Sylo didn't open a companion's connection (rule 251), and closes it: with `unavailable` the browser tries again later; any other
   * code ends its login, and the session connects no more (`hasEnded`).
   */
  | { readonly kind: "companion_refused"; readonly code: string }
  /** The grant a companion's connection was opened under ended (rule 255): the browser forgets its login, and the session connects no more. */
  | { readonly kind: "companion_end"; readonly reason: CompanionEndReason }
  /** The device list as your Sylo keeps it (rule 256): ids, counts and times, which a device names and places from its sealed records. */
  | { readonly kind: "devices"; readonly devices: DevicesFrame }
  /** The newest head no longer lists the device whose session intents this connection sent (rule 258): the session connects no more. */
  | { readonly kind: "device_removed"; readonly removed: DeviceRemovedFrame }
  | { readonly kind: "synced" }
  /** The replay may lack up to `missing` messages before `before`, the seq of the first one it holds (rule 40). */
  | { readonly kind: "gap"; readonly missing: number; readonly before: number }
  /** `streamed` is the text the message's deltas built, when it was streamed: the screen shows that much of it already. */
  | { readonly kind: "message"; readonly message: MessageFrame; readonly streamed?: string }
  /**
   * Your Sylo's message `messageId` grew by `text`: a turn's, by the name its changes to notes carry too, or a run's (rule 172). With `replace`
   * (capability `delta_replace`, rule 22) `text` is instead all of it so far, and may be empty: the reply is taken back and is not shown until its next delta.
   */
  | {
      readonly kind: "delta";
      readonly messageId: string;
      readonly text: string;
      readonly replace?: true;
      readonly thread?: string;
      readonly turn?: string;
      readonly runId?: string;
    }
  /** What the turn is doing: a step starting, or ending under the same id (rules 57 to 60). */
  | { readonly kind: "step"; readonly step: StepFrame }
  | { readonly kind: "acked"; readonly clientMessageId: string; readonly seq: number }
  /** Messages of the person's that reached Delivered or Read (rule 1012): a sync tells it again for the latest, and a state never goes down (rule 1013). */
  | { readonly kind: "message_state"; readonly state: MessageState; readonly seqs: readonly number[] }
  | { readonly kind: "presence"; readonly presence: PresenceFrame }
  | { readonly kind: "run_start"; readonly run: Run }
  | { readonly kind: "run_update"; readonly run: Run }
  /** How the run ended, and when by your Sylo's clock (`run_end`'s `at`): live, or in a sync of minor 8 or more for one that ended while away. */
  | {
      readonly kind: "run_end";
      readonly run: Run;
      readonly outcome: RunEndFrame["outcome"];
      readonly at: number;
      readonly reason?: RunEndFrame["reason"];
      /** One line of what a helper found (rule 634): whole, never cut; up to 1000 from `RUN_SUMMARY_MINOR`, 160 below it. */
      readonly summary?: string;
      /** The Sparks it used in all (rule 634); the highest of this and the last the run held. */
      readonly sparks?: number;
      /** The helper's own account of what happened, in the first person (rule 874); also on `run`. */
      readonly debrief?: string;
      /** What the task kept for the person at its end (rule 634): plain text, any outcome; absent when it kept none or the connection is below `TASK_END_MINOR`. */
      readonly next?: readonly string[];
      readonly notes?: readonly string[];
      readonly blockers?: readonly string[];
    }
  /**
   * The session let go of a run that hasn't ended, the oldest it followed, to follow a new one past MAX_RUNS: it may still be going, and the
   * session hears nothing more of it until a sync announces it again.
   */
  | { readonly kind: "run_dropped"; readonly run: Run }
  | { readonly kind: "card"; readonly card: CardFrame }
  /** An approval card opened, or changed state or outcome (rules 94 and 95): `open` until a device's answer settles it. */
  | { readonly kind: "approval"; readonly card: ApprovalCardFrame }
  /** What came of this device's `revise` of `cardId` (rule 748): the card that stands in its place, or why there is none. */
  | { readonly kind: "revise_result"; readonly cardId: string; readonly revised?: string; readonly code?: ReviseResultFrame["code"] }
  /** Your Sylo refused this device's approval of `cardId`, with the crypto objects spec's code; the card stays open (rule 98). */
  | { readonly kind: "approval_refused"; readonly cardId: string; readonly code: string }
  /** Open approval card `cardId` came again with other members: no device signs under it from here on, though it still takes a decline (rule 96). */
  | { readonly kind: "approval_changed"; readonly cardId: string }
  /** A routine card opened, or changed state (rules 111 and 112): `open` until a device's routine intent or decline settles it. */
  | { readonly kind: "routine_card"; readonly card: RoutineCardFrame }
  /** Open routine card `cardId` came again with other members: no device signs under it from here on, though it still takes a decline (rule 113). */
  | { readonly kind: "routine_card_changed"; readonly cardId: string }
  /**
   * Your Sylo refused this device's routine intent for `cardId`, or a renewal of `routine`, with the crypto objects spec's code or
   * `wrong_routine`; a card stays open (rule 114).
   */
  | { readonly kind: "routine_refused"; readonly code: string; readonly cardId?: string; readonly routine?: string }
  /** Every routine your Sylo holds, from this device's changes or another's, the whole list each time (rule 116). */
  | { readonly kind: "routines"; readonly routines: RoutinesFrame }
  /**
   * What became of this device's `routine_run` `requestId` (rules 132 and 133): started, refused with the code, or `offline` when it couldn't be
   * sent, or its connection closed before the answer, so it may or may not have started.
   */
  | { readonly kind: "routine_run"; readonly requestId: string; readonly outcome: "started" | "refused" | "offline"; readonly code?: string }
  /** A run now of `routine` is over (rule 134, capability `routine_run_end`): how it ended and whether it said anything, from this device's tap or another's; no text. */
  | { readonly kind: "routine_run_end"; readonly routine: string; readonly ended: RoutineRunEndFrame["ended"]; readonly said: boolean }
  /**
   * What became of this device's `routine_set` `opId` (rule 992): `done`, refused with your Sylo's code, or `offline` when it couldn't be sent, or its connection
   * closed before the answer, so it may or may not have changed the routine.
   */
  | { readonly kind: "routine_set"; readonly opId: string; readonly outcome: "done" | "refused" | "offline"; readonly code?: string }
  /**
   * What became of this device's `pages_rebuild` `opId` (rules 969 and 970): `started` with how many pages will be written, `not_started` with why, or
   * `offline` when it couldn't be sent, or its connection closed before the answer, so it may or may not have begun.
   */
  | {
      readonly kind: "pages_rebuild";
      readonly opId: string;
      readonly outcome: "started" | "not_started" | "offline";
      readonly why?: RebuildWhy;
      readonly pages?: number;
      /** From 203 (rule 970): the pages written of those elected, and the pages elected. */
      readonly done?: number;
      readonly total?: number;
    }
  /**
   * What became of this device's `dream_answer` `opId` (rule 1020): the card `kept`, `dropped`, or `gone` (no longer open), or `offline` when it couldn't be sent,
   * or its connection closed before the answer.
   */
  | { readonly kind: "dream_answer"; readonly opId: string; readonly outcome: "kept" | "dropped" | "gone" | "offline" }
  /** The person's model choice changed (rule 901): read it again from the session. */
  | { readonly kind: "model_settings" }
  /**
   * What became of this device's `model_key_check` or `model_set` `opId` (rules 904 and 905): `done` (a check with the models the key can run),
   * refused with the code, or `offline` when it couldn't be sent, or its connection closed before the answer. `models` carries `source`, so a client can say
   * that a list may be out of date.
   */
  | {
      readonly kind: "model_op";
      readonly op: "check" | "set";
      readonly opId: string;
      readonly outcome: "done" | "refused" | "offline";
      readonly code?: ModelCode;
      readonly models?: readonly ModelChoice[];
      /** Where `models` came from (rule 904): the provider's own list for the key, or the public list that stood in for it. Only with `models`. */
      readonly source?: ModelSource;
    }
  /**
   * How this device's sign-in `opId` stands (rule 941): the `model_link` frame as your Sylo sent it (a code to enter, done, or failed with why), or `offline`
   * when it couldn't be sent, or its connection closed first, so the sign-in may or may not go on.
   */
  | { readonly kind: "model_link"; readonly opId: string; readonly outcome: "progress"; readonly link: ModelLinkFrame }
  | { readonly kind: "model_link"; readonly opId: string; readonly outcome: "offline" }
  /**
   * The answer to this device's `diagnostics_list` `requestId` (rule 167): a page of your Sylo's record. `offline` when it couldn't be sent,
   * or its connection closed before the answer; `unsupported` when the connection's Sylo is older than the record (rule 171).
   */
  | { readonly kind: "diagnostics"; readonly requestId: string; readonly outcome: "answered"; readonly diagnostics: DiagnosticsFrame }
  | { readonly kind: "diagnostics"; readonly requestId: string; readonly outcome: "offline" | "unsupported" }
  /**
   * The answer to this device's `messages_around` `requestId` (rules 388 to 392): `answered` with the page, whose `found` says whether the
   * message asked for is in it; `refused` with the code (`no_keys`, `busy` or `gone`, whose page holds no message); `offline` when it couldn't be
   * sent, or its connection closed before the answer; `unsupported` when the connection's Sylo is older than the read (rule 393).
   */
  | { readonly kind: "messages_around"; readonly requestId: string; readonly outcome: "answered"; readonly page: MessagesPageFrame }
  | { readonly kind: "messages_around"; readonly requestId: string; readonly outcome: "refused"; readonly code: string }
  | { readonly kind: "messages_around"; readonly requestId: string; readonly outcome: "offline" | "unsupported" }
  /**
   * The answer to this device's `messages_search` `requestId` (rules 509 to 514): `answered` with the page, its hits newest first and `next` where
   * a search could go on; `refused` with the code (`no_keys`, `busy`, or one a later minor adds), a search not made; `offline` when it couldn't be
   * sent, or its connection closed before the answer; `unsupported` when the connection's Sylo is older than search (rule 515).
   */
  | { readonly kind: "search"; readonly requestId: string; readonly outcome: "answered"; readonly page: SearchPageFrame }
  | { readonly kind: "search"; readonly requestId: string; readonly outcome: "refused"; readonly code: string }
  | { readonly kind: "search"; readonly requestId: string; readonly outcome: "offline" | "unsupported" }
  /**
   * The answer to this device's `sparks_get` `requestId` (rules 576 to 580): `answered` with the person's week of Sparks; `offline` when it couldn't be
   * sent, or its connection closed before the answer; `unsupported` when the connection's Sylo is older than Sparks (rule 581).
   */
  | { readonly kind: "sparks"; readonly requestId: string; readonly outcome: "answered"; readonly sparks: SparksFrame }
  | { readonly kind: "sparks"; readonly requestId: string; readonly outcome: "offline" | "unsupported" }
  /**
   * A page's picture as your Sylo holds it (rules 618 to 623): `held` with the JPEG's base64url `data` and its `version`, `removed` once the page has
   * none, or `refused` with the code, a `picture_put` that was not kept. Told to every connection as it changes, and to the one that asked for it.
   */
  | { readonly kind: "picture"; readonly key: string; readonly outcome: "held"; readonly data: string; readonly version: number }
  | { readonly kind: "picture"; readonly key: string; readonly outcome: "removed" }
  | { readonly kind: "picture"; readonly key: string; readonly outcome: "refused"; readonly code: string }
  /** A `picture_put` that named a subject, not a key (rule 619), was not kept. */
  | { readonly kind: "picture"; readonly subject: NoteSubject; readonly outcome: "refused"; readonly code: string }
  /**
   * Where a move to the person's computer stands (rules 958 and 959): the cloud Sylo's `home_move` as it came, or `refused` with
   * `old_connection` when this connection can't carry the move (one that opened below `HOME_MINOR`).
   */
  | { readonly kind: "home_move"; readonly frame: HomeMoveFrame; readonly activation?: string }
  /** Which pictures your Sylo holds and at which version, told in every sync (rule 621): a device asks (`getPictures`) for those it lacks or holds an older version of. */
  | { readonly kind: "pictures"; readonly held: readonly { readonly key: string; readonly version: number }[] }
  /**
   * The answer to this device's `view_open` `requestId` (rules 338 and 339): `offered` with the view; `refused` with the code (`not_found`,
   * `unavailable`, or one a later minor adds); `offline` when it couldn't be sent, or its connection closed before the answer; `unsupported`
   * when the connection's Sylo is older than views, or it is a companion's, which never watches (rule 345).
   */
  | { readonly kind: "view"; readonly requestId: string; readonly outcome: "offered"; readonly offer: ViewOffer }
  | { readonly kind: "view"; readonly requestId: string; readonly outcome: "refused"; readonly code: string; readonly reason?: ViewRefusedReason }
  | { readonly kind: "view"; readonly requestId: string; readonly outcome: "offline" | "unsupported" }
  /**
   * A view this connection opened ended (rule 343): with the server's reason, or `lost` when the connection closed, which ends every view it
   * opened and is told nothing. A `view_control` or `view_close` naming a view this connection doesn't hold ends it here as `ended`.
   */
  | { readonly kind: "view_end"; readonly view: string; readonly reason: ViewEndReason | "lost" }
  /** A sign-in request opened or changed state (rules 591, 595 and 596), every member as it opened: only on a full device's connection. */
  | { readonly kind: "signin"; readonly request: SigninFrame }
  /** A request held open or filling that a reconnect's sync no longer names: it ended while this device was away (rule 39). */
  | { readonly kind: "signin_gone"; readonly requestId: string }
  /** An answer this device held for a request that is still open could not be sealed again after its seal ran out, and was let go: the card asks again (rule 594). */
  | { readonly kind: "signin_released"; readonly requestId: string }
  /**
   * What became of this device's answer or decline (rule 594): `sent`, or `queued` with no open connection (kept, and sent after the first sync that
   * still shows the request open); or not: `unsupported` on a connection that takes no sign-ins (a companion's, or an older Sylo's, rule 599),
   * `closed` for a request not open or already answered from here.
   */
  | { readonly kind: "signin_sent"; readonly requestId: string; readonly outcome: "sent" | "queued" | "unsupported" | "closed" }
  /** Where your Sylo's look for a request's emailed code stands (rule 739): `looking`, or `none` found in its window, the request still open. */
  | { readonly kind: "signin_mail"; readonly requestId: string; readonly state: SigninMailState }
  /**
   * What became of this device's "Fill the emailed code" (rule 739): `sent`; or not: `offline`, `unsupported` on a connection below minor 64
   * or a companion's, `closed` for a request not open, already answered from here, or with no `mail`.
   */
  | { readonly kind: "signin_mail_sent"; readonly requestId: string; readonly outcome: "sent" | "offline" | "unsupported" | "closed" }
  /** A phone call opened or changed, or a line of it came, was revised or was taken back (rules 698 to 703): `calls` holds it as it stands. */
  | { readonly kind: "call"; readonly callId: string }
  /** A kept call deleted (rule 713), or one held as live that a sync no longer names (rule 709): it is let go with its card. */
  | { readonly kind: "call_gone"; readonly callId: string }
  /**
   * What became of a note, an End, a listen-in or its answer for `callId` (rules 706 to 708 and 721): `sent`; `held` (an End, to go on the next
   * connection); the server's `done` or `refused` with its code; or not sent: `closed` for a call not up or on its way, `offline`,
   * `unsupported` on a connection below `CALL_MINOR`, `malformed` for text the codec refused.
   */
  | {
      readonly kind: "call_op";
      readonly op: CallOp;
      readonly callId: string;
      readonly opId?: string;
      readonly outcome: "sent" | "held" | "done" | "refused" | "closed" | "offline" | "unsupported" | "malformed";
      readonly code?: string;
    }
  /** A listen-in's offer (rule 721): the device answers it with its own description, through the relays named, TURN only. */
  | { readonly kind: "call_listen"; readonly opId: string; readonly callId: string; readonly offer: CallListenOffer }
  /** A listen-in ended (rule 722): closed here, the call ended, the relay's credential lapsed, or the audio stopped or the connection went. */
  | { readonly kind: "call_listen_end"; readonly listen: string; readonly callId: string; readonly reason: "closed" | "ended" | "expired" | "unavailable" }
  /** A page of the history answered `opId` (rule 710): newest first, with `more` when older ones follow. */
  | { readonly kind: "calls_page"; readonly opId: string; readonly calls: readonly CallRef[]; readonly more: boolean }
  /** One call answered `opId` (rule 711): its record and a page of its transcript. */
  | { readonly kind: "call_record"; readonly opId: string; readonly record: CallRecord }
  /** The call settings, the voice or the envelope changed: read them again from the session. */
  | { readonly kind: "call_settings" }
  | { readonly kind: "voice_clone" }
  | { readonly kind: "envelope" }
  /** What became of an op this device sent; `callId` for one that names a call. */
  | {
      readonly kind: "call_kept_op";
      readonly op: KeptCallOp;
      readonly opId: string;
      readonly callId?: string;
      readonly outcome: KeptCallOutcome;
      readonly code?: string;
    }
  /** A payment request opened or changed state (rules 655, 658, 659 and 661), every member as it opened: only on a full device's connection. */
  | { readonly kind: "pay"; readonly request: PayFrame }
  /** A request held open, approved or paying that a reconnect's sync no longer names: it ended while this device was away (rule 39). */
  | { readonly kind: "pay_gone"; readonly requestId: string }
  /** The held request, to the device whose approval your Sylo took (rule 659): once, and never again once this device answered it. */
  | { readonly kind: "pay_request"; readonly request: PayRequestFrame }
  /** Your Sylo refused this device's approval with the crypto objects spec's code (rule 658): the request stays open. */
  | { readonly kind: "pay_refused"; readonly requestId: string; readonly code: string }
  /** Whether payments are stopped, as your Sylo said it (rule 662), on every connection and in each sync. */
  | { readonly kind: "pay_stop"; readonly on: boolean; readonly at: number }
  /**
   * To a companion alone (rule 747): a payment request waits on the person's phone, or moved on, content-free; one that ended, or that a
   * reconnect's sync no longer names, comes as `pay_waiting_gone`.
   */
  | { readonly kind: "pay_waiting"; readonly request: PayWaitingFrame }
  | { readonly kind: "pay_waiting_gone"; readonly requestId: string }
  /**
   * What became of this device's approval, decline, answer or failure for `requestId`, or of its stop (rules 657, 660 and 662): `sent`; `held`
   * to go on the next connection; or not: `closed` for a request not open (an approval) or not held here or already answered (an answer),
   * `unsupported` on a companion's connection, `malformed` for one the codec refused.
   */
  | {
      readonly kind: "pay_sent";
      readonly requestId: string;
      readonly frame: "approve" | "decline" | "answer" | "failed";
      readonly outcome: "sent" | "held" | "closed" | "unsupported" | "malformed";
    }
  | { readonly kind: "pay_sent"; readonly requestId?: undefined; readonly frame: "stop"; readonly outcome: "sent" | "held" | "unsupported" }
  /**
   * What became of this device's `greet` `opId` (rules 213 and 215): a greeting turn is to start, or none, with the code. `offline` when it
   * couldn't be sent, or its connection closed before the answer; `unsupported` when the connection's Sylo is older than the greeting (rule
   * 220). Only `refused` with `not_new` or `greeted` says no greeting will ever come of asking again.
   */
  | { readonly kind: "greeting"; readonly opId: string; readonly outcome: "started" | "refused" | "offline" | "unsupported"; readonly code?: string }
  /**
   * What `notes` gives changed: the notes held, where the list stands, the count, or the ops waiting (rules 137 to 153). With `removed`,
   * your Sylo said a removal for good took those notes of the store `store` marks (rules 145 and 175): whoever shows anything of one,
   * with or without a list, lets it go when it hears this, and holds it against no note it hears of later. With `forgotten`, a source was
   * forgotten and the facts that cited it alone went with it (rule 367): the same holds for what a screen shows of them.
   */
  | { readonly kind: "notes"; readonly removed?: RemovedNotes; readonly forgotten?: ForgottenSource; readonly store?: string }
  /**
   * A note was kept, corrected, removed or put back, by a device or by your Sylo (rule 141), or is shown as it is after an op refused with
   * `changed` (no `cause`). With `was`, the words before your Sylo's change, which this session holds nowhere else (rule 142). `store` is
   * the marker of the store the note's id belongs to (rule 138): whoever keeps the id, as for a way back, keeps it with that marker.
   */
  | { readonly kind: "note"; readonly note: NoteFrame; readonly store: string | undefined }
  /** What became of an op this device made. */
  | ({ readonly kind: "note_result" } & NoteOpResult)
  /** What became of a part of a paste this device sent (rule 450). */
  | ({ readonly kind: "source_import_result" } & ImportOpResult)
  /** What `pages` gives changed: the pages held, where the list stands, the count, or the edits and removals waiting (rules 187 and 188). */
  | { readonly kind: "pages" }
  /** A page changed or went, whoever changed it (rule 190): `store` is the marker of the store it belongs to. */
  | { readonly kind: "page"; readonly page: PageFrame; readonly store: string | undefined }
  /**
   * The answer to `getPage` (rule 189): the page whole, or your Sylo's code (`no_keys`, `busy`, `gone`), or `offline` when it couldn't be
   * asked or its connection closed first, or `unavailable` when the connection's Sylo has no pages.
   */
  | { readonly kind: "page_receipt"; readonly receipt: PageReceiptFrame; readonly store: string | undefined }
  /**
   * A receipt your Sylo left in a turn, told again in a sync (rules 860 to 866): where it stood when the change was made and how the thing it is about
   * stands now. `store` is the marker of the notes' store the pages and notes of this connection are read under, as a `note` event's is.
   */
  | { readonly kind: "receipt"; readonly receipt: ReceiptFrame; readonly store: string | undefined }
  | { readonly kind: "page_article"; readonly requestId: string; readonly outcome: "answered"; readonly read: PageRead }
  | { readonly kind: "page_article"; readonly requestId: string; readonly outcome: "refused"; readonly code: string }
  | { readonly kind: "page_article"; readonly requestId: string; readonly outcome: "offline" | "unavailable" }
  /** The page as it is now, which your Sylo sent before refusing this device's op `opId` with `changed`: the person may redo their change on it. */
  | { readonly kind: "page_shown"; readonly opId: string; readonly read: PageRead }
  /** What became of an edit or a removal this device made (rule 191). */
  | ({ readonly kind: "page_result" } & PageOpResult)
  /** What `sources` gives changed: the sources held, where the list stands, or the count (rules 363 and 364). */
  | { readonly kind: "sources" }
  /** A source was made or changed, whoever caused it (rule 366): `store` is the marker of the store it belongs to. */
  | { readonly kind: "source"; readonly source: SourceFrame; readonly store: string | undefined }
  /**
   * The answer to `getSource` (rule 365): the source whole, or your Sylo's code (`no_keys`, `busy`, `stale`, `gone`), or `offline` when it
   * couldn't be asked or its connection closed first, or `unavailable` when the connection's Sylo has no sources.
   */
  | { readonly kind: "source_view"; readonly requestId: string; readonly outcome: "answered"; readonly read: SourceRead }
  | { readonly kind: "source_view"; readonly requestId: string; readonly outcome: "refused"; readonly code: string }
  | { readonly kind: "source_view"; readonly requestId: string; readonly outcome: "offline" | "unavailable" }
  /** Your Sylo's name or character changed, from this device or another. */
  /** What `keeping` gives changed: the setting, or the changes waiting (rules 155 to 165). */
  | { readonly kind: "keeping" }
  /** What became of a change of the setting this device made (rule 158). */
  | ({ readonly kind: "keeping_result" } & KeepingSetResult)
  /** What `autonomy` gives changed: the level, or the changes waiting (rules 222 to 227). */
  | { readonly kind: "autonomy" }
  /** Where the guided start stands, as `onboarding` last said, or none held any more (rule 285): read `session.onboarding` again. */
  | { readonly kind: "onboarding" }
  /**
   * What became of this device's `onboarding_answer` `opId` (rule 290): done, or refused with the code. `offline` when it couldn't be sent,
   * or its connection closed before the answer; `unsupported` when the connection's Sylo is older than the guided start (rule 296).
   */
  | { readonly kind: "onboarding_answer"; readonly opId: string; readonly outcome: "done" | "refused" | "offline" | "unsupported"; readonly code?: string }
  /** What `feed` gives changed: the person's posts, the brief, or where the list stands (rules 326 to 336): read `session.feed` again. */
  | { readonly kind: "feed" }
  /** What became of an update, a brief, a delete or a restore this device asked for (rules 331 and 332). */
  | ({ readonly kind: "feed_result" } & FeedOpResult)
  /** What `ideas` gives changed: the person's ideas or where the list stands (rules 493 to 503): read `session.ideas` again. */
  | { readonly kind: "ideas" }
  /** What became of an ideas op this device made (rules 493 to 503). */
  | ({ readonly kind: "idea_result" } & IdeaOpResult)
  /**
   * What became of a part of an attachment this device sent (rule 550), as the `attach_result` said it. `offline` when it couldn't be sent for want of
   * an open connection (a part in flight when the connection closes is the uploader's to time out and send again); `unsupported` when the
   * connection's Sylo is older than attachments.
   */
  | {
      readonly kind: "attach_result";
      readonly opId: string;
      readonly attach: string;
      readonly outcome: "part" | "done" | "refused" | "offline" | "unsupported";
      readonly code?: AttachResultFrame["code"];
      readonly received?: number;
      /** What the attachment was found to be, once kept: a picture or a file (the frame's `kind`). */
      readonly what?: AttachKind;
      readonly mime?: string;
      readonly size?: number;
      readonly w?: number;
      readonly h?: number;
      readonly pages?: number;
    }
  /** One attachment's bytes or words an `attach_get` asked for (rule 556), or word that it is gone, busy or has none of that view. */
  | {
      readonly kind: "attach_body";
      readonly id: string;
      readonly view: AttachView;
      readonly mime?: "image/webp";
      readonly data?: string;
      readonly text?: string;
      readonly gone?: true;
      readonly busy?: true;
      readonly unavailable?: true;
    }
  /** A take that was not sent: this device's connection can't carry it, or it is empty or past a take's limits (rule 523). */
  | { readonly kind: "voice_not_sent"; readonly problem: VoiceProblem }
  /** Your Sylo did not make a message of the take sent as `clientMessageId` (rule 528): it will not be sent again. */
  | { readonly kind: "voice_refused"; readonly clientMessageId: string; readonly code: Exclude<VoiceResultCode, "no_keys" | "resend"> }
  /** The words of the take `draftVoice` sent as `clientMessageId` (rule 789): no message was made, and the person may edit them before sending. */
  | { readonly kind: "voice_text"; readonly clientMessageId: string; readonly text: string }
  /** The clip a `getVoice` asked for, whole (rule 533). */
  | { readonly kind: "voice_clip"; readonly requestId: string; readonly clip: string; readonly format: VoiceFormat; readonly bytes: Uint8Array }
  /** A clip asked for that is not coming: your Sylo's code, or `offline`, or `unreadable` for parts that did not put together (rule 534). */
  | { readonly kind: "voice_clip_missing"; readonly requestId: string; readonly clip: string; readonly code: VoiceAudioCode | "offline" | "unreadable" }
  /** One picture's bytes a `feed_media_get` asked for, or word that it is gone (rule 484). */
  | {
      readonly kind: "feed_media";
      readonly id: string;
      readonly mime?: "image/webp";
      readonly data?: string;
      readonly gone?: true;
      readonly busy?: true;
      readonly unavailable?: true;
    }
  /** What `todos` gives changed: the person's to-do list as their Sylo last said it, or none held any more (rule 350). */
  | { readonly kind: "todos" }
  /**
   * What became of this device's `todo_op` `opId` (rule 353): carried out, or refused with the code. `offline` when it couldn't be sent, or its
   * connection closed before the answer; `unsupported` when the connection's Sylo is older than the list (rule 356). Either op sets a state, so
   * the caller may send it again, under the same id, whatever came of it.
   */
  | { readonly kind: "todo_result"; readonly opId: string; readonly outcome: "done" | "refused" | "offline" | "unsupported"; readonly code?: string }
  /** What `reminders` gives changed: the person's active reminders as their Sylo last said them, or none held any more (rule 878). */
  | { readonly kind: "reminders" }
  /** What `journal` gives changed: the journal's counts as their Sylo last said them, or none held any more (rule 317). */
  | { readonly kind: "journal" }
  /** An entry your Sylo wrote, to be put on top of today (rule 317): the same entry may also come in a page, and the app keeps one of each id. */
  | { readonly kind: "journal_entry"; readonly entry: JournalEntryFrame["entry"] }
  /** A day's summary changed (rule 318). */
  | { readonly kind: "journal_summary"; readonly day: string; readonly summary: string; readonly at: number }
  /** The answer to this device's `journal_list` or `journal_day` `opId` (rules 320 and 321). */
  | { readonly kind: "journal_page"; readonly opId: string; readonly days: JournalPageFrame["days"]; readonly more: boolean }
  /** A day's items, the answer to this device's `journal_items_get` `opId` (rule 1046). */
  | { readonly kind: "journal_items"; readonly opId: string; readonly frame: JournalItemsFrame }
  /** A week, month or year, the answer to this device's `journal_period_get` `opId` (rule 1048). */
  | { readonly kind: "journal_period"; readonly opId: string; readonly frame: JournalPeriodFrame }
  /** Items or summaries changed: the days and periods to read again (rule 1049). */
  | { readonly kind: "journal_changed"; readonly days: JournalChangedFrame["days"]; readonly periods: JournalChangedFrame["periods"] }
  /** What a run did, the answer to this device's `run_detail_get` `opId` (rule 322). */
  | { readonly kind: "run_detail"; readonly opId: string; readonly detail: RunDetailFrame }
  /** A page of the person's own activity log, newest first, the answer to this device's `activity_list` `opId` (rule 683); `more` says older events remain. */
  | { readonly kind: "activity_page"; readonly opId: string; readonly events: ActivityPageFrame["events"]; readonly more: boolean }
  /**
   * A still of a browser task's page (rule 869): `sealed` is the envelope, which the device opens as `conversation` with the context
   * `thumbContext(runId, at)`; `at` is the time it was taken, `w` and `h` its size in pixels.
   */
  | { readonly kind: "thumb"; readonly runId: string; readonly at: number; readonly w: number; readonly h: number; readonly sealed: Uint8Array }
  /**
   * The page still a device asked for with `getStill` (rule 891): `sealed` is the envelope, which the device opens as `conversation` with the context
   * `stillContext(runId, at)` and takes apart with `unpackStill`; `w` and `h` are the picture's size in pixels.
   */
  | { readonly kind: "still"; readonly runId: string; readonly at: number; readonly w: number; readonly h: number; readonly sealed: Uint8Array }
  /** Your Sylo holds no page still for the task a device asked about, or will not say (rule 892). */
  | { readonly kind: "still_none"; readonly runId: string }
  /** A page of the devices' own diagnostic log, newest first, the answer to this device's `client_log_list` `opId` (rule 812); `more` says older entries remain. */
  | { readonly kind: "client_log_page"; readonly opId: string; readonly entries: ClientLogPageFrame["entries"]; readonly more: boolean }
  /** The browser tasks that ended most recently, the answer to this device's `browser_tasks_get` `opId` (rule 637). */
  | { readonly kind: "browser_tasks"; readonly opId: string; readonly tasks: BrowserTasksFrame["tasks"] }
  /** What your Sylo learned about working with the person, the answer to this device's `know_how_get` or `know_how_forget` `opId` (rule 817), or a `code`. */
  | {
      readonly kind: "know_how";
      readonly opId: string;
      readonly lines: KnowHowFrame["lines"];
      readonly reflected?: string;
      /** The person's standing instructions, newest first; absent from a server that doesn't send them, or couldn't read them. */
      readonly told?: NonNullable<KnowHowFrame["told"]>;
      readonly code?: NonNullable<KnowHowFrame["code"]>;
    }
  /**
   * The person's details (rule 830): the answer to this device's `details_get` or `detail_op` `opId` (with the `id` of the detail an op was about, or a `code`
   * and no list), or, with no `opId`, the whole list after a change any connection or your Sylo made, which replaces the one held.
   */
  | {
      readonly kind: "details";
      readonly opId?: string;
      readonly id?: string;
      readonly details: DetailsFrame["details"];
      /** The people they book for (rule 1017), with every list a connection of `PEOPLE_MINOR` is sent; absent from an older Sylo's. */
      readonly people?: DetailsFrame["people"];
      /** With a pushed list: the receipt of a change your Sylo's command made in a turn of the conversation (rule 835), to show under that turn's reply. */
      readonly receipt?: NonNullable<DetailsFrame["receipt"]>;
      readonly code?: NonNullable<DetailsFrame["code"]>;
    }
  /**
   * What became of this device's `journal_list`, `journal_day`, `run_detail_get` or `browser_tasks_get` `opId` when it was not answered with its page: refused with
   * the code, `offline` when it couldn't be sent or its connection closed before the answer, `unsupported` when the connection's Sylo is older
   * than the journal (rule 325). All three are reads, so the caller may ask again, under the same id, whatever came of it.
   */
  | { readonly kind: "journal_result"; readonly opId: string; readonly outcome: "refused" | "offline" | "unsupported"; readonly code?: string }
  /** A document was written or changed (rule 433): the latest `version` of a reference wins. */
  | { readonly kind: "artifact"; readonly artifact: ArtifactRef }
  /** A document is gone (rule 433): deleted, its thread erased, or released. */
  | { readonly kind: "artifact_gone"; readonly id: string }
  /** The answer to this device's `artifacts_list` `requestId` (rule 434): a page, or why not. `offline` and `unsupported` are the session's own. */
  | {
      readonly kind: "artifacts_page";
      readonly requestId: string;
      readonly outcome: "answered";
      readonly artifacts: readonly ArtifactRef[];
      readonly next?: string;
    }
  | { readonly kind: "artifacts_page"; readonly requestId: string; readonly outcome: "refused" | "offline" | "unsupported"; readonly code?: string }
  /** The answer to this device's `artifact_get` `requestId` (rule 436): the body, that the held version is current, or why not. */
  | { readonly kind: "artifact_body"; readonly requestId: string; readonly outcome: "answered"; readonly body: ArtifactBodyFrame }
  | { readonly kind: "artifact_body"; readonly requestId: string; readonly outcome: "refused" | "offline" | "unsupported"; readonly code?: string }
  /** The answer to this device's `files_list` `requestId` (rule 775): a page of the person's Files, or why not. `offline` and `unsupported` are the session's own. */
  | {
      readonly kind: "files_page";
      readonly requestId: string;
      readonly outcome: "answered" | "refused" | "offline" | "unsupported";
      readonly files?: readonly FileRef[];
      /** With `drive_folders`, on the first page: the folder nodes that fit; the rest come as `folder` events. */
      readonly folders?: readonly FolderNode[];
      /** With `doc_trash`, on the first page of Trash: the documents and pictures in Trash that fit; the rest come as `artifact` events carrying `trashed`. */
      readonly docs?: readonly ArtifactRef[];
      readonly next?: string;
      readonly code?: string;
    }
  /** A file kept or changed (rule 771), and one gone (rule 778), from this device or another. */
  | { readonly kind: "file"; readonly file: FileRef }
  | { readonly kind: "file_gone"; readonly id: string }
  /** A folder made or changed, and one gone (capability `drive_folders`), from this device or another. */
  | { readonly kind: "folder"; readonly folder: FolderRef }
  | { readonly kind: "folder_gone"; readonly id: string }
  /** The answer to this device's `locked_list` `requestId` (capability `drive_locked`): the lock's public record and a page of locked items, or why not. */
  | {
      readonly kind: "locked_page";
      readonly requestId: string;
      readonly outcome: "answered" | "refused" | "offline" | "unsupported";
      readonly page?: LockedPageFrame;
      readonly code?: string;
    }
  /** The answer to this device's `lock_pw_open`, `lock_pw_state` or `lock_pw_set` `requestId` (capability `drive_locked`). */
  | {
      readonly kind: "lock_pw_result";
      readonly requestId: string;
      readonly outcome: "answered" | "refused" | "offline" | "unsupported";
      readonly result?: LockPwResultFrame;
      readonly code?: string;
    }
  /** Your Sylo asks to look in Locked for one request (the card is the app's words; `said` is the person's own last message), and to move items in (`lock_put_request`). */
  | { readonly kind: "lock_open_request"; readonly request: string; readonly said?: string }
  | { readonly kind: "lock_put_request"; readonly request: string; readonly items: LockPutRequestFrame["items"] }
  /** The server kept `stored` bytes of this device's upload `opId` (capability `drive_big_files`): the credit to send on. */
  | { readonly kind: "file_put_ack"; readonly opId: string; readonly stored: number }
  /** What became of this device's `file_delete`, folder or upload `opId` (rule 778); on done the `id` and `name` of what a make or an upload added (change `drive_folders`). */
  | {
      readonly kind: "files_result";
      readonly opId: string;
      readonly outcome: "done" | "refused" | "offline" | "unsupported";
      readonly code?: string;
      readonly id?: string;
      readonly name?: string;
    }
  /** A frame of the person's Music (capability `music`), told as it came: the screens fold them into their library. */
  | { readonly kind: "music"; readonly frame: MusicServerFrame }
  /** The answer to this device's `usage_get` `requestId` (rule 780): the bytes used and the plan's limit, or why not. */
  | {
      readonly kind: "usage";
      readonly requestId: string;
      readonly outcome: "answered" | "refused" | "offline" | "unsupported";
      readonly used?: number;
      readonly limit?: number;
      /** From a computer's Sylo: the bytes its own store holds, shown beside the bar and never against `limit` (rule 956). */
      readonly local?: number;
      /** From a connection of minor 231 or more: the five parts of `used` in the bar's order, adding up to it, and a line for each app that keeps something (rule 780). */
      readonly parts?: readonly DrivePart[];
      readonly apps?: readonly DriveAppUsage[];
      /** Where the room comes from, when the Drive has more than the one place; sent with the parts. */
      readonly places?: readonly DrivePlace[];
      /** From a connection that speaks `storage_overage`, while more than the plan gives is kept: the bytes past it, a month's cost in Sparks, the balance, and whether saves that grow storage wait (rule 780). */
      readonly overage?: StorageOverage;
      /** From a connection that speaks `docs_in_drive`, while the documents and pictures are held in the Drive alone: no count of them is a limit (rule 430). */
      readonly docsInDrive?: true;
      /** From a connection that speaks `drive_trash`: the bytes in Trash, part of `used` (plain and locked). */
      readonly trash?: number;
      readonly code?: string;
    }
  /** The answer to this device's `file_get` `requestId` (rule 777): all of the file's bytes, its parts put together in order, or why not (`gap` or `malformed` for parts that don't fit). */
  | {
      readonly kind: "file_body";
      readonly requestId: string;
      readonly outcome: "answered" | "refused" | "offline" | "unsupported";
      readonly id?: string;
      readonly bytes?: Uint8Array;
      readonly code?: string;
    }
  /** What became of this device's `artifact_delete` or `artifact_keep` `opId` (rules 439 and 440). Either sets a state, so it may be sent again under the same id. */
  | {
      readonly kind: "artifact_result";
      readonly opId: string;
      readonly outcome: "done" | "refused" | "offline" | "unsupported";
      readonly code?: string;
      readonly artifact?: ArtifactRef;
    }
  /** What `stickers` gives changed: the person's book as their Sylo last said it, or none held any more (rule 242). */
  | { readonly kind: "stickers" }
  /**
   * What became of this device's `stickers_seen` or `sticker_claim` `opId` (rules 243 to 245): carried out, or refused with the code.
   * `offline` when it couldn't be sent, or its connection closed before the answer; `unsupported` when the connection's Sylo is older than
   * the book (rule 248). Either op does nothing twice, so the caller may send it again, under the same id, whatever came of it.
   */
  | { readonly kind: "sticker_result"; readonly opId: string; readonly outcome: "done" | "refused" | "offline" | "unsupported"; readonly code?: string }
  /** What became of a change of the level this device made (rule 225). */
  | ({ readonly kind: "autonomy_result" } & AutonomySetResult)
  /**
   * A confirm card opened, changed state, or came again changed while open (rules 228 to 230): `confirmCards` holds the open ones as they
   * opened, `changedConfirmCards` those that came again changed.
   */
  | { readonly kind: "confirm_card"; readonly card: ConfirmCardFrame }
  /**
   * Your Sylo's request to change the vault or the level opened, or ended (rules 819 to 824): `vaultRequests` holds the open ones. A full
   * device's alone; a companion's connection gets none.
   */
  | { readonly kind: "vault_request"; readonly request: VaultRequestFrame }
  | { readonly kind: "profile"; readonly profile: SyloProfileFrame }
  /** The person's apps, saved skills and soul in use as the server keeps them, told whole on a sync and at each change (rule 837). */
  | { readonly kind: "apps"; readonly apps: AppsFrame }
  /** The skills built into your Sylo (capability `builtin_skills`, rule 1096), whole, and a set that kept nothing when `refused` is present; the latest is also `builtinSkillsHeard`. */
  | { readonly kind: "builtin_skills"; readonly builtinSkills: BuiltinSkillsFrame }
  /** What a `customProbe` found, or why nothing (capability `custom_connectors`, rule 1150), by its `probeId`; a proposal your Sylo made itself has none. */
  | { readonly kind: "custom_proposed"; readonly proposed: CustomProposedFrame }
  /** The page to sign in at a custom server (rule 1151): the device checks it with `checkCustomConsent` before it opens anything. */
  | { readonly kind: "custom_consent"; readonly consent: CustomConsentFrame }
  /** A reply in a ghost, as it stands (capability `ghost`, rule 1128). */
  | { readonly kind: "ghost_reply"; readonly reply: GhostReplyFrame }
  /** This object does not hold the ghost a message named (rule 1129). */
  | { readonly kind: "ghost_lost"; readonly lost: GhostLostFrame }
  /** What the server says of Uncensored (capability `uncensored`, rule 1136), whole; the latest is also `uncensoredHeard`. */
  | { readonly kind: "uncensored"; readonly uncensored: UncensoredFrame }
  /** The answer to a `look_recipe_ask` of this connection, by its `ask` (capability `look_recipe`, rule 1116): a recipe, or a code. */
  | { readonly kind: "look_recipe"; readonly result: LookRecipeResultFrame }
  /** The pod bundles installed on your Sylo (capability `pod_bundles`, rule 1087), whole; the latest is also `bundlesHeard`. */
  | { readonly kind: "bundles"; readonly bundles: BundlesFrame }
  /** The signed head this Sylo reads, or that it holds the same one or none, in answer to a `hubGet` (capability `hub_live`, rule 1110). */
  | { readonly kind: "hub_state"; readonly state: HubStateFrame }
  /** One part of a file the Hub's head names, or `missing`, in answer to a `hubBlob` (capability `hub_live`, rule 1110). */
  | { readonly kind: "hub_data"; readonly data: HubDataFrame }
  /** One part of a bundle's file, or `missing`, in answer to a `bundleGet` (rule 1087). */
  | { readonly kind: "bundle_data"; readonly data: BundleDataFrame }
  /** The answer to an `appCall`, by its call id (rule 1088). */
  | { readonly kind: "app_result"; readonly result: AppResultFrame }
  /** The capabilities each installed pod app holds, whole (rule 1088); the latest is also `appGrantsHeard`. */
  | { readonly kind: "app_grants"; readonly grants: AppGrantsFrame }
  /** What a pod app did lately, in answer to an `appActivityList` (rule 1088): methods and times, never content. */
  | { readonly kind: "app_activity"; readonly activity: AppActivityFrame }
  /** The copies of "On its own" logins your Sylo keeps (capability `vault_pod`, rule 1091), whole, and a put that was not kept when `refused` is present; the latest is also `podLoginsHeard`. */
  | { readonly kind: "pod_logins"; readonly podLogins: PodLoginsFrame }
  /** The copy of a login your Sylo made, answering `podLoginGet` (capability `pod_made`, rule 1166); a refusal comes as a `pod_logins` with `refused` `not_made`. */
  | { readonly kind: "pod_login_copy"; readonly copy: PodLoginCopyFrame }
  /** The sizes of the blocked, muted and contacts lists, the contacts that wait on a device and what the server could open (capability `contacts`, rule 1112); the latest is also `contactsHeard`. */
  | { readonly kind: "contacts"; readonly contacts: ContactsFrame }
  /** A page of one of the three lists, in answer to a `contactsGet` (rule 1112). */
  | { readonly kind: "contacts_page"; readonly page: ContactsPageFrame }
  /** What a change to a list came to (rule 1113). */
  | { readonly kind: "contacts_result"; readonly result: ContactsResultFrame }
  /** A frame of the request and question cards (capability `requests`, rules 1171 to 1174). No message: nothing of it is among `messages`, and the session keeps none of it. */
  | { readonly kind: "requests"; readonly frame: RequestsServerFrame }
  /** What a `peerSend` came to (rule 1114): `sent`, `waiting` or the code that refused it, never what the receiver did with the item. */
  | { readonly kind: "peer_result"; readonly result: PeerResultFrame }
  /** A `hello` that came (rule 1115): no message, shown on a test screen at most; one of a kind this build doesn't know is passed on for the screen to skip. */
  | { readonly kind: "peer_item"; readonly item: PeerItemFrame }
  /** The newest `hello`s that came, in answer to a `peerItemsGet` (rule 1115), or `full_device_required` on a web device. */
  | { readonly kind: "peer_items"; readonly items: PeerItemsFrame }
  /** Where each signed schedule entry of a pod app stands (capability `pod_app_routines`, rule 1094): content-free states. */
  | { readonly kind: "app_routines"; readonly routines: AppRoutinesFrame }
  /** Which keys of a pod app are set (capability `pod_app_server`, rule 1090): names, dates and last four characters, never a value. */
  | { readonly kind: "app_secrets"; readonly secrets: AppSecretsFrame }
  /** The person's preferences as the server keeps them, told whole on a sync and at each change (rule 1000). */
  | { readonly kind: "prefs"; readonly prefs: PrefsFrame }
  /** Your Sylo's answer to a `remote_*` request this device sent (rule 844): the sessions, the lines, or how the call ended, by its `requestId`. */
  | {
      readonly kind: "remote";
      readonly frame:
        | RemoteSessionsFrame
        | RemoteLinesFrame
        | RemoteResultFrame
        | RemoteFilePartFrame
        | RemoteFolderFrame
        | RemoteFileFoundFrame
        | RemoteModelListFrame
        | RemoteFolderListFrame
        | RemoteSetupResultFrame
        | RemoteMovedFrame
        | RemoteMarksFrame;
    }
  /**
   * A `remote_*` request wasn't sent (the connection isn't open at minor 85 or more) or went with the connection that carried it (closed before its answer). It's never sent late.
   * `code` is present when the connection will not carry that request at all (`device_required`: a companion's words, start, interrupt, file, models or setup, rule 253),
   * or `attach_count` (more pictures and files than the connection said it takes: 8 where it spoke `attach_eight`, else 4), so whoever asked knows at once it was
   * refused and never reached your Sylo. Words, a start or a stop that this connection cannot carry (it is not open at the Remote
   * minor: `unavailable`, or too old for the frame: `unsupported`) say so too: nothing was sent, so whoever asked is not left to wait for an answer. A request given up with
   * its connection after it was sent has no code (whether it ran is not known). It is this session's own event and never crosses the wire.
   */
  | {
      readonly kind: "remote_not_sent";
      readonly requestId: string;
      readonly code?: "device_required" | "attach_count" | "unavailable" | "unsupported";
    }
  /** A side thread was erased, from this device or another: its messages with a lower `seq` go, and what was streamed there (rule 64). */
  | { readonly kind: "erased"; readonly thread: string; readonly seq: number }
  /** A message was deleted for good, from this device or another: it goes, with its reaction and what was streamed on it (rule 645). */
  | { readonly kind: "message_deleted"; readonly message: number; readonly seq: number }
  /** The history your Sylo keeps apart lags behind what it wrote, since `since`, or caught up then (rules 66 to 68). Nothing sent is lost. */
  | { readonly kind: "history"; readonly lagging: boolean; readonly since: number }
  /** The person's reaction on message `seq` as your Sylo keeps it, set on this device or another (rule 70): never your Sylo's own. */
  | { readonly kind: "reaction"; readonly reaction: KeptReactionFrame }
  /**
   * Your Sylo's own reaction on the person's message `seq`, or without `emoji` that it took it back (rules 121 to 123). A kind of its own, so
   * nothing that shows the person's reactions can take it for one of theirs.
   */
  | { readonly kind: "sylo_reaction"; readonly reaction: SyloReactionFrame }
  /** The person's linked hosts, as your Sylo lists them whenever the list changes (rule 79): the whole list each time. */
  | { readonly kind: "hosts"; readonly hosts: readonly ListedHost[] }
  /** All your Sylo keeps of a side thread, changed on this device or another: it replaces what was shown for that thread (rules 90 and 93). */
  | { readonly kind: "thread"; readonly thread: ThreadFrame }
  /**
   * A chat entry where `thread` was sent before (capability `chats`, rule 1105): a side entry also settles this device's change as `thread` does. A sync that holds
   * one means the list is built from entries; one of a kind this version doesn't name is passed on too, for the list to skip.
   */
  | { readonly kind: "chat"; readonly chat: ChatFrame }
  /** A page of the chats list past the entries the client holds (rule 1106), in rule 1105's order; `more` says another `chats_get` has more to read. */
  | { readonly kind: "chats_page"; readonly page: ChatsPageFrame }
  /** A pause or an unlink of a host wasn't sent: the connection isn't open, or your Sylo takes no hosts. It's never sent late. */
  | { readonly kind: "host_not_sent"; readonly action: "pause" | "forget" }
  /** Your Sylo asks the devices for a sub-intent, or no longer does (rule 102). A device that signs one for its scope has answered an open one. */
  | { readonly kind: "intent_request"; readonly request: IntentRequestFrame }
  | { readonly kind: "task_key"; readonly key: TaskKeyFrame }
  /** The consent page of the account this device is connecting (rule 106), which it opens only once its own check passes. */
  | { readonly kind: "account_consent"; readonly consent: AccountConsentFrame }
  /** How connecting or removing an account ended, from this device or another (rules 107 and 108). */
  | { readonly kind: "account_result"; readonly result: AccountResultFrame }
  /** Connecting or removing an account wasn't sent: the connection isn't open, takes no accounts, or the device can't sign. Never sent late (rule 109). */
  | { readonly kind: "account_not_sent"; readonly connectId: string }
  /** How a change of a connection's permissions ended, from this device or another (rule 798). */
  | { readonly kind: "permissions_result"; readonly result: PermissionsResultFrame }
  /** A change of permissions wasn't sent: the connection isn't open at minor 79, or the device can't sign a sub-intent (rule 797). */
  | { readonly kind: "permissions_not_sent"; readonly requestId: string }
  /** What each connector offers here, as the sync told it (rule 783): the whole list each time. */
  | { readonly kind: "connectors"; readonly connectors: readonly ListedConnector[]; readonly catalogue?: CatalogueOffer }
  /** The accounts the server holds, as a companion that holds no keys is told them (rule 1038): the whole list each time. */
  | { readonly kind: "connections_held"; readonly held: ConnectionsHeldFrame }
  /** How setting, renewing or dismissing a pre-approval this connection asked for ended (rule 805). */
  | { readonly kind: "preapproval_result"; readonly result: PreapprovalResultFrame }
  /** The pre-approvals the server holds now, the whole list each time (rule 805). */
  | { readonly kind: "preapprovals"; readonly items: readonly PreapprovalItem[] }
  /** An action held under a pre-approval, or how it ended (rule 806). */
  | { readonly kind: "held"; readonly held: HeldFrame }
  /** A request about a pre-approval wasn't sent: the connection isn't open at minor 80, or the device can't sign (rules 801, 802 and 804). */
  | { readonly kind: "preapproval_not_sent"; readonly requestId: string }
  | { readonly kind: "refused"; readonly code: ErrorCode; readonly pending?: Pending }
  | { readonly kind: "unreadable"; readonly code: ErrorCode }
  | { readonly kind: "outdated" }
  /**
   * A proven connection's server didn't prove a frame (rule 1169): its `welcome`, and the session closes the connection and connects no more
   * (`serverUnproven`); or a `rekey`, which is ignored, and nothing is signed for it. `code` is the core's, or `missing` for a frame with no proof.
   */
  | { readonly kind: "server_unproven"; readonly frame: "welcome" | "rekey"; readonly code: string }
  | { readonly kind: "disconnected" }
  | { readonly kind: "steered_as_message" }
  | { readonly kind: "stop_sent"; readonly run?: Run }
  | { readonly kind: "stop_not_sent" }
  | { readonly kind: "not_sent"; readonly problem: InputProblem };

/** What one input to the session asks of the connection: wire texts to send in order, events to show, and whether to start the connection over. */
export interface Step {
  readonly frames: readonly string[];
  readonly events: readonly ChatEvent[];
  readonly shouldReconnect: boolean;
  /** Signatures this step started that settle later; the caller answers each with `signed`. Absent when none. */
  readonly signing?: readonly AskedSign[];
}

export interface SessionOptions {
  /** The highest seq the client holds, sent in the first `hello`. */
  readonly afterSeq: number;
  /** The client's name and version for `hello`, such as `sylo-chat/0.1.0`: for logs, never anything of the person's. */
  readonly client?: string | (() => string);
  /** A fresh id for each of the person's messages, random (a UUID will do): the client protocol's rule 16. */
  readonly newId: () => string;
  readonly now?: () => number;
  /** The device that signs sessions for a sealed Sylo; without one, the client speaks only to a plaintext one. */
  readonly signer?: SessionSigner;
  /**
   * An install pinned to a server a person runs for themselves: each connection it opens with a nonce is proven (rules 1168 and 1169). None for every
   * other install, whose `hello` and handling of `welcome` and `rekey` are as they always were.
   */
  readonly serverProofs?: ServerProofs;
  /**
   * The time zone the device is in now, by its IANA name (`Intl.DateTimeFormat().resolvedOptions().timeZone`), read as each connection
   * opens: `hello` carries it to a Sylo that takes it, for the person's days (rule 246). None when absent, or when it answers undefined.
   */
  readonly zone?: () => string | undefined;
  /**
   * The language and region the device is set to, a BCP 47 tag such as `en-US`, read as each connection opens: `hello` carries it to a Sylo of minor 143 or more, so a
   * forecast and a plan are told in the person's units (rule 990). None when absent, or when it answers undefined.
   */
  readonly locale?: () => string | undefined;
  /**
   * The capabilities `hello` says this build has code for (`caps.ts`, rule 10); `ADVERTISED_CAPS` when absent. It is for tests: a build says what it has and no more.
   */
  readonly caps?: readonly Cap[];
  /**
   * This client is a browser's companion (rules 250 to 260): it holds no key of the person's, so its connections open with the grant a full
   * device signed for it and a proof its session key signs for each (`prove`), and it sends nothing only a full device sends (rule 253).
   */
  readonly companion?: true;
}

/** Where in the conversation the person writes: a side thread, or the main thread when `thread` is absent (rules 53 to 56). */
export interface Where {
  readonly thread?: string;
  /** The message a `send` answers (rule 640); left off a connection below `REPLY_MINOR`, whose server reads the quote lines of the words alone. */
  readonly replyTo?: ReplyTo;
  /**
   * The message of your Sylo's whose quick reply this `send` is a tap on (rule 269), its `messageId`: the words are the reply's label. Left off a connection below
   * `TAPPED_MINOR`, whose server tells a tap from typed words by the labels it offered (the commands spec, rule 169).
   */
  readonly tapped?: string;
  /**
   * The `clientMessageId` a `send` goes under when the client made it before the session took the message (words held until a chat linked, kept on the device
   * under that id, or a message that waited for its pictures to go up); the session makes one otherwise. A message already waiting under it is not queued twice.
   */
  readonly clientMessageId?: string;
}

function threadOf(where: Where): { readonly thread?: string } {
  return where.thread === undefined ? {} : { thread: where.thread };
}

/** The turn that started a run and the message that opened the reply it was started in (rule 172), where its frame names them. */
function startedIn(frame: { readonly turn?: string | undefined; readonly opener?: string | undefined }): { readonly turn?: string; readonly opener?: string } {
  return { ...(frame.turn === undefined ? {} : { turn: frame.turn }), ...(frame.opener === undefined ? {} : { opener: frame.opener }) };
}

function replyingTo(where: Where): { readonly replyTo?: ReplyTo } {
  if (where.replyTo === undefined) {
    return {};
  }
  const { messageId, quote, selected } = where.replyTo;
  return { replyTo: { messageId, quote, ...(selected === undefined ? {} : { selected }) } };
}

/** A reply as a server that did not say `reply_selection` takes it (rule 642): to the message whose quote is the words selected. */
export const withoutSelected = ({ selected: _, ...replyTo }: ReplyTo): ReplyTo => replyTo;

function tappedOn(where: Where): { readonly tapped?: string } {
  return where.tapped === undefined ? {} : { tapped: where.tapped };
}

export class ChatSession {
  #highestSeq: number;
  #helloAfterSeq = 0;
  /**
   * A companion's connection (rule 250): `proving` has its first `welcome`, with the challenge, and waits for the proof `prove` sends;
   * `proven` sent it, and is open at the `welcome` your Sylo sends once the proof passed (rule 251).
   */
  #phase: "closed" | "hello" | "proving" | "proven" | "open" = "closed";
  #isSyncing: boolean = false;
  #pingsInFlight = 0;
  #lastTypingAt = Number.NEGATIVE_INFINITY;
  #isOutdated: boolean = false;
  #presence: PresenceFrame | undefined;
  readonly #pending = new Map<string, Pending>();
  /** Whether this device last said it shows task stills (rule 868): kept across connections, sent again after each `welcome`. */
  #thumbsOn: boolean = false;
  #hidden: boolean = false;
  readonly #streams = new Map<string, string>();
  readonly #runs = new Map<string, Run>();
  /** The frames each held run was told in, its start and its latest update: what a client keeps of its open runs across a restart (`keepableOpen`). */
  readonly #runFrames = new Map<string, { readonly start: RunStartFrame; readonly update?: RunUpdateFrame }>();
  /**
   * The runs the last sync neither announced nor ended, each with its frames: one listing can miss a run that is still going. They aren't among `runs`,
   * and a frame that names one before the next sync ends takes it back; a client that had forgotten it would ignore its steps and its end.
   */
  readonly #leftOut = new Map<string, { readonly run: Run; readonly told?: { readonly start: RunStartFrame; readonly update?: RunUpdateFrame } | undefined }>();
  readonly #cards = new Map<string, CardFrame>();
  /** The open approval cards, by `cardId`: each as it opened, which no later open frame under its id replaces (rule 96). */
  readonly #approvals = new Map<string, ApprovalCardFrame>();
  /** The open approval cards that came again changed: nothing is signed under one until it ends (rule 96). */
  readonly #changedApprovals = new Set<string>();
  /** This device's answers to approval cards, kept until the card shows another state or the approval is refused (rule 97). */
  readonly #answering = new Map<string, ApproveFrame | DeclineFrame>();
  /** The open routine cards, by `cardId`: each as it opened, which no later open frame under its id replaces (rule 113). */
  readonly #routineCards = new Map<string, RoutineCardFrame>();
  /** The open routine cards that came again changed: nothing is signed under one until it ends (rule 113). */
  readonly #changedRoutineCards = new Set<string>();
  /** This device's answers to routine cards, kept until the card shows another state or the intent is refused (rule 119). */
  readonly #routineAnswers = new Map<string, RoutineIntentFrame | DeclineFrame>();
  /** Renewals this device sent, by routine, kept until `routines` lists the renewal as the routine's intent or it is refused (rule 119). */
  readonly #renewals = new Map<string, { readonly frame: RoutineIntentFrame; readonly intentId: string }>();
  /** This device's pauses and resumes, by routine, kept until `routines` shows that state (rule 119). */
  readonly #pausing = new Map<string, boolean>();
  /** Every routine your Sylo holds, as it last listed them (rule 116): none until a connection of minor 4 or more says. */
  #routines: RoutinesFrame | undefined;
  /** This connection's `routine_run` requests waiting for their answer (rule 132): never sent again. */
  readonly #runsAsked = new Set<string>();
  /** The `remote_*` requests sent on this connection and not answered, oldest first: given up with the connection (`remote_not_sent`), at most `MAX_REMOTE_ASKED`. */
  readonly #remoteAsked = new Set<string>();
  /** The latest `remote_marks` this connection brought, for whoever starts listening after it (rule 1080); gone with the connection. */
  #marksHeard: RemoteMarksFrame | undefined;
  /** The latest `bundles` this connection brought, for whoever starts listening after it (rule 1087); gone with the connection. */
  #bundlesHeard: BundlesFrame | undefined;
  /** The latest `builtin_skills` this connection brought (rule 1096); gone with the connection. */
  #builtinSkillsHeard: BuiltinSkillsFrame | undefined;
  #uncensoredHeard: UncensoredFrame | undefined;
  /** The latest `app_grants` this connection brought (rule 1088); gone with the connection. */
  #grantsHeard: AppGrantsFrame | undefined;
  /** The latest `pod_logins` this connection brought (rule 1091); gone with the connection. */
  #podLoginsHeard: PodLoginsFrame | undefined;
  /** The latest `contacts` this connection brought (rule 1112); gone with the connection. */
  #contactsHeard: ContactsFrame | undefined;
  /** This connection's `routine_set` ops waiting for their answer (rule 992): never sent again. */
  readonly #setsAsked = new Set<string>();
  readonly #rebuildAsked = new Set<string>();
  readonly #dreamAsked = new Set<string>();
  /** This connection's `model_key_check` and `model_set` ops waiting for their answer (rules 904 and 905): never sent again. */
  readonly #modelAsked = new Map<string, "check" | "set">();
  /** This connection's sign-ins waiting on their end (rule 941): told each `model_link` until it is done or failed. */
  readonly #linksAsked = new Set<string>();
  #model: ModelSettingsFrame | undefined;
  /** This connection's `diagnostics_list` requests waiting for their answer (rule 167): never sent again. */
  readonly #diagnosticsAsked = new Set<string>();
  /** This connection's `messages_around` requests waiting for their answer (rule 388): never sent again. */
  readonly #aroundAsked = new Set<string>();
  /** This connection's `messages_search` requests waiting for their answer (rule 509): never sent again. */
  readonly #searchesAsked = new Set<string>();
  /** This connection's `sparks_get` requests waiting for their answer (rule 576): never sent again. */
  readonly #sparksAsked = new Set<string>();
  /** This connection's `view_open` requests waiting for their offer (rule 338): never sent again. */
  readonly #viewsAsked = new Set<string>();
  /** The views this connection was offered and that haven't ended (rule 343): only these does it control or close. */
  readonly #views = new Set<string>();
  /** The sign-in requests open or filling, as their latest `signin` said them (rule 591): the sync on each connection names them again. */
  readonly #signins = new Map<string, SigninFrame>();
  /** The requests this device answered or declined: a second reply to one is refused (rule 594). */
  readonly #signinsAnswered = new Set<string>();
  /**
   * The answer or decline of each of those, kept until your Sylo settles the request: sent now when the connection is open, and again after each
   * sync that still shows that request open (the answer may have gone into a connection that was already dead, or been given while there was none),
   * and dropped once the request shows any other state or the sync does not name it. Your Sylo takes only the first answer to a request, so
   * sending the same one again adds nothing.
   */
  readonly #signinReplies = new Map<string, SigninReply>();
  /** This connection's `greet` ops waiting for their answer (rule 213): never sent again. */
  readonly #greetsAsked = new Set<string>();
  /** This connection's `onboarding_answer` ops waiting for their answer (rule 290): never sent again. */
  readonly #onboardingAsked = new Set<string>();
  /** The latest `onboarding` this connection read (rule 285): none until one comes, and none kept from a connection before. */
  #onboarding: OnboardingFrame | undefined;
  /** This connection's `stickers_seen` and `sticker_claim` ops waiting for their answer (rule 245): never sent again by the session. */
  readonly #stickerOps = new Set<string>();
  /** This connection's journal reads waiting for their answer (rule 324): never sent again by the session. */
  readonly #journalOps = new Set<string>();
  /** This connection's document reads and ops waiting for their answer (rules 434 to 440): never sent again by the session. */
  readonly #artifactReads = new Map<string, "list" | "get">();
  readonly #artifactOps = new Set<string>();
  /** The latest `journal` this connection read (rule 317): none until one comes, and none kept from a connection before. */
  #journal: JournalFrame | undefined;
  /** The latest `stickers` this connection read (rule 242): none until one comes, and none kept from a connection before. */
  #stickers: StickersFrame | undefined;
  /** This connection's `todo_op`s waiting for their answer (rule 353): never sent again by the session. */
  readonly #todoOps = new Set<string>();
  /** The latest `todos` this connection read (rule 350): none until one comes, and none kept from a connection before. */
  #todos: TodosFrame | undefined;
  /** The latest `reminders` this connection read (rule 878): none until one comes, and none kept from a connection before. */
  #reminders: RemindersFrame | undefined;
  /** The person's notes as this client holds them, under the marker of their store (rules 138 to 141). */
  readonly #held = new HeldNotes();
  /** A screen shows the notes: they are listed, and listed again whenever your Sylo says the list is stale (rule 139). */
  #notesWanted: boolean = false;
  /** This connection's `notes` came: until it does, nothing says the notes held are current. */
  #notesHeard: boolean = false;
  #notesStale: boolean = false;
  /** Your Sylo answered a list with `no_keys`, or with another code: it is asked again once keys come, or when the screen asks (rules 149 and 150). */
  #notesLocked: boolean = false;
  #notesBusy: boolean = false;
  /** The `requestId` of the list of the newest notes on its way, and of the next page with the id it was asked below. */
  #listRequest: string | undefined;
  #moreRequest: { readonly id: string; readonly before: number } | undefined;
  /** The ops this device sent that your Sylo hasn't answered, by `opId`, in the order made: sent again after each `welcome` (rule 148). */
  readonly #noteOps = new Map<string, KeptNoteOp>();
  /** The ops given up at their time while this connection could still answer them: ids alone, let go with the connection (rule 174). */
  readonly #givenUp = new Set<string>();
  // The runs and cards the current connection's sync named: those it didn't have ended while this client was away.
  readonly #announced = new Set<string>();
  /** The order each open frame was first taken in, by the frame the session holds: what a client keeping fewer than all of its open items lets go first (`keepableOpen`). */
  readonly #heardAt = new WeakMap<object, number>();
  #heardCount = 0;
  /** Whether a connection of this session has opened (`welcome`): what a previous launch kept (`restoreOpen`) comes only before that, never over what a connection told. */
  #hasWelcomed = false;
  readonly #client: string | (() => string) | undefined;
  readonly #newId: () => string;
  readonly #now: () => number;
  readonly #signer: SessionSigner | undefined;
  readonly #serverProofs: ServerProofs | undefined;
  /** Whether the open connection's own proof of the server said it is proven (rule 1168): then nothing of it is taken without a proof of the connection. */
  #serverProving: boolean = false;
  /** The nonce the open connection's `hello` carried (rule 1168): its `welcome` and each `rekey` are taken only with a proof for it. */
  #serverNonce: string | undefined;
  /** The code a proven connection's `welcome` was refused with (rule 1169): the session connects no more until it is started again. */
  #serverUnproven: string | undefined;
  readonly #zone: (() => string | undefined) | undefined;
  readonly #locale: (() => string | undefined) | undefined;
  /** The language the person set the app to, told to a Sylo that speaks `reply_language` after each `welcome` and when it changes. */
  #language: string | undefined;
  readonly #caps: readonly Cap[];
  /** Whether this device can answer a sign-in from its Vault now, as the app last said (`setSigninAnswers`): `hello` names `signin_answers` only then. */
  #signinAnswers = false;
  /** What the open connection's `hello` said of it, so a change since is known to need a new connection. */
  #signinAnswersSaid = false;
  readonly #isCompanion: boolean;
  /** A place told while no connection was open: sent once after the next `welcome`. */
  #placePending: { readonly text?: string } | undefined;
  /** The challenge of the companion's connection waiting for its proof: a proof made for another connection goes nowhere. */
  #challenge: string | undefined;
  /** The login is over, or this device was removed: nothing more goes to the account, and the client connects no more (rules 255 and 258). */
  #hasEnded: boolean = false;
  /** The device list as your Sylo last said it (rule 256); none until a connection of minor 20 or more says. */
  #devices: DevicesFrame | undefined;
  /** The latest `keeping` this connection read (rule 157): none until one comes, and none kept from a connection before. */
  #keeping: KeepingFrame | undefined;
  /** The changes of the setting this device sent that your Sylo hasn't answered, by `opId`, in the order made (rule 158). */
  readonly #keepingSets = new Map<string, KeptKeepingSet>();
  /** The latest `autonomy` this connection read (rule 224): none until one comes, and none kept from a connection before. */
  #autonomy: AutonomyFrame | undefined;
  /** The changes of the level this device sent that your Sylo hasn't answered, by `opId`, in the order made (rule 225). */
  readonly #autonomySets = new Map<string, KeptAutonomySet>();
  /** The open confirm cards, by `cardId`: each as it opened, which no later open frame under its id replaces (rule 228). */
  readonly #confirmCards = new Map<string, ConfirmCardFrame>();
  /** The open confirm cards that came again changed: no yes goes under one, though a no still does (rule 228). */
  readonly #changedConfirmCards = new Set<string>();
  /** This device's answers to confirm cards, kept until the card shows another state (rule 229). */
  readonly #confirmAnswers = new Map<string, ConfirmAnswerFrame>();
  /** Your Sylo's open requests to change the vault or the level, by `requestId` (rule 820): each as it opened. */
  readonly #vaultRequests = new Map<string, VaultRequestFrame>();
  /** This device's answers to them, kept until the request shows another state (rule 822). */
  readonly #vaultAnswers = new Map<string, VaultAnswerFrame>();
  /** The runs whose wait the person turned down with "Not now" (rule 342), each with the wait it was (`waitOf`): a durable fact until the run ends or shows another wait, sent now and again after each sync that still shows that wait. */
  readonly #declinedWaits = new Map<string, string>();
  /** The activation key of the connection's Sylo, from its `welcome` or latest `rekey`: what sessions are signed for. */
  #activationKey: string | undefined;
  /** Whether the device keeps a sub-intent for `logins` signed for this connection while it is open (`holdLoginsLease`, rule 1092): the device's word, never a request's. */
  #loginsLease: boolean = false;
  /** The presence this connection last heard, to tell when your Sylo went to sleep while it was open. */
  #heardPresence: PresenceFrame["state"] | undefined;
  /** How many sessions this client has sent, over its life: an op sent before one is behind it in the server's order. */
  #sessionsSent: number = 0;
  /** `#sessionsSent` when this connection opened: one sent since went on this connection. */
  #sessionsAtConnect: number = 0;
  /**
   * For each of the person's messages put on this connection, `#sessionsSent` when a session of this device's went ahead of it here, undefined when
   * none did: which go again when keys may have come (`#resendForKeys`).
   */
  readonly #wiredBehind = new Map<string, number | undefined>();
  /** Your Sylo dropped its keys while connected: the next message goes after a fresh session, so it needn't wait for a `rekey`. */
  #needsSession: boolean = false;
  /** Your Sylo's name and character as it last said them. */
  #profile: SyloProfileFrame | undefined;
  /**
   * The name and character this device set, and what the person would like to be called when it set that too (a name, or `null` to take it
   * away), sent again after a sync that doesn't show them (rules 51 and 236).
   */
  #wantedProfile: WantedProfile | undefined;
  /** The record of apps, saved skills and soul as the server last told it (rule 837). */
  #apps: AppsFrame | undefined;
  /** What this device changed in the record, sent again after a sync that doesn't show it (rule 838). */
  #wantedApps: AppsChange | undefined;
  /** The preferences as the server last told them (rule 1000). */
  #prefs: PrefsFrame | undefined;
  /** What this device changed in them, sent again after a sync that doesn't show it (rule 1000). */
  #wantedPrefs: PrefsChange | undefined;
  /** A move's begin and ends asked while the connection wasn't open, sent at its welcome (rules 958 and 959). */
  #movesWaiting: { readonly begin?: string; readonly aborts: readonly string[] } = { aborts: [] };
  /** Whether the history your Sylo keeps apart lags, as its latest `history` said since the `welcome` (rule 67). */
  #historyLagging: boolean = false;
  /** The side threads this device asked to erase, asked again after each `welcome` until their erasure comes (rule 65). */
  readonly #erasing = new Set<string>();
  /** The seqs of messages this device asked to delete whose `message_deleted` hasn't come yet (rule 647). */
  readonly #deleting = new Set<number>();
  /** This device's reactions your Sylo hasn't shown back yet, by the message's seq, with the thread it's in (rule 72). */
  readonly #reacting = new Map<number, { readonly emoji?: string; readonly thread?: string }>();
  /** The minor the connection speaks, from its `welcome`: only 1 or more takes device hosts' frames (rule 10). */
  #minor = 0;
  /** The capabilities the connection's `welcome` named (rule 10): none before the first, or from a Sylo that did not answer `caps`. */
  #settledCaps: ReadonlySet<string> = new Set();
  /** The highest minor the connection's Sylo speaks, from its `welcome` (rule 10); none before the first. */
  #serverMinor: number | undefined;
  /** A `hello` was refused since the latest `welcome`: the next carries no `zone`, which a Sylo older than that one refuses (rule 246). */
  #helloRefused: boolean = false;
  /** The person's linked hosts, as your Sylo last listed them (rule 79). */
  #hosts: readonly ListedHost[] = [];
  /** What each connector offers here, as the latest sync told it (rule 783); none before a connection of minor 74 or more says. */
  #connectors: readonly ListedConnector[] | undefined;
  #catalogue: CatalogueOffer | undefined;
  /** The accounts the server held at its latest `connections_held` (rule 1038): none before a companion of minor 226 or more is told. */
  #heldConnections: ConnectionsHeldFrame | undefined;
  /** The intent requests this connection answered with a sub-intent (rule 103). */
  readonly #answeredRequests = new Set<string>();
  /** The open requests for the `peers` secret this connection heard, by reason: one the device didn't sign for yet is tried again (`answerPeers`). */
  readonly #peersRequests = new Map<PeersReason, IntentRequestFrame>();
  /** This device's changes to side threads your Sylo hasn't shown back yet, by thread, the latest last (rule 93). */
  readonly #threadChanges = new Map<string, ThreadChange>();
  /** A sealed Sylo's `welcome` came and the `hosts` that every sync but one without keys holds hasn't (rules 48 and 79). */
  #isSyncHeld: boolean = false;
  /** The sync's replay may have left messages out, so a skipped seq before its first message is a gap, not an erasure (rule 40). */
  #replayMayLack: boolean = false;
  /** The highest seq the client held when the sync began: a gap is counted from there. */
  #syncFrom = 0;
  #frames: string[] = [];
  #events: ChatEvent[] = [];
  #shouldReconnect: boolean = false;
  /** Bumped by each connection that opens and closes: a signature made for one is never sent on the next. */
  #generation = 0;
  #signTokens = 0;
  /** Signatures asked for and not answered, by token, each for one connection and activation key. Held in memory only. */
  readonly #unsigned = new Map<
    number,
    {
      readonly generation: number;
      readonly activationKey: string | undefined;
      readonly then: (frame: SessionFrame | undefined) => void;
      readonly stale: () => void;
    }
  >();
  /** Signatures asked for in this step, handed to the caller by `#step`. */
  #asked: AskedSign[] = [];
  /** The token of the session signature this connection waits on: until it answers, nothing else goes, so the session's keys still come first. */
  #signing: number | undefined;
  /** What was to go while the session was being signed, in order, sent after it. */
  #heldFrames: string[] = [];
  /** How many of the step's first frames are the session itself, which go at once while the rest is held. */
  #through = 0;
  /** The person's feed as this client holds it, and the updates and changes it asked for (rules 326 to 336). */
  readonly #feed = new HeldFeed({
    open: () => this.#phase === "open",
    minor: () => this.#minor,
    newId: () => this.#newId(),
    send: (wire) => this.#frames.push(wire),
    tell: (event) => this.#events.push(event),
    signIfNeeded: () => {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
    },
    now: () => this.#now(),
    sessions: () => this.#sessionsSent,
  });
  /** The person's Files this client asks for (rules 767 to 780). */
  readonly #files = new HeldFiles({
    open: () => this.#phase === "open",
    minor: () => this.#minor,
    companion: () => this.#isCompanion,
    folders: () => speaks(this.speech, "app_folders"),
    driveFolders: () => speaks(this.speech, "drive_folders"),
    driveUpload: () => speaks(this.speech, "drive_folders"),
    driveTrash: () => speaks(this.speech, "drive_trash"),
    docTrash: () => speaks(this.speech, "doc_trash"),
    driveBigFiles: () => speaks(this.speech, "drive_big_files"),
    send: (wire) => this.#frames.push(wire),
    relay: () => this.#lockedRelay,
    tell: (event) => this.#events.push(event),
  });
  /** A browser's key page, as the road for the Locked writes that carry its passkey's statement (`attachLockedRelay`); none on any other client. */
  #lockedRelay: ((wire: string) => void) | undefined;
  /** Locked as this device asks for it (capability `drive_locked`). */
  readonly #locked = new HeldLocked({
    open: () => this.#phase === "open",
    takesFiles: () => this.#files.takes,
    companion: () => this.#isCompanion,
    driveLocked: () => speaks(this.speech, "drive_locked"),
    send: (wire) => this.#frames.push(wire),
    relay: () => this.#lockedRelay,
    tell: (event) => this.#events.push(event),
    expect: (opId) => this.#files.expect(opId),
    abandon: (named) => this.#files.abandon(named),
  });
  /** The attachments this client sends and asks for (rules 546 to 575). */
  readonly #attachments = new HeldAttachments({
    open: () => this.#phase === "open",
    minor: () => this.#minor,
    send: (wire) => this.#frames.push(wire),
    tell: (event) => this.#events.push(event),
    signIfNeeded: () => {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
    },
  });
  /** The takes this device sent and your Sylo has not acknowledged, and the clips it asked for (rules 521 to 537). */
  readonly #voice = new HeldVoice({
    open: () => this.#phase === "open",
    minor: () => this.#minor,
    newId: () => this.#newId(),
    send: (wire) => this.#frames.push(wire),
    tell: (event) => this.#events.push(event),
    signIfNeeded: () => {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
    },
  });
  /** Phone calls (rules 697 to 724): each call and its lines, the person's notes and End, and the listen-in. */
  readonly #calls = new HeldCalls({
    open: () => this.#phase === "open",
    minor: () => this.#minor,
    newId: () => this.#newId(),
    send: (wire) => this.#frames.push(wire),
    tell: (event) => this.#events.push(event),
    signIfNeeded: () => {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
    },
  });
  /** The kept calls, the call settings, the person's own voice and the Transcendence envelope (rules 708 to 720). */
  readonly #keptCalls = new KeptCalls({
    open: () => this.#phase === "open",
    minor: () => this.#minor,
    companion: () => this.#isCompanion,
    newId: () => this.#newId(),
    send: (wire) => this.#frames.push(wire),
    tell: (event) => this.#events.push(event),
    signIfNeeded: () => {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
    },
  });
  /** Paying from the card store (rules 655 to 664): the requests held, the held request relayed to this device, the stop. */
  readonly #pays = new HeldPays({
    open: () => this.#phase === "open",
    minor: () => this.#minor,
    companion: () => this.#isCompanion,
    send: (wire) => this.#frames.push(wire),
    tell: (event) => this.#events.push(event),
  });
  /** The person's ideas as this client holds them, and the changes and ratings it sent (rules 493 to 503). */
  readonly #ideas = new HeldIdeas({
    open: () => this.#phase === "open",
    minor: () => this.#minor,
    newId: () => this.#newId(),
    now: () => this.#now(),
    send: (wire) => this.#frames.push(wire),
    tell: (event) => this.#events.push(event),
    signIfNeeded: () => {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
    },
    sessions: () => this.#sessionsSent,
  });
  /** The person's Mepedia pages as this client holds them, and the edits and removals it sent (rules 186 to 195). */
  readonly #pages = new HeldPages({
    open: () => this.#phase === "open",
    minor: () => this.#minor,
    now: () => this.#now(),
    newId: () => this.#newId(),
    send: (wire) => this.#frames.push(wire),
    tell: (event) => this.#events.push(event),
    signIfNeeded: () => {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
    },
  });

  /** The sources facts cite as this client holds them (rules 359 to 386). */
  readonly #sources = new HeldSources({
    open: () => this.#phase === "open",
    minor: () => this.#minor,
    newId: () => this.#newId(),
    send: (wire) => this.#frames.push(wire),
    tell: (event) => this.#events.push(event),
    signIfNeeded: () => {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
    },
  });

  constructor(options: SessionOptions) {
    this.#highestSeq = options.afterSeq;
    this.#client = options.client;
    this.#newId = options.newId;
    this.#now = options.now ?? Date.now;
    this.#signer = options.signer;
    this.#serverProofs = options.companion === true ? undefined : options.serverProofs;
    this.#zone = options.zone;
    this.#locale = options.locale;
    this.#caps = options.caps ?? ADVERTISED_CAPS;
    this.#isCompanion = options.companion === true;
  }

  get highestSeq(): number {
    return this.#highestSeq;
  }

  /** Whether the connection has its `welcome`: messages go straight out, and stop and typing can be sent. */
  get isOpen(): boolean {
    return this.#phase === "open";
  }

  /** Whether the sync after `welcome` is still coming in. */
  get isSyncing(): boolean {
    return this.#isSyncing;
  }

  /** Your Sylo speaks a newer major version: this client stops reconnecting. */
  get isOutdated(): boolean {
    return this.#isOutdated;
  }

  /** A browser's companion session, which signs nothing (rules 250 to 260). */
  get isCompanion(): boolean {
    return this.#isCompanion;
  }

  /**
   * The login this session spoke under is over: a companion's grant ended or its proof was refused for good (rules 251 and 255), or this
   * device was removed (rule 258). The client stops reconnecting, and sends nothing more.
   */
  get hasEnded(): boolean {
    return this.#hasEnded;
  }

  /**
   * The code the server's proof of this connection's `welcome` was refused with (rule 1169): the connection is closed and the client connects no more until
   * it is started again. Undefined otherwise.
   */
  get serverUnproven(): string | undefined {
    return this.#serverUnproven;
  }

  /** The device list as your Sylo last said it (rule 256), or undefined until one comes: never on a companion's connection. */
  get devices(): DevicesFrame | undefined {
    return this.#devices;
  }

  /**
   * The companion's proof for the connection whose `welcome` carried `challenge` (rules 250 and 251): the grant a device signed for this
   * browser and the proof its session key signed for this connection, base64url. A proof for another connection goes nowhere. What waited
   * goes only after the `welcome` that follows the proof: a frame your Sylo took before it finished checking would close the connection.
   */
  prove(challenge: string, companion: { readonly grant: string; readonly proof: string }): Step {
    if (this.#phase !== "proving" || challenge !== this.#challenge) {
      return this.#step();
    }
    this.#challenge = undefined;
    this.#frames.push(encodeClientFrame({ type: "companion", grant: companion.grant, proof: companion.proof }));
    this.#phase = "proven";
    return this.#step();
  }

  get presence(): PresenceFrame | undefined {
    return this.#presence;
  }

  /** Your Sylo's name and character as it last said them, if it has any. */
  get profile(): SyloProfileFrame | undefined {
    return this.#profile;
  }

  /** The person's apps, saved skills and soul in use as the server last told them, if it has told any (rule 837). */
  get appsRecord(): AppsFrame | undefined {
    return this.#apps;
  }

  /**
   * The record as this device shows it (rule 838): the server's last word with what this device changed and the server doesn't show yet laid over it,
   * so a change appears at once, and undefined while neither a record nor a change exists (the build's defaults then stand, apps spec rule 5).
   */
  get appsView(): AppsRecord | undefined {
    if (this.#apps === undefined && this.#wantedApps === undefined) {
      return undefined;
    }
    const held: AppsRecord = this.#apps === undefined ? emptyAppsRecord() : recordOfFrame(this.#apps);
    return this.#wantedApps === undefined ? held : applyChange(held, this.#wantedApps);
  }

  /** How each Hub tool app of the record stands on the person's Sylo, as it last said (rule 837); undefined from a Sylo below `HUB_STATUS_MINOR`. */
  get hubStatus(): HubStatus | undefined {
    return this.#apps?.hub;
  }

  /** Whether the record of apps travels on this connection: it is open, and its `welcome` said minor 85 or more (rule 842). */
  get takesApps(): boolean {
    return this.#phase === "open" && this.#minor >= APPS_MINOR;
  }

  /** Whether `setApps(change)` would be refused on this connection, and why: a companion adding an app (an offered one aside once the server said so) or changing the soul. */
  refusesApps(change: AppsChange): "device_required" | undefined {
    const held = this.#apps === undefined ? undefined : recordOfFrame(this.#apps);
    return this.#isCompanion && addsOrChangesSoul(change, held, { offered: speaks(this.speech, "companion_offered_apps") }) ? "device_required" : undefined;
  }

  /**
   * The person changed their apps, the skills they saved or the soul they use (rules 836 to 840): each member given replaces the one kept, each left out
   * stays. Sent now on an open connection of minor 85 or more, and again after any sync that doesn't show it (rule 838); kept, and sent once a connection
   * carries it, on one below. A change the server would refuse is not sent, with `not_sent`.
   */
  setApps(change: AppsChange): Step {
    // Adding an app or changing the soul is a full device's (rule 836): a companion's is told as refused and never kept, so it isn't shown or sent again.
    if (this.refusesApps(change) !== undefined) {
      this.#events.push({ kind: "refused", code: "device_required" });
      return this.#step();
    }
    const sent = mergeApps(this.#wantedApps, change);
    if (!appsSetFrameSchema.safeParse(appsSetOf(sent)).success) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    this.#wantedApps = sent;
    if (this.takesApps) {
      this.#frames.push(encodeClientFrame(this.#appsSetFrame(sent)));
    }
    return this.#step();
  }

  // A server below `DOCK_MINOR` refuses an `apps` list with a sixth `tab` (`invalid_frame`) and keeps nothing of the change, so a list goes to it with the docked apps
  // past the fifth as `sidebar`. The change itself is kept as the person made it, for the server that takes more.
  #cappedFor(change: AppsChange): AppsChange {
    return change.apps === undefined || this.docksMany ? change : { ...change, apps: cappedApps(change.apps) };
  }

  /** Whether the server on this connection keeps more than five docked apps in the record (client protocol, rule 836): false only once it is open and said a lower minor. */
  get docksMany(): boolean {
    return this.#phase !== "open" || this.#minor >= DOCK_MINOR;
  }

  // The `apps_set` for a change on this connection: `shown` only where the server takes it (rule 836). The change keeps it, so a connection that takes it is sent it.
  #appsSetFrame(change: AppsChange): ReturnType<typeof appsSetOf> {
    const { shown: _shown, ...rest } = change;
    return appsSetOf(this.#cappedFor(this.#minor >= HUB_SHOWN_MINOR ? change : rest));
  }

  /** The person's preferences as the server last told them, if it has told any (rule 1000). */
  get prefsRecord(): PrefsFrame | undefined {
    return this.#prefs;
  }

  /**
   * The preferences as this device shows them (rule 1000): the server's last word with what this device changed and the server doesn't show yet laid
   * over it, so a change appears at once, and undefined while neither a record nor a change exists (the build's defaults then stand).
   */
  get prefsView(): PrefsChange | undefined {
    if (this.#prefs === undefined && this.#wantedPrefs === undefined) {
      return undefined;
    }
    const { type: _type, at: _at, ...held } = this.#prefs ?? { type: "prefs", at: 0 };
    return this.#wantedPrefs === undefined ? held : mergePrefs(held, this.#wantedPrefs);
  }

  /** Whether the preferences travel on this connection: it is open, and its `welcome` said minor 158 or more (rule 1000). */
  get takesPrefs(): boolean {
    return this.#phase === "open" && this.#minor >= PREFS_MINOR;
  }

  /** Whether the Remote journal switch travels on this connection: it is open, and its `welcome` said minor 254 or more (rule 1076). */
  get takesRemoteJournal(): boolean {
    return this.#phase === "open" && this.#minor >= HOST_UNIT_MINOR;
  }

  /** Whether the person's number of tasks at once travels on this connection: it is open, and its `welcome` said minor 248 or more (rule 1000). */
  get takesTasksAtOnce(): boolean {
    return this.#phase === "open" && this.#minor >= TASKS_AT_ONCE_MINOR;
  }

  /**
   * The person changed a preference (rule 1000): each member given replaces the one kept, each left out stays. Sent now on an open connection of minor
   * 158 or more, and again after any sync that doesn't show it; kept, and sent once a connection carries it, on one below. A companion may send it.
   */
  setPrefs(change: PrefsChange): Step {
    const sent = mergePrefs(this.#wantedPrefs, change);
    if (!prefsSetFrameSchema.safeParse({ type: "prefs_set", ...sent }).success) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    this.#wantedPrefs = sent;
    this.#sendPrefs(sent);
    return this.#step();
  }

  /**
   * What the preferences owe the server goes as a `prefs_set`, without the number of tasks at once on a connection below `TASKS_AT_ONCE_MINOR`, which would refuse
   * the member, and not at all when nothing is left.
   */
  #sendPrefs(wanted: PrefsChange): void {
    if (!this.takesPrefs) {
      return;
    }
    const { tasksAtOnce, remoteJournal, driveView, ...rest } = wanted;
    const sent: PrefsChange = {
      ...rest,
      ...(driveView !== undefined && speaks(this.speech, "drive_folders") ? { driveView } : {}),
      ...(tasksAtOnce !== undefined && this.#minor >= TASKS_AT_ONCE_MINOR ? { tasksAtOnce } : {}),
      ...(remoteJournal !== undefined && this.#minor >= HOST_UNIT_MINOR ? { remoteJournal } : {}),
    };
    if (Object.values(sent).some((value) => value !== undefined)) {
      this.#frames.push(encodeClientFrame({ type: "prefs_set", ...sent }));
    }
  }

  /** Whether Remote's requests travel on this connection: it is open at minor 85 or more (rule 844). A companion's carries the two that only look. */
  get takesRemote(): boolean {
    return this.#phase === "open" && this.#minor >= APPS_MINOR;
  }

  /** Whether a session can be read from its end and upwards on this connection (rule 844): Remote's requests, at the minor that brought it. */
  get takesRemoteTail(): boolean {
    return this.takesRemote && this.#minor >= REMOTE_TAIL_MINOR;
  }

  /** Whether the background tasks of a session or a run come on this connection, and one can be read (rule 844): Remote's requests, at the minor that brought them. */
  get takesRemoteTasks(): boolean {
    return this.takesRemote && this.#minor >= REMOTE_TASKS_MINOR;
  }

  /** Whether the ask for a computer's folders, and a mode or model on words, travel on this connection: open, at minor 240 or more (rules 1051 and 844). */
  get takesRemoteFolders(): boolean {
    return this.takesRemote && this.#minor >= REMOTE_FOLDERS_MINOR;
  }

  /** Whether this connection is told how a run now ended (capability `routine_run_end`, rule 134): when it is not, the sheet stops at "started". */
  get takesRoutineRunEnd(): boolean {
    return speaks(this.speech, "routine_run_end");
  }

  /** The set of marks this connection brought last (rule 1080), or none: what a listener that starts late reads, as no event is replayed. */
  get remoteMarksHeard(): RemoteMarksFrame | undefined {
    return this.takesRemoteMarks ? this.#marksHeard : undefined;
  }

  /** Whether a browser's companion may open, grant and call pod apps on this connection: the `welcome` named `pod_apps_any_client` (lab only, rules 1087 to 1090). */
  get takesPodAppsAnyClient(): boolean {
    return this.#phase === "open" && speaks(this.speech, "pod_apps_any_client");
  }

  /** Whether the pod bundles are listed and read on this connection (capability `pod_bundles`, rule 1087). */
  get takesPodBundles(): boolean {
    return this.#phase === "open" && speaks(this.speech, "pod_bundles");
  }

  /** The registry of pod bundles this connection brought last (rule 1087), or none. */
  get bundlesHeard(): BundlesFrame | undefined {
    return this.takesPodBundles ? this.#bundlesHeard : undefined;
  }

  /** Whether this connection reads the chats list as entries and may ask for the rest of it (capability `chats`, rules 1105 to 1107). */
  get takesChats(): boolean {
    return this.#phase === "open" && speaks(this.speech, "chats");
  }

  /**
   * Asks for up to `limit` chat entries past `before`, the `last` and `id` of the oldest the client holds (rule 1106); the answer is a `chats_page` event. Not sent
   * where the connection does not speak `chats`.
   */
  chatsGet(limit: number, before?: { readonly last: number; readonly id: string }): Step {
    if (this.takesChats) {
      this.#frames.push(encodeClientFrame({ type: "chats_get", limit, ...(before === undefined ? {} : { before: { last: before.last, id: before.id } }) }));
    }
    return this.#step();
  }

  /** Whether the built-in skills are listed and switched on this connection (capability `builtin_skills`, rule 1096). */
  get takesBuiltinSkills(): boolean {
    return this.#phase === "open" && speaks(this.speech, "builtin_skills");
  }

  /** The built-in skills this connection brought last (rule 1096), or none. */
  get builtinSkillsHeard(): BuiltinSkillsFrame | undefined {
    return this.takesBuiltinSkills ? this.#builtinSkillsHeard : undefined;
  }

  /** Turns the built-in skill `id` off or back on (rule 1096); the list comes back whole. Not sent where the connection does not speak `builtin_skills`. */
  builtinSkillSet(id: string, on: boolean): Step {
    if (this.takesBuiltinSkills) {
      this.#frames.push(encodeClientFrame({ type: "builtin_skill_set", id, on }));
    }
    return this.#step();
  }

  /** Whether this full device can add an MCP server by its address (capability `custom_connectors`, rules 1148 to 1155). */
  get takesCustomConnectors(): boolean {
    return this.#phase === "open" && !this.#isCompanion && speaks(this.speech, "custom_connectors");
  }

  /** Asks your Sylo to look at the address a person typed (rule 1148); the answer is a `custom_proposed` event with the same `probeId`. Never kept for the next connection. */
  customProbe(probeId: string, url: string): Step {
    if (this.takesCustomConnectors && ID_PATTERN.test(probeId)) {
      this.#frames.push(encodeClientFrame({ type: "custom_probe", probeId, url }));
    }
    return this.#step();
  }

  /**
   * The person's tap on a proposal (`{ proposalId }`) or on "connect another account" of a server (`{ server }`) (rule 1149): a sub-intent naming `connectors` first, then
   * `custom_connect`, as `connectAccount` does. The result is the account events, with `custom_consent` between for a server that signs in.
   */
  customConnect(connectId: string, target: { readonly proposalId: string } | { readonly server: string }, returnTo: AccountReturn): Step {
    if (!this.takesCustomConnectors) {
      this.#events.push({ kind: "account_not_sent", connectId });
      return this.#step();
    }
    this.#withAccountSubIntent(connectId, (subIntent) =>
      this.#frames.push(subIntent, encodeClientFrame({ type: "custom_connect", connectId, return: returnTo, ...target })),
    );
    return this.#step();
  }

  /** Whether this connection can talk in a ghost (capability `ghost`, rule 1127). */
  get takesGhost(): boolean {
    return this.#phase === "open" && speaks(this.speech, "ghost");
  }

  /**
   * Says `text` in the ghost `ghost` (rule 1127); `before` is how many messages the app holds ahead of it and `context` the transcript, sent on a second try after `ghost_lost`.
   * Not sent where the connection does not speak `ghost`, nor kept for the next one: a ghost's message is for now.
   */
  ghostSend(ghost: string, id: string, text: string, before: number, memory: boolean, uncensored: boolean, context?: readonly GhostLine[]): Step {
    if (this.takesGhost) {
      this.#frames.push(
        encodeClientFrame({
          type: "ghost_send",
          ghost,
          id,
          text,
          before,
          ...(memory ? { memory } : {}),
          ...(uncensored ? { uncensored } : {}),
          ...(context === undefined ? {} : { context: [...context] }),
        }),
      );
    }
    return this.#step();
  }

  /** Asks for the reply to the ghost's message `id` after a connection was lost (rule 1130). */
  ghostSync(ghost: string, id: string): Step {
    if (this.takesGhost) {
      this.#frames.push(encodeClientFrame({ type: "ghost_sync", ghost, id }));
    }
    return this.#step();
  }

  /** Lets your Sylo's object drop its copy of the ghost (rule 1133). */
  ghostClose(ghost: string): Step {
    if (this.takesGhost) {
      this.#frames.push(encodeClientFrame({ type: "ghost_close", ghost }));
    }
    return this.#step();
  }

  /** Whether this connection speaks Uncensored (capability `uncensored`, rule 1135). It is not whether the control is offered: that is `uncensoredHeard.offered`. */
  get takesUncensored(): boolean {
    return this.#phase === "open" && speaks(this.speech, "uncensored");
  }

  /** The latest `uncensored` frame, whole; undefined where the connection does not speak it, or before the first. */
  get uncensoredHeard(): UncensoredFrame | undefined {
    return this.takesUncensored ? this.#uncensoredHeard : undefined;
  }

  /** Asks for the `uncensored` frame again (rule 1136). Not sent where the connection does not speak `uncensored`. */
  uncensoredGet(): Step {
    if (this.takesUncensored) {
      this.#frames.push(encodeClientFrame({ type: "uncensored_get" }));
    }
    return this.#step();
  }

  /** The tap of Continue on the click-through (rule 1137), with the `TERMS_VERSION` the sheet showed. The answer is an `uncensored` frame with this `opId` as `ref`. */
  uncensoredAccept(opId: string, termsVersion: string): Step {
    if (this.takesUncensored) {
      this.#frames.push(encodeClientFrame({ type: "uncensored_accept", opId, termsVersion }));
    }
    return this.#step();
  }

  /** The Settings switch (rule 1138). */
  uncensoredSet(opId: string, on: boolean): Step {
    if (this.takesUncensored) {
      this.#frames.push(encodeClientFrame({ type: "uncensored_set", opId, on }));
    }
    return this.#step();
  }

  /** Fixes a new side chat to Uncensored, before its first message (rule 1140). */
  uncensoredChat(opId: string, thread: string): Step {
    if (this.takesUncensored) {
      this.#frames.push(encodeClientFrame({ type: "uncensored_chat", opId, thread }));
    }
    return this.#step();
  }

  /** Whether this connection can ask your Sylo for a recipe for the picture behind the app (capability `look_recipe`, rule 1116). */
  get takesLookRecipe(): boolean {
    return this.#phase === "open" && speaks(this.speech, "look_recipe");
  }

  /**
   * Asks your Sylo for a recipe for the picture (rule 1116): `brief` is what the device measured of it and `picture` a small copy; the answer is a
   * `look_recipe` event with the same `ask`. Not sent where the connection does not speak `look_recipe`, nor kept for the next one: an ask is for now.
   */
  lookRecipeAsk(ask: string, brief: LookBrief, picture: { readonly mime: "image/jpeg" | "image/png"; readonly data: string }): Step {
    if (this.takesLookRecipe) {
      this.#frames.push(encodeClientFrame({ type: "look_recipe_ask", ask, brief, picture: { mime: picture.mime, data: picture.data } }));
    }
    return this.#step();
  }

  /** Whether this browser's companion connection may say which computer it runs on (capability `companion_where`, rule 1103). */
  get takesCompanionWhere(): boolean {
    return this.#phase === "open" && speaks(this.speech, "companion_where");
  }

  /** Says which computer this browser runs on (rule 1103). Not sent where the connection does not speak `companion_where`. */
  companionWhere(machine: string, computer?: string): Step {
    if (this.takesCompanionWhere) {
      this.#frames.push(encodeClientFrame(computer === undefined ? { type: "companion_where", machine } : { type: "companion_where", machine, computer }));
    }
    return this.#step();
  }

  /** Whether the Hub is read through this Sylo on this connection (capability `hub_live`, rule 1110). */
  get takesHubLive(): boolean {
    return this.#phase === "open" && speaks(this.speech, "hub_live");
  }

  /** Asks for the head this Sylo reads (rule 1110): the answer is a `hub_state` event. `seq` is the head the device holds. Not sent where the connection does not speak `hub_live`. */
  hubGet(seq?: number): Step {
    if (this.takesHubLive) {
      this.#frames.push(encodeClientFrame({ type: "hub_get", ...(seq === undefined ? {} : { seq }) }));
    }
    return this.#step();
  }

  /** Asks for the Hub file `hash` (rule 1110): the answer is `hub_data` events. Not sent where the connection does not speak `hub_live`. */
  hubBlob(hash: string): Step {
    if (this.takesHubLive) {
      this.#frames.push(encodeClientFrame({ type: "hub_blob", hash }));
    }
    return this.#step();
  }

  /** Asks for the files of the installed item `id` (rule 1087): the answer is `bundle_data` events. Not sent where the connection does not speak `pod_bundles`. */
  bundleGet(id: string): Step {
    if (this.takesPodBundles) {
      this.#frames.push(encodeClientFrame({ type: "bundle_get", id }));
    }
    return this.#step();
  }

  /** The capabilities each pod app holds, as this connection was told last (rule 1088), or none. */
  get appGrantsHeard(): AppGrantsFrame | undefined {
    return this.takesPodBundles ? this.#grantsHeard : undefined;
  }

  /** Forwards one call of a pod app's screen (rule 1088); the answer is an `app_result` event with the same `call`. Not sent where the connection does not speak `pod_bundles`. */
  appCall(app: string, call: string, method: string, args?: Readonly<Record<string, unknown>>): Step {
    if (this.takesPodBundles && args !== undefined && !speaks(this.speech, "pod_app_numbers") && !parseStrictJson(JSON.stringify(args)).ok) {
      // A server without `pod_app_numbers` refuses a call whose arguments have a fraction and never answers it: fail it here at once (rule 1097).
      this.#events.push({ kind: "app_result", result: { type: "app_result", call, ok: false, error: { code: "invalid" } } });
    } else if (this.takesPodBundles) {
      this.#frames.push(encodeClientFrame({ type: "app_call", app, call, method, ...(args === undefined ? {} : { args }) }));
    }
    return this.#step();
  }

  /** Tells the pod what the person allowed the app at `version` (rule 1088): the whole set, from the grant sheet or a revoke. The pod answers with `app_grants`. */
  appGrant(app: string, version: number, capabilities: readonly string[], folders?: AppGrantFrame["folders"]): Step {
    if (this.takesPodBundles) {
      this.#frames.push(encodeClientFrame({ type: "app_grant", app, version, capabilities: [...capabilities], ...(folders === undefined ? {} : { folders }) }));
    }
    return this.#step();
  }

  /** Asks what an app did lately (rule 1088); the answer is an `app_activity` event. Not sent where the connection does not speak `pod_bundles`. */
  appActivityList(app: string): Step {
    if (this.takesPodBundles) {
      this.#frames.push(encodeClientFrame({ type: "app_activity_list", app }));
    }
    return this.#step();
  }

  /** Whether the signed schedules of pod apps are sent and told on this connection (capability `pod_app_routines`, rule 1094). */
  get takesPodAppRoutines(): boolean {
    return this.#phase === "open" && speaks(this.speech, "pod_app_routines");
  }

  /** Gives the pod the routine intent this device signed for one schedule entry of an app (rule 1094); the pod answers with `app_routines`. */
  appRoutine(app: string, version: number, run: string, intent: string): Step {
    if (this.takesPodAppRoutines) {
      this.#frames.push(encodeClientFrame({ type: "app_routine", app, version, run, intent }));
    }
    return this.#step();
  }

  /** Whether the keys of pod apps are typed and told on this connection (capability `pod_app_server`, rule 1090). */
  get takesPodAppServer(): boolean {
    return this.#phase === "open" && speaks(this.speech, "pod_app_server");
  }

  /** Gives the pod one key for an app, typed on this device (rule 1090). The pod answers with `app_secrets`; the value is in no event and no log. */
  appSecretSet(app: string, name: string, value: string): Step {
    if (this.takesPodAppServer) {
      this.#frames.push(encodeClientFrame({ type: "app_secret_set", app, name, value }));
    }
    return this.#step();
  }

  /** Clears one key of an app (rule 1090). */
  appSecretClear(app: string, name: string): Step {
    if (this.takesPodAppServer) {
      this.#frames.push(encodeClientFrame({ type: "app_secret_clear", app, name }));
    }
    return this.#step();
  }

  /** Takes the installed item `id` out (rule 1087); the registry comes back whole. Not sent where the connection does not speak `pod_bundles`. */
  bundleRemove(id: string): Step {
    if (this.takesPodBundles) {
      this.#frames.push(encodeClientFrame({ type: "bundle_remove", id }));
    }
    return this.#step();
  }

  /** Whether the blocked, muted and contacts lists are read and changed, and a `hello` sent, on this connection (capability `contacts`, rules 1112 to 1115). */
  get takesContacts(): boolean {
    return this.#phase === "open" && speaks(this.speech, "contacts");
  }

  /** The lists' sizes and what waits, as this connection was told last (rule 1112). None before the sync brought it. */
  get contactsHeard(): ContactsFrame | undefined {
    return this.takesContacts ? this.#contactsHeard : undefined;
  }

  /** Asks for a page of `list` past `after`, the last account id the client holds (rule 1112); the answer is a `contacts_page` event. Not sent where the connection does not speak `contacts`. */
  contactsGet(list: ContactList, limit: number, after?: string): Step {
    if (this.takesContacts) {
      this.#frames.push(encodeClientFrame({ type: "contacts_get", list, limit, ...(after === undefined ? {} : { after }) }));
    }
    return this.#step();
  }

  /**
   * Adds `account` to a list or takes it out (rule 1113): `pin` with an add to `contacts`, the pin a full device signed, and with nothing else. `forget`,
   * with a remove from `contacts`, also deletes the records from and to the account: left out where the connection does not speak `requests`, whose server keeps none. The
   * answer is a `contacts_result` event under `requestId`. Not sent where the connection does not speak `contacts`.
   */
  contactsSet(change: {
    readonly requestId: string;
    readonly list: ContactList;
    readonly op: "add" | "remove";
    readonly account: string;
    readonly pin?: string;
    readonly forget?: true;
  }): Step {
    if (this.takesContacts) {
      this.#frames.push(
        encodeClientFrame({
          type: "contacts_set",
          requestId: change.requestId,
          list: change.list,
          op: change.op,
          account: change.account,
          ...(change.pin === undefined ? {} : { pin: change.pin }),
          ...(change.forget === true && this.takesRequests ? { forget: true } : {}),
        }),
      );
    }
    return this.#step();
  }

  /** Asks this person's own Sylo to send one item of `kind` to the contact `to` (rule 1114); the answer is a `peer_result` event under `requestId`. Not sent where the connection does not speak `contacts`. */
  peerSend(requestId: string, kind: PeerKind, to: string): Step {
    if (this.takesContacts) {
      this.#frames.push(encodeClientFrame({ type: "peer_send", requestId, kind, to }));
    }
    return this.#step();
  }

  /** Asks for the newest `hello`s that came (rule 1115); the answer is a `peer_items` event. Not sent where the connection does not speak `contacts`. */
  peerItemsGet(): Step {
    if (this.takesContacts) {
      this.#frames.push(encodeClientFrame({ type: "peer_items_get" }));
    }
    return this.#step();
  }

  /** Whether request and question cards are told, read and acted on, on this connection (capability `requests`, rules 1170 to 1175): open, and speaking `contacts` too. */
  get takesRequests(): boolean {
    return this.#phase === "open" && speaksRequests(this.speech.caps);
  }

  /** Acts on a card, or asks for older cards or a report's signed items (rules 1172 and 1174); each answer is a `requests` event. Not sent where the connection does not speak `requests`. */
  requestSend(frame: RequestActFrame | RequestsGetFrame | RequestEvidenceGetFrame): Step {
    if (this.takesRequests) {
      this.#frames.push(encodeClientFrame(frame));
    }
    return this.#step();
  }

  /** Whether the copies of "On its own" logins are put, dropped and listed on this connection (capability `vault_pod`, rule 1091). A companion's connection is refused the puts (`device_required`). */
  get takesVaultPod(): boolean {
    return this.#phase === "open" && speaks(this.speech, "vault_pod");
  }

  /** The copies this connection was told last (rule 1091): ids and numbers, with `on: false` where this Sylo keeps none. None before the sync brought it. */
  get podLoginsHeard(): PodLoginsFrame | undefined {
    return this.takesVaultPod ? this.#podLoginsHeard : undefined;
  }

  /**
   * Puts the copy of one "On its own" login (rule 1091): the `sealed` copy `sealPodLogin` made, its vault record's `version`, the `logins` `epoch` and the `domains` that call gave. The answer is a `pod_logins`
   * event, with `refused` when it was not kept (`stale_item` below the version kept, `pod_off` where this Sylo keeps no copies). Not sent where the connection does not speak `vault_pod`.
   */
  podLoginPut(put: Omit<PodLoginPutFrame, "type">): Step {
    if (this.takesVaultPod) {
      this.#frames.push(encodeClientFrame({ type: "pod_login_put", ...put }));
    }
    return this.#step();
  }

  /**
   * Holds, while `on` and the connection speaks `vault_pod`, a sub-intent of exactly the scope `logins` signed for each activation (crypto objects spec, rule 68), so your Sylo
   * can open the copies of "On its own" logins while this device is connected (rule 1092). Sent now, again with every session this connection signs, and never by a companion.
   * The device turns it on only while its Vault holds a login that says `own`; the signer is asked for `logins` here alone and signs it when it can.
   */
  holdLoginsLease(on: boolean): Step {
    this.#loginsLease = on;
    this.#leaseLogins();
    return this.#step();
  }

  /**
   * `then` runs once the lease's sub-intent has gone, or at once when none is due, so what follows it on the wire still follows it. A lease that
   * is dropped (its connection ended, its key changed) runs `dropped` instead, which sends nothing.
   */
  #leaseLogins(then: () => void = () => undefined, dropped: () => void = then): void {
    const activationKey = this.#activationKey;
    if (!this.#loginsLease || activationKey === undefined || this.#isCompanion || !this.takesVaultPod) {
      then();
      return;
    }
    this.#whenSigned(
      this.#signer?.subIntent?.(activationKey, "logins"),
      (subIntent) => {
        if (subIntent !== undefined) {
          this.#frames.push(encodeClientFrame(subIntent));
        }
        then();
      },
      dropped,
    );
  }

  /** Takes the copy of `item` away, whatever its version (rule 1091); the list comes back whole as a `pod_logins` event. Not sent where the connection does not speak `vault_pod`. */
  podLoginDrop(item: string): Step {
    if (this.takesVaultPod) {
      this.#frames.push(encodeClientFrame({ type: "pod_login_drop", item }));
    }
    return this.#step();
  }

  /** Whether this connection may ask for the copy of a login your Sylo made (capability `pod_made`, rule 1166): open, a full device's, and it speaks both `vault_pod` and `pod_made`. */
  get takesPodMade(): boolean {
    return this.takesVaultPod && !this.#isCompanion && speaks(this.speech, "pod_made");
  }

  /**
   * Asks for the copy of a login your Sylo made (rule 1166): answered by a `pod_login_copy` event, or by a `pod_logins` event with `refused` `not_made` for an item that is not kept or
   * not made. Not sent where the connection does not speak `pod_made`.
   */
  podLoginGet(item: string): Step {
    if (this.takesPodMade) {
      this.#frames.push(encodeClientFrame({ type: "pod_login_get", item }));
    }
    return this.#step();
  }

  /** The Remote grant that stands, as the Remote entry of the last `apps` frame tells it (rule 1095); undefined while none was set or from a Sylo that does not say. */
  get remoteGrant(): RemoteGrantInfo | undefined {
    return this.#apps?.apps?.find((entry) => entry.app === "remote")?.grant;
  }

  /** Whether the `apps` frame has come in on this connection, so that a missing grant in it means none was set. */
  get appsHeard(): boolean {
    return this.#apps !== undefined;
  }

  /** Whether this connection may send `remote_grant_set`: open, a full device's, and the connection said `remote_grant` (rule 1095). */
  get takesRemoteGrant(): boolean {
    return this.#phase === "open" && !this.#isCompanion && speaks(this.speech, "remote_grant");
  }

  /** Sends the signed Remote grant (base64url) a device made, now and never later: nothing is sent where the connection takes none. The new standing comes back in `apps`. */
  remoteGrantSet(grant: string): Step {
    if (this.takesRemoteGrant) {
      this.#frames.push(encodeClientFrame({ type: "remote_grant_set", grant }));
    }
    return this.#step();
  }

  /** Whether a move of a running session here travels on this connection (capability `remote_move`): open, and a full device's. */
  get takesRemoteMove(): boolean {
    return this.takesRemote && speaks(this.speech, "remote_move") && !this.#isCompanion;
  }

  /** Whether a session's name, archive and delete are kept by your Sylo for every device on this connection (capability `remote_marks`, rules 1079 and 1080). */
  get takesRemoteMarks(): boolean {
    return this.takesRemote && speaks(this.speech, "remote_marks");
  }

  /** Whether the marks carry what the person has read (capability `remote_read`): a `read` is sent and told only where this holds. */
  get takesRemoteRead(): boolean {
    return this.takesRemoteMarks && speaks(this.speech, "remote_read");
  }

  /**
   * A change to one session's mark (rule 1079), sent now and never kept: not sent where the connection does not speak `remote_marks` (an older Sylo would refuse the
   * frame), which the caller learns from `takesRemoteMarks` before. It asks nothing, so no answer is waited on; the set comes back to every device that speaks the capability.
   */
  remoteMark(frame: RemoteMarkFrame): Step {
    if (this.takesRemoteMarks) {
      this.#frames.push(encodeClientFrame(frame));
    }
    return this.#step();
  }

  /** Whether the ask for a computer's models travels on this connection: open, at minor 227 or more (rule 1044). A companion's is refused with `device_required` (rules 1044 and 253). */
  get takesRemoteModels(): boolean {
    return this.takesRemote && this.#minor >= REMOTE_MODELS_MINOR;
  }

  /** Whether a Remote send may say it is asked again (`again`): open, and the connection said `remote_send_once`. Else the codec would refuse the frame whole. */
  get takesRemoteSendOnce(): boolean {
    return this.takesRemote && speaks(this.speech, "remote_send_once");
  }

  /**
   * Whether this connection can carry `frame`: open at the Remote minor, and of the minor that frame's newer members need. A read from a session's end or above a
   * line is for a connection of `REMOTE_TAIL_MINOR`; below it the caller reads on as it always did (rule 844). The ask for a computer's models is for a connection of
   * `REMOTE_MODELS_MINOR` or more (rule 1044); a run starts with a listed name only on one too. The ask for a computer's folders, and a `mode` or `model` on words,
   * are for a connection of `REMOTE_FOLDERS_MINOR` or more (rules 1051 and 844). A file is for one of `REMOTE_FILES_MINOR`, and a picture of a transcript too where `remote_transcript_pictures` was said (rules 1045 and 1083).
   */
  #carriesRemote(frame: Parameters<ChatSession["remote"]>[0]): boolean {
    if (!this.takesRemote) {
      return false;
    }
    switch (frame.type) {
      case "remote_read":
        return !((frame.last !== undefined || frame.before !== undefined) && !this.takesRemoteTail) && !(frame.task !== undefined && !this.takesRemoteTasks);
      case "remote_folders":
        return this.takesRemoteFolders;
      case "remote_send":
        return (
          ((frame.mode === undefined && frame.model === undefined) || this.takesRemoteFolders) &&
          (frame.again === undefined || this.takesRemoteSendOnce) &&
          (frame.folder === undefined || speaks(this.speech, "remote_attach_stage"))
        );
      case "remote_file":
        return this.#minor >= REMOTE_FILES_MINOR;
      case "remote_picture":
        return this.#minor >= REMOTE_FILES_MINOR && speaks(this.speech, "remote_transcript_pictures");
      case "remote_folder_open":
        return speaks(this.speech, "remote_folder_list");
      case "remote_file_find":
        return speaks(this.speech, "remote_file_find");
      case "remote_move":
        return speaks(this.speech, "remote_move");
      case "remote_attach_stage":
        return speaks(this.speech, "remote_attach_stage");
      case "remote_models":
        return this.takesRemoteModels;
      case "remote_setup":
        return this.#minor >= REMOTE_SETUP_MINOR;
      case "remote_start":
        return frame.session === undefined || speaks(this.speech, "code_session_first");
      case "remote_peer_allow":
        return speaks(this.speech, "remote_peer_allow");
      default:
        return true;
    }
  }

  /**
   * Whether a companion's connection refuses the Remote request of this type (rule 253): the words, a start, a stop, a file, the computer's models and its setup,
   * unless the connection said `remote_any_client` (rule 844), which makes a browser's companion a full Remote client; the list, the read and the folders are always its own.
   * `remote_companion_files` (rule 1045) says nothing more: it is kept in `CAPS` as it landed and changes no frame. A picture of a transcript is a read: a connection that said
   * `remote_transcript_pictures` takes it without `remote_any_client` (rule 1083).
   */
  #remoteNotForCompanion(type: string): boolean {
    // A move is a full device's own frame, with or without `remote_any_client` (capability `remote_move`).
    if (type === "remote_move") {
      return this.#deviceOnly();
    }
    if (!REMOTE_ANY_CLIENT_TYPES.has(type) || speaks(this.speech, "remote_any_client") || !this.#deviceOnly()) {
      return false;
    }
    return !(type === "remote_picture" && speaks(this.speech, "remote_transcript_pictures"));
  }

  /**
   * One of Remote's requests (rule 844), sent now and never kept: a repeat after a reconnect is the caller's to make, as the answer names its
   * `requestId` and a late one would answer nothing. Not sent, with `remote_not_sent`, when the connection can't carry it; a companion's request is taken as a
   * full device's where the connection said `remote_any_client`, and where it did not (an older Sylo) is refused in the same step with `device_required` (rule 253).
   */
  remote(
    frame:
      | RemoteListFrame
      | RemoteReadFrame
      | RemoteSendFrame
      | RemoteStartFrame
      | RemoteInterruptFrame
      | RemoteFileFrame
      | RemotePictureFrame
      | RemoteFolderOpenFrame
      | RemoteFileFindFrame
      | RemoteMoveFrame
      | RemoteAttachStageFrame
      | RemoteModelsFrame
      | RemoteSetupFrame
      | RemotePeerAllowFrame
      | RemoteFoldersFrame,
  ): Step {
    if (this.#remoteNotForCompanion(frame.type)) {
      // The request is answered in the same step: a companion's refusal is definite, so whoever asked never waits on a reply that cannot come.
      this.#events.push({ kind: "remote_not_sent", requestId: frame.requestId, code: "device_required" });
      return this.#step();
    }
    // More pictures and files than this connection said it takes (`attach_eight`: 8; without it, 4) are not sent: the codec would refuse the frame whole, and the
    // person must hear at once that the count is the problem, not wait on an answer that cannot come.
    if (this.#overCount(frame)) {
      this.#events.push({ kind: "remote_not_sent", requestId: frame.requestId, code: "attach_count" });
      return this.#step();
    }
    if (!this.#carriesRemote(frame)) {
      // Words, a start and a stop that were not sent say so with a reason: nothing reached your Sylo, and whoever asked is not left to wait on an answer that cannot come.
      // A read or a list says nothing more: it is asked again soon, and a refusal would be drawn in the thread.
      const settles =
        frame.type === "remote_send" ||
        frame.type === "remote_start" ||
        frame.type === "remote_interrupt" ||
        frame.type === "remote_move" ||
        frame.type === "remote_attach_stage" ||
        frame.type === "remote_peer_allow";
      this.#events.push({
        kind: "remote_not_sent",
        requestId: frame.requestId,
        ...(settles ? { code: this.takesRemote ? ("unsupported" as const) : ("unavailable" as const) } : {}),
      });
      return this.#step();
    }
    this.#frames.push(encodeClientFrame(frame));
    this.#remoteWaiting(frame.requestId);
    return this.#step();
  }

  /** Whether a Remote send or start carries more pictures and files than this connection takes (8 where it spoke `attach_eight`, else 4). */
  #overCount(frame: { readonly type: string; readonly attachments?: readonly string[] }): boolean {
    return (
      this.takesRemote && (frame.type === "remote_send" || frame.type === "remote_start") && (frame.attachments?.length ?? 0) > attachMax(this.speech, true)
    );
  }

  /** Whether history read from where your Sylo keeps it apart may lack its newest messages (rule 68). */
  get historyLagging(): boolean {
    return this.#historyLagging;
  }

  /**
   * The person names your Sylo or picks its character (rules 50 and 51), and, given `personName`, says what they'd like to be called, or with
   * `null` takes that away (rule 234); without it, your Sylo keeps what it calls them. Sent now on an open connection, and again after any
   * sync that doesn't show it, until your Sylo does. A change still waiting to be shown (a name, a personality or custom words set while offline)
   * is kept with this one, never replaced by it. A name it can't take isn't sent. A connection below `PERSON_NAME_MINOR` carries the name
   * and character alone (rule 237).
   */
  setProfile(name: string, character: string, personName?: string | null): Step {
    const problem = nameProblem(name) ?? (typeof personName === "string" ? personNameProblem(personName) : undefined);
    if (problem !== undefined) {
      this.#events.push({ kind: "not_sent", problem });
      return this.#step();
    }
    // what it calls the person is this call's own (rule 234); the words and the personality still waiting stay
    const { personName: _earlier, ...waiting } = this.#wantedProfile ?? { name, character };
    this.#wantedProfile = { ...waiting, name, character, ...(personName === undefined ? {} : { personName }) };
    if (this.#phase === "open") {
      this.#sendProfile(this.#wantedProfile);
    }
    return this.#step();
  }

  /**
   * The person's custom words, whole (rule 538): sent now on an open connection with the name and character your Sylo last told, and again after
   * any sync that doesn't show them. An empty list takes them all away. Not sent, with `not_sent`, before your Sylo has told its profile or for a
   * list it can't keep; kept (and sent once a connection carries them) on a connection below `VOICE_MINOR`.
   */
  setWords(words: readonly CustomWord[]): Step {
    const held = this.#profile;
    const problem = wordsProblem(words);
    if (held === undefined || problem !== undefined) {
      this.#events.push({ kind: "not_sent", problem: problem === "too_many" ? "too_long" : "malformed" });
      return this.#step();
    }
    this.#wantedProfile = { ...(this.#wantedProfile ?? { name: held.name, character: held.character }), words };
    if (this.#phase === "open" && this.#minor >= VOICE_MINOR) {
      this.#sendProfile(this.#wantedProfile);
    }
    return this.#step();
  }

  /** Where a move stands; with `ready`, the activation this connection's welcome named, which the computer checks the manifest against (rule 958). */
  #homeMove(frame: HomeMoveFrame): void {
    const activation = frame.state === "ready" ? this.#activationKey : undefined;
    this.#events.push(activation === undefined ? { kind: "home_move", frame } : { kind: "home_move", frame, activation });
  }

  /**
   * Begins a move to the person's computer (rule 958) with the move statement that computer's presence key signed (base64url): sent on an
   * open connection of `HOME_MINOR` or more, answered by the cloud Sylo's `home_move`; on one that opened below it, `home_move` `refused` with
   * `old_connection` at once, and nothing sent. A connection not open yet (a window reopened, a reconnect) keeps it, the newest alone, and sends
   * it once its welcome came, or refuses it then for a minor below. Asked again with the same statement, the cloud answers the move's state as it
   * stands.
   */
  beginMove(statement: string): Step {
    if (this.#phase !== "open") {
      this.#movesWaiting = { ...this.#movesWaiting, begin: statement };
      return this.#step();
    }
    this.#sendBegin(statement);
    return this.#step();
  }

  #sendBegin(statement: string): void {
    if (this.#minor >= HOME_MINOR) {
      this.#frames.push(encodeClientFrame({ type: "home_move_begin", statement }));
    } else {
      this.#events.push({ kind: "home_move", frame: { type: "home_move", state: "refused", code: "old_connection" } });
    }
  }

  /**
   * Ends the move of the statement whose id `move` is (rule 959), on an open connection of `HOME_MINOR` or more. A connection not open yet keeps
   * it and sends it once its welcome came, before any begin that waits too; and it drops a begin kept before it, which the page has given up.
   */
  abortMove(move: string): Step {
    if (this.#phase !== "open") {
      const aborts = [...this.#movesWaiting.aborts.filter((each) => each !== move), move].slice(-MOVES_WAITING);
      this.#movesWaiting = { aborts };
      return this.#step();
    }
    if (this.#minor >= HOME_MINOR) {
      this.#frames.push(encodeClientFrame({ type: "home_move_abort", move }));
    }
    return this.#step();
  }

  /** What a move asked while the connection wasn't open, sent at its welcome: the ends first, then the begin asked after them. */
  #sendMovesWaiting(): void {
    const { begin, aborts } = this.#movesWaiting;
    this.#movesWaiting = { aborts: [] };
    if (this.#minor >= HOME_MINOR) {
      for (const move of aborts) {
        this.#frames.push(encodeClientFrame({ type: "home_move_abort", move }));
      }
    }
    if (begin !== undefined) {
      this.#sendBegin(begin);
    }
  }

  /**
   * Your Sylo's personality, as the person wrote it, or `null` to return it to the default (rule 615): sent now on an open connection with the name and
   * character your Sylo last told, and again after any sync that doesn't show it. Not sent, with `not_sent`, before your Sylo has told its profile or for
   * a text it can't keep; kept (and sent once a connection carries it) on a connection below `PERSONALITY_MINOR`.
   */
  setPersonality(personality: string | null): Step {
    const held = this.#profile;
    const problem = personality === null ? undefined : personalityProblem(personality);
    if (held === undefined || problem !== undefined) {
      this.#events.push({ kind: "not_sent", problem: problem ?? "malformed" });
      return this.#step();
    }
    this.#wantedProfile = { ...(this.#wantedProfile ?? { name: held.name, character: held.character }), personality };
    if (this.#phase === "open" && this.#minor >= PERSONALITY_MINOR) {
      this.#sendProfile(this.#wantedProfile);
    }
    return this.#step();
  }

  /**
   * The personality your Sylo last told (rule 616): the text in effect, the default it starts with, and whether the text is the person's own. None
   * held before it has told a profile or on an older connection.
   */
  get personality(): { readonly text: string; readonly default: string; readonly edited: boolean } | undefined {
    const text = this.#profile?.personality;
    const given = this.#profile?.personalityDefault;
    return text === undefined ? undefined : { text, default: given ?? text, edited: given !== undefined };
  }

  /** The custom words your Sylo last told (rule 540), none held before it has told a profile or when the person has none. */
  get words(): readonly CustomWord[] {
    return this.#profile?.words ?? [];
  }

  /** Whether your Sylo takes voice on this connection: it is open, and its `welcome` said the minor that added it (rule 521). */
  get takesVoice(): boolean {
    return this.#voice.takes;
  }

  /**
   * Sends a take as a message of the person's (rules 521 to 527): kept, and sent again after each `welcome`, until your Sylo acknowledges it
   * (`acked` under the id this answers) or refuses it (`voice_refused`). Undefined, with `voice_not_sent`, for a take that can't go.
   */
  sendVoice(take: VoiceTake, where: Where = {}): { readonly clientMessageId: string | undefined; readonly step: Step } {
    const clientMessageId = this.#voice.send(take, where);
    return { clientMessageId, step: this.#step() };
  }

  /** Whether your Sylo writes a take down without sending it on this connection (rule 789): it is open, and its `welcome` said the minor that added it. */
  get transcribesVoice(): boolean {
    return this.#voice.transcribes;
  }

  /**
   * Has your Sylo write a take down and send the words back (rule 789): `voice_text` answers under the id this returns, or `voice_refused` says why
   * not. No message is made. Undefined, with `voice_not_sent`, for a take that can't go.
   */
  draftVoice(take: VoiceTake, where: Where = {}): { readonly clientMessageId: string | undefined; readonly step: Step } {
    const clientMessageId = this.#voice.draft(take, where);
    return { clientMessageId, step: this.#step() };
  }

  /** The person let a drafted take go: it is not waited for or sent again. */
  dropVoiceDraft(clientMessageId: string): void {
    this.#voice.drop(clientMessageId);
  }

  /** Asks for the clip of a voice message, to play it (rule 532): `voice_clip` or `voice_clip_missing` answers under the id this returns. */
  getVoice(clip: string): { readonly requestId: string | undefined; readonly step: Step } {
    const requestId = this.#voice.get(clip);
    return { requestId, step: this.#step() };
  }

  /** The takes sent and not acknowledged yet, by the id they will be acknowledged under. */
  get voicesSending(): ReadonlySet<string> {
    return this.#voice.unacknowledged;
  }

  // A guest's page is on the person's own account: a name, a look, words or a personality set there would become the person's own, so its
  // connection sends no profile at all. What waits is kept and never sent, on this connection or a later one of the same login.
  #sendProfile(wanted: WantedProfile): void {
    if (speaks(this.speech, "guest_view")) {
      return;
    }
    this.#frames.push(encodeClientFrame(this.#profileFrame(wanted)));
  }

  // The profile as this connection's minor carries it: what the person would like to be called only from `PERSON_NAME_MINOR` on (rule 237),
  // and the custom words from `VOICE_MINOR` on (rule 545).
  #profileFrame(wanted: WantedProfile): ProfileFrame {
    const { personName, words, personality, ...rest } = wanted;
    return {
      type: "profile",
      ...rest,
      ...(personName === undefined || this.#minor < PERSON_NAME_MINOR ? {} : { personName }),
      ...(words === undefined || this.#minor < VOICE_MINOR ? {} : { words: [...words] }),
      ...(personality === undefined || this.#minor < PERSONALITY_MINOR ? {} : { personality }),
    };
  }

  // Whether your Sylo's profile shows what this device set: what it calls the person only where the connection carries it (rule 236).
  #shows(wanted: WantedProfile, frame: SyloProfileFrame | undefined): boolean {
    if (frame === undefined || frame.name !== wanted.name || frame.character !== wanted.character) {
      return false;
    }
    const named = wanted.personName === undefined || this.#minor < PERSON_NAME_MINOR || (frame.personName ?? null) === wanted.personName;
    const worded = wanted.words === undefined || this.#minor < VOICE_MINOR || JSON.stringify(frame.words ?? []) === JSON.stringify(wanted.words);
    const voiced =
      wanted.personality === undefined ||
      this.#minor < PERSONALITY_MINOR ||
      (wanted.personality === null ? frame.personalityDefault === undefined : frame.personality === wanted.personality);
    return named && worded && voiced;
  }

  /** The person's messages your Sylo hasn't acknowledged, in the order they go: what a client keeps on the device until each is (`restorePending`). */
  get pending(): readonly Pending[] {
    return [...this.#pending.values()];
  }

  /** The side threads asked to be erased whose erasure hasn't come yet. */
  get erasing(): readonly string[] {
    return [...this.#erasing];
  }

  /**
   * Erases the side thread `thread` (rules 61 to 65): sent now on an open connection, and again after each `welcome` until your Sylo's
   * `thread_erased` for it comes. The main thread has no id, so it can't be named here.
   */
  eraseThread(thread: string): Step {
    if (!ID_PATTERN.test(thread)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    this.#erasing.add(thread);
    if (this.#phase === "open") {
      this.#frames.push(encodeClientFrame({ type: "erase_thread", thread }));
    }
    return this.#step();
  }

  /** The messages asked to be deleted whose deletion hasn't come yet. */
  get deleting(): readonly number[] {
    return [...this.#deleting];
  }

  /** Whether the open connection takes `delete_message` (rule 643): a full device's, of minor 52 or more. */
  get canDeleteMessages(): boolean {
    return this.#phase === "open" && this.#minor >= MESSAGE_DELETE_MINOR && !this.#isCompanion;
  }

  /**
   * Deletes message `seq`, the person's or your Sylo's, for good (rules 643 to 648): sent now on an open connection that takes it, and again after each
   * `welcome` until your Sylo's `message_deleted` for it comes. It is kept without being sent while the connection is of a lower minor.
   */
  deleteMessage(seq: number): Step {
    if (!Number.isSafeInteger(seq) || seq < 1) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    this.#deleting.add(seq);
    if (this.canDeleteMessages) {
      this.#frames.push(encodeClientFrame({ type: "delete_message", seq }));
    }
    return this.#step();
  }

  /** This device's reactions your Sylo hasn't shown back yet: the emoji by the message's seq, or undefined for one taken back. */
  get reacting(): ReadonlyMap<number, string | undefined> {
    return new Map([...this.#reacting].map(([seq, entry]) => [seq, entry.emoji]));
  }

  /**
   * The person reacts to message `seq`, in the thread `where` names, or takes their reaction back without `emoji` (rules 69 to 73): sent now on
   * an open connection, and again after each sync that doesn't show it, until your Sylo does. An emoji it can't take isn't sent.
   */
  react(seq: number, emoji: string | undefined, where: Where = {}): Step {
    if (!Number.isSafeInteger(seq) || seq < 1) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    const problem = emoji === undefined ? undefined : reactionProblem(emoji);
    if (problem !== undefined) {
      this.#events.push({ kind: "not_sent", problem });
      return this.#step();
    }
    this.#reacting.set(seq, { ...(emoji === undefined ? {} : { emoji }), ...threadOf(where) });
    if (this.#phase === "open") {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
      this.#frames.push(encodeClientFrame({ type: "reaction", seq, ...(emoji === undefined ? {} : { emoji }) }));
    }
    return this.#step();
  }

  /** The person's linked hosts as your Sylo last listed them (rule 79): none until a connection of minor 1 or more says. */
  get hosts(): readonly ListedHost[] {
    return this.#hosts;
  }

  /** What each connector offers here, as the latest sync told it (rule 783): undefined until a connection of minor 74 or more says. */
  get connectors(): readonly ListedConnector[] | undefined {
    return this.#connectors;
  }

  /** What of the Composio catalogue connects here, as the latest sync told it (rule 1143): undefined where none does, or to a connection that did not say `catalogue_connect`. */
  get catalogue(): CatalogueOffer | undefined {
    return this.#catalogue;
  }

  /** The accounts the server held as it last told this companion (rule 1038): undefined until a companion of minor 226 or more is told, and never on a full device. */
  get heldConnections(): ConnectionsHeldFrame | undefined {
    return this.#heldConnections;
  }

  /** Whether this browser's companion connects accounts here: it is open at minor 226 or more (rules 1039 and 1040). */
  get takesCompanionConnect(): boolean {
    return this.#phase === "open" && this.#isCompanion && this.#minor >= COMPANION_CONNECT_MINOR;
  }

  /**
   * Pauses the host `hostId` at once, as if the person had pressed Pause on that device (rule 85). Sent only on an open connection that takes
   * hosts, and never late: sent after a reconnect, it could undo a resume the person gave on the device meanwhile.
   */
  pauseHost(hostId: string): Step {
    return this.#toHost(hostId, "pause");
  }

  /** Unlinks the host `hostId` (rule 78), sent as a pause is. Whether it reached your Sylo shows in its next `hosts`. */
  forgetHost(hostId: string): Step {
    return this.#toHost(hostId, "forget");
  }

  /** Whether your Sylo takes connected accounts on this connection: it is open, and its `welcome` said minor 3 or more (rules 105 to 110). */
  get takesAccounts(): boolean {
    return this.#phase === "open" && this.#minor >= 3;
  }

  /**
   * Connects an account (rule 105): a sub-intent naming `connectors` first, so your Sylo can seal the account's tokens, then `connect_account`
   * under `connectId`. Only on an open connection that takes accounts, and never late: after a reconnect the person starts again (rule 109).
   */
  connectAccount(connectId: string, provider: string, level: PermissionLevel, returnTo: AccountReturn): Step {
    if (this.takesCompanionConnect) {
      // A browser signs no sub-intent: a full device does when the account is attached (rule 1039), so only `web` goes, alone.
      if (returnTo === "web" && ID_PATTERN.test(connectId)) {
        this.#frames.push(encodeClientFrame({ type: "connect_account", connectId, provider, level, return: returnTo }));
      } else {
        this.#events.push({ kind: "account_not_sent", connectId });
      }
      return this.#step();
    }
    if (this.#deviceOnly()) {
      this.#events.push({ kind: "account_not_sent", connectId });
      return this.#step();
    }
    this.#withAccountSubIntent(connectId, (subIntent) =>
      this.#frames.push(subIntent, encodeClientFrame({ type: "connect_account", connectId, provider, level, return: returnTo })),
    );
    return this.#step();
  }

  /**
   * Stops the connection `connectId` the person started and no longer waits for (rule 1042): sent on an open connection of minor 226 or more, whose Sylo then ends the flow
   * (`account_result` `failed`, `cancelled`) so that finishing at the provider later connects nothing. A connection below it sends nothing, and the flow lapses as it did.
   */
  cancelConnect(connectId: string): Step {
    if (this.#phase === "open" && this.#minor >= COMPANION_CONNECT_MINOR && ID_PATTERN.test(connectId)) {
      this.#frames.push(encodeClientFrame({ type: "connect_cancel", connectId }));
    }
    return this.#step();
  }

  /** Removes the connected account `connection` under `connectId` (rule 108), sent as connecting one is. */
  disconnectAccount(connectId: string, connection: string): Step {
    if (this.#deviceOnly()) {
      this.#events.push({ kind: "account_not_sent", connectId });
      return this.#step();
    }
    this.#withAccountSubIntent(connectId, (subIntent) =>
      this.#frames.push(subIntent, encodeClientFrame({ type: "disconnect_account", connectId, connection })),
    );
    return this.#step();
  }

  /** Whether your Sylo takes changes of a connection's permissions on this connection: it is open at minor 79 or more (rules 797 to 800). */
  get takesPermissions(): boolean {
    return this.takesAccounts && this.#minor >= PERMISSIONS_MINOR;
  }

  /**
   * Changes the permissions of the connected account `connection` (rule 797) under `requestId`: the classes wanted on and the version read,
   * and for a class turned on the action object and the approval this device's presence key signed over it. Sent as connecting one is, a
   * sub-intent naming `connectors` first; not sent below minor 79 or from a device that can't sign one (`permissions_not_sent`).
   */
  changePermissions(
    requestId: string,
    connection: string,
    allow: readonly PermissionLevel[],
    from: number,
    signed?: { readonly action: string; readonly approval: string },
  ): Step {
    if (this.#deviceOnly() || this.#minor < PERMISSIONS_MINOR) {
      this.#events.push({ kind: "permissions_not_sent", requestId });
      return this.#step();
    }
    // Only the two members the frame has: a caller's whole signing result carries more (`ok`), which the strict frame refuses.
    const raise = signed === undefined ? {} : { action: signed.action, approval: signed.approval };
    const frame = encodeClientFrame({ type: "connector_permissions", requestId, connection, allow: [...allow], from, ...raise });
    this.#withAccountSubIntent(
      requestId,
      (subIntent) => this.#frames.push(subIntent, frame),
      () => this.#events.push({ kind: "permissions_not_sent", requestId }),
    );
    return this.#step();
  }

  /** Whether your Sylo takes pre-approvals on this connection: it is open at minor 80 or more (rules 801 to 806). */
  get takesPreapprovals(): boolean {
    return this.takesAccounts && this.#minor >= PREAPPROVAL_MINOR;
  }

  /**
   * Sets the pre-approval of the connected account `connection` (rule 801) under `requestId`: the object this device's presence key signed, in
   * base64url. Sent as a change of permissions is, a sub-intent naming `connectors` first; not sent below minor 80 or from a device that can't
   * sign one (`preapproval_not_sent`).
   */
  setPreapproval(requestId: string, connection: string, preapproval: string): Step {
    if (this.#deviceOnly() || !this.takesPreapprovals) {
      this.#events.push({ kind: "preapproval_not_sent", requestId });
      return this.#step();
    }
    this.#withAccountSubIntent(
      requestId,
      (subIntent) => this.#frames.push(subIntent, encodeClientFrame({ type: "preapproval_set", requestId, connection, preapproval })),
      () => this.#events.push({ kind: "preapproval_not_sent", requestId }),
    );
    return this.#step();
  }

  /** Renews the pre-approval of `connection` (rule 802) with a renewal a device key signed, in base64url. It needs no sub-intent. */
  renewPreapproval(requestId: string, connection: string, renewal: string): Step {
    if (this.#deviceOnly() || !this.takesPreapprovals) {
      this.#events.push({ kind: "preapproval_not_sent", requestId });
      return this.#step();
    }
    this.#frames.push(encodeClientFrame({ type: "preapproval_renew", requestId, connection, renewal }));
    return this.#step();
  }

  /** Dismisses the pre-approval of `connection` (rule 804): it only takes away, so a companion may too, and nothing is signed. */
  dismissPreapproval(requestId: string, connection: string): Step {
    if (!this.takesPreapprovals) {
      this.#events.push({ kind: "preapproval_not_sent", requestId });
      return this.#step();
    }
    this.#frames.push(encodeClientFrame({ type: "preapproval_dismiss", requestId, connection }));
    return this.#step();
  }

  /** Stops an action held under a pre-approval before it goes out (rule 806); dropped below minor 80, when there is nothing to stop. */
  cancelHeld(heldId: string): Step {
    if (this.takesPreapprovals && ID_PATTERN.test(heldId)) {
      this.#frames.push(encodeClientFrame({ type: "held_cancel", heldId }));
    }
    return this.#step();
  }

  /** The person says no to your Sylo's request for a sub-intent (rule 104): sent only on an open connection, the work that asked then fails. */
  declineIntent(requestId: string): Step {
    if (this.takesAccounts && ID_PATTERN.test(requestId)) {
      this.#frames.push(encodeClientFrame({ type: "intent_decline", requestId }));
    }
    return this.#step();
  }

  /** Whether this connection takes task keys (rules 1022 to 1027): a full device of minor 222 or more, never a companion. */
  get takesTaskKeys(): boolean {
    return this.#phase === "open" && this.#minor >= TASK_KEY_MINOR && !this.#isCompanion;
  }

  /**
   * The task intent a device signed for an open `task_key` (rule 1023): sent on an open connection that takes task keys, and dropped otherwise, when the
   * request is over as the connection is. The intent's deposit is the device's to put first (key release spec, rule 38).
   */
  sendTaskIntent(requestId: string, intent: string): Step {
    if (this.takesTaskKeys && ID_PATTERN.test(requestId)) {
      this.#frames.push(encodeClientFrame({ type: "task_intent", requestId, intent }));
    }
    return this.#step();
  }

  /**
   * Runs `send` with the sub-intent sent before connecting or removing an account (encoded), now or once it is signed; when it can't go, tells
   * `account_not_sent` and runs `refused`.
   */
  #withAccountSubIntent(connectId: string, send: (subIntent: string) => void, refused: () => void = () => undefined): void {
    const activationKey = this.#activationKey;
    const asked =
      !this.takesAccounts || activationKey === undefined || !ID_PATTERN.test(connectId) ? undefined : this.#signer?.subIntent?.(activationKey, "connectors");
    const refuse = () => {
      this.#events.push({ kind: "account_not_sent", connectId });
      refused();
    };
    this.#whenSigned(asked, (subIntent) => (subIntent === undefined ? refuse() : send(encodeClientFrame(subIntent))), refuse);
  }

  /** Whether your Sylo keeps side threads' titles, pins and archives: the connection's `welcome` said minor 2 or more (rule 89). */
  get keepsThreads(): boolean {
    return this.#minor >= 2;
  }

  /**
   * Whether a sealed Sylo without keys has sent this connection only its presence so far (rule 48): what it keeps comes with the rest of the
   * sync, once a session brings keys. Told by `hosts`, which that rest holds after the side threads (rules 39 and 79), so only on a connection
   * of minor 1 or more.
   */
  get isSyncHeld(): boolean {
    return this.#isSyncHeld;
  }

  /** This device's changes to side threads your Sylo hasn't shown back yet, by thread. */
  get threadChanges(): ReadonlyMap<string, ThreadChange> {
    return this.#threadChanges;
  }

  /**
   * The person renames, pins or archives the side thread `thread` (rules 89 to 93): sent now on an open connection whose Sylo keeps them, and
   * again after each sync that doesn't show it, until your Sylo does. Kept on this device meanwhile; a change it can't take isn't kept or sent.
   */
  setThread(thread: string, change: ThreadChange): Step {
    const members = threadMembers(change);
    const problem = members.title === undefined ? undefined : threadTitleProblem(members.title);
    if (!ID_PATTERN.test(thread) || Object.keys(members).length === 0) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
    } else if (problem !== undefined) {
      this.#events.push({ kind: "not_sent", problem });
    } else {
      const wanted = { ...this.#threadChanges.get(thread), ...members };
      // Set again, so the latest change goes last.
      this.#threadChanges.delete(thread);
      this.#threadChanges.set(thread, wanted);
      if (this.#phase === "open" && this.keepsThreads) {
        if (this.#needsSession && this.#activationKey !== undefined) {
          this.#sign(this.#activationKey);
        }
        this.#frames.push(encodeClientFrame({ type: "thread_set", thread, ...members }));
      }
    }
    return this.#step();
  }

  /** Your Sylo's messages being streamed: the text so far, by `messageId`. */
  get streams(): ReadonlyMap<string, string> {
    return this.#streams;
  }

  get runs(): ReadonlyMap<string, Run> {
    return this.#runs;
  }

  /** The open cards, by `cardId`. */
  get cards(): ReadonlyMap<string, CardFrame> {
    return this.#cards;
  }

  /** The open approval cards, by `cardId` (rules 94 to 101): each the frame it opened with, the only one a device reads or signs for. */
  get approvals(): ReadonlyMap<string, ApprovalCardFrame> {
    return this.#approvals;
  }

  /**
   * The open approval cards your Sylo sent again with other members while they were open (rule 96). An open card is one action: a device
   * shows no words for one of these and signs nothing under it, and the frame that differed was never kept. It still takes a decline.
   */
  get changedApprovals(): ReadonlySet<string> {
    return this.#changedApprovals;
  }

  /** This device's answers on their way, by card: `approve` or `decline`, until the card shows what became of it. */
  get answering(): ReadonlyMap<string, "approve" | "decline"> {
    return new Map([...this.#answering].map(([cardId, frame]) => [cardId, frame.type]));
  }

  /**
   * Answers open approval card `cardId` with `approval`, an approval the device signed for its action object (crypto objects spec, rule 77),
   * in base64url: sent now on an open connection, and again after each sync that still shows the card open (rule 97).
   */
  approve(cardId: string, approval: string): Step {
    if (this.#deviceOnly()) {
      return this.#step();
    }
    if (!APPROVAL_TEXT.test(approval)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    // No approval goes out under a card that changed while open, whatever it was signed for (rule 96).
    if (this.#changedApprovals.has(cardId)) {
      this.#events.push({ kind: "not_sent", problem: "card_changed" });
      return this.#step();
    }
    return this.#answerApproval(cardId, { type: "approve", cardId, approval });
  }

  /** Whether the open connection takes `revise` (rule 748): a full device's, of minor 66 or more. */
  get canRevise(): boolean {
    return this.#phase === "open" && this.#minor >= REVISE_MINOR && !this.#isCompanion;
  }

  /**
   * Revises open approval card `cardId`, an email, to the message as the person left it (rules 748 to 752): sent at once, never kept for a later
   * connection, as the card it names may not be there then. Not an approval: the new card it brings still needs a device's own.
   */
  revise(cardId: string, edit: Pick<ReviseFrame, "to" | "cc" | "subject" | "text">): Step {
    if (this.#deviceOnly()) {
      return this.#step();
    }
    if (!this.#approvals.has(cardId)) {
      this.#events.push({ kind: "not_sent", problem: "no_card" });
      return this.#step();
    }
    if (this.#changedApprovals.has(cardId)) {
      this.#events.push({ kind: "not_sent", problem: "card_changed" });
      return this.#step();
    }
    const frame: ReviseFrame = { type: "revise", cardId, ...edit };
    if (!clientFrameSchema.safeParse(frame).success) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase === "open" && this.#minor >= REVISE_MINOR) {
      this.#frames.push(encodeClientFrame(frame));
    } else {
      this.#events.push({ kind: "not_sent", problem: "no_card" });
    }
    return this.#step();
  }

  /** Declines open approval card `cardId` (rule 99), sent as an approval is. */
  decline(cardId: string): Step {
    return this.#answerApproval(cardId, { type: "decline", cardId });
  }

  #answerApproval(cardId: string, frame: ApproveFrame | DeclineFrame): Step {
    if (!this.#approvals.has(cardId)) {
      this.#events.push({ kind: "not_sent", problem: "no_card" });
      return this.#step();
    }
    this.#answering.set(cardId, frame);
    if (this.#phase === "open") {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
      this.#frames.push(encodeClientFrame(frame));
    }
    return this.#step();
  }

  /** Whether your Sylo takes routines on this connection: it is open, and its `welcome` said minor 4 or more (rules 111 to 120). */
  get takesRoutines(): boolean {
    return this.#phase === "open" && this.#minor >= ROUTINES_MINOR;
  }

  /** The open routine cards, by `cardId` (rules 111 to 114): each the frame it opened with, the only one a device reads or signs for. */
  get routineCards(): ReadonlyMap<string, RoutineCardFrame> {
    return this.#routineCards;
  }

  /** The open routine cards your Sylo sent again with other members while they were open (rule 113): signed by none, declined like any. */
  get changedRoutineCards(): ReadonlySet<string> {
    return this.#changedRoutineCards;
  }

  /** This device's answers to routine cards on their way, by card: `sign` or `decline`, until the card shows what became of it. */
  get routineAnswering(): ReadonlyMap<string, "sign" | "decline"> {
    return new Map([...this.#routineAnswers].map(([cardId, frame]) => [cardId, frame.type === "routine_intent" ? "sign" : "decline"]));
  }

  /** Every routine your Sylo holds, as it last listed them, or undefined until a connection that takes routines says (rule 116). */
  get routines(): RoutinesFrame | undefined {
    return this.#routines;
  }

  /** The routines this device sent a renewal for that `routines` doesn't show yet. */
  get renewing(): ReadonlySet<string> {
    return new Set(this.#renewals.keys());
  }

  /** This device's pauses (true) and resumes (false) that `routines` doesn't show yet, by routine. */
  get pausing(): ReadonlyMap<string, boolean> {
    return this.#pausing;
  }

  /**
   * Answers open routine card `cardId` with `intent`, a routine intent the device signed for it with a presence key (rule 113), in base64url:
   * sent now on an open connection, and again after each sync that still shows the card open (rule 119).
   */
  signRoutine(cardId: string, intent: string): Step {
    if (this.#deviceOnly()) {
      return this.#step();
    }
    if (!ROUTINE_INTENT_TEXT.test(intent)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    // No routine intent goes out under a card that changed while open (rule 113).
    if (this.#changedRoutineCards.has(cardId)) {
      this.#events.push({ kind: "not_sent", problem: "card_changed" });
      return this.#step();
    }
    return this.#answerRoutine(cardId, { type: "routine_intent", intent, cardId });
  }

  /** Declines open routine card `cardId` (rule 113): sent as a routine intent is. */
  declineRoutine(cardId: string): Step {
    return this.#answerRoutine(cardId, { type: "decline", cardId });
  }

  #answerRoutine(cardId: string, frame: RoutineIntentFrame | DeclineFrame): Step {
    if (!this.#routineCards.has(cardId)) {
      this.#events.push({ kind: "not_sent", problem: "no_card" });
      return this.#step();
    }
    this.#routineAnswers.set(cardId, frame);
    if (this.takesRoutines) {
      this.#frames.push(encodeClientFrame(frame));
    }
    return this.#step();
  }

  /**
   * Sends a renewal of `routine`'s root (rule 114; the key release spec, rule 40), whose id is `intentId`: now on a connection that takes
   * routines, and again after each sync until `routines` lists it as the routine's intent, or your Sylo refuses it.
   */
  renewRoutine(routine: string, intent: string, intentId: string): Step {
    if (this.#deviceOnly()) {
      return this.#step();
    }
    if (!ROUTINE_ID.test(routine) || !ROUTINE_INTENT_TEXT.test(intent) || !INTENT_ID.test(intentId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    const frame: RoutineIntentFrame = { type: "routine_intent", intent };
    this.#renewals.set(routine, { frame, intentId });
    if (this.takesRoutines) {
      this.#frames.push(encodeClientFrame(frame));
    }
    return this.#step();
  }

  /** Pauses `routine`, or with `paused` false resumes it (rule 115): sent now when the connection takes routines, and again until `routines` shows it. */
  pauseRoutine(routine: string, paused: boolean): Step {
    if (!ROUTINE_ID.test(routine)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    this.#pausing.set(routine, paused);
    if (this.takesRoutines) {
      this.#frames.push(encodeClientFrame({ type: "routine_pause", routine, paused }));
    }
    return this.#step();
  }

  /**
   * Asks your Sylo to run `routine` now (rule 132), naming the request `requestId`: sent at once on a connection that takes it, and never again.
   * Its answer comes as a `routine_run` event, `offline` at once when the connection doesn't take it.
   */
  runRoutine(routine: string, requestId: string): Step {
    if (!ROUTINE_ID.test(routine) || !REQUEST_ID.test(requestId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open" || this.#minor < RUN_NOW_MINOR) {
      this.#events.push({ kind: "routine_run", requestId, outcome: "offline" });
      return this.#step();
    }
    this.#runsAsked.add(requestId);
    this.#frames.push(encodeClientFrame({ type: "routine_run", requestId, routine }));
    return this.#step();
  }

  /**
   * Changes `routine` as the person asked on this device (rule 992), naming the op `opId`: the root the page started from, the intent this device signed when the schedule
   * changed, and the words that changed. Sent at once on a connection that takes it, and never again. Its answer comes as a `routine_set` event, `offline` at once when the
   * connection doesn't take it.
   */
  setRoutine(
    opId: string,
    routine: string,
    change: { readonly replaces: string; readonly title?: string; readonly instructions?: string; readonly intent?: string },
  ): Step {
    if (!ROUTINE_ID.test(routine) || !REQUEST_ID.test(opId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open" || this.#minor < ROUTINE_SET_MINOR) {
      this.#events.push({ kind: "routine_set", opId, outcome: "offline" });
      return this.#step();
    }
    this.#setsAsked.add(opId);
    this.#frames.push(
      encodeClientFrame({
        type: "routine_set",
        opId,
        routine,
        replaces: change.replaces,
        ...(change.title === undefined ? {} : { title: change.title }),
        ...(change.instructions === undefined ? {} : { instructions: change.instructions }),
        ...(change.intent === undefined ? {} : { intent: change.intent }),
      }),
    );
    return this.#step();
  }

  /**
   * Tells your Sylo where the person is, or takes it back with no `text` (rule 994): sent at once on a full device's connection that takes it, and kept to
   * be sent once after the next `welcome` while there is no open connection (a reconnect must not lose it). No answer of its own: the routine that shows it
   * is listed again with it. A connection that can never carry it says `not_sent`.
   */
  setPlace(text?: string): Step {
    if (this.#isCompanion || (this.#phase === "open" && this.#minor < ROUTINE_SET_MINOR)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#placePending = { ...(text === undefined ? {} : { text }) };
      return this.#step();
    }
    this.#placePending = undefined;
    this.#frames.push(encodeClientFrame({ type: "place_set", ...(text === undefined ? {} : { text }) }));
    return this.#step();
  }

  /**
   * Tells your Sylo the language the person set the app to, as a BCP 47 tag (capability `reply_language`): sent when it changes and again after every
   * `welcome`, so a Sylo that restarted or a connection that began after the change has it. Nothing is sent where this connection does not speak the capability.
   */
  setLanguage(tag: string | undefined): Step {
    const valid = tag !== undefined && tag.length >= 2 && tag.length <= MAX_LOCALE && /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/u.test(tag);
    const changed = this.#language !== (valid ? tag : undefined);
    this.#language = valid ? tag : undefined;
    if (changed && this.#phase === "open" && speaks(this.speech, "reply_language") && this.#language !== undefined) {
      this.#frames.push(encodeClientFrame({ type: "language_set", tag: this.#language }));
    }
    return this.#step();
  }

  /** Whether your Sylo takes a rebuild of the person's pages on this connection: a full device's, open, with a `welcome` of minor 118 or more (rule 969). */
  get takesRebuild(): boolean {
    return this.#phase === "open" && this.#minor >= REBUILD_MINOR && !this.#isCompanion;
  }

  /** Whether your Sylo tells how a rebuild stands on this connection (rules 969 and 970): a rebuild's connection of minor 203 or more. */
  get takesRebuildProgress(): boolean {
    return this.takesRebuild && this.#minor >= REBUILD_PROGRESS_MINOR;
  }

  /**
   * Asks only how the rebuild stands (rule 969, `check`), naming the operation `opId`: its answer comes as a `pages_rebuild` event with `done` and `total`
   * and starts nothing. On a connection that does not tell, nothing is sent and nothing comes.
   */
  checkRebuild(opId: string): Step {
    if (!REQUEST_ID.test(opId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.takesRebuildProgress) {
      this.#rebuildAsked.add(opId);
      this.#frames.push(encodeClientFrame({ type: "pages_rebuild", opId, check: true }));
    }
    return this.#step();
  }

  /**
   * Asks your Sylo to write the person's Mepedia pages again (rule 969), naming the operation `opId`: sent at once on a connection that takes it, and never
   * again. Its answer comes as a `pages_rebuild` event, `offline` at once when the connection doesn't take it. Asking twice is safe: a rebuild going is
   * answered `running`.
   */
  rebuildPages(opId: string): Step {
    if (!REQUEST_ID.test(opId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (!this.takesRebuild) {
      this.#events.push({ kind: "pages_rebuild", opId, outcome: "offline" });
      return this.#step();
    }
    this.#rebuildAsked.add(opId);
    this.#frames.push(encodeClientFrame({ type: "pages_rebuild", opId }));
    return this.#step();
  }

  /** Whether your Sylo takes an answer to a card of the nightly tidy on this connection: a full device's, open, with a `welcome` of minor 204 or more (rule 1020). */
  get takesDreams(): boolean {
    return this.#phase === "open" && this.#minor >= DREAM_MINOR && !this.#isCompanion;
  }

  /**
   * Keeps (`keep` true) or drops a card of the nightly tidy (rule 1020), naming the operation `opId` and the card's `proposal`: sent at once on a connection that takes
   * it, and never again. Its answer comes as a `dream_answer` event, `offline` at once when the connection doesn't take it.
   */
  answerDream(opId: string, proposal: string, keep: boolean): Step {
    if (!REQUEST_ID.test(opId) || !/^[a-z0-9_-]{1,24}$/u.test(proposal)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (!this.takesDreams) {
      this.#events.push({ kind: "dream_answer", opId, outcome: "offline" });
      return this.#step();
    }
    this.#dreamAsked.add(opId);
    this.#frames.push(encodeClientFrame({ type: "dream_answer", opId, proposal, keep }));
    return this.#step();
  }

  /** The person's model choice as your Sylo last sent it (rule 901), or undefined before the sync names it. */
  get modelSettings(): ModelSettingsFrame | undefined {
    return this.#model;
  }

  /** Whether your Sylo takes the person's own model on this connection: a full device's, open, with a `welcome` of minor 98 or more (rules 904 and 905). */
  get takesModel(): boolean {
    return this.#phase === "open" && this.#minor >= MODEL_MINOR && !this.#isCompanion;
  }

  /** Checks an API key (rule 904), naming the operation `opId`: the answer is a `model_op` event, with the models the key can run. The key is never kept by the session. */
  checkModelKey(provider: ModelProvider, apiKey: string | undefined, opId: string): Step {
    return this.#modelOp("check", opId, { type: "model_key_check", opId, provider, ...(apiKey === undefined ? {} : { apiKey }) });
  }

  /** Sets the person's model choice whole (rule 905) from `version`: the answer is a `model_op` event, and a `model_settings` event follows a change. */
  setModel(set: Omit<ModelSetFrame, "type" | "opId">, opId: string): Step {
    return this.#modelOp("set", opId, { type: "model_set", opId, ...set });
  }

  /** Whether your Sylo signs the person in to a provider on this connection: it takes their model, and its `welcome` said minor 110 or more (rule 941). */
  get takesModelLink(): boolean {
    return this.takesModel && this.#minor >= MODEL_LINK_MINOR;
  }

  /** Whether your Sylo can run the person's model on the computer it lives on, on this connection: it takes their model, and its `welcome` said `MODEL_LOCAL_MINOR` or more (rule 1070). */
  get takesLocalModel(): boolean {
    return this.takesModel && this.#minor >= MODEL_LOCAL_MINOR;
  }

  /** Whether your Sylo reads a local choice whose app is any that speaks the OpenAI format on this connection: it takes their model, and its `welcome` said `MODEL_OPENAI_MINOR` or more (rule 1071). */
  get takesOpenaiApp(): boolean {
    return this.takesModel && this.#minor >= MODEL_OPENAI_MINOR;
  }

  /** Starts signing the person in to `provider` with a device code (rule 941): the code, then the end, come as `model_link` events. */
  startModelLink(provider: LinkProvider, opId: string): Step {
    return this.#linkOp(opId, { type: "model_link_start", opId, provider });
  }

  /** Hands over a sign-in this device ran on its loopback address (rule 942). The tokens are never kept by the session. */
  giveModelLink(link: Omit<ModelLinkGiveFrame, "type" | "opId">, opId: string): Step {
    return this.#linkOp(opId, { type: "model_link_give", opId, ...link });
  }

  /** Stops a sign-in this device started (rule 941). */
  cancelModelLink(opId: string): Step {
    if (!this.#linksAsked.has(opId) || !this.takesModelLink) {
      return this.#step();
    }
    this.#frames.push(encodeClientFrame({ type: "model_link_cancel", opId }));
    return this.#step();
  }

  #linkOp(opId: string, frame: ClientFrame): Step {
    if (!REQUEST_ID.test(opId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (!this.takesModelLink) {
      this.#events.push({ kind: "model_link", opId, outcome: "offline" });
      return this.#step();
    }
    this.#linksAsked.add(opId);
    this.#frames.push(encodeClientFrame(frame));
    return this.#step();
  }

  #modelLink(frame: ModelLinkFrame): void {
    if (!this.#linksAsked.has(frame.opId)) {
      return;
    }
    if (frame.step !== "code") {
      this.#linksAsked.delete(frame.opId);
    }
    this.#events.push({ kind: "model_link", opId: frame.opId, outcome: "progress", link: frame });
  }

  #modelOp(op: "check" | "set", opId: string, frame: ClientFrame): Step {
    if (!REQUEST_ID.test(opId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    // A local model is named by a connection that knows it, else the frame would be refused (rule 1070): it is not sent, as for any frame the connection can't carry.
    const names = frame.type === "model_set" && (frame.provider === "local" || frame.forget === "local");
    const namesApp = frame.type === "model_set" && frame.local?.app === "openai";
    if (!this.takesModel || (names && !this.takesLocalModel) || (namesApp && !this.takesOpenaiApp)) {
      this.#events.push({ kind: "model_op", op, opId, outcome: "offline" });
      return this.#step();
    }
    this.#modelAsked.set(opId, op);
    this.#frames.push(encodeClientFrame(frame));
    return this.#step();
  }

  #modelResult(frame: ModelResultFrame): void {
    const op = this.#modelAsked.get(frame.opId);
    if (op === undefined) {
      return;
    }
    this.#modelAsked.delete(frame.opId);
    this.#events.push({
      kind: "model_op",
      op,
      opId: frame.opId,
      outcome: frame.outcome,
      ...(frame.code === undefined ? {} : { code: frame.code }),
      ...(frame.models === undefined ? {} : { models: frame.models }),
      ...(frame.source === undefined ? {} : { source: frame.source }),
    });
  }

  #dreamResult(frame: DreamAnswerResultFrame): void {
    if (this.#dreamAsked.delete(frame.opId)) {
      this.#events.push({ kind: "dream_answer", opId: frame.opId, outcome: frame.outcome });
    }
  }

  #rebuildResult(frame: PagesRebuildResultFrame): void {
    if (!this.#rebuildAsked.delete(frame.opId)) {
      return;
    }
    this.#events.push({
      kind: "pages_rebuild",
      opId: frame.opId,
      outcome: frame.started ? "started" : "not_started",
      ...(frame.why === undefined ? {} : { why: frame.why }),
      ...(frame.pages === undefined ? {} : { pages: frame.pages }),
      ...(frame.done === undefined || frame.total === undefined ? {} : { done: frame.done, total: frame.total }),
    });
  }

  /** What the connection speaks (`caps.ts`): the minor and the capabilities its `welcome` settled. A gate on a capability reads `speaks(this.speech, "name")`. */
  get speech(): Speech {
    return { minor: this.#minor, caps: this.#settledCaps };
  }

  /**
   * The highest minor the Sylo of the latest `welcome` speaks (rule 10), or undefined before any: above `SESSION_MINOR`, this client is older
   * than its Sylo; below it, its Sylo is older than this client, and doesn't take what the newer minors brought.
   */
  get serverMinor(): number | undefined {
    return this.#serverMinor;
  }

  /** Whether your Sylo shows its record on this connection: it is open, and its `welcome` said minor 10 or more (rules 166 to 171). */
  get takesDiagnostics(): boolean {
    return this.#phase === "open" && this.#minor >= DIAGNOSTICS_MINOR;
  }

  /**
   * Asks for a page of your Sylo's record (rule 167): the newest entries, or those numbered below `before`, naming the request `requestId`.
   * Sent at once on a connection that takes it, and never again; its answer comes as a `diagnostics` event, at once when it can't be sent.
   */
  askDiagnostics(requestId: string, before?: number): Step {
    if (!REQUEST_ID.test(requestId) || (before !== undefined && !(Number.isSafeInteger(before) && before >= 1))) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#events.push({ kind: "diagnostics", requestId, outcome: "offline" });
      return this.#step();
    }
    if (this.#minor < DIAGNOSTICS_MINOR) {
      this.#events.push({ kind: "diagnostics", requestId, outcome: "unsupported" });
      return this.#step();
    }
    this.#diagnosticsAsked.add(requestId);
    this.#frames.push(encodeClientFrame({ type: "diagnostics_list", requestId, ...(before === undefined ? {} : { before }) }));
    return this.#step();
  }

  /** Whether your Sylo can be asked for the messages around one on this connection: it is open, and its `welcome` said minor 30 or more (rule 393). */
  get takesMessagesAround(): boolean {
    return this.#phase === "open" && this.#minor >= MESSAGES_AROUND_MINOR;
  }

  /** Whether your Sylo can be asked for a thread's newest messages on this connection: it is open, and its `welcome` said minor 244 or more (rule 1074). */
  get takesNewest(): boolean {
    return this.#phase === "open" && this.#minor >= MESSAGES_NEWEST_MINOR;
  }

  /**
   * Asks for the messages around `seq` of a side thread, or of the main thread without `thread` (rule 388), naming the request `requestId`:
   * up to `before` of the thread's messages before it and `after` after it, each 0 to 20. Sent at once on a connection that takes it, and never
   * again; its answer comes as a `messages_around` event, at once when it can't be sent.
   */
  askMessagesAround(
    requestId: string,
    request:
      | { readonly seq: number; readonly thread?: string; readonly before: number; readonly after: number }
      | { readonly newest: true; readonly thread?: string; readonly before: number; readonly after: 0 },
  ): Step {
    const { thread, before, after } = request;
    const newest = "newest" in request;
    const seq = "seq" in request ? request.seq : undefined;
    const counted = (count: number) => Number.isSafeInteger(count) && count >= 0 && count <= MAX_AROUND;
    if (
      !REQUEST_ID.test(requestId) ||
      !(newest ? before >= 1 && after === 0 : seq !== undefined && Number.isSafeInteger(seq) && seq >= 1) ||
      !counted(before) ||
      !counted(after) ||
      (thread !== undefined && !REQUEST_ID.test(thread))
    ) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#events.push({ kind: "messages_around", requestId, outcome: "offline" });
      return this.#step();
    }
    if (this.#minor < (newest ? MESSAGES_NEWEST_MINOR : MESSAGES_AROUND_MINOR)) {
      this.#events.push({ kind: "messages_around", requestId, outcome: "unsupported" });
      return this.#step();
    }
    this.#aroundAsked.add(requestId);
    this.#frames.push(
      encodeClientFrame({
        type: "messages_around",
        requestId,
        ...(newest ? { newest: true as const } : { seq: seq as number }),
        ...(thread === undefined ? {} : { thread }),
        before,
        after,
      }),
    );
    return this.#step();
  }

  /** Whether your Sylo can search the conversation on this connection: it is open, and its `welcome` said minor 41 or more (rule 515). */
  get takesSearch(): boolean {
    return this.#phase === "open" && this.#minor >= CHAT_SEARCH_MINOR;
  }

  /**
   * Asks your Sylo for the messages that hold `query`'s words (rule 509), naming the request `requestId`: newest first, or below `before`, the
   * `next` of an earlier page. Sent at once on a connection that takes it, and never again; its answer comes as a `search` event, at once when it
   * can't be sent. A query is 1 to 200 code points, well formed and not white space alone.
   */
  askSearch(requestId: string, query: string, before?: number): Step {
    const length = Array.from(query).length;
    if (
      !REQUEST_ID.test(requestId) ||
      length < 1 ||
      length > MAX_SEARCH_QUERY ||
      !query.isWellFormed() ||
      ALL_WHITE_SPACE.test(query) ||
      (before !== undefined && !(Number.isSafeInteger(before) && before >= 1))
    ) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#events.push({ kind: "search", requestId, outcome: "offline" });
      return this.#step();
    }
    if (this.#minor < CHAT_SEARCH_MINOR) {
      this.#events.push({ kind: "search", requestId, outcome: "unsupported" });
      return this.#step();
    }
    this.#searchesAsked.add(requestId);
    this.#frames.push(encodeClientFrame({ type: "messages_search", requestId, query, ...(before === undefined ? {} : { before }) }));
    return this.#step();
  }

  /** Whether your Sylo can say the person's Sparks on this connection: it is open, and its `welcome` said minor 44 or more (rule 581). */
  get takesSparks(): boolean {
    return this.#phase === "open" && this.#minor >= SPARKS_MINOR;
  }

  /**
   * Asks your Sylo for the person's week of Sparks (rule 576), naming the request `requestId`. Sent at once on a connection that takes it, and never
   * again; its answer comes as a `sparks` event, at once when it can't be sent.
   */
  askSparks(requestId: string, breakdown = false): Step {
    if (!REQUEST_ID.test(requestId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#events.push({ kind: "sparks", requestId, outcome: "offline" });
      return this.#step();
    }
    if (this.#minor < SPARKS_MINOR) {
      this.#events.push({ kind: "sparks", requestId, outcome: "unsupported" });
      return this.#step();
    }
    this.#sparksAsked.add(requestId);
    this.#frames.push(
      encodeClientFrame(
        breakdown && this.#minor >= SPARKS_BREAKDOWN_MINOR ? { type: "sparks_get", requestId, breakdown: true } : { type: "sparks_get", requestId },
      ),
    );
    return this.#step();
  }

  /** Whether your Sylo can say the week's Sparks by category on this connection: it is open, and its `welcome` said minor 106 or more (rule 932). */
  get takesSparksBreakdown(): boolean {
    return this.#phase === "open" && this.#minor >= SPARKS_BREAKDOWN_MINOR;
  }

  /** Whether your Sylo keeps the pictures of the person's pages on this connection: it is open, a full device's, and its `welcome` said minor 50 or more (rule 627). */
  get takesPictures(): boolean {
    return this.#phase === "open" && this.#minor >= PICTURES_MINOR && !this.#isCompanion;
  }

  /** Gives a page its picture (rule 619), `data` being the JPEG in base64url. Sent at once on a connection that takes it; on any other nothing is sent and a `refused` event says `offline` or `unsupported`. */
  putPicture(key: string, data: string, subject?: NoteSubject): Step {
    if (!this.takesPictures) {
      this.#events.push({ kind: "picture", key, outcome: "refused", code: this.#phase === "open" ? "unsupported" : "offline" });
      return this.#step();
    }
    // a page your Sylo has not written yet is named by its subject, and your Sylo makes it (rule 619)
    this.#frames.push(encodeClientFrame(subject === undefined ? { type: "picture_put", key, data } : { type: "picture_put", subject, data }));
    return this.#step();
  }

  /**
   * Asks for the pictures of `keys` (at most eight, rule 621), each answered by a `picture` event: held, or removed for one your Sylo no longer holds.
   * Nothing is sent when none is asked for or the connection takes no pictures.
   */
  getPictures(keys: readonly string[]): Step {
    if (this.takesPictures && keys.length > 0) {
      this.#frames.push(encodeClientFrame({ type: "picture_get", keys: [...new Set(keys)].slice(0, MAX_PICTURE_GET) }));
    }
    return this.#step();
  }

  /** Takes a page's picture away (rule 620), on a connection that takes pictures. */
  removePicture(key: string): Step {
    if (!this.takesPictures) {
      this.#events.push({ kind: "picture", key, outcome: "refused", code: this.#phase === "open" ? "unsupported" : "offline" });
      return this.#step();
    }
    this.#frames.push(encodeClientFrame({ type: "picture_remove", key }));
    return this.#step();
  }

  /**
   * Whether this connection can watch a browser task: open, and minor 36 or more for a full device's, minor 70 or more for a companion's, whose
   * browser is the person's own screen (rules 345 and 725).
   */
  get takesViews(): boolean {
    return this.#phase === "open" && this.#minor >= (this.#isCompanion ? COMPANION_VIEW_MINOR : BROWSER_VIEW_MINOR);
  }

  /**
   * Asks to watch browser task `runId` (rule 338), naming the request `requestId`: sent at once on a connection that takes views, and never
   * again. Its answer comes as a `view` event, at once when it can't be sent.
   */
  openView(requestId: string, runId: string, shape?: { readonly width: number; readonly height: number }, screen?: string): Step {
    if (!REQUEST_ID.test(requestId) || !ID_PATTERN.test(runId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#events.push({ kind: "view", requestId, outcome: "offline" });
      return this.#step();
    }
    if (!this.takesViews) {
      this.#events.push({ kind: "view", requestId, outcome: "unsupported" });
      return this.#step();
    }
    this.#viewsAsked.add(requestId);
    // the shape is said only to a server that reads it (rule 338), and only when it is one it takes: a shape it would refuse is left out, never the whole ask
    const shaped =
      this.#minor >= VIEW_WHY_MINOR && shape !== undefined && viewShapeSchema.safeParse(shape).success
        ? { shape: { width: shape.width, height: shape.height } }
        : {};
    // the opener's screen is said only to a server that speaks `screen_holds`, and only in its shape: a screen id it would refuse is left out, never the whole ask
    const named = screen !== undefined && speaks(this.speech, "screen_holds") && screenId.safeParse(screen).success ? { screen } : {};
    this.#frames.push(encodeClientFrame({ type: "view_open", requestId, runId, ...shaped, ...named }));
    return this.#step();
  }

  /** Takes the browser over in `view` (`take` true), or hands it back (rule 341): only a view this connection holds. */
  controlView(view: string, take: boolean): Step {
    if (this.#heldView(view)) {
      this.#frames.push(encodeClientFrame({ type: "view_control", view, take }));
    }
    return this.#step();
  }

  /** Ends `view` (rule 343): its `view_end` comes once your Sylo has closed it. */
  closeView(view: string): Step {
    if (this.#heldView(view)) {
      this.#frames.push(encodeClientFrame({ type: "view_close", view }));
    }
    return this.#step();
  }

  /** Whether `view` is one this open connection holds; one it doesn't is ended here, as your Sylo would end it (rule 341). */
  #heldView(view: string): boolean {
    if (this.#phase === "open" && this.#views.has(view)) {
      return true;
    }
    if (ID_PATTERN.test(view)) {
      this.#events.push({ kind: "view_end", view, reason: "ended" });
    } else {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
    }
    return false;
  }

  /** Whether this connection takes sign-in requests: open, minor 45 or more, and a full device's, never a companion's (rule 599). */
  get takesSignins(): boolean {
    return this.#phase === "open" && this.#minor >= SIGNIN_MINOR && !this.#isCompanion;
  }

  /** The sign-in requests open or filling, by request id, as their latest `signin` said them (rules 591 and 595). */
  get signins(): ReadonlyMap<string, SigninFrame> {
    return this.#signins;
  }

  /**
   * Answers the open sign-in request `requestId` with the fill seal `sealed`, base64url (rule 594): the person's word, kept until the request
   * leaves open. Sent now on an open connection (`sent`); on a closed one it is `queued` and goes after the first sync that still shows the
   * request open. Its outcome comes as a `signin_sent` event; the request's next state as a `signin`.
   */
  answerSignin(requestId: string, sealed: string, how?: SigninHow, kept?: SigninKept): Step {
    return this.#signinReply(requestId, "answer", () => encodeClientFrame({ type: "signin_answer", requestId, sealed }), how, kept);
  }

  /**
   * The answer this device holds for `requestId` whose seal has run out (or is about to) while the request is still open here, with the choice behind
   * it: the person's word for that one request, which the device seals again from its own vault when it can (`resealSignin`) and lets go of when it
   * cannot (`releaseSignin`), and whether the request is still the one they answered (`same`: where the seal would go is as they saw it). Undefined for a
   * request with no answer held, an answer whose seal is good, a decline, or a request not open (rule 594).
   */
  signinStale(requestId: string): SigninStale | undefined {
    const reply = this.#signinReplies.get(requestId);
    const now = this.#signins.get(requestId);
    if (reply === undefined || reply.kind !== "answer" || now?.state !== "open" || !this.#sealRunOut(reply)) {
      return undefined;
    }
    // `same`: the request is the one the person answered, every member that decides where a seal goes as it was when they tapped
    return { how: reply.how, kept: reply.kept, same: reply.request !== undefined && sameRequest(reply.request, now) };
  }

  // Whether the seal an answer holds has run out, or has less than a moment to run. An answer with no time kept (one from before this was kept) is sent as it is.
  #sealRunOut(reply: SigninReply): boolean {
    return reply.kind === "answer" && reply.kept !== undefined && reply.kept.exp - this.#now() < SEAL_MARGIN_MS;
  }

  /**
   * Replaces the stale answer held for `requestId` with one sealed again from the same choice, for the same request (rule 594): sent at once on an open
   * connection that has synced, else with the first sync that still shows the request open. False when no answer of that request is held or it is not open.
   */
  resealSignin(requestId: string, sealed: string, kept: SigninKept): Step {
    const reply = this.#signinReplies.get(requestId);
    if (reply === undefined || reply.kind !== "answer" || this.#signins.get(requestId)?.state !== "open") {
      return this.#step();
    }
    let wire: string;
    try {
      wire = encodeClientFrame({ type: "signin_answer", requestId, sealed });
    } catch {
      return this.#step();
    }
    this.#signinReplies.set(requestId, { ...reply, wire, kept });
    if (this.#phase === "open" && !this.#isSyncing) {
      this.#frames.push(wire);
    }
    return this.#step();
  }

  /**
   * Lets go of the stale answer held for `requestId`, so the person can answer the still-open request again: the card is told (`signin_released`) and
   * asks as it did before they answered. For an answer that could not be sealed again (typed words, a login that has gone, an hour past the check).
   */
  releaseSignin(requestId: string): Step {
    const reply = this.#signinReplies.get(requestId);
    if (reply !== undefined && reply.kind === "answer" && this.#signins.get(requestId)?.state === "open") {
      this.#signinReplies.delete(requestId);
      this.#signinsAnswered.delete(requestId);
      this.#events.push({ kind: "signin_released", requestId });
    }
    return this.#step();
  }

  /** Whether this connection takes "Fill the emailed code": one that takes sign-ins, of minor 64 or more (rules 739 and 743). */
  get takesSigninMail(): boolean {
    return this.takesSignins && this.#minor >= SIGNIN_CODE_MINOR;
  }

  /**
   * "Fill the emailed code" for the open request `requestId`, which has `mail` (rule 739): your Sylo looks for the code in the person's mail and
   * says how its look goes as `signin_mail` events. Asking again looks again within the same window. Its outcome comes as `signin_mail_sent`.
   */
  askSigninMail(requestId: string): Step {
    if (!REQUEST_ID.test(requestId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    let outcome: "sent" | "offline" | "unsupported" | "closed" = "sent";
    const request = this.#signins.get(requestId);
    if (this.#phase !== "open") {
      outcome = "offline";
    } else if (!this.takesSigninMail) {
      outcome = "unsupported";
    } else if (request?.state !== "open" || request.mail !== true || this.#signinsAnswered.has(requestId)) {
      outcome = "closed";
    } else {
      this.#frames.push(encodeClientFrame({ type: "signin_mail", requestId }));
    }
    this.#events.push({ kind: "signin_mail_sent", requestId, outcome });
    return this.#step();
  }

  /** Whether this connection says `signin_clear`: one that takes sign-ins, of minor 190 or more (rule 739). */
  get takesSigninClear(): boolean {
    return this.takesSignins && this.#minor >= SIGNIN_LINK_MINOR;
  }

  /** Whether `signin_clear` can be said for `requestId` now: the connection open and of minor 190 or more, and the request open here, with `mail`, and not answered by this device. */
  signinClearable(requestId: string): boolean {
    const request = this.#signins.get(requestId);
    return (
      REQUEST_ID.test(requestId) &&
      this.#phase === "open" &&
      this.takesSigninClear &&
      request?.state === "open" &&
      request.mail === true &&
      !this.#signinsAnswered.has(requestId)
    );
  }

  /**
   * This device judged the open request `requestId`, which has `mail`, against the person's never-fill sites from a vault it has read, and the site is not
   * one (rule 739): the one word that lets your Sylo look in the person's mail by itself. Sent now or not at all and never kept; `signinClearable` says
   * whether it can be, and the device says it again once it can.
   */
  clearSignin(requestId: string): Step {
    if (this.signinClearable(requestId)) {
      this.#frames.push(encodeClientFrame({ type: "signin_clear", requestId }));
    }
    return this.#step();
  }

  /** Whether `signin_hold` can be said for `requestId` now: the connection open and speaking `signin_hold`, and the request open here and not answered by this device. */
  signinHoldable(requestId: string): boolean {
    return (
      REQUEST_ID.test(requestId) &&
      this.#phase === "open" &&
      this.takesSignins &&
      speaks(this.speech, "signin_hold") &&
      this.#signins.get(requestId)?.state === "open" &&
      !this.#signinsAnswered.has(requestId)
    );
  }

  /**
   * Whether your Sylo ends a request by itself when a device says `never_fill` or `vault_unreadable` on it, and says why (capability `signin_vault_unreadable`): a device
   * that lacks this declines such a request itself, as it always did, so an older Sylo is never sent a word it cannot read.
   */
  get takesSigninVaultUnreadable(): boolean {
    return this.#phase === "open" && this.takesSignins && speaks(this.speech, "signin_hold") && speaks(this.speech, "signin_vault_unreadable");
  }

  /**
   * This device says, for the open request `requestId`, whether it is signing in by itself (`answering`) or the person has to (`needs_you`, with the one word
   * that says why): capability `signin_hold`. Sent now or not at all and never kept; `signinHoldable` says whether it can be, and the device says it again once it can.
   */
  holdSignin(requestId: string, hold: SigninHoldWord): Step {
    if (this.signinHoldable(requestId)) {
      this.#frames.push(
        encodeClientFrame(
          hold.state === "answering"
            ? { type: "signin_hold", requestId, state: "answering" }
            : { type: "signin_hold", requestId, state: "needs_you", why: hold.why },
        ),
      );
    }
    return this.#step();
  }

  /** The person closed the open sign-in request `requestId` without choosing (rule 594): kept and sent as an answer is. */
  declineSignin(requestId: string): Step {
    return this.#signinReply(requestId, "decline", () => encodeClientFrame({ type: "signin_decline", requestId }));
  }

  /** What this device has said to the sign-in request `requestId` that your Sylo has not yet settled, if anything (rule 594). */
  signinReplyOf(requestId: string): SigninReplyKind | undefined {
    return this.#signinReplies.get(requestId)?.kind;
  }

  /** How this device gave the answer it still holds for `requestId` (saved, seed or typed), for the card's own words. */
  signinHowOf(requestId: string): SigninHow | undefined {
    return this.#signinReplies.get(requestId)?.how;
  }

  /**
   * The requests of the replies a previous launch kept that no `signin` of this connection has named: each as the device last saw it, for a card to
   * be drawn as sent before the connection says anything (rule 594). Empty once the server names a request, or a sync does not.
   */
  get keptSignins(): ReadonlyMap<string, SigninFrame> {
    const kept = new Map<string, SigninFrame>();
    for (const [requestId, { request }] of this.#signinReplies) {
      if (request !== undefined && !this.#signins.has(requestId) && !this.#isCompanion) {
        kept.set(requestId, request);
      }
    }
    return kept;
  }

  /**
   * What is open now, as the frames your Sylo told it in: the computers its tasks run on, each run this client holds (its start and its latest update), and each open request card
   * (a choice, an approval, a routine, a confirm, a vault request, a sign-in, a payment). A client keeps them with its chat, so a launch with no
   * connection draws the work and the cards it was showing, as it draws the messages (`restoreOpen`). Nothing here is a secret or an answer: each is
   * a frame the server sent, and answers are kept, or not, as they always were. A card that came again changed is left out: it takes no yes anyway.
   * The computers come first, then the rest from the one heard longest ago to the newest, so a client that must keep fewer lets the oldest go. A run's start
   * is followed by its latest update.
   */
  get keepableOpen(): ServerFrame[] {
    if (this.#isCompanion) {
      return [];
    }
    const held: ServerFrame[][] = [
      ...[...this.#runFrames.values()].map(({ start, update }): ServerFrame[] => (update === undefined ? [start] : [start, update])),
      ...[...this.#cards.values()].map((card): ServerFrame[] => [card]),
      ...[...this.#approvals.values()].filter((card) => !this.#changedApprovals.has(card.cardId)).map((card): ServerFrame[] => [card]),
      ...[...this.#routineCards.values()].filter((card) => !this.#changedRoutineCards.has(card.cardId)).map((card): ServerFrame[] => [card]),
      ...[...this.#confirmCards.values()].filter((card) => !this.#changedConfirmCards.has(card.cardId)).map((card): ServerFrame[] => [card]),
      ...[...this.#vaultRequests.values()].map((request): ServerFrame[] => [request]),
      ...[...this.#signins.values()].map((request): ServerFrame[] => [request]),
      ...[...this.#pays.requests.values()].map((request): ServerFrame[] => [request]),
    ];
    // oldest heard first, so a client that must keep fewer lets the oldest go (a frame not stamped is the newest: it was taken by no `#take` we saw)
    const heard = (frames: readonly ServerFrame[]) => this.#heardAt.get(frames[0] as object) ?? Number.MAX_SAFE_INTEGER;
    held.sort((a, b) => heard(a) - heard(b));
    return [
      // the computers the tasks run on, so a task in the person's own Chrome is drawn as theirs and not as the cloud's
      ...(this.#hosts.length === 0 ? [] : [{ type: "hosts" as const, hosts: [...this.#hosts] }]),
      ...held.flat(),
    ];
  }

  /**
   * Draws what a previous launch kept of what was open (`keepableOpen`), before any connection has said anything: each value read as the codec
   * reads a frame off the wire, and taken as that frame would be, so the runs, their tasks and the request cards on them show as they were last
   * heard. Only these kinds are taken, and only while no connection is open: the first sync names again what is still open and ends the rest
   * (rule 39), as it does for anything a client held before it. A request whose time is up is not drawn, and with `keptAt`, the time the client last
   * heard from a connection, a run or a choice card (which have no time of their own) is not drawn once that is more than `OPEN_KEEP_MS` ago.
   */
  restoreOpen(values: readonly unknown[], keptAt?: number): Step {
    if (this.#phase === "open" || this.#hasWelcomed || this.#isCompanion) {
      return this.#step();
    }
    const now = this.#now();
    // What has no time of its own (a run, a choice card) is drawn only while the keeping is recent: after OPEN_KEEP_MS the client has not heard from
    // its Sylo for long enough that these are more likely gone than not. A keeping with no time is as old as can be said, and draws them too.
    const isStale = keptAt !== undefined && now - keptAt > OPEN_KEEP_MS;
    for (const value of values) {
      this.#restoreFrame(keptOpenFrame(value), now, isStale);
    }
    // What was drawn here was not named by any connection: the next sync names it again, or it ended while this device was away.
    this.#announced.clear();
    return this.#step();
  }

  /**
   * Whether a connection of this launch has named the open item `id` of `kind` since it last opened: its sync or a live frame told it. What
   * `restoreOpen` drew has not been named, and may have ended while the app was away. Anything that acts with no person's tap (a look
   * routine signed on its own, say) acts on named items only; a person's own tap is held until the sync anyway.
   */
  isNamed(kind: "run" | "card" | "approval" | "routine" | "confirm" | "vault" | "signin", id: string): boolean {
    return this.#announced.has(`${kind} ${id}`);
  }

  #restoreFrame(frame: ServerFrame | undefined, now: number, isStale: boolean): void {
    if (frame === undefined) {
      return;
    }
    if (frame.type === "hosts") {
      // the list alone: a sync's `hosts` also ends its hold (rule 79), which nothing kept may do
      this.#setHosts(frame.hosts);
    } else if ("expires" in frame && typeof frame.expires === "number" ? frame.expires > now : !isStale) {
      this.#take(frame);
    }
  }

  /** The replies still held, by request: what a client keeps across a restart of the app (`restoreSigninReplies`). Each wire is a ciphertext or a bare decline. */
  get signinReplies(): Readonly<Record<string, SigninReply>> {
    return Object.fromEntries(this.#signinReplies);
  }

  /**
   * Takes back the replies a previous launch kept (rule 594). They are settled as a sync settles them, whenever they come back: a connection that
   * has not synced yet sends them after its first sync that shows their request open; one that has synced already (the device's cache opened late)
   * sends those whose request it shows open now, drops the rest, and says so with a `signin_sent` event each, so a card that opened without them
   * shows as sent. A wire that is not this device's reply of that kind to that request is ignored.
   */
  restoreSigninReplies(replies: Readonly<Record<string, SigninReply>>): Step {
    const restored = Object.entries(replies).filter(([requestId, reply]) => this.#takeBackSigninReply(requestId, reply));
    this.#settleKept();
    this.#tellRestoredReplies(restored.map(([requestId]) => requestId));
    // A request the connection has not named yet is drawn from what was kept of it, as sent; the server's first frame for it replaces that, and a
    // sync that does not name it ends it (`#sendSigninReplies`).
    for (const [requestId, request] of this.keptSignins) {
      if (restored.some(([restoredId]) => restoredId === requestId)) {
        this.#events.push({ kind: "signin", request });
      }
    }
    return this.#step();
  }

  /**
   * Tells the cards of the replies just taken back what became of them: sent, on a connection whose sync is over; kept for the connection, with
   * none open, for a request already drawn from what was kept of what is open (`restoreOpen`), as one given offline is.
   */
  #tellRestoredReplies(requestIds: readonly string[]): void {
    if (this.#phase === "open" && this.#isSyncing) {
      return;
    }
    const outcome = this.#phase === "open" ? "sent" : "queued";
    for (const requestId of requestIds) {
      const drawn = outcome === "sent" || this.#signins.has(requestId);
      if (drawn && this.#signinReplies.has(requestId)) {
        this.#events.push({ kind: "signin_sent", requestId, outcome });
      }
    }
  }

  /** Holds one reply a previous launch kept, if it is this device's own of that kind to that request and not one already held. */
  #takeBackSigninReply(requestId: string, { kind, how, wire, request, kept: choice }: SigninReply): boolean {
    if (this.#signinReplies.has(requestId) || this.#signinsAnswered.has(requestId) || !REQUEST_ID.test(requestId)) {
      return false;
    }
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok || decoded.frame.type !== (kind === "answer" ? "signin_answer" : "signin_decline") || decoded.frame.requestId !== requestId) {
      return false;
    }
    const given = kind === "answer" && (how === "saved" || how === "seed" || how === "typed") ? { how } : {};
    const chosen = kind === "answer" ? keptChoice(choice) : undefined;
    // The request kept with the word is the frame it was, still open, of this very request; anything else is left out, and the word stands without it.
    const kept = request === undefined ? undefined : keptRequest(requestId, request);
    this.#signinsAnswered.add(requestId);
    this.#signinReplies.set(requestId, {
      kind,
      wire,
      ...given,
      ...(chosen === undefined ? {} : { kept: chosen }),
      ...(kept === undefined ? {} : { request: kept }),
    });
    return true;
  }

  /** Counts `requestId` as answered by this device and keeps the reply, with the request as the person saw it, until the request leaves open. */
  #holdReply(requestId: string, reply: { kind: SigninReplyKind; wire: string; how: SigninHow | undefined; kept: SigninKept | undefined }): void {
    this.#signinsAnswered.add(requestId);
    const request = this.#signins.get(requestId);
    this.#signinReplies.set(requestId, {
      kind: reply.kind,
      wire: reply.wire,
      ...(reply.how === undefined ? {} : { how: reply.how }),
      ...(reply.kept === undefined ? {} : { kept: reply.kept }),
      ...(request === undefined ? {} : { request }),
    });
  }

  #signinReply(requestId: string, kind: SigninReplyKind, frame: () => string, how?: SigninHow, kept?: SigninKept): Step {
    if (!REQUEST_ID.test(requestId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    let outcome: "sent" | "queued" | "unsupported" | "closed" = "sent";
    if (this.#isCompanion || this.#minor < SIGNIN_MINOR) {
      outcome = "unsupported";
    } else if (this.#signins.get(requestId)?.state !== "open" || this.#signinsAnswered.has(requestId)) {
      outcome = "closed";
    } else {
      // Encoded first: a seal the codec refuses is never counted as this device's answer.
      let wire: string;
      try {
        wire = frame();
      } catch {
        this.#events.push({ kind: "not_sent", problem: "malformed" });
        return this.#step();
      }
      this.#holdReply(requestId, { kind, wire, how, kept: kind === "answer" ? kept : undefined });
      if (this.#phase === "open") {
        this.#frames.push(wire);
      } else {
        // The person's word stands while the connection is down: it goes after the sync that still shows this request open.
        outcome = "queued";
      }
    }
    this.#events.push({ kind: "signin_sent", requestId, outcome });
    return this.#step();
  }

  /** Whether this connection carries phone calls: open, of `CALL_MINOR` or more (rule 723). */
  get takesCalls(): boolean {
    return this.#calls.takes;
  }

  /** The phone calls held, by call id, each as its latest `call` said it with its lines in order (rules 698 to 703, 709). */
  get calls(): ReadonlyMap<string, HeldCall> {
    return this.#calls.calls;
  }

  /** The listen-in this connection holds (rule 721), if any. */
  get callListening(): { readonly listen: string; readonly callId: string } | undefined {
    return this.#calls.listening;
  }

  /** Tell Sylo (rule 706): a note only your Sylo hears on the call. What became of it comes as a `call_op`. */
  noteCall(callId: string, text: string): Step {
    this.#calls.note(callId, text);
    return this.#step();
  }

  /** End (rule 707): sent, or held for the next connection, and sent again after each `welcome` until its result or the call's end. */
  endCall(callId: string): Step {
    this.#calls.end(callId);
    return this.#step();
  }

  /** Asks to hear a call (rule 721): the offer comes as a `call_listen` event. */
  listenCall(callId: string): Step {
    this.#calls.listen(callId);
    return this.#step();
  }

  /** The device's session description for the listen-in's offer (rule 721). */
  answerCallListen(listen: string, sdp: string): Step {
    this.#calls.answerListen(listen, sdp);
    return this.#step();
  }

  /** Stops the listen-in this connection holds (rule 722). */
  closeCallListen(): Step {
    this.#calls.closeListen();
    return this.#step();
  }

  /** The call settings as your Sylo last sent them (rule 714), or undefined before the sync names them. */
  get callSettings(): CallSettingsFrame | undefined {
    return this.#keptCalls.settings;
  }

  /** Where the person's own voice stands (rule 717), or undefined before the sync names it. */
  get voiceClone(): VoiceCloneFrame | undefined {
    return this.#keptCalls.voice;
  }

  /** The Transcendence envelope as your Sylo holds it (rule 720), or undefined before the sync names it. */
  get envelope(): EnvelopeFrame | undefined {
    return this.#keptCalls.envelope;
  }

  /** A page of the kept calls, those opened before `before` (rule 710): answered by a `calls_page` event, or a `call_kept_op` when not. */
  listCalls(before?: number, limit?: number): Step {
    this.#keptCalls.list(before, limit);
    return this.#step();
  }

  /** One kept call, its transcript from line `from` on (rule 711): answered by a `call_record` event, or a `call_kept_op` when not. */
  getCall(callId: string, from?: number): Step {
    this.#keptCalls.get(callId, from);
    return this.#step();
  }

  /** Deletes a kept call with its recording (rule 713), from a full device: `call_gone` follows its `done`. */
  deleteCall(callId: string): Step {
    this.#keptCalls.delete(callId);
    return this.#step();
  }

  /** Whether this connection carries the numbers the person allows (rules 919 to 921), which a client offers only then. */
  get takesAllowedLines(): boolean {
    return this.#keptCalls.takesAllowedLines;
  }

  /** Sets the call settings whole, from those read at `version` (rule 715), from a full device. */
  setCallSettings(version: number, settings: CallSettings): Step {
    this.#keptCalls.setSettings(version, settings);
    return this.#step();
  }

  /** Sends a take of the person's voice with its signed consent (rule 716), from a full device. */
  putVoiceClone(take: VoiceCloneTake): Step {
    this.#keptCalls.putVoice(take);
    return this.#step();
  }

  /** Deletes the person's own voice, which waits 10 seconds for an undo (rule 718), from a full device. */
  deleteVoiceClone(): Step {
    this.#keptCalls.deleteVoice();
    return this.#step();
  }

  /** Brings back the voice being deleted, while its undo lasts (rule 718), from a full device. */
  restoreVoiceClone(): Step {
    this.#keptCalls.restoreVoice();
    return this.#step();
  }

  /** Sets the signed Transcendence envelope (base64url), or withdraws the one held without one (rule 719), from a full device. */
  setEnvelope(envelope: string | undefined): Step {
    this.#keptCalls.setEnvelope(envelope);
    return this.#step();
  }

  /** Whether this connection takes payments: open, minor 54 or more, and a full device's, never a companion's (rule 663). */
  get takesPays(): boolean {
    return this.#pays.takes;
  }

  /** The payment requests open, approved or paying, by request id, as their latest `pay` said them (rules 655 and 661). */
  get pays(): ReadonlyMap<string, PayFrame> {
    return this.#pays.requests;
  }

  /** The held requests relayed to this device for a payment it approved, while it pays and until this device answers (rule 659). */
  get payRequests(): ReadonlyMap<string, PayRequestFrame> {
    return this.#pays.held;
  }

  /** Whether payments are stopped, as your Sylo last said, and what this device asked that it hasn't said back yet (rule 662). */
  get payStop(): PayStopView {
    return this.#pays.stop;
  }

  /**
   * On a companion's connection, the payment requests open, approved or paying that wait on the person's phone, by request id (rule 747): an
   * open one is for the person to approve there. Empty on a full device's, which holds the requests themselves (`pays`).
   */
  get payWaits(): ReadonlyMap<string, PayWaitingFrame> {
    return this.#pays.waiting;
  }

  /**
   * Approves the open payment request `requestId` with the action object and approval this device made and signed, base64url (rule 657):
   * sent again after each sync that still shows the request open. Its outcome comes as a `pay_sent` event; the request's next state as a `pay`.
   */
  approvePay(requestId: string, action: string, approval: string): Step {
    this.#pays.approve(requestId, action, approval);
    return this.#step();
  }

  /** The person closed the open payment request `requestId` without paying (rule 657). */
  declinePay(requestId: string): Step {
    this.#pays.decline(requestId);
    return this.#step();
  }

  /** The processor's answer to the held request `requestId`, as this device's core rewrote it (rule 660): once, and never again. */
  answerPay(requestId: string, answer: PayAnswer): Step {
    this.#pays.answer(requestId, answer);
    return this.#step();
  }

  /** The held request `requestId` refused by this device's core before sending, or sent with no answer to hand back (rule 660): once. */
  failPay(requestId: string, code: string, sent: boolean): Step {
    this.#pays.fail(requestId, code, sent);
    return this.#step();
  }

  /** Stops your Sylo paying, or lets it pay again from a full device (rule 662): held until a `pay_stop` shows it. */
  setPayStop(on: boolean): Step {
    this.#pays.setStop(on);
    return this.#step();
  }

  /** Whether your Sylo can be asked for its greeting on this connection: it is open, and its `welcome` said minor 16 or more (rule 213). */
  get takesGreeting(): boolean {
    return this.#phase === "open" && this.#minor >= GREETING_MINOR;
  }

  /**
   * Asks your Sylo to write the conversation's first message (rule 213), naming the op `opId`: sent at once on a connection that takes it,
   * and never again. Its answer comes as a `greeting` event, at once when it can't be sent. Whether to ask is the caller's (rule 219).
   */
  greet(opId: string): Step {
    if (!REQUEST_ID.test(opId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#events.push({ kind: "greeting", opId, outcome: "offline" });
      return this.#step();
    }
    if (this.#minor < GREETING_MINOR) {
      this.#events.push({ kind: "greeting", opId, outcome: "unsupported" });
      return this.#step();
    }
    this.#greetsAsked.add(opId);
    this.#frames.push(encodeClientFrame({ type: "greet", opId }));
    return this.#step();
  }

  /** Whether your Sylo keeps the guided start in the conversation on this connection: it is open, and its `welcome` said minor 24 or more (rule 296). */
  get takesOnboarding(): boolean {
    return this.#phase === "open" && this.#minor >= ONBOARDING_MINOR;
  }

  /** Where the guided start stands (rule 285), or undefined before your Sylo says, and on a connection that has none. */
  get onboarding(): OnboardingFrame | undefined {
    return this.takesOnboarding ? this.#onboarding : undefined;
  }

  /**
   * Skips a step of the guided start (rule 290), naming the op `opId`: sent at once on a connection that takes it, and never again. Its
   * answer comes as an `onboarding_answer` event, at once when it can't be sent. Any device may, a companion too.
   */
  skipOnboarding(opId: string, step: OnboardingStep): Step {
    if (!REQUEST_ID.test(opId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#events.push({ kind: "onboarding_answer", opId, outcome: "offline" });
      return this.#step();
    }
    if (this.#minor < ONBOARDING_MINOR) {
      this.#events.push({ kind: "onboarding_answer", opId, outcome: "unsupported" });
      return this.#step();
    }
    this.#onboardingAsked.add(opId);
    this.#frames.push(encodeClientFrame({ type: "onboarding_answer", opId, step, answer: "skip" }));
    return this.#step();
  }

  /** Whether your Sylo keeps a journal on this connection: it is open, and its `welcome` said minor 28 or more (rule 325). */
  get takesJournal(): boolean {
    return this.#phase === "open" && this.#minor >= JOURNAL_MINOR;
  }

  /**
   * The journal's counts as their Sylo last said them on this connection (rule 317): today's day, how many things and notable things it holds,
   * and when the newest and its summary were written. Undefined until a `journal` comes; read again after each `journal` event.
   */
  get journal(): JournalFrame | undefined {
    return this.#journal;
  }

  /** Asks for seven days of the journal, newest first, from the day after `before` or from today (rule 320). The answer is a `journal_page` or a `journal_result` event. */
  listJournal(opId: string, before?: string): Step {
    return this.#journalRead({ type: "journal_list", opId, ...(before === undefined ? {} : { before }) });
  }

  /** Asks for one day's entries, newest first, from the entry after the one numbered `before` (rule 321). The answer is a `journal_page` or a `journal_result` event. */
  readJournalDay(opId: string, day: string, before?: number): Step {
    return this.#journalRead({ type: "journal_day", opId, day, ...(before === undefined ? {} : { before }) });
  }

  /** Asks for a day's items, oldest first, after the item numbered `after` (rule 1046). The answer is a `journal_items` or a `journal_result` event. */
  readJournalItems(opId: string, day: string, after?: number): Step {
    const frame: JournalItemsGetFrame = { type: "journal_items_get", opId, day, ...(after === undefined ? {} : { after }) };
    return this.#journalRead(frame, JOURNAL_ITEMS_MINOR);
  }

  /** Asks for a week, month or year (rule 1048). The answer is a `journal_period` or a `journal_result` event. */
  readJournalPeriod(opId: string, kind: JournalPeriodGetFrame["kind"], key: string): Step {
    return this.#journalRead({ type: "journal_period_get", opId, kind, key }, JOURNAL_ITEMS_MINOR);
  }

  /**
   * Asks what a run did (rule 322). The answer is a `run_detail` or a `journal_result` event. With `before`, a step it holds, the answer holds the
   * steps just older than that one (rule 849): `unsupported` below `STEP_HISTORY_MINOR`, which has no older steps to give.
   */
  readRunDetail(opId: string, runId: string, before?: string): Step {
    return before === undefined
      ? this.#journalRead({ type: "run_detail_get", opId, runId })
      : this.#journalRead({ type: "run_detail_get", opId, runId, before }, STEP_HISTORY_MINOR);
  }

  /** Whether your Sylo can read back the person's ended browser tasks on this connection: it is open, and its `welcome` said minor 49 or more (rule 639). */
  get takesBrowserTasks(): boolean {
    return this.#phase === "open" && this.#minor >= BROWSER_TASKS_MINOR;
  }

  /**
   * Asks for the browser tasks that ended most recently, newest first, with the sites each reached (rules 637 and 638). The answer is a `browser_tasks`
   * or a `journal_result` event, and `unsupported` below minor 49.
   */
  readBrowserTasks(opId: string): Step {
    return this.#journalRead({ type: "browser_tasks_get", opId }, BROWSER_TASKS_MINOR);
  }

  /** Whether your Sylo keeps the person's own activity log on this connection: it is open, and its `welcome` said minor 59 or more (rule 686). */
  get takesActivity(): boolean {
    return this.#phase === "open" && this.#minor >= ACTIVITY_MINOR;
  }

  /**
   * Sends one event of the audit trail (rule 654), a full device's metadata of what was done to a login or a card; the server keeps it in the
   * person's Activity log and, for a traced account, in the owner's traces. Nothing from a companion or below minor 58, and no answer.
   */
  sendAudit(event: AuditEvent): Step {
    const frame = { type: "audit_event", event } as const;
    // Never from a companion, never below the minor that carries it, and never answered: an event that can't go is dropped, as the vault's is.
    if (this.#phase === "open" && !this.#isCompanion && this.#minor >= AUDIT_MINOR && clientFrameSchema.safeParse(frame).success) {
      this.#frames.push(encodeClientFrame(frame));
    }
    return this.#step();
  }

  /**
   * Asks for a page of the person's own activity log, newest first, from the event before the one numbered `before` or from the newest (rule 682). The
   * answer is an `activity_page` or a `journal_result` event, and `unsupported` below minor 59.
   */
  readActivity(opId: string, before?: number, limit?: number): Step {
    return this.#journalRead(
      { type: "activity_list", opId, ...(before === undefined ? {} : { before }), ...(limit === undefined ? {} : { limit }) },
      ACTIVITY_MINOR,
    );
  }

  /** Whether your Sylo shows what it learned about working with the person on this connection: a full device's, open, with a `welcome` of minor 82 or more (rule 817). */
  get takesKnowHow(): boolean {
    return this.#phase === "open" && !this.#isCompanion && this.#minor >= KNOW_HOW_MINOR;
  }

  /** Asks what your Sylo has learned about working with the person (rule 817). The answer is a `know_how` event, or a `journal_result` that says it was not answered. */
  readKnowHow(opId: string): Step {
    return this.#journalRead({ type: "know_how_get", opId }, KNOW_HOW_MINOR);
  }

  /** Has one line forgotten, or all of them (rule 817). The answer is a `know_how` event with the lines left, or a `journal_result` that says it was not answered. */
  forgetKnowHow(opId: string, target: number | "all"): Step {
    return this.#journalRead({ type: "know_how_forget", opId, ...(target === "all" ? { all: true as const } : { id: target }) }, KNOW_HOW_MINOR);
  }

  /** Whether your Sylo keeps the person's details on this connection: it is open, and its `welcome` said minor 86 or more (rule 830). A companion's too. */
  get takesDetails(): boolean {
    return this.#phase === "open" && this.#minor >= DETAILS_MINOR;
  }

  /** Asks for the person's details (rule 830). The answer is a `details` event, or a `journal_result` that says it was not answered. */
  readDetails(opId: string): Step {
    return this.#journalRead({ type: "details_get", opId }, DETAILS_MINOR);
  }

  /**
   * Keeps, changes or takes away a detail, or makes one the primary of its type (rule 830). The answer is a `details` event with the list after, or a
   * `code`; or a `journal_result` that says it was not answered, in which case the change may or may not have been made: ask again with `readDetails`.
   */
  changeDetail(opId: string, change: DetailChange): Step {
    const frame: DetailOpFrame =
      change.op === "put"
        ? {
            type: "detail_op",
            opId,
            op: "put",
            ...(change.id === undefined ? {} : { id: change.id }),
            detail: {
              type: change.detail.type,
              value: change.detail.value,
              ...(change.detail.label === undefined ? {} : { label: change.detail.label }),
              ...(change.detail.expires === undefined ? {} : { expires: change.detail.expires }),
              ...(change.detail.country === undefined ? {} : { country: change.detail.country }),
              ...(change.detail.for === undefined ? {} : { for: change.detail.for }),
            },
            ...(change.primary === true ? { primary: true as const } : {}),
          }
        : { type: "detail_op", opId, op: change.op, id: change.id };
    return this.#journalRead(frame, change.op === "put" && change.detail.for !== undefined ? PEOPLE_MINOR : DETAILS_MINOR);
  }

  /** Whether your Sylo keeps the people the person books for on this connection: it is open, and its `welcome` said minor 186 or more (rule 1017). */
  get takesPeople(): boolean {
    return this.#phase === "open" && this.#minor >= PEOPLE_MINOR;
  }

  /**
   * Keeps or changes someone they book for, or takes them away with every detail kept for them (rule 1017). The answer is a `details` event with the list
   * and the people after, or a `code`; or a `journal_result` that says it was not answered, in which case ask again with `readDetails`.
   */
  changePerson(opId: string, change: PersonChange): Step {
    const frame: DetailOpFrame =
      change.op === "person"
        ? {
            type: "detail_op",
            opId,
            op: "person",
            ...(change.id === undefined ? {} : { id: change.id }),
            person: {
              name: change.person.name,
              ...(change.person.relation === undefined ? {} : { relation: change.person.relation }),
              ...(change.person.page === undefined ? {} : { page: change.person.page }),
            },
          }
        : { type: "detail_op", opId, op: "person_remove", id: change.id };
    return this.#journalRead(frame, PEOPLE_MINOR);
  }

  /** Whether your Sylo keeps the devices' own diagnostic log on this connection: it is open, and its `welcome` said minor 81 or more (rule 814). */
  get takesClientLog(): boolean {
    return this.#phase === "open" && this.#minor >= CLIENT_LOG_MINOR;
  }

  /**
   * Sends entries of this device's own diagnostic log, oldest first, at most 25 (rule 810): any device's, a companion's too, never answered.
   * Nothing goes when the connection isn't open at minor 81 or the batch isn't one the protocol carries: a caller that keeps what it hasn't sent
   * checks `takesClientLog` and each entry against `clientLogEntrySchema` first.
   */
  sendClientLog(app: ClientLogApp, entries: readonly ClientLogEntry[]): Step {
    const frame: ClientFrame = { type: "client_log", app, entries: [...entries] };
    if (this.takesClientLog && entries.length > 0 && entries.length <= MAX_CLIENT_LOG_BATCH && clientFrameSchema.safeParse(frame).success) {
      this.#frames.push(encodeClientFrame(frame));
    }
    return this.#step();
  }

  /**
   * Asks for a page of the devices' own diagnostic log, newest first, from the entry before the one numbered `before` or from the newest, none
   * kept before `since` (rule 812). The answer is a `client_log_page` or a `journal_result` event, and `unsupported` below minor 81.
   */
  readClientLog(opId: string, options: { readonly before?: number; readonly since?: number; readonly limit?: number } = {}): Step {
    const { before, since, limit } = options;
    return this.#journalRead(
      {
        type: "client_log_list",
        opId,
        ...(before === undefined ? {} : { before }),
        ...(since === undefined ? {} : { since }),
        ...(limit === undefined ? {} : { limit }),
      },
      CLIENT_LOG_MINOR,
    );
  }

  /** Whether your Sylo sends task stills on this connection: it is open, and its `welcome` said minor 90 or more (rule 868). */
  get takesThumbs(): boolean {
    return this.#phase === "open" && this.#minor >= THUMB_MINOR;
  }

  /**
   * Says whether this device is looking at a screen that shows task stills: the Computers tab, the task list or a task's detail, with the app in
   * front (rule 868). Call it as that changes. It is kept for the connection: sent when this changes and again after each `welcome`, so a
   * connection that came back is asked for them as the one before was. Nothing goes below minor 90, and every `thumb` that comes is an event.
   */
  watchThumbs(on: boolean): Step {
    const changed = this.#thumbsOn !== on;
    this.#thumbsOn = on;
    if (changed && this.takesThumbs) {
      this.#frames.push(encodeClientFrame({ type: "thumbs", on }));
    }
    return this.#step();
  }

  /** Whether your Sylo counts this connection as hidden when it is told so: it is open, and its `welcome` said minor 189 or more (rule 1018). */
  get takesVisibility(): boolean {
    return this.#phase === "open" && this.#minor >= VISIBILITY_MINOR;
  }

  /**
   * Says whether this device's app is out of sight (rule 1018): the app in the background with its connection kept for a short trip, a live browser view
   * on it. Your Sylo then counts the connection as nobody looking, so it asks for a notification, a payment or a Vault request as it would with the
   * connection closed. It is kept for the connection: sent when it changes and again after each `welcome` (a connection starts visible), and nothing
   * goes below minor 189.
   */
  setHidden(hidden: boolean): Step {
    const changed = this.#hidden !== hidden;
    this.#hidden = hidden;
    if (changed && this.takesVisibility) {
      this.#frames.push(encodeClientFrame({ type: "visibility", hidden }));
    }
    return this.#step();
  }

  /** Whether your Sylo answers a page still on this connection: it is open, and its `welcome` said minor 95 or more (rule 890). */
  get takesStills(): boolean {
    return this.#phase === "open" && this.#minor >= STILL_MINOR;
  }

  /**
   * Asks for the best page still your Sylo holds for a browser task, at near full size when it took one at the task's end (rule 890). Answered by a `still`
   * or a `still_none` event, each naming the `runId`; nothing is sent below minor 95 (`takesStills`), where the answer is the small `thumb`s alone.
   */
  getStill(runId: string): Step {
    if (this.takesStills && ID_PATTERN.test(runId)) {
      this.#frames.push(encodeClientFrame({ type: "still_get", runId }));
    }
    return this.#step();
  }

  #still(frame: StillFrame): void {
    const sealed = decodeBase64url(frame.sealed);
    if (sealed !== undefined) {
      this.#events.push({ kind: "still", runId: frame.runId, at: frame.at, w: frame.w, h: frame.h, sealed });
    }
  }

  #stillNone(frame: StillNoneFrame): void {
    this.#events.push({ kind: "still_none", runId: frame.runId });
  }

  #thumb(frame: ThumbFrame): void {
    const sealed = decodeBase64url(frame.sealed);
    if (sealed !== undefined) {
      this.#events.push({ kind: "thumb", runId: frame.runId, at: frame.at, w: frame.w, h: frame.h, sealed });
    }
  }

  #journalRead(
    frame:
      | JournalListFrame
      | JournalDayFrame
      | JournalItemsGetFrame
      | JournalPeriodGetFrame
      | RunDetailGetFrame
      | BrowserTasksGetFrame
      | ActivityListFrame
      | ClientLogListFrame
      | KnowHowGetFrame
      | KnowHowForgetFrame
      | DetailsGetFrame
      | DetailOpFrame,
    minor = JOURNAL_MINOR,
  ): Step {
    const { opId } = frame;
    if (!REQUEST_ID.test(opId) || !clientFrameSchema.safeParse(frame).success) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#events.push({ kind: "journal_result", opId, outcome: "offline" });
      return this.#step();
    }
    if (this.#minor < minor) {
      this.#events.push({ kind: "journal_result", opId, outcome: "unsupported" });
      return this.#step();
    }
    this.#journalOps.add(opId);
    this.#frames.push(encodeClientFrame(frame));
    return this.#step();
  }

  // Your Sylo's `journal`, in the sync (rule 317): the latest is the journal's counts, in place of any read before.
  #journalFrame(frame: JournalFrame): void {
    this.#journal = frame;
    this.#events.push({ kind: "journal" });
  }

  // An answer to a read this connection didn't send, or already had answered, is dropped (rule 324).
  #journalAnswer(
    frame:
      | JournalPageFrame
      | JournalItemsFrame
      | JournalPeriodFrame
      | RunDetailFrame
      | BrowserTasksFrame
      | ActivityPageFrame
      | ClientLogPageFrame
      | KnowHowFrame
      | JournalResultFrame,
  ): void {
    if (!this.#journalOps.delete(frame.opId)) {
      return;
    }
    if (frame.type === "journal_page") {
      this.#events.push({ kind: "journal_page", opId: frame.opId, days: frame.days, more: frame.more });
    } else if (frame.type === "journal_items") {
      this.#events.push({ kind: "journal_items", opId: frame.opId, frame });
    } else if (frame.type === "journal_period") {
      this.#events.push({ kind: "journal_period", opId: frame.opId, frame });
    } else if (frame.type === "run_detail") {
      this.#events.push({ kind: "run_detail", opId: frame.opId, detail: frame });
    } else if (frame.type === "browser_tasks") {
      this.#events.push({ kind: "browser_tasks", opId: frame.opId, tasks: frame.tasks });
    } else if (frame.type === "activity_page") {
      this.#events.push({ kind: "activity_page", opId: frame.opId, events: frame.events, more: frame.more });
    } else if (frame.type === "client_log_page") {
      this.#events.push({ kind: "client_log_page", opId: frame.opId, entries: frame.entries, more: frame.more });
    } else if (frame.type === "know_how") {
      const { type: kind, ...answer } = frame;
      this.#events.push({ kind, ...answer });
    } else {
      this.#events.push({ kind: "journal_result", opId: frame.opId, outcome: "refused", code: frame.code });
    }
  }

  // The person's `details` (rule 830): the answer to an ask this connection sent, or, with no opId, the list after a change anyone made, which is always heard.
  #detailsAnswer(frame: DetailsFrame): void {
    if (frame.opId === undefined) {
      this.#events.push({
        kind: "details",
        details: frame.details,
        ...(frame.people === undefined ? {} : { people: frame.people }),
        ...(frame.receipt === undefined ? {} : { receipt: frame.receipt }),
      });
    } else if (this.#journalOps.delete(frame.opId)) {
      this.#events.push({
        kind: "details",
        opId: frame.opId,
        ...(frame.id === undefined ? {} : { id: frame.id }),
        details: frame.details,
        ...(frame.people === undefined ? {} : { people: frame.people }),
        ...(frame.code === undefined ? {} : { code: frame.code }),
      });
    }
  }

  // The counts read on a connection are no longer known to be the counts once it closes: the next connection's sync says them again.
  #dropJournal(): void {
    for (const opId of this.#journalOps) {
      this.#events.push({ kind: "journal_result", opId, outcome: "offline" });
    }
    this.#journalOps.clear();
    if (this.#journal !== undefined) {
      this.#journal = undefined;
      this.#events.push({ kind: "journal" });
    }
  }

  /** Whether your Sylo writes documents on this connection: it is open, and its `welcome` said minor 33 or more (rule 433). */
  get takesArtifacts(): boolean {
    return this.#phase === "open" && this.#minor >= ARTIFACTS_MINOR;
  }

  /** Asks for the library, 30 documents at a time (rule 434), newest change first, from the page after `cursor` (rule 434). The answer is an `artifacts_page` event. */
  listArtifacts(requestId: string, cursor?: string): Step {
    return this.#artifactSend({ type: "artifacts_list", requestId, ...(cursor === undefined ? {} : { cursor }) });
  }

  /** Asks for a document's body (rule 436), with `have` the version already held. The answer is an `artifact_body` event. */
  readArtifact(requestId: string, id: string, have?: number): Step {
    return this.#artifactSend({ type: "artifact_get", requestId, id, ...(have === undefined ? {} : { have }) });
  }

  /** Deletes a document for good (rule 439). The answer is an `artifact_result` event, then `artifact_gone` for every connection. */
  deleteArtifact(opId: string, id: string): Step {
    return this.#artifactSend({ type: "artifact_delete", opId, id });
  }

  /** Keeps a document, or lets it be released with the rest (rule 440). The answer is an `artifact_result` event, then `artifact` for every connection. */
  keepArtifact(opId: string, id: string, kept: boolean): Step {
    return this.#artifactSend({ type: "artifact_keep", opId, id, kept });
  }

  #artifactSend(frame: ArtifactsListFrame | ArtifactGetFrame | ArtifactDeleteFrame | ArtifactKeepFrame): Step {
    const named = "requestId" in frame ? frame.requestId : frame.opId;
    if (!REQUEST_ID.test(named) || !clientFrameSchema.safeParse(frame).success) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    const refuse = (outcome: "offline" | "unsupported"): void => {
      if (frame.type === "artifacts_list") {
        this.#events.push({ kind: "artifacts_page", requestId: named, outcome });
      } else if (frame.type === "artifact_get") {
        this.#events.push({ kind: "artifact_body", requestId: named, outcome });
      } else {
        this.#events.push({ kind: "artifact_result", opId: named, outcome });
      }
    };
    if (this.#phase !== "open") {
      refuse("offline");
      return this.#step();
    }
    if (this.#minor < ARTIFACTS_MINOR) {
      refuse("unsupported");
      return this.#step();
    }
    if ("requestId" in frame) {
      this.#artifactReads.set(frame.requestId, frame.type === "artifacts_list" ? "list" : "get");
    } else {
      this.#artifactOps.add(frame.opId);
    }
    this.#frames.push(encodeClientFrame(frame));
    return this.#step();
  }

  // An answer to a read or an op this connection didn't send, or already had answered, is dropped (rules 434 to 440).
  #artifactResult(frame: ArtifactResultFrame): void {
    if (!this.#artifactOps.delete(frame.opId)) {
      return;
    }
    this.#events.push({
      kind: "artifact_result",
      opId: frame.opId,
      outcome: frame.outcome,
      ...(frame.code === undefined ? {} : { code: frame.code }),
      ...(frame.artifact === undefined ? {} : { artifact: frame.artifact }),
    });
  }

  #artifactPage(frame: ArtifactsPageFrame): void {
    if (this.#artifactReads.get(frame.requestId) !== "list") {
      return;
    }
    this.#artifactReads.delete(frame.requestId);
    this.#events.push(
      frame.code === undefined
        ? {
            kind: "artifacts_page",
            requestId: frame.requestId,
            outcome: "answered",
            artifacts: frame.artifacts,
            ...(frame.next === undefined ? {} : { next: frame.next }),
          }
        : { kind: "artifacts_page", requestId: frame.requestId, outcome: "refused", code: frame.code },
    );
  }

  #artifactBody(frame: ArtifactBodyFrame): void {
    if (this.#artifactReads.get(frame.requestId) !== "get") {
      return;
    }
    this.#artifactReads.delete(frame.requestId);
    this.#events.push(
      frame.code === undefined
        ? { kind: "artifact_body", requestId: frame.requestId, outcome: "answered", body: frame }
        : { kind: "artifact_body", requestId: frame.requestId, outcome: "refused", code: frame.code },
    );
  }

  #dropArtifacts(): void {
    for (const [requestId, kind] of this.#artifactReads) {
      this.#events.push(kind === "list" ? { kind: "artifacts_page", requestId, outcome: "offline" } : { kind: "artifact_body", requestId, outcome: "offline" });
    }
    for (const opId of this.#artifactOps) {
      this.#events.push({ kind: "artifact_result", opId, outcome: "offline" });
    }
    this.#artifactReads.clear();
    this.#artifactOps.clear();
  }

  /** Whether your Sylo keeps the person's sticker book on this connection: it is open, and its `welcome` said minor 19 or more (rule 248). */
  get takesStickers(): boolean {
    return this.#phase === "open" && this.#minor >= STICKERS_MINOR;
  }

  /**
   * The person's sticker book as their Sylo last said it on this connection (rule 242): what they earned, in the order earned, the ids it
   * offers, and whether they met the book. Undefined until a `stickers` comes, and while the book can't be read (rule 247); read again
   * after each `stickers` event. A client shows an earned id its catalog doesn't know as a sticker all the same, never drops it.
   */
  get stickers(): StickersFrame | undefined {
    return this.#stickers;
  }

  /**
   * Says the stickers `ids` were celebrated on this device, and with `introduced` that the person met the book (rule 243), naming the op
   * `opId`: sent at once on a connection that takes it. Done once however often it is sent, so the caller may send it again, under the
   * same id, when its answer says `offline`, `no_keys` or `busy`. Its answer comes as a `sticker_result` event.
   */
  markStickersSeen(opId: string, ids: readonly string[], introduced?: true): Step {
    if (ids.length < 1 || ids.length > MAX_STICKERS_SEEN || new Set(ids).size !== ids.length || !ids.every(isStickerId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    return this.#stickerOp({ type: "stickers_seen", opId, ids: [...ids], ...(introduced === true ? { introduced } : {}) });
  }

  /**
   * Claims the sticker `id`, one only a device witnesses (rule 244), naming the op `opId`: sent at once on a connection that takes it.
   * Awarded once however often it is sent. Its answer comes as a `sticker_result` event; `not_claimable` for an id no device may claim.
   */
  claimSticker(opId: string, id: string): Step {
    if (!isStickerId(id)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    return this.#stickerOp({ type: "sticker_claim", opId, id });
  }

  #stickerOp(frame: StickersSeenFrame | StickerClaimFrame): Step {
    const { opId } = frame;
    if (!REQUEST_ID.test(opId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#events.push({ kind: "sticker_result", opId, outcome: "offline" });
      return this.#step();
    }
    if (this.#minor < STICKERS_MINOR) {
      this.#events.push({ kind: "sticker_result", opId, outcome: "unsupported" });
      return this.#step();
    }
    this.#stickerOps.add(opId);
    this.#frames.push(encodeClientFrame(frame));
    return this.#step();
  }

  // Your Sylo's `stickers`, in the sync or after a change (rule 242): the latest is the book, in place of any read before.
  #stickersFrame(frame: StickersFrame): void {
    this.#stickers = frame;
    this.#events.push({ kind: "stickers" });
  }

  // One this connection didn't send, or already answered, is dropped (rule 245).
  #stickerResult(frame: StickerResultFrame): void {
    if (this.#stickerOps.delete(frame.opId)) {
      this.#events.push({ kind: "sticker_result", opId: frame.opId, outcome: frame.outcome, ...(frame.code === undefined ? {} : { code: frame.code }) });
    }
  }

  #dropStickers(): void {
    for (const opId of this.#stickerOps) {
      this.#events.push({ kind: "sticker_result", opId, outcome: "offline" });
    }
    this.#stickerOps.clear();
    if (this.#stickers !== undefined) {
      this.#stickers = undefined;
      this.#events.push({ kind: "stickers" });
    }
  }

  /** Whether your Sylo keeps the person's to-dos on this connection: it is open, and its `welcome` said minor 27 or more (rule 356). */
  get takesTodos(): boolean {
    return this.#phase === "open" && this.#minor >= TODOS_MINOR;
  }

  /**
   * The person's to-do list as their Sylo last said it on this connection (rule 350): the items, the To Do section's order and the starters
   * this server offers. Undefined until a `todos` comes, and while the list can't be read (rule 357); read again after each `todos` event. A
   * client draws a starter its catalog doesn't know as nothing, never as an empty row, and shows the list unavailable, never empty, when none came.
   */
  get todos(): TodosFrame | undefined {
    return this.#todos;
  }

  /**
   * Ticks the to-do `id` done or not (rule 352), naming the op `opId`: `via` says whether the person's hand did it or the message a button
   * sent. Sent at once on a connection that takes it. A set, not a toggle, so the caller may send it again, under the same id, when its answer
   * says `offline`, `no_keys` or `busy`. Its answer comes as a `todo_result` event.
   */
  setTodo(opId: string, id: string, done: boolean, via: "hand" | "chat"): Step {
    if (!TODO_ID.test(id)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    return this.#todoOp({ type: "todo_op", opId, op: "set", id, done, via });
  }

  /**
   * Puts the To Do section in the order `keys` name, whole (rule 351): at most 400 distinct keys, `t:` and a to-do's id or `r:` and a routine's.
   * The last write wins, and the server drops a key it doesn't know. Its answer comes as a `todo_result` event.
   */
  orderTodos(opId: string, keys: readonly string[]): Step {
    if (keys.length > MAX_TODO_ORDER || new Set(keys).size !== keys.length || !keys.every((key) => TODO_ORDER_KEY.test(key))) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    return this.#todoOp({ type: "todo_op", opId, op: "order", keys: [...keys] });
  }

  /**
   * Gives the to-do `id` the person's own name `name`, or takes it back when `name` is undefined (rules 611 to 614), naming the op `opId`. A name is
   * trimmed first and must hold something, at most 120 characters and no control character (`cleanTodoName`), or nothing is sent and `not_sent` says
   * `malformed`. Needs a connection of minor 46: below it the answer is `unsupported` and nothing is sent. Its answer comes as a `todo_result` event.
   * A set, so the caller may send it again, under the same id, when its answer says `offline`, `no_keys` or `busy`.
   */
  renameTodo(opId: string, id: string, name: string | undefined): Step {
    const clean = name === undefined ? undefined : cleanTodoName(name);
    if (!TODO_ID.test(id) || (name !== undefined && (clean === undefined || clean === ""))) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    return this.#todoOp({ type: "todo_op", opId, op: "rename", id, ...(clean === undefined ? {} : { name: clean }) });
  }

  /** Whether your Sylo keeps the person's own names for to-dos on this connection (rule 613): it is open, and its `welcome` said minor 46 or more. */
  get takesTodoNames(): boolean {
    return this.#phase === "open" && this.#minor >= TODO_NAME_MINOR;
  }

  /** Whether the task card's Undo and Try again are silent ops on this connection (capability `task_card_ops`): open, and the `welcome` settled the name. */
  get takesTaskCardOps(): boolean {
    return this.#phase === "open" && speaks(this.speech, "task_card_ops");
  }

  /**
   * Takes the to-do `id` off the list (capability `task_card_ops`), naming the op `opId`: Undo on "Added to To Do". No message is sent. Where the connection
   * does not speak the capability the answer is `unsupported` and nothing is sent. Its answer comes as a `todo_result` event; a set, so it may be sent again.
   */
  removeTodo(opId: string, id: string): Step {
    if (!TODO_ID.test(id)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    return this.#todoOp({ type: "todo_op", opId, op: "remove", id });
  }

  /**
   * Starts the run `runId` that failed or was stopped again, as a new task (capability `task_card_ops`): Try again on the task card. No message is sent and
   * there is no answer: the new task arrives as a run, and a run that cannot be started again changes nothing. Not sent where the connection does not speak
   * the capability, nor kept for the next one.
   */
  retryRun(runId: string): Step {
    if (this.takesTaskCardOps && ID_PATTERN.test(runId)) {
      this.#frames.push(encodeClientFrame({ type: "run_retry", runId }));
    }
    return this.#step();
  }

  #todoOp(frame: TodoOpFrame): Step {
    const { opId } = frame;
    if (!REQUEST_ID.test(opId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#phase !== "open") {
      this.#events.push({ kind: "todo_result", opId, outcome: "offline" });
      return this.#step();
    }
    if (frame.op === "remove" && !speaks(this.speech, "task_card_ops")) {
      this.#events.push({ kind: "todo_result", opId, outcome: "unsupported" });
      return this.#step();
    }
    if (this.#minor < (frame.op === "rename" ? TODO_NAME_MINOR : TODOS_MINOR)) {
      this.#events.push({ kind: "todo_result", opId, outcome: "unsupported" });
      return this.#step();
    }
    this.#todoOps.add(opId);
    this.#frames.push(encodeClientFrame(frame));
    return this.#step();
  }

  // Your Sylo's `todos`, in the sync or after a change (rule 350): the latest is the list, in place of any read before.
  #todosFrame(frame: TodosFrame): void {
    this.#todos = frame;
    this.#events.push({ kind: "todos" });
  }

  // One this connection didn't send, or already answered, is dropped (rule 353).
  #todoResult(frame: TodoResultFrame): void {
    if (this.#todoOps.delete(frame.opId)) {
      this.#events.push({ kind: "todo_result", opId: frame.opId, outcome: frame.outcome, ...(frame.code === undefined ? {} : { code: frame.code }) });
    }
  }

  // The reminders read on a connection are no longer known to be the reminders once it closes: the next connection's sync says them again.
  #dropReminders(): void {
    if (this.#reminders !== undefined) {
      this.#reminders = undefined;
      this.#events.push({ kind: "reminders" });
    }
  }

  // The list read on a connection is no longer known to be the list once it closes: the next connection's sync says it again.
  #dropTodos(): void {
    for (const opId of this.#todoOps) {
      this.#events.push({ kind: "todo_result", opId, outcome: "offline" });
    }
    this.#todoOps.clear();
    if (this.#todos !== undefined) {
      this.#todos = undefined;
      this.#events.push({ kind: "todos" });
    }
  }

  /** Whether your Sylo keeps reminders on this connection (rule 878): it is open, and its `welcome` said minor 89 or more. */
  get takesReminders(): boolean {
    return this.#phase === "open" && this.#minor >= REMINDERS_MINOR;
  }

  /** The person's active reminders as their Sylo last said them on this connection (rule 878), soonest first; undefined until a `reminders` comes. */
  get reminders(): RemindersFrame | undefined {
    return this.#reminders;
  }

  /**
   * Cancels the reminder `id` (rule 879). Sent at once on a connection that takes it; a set, so sending it again changes nothing. Its answer is the
   * next `reminders` event, which no longer lists it. Below minor 89, or while not open, nothing is sent.
   */
  cancelReminder(id: string): Step {
    if (!REMINDER_ID.test(id)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (!this.takesReminders) {
      return this.#step();
    }
    this.#frames.push(encodeClientFrame({ type: "reminder_cancel", id }));
    return this.#step();
  }

  /** Whether your Sylo takes notes on this connection: it is open, and its `welcome` said minor 7 or more (rules 137 to 153). */
  get takesNotes(): boolean {
    return this.#phase === "open" && this.#minor >= NOTES_MINOR;
  }

  /** The person's notes as a screen renders them: read again after each `notes` event. */
  get notes(): NotesView {
    return {
      status: this.#notesStatus(),
      store: this.#held.store,
      notes: this.#held.notes,
      more: this.#held.more,
      loadingMore: this.#moreRequest !== undefined,
      count: this.#held.count,
      ops: new Map([...this.#noteOps].map(([opId, op]) => [opId, { frame: op.frame, waiting: op.waiting }])),
    };
  }

  #notesStatus(): NotesStatus {
    if (!this.#notesWanted) {
      return "idle";
    }
    if (this.#phase !== "open") {
      return "offline";
    }
    if (this.#minor < NOTES_MINOR) {
      return "unavailable";
    }
    if (this.#notesLocked || (this.#isSyncHeld && !this.#notesHeard)) {
      return "locked";
    }
    if (this.#notesBusy) {
      return "busy";
    }
    if (!this.#held.listed) {
      return "loading";
    }
    return this.#notesStale || !this.#notesHeard || this.#listRequest !== undefined ? "stale" : "ready";
  }

  /**
   * A screen shows the person's notes (rule 140): the newest page is asked for now on a connection that takes notes, and again whenever your
   * Sylo says the notes held are stale or of another store, for as long as the screen wants them. Called again, it lists again.
   */
  listNotes(): Step {
    this.#notesWanted = true;
    this.#notesBusy = false;
    if (this.takesNotes && this.#listRequest === undefined) {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
      this.#askList();
    }
    this.#events.push({ kind: "notes" });
    return this.#step();
  }

  /** Asks for the page below the notes held, when older ones are left and no page is on its way. */
  moreNotes(): Step {
    const before = this.#held.lowest;
    const store = this.#held.store;
    const idle = this.#moreRequest === undefined && this.#listRequest === undefined;
    if (this.takesNotes && this.#held.listed && this.#held.more && idle && before !== undefined && store !== undefined) {
      this.#moreRequest = { id: this.#newId(), before };
      this.#frames.push(encodeClientFrame({ type: "notes_list", requestId: this.#moreRequest.id, before, store }));
      this.#events.push({ kind: "notes" });
    }
    return this.#step();
  }

  /** No screen shows the notes any more: the ones held are let go, and none are listed until a screen asks again. Ops on their way stay. */
  forgetNotes(): Step {
    this.#notesWanted = false;
    this.#notesStale = false;
    this.#listRequest = undefined;
    this.#moreRequest = undefined;
    this.#held.clear();
    this.#events.push({ kind: "notes" });
    return this.#step();
  }

  /**
   * Keeps `text` as a note of the person's, with `topic` when given (rule 144), as the op `opId`, an id the caller makes at random: sent now
   * on a connection that takes notes, and kept and sent again until your Sylo answers. With none open it isn't sent or kept: `offline`.
   *
   * `about` names who or what it is about, 1 to 3 subjects, the main one first (rule 182). Your Sylo keeps a subject it already holds as
   * it holds it, so the note's `note` event, not `about`, says how each is spelled. On a connection below the minor that added subjects
   * the note goes without them (rule 184): `takesSubjects` says which. `sensitive` marks the new fact sensitive (rule 371), on a connection
   * that `takesSources` and not below: there the op goes without the mark.
   */
  addNote(opId: string, text: string, topic?: string, options: OpOptions = {}, about?: readonly NoteSubject[], sensitive?: true): Step {
    const problem = noteTextProblem(text) ?? (topic === undefined ? undefined : noteTopicProblem(topic));
    const frame: NoteOpFrame = {
      type: "note_add",
      opId,
      text,
      ...(topic === undefined ? {} : { topic }),
      ...subjectsOf(about),
      ...(sensitive === undefined ? {} : { sensitive }),
    };
    return this.#noteOp(opId, problem, undefined, frame, options);
  }

  /**
   * Whether your Sylo takes subjects on this connection: it is open, and its `welcome` said the minor that added them (rules 179 to 185).
   * Elsewhere an op goes without them, and an edit of subjects alone isn't sent.
   */
  get takesSubjects(): boolean {
    return this.takesNotes && this.#minor >= NOTE_SUBJECTS_MINOR;
  }

  /** Whether your Sylo files an import on this connection (`labelNotes`): it takes notes, at the minor that added filing. */
  get takesLabels(): boolean {
    return this.takesNotes && this.#minor >= LABELS_MINOR;
  }

  /**
   * Corrects note `note`, whose copy the person corrected was at `version` (rule 144): new words, a new topic, or both; an empty topic takes
   * the topic away. Your Sylo refuses it with `changed` when the note changed meanwhile, after sending the note as it is.
   *
   * `store` is the marker the caller read the note under: `notes.store` when it read the list, or the `note` event's. An id means a note
   * only in its store (rule 138), and what a screen shows can be older than what this session holds: when the marker is no longer the one
   * held, the op isn't sent, and is told as refused with `stale`. The same holds for `removeNotes` and `restoreNote`.
   *
   * A correction back to words the device holds only for a while, as when it takes back your Sylo's change, names in `options` the time
   * it lets go of them: the session gives the op up then (rule 174).
   *
   * `about` replaces the note's subjects whole, and an empty one takes them all away; left out, they stay as they are (rule 182). On a
   * connection below the minor that added subjects it goes without them, and a change of subjects alone is not sent: `malformed`.
   * `sensitive` marks the fact sensitive or takes the mark away (rule 371); below the minor that added it the op goes without it, and a
   * change of the mark alone is not sent. `importance` sets how much the fact matters, 0 to 100, and from then on it is the person's (rule 382);
   * `faded` archives the fact out of lists and retrieval or brings it back: both go as `sensitive` does.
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
    options: OpOptions = {},
  ): Step {
    const { text, topic, about, sensitive, importance, faded } = change;
    const words = text === undefined ? undefined : noteTextProblem(text);
    const label = topic === undefined || topic === "" ? undefined : noteTopicProblem(topic);
    const nothing = [text, topic, about, sensitive, importance, faded].every((member) => member === undefined) ? "malformed" : undefined;
    const frame: NoteOpFrame = {
      type: "note_edit",
      opId,
      store,
      note,
      version,
      ...(text === undefined ? {} : { text }),
      ...(topic === undefined ? {} : { topic }),
      ...(about === undefined ? {} : { about: about.map(({ name, kind }) => ({ name, kind })) }),
      ...(sensitive === undefined ? {} : { sensitive }),
      ...(importance === undefined ? {} : { importance }),
      ...(faded === undefined ? {} : { faded }),
    };
    return this.#noteOp(opId, words ?? label ?? nothing, store, frame, options);
  }

  /**
   * Removes notes (rules 144 and 145): those named, each at the version the person saw, which can be put back for ten minutes; or for good,
   * every note of an import, or every note up to an id. Your Sylo refuses the first with `changed`, removing none, when one of them changed
   * meanwhile, after sending it as it is. A screen asks the person before a removal for good: the op itself asks nothing.
   */
  removeNotes(opId: string, store: string, target: NotesTarget, options: OpOptions = {}): Step {
    const named = "notes" in target ? { notes: target.notes.map(({ note, version }) => ({ note, version })) } : target;
    return this.#noteOp(opId, undefined, store, { type: "notes_remove", opId, store, ...named }, options);
  }

  /**
   * Puts back note `note`, removed by its id less than ten minutes ago, with the words this device still holds (rule 144). `store` is the
   * marker the caller saw the note removed under: the words go back under that store's id or not at all. `options` names the time the
   * caller lets go of those words, the end of the note's ten minutes: the session gives the op up then, and keeps them no longer (rule 174).
   * The subjects it held go back with them, `about`, where your Sylo takes subjects (rule 182), and its sensitive mark where it takes that
   * (rule 371).
   */
  restoreNote(
    opId: string,
    store: string,
    note: number,
    words: { readonly text: string; readonly topic?: string; readonly about?: readonly NoteSubject[]; readonly sensitive?: true },
    options: OpOptions = {},
  ): Step {
    const problem = noteTextProblem(words.text) ?? (words.topic === undefined ? undefined : noteTopicProblem(words.topic));
    const frame: NoteOpFrame = {
      type: "note_restore",
      opId,
      store,
      note,
      text: words.text,
      ...(words.topic === undefined ? {} : { topic: words.topic }),
      ...subjectsOf(words.about),
      ...(words.sensitive === undefined ? {} : { sensitive: words.sensitive }),
    };
    return this.#noteOp(opId, problem, store, frame, options);
  }

  /**
   * Brings in `lines` as notes of the import `batch`, from `from`, a fixed word such as `paste` (rule 146): one op of at most 50 lines and
   * 16000 code points. A longer import goes as one op for each of `importChunks(lines)`, each under an `opId` of its own and the one batch.
   */
  importNotes(opId: string, batch: string, from: string, lines: readonly string[], options: OpOptions & { readonly task?: ImportTask } = {}): Step {
    const { task, ...rest } = options;
    const problem = lines.map(noteTextProblem).find((each) => each !== undefined) ?? importTaskProblem(batch, lines, task);
    // Below the minor that added it the import goes as a plain one, which the device files itself (`takesImportTasks`).
    const asTask = task !== undefined && this.takesImportTasks ? { task: true as const, total: task.total } : {};
    return this.#noteOp(opId, problem, undefined, { type: "notes_import", opId, batch, from, lines: [...lines], ...asTask }, rest);
  }

  /**
   * Whether an import that is a task shows as one, and files itself, on this connection: it takes notes, at the minor that added them (rule 297).
   * Below it `importNotes` sends a plain import, and the device files it with `labelNotes`.
   */
  get takesImportTasks(): boolean {
    return this.takesNotes && this.#minor >= IMPORT_TASK_MINOR;
  }

  /**
   * Asks your Sylo to file the notes the import `batch` brought in that name no subject yet: one pass that says who or what each line is
   * about, answered once it has ended, with how many of the batch's notes are filed under how many subjects. `store` is the marker the import was answered
   * under. Only on a connection that `takesLabels`; on any other nothing is sent (`not_sent`), and the import stands as it came in.
   */
  labelNotes(opId: string, store: string, batch: string, options: OpOptions = {}): Step {
    return this.#noteOp(opId, undefined, store, { type: "notes_label", opId, store, batch }, options);
  }

  /**
   * The earliest time an op kept here is given up at its sender's asking (rule 174), or undefined with none. The session has no clock
   * of its own: whoever drives it calls `timePassed()` then, connected or not, so the op's words leave when they were said to.
   */
  get nextGiveUpAt(): number | undefined {
    let next: number | undefined;
    for (const op of this.#noteOps.values()) {
      if (op.giveUpAt !== undefined && (next === undefined || op.giveUpAt < next)) {
        next = op.giveUpAt;
      }
    }
    return next;
  }

  /** Time passed: every op whose give-up time has come is dropped and told (rule 174). Every other input looks too, as it ends. */
  timePassed(): Step {
    return this.#step();
  }

  /** Whether your Sylo takes the person's Mepedia pages on this connection: it is open, at the minor that added them (rules 186 to 195). */
  get takesPages(): boolean {
    return this.#pages.takes;
  }

  /** The person's pages as a screen renders them: read again after each `pages` event. No article is held here: `getPage` reads one. */
  get pages(): PagesView {
    return this.#pages.view(this.#isSyncHeld);
  }

  /**
   * A screen shows the person's pages (rule 188): the most recently changed are asked for now on a connection that takes pages, and again
   * whenever your Sylo says the pages held are stale or of another store, for as long as the screen wants them.
   */
  listPages(): Step {
    this.#pages.list();
    return this.#step();
  }

  /** Asks for the pages after the last one held, when more are left and nothing is on its way. */
  morePages(): Step {
    this.#pages.more();
    return this.#step();
  }

  /** No screen shows the pages any more: the ones held are let go, and none are listed until a screen asks again. Ops on their way stay. */
  forgetPages(): Step {
    this.#pages.forget();
    return this.#step();
  }

  /** Whether your Sylo takes the person's feed on this connection: it is open, at the minor that added it (rules 326 to 336). */
  get takesFeed(): boolean {
    return this.#feed.takes;
  }

  /** Whether your Sylo keeps the feed's order and pictures on this connection: moving a post and asking for a picture are taken (rules 481 to 485). */
  get takesFeedVisuals(): boolean {
    return this.#feed.takesVisuals;
  }

  /** Whether your Sylo takes a thumbs up or down on a post on this connection (rule 964). */
  get takesFeedRate(): boolean {
    return this.#feed.takesRate;
  }

  /** The person's feed as a screen renders it: read again after each `feed` event. */
  get feed(): FeedView {
    return this.#feed.view(this.#isSyncHeld);
  }

  /**
   * A screen shows the feed (rule 328): the newest posts are asked for now on a connection that takes it, and again whenever your Sylo says
   * the posts held are stale or of another store, for as long as the screen wants them.
   */
  listFeed(): Step {
    this.#feed.list();
    return this.#step();
  }

  /** Asks for the posts after the last one held, when more are left and nothing is on its way. */
  moreFeed(): Step {
    this.#feed.more();
    return this.#step();
  }

  /** No screen shows the feed any more: the posts held are let go, and none are listed until a screen asks again. Ops on their way stay. */
  forgetFeed(): Step {
    this.#feed.forget();
    return this.#step();
  }

  /** Asks for an update, as the app opens or the person pulls to refresh (rule 331). Answered by a `feed_result` event. */
  refreshFeed(opId: string, trigger: "open" | "pull"): Step {
    this.#feed.refresh(opId, trigger);
    return this.#step();
  }

  /** The person's own words for what their feed covers (rule 331). Answered by a `feed_result` event. */
  setFeedBrief(opId: string, text: string): Step {
    this.#feed.setBrief(opId, text);
    return this.#step();
  }

  /** The person deletes a post (rule 332). Answered by a `feed_result` event. */
  deleteFeedPost(opId: string, post: string): Step {
    this.#feed.remove(opId, post);
    return this.#step();
  }

  /** The person puts a deleted post back within its 30 days (rule 332). Answered by a `feed_result` event. */
  restoreFeedPost(opId: string, post: string): Step {
    this.#feed.restore(opId, post);
    return this.#step();
  }

  /** The person gives a post a thumbs up or down, or neither again (rule 964). Answered by a `feed_result` event; a thumbs down deletes the post. */
  rateFeedPost(opId: string, post: string, rating: "up" | "down" | "none"): Step {
    this.#feed.rate(opId, post, rating);
    return this.#step();
  }

  /** The person moves a post one place up or down, or to the top (rule 482). Answered by a `feed_result` event; sent once, as it is relative. */
  moveFeedPost(opId: string, post: string, how: "up" | "down" | "top"): Step {
    this.#feed.move(opId, post, how);
    return this.#step();
  }

  /**
   * Asks for the pictures the posts held name, at most eight ids at once (rule 484). Each is answered by a `feed_media` event, `unavailable`
   * at once when nothing could be asked (see `HeldFeed.media`).
   */
  requestFeedMedia(ids: readonly string[]): Step {
    this.#feed.media(ids);
    return this.#step();
  }

  /** Whether your Sylo keeps the person's Music on this connection: it is open and said `music`. */
  get takesMusic(): boolean {
    return this.#phase === "open" && speaks(this.speech, "music");
  }

  /** Sends one of the Music frames, once the connection takes them (`takesMusic`). The answer comes as a `music` event. */
  sendMusic(frame: MusicClientFrame): Step {
    if (this.takesMusic) {
      this.#frames.push(encodeClientFrame(frame));
    }
    return this.#step();
  }

  /** Whether your Sylo keeps the person's Files on this connection: it is open and its `welcome` said minor 72 or more (rule 767), a companion's too (rule 779). */
  get takesFiles(): boolean {
    return this.#files.takes;
  }

  /** Asks for a page of the person's Files, newest first, after `cursor` (rule 775). The answer is a `files_page` event. */
  listFiles(requestId: string, cursor?: string, folder?: string): Step {
    this.#files.list(requestId, cursor, folder);
    return this.#step();
  }

  /** Asks for one file's bytes (rule 777). The answer is a `file_body` event holding all of them, or a refusal. */
  readFile(requestId: string, id: string, pieces?: { readonly from: number; readonly count: number }): Step {
    this.#files.get(requestId, id, pieces);
    return this.#step();
  }

  /** Deletes a file for good (rule 778), once the person's Undo has passed. The answer is a `files_result` event, then `file_gone` for every connection. */
  deleteFile(opId: string, id: string): Step {
    this.#files.delete(opId, id);
    return this.#step();
  }

  /** Whether your Sylo keeps, clears and copies an app's files for this device: it takes Files, said `app_folders`, and this is a full device (change `app_folders`). */
  get takesAppFolders(): boolean {
    return this.#files.takesFolders;
  }

  /** Moves an app's own files into the person's Files (change `app_folders`). The answer is a `files_result` event. */
  keepAppFiles(opId: string, app: string): Step {
    this.#files.keepApp(opId, app);
    return this.#step();
  }

  /** Deletes an app's files and saved items, leaving it installed (change `app_folders`). The answer is a `files_result` event. */
  clearAppData(opId: string, app: string): Step {
    this.#files.clearApp(opId, app);
    return this.#step();
  }

  /** Saves a copy of one file of an app's folder as the person's (change `app_folders`). The answer is a `files_result` event. */
  copyFile(opId: string, id: string): Step {
    this.#files.copy(opId, id);
    return this.#step();
  }

  /** Whether your Sylo takes the Drive's folder frames on this connection: it takes Files and said `drive_folders`. */
  get takesDriveFolders(): boolean {
    return this.#files.takesDriveFolders;
  }

  /** Whether your Sylo takes the Trash frames on this connection: it takes Files and said `drive_trash`. */
  get takesDriveTrash(): boolean {
    return this.#files.takesDriveTrash;
  }

  /** Whether a move to Trash or a restore may name documents and pictures your Sylo made: it takes Trash and said `doc_trash`. */
  get takesDocTrash(): boolean {
    return this.#files.takesDocTrash;
  }

  /** Moves files and folders to Trash (capability `drive_trash`), and documents and pictures with `docs` (capability `doc_trash`). The answer is a `files_result` event. */
  trashItems(opId: string, items: readonly string[], docs?: readonly string[]): Step {
    this.#files.trashItems(opId, items, docs);
    return this.#step();
  }

  /** Restores trash roots (capability `drive_trash`), documents and pictures with `docs` (capability `doc_trash`). The answer is a `files_result` event with the name used when one item. */
  restoreItems(opId: string, items: readonly string[], docs?: readonly string[]): Step {
    this.#files.restoreItems(opId, items, docs);
    return this.#step();
  }

  /** Deletes every trash root for good, Locked's with `locked` (capability `drive_trash`). The answer is a `files_result` event. */
  emptyTrash(opId: string, locked?: true): Step {
    this.#files.emptyTrash(opId, locked);
    return this.#step();
  }

  /** Whether your Sylo takes files past 10 MiB from this device, paced by `file_put_ack`, and a read by piece: it takes Files and said `drive_big_files`. */
  get takesBigFiles(): boolean {
    return this.#files.takesBigFiles;
  }

  /** Whether your Sylo takes an upload from this device: it takes Files and said `drive_folders`. */
  get takesDriveUpload(): boolean {
    return this.#files.takesDriveUpload;
  }

  /** Makes a folder in `parent` (the top when left out). The answer is a `files_result` event with the folder's `id` and `name`. */
  makeFolder(opId: string, name: string, parent?: string): Step {
    this.#files.makeFolder(opId, name, parent);
    return this.#step();
  }

  /** Moves files and folders into `to` (the top when left out), all or nothing. The answer is a `files_result` event. */
  moveItems(opId: string, items: readonly string[], to?: string, lock?: Parameters<HeldFiles["moveItems"]>[3]): Step {
    this.#files.moveItems(opId, items, to, lock);
    return this.#step();
  }

  /** Renames a file or a folder; the `files_result` says the name used. */
  renameItem(opId: string, id: string, name: string): Step {
    this.#files.renameItem(opId, id, name);
    return this.#step();
  }

  /** Deletes files and folders (a folder with all under it), a full device's alone. The answer is a `files_result` event. */
  deleteItems(opId: string, items: readonly string[]): Step {
    this.#files.deleteItems(opId, items);
    return this.#step();
  }

  /** The activation key object (base64url) of the Durable Object this connection is with, as its `welcome` or last `rekey` said; undefined before one. */
  get activationKey(): string | undefined {
    return this.#activationKey;
  }

  /** Whether this device may use Locked on this connection: a full device, Files kept and `drive_locked` said. */
  get takesLocked(): boolean {
    return this.#locked.takes;
  }

  /** Whether the password's frames are taken too (`drive_locked`). */
  get takesLockedPassword(): boolean {
    return this.#locked.takesPassword;
  }

  /** Whether Locked's writes can go: a full device's connection, or a browser's with its key page attached as a relay. */
  get takesLockedWrites(): boolean {
    return this.#locked.takesWrites;
  }

  /**
   * Attaches (or, with none, detaches) the road a browser's Locked writes take: `send` hands one client frame, as wire text, to the key page, which sends it on the connection that proved
   * its device. Only a companion uses it; nothing goes on this connection's own socket for those frames.
   */
  attachLockedRelay(send: ((wire: string) => void) | undefined): void {
    this.#lockedRelay = send;
  }

  /** A frame the key page's connection heard, handed back: only a `files_result` is taken (the answer of a relayed op), and any other is dropped here as well. */
  relayed(wire: string): Step {
    const decoded = decodeServerFrame(wire);
    if (decoded.ok && decoded.frame.type === "files_result") {
      this.#take(decoded.frame);
    }
    return this.#step();
  }

  /** The key page could not take a relayed frame (it is locked, or gone): its op is told refused with `code`. */
  relayRefused(opId: string, code: string): Step {
    this.#files.relayRefused(opId, code);
    return this.#step();
  }

  /** Asks for the lock's record and a page of locked items. The answer is a `locked_page` event. */
  lockedList(requestId: string, after?: string): Step {
    this.#locked.list(requestId, after);
    return this.#step();
  }

  /** The lock's public part, made by the device's core. One `files_result` event answers. */
  lockSetUp(opId: string, lock: string, kid: string, lp: string): Step {
    this.#locked.setUp(opId, lock, kid, lp);
    return this.#step();
  }

  /** Deletes Locked and everything in it. One `files_result` event answers. */
  lockDelete(opId: string): Step {
    this.#locked.deleteAll(opId);
    return this.#step();
  }

  /** A rename or a place inside Locked: the item's inner record sealed again. One `files_result` event answers. */
  lockedUpdate(opId: string, id: string, sealed: string): Step {
    this.#locked.update(opId, id, sealed);
    return this.#step();
  }

  /** A folder inside Locked. One `files_result` event answers with its id. */
  lockedMake(opId: string, made: Parameters<HeldLocked["makeFolder"]>[1]): Step {
    this.#locked.makeFolder(opId, made);
    return this.#step();
  }

  /** The person's answer to a `lock_open_request`: the statement their check signed and the keys it releases, or a refusal. */
  lockOpen(request: string, statement: string, releases: readonly { item: string; sealed: string }[]): Step {
    this.#locked.open(request, statement, releases);
    return this.#step();
  }

  lockOpenDeclined(request: string): Step {
    this.#locked.decline(request);
    return this.#step();
  }

  /** A password try (capability `drive_locked`). The answer is a `lock_pw_result` event. */
  lockPasswordOpen(requestId: string, generation: number, request: string): Step {
    this.#locked.passwordOpen(requestId, generation, request);
    return this.#step();
  }

  lockPasswordState(requestId: string): Step {
    this.#locked.passwordState(requestId);
    return this.#step();
  }

  lockPasswordSet(requestId: string, generation: number, statement: string, request: string): Step {
    this.#locked.passwordSet(requestId, generation, statement, request);
    return this.#step();
  }

  lockPasswordKeep(opId: string, record: { generation: number; salt: string; wrap: string }): Step {
    this.#locked.passwordKeep(opId, record);
    return this.#step();
  }

  lockPasswordRemove(opId: string, generation: number, statement: string): Step {
    this.#locked.passwordRemove(opId, generation, statement);
    return this.#step();
  }

  /** The asker of a Locked read gave up: a later answer is dropped. */
  abandonLocked(requestId: string): void {
    this.#locked.abandon(requestId);
  }

  /** Sends one part of a file to add (capability `drive_folders`), part 1 carrying `first`. One `files_result` event answers the whole file. */
  putFile(
    opId: string,
    part: number,
    parts: number,
    data: string,
    first?: Parameters<HeldFiles["putFile"]>[4],
    last?: Parameters<HeldFiles["putFile"]>[5],
  ): Step {
    this.#files.putFile(opId, part, parts, data, first, last);
    return this.#step();
  }

  /** Asks for the person's storage (rule 780). The answer is a `usage` event. */
  askUsage(requestId: string): Step {
    this.#files.usage(requestId);
    return this.#step();
  }

  /** The asker of a Files read or delete gave up: what came of it so far is let go, and a later answer is dropped (see `HeldFiles.abandon`). */
  abandonFiles(requestId: string): void {
    this.#files.abandon(requestId);
  }

  /** Whether your Sylo takes attachments on this connection: it is open, at the minor that added them (rules 546 to 575). */
  get takesAttachments(): boolean {
    return this.#attachments.takes;
  }

  /** Sends one part of an attachment (rule 549). Answered by an `attach_result` event; each part waits for the one before it. */
  putAttachment(part: AttachPart): Step {
    this.#attachments.put(part);
    return this.#step();
  }

  /** Asks for pictures or words the messages name, at most eight ids at once (rule 556). Each is answered by an `attach_body` event. */
  requestAttachments(ids: readonly string[], view: AttachView): Step {
    this.#attachments.get(ids, view);
    return this.#step();
  }

  /** Whether your Sylo takes the person's ideas on this connection: it is open, at the minor that added them (rules 493 to 503). */
  get takesIdeas(): boolean {
    return this.#ideas.takes;
  }

  /** The person's ideas as a screen renders them: read again after each `ideas` event. */
  get ideas(): IdeasView {
    return this.#ideas.view();
  }

  /** A screen shows the ideas: they are asked for now on a connection that takes them, which also lets a round begin (rules 493 to 503). */
  listIdeas(): Step {
    this.#ideas.list();
    return this.#step();
  }

  /** No screen shows the ideas any more: the list held is let go. Ops on their way stay. */
  forgetIdeas(): Step {
    this.#ideas.forget();
    return this.#step();
  }

  /** The person takes an idea up in the conversation, turns it down, or brings either back (rules 493 to 503). Answered by an `idea_result` event. */
  setIdeaState(opId: string, idea: string, state: "open" | "chatted" | "dismissed"): Step {
    this.#ideas.setState(opId, idea, state);
    return this.#step();
  }

  /** A thumb up or down on an idea, or taking it back with `none` (rules 493 to 503). Answered by an `idea_result` event. */
  rateIdea(opId: string, idea: string, rating: "up" | "down" | "none"): Step {
    this.#ideas.rate(opId, idea, rating);
    return this.#step();
  }

  /**
   * Reads one page whole, by its id or its address, as `requestId`, an id the caller makes (rule 189): answered by a `page_article` event,
   * the article as your Sylo keeps it and nothing derived. Never kept: asked with no connection, or on one that closes first, it is told
   * `offline`, and the caller asks again.
   */
  getPage(requestId: string, which: PageWhich): Step {
    this.#pages.get(requestId, which);
    return this.#step();
  }

  /**
   * Writes the person's own article for a page, whole, as the op `opId` (rule 191): a page by its id from the version the person drew it at,
   * or a subject's page, or theirs, not made yet. Kept and sent again until your Sylo answers. `store` is the marker the caller read the page
   * under (`pages.store`, or a read's): under one the session no longer holds, the op isn't sent and is told as refused with `stale`. Your
   * Sylo refuses it with `changed` when the page changed meanwhile, after a `page_shown` with the page as it is: nothing is merged there.
   */
  editPage(opId: string, store: string, target: PageEditTarget, article: string): Step {
    const problem = this.#pages.edit(opId, store, target, article);
    if (problem !== undefined) {
      this.#events.push({ kind: "not_sent", problem });
    }
    return this.#step();
  }

  /** The person removes a page's article, as the op `opId`, at the version they saw (rule 192): the notes it cites stay. As `editPage` is kept. */
  removePage(opId: string, store: string, page: string, version: number): Step {
    const problem = this.#pages.remove(opId, store, page, version);
    if (problem !== undefined) {
      this.#events.push({ kind: "not_sent", problem });
    }
    return this.#step();
  }

  /**
   * The person sets how much a page matters, as the op `opId`, at the version they saw (rule 386): kept and sent again as `editPage` is, only to
   * a Sylo that takes importance; to any other it isn't sent, and is told as a `page_result` that is `offline`.
   */
  setPageImportance(opId: string, store: string, page: string, version: number, importance: number): Step {
    const problem = this.#pages.setImportance(opId, store, page, version, importance);
    if (problem !== undefined) {
      this.#events.push({ kind: "not_sent", problem });
    }
    return this.#step();
  }

  /** Whether your Sylo takes sources on this connection: it is open, at the minor that added them (rules 359 to 386). */
  get takesSources(): boolean {
    return this.#sources.takes;
  }

  /** The sources facts cite, as a screen renders them: read again after each `sources` event. */
  get sources(): SourcesView {
    return this.#sources.view(this.#isSyncHeld);
  }

  /**
   * A screen shows the person's sources, of one kind or of every kind (rule 364): the most recent are asked for now on a connection that takes
   * them, and again whenever your Sylo says the ones held are stale or of another store, for as long as the screen wants them.
   */
  listSources(kind?: SourceKind): Step {
    this.#sources.list(kind);
    return this.#step();
  }

  /** Asks for the sources after the last one held, when more are left and nothing is on its way. */
  moreSources(): Step {
    this.#sources.more();
    return this.#step();
  }

  /** No screen shows the sources any more: the ones held are let go, and none are listed until a screen asks again. */
  forgetSources(): Step {
    this.#sources.forget();
    return this.#step();
  }

  /**
   * Reads one source whole as `requestId`, an id the caller makes (rule 365), under `store`, the marker the caller read it under: answered by
   * a `source_view` event. Never kept: asked with no connection, or on one that closes first, it is told `offline`, and the caller asks again.
   * With `part`, an import's pasted words come too, that part of them (rule 462), on a connection that `takesImports`; on any other it is told `unavailable`.
   */
  getSource(requestId: string, source: string, store: string, part?: number): Step {
    this.#sources.get(requestId, source, store, part);
    return this.#step();
  }

  /**
   * Forgets everything that rests on `source`, as the op `opId` (rule 367): kept and sent again until your Sylo answers with a `note_result`,
   * `done` with how many facts it removed for good. `store` is the marker the caller read the source under; under one the session no longer
   * holds, the op isn't sent and is told as refused with `stale`. `facts` is the count the person saw on the source when they were asked:
   * your Sylo refuses with `changed` when it differs now. A screen asks the person first: the op itself asks nothing. Only on a
   * connection that `takesSources`; on any other nothing is sent (`not_sent`). A companion's session never sends it: `device_required` (rule 253).
   */
  forgetSource(opId: string, store: string, source: string, facts: number, options: OpOptions = {}): Step {
    // Forgetting what rests on a source is the person's word, given on a full device (rule 253): told as your Sylo would refuse it, and never sent.
    if (this.#isCompanion) {
      this.#events.push({ kind: "note_result", opId, outcome: "refused", code: "device_required" });
      return this.#step();
    }
    return this.#noteOp(opId, undefined, store, { type: "source_forget", opId, store, source, facts }, options);
  }

  /** Whether your Sylo takes a paste as a source on this connection: it is open, at the minor that added it (rules 447 to 477). */
  get takesImports(): boolean {
    return this.#phase === "open" && this.#minor >= SOURCE_IMPORT_MINOR;
  }

  /** Whether your Sylo takes a deep import's history and carries one on (`source_resume`) on this connection: it takes imports and said `history_import` (change `history_import`). */
  get takesHistoryImport(): boolean {
    return this.takesImports && speaks(this.speech, "history_import");
  }

  /** Whether a deep import's lines may carry the other side's answer (`a`) on this connection: it takes a history and said `history_replies` (change `history_replies`). */
  get takesHistoryReplies(): boolean {
    return this.takesHistoryImport && speaks(this.speech, "history_replies");
  }

  /**
   * Brings in a paste as a source, as `importId`, an id this device makes for the whole paste (rule 448): the paste is cut into parts
   * (`splitPaste`), each sent as an op of its own, kept and sent again after each `welcome` until your Sylo answers it with a
   * `source_import_result`, and given up 12 hours after it was first sent (rule 451). `from` and `recognised` are how the caller classified the
   * paste: the session classifies nothing. A paste that can't go (`pasteProblem`) is not sent: `not_sent`. On a connection that doesn't take it
   * every part is told `offline`, and the caller brings the lines in as it did before (`notes_import`). `store` is the marker the caller holds
   * once an earlier part of this import told it; left out, the first parts go without. The paste is held here only as the parts not answered yet.
   */
  importPaste(
    importId: string,
    paste: {
      readonly from: SourceOrigin;
      readonly recognised: SourceRecognition;
      readonly text: string;
      readonly store?: string;
      /** A deep import's body (`buildHistory`), on a connection that `takesHistoryImport`: up to 16 MiB in up to 1200 parts, the frames carrying `history: true`. */
      readonly history?: true;
      /** Only these parts are made and sent now (1-based `first`, `count` of them), the rest left to a later call under the same `importId`: a device keeps within the server's parts a minute. */
      readonly window?: { readonly first: number; readonly count: number };
    },
  ): Step {
    const history = paste.history === true;
    const problem = history ? historyProblem(paste.text) : pasteProblem(paste.text);
    const parts = history ? splitHistory(paste.text) : splitPaste(paste.text);
    if (problem !== undefined || parts === undefined) {
      this.#events.push({ kind: "not_sent", problem: problem === "too_large" ? "too_long" : (problem ?? "too_long") });
      return this.#step();
    }
    const total = [...paste.text].length;
    const first = Math.max(1, Math.floor(paste.window?.first ?? 1));
    const last = Math.min(parts.length, first - 1 + Math.max(0, Math.floor(paste.window?.count ?? parts.length)));
    const opIds = parts.slice(first - 1, last).map(() => this.#newId());
    if (!(history ? this.takesHistoryImport : this.takesImports)) {
      for (const [at, opId] of opIds.entries()) {
        this.#events.push({ kind: "source_import_result", opId, outcome: "offline", import: importId, part: first + at });
      }
      return this.#step();
    }
    // Each part is an op of its own, and each op's step holds the frames and events that came with it: the paste's step is all of them in order.
    const steps = parts.slice(first - 1, last).map((text, at) => {
      const opId = opIds[at] ?? "";
      const frame: NoteOrSourceOpFrame = {
        type: "source_import",
        opId,
        import: importId,
        // a server below the minor that named Muse has no such origin: the paste goes as from an app that could not be told (rule 691)
        from: paste.from === "muse" && this.#minor < MUSE_ORIGIN_MINOR ? "unknown" : paste.from,
        recognised: paste.recognised,
        total,
        part: first + at,
        parts: parts.length,
        text,
        ...(paste.store === undefined ? {} : { store: paste.store }),
        ...(history ? { history: true as const } : {}),
      };
      return this.#noteOp(opId, undefined, undefined, frame, {});
    });
    return {
      frames: steps.flatMap((step) => step.frames),
      events: steps.flatMap((step) => step.events),
      shouldReconnect: steps.some((step) => step.shouldReconnect),
      ...(steps.some((step) => step.signing !== undefined) ? { signing: steps.flatMap((step) => step.signing ?? []) } : {}),
    };
  }

  /**
   * Deletes the pasted words of an import, as the op `opId` (rule 463): kept and sent again until your Sylo answers with a `note_result`. `store` is
   * the marker the caller read the source under. A screen asks the person first. Only on a connection that `takesImports`; on any other nothing is
   * sent (`not_sent`).
   */
  deleteImportBody(opId: string, store: string, source: string, options: OpOptions = {}): Step {
    return this.#noteOp(opId, undefined, store, { type: "source_delete", opId, store, source }, options);
  }

  /**
   * Carries a history import on after it stopped for want of its allowance, as the op `opId` (change `history_import`): kept and sent again until your Sylo answers
   * with a `note_result`, `done` or refused `gone`, `busy` or `stale`. `store` is the marker the caller read the source under. Only on a connection that
   * `takesHistoryImport`; on any other nothing is sent: the op is told `offline`.
   */
  resumeSource(opId: string, store: string, source: string, options: OpOptions = {}): Step {
    if (!this.takesHistoryImport) {
      this.#events.push({ kind: "note_result", opId, outcome: "offline" });
      return this.#step();
    }
    return this.#noteOp(opId, undefined, store, { type: "source_resume", opId, store, source }, options);
  }

  /** Whether your Sylo takes the person's setting on this connection: it is open, and its `welcome` said minor 9 or more (rules 155 to 165). */
  get takesKeeping(): boolean {
    return this.#phase === "open" && this.#minor >= KEEPING_MINOR;
  }

  /** The person's setting for what their Sylo keeps, as a screen renders it: read again after each `keeping` event. */
  get keeping(): KeepingView {
    const ops = new Map(
      [...this.#keepingSets].map(([opId, op]) => [opId, { setting: op.frame.keeping, version: op.frame.version, waiting: op.waiting }] as const),
    );
    const frame = this.#keeping;
    if (this.#phase !== "open") {
      return { state: "offline", ops };
    }
    if (this.#minor < KEEPING_MINOR) {
      return { state: "unsupported", ops };
    }
    if (frame === undefined) {
      return { state: "waiting", ops };
    }
    const marked = frame.store === undefined ? {} : { store: frame.store };
    if (frame.unavailable === true || frame.remember === undefined || frame.say === undefined || frame.leaveOut === undefined) {
      return { state: "unavailable", version: frame.version, ...marked, ops };
    }
    const setting = { remember: frame.remember, say: frame.say, leaveOut: frame.leaveOut };
    return { state: "set", version: frame.version, ...marked, setting, ...(frame.at === undefined ? {} : { at: frame.at }), ops };
  }

  /**
   * Sets the person's setting to `setting`, the whole of it, from the one they changed at `version` (rule 158), as the change `opId`, an id
   * the caller makes at random. Topics go as `keptTopic` writes them: a setting your Sylo would refuse isn't sent, and its problem is told.
   * Sent now on a connection that takes it, and kept and sent again until your Sylo answers; with none open it isn't sent or kept: `offline`.
   *
   * `store` is the marker the caller read the setting under, `keeping.store` as it was when the setting was drawn, kept with `version`
   * since then and never read afresh (rule 176). On a connection whose Sylo marks the setting, a change drawn under another marker than
   * the one held now, or under none, is sent nowhere and told as refused with `stale`: its version may count in another store. An older
   * Sylo marks none, and takes the change by its version alone, as before.
   */
  setKeeping(opId: string, setting: KeepingSetting, version: number, store?: string): Step {
    const problem = keepingProblem(setting);
    if (problem !== undefined || this.#keepingSets.has(opId)) {
      this.#events.push({ kind: "not_sent", problem: problem ?? "malformed" });
      return this.#step();
    }
    const marks = this.#minor >= TURN_NAMES_MINOR;
    const frame: KeepingSetFrame = {
      type: "keeping_set",
      opId,
      keeping: { remember: setting.remember, say: setting.say, leaveOut: [...setting.leaveOut] },
      version,
      ...(store === undefined ? {} : { store }),
    };
    let wire: string;
    try {
      wire = encodeClientFrame(frame);
    } catch (error) {
      if (!(error instanceof FrameError)) {
        throw error;
      }
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (!this.takesKeeping) {
      this.#events.push({ kind: "keeping_result", opId, outcome: "offline" });
      return this.#step();
    }
    if (marks && (store === undefined || store !== this.#keeping?.store)) {
      this.#events.push({ kind: "keeping_result", opId, outcome: "refused", code: "stale" });
      return this.#step();
    }
    this.#keepingSets.set(opId, { frame, sentAt: this.#now(), waiting: "result", triedSession: false });
    if (this.#needsSession && this.#activationKey !== undefined) {
      this.#sign(this.#activationKey);
    }
    this.#frames.push(marks ? wire : encodeClientFrame(unmarked(frame)));
    this.#events.push({ kind: "keeping" });
    return this.#step();
  }

  /**
   * A kept change as this connection takes it (rule 176): with its marker to a Sylo that marks the setting, and without to an older one,
   * which knows no such member. Undefined for one drawn under no marker that a Sylo which marks the setting would refuse: it can't go.
   */
  #keepingSetWire(frame: KeepingSetFrame): string | undefined {
    if (this.#minor < TURN_NAMES_MINOR) {
      return encodeClientFrame(unmarked(frame));
    }
    return frame.store === undefined ? undefined : encodeClientFrame(frame);
  }

  /**
   * Your Sylo's `keeping` (rules 157 and 176): the setting from now on. A change this device keeps that was drawn under another store's
   * marker names a version of a setting your Sylo no longer has: it is dropped, never sent again, and told as refused with `stale`.
   */
  #keepingFrame(frame: KeepingFrame): void {
    this.#keeping = frame;
    if (frame.store !== undefined) {
      for (const [opId, op] of this.#keepingSets) {
        if (op.frame.store !== frame.store) {
          this.#keepingSets.delete(opId);
          this.#events.push({ kind: "keeping_result", opId, outcome: "refused", code: "stale" });
        }
      }
    }
    this.#events.push({ kind: "keeping" });
  }

  /** The answer to a change this device keeps; one it doesn't keep is dropped. `no_keys` keeps it for when keys come (rule 158). */
  #keepingResult(frame: KeepingResultFrame): void {
    const op = this.#keepingSets.get(frame.opId);
    if (op === undefined) {
      return;
    }
    if (frame.code === "no_keys") {
      op.waiting = "keys";
      this.#events.push({ kind: "keeping" });
      return;
    }
    this.#keepingSets.delete(frame.opId);
    const { type: _, ...result } = frame;
    this.#events.push({ kind: "keeping_result", ...result }, { kind: "keeping" });
  }

  /** Keys may have come (rule 158): the changes your Sylo answered `no_keys` go again, as the ops on notes do. */
  #keepingSetsAgain(how: "session" | "awake"): void {
    if (!this.takesKeeping) {
      return;
    }
    for (const op of this.#keepingSets.values()) {
      const wire = this.#keepingSetWire(op.frame);
      if (wire !== undefined && op.waiting === "keys" && !(how === "session" && op.triedSession)) {
        op.waiting = "result";
        op.triedSession ||= how === "session";
        this.#frames.push(wire);
      }
    }
  }

  /** After a `welcome` (rule 158): nothing read on the connection before is the setting now, and each change kept goes again, or is given up. */
  #resendKeepingSets(): void {
    this.#dropKeeping();
    const takes = this.#minor >= KEEPING_MINOR;
    const now = this.#now();
    const kept = this.#keepingSets.size;
    for (const [opId, op] of this.#keepingSets) {
      const wire = takes ? this.#keepingSetWire(op.frame) : undefined;
      // One drawn under no marker can't go to a Sylo that marks the setting: it was sent before, to an older one, and never answered.
      if (wire === undefined || now - op.sentAt >= NOTE_OP_GIVE_UP_MS) {
        this.#keepingSets.delete(opId);
        this.#events.push({ kind: "keeping_result", opId, outcome: "unknown" });
        continue;
      }
      op.waiting = "result";
      op.triedSession = false;
      this.#frames.push(wire);
    }
    if (kept > 0) {
      this.#events.push({ kind: "keeping" });
    }
  }

  /** Lets go of the setting held, saying so when one was: a `welcome` or a lost connection is told by its own event. */
  #dropKeeping(): void {
    if (this.#keeping !== undefined) {
      this.#keeping = undefined;
      this.#events.push({ kind: "keeping" });
    }
  }

  /** Whether your Sylo takes the autonomy level on this connection: it is open, and its `welcome` said minor 17 or more (rules 222 to 233). */
  get takesAutonomy(): boolean {
    return this.#phase === "open" && this.#minor >= AUTONOMY_MINOR;
  }

  /** The person's autonomy level, as a screen renders it: read again after each `autonomy` event. */
  get autonomy(): AutonomyView {
    const ops = new Map(
      [...this.#autonomySets].map(([opId, op]) => [opId, { level: op.frame.level, version: op.frame.version, waiting: op.waiting }] as const),
    );
    const frame = this.#autonomy;
    if (this.#phase !== "open") {
      return { state: "offline", ops };
    }
    if (this.#minor < AUTONOMY_MINOR) {
      return { state: "unsupported", ops };
    }
    if (frame === undefined) {
      return { state: "waiting", ops };
    }
    const held = { version: frame.version, store: frame.store, acts: frame.acts };
    if (frame.unavailable === true || frame.level === undefined) {
      return { state: "unavailable", ...held, ops };
    }
    return {
      state: "set",
      ...held,
      level: frame.level,
      ...(frame.at === undefined ? {} : { at: frame.at }),
      ...(frame.actsFirst === undefined ? {} : { actsFirst: frame.actsFirst }),
      ops,
    };
  }

  /**
   * Sets the person's autonomy level to `level`, from the one they changed at `version` under the marker `store` (rule 225), as the change
   * `opId`, an id the caller makes at random. `version` and `store` are the view's as they were when the level was drawn, never read
   * afresh: a change drawn under another marker than the one held now is sent nowhere and told as refused with `stale`. Sent now on a
   * connection that takes it, and kept and sent again until your Sylo answers; with none open it isn't sent or kept: `offline`.
   */
  setAutonomy(opId: string, level: AutonomyLevel, version: number, store: string): Step {
    // How much your Sylo does without asking is set on a full device (rule 253).
    if (this.#isCompanion) {
      this.#events.push({ kind: "autonomy_result", opId, outcome: "refused", code: "device_required" });
      return this.#step();
    }
    const frame: AutonomySetFrame = { type: "autonomy_set", opId, level, version, store };
    let wire: string;
    try {
      wire = encodeClientFrame(frame);
    } catch (error) {
      if (!(error instanceof FrameError)) {
        throw error;
      }
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (this.#autonomySets.has(opId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (!this.takesAutonomy) {
      this.#events.push({ kind: "autonomy_result", opId, outcome: "offline" });
      return this.#step();
    }
    if (store !== this.#autonomy?.store) {
      this.#events.push({ kind: "autonomy_result", opId, outcome: "refused", code: "stale" });
      return this.#step();
    }
    this.#autonomySets.set(opId, { frame, sentAt: this.#now(), waiting: "result", triedSession: false });
    if (this.#needsSession && this.#activationKey !== undefined) {
      this.#sign(this.#activationKey);
    }
    this.#frames.push(wire);
    this.#events.push({ kind: "autonomy" });
    return this.#step();
  }

  /** Your Sylo's `autonomy` (rule 224): the level from now on. A change this device keeps under another marker is dropped as `stale`. */
  #autonomyFrame(frame: AutonomyFrame): void {
    this.#autonomy = frame;
    for (const [opId, op] of this.#autonomySets) {
      if (op.frame.store !== frame.store) {
        this.#autonomySets.delete(opId);
        this.#events.push({ kind: "autonomy_result", opId, outcome: "refused", code: "stale" });
      }
    }
    this.#events.push({ kind: "autonomy" });
  }

  /** The answer to a change this device keeps; one it doesn't keep is dropped. `no_keys` keeps it for when keys come (rule 225). */
  #autonomyResult(frame: AutonomyResultFrame): void {
    const op = this.#autonomySets.get(frame.opId);
    if (op === undefined) {
      return;
    }
    if (frame.code === "no_keys") {
      op.waiting = "keys";
      this.#events.push({ kind: "autonomy" });
      return;
    }
    this.#autonomySets.delete(frame.opId);
    const { type: _, ...result } = frame;
    this.#events.push({ kind: "autonomy_result", ...result }, { kind: "autonomy" });
  }

  /** Keys may have come (rule 225): the changes your Sylo answered `no_keys` go again, as a `keeping_set` does. */
  #autonomySetsAgain(how: "session" | "awake"): void {
    if (!this.takesAutonomy) {
      return;
    }
    for (const op of this.#autonomySets.values()) {
      if (op.waiting === "keys" && !(how === "session" && op.triedSession)) {
        op.waiting = "result";
        op.triedSession ||= how === "session";
        this.#frames.push(encodeClientFrame(op.frame));
      }
    }
  }

  /**
   * After a `welcome` (rule 225): nothing read on the connection before is the level now, and each change kept goes again, or is given up:
   * on an older Sylo, which takes none, and 12 hours after it was first sent.
   */
  #resendAutonomySets(): void {
    this.#dropAutonomy();
    const takes = this.#minor >= AUTONOMY_MINOR;
    const now = this.#now();
    const kept = this.#autonomySets.size;
    for (const [opId, op] of this.#autonomySets) {
      if (!takes || now - op.sentAt >= NOTE_OP_GIVE_UP_MS) {
        this.#autonomySets.delete(opId);
        this.#events.push({ kind: "autonomy_result", opId, outcome: "unknown" });
        continue;
      }
      op.waiting = "result";
      op.triedSession = false;
      this.#frames.push(encodeClientFrame(op.frame));
    }
    if (kept > 0) {
      this.#events.push({ kind: "autonomy" });
    }
  }

  /** Lets go of the level held, saying so when one was. */
  #dropAutonomy(): void {
    if (this.#autonomy !== undefined) {
      this.#autonomy = undefined;
      this.#events.push({ kind: "autonomy" });
    }
  }

  /** The open confirm cards, by `cardId` (rules 228 to 230): each the frame it opened with, the only one a device writes words from. */
  get confirmCards(): ReadonlyMap<string, ConfirmCardFrame> {
    return this.#confirmCards;
  }

  /** The open confirm cards your Sylo sent again with other members while they were open (rule 228): no yes goes under one. */
  get changedConfirmCards(): ReadonlySet<string> {
    return this.#changedConfirmCards;
  }

  /** This device's answers to confirm cards on their way, by card: true for a yes, until the card shows what became of it. */
  get confirmAnswering(): ReadonlyMap<string, boolean> {
    return new Map([...this.#confirmAnswers].map(([cardId, frame]) => [cardId, frame.yes]));
  }

  /**
   * Answers open confirm card `cardId` with the person's yes or no (rule 229): sent now on an open connection, and again after each sync
   * that still shows the card open. A yes for a card that changed while open is never sent (rule 228); a no is.
   */
  confirm(cardId: string, yes: boolean): Step {
    if (!this.#confirmCards.has(cardId)) {
      this.#events.push({ kind: "not_sent", problem: "no_card" });
      return this.#step();
    }
    if (yes && this.#changedConfirmCards.has(cardId)) {
      this.#events.push({ kind: "not_sent", problem: "card_changed" });
      return this.#step();
    }
    const frame: ConfirmAnswerFrame = { type: "confirm_answer", cardId, yes };
    this.#confirmAnswers.set(cardId, frame);
    if (this.takesAutonomy) {
      this.#frames.push(encodeClientFrame(frame));
    }
    return this.#step();
  }

  #confirmCard(frame: ConfirmCardFrame): void {
    this.#announced.add(`confirm ${frame.cardId}`);
    const known = this.#confirmCards.get(frame.cardId);
    if (frame.state !== "open") {
      this.#confirmCards.delete(frame.cardId);
      this.#changedConfirmCards.delete(frame.cardId);
      this.#confirmAnswers.delete(frame.cardId);
      this.#events.push({ kind: "confirm_card", card: frame });
      return;
    }
    if (known === undefined) {
      this.#confirmCards.set(frame.cardId, frame);
      this.#events.push({ kind: "confirm_card", card: frame });
      return;
    }
    // Both came through the same decoder, so equal cards serialise alike: a sync's copy of the card held changes nothing.
    if (JSON.stringify(known) === JSON.stringify(frame) || this.#changedConfirmCards.has(frame.cardId)) {
      return;
    }
    // An open confirm card is one question (rule 228): the frame that differs is never kept, and no yes goes under the card from here on.
    this.#changedConfirmCards.add(frame.cardId);
    if (this.#confirmAnswers.get(frame.cardId)?.yes === true) {
      this.#confirmAnswers.delete(frame.cardId);
    }
    this.#events.push({ kind: "confirm_card", card: known });
  }

  /** Sends again each answer to a confirm card the sync still shows open; one whose card it no longer shows goes with it (rule 229). */
  #sendConfirmAnswers(): void {
    for (const [cardId, frame] of this.#confirmAnswers) {
      if (this.#confirmCards.has(cardId) && this.takesAutonomy) {
        this.#frames.push(encodeClientFrame(frame));
      } else {
        this.#confirmAnswers.delete(cardId);
      }
    }
  }

  /**
   * Sends an op and keeps it until its answer; one this connection can't carry isn't kept (rule 148). `under` is the marker the caller holds
   * the note the op names under, for an op that names one: when it isn't the marker of the notes held now, the id may name another note, so
   * the op is never sent, whatever a screen still showed (rule 138).
   */
  #noteOp(opId: string, problem: InputProblem | undefined, under: string | undefined, frame: NoteOrSourceOpFrame, options: OpOptions): Step {
    const { giveUpAt } = options;
    // An op whose time to be given up has come already is never sent: its sender no longer stands by the words it carries (rule 174).
    const late = giveUpAt !== undefined && (!Number.isSafeInteger(giveUpAt) || giveUpAt <= this.#now());
    if (problem !== undefined || late || this.#noteOps.has(opId)) {
      this.#events.push({ kind: "not_sent", problem: problem ?? "malformed" });
      return this.#step();
    }
    let wire: string;
    try {
      wire = encodeClientFrame(frame);
    } catch (error) {
      if (!(error instanceof FrameError)) {
        throw error;
      }
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    if (!this.takesNotes) {
      this.#events.push(this.#unanswered(opId, frame, "offline"));
      return this.#step();
    }
    if (under !== this.#held.store && namesNote(frame)) {
      this.#events.push({ kind: "note_result", opId, outcome: "refused", code: "stale" });
      return this.#step();
    }
    const sent = this.#onWire(frame, wire);
    if (sent === undefined) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
      return this.#step();
    }
    this.#noteOps.set(opId, { frame, sentAt: this.#now(), ...(giveUpAt === undefined ? {} : { giveUpAt }), waiting: "result", triedSession: false });
    if (this.#needsSession && this.#activationKey !== undefined) {
      this.#sign(this.#activationKey);
    }
    this.#frames.push(sent);
    this.#events.push({ kind: "notes" });
    return this.#step();
  }

  /**
   * An op as this connection takes it (rule 184): as made, `wire`, on one of the minor that added subjects; below it without them, or
   * undefined when what is left changes nothing, as for an edit of subjects alone.
   */
  #onWire(frame: NoteOrSourceOpFrame, wire?: string): string | undefined {
    if (this.#minor < minorOfOp(frame)) {
      return undefined;
    }
    const subjects = this.#minor >= NOTE_SUBJECTS_MINOR || !("about" in frame) || frame.about === undefined;
    // The mark, an importance and a fade are the person's word: an older Sylo can't take them, so the op isn't sent at all, never sent without them.
    if (this.#minor < SOURCES_MINOR && WEIGHT_OP_MEMBERS.some((member) => member in frame && (frame as Record<string, unknown>)[member] !== undefined)) {
      return undefined;
    }
    if (subjects) {
      return wire ?? encodeClientFrame(frame);
    }
    let narrowed: NoteOrSourceOpFrame = frame;
    if (!subjects && "about" in narrowed) {
      const { about: _, ...without } = narrowed;
      narrowed = without;
    }
    if (
      narrowed.type === "note_edit" &&
      narrowed.text === undefined &&
      narrowed.topic === undefined &&
      narrowed.about === undefined &&
      narrowed.sensitive === undefined &&
      narrowed.importance === undefined &&
      narrowed.faded === undefined
    ) {
      return undefined;
    }
    return encodeClientFrame(narrowed);
  }

  /**
   * Gives up each op whose sender's time has come (rule 174): the op goes from what is kept, with every word it carries, and is told as
   * never answered, connected or not. While this connection is open the op went on it, so its id alone stays until the connection
   * closes: an answer that still comes is passed on.
   */
  #giveUpDue(): void {
    const now = this.#now();
    let gave = false;
    for (const [opId, op] of this.#noteOps) {
      if (op.giveUpAt === undefined || now < op.giveUpAt) {
        continue;
      }
      this.#noteOps.delete(opId);
      if (this.#phase === "open") {
        this.#givenUp.add(opId);
      }
      this.#events.push(this.#unanswered(opId, op.frame, "unknown"));
      gave = true;
    }
    if (gave) {
      this.#events.push({ kind: "notes" });
    }
  }

  /**
   * A socket opened: the client speaks first, then sends a barrier so it knows when the sync is over. A companion's barrier waits for the
   * `welcome` after its proof, which the sync follows (rules 250 and 251). `proven`: the socket is a home channel whose channel proof already
   * proved the companion, which is open at its first `welcome`, with no challenge and no `companion` frame (rules 950 and 968); `grant` the
   * companion's web intent, which that channel's `hello` carries for the computer to check its proof with (rule 979), and no other hello. `serverProof`:
   * the proof of the server asked just before this socket said it is a proven connection (rule 1168), so its hello carries the device's nonce.
   */
  connected(how: { readonly proven?: true; readonly grant?: string; readonly serverProof?: true } = {}): Step {
    const proven = how.proven === true && this.#isCompanion;
    this.#phase = proven ? "proven" : "hello";
    this.#newGeneration();
    this.#sessionsAtConnect = this.#sessionsSent;
    this.#wiredBehind.clear();
    this.#isSyncing = true;
    this.#helloAfterSeq = this.#highestSeq;
    this.#challenge = undefined;
    this.#signinAnswersSaid = this.#signinAnswers;
    this.#serverProofs?.closed();
    this.#serverUnproven = undefined;
    this.#serverProving = how.serverProof === true && this.#serverProofs !== undefined;
    this.#serverNonce = this.#serverProving ? this.#serverProofs?.opened() : undefined;
    // the activation another connection's welcome named is no longer this one's: nothing names one until this connection's welcome is proven
    this.#forgetUnproven();
    const client = this.#client === undefined ? {} : { client: typeof this.#client === "function" ? this.#client() : this.#client };
    const grant = proven && how.grant !== undefined ? { grant: how.grant } : {};
    this.#frames.push(
      encodeClientFrame({
        type: "hello",
        minor: SESSION_MINOR,
        afterSeq: this.#highestSeq,
        ...client,
        ...this.#helloZone(),
        ...this.#helloLocale(),
        ...this.#helloCaps(),
        ...grant,
        ...(this.#serverNonce === undefined ? {} : { serverNonce: this.#serverNonce }),
      }),
    );
    if (this.#isCompanion) {
      this.#pingsInFlight = 0;
    } else {
      this.#pingsInFlight = 1;
      this.#frames.push(BARRIER_WIRE);
    }
    return this.#step();
  }

  /**
   * `hello`'s `zone` (rule 246): to every Sylo except one the latest `welcome` said speaks less than minor 19, since an older one refuses a
   * `hello` with a member it doesn't know, and except after a `hello` it refused. A first connection carries it, so the first thing the person
   * says is already said in their zone; a Sylo too old for it refuses that `hello` once and is not sent it again.
   */
  #helloZone(): { readonly zone?: string } {
    if (this.#helloRefused || (this.#serverMinor !== undefined && this.#serverMinor < STICKERS_MINOR)) {
      return {};
    }
    const zone = this.#zone?.();
    return zone !== undefined && zone !== "" && zone.length <= MAX_ZONE && zone.isWellFormed() ? { zone } : {};
  }

  /** `hello`'s `locale` (rule 990), sent as `zone` is: not to a Sylo the latest `welcome` said speaks less than minor 143, nor after a `hello` it refused. */
  #helloLocale(): { readonly locale?: string } {
    if (this.#helloRefused || (this.#serverMinor !== undefined && this.#serverMinor < LOOK_MINOR)) {
      return {};
    }
    const locale = this.#locale?.();
    return locale !== undefined && locale.length >= 2 && locale.length <= MAX_LOCALE && /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/u.test(locale) ? { locale } : {};
  }

  /**
   * `hello`'s `caps` (rule 10): the names this build has code for, sent as `zone` is: not to a Sylo the latest `welcome` said speaks less than `CAPS_MINOR`, since
   * an older one refuses a `hello` with a member it doesn't know, nor after a `hello` it refused, and not when there are none to say.
   */
  #helloCaps(): { readonly caps?: Cap[] } {
    // `server_proof` is a fact of the install: said with the connection's nonce, to any Sylo, as one that can't take it can't prove the connection either
    const proving: Cap[] = this.#serverNonce === undefined ? [] : ["server_proof"];
    if (this.#caps.length === 0 || this.#helloRefused || (this.#serverMinor !== undefined && this.#serverMinor < CAPS_MINOR)) {
      return proving.length === 0 ? {} : { caps: proving };
    }
    // `signin_answers` is a fact of the device, not of the build: it is said only while the device can answer (client protocol, capability `signin_answers`)
    const caps = this.#caps.filter((name) => name !== "signin_answers" || this.#signinAnswers);
    const said = proving.length === 0 ? caps : [...caps, ...proving].sort();
    return said.length === 0 ? {} : { caps: said };
  }

  /**
   * Tells the session whether this device can answer a sign-in from its Vault now (capability `signin_answers`). Returns whether the connection that
   * is open said otherwise in its `hello`, so the caller makes a new one: a `welcome` settles the capabilities once for a connection.
   */
  setSigninAnswers(can: boolean): boolean {
    this.#signinAnswers = can;
    return this.#phase !== "closed" && this.#signinAnswersSaid !== can;
  }

  disconnected(): Step {
    if (this.#phase !== "closed") {
      this.#serverProofs?.closed();
      this.#serverNonce = undefined;
      this.#forgetUnproven();
      this.#phase = "closed";
      this.#newGeneration();
      this.#challenge = undefined;
      this.#isSyncing = false;
      this.#peersRequests.clear();
      this.#pingsInFlight = 0;
      this.#streams.clear();
      // No answer to an op given up can come any more: its id goes too.
      this.#givenUp.clear();
      this.#events.push({ kind: "disconnected" });
      this.#dropReads();
      this.#dropRemote();
      this.#dropViews();
      this.#calls.disconnected();
      this.#keptCalls.disconnected();
      for (const opId of this.#greetsAsked) {
        this.#events.push({ kind: "greeting", opId, outcome: "offline" });
      }
      this.#greetsAsked.clear();
      for (const opId of this.#onboardingAsked) {
        this.#events.push({ kind: "onboarding_answer", opId, outcome: "offline" });
      }
      this.#onboardingAsked.clear();
      if (this.#onboarding !== undefined) {
        this.#onboarding = undefined;
        this.#events.push({ kind: "onboarding" });
      }
      // A list on its way went with the connection; the ops stay, and go again after the next `welcome` (rule 148).
      this.#listRequest = undefined;
      this.#moreRequest = undefined;
      if (this.#notesWanted) {
        this.#events.push({ kind: "notes" });
      }
      // The setting read on that connection is no longer known to be the setting; the changes sent stay, and go again (rule 158).
      this.#dropKeeping();
      this.#pages.disconnected();
      this.#feed.disconnected();
      this.#ideas.disconnected();
      this.#voice.disconnected();
      this.#sources.disconnected();
      this.#dropAutonomy();
      this.#dropStickers();
      this.#dropTodos();
      this.#dropReminders();
      this.#dropJournal();
      this.#dropArtifacts();
      this.#files.disconnected();
      this.#locked.disconnected();
    }
    return this.#step();
  }

  /** Its answer comes by `requestId` on this connection or never: the connection closing before it settles the wait at once (`#dropRemote`). */
  #remoteWaiting(requestId: string): void {
    this.#remoteAsked.add(requestId);
    for (const oldest of [...this.#remoteAsked].slice(0, Math.max(0, this.#remoteAsked.size - MAX_REMOTE_ASKED))) {
      this.#remoteAsked.delete(oldest);
    }
  }

  /** An answer of Remote (or the word that a followed session moved, which answers nothing) as an event; the request it answers is waited on no more. */
  #remoteHeard(
    frame:
      | RemoteSessionsFrame
      | RemoteLinesFrame
      | RemoteResultFrame
      | RemoteFilePartFrame
      | RemoteFolderFrame
      | RemoteFileFoundFrame
      | RemoteModelListFrame
      | RemoteFolderListFrame
      | RemoteSetupResultFrame
      | RemoteMovedFrame
      | RemoteMarksFrame,
  ): void {
    // a followed session moving and the set of marks answer no request
    if (frame.type !== "remote_moved" && frame.type !== "remote_marks") {
      this.#remoteAsked.delete(frame.requestId);
    }
    if (frame.type === "remote_marks") {
      this.#marksHeard = frame;
    }
    this.#events.push({ kind: "remote", frame });
  }

  /**
   * The `remote_*` requests this connection waits on are given up with it: each is `remote_not_sent` at once, so whoever waits stops (a request's answer comes
   * by `requestId` on the connection it was sent on or never, rule 844) and a read is not a blind wait for the device's whole timeout.
   */
  #dropRemote(): void {
    for (const requestId of this.#remoteAsked) {
      this.#events.push({ kind: "remote_not_sent", requestId });
    }
    this.#remoteAsked.clear();
    this.#marksHeard = undefined;
    this.#bundlesHeard = undefined;
    this.#builtinSkillsHeard = undefined;
    this.#uncensoredHeard = undefined;
    this.#grantsHeard = undefined;
    this.#podLoginsHeard = undefined;
    this.#contactsHeard = undefined;
  }

  /** The reads this connection waits on, a run now's, the record's, a page around a message and a search, given up with it: never sent again. */
  #dropReads(): void {
    for (const requestId of this.#runsAsked) {
      this.#events.push({ kind: "routine_run", requestId, outcome: "offline" });
    }
    this.#runsAsked.clear();
    for (const opId of this.#setsAsked) {
      this.#events.push({ kind: "routine_set", opId, outcome: "offline" });
    }
    this.#setsAsked.clear();
    for (const opId of this.#dreamAsked) {
      this.#events.push({ kind: "dream_answer", opId, outcome: "offline" });
    }
    this.#dreamAsked.clear();
    for (const opId of this.#rebuildAsked) {
      this.#events.push({ kind: "pages_rebuild", opId, outcome: "offline" });
    }
    this.#rebuildAsked.clear();
    for (const [opId, op] of this.#modelAsked) {
      this.#events.push({ kind: "model_op", op, opId, outcome: "offline" });
    }
    this.#modelAsked.clear();
    for (const opId of this.#linksAsked) {
      this.#events.push({ kind: "model_link", opId, outcome: "offline" });
    }
    this.#linksAsked.clear();
    for (const requestId of this.#diagnosticsAsked) {
      this.#events.push({ kind: "diagnostics", requestId, outcome: "offline" });
    }
    this.#diagnosticsAsked.clear();
    for (const requestId of this.#aroundAsked) {
      this.#events.push({ kind: "messages_around", requestId, outcome: "offline" });
    }
    this.#aroundAsked.clear();
    for (const requestId of this.#searchesAsked) {
      this.#events.push({ kind: "search", requestId, outcome: "offline" });
    }
    this.#searchesAsked.clear();
    for (const requestId of this.#sparksAsked) {
      this.#events.push({ kind: "sparks", requestId, outcome: "offline" });
    }
    this.#sparksAsked.clear();
  }

  received(message: WireMessage): Step {
    const decoded = decodeServerFrame(message);
    if (decoded.ok) {
      this.#take(decoded.frame);
    } else if (decoded.code === "unsupported_version") {
      this.#outdate();
    } else {
      // an answer of Files' that the codec refused goes to its asker at once (a page without its bad files), not left to time out
      if (!this.#files.unreadable(message)) {
        const refusedCall = refusedAppCall(message);
        if (refusedCall === undefined) {
          this.#events.push({ kind: "unreadable", code: decoded.code });
        } else {
          // an app's answer the codec refused fails its call at once with `invalid`, not after the bridge's deadline (rule 1097)
          this.#events.push({ kind: "app_result", result: { type: "app_result", call: refusedCall, ok: false, error: { code: "invalid" } } });
        }
      }
      // A welcome the client can't read leaves the connection's version unknown: it starts over (rule 14).
      this.#shouldReconnect ||= this.#phase === "hello";
    }
    return this.#step();
  }

  /** Sends `text`, in the side thread `where.thread` names, or the main thread without one (rule 54). */
  send(text: string, where: Where = {}): Step {
    if (where.clientMessageId !== undefined && this.#pending.has(where.clientMessageId)) {
      return this.#step();
    }
    this.#queueText(
      text,
      (clientMessageId) => ({ type: "send", clientMessageId, text, ...threadOf(where), ...replyingTo(where), ...tappedOn(where) }),
      where.clientMessageId,
    );
    return this.#step();
  }

  /**
   * Takes back the person's messages a previous launch of this client kept unsent (`pending`), each read as `keptPending` reads it and queued under its own
   * `clientMessageId`: it goes after the next `welcome` as any waiting message does (rule 19), and one your Sylo already stored is acknowledged again and
   * stored once (rule 18). One already waiting is not queued twice. With no connection open they go ahead of what was written since, in their own order.
   */
  restorePending(values: readonly unknown[]): Step {
    const taken = new Map<string, Pending>();
    for (const value of values) {
      const pending = keptPending(value);
      if (pending !== undefined && !this.#pending.has(pending.frame.clientMessageId)) {
        taken.set(pending.frame.clientMessageId, pending);
      }
    }
    if (this.#phase === "open") {
      for (const pending of taken.values()) {
        this.#queue(pending);
      }
    } else if (taken.size > 0) {
      const since = [...this.#pending.values()];
      this.#pending.clear();
      for (const pending of [...taken.values(), ...since]) {
        this.#pending.set(pending.frame.clientMessageId, pending);
      }
    }
    return this.#step();
  }

  /**
   * Sends `text` with the attachments `ids` name, already kept by your Sylo (rule 548): 1 to 8, none twice (1 to 6 until the connection says `attach_eight`). The words may be
   * empty then. Refused as not sent, `no_attachments`, when the connection's Sylo is older than attachments or than that many; the caller sends it again once one is open.
   */
  sendAttached(text: string, ids: readonly string[], where: Where = {}): Step {
    if (ids.length === 0) {
      return this.send(text, where);
    }
    if (where.clientMessageId !== undefined && this.#pending.has(where.clientMessageId)) {
      return this.#step();
    }
    const problem = text === "" ? undefined : textProblem(text);
    if (problem !== undefined) {
      this.#events.push({ kind: "not_sent", problem });
    } else if (
      ids.length > attachMax(this.#phase === "open" ? this.speech : 0) ||
      new Set(ids).size !== ids.length ||
      (this.#phase === "open" && this.#minor < ATTACH_MINOR)
    ) {
      this.#events.push({ kind: "not_sent", problem: "no_attachments" });
    } else {
      this.#queue({
        frame: { type: "send", clientMessageId: where.clientMessageId ?? this.#newId(), text, ...threadOf(where), ...replyingTo(where), attachments: [...ids] },
        text,
        ...threadOf(where),
      });
    }
    return this.#step();
  }

  /** Steers `runId`, or the latest run when it's left out. With no run going, the text goes as a message, as your Sylo would route it anyway. */
  steer(text: string, runId?: string, where: Where = {}): Step {
    const run = runId === undefined ? [...this.#runs.values()].at(-1) : this.#runs.get(runId);
    if (run === undefined) {
      this.#events.push({ kind: "steered_as_message" });
      return this.send(text, where);
    }
    this.#queueText(text, (clientMessageId) => ({ type: "steer", clientMessageId, runId: run.runId, text, ...threadOf(where) }));
    return this.#step();
  }

  /** Stops the turn, or one run. Never queued: sent after a reconnect it could stop work the person hasn't seen (rule 31). */
  stop(runId?: string): Step {
    const run = runId === undefined ? undefined : this.#runs.get(runId);
    if (runId !== undefined && run === undefined) {
      this.#events.push({ kind: "not_sent", problem: "no_run" });
    } else if (this.#phase !== "open") {
      this.#events.push({ kind: "stop_not_sent" });
    } else if (run === undefined) {
      this.#frames.push(encodeClientFrame({ type: "stop" }));
      this.#events.push({ kind: "stop_sent" });
    } else {
      this.#frames.push(encodeClientFrame({ type: "stop", runId: run.runId }));
      this.#events.push({ kind: "stop_sent", run });
    }
    return this.#step();
  }

  /**
   * "Not now" on a card a run waits on (rule 342): the run is stopped, and the decision is kept until it reaches your Sylo. Sent now on an open
   * connection, and again after each sync that still shows the run waiting; a run the sync no longer shows waiting, or that ended, settles it. Unlike a
   * stop of the person's pressing Stop (rule 31), it is never lost to a connection that is down, as it is a decision about the wait they were looking at.
   */
  declineWait(runId: string): Step {
    const run = this.#runs.get(runId);
    if (run === undefined) {
      this.#events.push({ kind: "not_sent", problem: "no_run" });
      return this.#step();
    }
    this.#declinedWaits.set(runId, waitOf(run));
    if (this.#phase === "open") {
      this.#frames.push(encodeClientFrame({ type: "stop", runId }));
      this.#events.push({ kind: "stop_sent", run });
    }
    return this.#step();
  }

  /** The "Not now"s still held, by run, each with the wait it turned down: what a client keeps across a restart of the app (`restoreDeclinedWaits`). */
  get declinedWaits(): Readonly<Record<string, string>> {
    return Object.fromEntries(this.#declinedWaits);
  }

  /**
   * Takes back the "Not now"s a previous launch kept (rule 342): each is sent after the first sync that still shows its run waiting on that same
   * wait, and settled as any is. A run this connection has not heard of yet is held until the sync says.
   */
  restoreDeclinedWaits(waits: Readonly<Record<string, string>>): Step {
    for (const [runId, wait] of Object.entries(waits)) {
      if (!this.#declinedWaits.has(runId)) {
        this.#declinedWaits.set(runId, wait);
      }
    }
    this.#settleKept();
    return this.#step();
  }

  /**
   * What a sync does with the words this device kept for your Sylo (a sign-in answer or decline, a "Not now"): send those it still shows to be
   * waited on, drop the rest. Run by every sync, and by a restore that comes after the sync (a device whose cache opened late), so a word kept
   * across a restart is settled by the same rule whenever it comes back.
   */
  #settleKept(): void {
    if (this.#phase === "open" && !this.#isSyncing) {
      this.#sendSigninReplies();
      this.#sendDeclinedWaits();
    }
  }

  /**
   * Sends each kept sign-in answer or decline whose request the sync still shows open; one whose request it shows otherwise, or not at all, is dropped
   * (rule 594). An answer whose seal has run out is not sent, for the box would refuse it and spend the request's fill on it: it waits for the device to
   * seal it again (`signinStale`).
   */
  #sendSigninReplies(): void {
    for (const [requestId, reply] of this.#signinReplies) {
      const { wire, request } = reply;
      if (this.#signins.get(requestId)?.state === "open") {
        if (this.#phase === "open" && !this.#sealRunOut(reply)) {
          this.#frames.push(wire);
        }
      } else {
        this.#signinReplies.delete(requestId);
        // A card drawn from what was kept of a request the server never named (it ended while the app was closed) ends with the word.
        if (request !== undefined && !this.#announced.has(`signin ${requestId}`)) {
          this.#events.push({ kind: "signin_gone", requestId });
        }
      }
    }
  }

  /** Sends again each "Not now" whose run the sync still shows waiting; one whose run the sync shows going on, or no longer shows, is settled (rule 342). */
  #sendDeclinedWaits(): void {
    for (const [runId, wait] of this.#declinedWaits) {
      const run = this.#runs.get(runId);
      if (run !== undefined && this.#announced.has(`waiting ${runId}`) && waitOf(run) === wait) {
        if (this.#phase === "open") {
          this.#frames.push(encodeClientFrame({ type: "stop", runId }));
        }
      } else {
        this.#declinedWaits.delete(runId);
      }
    }
  }

  /** Answers `cardId`, or the latest open card, with the ids of the options picked: one, or several when the card takes several. */
  answerCard(cardId: string | undefined, chosen: readonly string[]): Step {
    const card = cardId === undefined ? [...this.#cards.values()].at(-1) : this.#cards.get(cardId);
    if (card === undefined) {
      this.#events.push({ kind: "not_sent", problem: "no_card" });
      return this.#step();
    }
    const picked = card.options.filter((option) => chosen.includes(option.id));
    const isValid = picked.length > 0 && picked.length === chosen.length && new Set(chosen).size === chosen.length && (card.multiple || picked.length === 1);
    if (!isValid) {
      this.#events.push({ kind: "not_sent", problem: "bad_choice" });
      return this.#step();
    }
    const frame: CardAnswerFrame = { type: "card_answer", clientMessageId: this.#newId(), cardId: card.cardId, chosen: picked.map((option) => option.id) };
    this.#queue({ frame, text: picked.map((option) => option.label).join(", "), ...threadOf(card) });
    return this.#step();
  }

  /** At most one `typing` a second, except the first after a send (rule 32), and only on an open connection: it's never worth queueing. */
  typing(): Step {
    const now = this.#now();
    if (this.#phase === "open" && now - this.#lastTypingAt >= TYPING_EVERY_MS) {
      this.#lastTypingAt = now;
      this.#frames.push(encodeClientFrame({ type: "typing" }));
    }
    return this.#step();
  }

  /** The exact keepalive, which the runtime answers without waking your Sylo. One at a time, so every pong is accounted for. */
  keepalive(): Step {
    if (this.#phase === "open" && this.#pingsInFlight === 0) {
      this.#pingsInFlight = 1;
      this.#frames.push(PING_WIRE);
    }
    return this.#step();
  }

  /**
   * The keepalive with a barrier behind it: the runtime answers the first, and your Sylo itself the second, after every frame this connection sent
   * before it (rule 48), so the second pong says the object still takes this connection's frames. Only when no ping is out, as the keepalive.
   */
  probe(): Step {
    if (this.#phase === "open" && this.#pingsInFlight === 0) {
      this.#pingsInFlight = 2;
      this.#frames.push(PING_WIRE, BARRIER_WIRE);
    }
    return this.#step();
  }

  /** The answer to a `messages_around` this connection sent; one it didn't ask for, or asked for already answered, is dropped (rule 388). */
  #messagesPage(frame: MessagesPageFrame): void {
    if (!this.#aroundAsked.delete(frame.requestId)) {
      return;
    }
    this.#events.push(
      frame.code === undefined
        ? { kind: "messages_around", requestId: frame.requestId, outcome: "answered", page: frame }
        : { kind: "messages_around", requestId: frame.requestId, outcome: "refused", code: frame.code },
    );
  }

  /** The answer to a `messages_search` this connection sent; one it didn't ask for, or asked for already answered, is dropped (rule 509). */
  #searchPage(frame: SearchPageFrame): void {
    if (!this.#searchesAsked.delete(frame.requestId)) {
      return;
    }
    this.#events.push(
      frame.code === undefined
        ? { kind: "search", requestId: frame.requestId, outcome: "answered", page: frame }
        : { kind: "search", requestId: frame.requestId, outcome: "refused", code: frame.code },
    );
  }

  /** The answer to a `sparks_get` this connection sent; one it didn't ask for, or asked for already answered, is dropped (rule 576). */
  #sparks(frame: SparksFrame): void {
    if (this.#sparksAsked.delete(frame.requestId)) {
      this.#events.push({ kind: "sparks", requestId: frame.requestId, outcome: "answered", sparks: frame });
    }
  }

  /** The pictures held and their versions, told in a sync (rule 621). */
  #pictures(frame: PicturesFrame): void {
    this.#events.push({ kind: "pictures", held: frame.held });
  }

  /** A page's picture, told to every connection when it changes and to the one that asked for it (rule 622). */
  #picture(frame: PictureFrame): void {
    if (frame.key === undefined) {
      if (frame.subject !== undefined && frame.code !== undefined) {
        this.#events.push({ kind: "picture", subject: frame.subject, outcome: "refused", code: frame.code });
      }
    } else if (frame.code !== undefined) {
      this.#events.push({ kind: "picture", key: frame.key, outcome: "refused", code: frame.code });
    } else if (frame.data !== undefined && frame.version !== undefined) {
      this.#events.push({ kind: "picture", key: frame.key, outcome: "held", data: frame.data, version: frame.version });
    } else {
      this.#events.push({ kind: "picture", key: frame.key, outcome: "removed" });
    }
  }

  /** Notes the order the open kinds of frame are heard in, for `keepableOpen`. */
  #stampOpen(frame: ServerFrame): void {
    if (OPEN_KINDS.has(frame.type)) {
      this.#heardCount += 1;
      this.#heardAt.set(frame, this.#heardCount);
    }
  }

  #take(frame: ServerFrame): void {
    this.#stampOpen(frame);
    switch (frame.type) {
      case "welcome":
        this.#welcome(frame);
        break;
      case "home_move":
        this.#homeMove(frame);
        break;
      case "ack":
        this.#ack(frame);
        break;
      case "message_state":
        this.#events.push({ kind: "message_state", state: frame.state, seqs: frame.seqs });
        break;
      case "message":
        this.#message(frame);
        break;
      case "delta":
        this.#delta(frame);
        break;
      case "step":
        this.#events.push({ kind: "step", step: frame });
        break;
      case "presence":
        this.#setPresence(frame);
        break;
      case "run_start":
        this.#runStart(frame);
        break;
      case "run_update":
        this.#runUpdate(frame);
        break;
      case "run_step":
        this.#runStep(frame);
        break;
      case "run_end":
        this.#runEnd(frame);
        break;
      case "card":
        if (frame.kind === "choice") {
          this.#card(frame);
        } else if (frame.kind === "approval") {
          this.#approvalCard(frame);
        } else {
          this.#routineCard(frame);
        }
        break;
      case "approval_refused":
        this.#approvalRefused(frame);
        break;
      case "revise_result":
        this.#reviseResult(frame);
        break;
      case "error":
        this.#error(frame);
        break;
      case "pong":
        this.#pong();
        break;
      case "rekey":
        this.#rekey(frame);
        break;
      case "profile":
        this.#setServerProfile(frame);
        break;
      case "apps":
        this.#setServerApps(frame);
        break;
      case "builtin_skills":
        this.#builtinSkillsHeard = frame;
        this.#events.push({ kind: "builtin_skills", builtinSkills: frame });
        break;
      case "custom_proposed":
        this.#events.push({ kind: "custom_proposed", proposed: frame });
        break;
      case "custom_consent":
        this.#events.push({ kind: "custom_consent", consent: frame });
        break;
      case "uncensored":
        this.#uncensoredHeard = frame;
        this.#events.push({ kind: "uncensored", uncensored: frame });
        break;
      case "ghost_reply":
        this.#events.push({ kind: "ghost_reply", reply: frame });
        break;
      case "ghost_lost":
        this.#events.push({ kind: "ghost_lost", lost: frame });
        break;
      case "look_recipe_result":
        this.#events.push({ kind: "look_recipe", result: frame });
        break;
      case "bundles":
        this.#bundlesHeard = frame;
        this.#events.push({ kind: "bundles", bundles: frame });
        break;
      case "bundle_data":
        this.#events.push({ kind: "bundle_data", data: frame });
        break;
      case "hub_state":
        this.#events.push({ kind: "hub_state", state: frame });
        break;
      case "hub_data":
        this.#events.push({ kind: "hub_data", data: frame });
        break;
      case "app_result":
        this.#events.push({ kind: "app_result", result: frame });
        break;
      case "pod_logins":
        this.#podLoginsHeard = frame;
        this.#events.push({ kind: "pod_logins", podLogins: frame });
        break;
      case "pod_login_copy":
        this.#events.push({ kind: "pod_login_copy", copy: frame });
        break;
      case "contacts":
        this.#contactsHeard = frame;
        this.#events.push({ kind: "contacts", contacts: frame });
        break;
      case "contacts_page":
        this.#events.push({ kind: "contacts_page", page: frame });
        break;
      case "contacts_result":
        this.#events.push({ kind: "contacts_result", result: frame });
        break;
      case "request_card":
      case "request_answer":
      case "request_gone":
      case "request_result":
      case "requests_end":
      case "request_evidence":
        this.#events.push({ kind: "requests", frame });
        break;
      case "peer_result":
        this.#events.push({ kind: "peer_result", result: frame });
        break;
      case "peer_item":
        this.#events.push({ kind: "peer_item", item: frame });
        break;
      case "peer_items":
        this.#events.push({ kind: "peer_items", items: frame });
        break;
      case "app_grants":
        this.#grantsHeard = frame;
        this.#events.push({ kind: "app_grants", grants: frame });
        break;
      case "app_activity":
        this.#events.push({ kind: "app_activity", activity: frame });
        break;
      case "app_routines":
        this.#events.push({ kind: "app_routines", routines: frame });
        break;
      case "app_secrets":
        this.#events.push({ kind: "app_secrets", secrets: frame });
        break;
      case "prefs":
        this.#setServerPrefs(frame);
        break;
      case "thread_erased":
        this.#threadErased(frame);
        break;
      case "message_deleted":
        this.#messageDeleted(frame);
        break;
      case "history":
        this.#history(frame);
        break;
      case "reaction":
        this.#keptReaction(frame);
        break;
      case "remote_sessions":
      case "remote_lines":
      case "remote_result":
      case "remote_file_part":
      case "remote_folder":
      case "remote_file_found":
      case "remote_folder_list":
      case "remote_model_list":
      case "remote_setup_result":
      case "remote_moved":
      case "remote_marks":
        this.#remoteHeard(frame);
        break;
      case "hosts":
        this.#isSyncHeld = false;
        this.#setHosts(frame.hosts);
        break;
      case "thread":
        this.#keptThread(frame);
        break;
      case "chat":
        this.#keptEntries([frame]);
        this.#events.push({ kind: "chat", chat: frame });
        break;
      case "chats_page":
        this.#keptEntries(frame.entries);
        this.#events.push({ kind: "chats_page", page: frame });
        break;
      case "intent_request":
        this.#intentRequest(frame);
        break;
      case "task_key":
        this.#events.push({ kind: "task_key", key: frame });
        break;
      case "account_consent":
        this.#events.push({ kind: "account_consent", consent: frame });
        break;
      case "account_result":
        this.#events.push({ kind: "account_result", result: frame });
        break;
      case "permissions_result":
        this.#events.push({ kind: "permissions_result", result: frame });
        break;
      case "preapproval_result":
        this.#events.push({ kind: "preapproval_result", result: frame });
        break;
      case "preapprovals":
        this.#events.push({ kind: "preapprovals", items: frame.items });
        break;
      case "held":
        this.#events.push({ kind: "held", held: frame });
        break;
      case "connectors":
        this.#connectors = frame.connectors;
        this.#catalogue = frame.catalogue;
        this.#events.push({ kind: "connectors", connectors: frame.connectors, ...(frame.catalogue === undefined ? {} : { catalogue: frame.catalogue }) });
        break;
      case "connections_held":
        this.#heldConnections = frame;
        this.#events.push({ kind: "connections_held", held: frame });
        break;
      case "routine_refused":
        this.#routineRefused(frame);
        break;
      case "routine_run_result":
        this.#routineRan(frame);
        break;
      case "routine_run_end":
        this.#events.push({ kind: "routine_run_end", routine: frame.routine, ended: frame.ended, said: frame.said });
        break;
      case "routine_set_result":
        this.#routineSet(frame);
        break;
      case "dream_answer_result":
        this.#dreamResult(frame);
        break;
      case "pages_rebuild_result":
        this.#rebuildResult(frame);
        break;
      case "watch_result":
        // Only a connection below `LOOK_MINOR` asks with `watch_set`; this session never does.
        break;
      case "model_settings":
        this.#model = frame;
        this.#events.push({ kind: "model_settings" });
        break;
      case "model_result":
        this.#modelResult(frame);
        break;
      case "model_link":
        this.#modelLink(frame);
        break;
      case "routines":
        this.#setRoutines(frame);
        break;
      case "notes":
        this.#notesFrame(frame);
        break;
      case "notes_page":
        this.#notesPage(frame);
        break;
      case "note":
        this.#events.push({ kind: "note", note: frame, store: this.#held.store });
        if (this.#held.apply(frame)) {
          this.#events.push({ kind: "notes" });
        }
        break;
      case "note_result":
        this.#noteResult(frame);
        break;
      case "source_import_result":
        this.#sourceImportResult(frame);
        break;
      case "keeping":
        this.#keepingFrame(frame);
        break;
      case "keeping_result":
        this.#keepingResult(frame);
        break;
      case "pages":
        this.#pages.pagesFrame(frame);
        break;
      case "pages_page":
        this.#pages.pagesPage(frame);
        break;
      case "page":
        this.#pages.page(frame);
        break;
      case "page_article":
        this.#pages.pageArticle(frame);
        break;
      case "page_receipt":
        // Told live once; a sync tells it again as a `receipt` (rules 860 to 866).
        this.#events.push({ kind: "page_receipt", receipt: frame, store: this.#held.store });
        break;
      case "receipt":
        this.#events.push({ kind: "receipt", receipt: frame, store: this.#held.store });
        break;
      case "page_result":
        this.#pages.pageResult(frame);
        break;
      case "sources":
        this.#sources.sourcesFrame(frame);
        break;
      case "sources_page":
        this.#sources.sourcesPage(frame);
        break;
      case "source":
        this.#sources.source(frame);
        // A source deleted takes the quotes of its citations with it, wherever they are held (rules 369 and 466).
        if (frame.state === "deleted" && this.#held.dropQuotes(frame.source)) {
          this.#events.push({ kind: "notes" });
        }
        break;
      case "source_view":
        this.#sources.sourceView(frame);
        break;
      case "autonomy":
        this.#autonomyFrame(frame);
        break;
      case "autonomy_result":
        this.#autonomyResult(frame);
        break;
      case "confirm_card":
        this.#confirmCard(frame);
        break;
      case "diagnostics":
        // One this connection didn't ask for, or asked for already answered, is dropped (rule 167).
        if (this.#diagnosticsAsked.delete(frame.requestId)) {
          this.#events.push({ kind: "diagnostics", requestId: frame.requestId, outcome: "answered", diagnostics: frame });
        }
        break;
      case "messages_page":
        this.#messagesPage(frame);
        break;
      case "sparks":
        this.#sparks(frame);
        break;
      case "picture":
        this.#picture(frame);
        break;
      case "thumb":
        this.#thumb(frame);
        break;
      case "still":
        this.#still(frame);
        break;
      case "still_none":
        this.#stillNone(frame);
        break;
      case "pictures":
        this.#pictures(frame);
        break;
      case "search_page":
        this.#searchPage(frame);
        break;
      case "voice_result":
        this.#voice.resultFrame(frame);
        break;
      case "voice_text":
        this.#voice.textFrame(frame);
        break;
      case "voice_audio":
        this.#voice.audioFrame(frame);
        break;
      case "journal":
        this.#journalFrame(frame);
        break;
      case "journal_entry":
        this.#events.push({ kind: "journal_entry", entry: frame.entry });
        break;
      case "journal_summary":
        this.#events.push({ kind: "journal_summary", day: frame.day, summary: frame.summary, at: frame.at });
        break;
      case "journal_changed":
        this.#events.push({ kind: "journal_changed", days: frame.days, periods: frame.periods });
        break;
      case "journal_page":
      case "journal_items":
      case "journal_period":
      case "run_detail":
      case "browser_tasks":
      case "activity_page":
      case "client_log_page":
      case "know_how":
      case "journal_result":
        this.#journalAnswer(frame);
        break;
      case "details":
        this.#detailsAnswer(frame);
        break;
      case "artifact":
        this.#events.push({ kind: "artifact", artifact: frame.artifact });
        break;
      case "artifact_gone":
        this.#events.push({ kind: "artifact_gone", id: frame.id });
        break;
      case "artifacts_page":
        this.#artifactPage(frame);
        break;
      case "artifact_body":
        this.#artifactBody(frame);
        break;
      case "artifact_result":
        this.#artifactResult(frame);
        break;
      case "stickers":
        this.#stickersFrame(frame);
        break;
      case "sticker_result":
        this.#stickerResult(frame);
        break;
      case "feed":
        this.#feed.feedFrame(frame);
        break;
      case "feed_brief":
        this.#feed.briefFrame(frame);
        break;
      case "feed_page":
        this.#feed.pageFrame(frame);
        break;
      case "feed_post":
        this.#feed.postFrame(frame);
        break;
      case "feed_result":
        this.#feed.resultFrame(frame);
        break;
      case "ideas":
        this.#ideas.ideasFrame(frame);
        break;
      case "idea_result":
        this.#ideas.resultFrame(frame);
        break;
      case "feed_media":
        this.#feed.mediaFrame(frame);
        break;
      case "file":
        this.#files.fileFrame(frame);
        break;
      case "file_gone":
        this.#files.goneFrame(frame);
        break;
      case "folder":
        this.#files.folderFrame(frame);
        break;
      case "folder_gone":
        this.#files.folderGoneFrame(frame);
        break;
      case "files_page":
        this.#files.pageFrame(frame);
        break;
      case "file_body":
        this.#files.bodyFrame(frame);
        break;
      case "file_put_ack":
        this.#files.ackFrame(frame);
        break;
      case "files_result":
        this.#files.resultFrame(frame);
        break;
      case "locked_page":
        this.#locked.pageFrame(frame);
        break;
      case "lock_pw_result":
        this.#locked.pwResultFrame(frame);
        break;
      case "lock_open_request":
        this.#locked.openRequestFrame(frame);
        break;
      case "lock_put_request":
        this.#locked.putRequestFrame(frame);
        break;
      case "usage":
        this.#files.usageFrame(frame);
        break;
      case "music_page":
      case "music_track":
      case "music_gone":
      case "playlist":
      case "playlist_gone":
      case "music_job":
      case "music_result":
        this.#events.push({ kind: "music", frame });
        break;
      case "attach_result":
        this.#attachments.resultFrame(frame);
        break;
      case "attach_body":
        this.#attachments.bodyFrame(frame);
        break;
      case "todos":
        this.#todosFrame(frame);
        break;
      case "todo_result":
        this.#todoResult(frame);
        break;
      case "reminders":
        this.#reminders = frame;
        this.#events.push({ kind: "reminders" });
        break;
      case "companion_refused":
        this.#companionRefused(frame.code);
        break;
      case "companion_end":
        this.#companionEnded(frame.reason);
        break;
      case "devices":
        this.#devicesFrame(frame);
        break;
      case "device_removed":
        this.#deviceRemoved(frame);
        break;
      case "onboarding":
        this.#onboarding = frame;
        this.#events.push({ kind: "onboarding" });
        break;
      case "onboarding_result":
        this.#onboardingResult(frame);
        break;
      case "view_offer":
        this.#viewOffer(frame);
        break;
      case "view_refused":
      case "view_end":
        this.#viewAnswer(frame);
        break;
      case "signin":
        this.#signinFrame(frame);
        break;
      case "vault_request":
        this.#vaultRequestFrame(frame);
        break;
      case "signin_mail":
        this.#signinMailFrame(frame);
        break;
      case "pay":
        this.#pays.payFrame(frame);
        break;
      case "call":
        this.#calls.callFrame(frame);
        break;
      case "call_line":
        this.#calls.callLineFrame(frame);
        break;
      case "call_result":
        this.#callResult(frame);
        break;
      case "calls_page":
        this.#keptCalls.callsPageFrame(frame);
        break;
      case "call_record":
        this.#keptCalls.callRecordFrame(frame);
        break;
      case "call_settings":
        this.#keptCalls.callSettingsFrame(frame);
        break;
      case "call_settings_result":
        this.#keptCalls.callSettingsResultFrame(frame);
        break;
      case "voice_clone":
        this.#keptCalls.voiceCloneFrame(frame);
        break;
      case "voice_clone_result":
        this.#keptCalls.voiceCloneResultFrame(frame);
        break;
      case "envelope":
        this.#keptCalls.envelopeFrame(frame);
        break;
      case "envelope_result":
        this.#keptCalls.envelopeResultFrame(frame);
        break;
      case "call_gone":
        this.#calls.callGoneFrame(frame);
        break;
      case "call_listen_offer":
        this.#calls.callListenOfferFrame(frame);
        break;
      case "call_listen_end":
        this.#calls.callListenEndFrame(frame);
        break;
      case "pay_request":
        this.#pays.payRequestFrame(frame);
        break;
      case "pay_refused":
        this.#pays.payRefusedFrame(frame);
        break;
      case "pay_stop":
        this.#pays.payStopFrame(frame);
        break;
      case "pay_waiting":
        this.#pays.payWaitingFrame(frame);
        break;
      case "greeting_result":
        // One this connection didn't send, or already answered, is dropped (rule 213).
        if (this.#greetsAsked.delete(frame.opId)) {
          this.#events.push({ kind: "greeting", opId: frame.opId, outcome: frame.outcome, ...(frame.code === undefined ? {} : { code: frame.code }) });
        }
        break;
    }
  }

  /** A call op's answer (rule 708): to a history op, or else to a note, an End or a listen-in; each holder knows its own `opId`s. */
  #callResult(frame: CallResultFrame): void {
    if (!this.#keptCalls.callResultFrame(frame)) {
      this.#calls.callResultFrame(frame);
    }
  }

  /** A refusal of a `view_open` this connection sent (rule 338), or the end of a view it holds (rule 343); any other is dropped. */
  #viewAnswer(frame: ViewRefusedFrame | ViewEndFrame): void {
    if (frame.type === "view_refused") {
      if (this.#viewsAsked.delete(frame.requestId)) {
        this.#events.push({
          kind: "view",
          requestId: frame.requestId,
          outcome: "refused",
          code: frame.code,
          ...(frame.reason === undefined ? {} : { reason: frame.reason }),
        });
      }
    } else if (this.#views.delete(frame.view)) {
      this.#events.push({ kind: "view_end", view: frame.view, reason: frame.reason });
    }
  }

  /** The connection closed: a request waiting is offline, and your Sylo ends every view it opened, saying nothing (rule 343). */
  #dropViews(): void {
    for (const requestId of this.#viewsAsked) {
      this.#events.push({ kind: "view", requestId, outcome: "offline" });
    }
    this.#viewsAsked.clear();
    for (const view of this.#views) {
      this.#events.push({ kind: "view_end", view, reason: "lost" });
    }
    this.#views.clear();
  }

  /** The offer for a `view_open` this connection sent (rule 339); one it didn't ask for, or asked for already answered, is dropped. */
  #viewOffer(frame: ViewOfferFrame): void {
    if (!this.#viewsAsked.delete(frame.requestId)) {
      return;
    }
    this.#views.add(frame.view);
    const { view, runId, session, expires, ice, iceExpires, sealed, hands, pictures } = frame;
    this.#events.push({
      kind: "view",
      requestId: frame.requestId,
      outcome: "offered",
      offer: {
        view,
        runId,
        session,
        expires,
        ice,
        iceExpires,
        ...(sealed === true ? { sealed } : {}),
        ...(hands === undefined ? {} : { hands }),
        ...(pictures === true ? { pictures } : {}),
      },
    });
  }

  /** A sign-in request as it opened or changed (rules 591 and 596): held while open or filling; a companion's connection takes none (rule 599). */
  #signinFrame(frame: SigninFrame): void {
    if (this.#isCompanion) {
      return;
    }
    this.#announced.add(`signin ${frame.requestId}`);
    if (frame.state === "open" || frame.state === "filling") {
      this.#signins.set(frame.requestId, frame);
    } else {
      this.#signins.delete(frame.requestId);
    }
    if (frame.state !== "open") {
      this.#signinReplies.delete(frame.requestId);
    }
    this.#events.push({ kind: "signin", request: frame });
  }

  /** A request of your Sylo's to change the vault or the level (rule 820); a companion's connection gets none, and drops one that came. */
  #vaultRequestFrame(frame: VaultRequestFrame): void {
    if (this.#isCompanion) {
      return;
    }
    this.#announced.add(`vault ${frame.requestId}`);
    if (frame.state === "open") {
      if (this.#vaultRequests.has(frame.requestId)) {
        return;
      }
      this.#vaultRequests.set(frame.requestId, frame);
    } else {
      this.#vaultRequests.delete(frame.requestId);
      this.#vaultAnswers.delete(frame.requestId);
    }
    this.#events.push({ kind: "vault_request", request: frame });
  }

  /** Whether this connection carries your Sylo's requests to change the vault or the level: a full device's of minor 83 or more (rule 824). */
  get takesVaultRequests(): boolean {
    return this.#phase === "open" && this.#minor >= VAULT_REQUEST_MINOR && !this.#isCompanion;
  }

  /** Your Sylo's open requests to change the vault or the level, by `requestId` (rule 820). */
  get vaultRequests(): ReadonlyMap<string, VaultRequestFrame> {
    return this.#vaultRequests;
  }

  /**
   * Answers open request `requestId` (rule 822): `done` once this device wrote what it asked for, after the person's own check here,
   * `declined` for their no, or `unable` when this device has no passkey check to confirm it with. Nothing else goes with it: never what they typed. Sent now on an open connection, and again after each sync that
   * still shows the request open.
   */
  answerVaultRequest(requestId: string, outcome: VaultAnswerFrame["outcome"]): Step {
    if (!this.#queueVaultAnswer(requestId, outcome)) {
      this.#events.push({ kind: "not_sent", problem: "no_card" });
    }
    return this.#step();
  }

  /** Queues the answer on an open connection, remembering it to send again; false when the request is not held or this is a companion's connection. */
  #queueVaultAnswer(requestId: string, outcome: VaultAnswerFrame["outcome"]): boolean {
    if (!this.#vaultRequests.has(requestId) || this.#isCompanion) {
      return false;
    }
    const frame: VaultAnswerFrame = { type: "vault_answer", requestId, outcome };
    this.#vaultAnswers.set(requestId, frame);
    if (this.takesVaultRequests) {
      this.#frames.push(encodeClientFrame(frame));
    }
    return true;
  }

  /**
   * The person passed the device's own check for the making of a login (`vault_make`): the device signs a `logins` sub-intent for this connection, sends it, then answers
   * `done`, in that order, so your Sylo holds `logins` when it hears the answer. It answers `unable` when no sub-intent can be signed, which leaves the card open for another
   * device. Never called but after the check (`ChatStore.grantLogins`); a request that is not an open make, or a companion, sends nothing.
   */
  grantVaultMake(requestId: string): Step {
    const request = this.#vaultRequests.get(requestId);
    const activationKey = this.#activationKey;
    if (
      request?.state !== "open" ||
      request.ask.what !== "login" ||
      request.ask.op !== "make" ||
      this.#isCompanion ||
      activationKey === undefined ||
      !this.takesVaultRequests
    ) {
      this.#events.push({ kind: "not_sent", problem: "no_card" });
      return this.#step();
    }
    const unable = () => void this.#queueVaultAnswer(requestId, "unable");
    const asked = this.#signer?.subIntent?.(activationKey, "logins", true);
    if (asked === undefined) {
      unable();
      return this.#step();
    }
    this.#whenSigned(
      asked,
      (subIntent) => {
        if (subIntent === undefined) {
          unable();
          return;
        }
        this.#frames.push(encodeClientFrame(subIntent));
        this.#queueVaultAnswer(requestId, "done");
      },
      unable,
    );
    return this.#step();
  }

  /** Sends again each answer to a request the sync still shows open; one whose request it no longer shows goes with it (rule 822). */
  #sendVaultAnswers(): void {
    for (const [requestId, frame] of this.#vaultAnswers) {
      if (this.#vaultRequests.has(requestId) && this.takesVaultRequests) {
        this.#frames.push(encodeClientFrame(frame));
      } else {
        this.#vaultAnswers.delete(requestId);
      }
    }
  }

  /** How your Sylo's look for an emailed code goes (rule 739), for a request this device holds; a companion's connection gets none (rule 743). */
  #signinMailFrame(frame: SigninMailServerFrame): void {
    if (!this.#isCompanion && this.#signins.has(frame.requestId)) {
      this.#events.push({ kind: "signin_mail", requestId: frame.requestId, state: frame.state });
    }
  }

  /** The answer to a skip this device sent; one it didn't send, or already had answered, is dropped (rule 290). */
  #onboardingResult(frame: OnboardingResultFrame): void {
    if (this.#onboardingAsked.delete(frame.opId)) {
      this.#events.push({ kind: "onboarding_answer", opId: frame.opId, outcome: frame.outcome, ...(frame.code === undefined ? {} : { code: frame.code }) });
    }
  }

  /** Asks for the newest page; the notes held, if any, are stale until it comes. */
  #askList(): void {
    this.#listRequest = this.#newId();
    this.#moreRequest = undefined;
    this.#notesStale = this.#held.listed;
    this.#frames.push(encodeClientFrame({ type: "notes_list", requestId: this.#listRequest }));
  }

  /**
   * Your Sylo's `notes`, in the sync or after a change (rules 138 and 139): another store's drops all that is held; one that doesn't follow
   * the last one read says a change was missed, so the list is asked for again.
   */
  #notesFrame(frame: NotesFrame): void {
    const held = this.#held;
    this.#notesHeard = true;
    this.#notesLocked = false;
    if (held.store !== frame.store) {
      this.#newStore(frame.store);
    }
    const follows = frame.after !== undefined && frame.after === held.changed;
    const missed = !follows && frame.changed !== held.changed;
    if (frame.removed !== undefined) {
      held.remove(frame.removed);
    }
    held.changed = frame.changed;
    held.count = frame.count;
    // A list already on its way was made after whatever this frame follows: it holds it. One your Sylo refused for now waits for the screen.
    if (this.#notesWanted && !this.#notesBusy && this.#listRequest === undefined && (!held.listed || missed)) {
      this.#askList();
    }
    // What a removal for good took is passed on, list or no list: something else may show a note that went (rule 175).
    const { removed } = frame;
    if (removed === undefined) {
      this.#events.push({ kind: "notes" });
    } else if ("source" in removed) {
      this.#events.push({ kind: "notes", forgotten: removed, store: frame.store });
    } else {
      this.#events.push({ kind: "notes", removed, store: frame.store });
    }
  }

  /** Notes are held under `store` from now on: those of another, and the ops that name one of them, are dropped (rule 138). */
  #newStore(store: string): void {
    if (this.#held.store === undefined) {
      this.#held.store = store;
      return;
    }
    this.#held.drop(store);
    this.#notesStale = false;
    this.#moreRequest = undefined;
    for (const [opId, op] of this.#noteOps) {
      if (namesNote(op.frame)) {
        this.#noteOps.delete(opId);
        this.#events.push({ kind: "note_result", opId, outcome: "refused", code: "stale" });
      }
    }
  }

  /** A page of the list asked for last, or of the next page asked for; any other is dropped (rule 140). */
  #notesPage(frame: NotesPageFrame): void {
    if (frame.requestId === this.#listRequest) {
      this.#listRequest = undefined;
      this.#notesLocked = frame.code === "no_keys";
      this.#notesBusy = frame.code !== undefined && frame.code !== "no_keys";
      if (frame.store !== undefined) {
        if (frame.store !== this.#held.store) {
          this.#newStore(frame.store);
        }
        this.#held.takeFirst(frame.notes, frame.more);
        this.#notesStale = false;
      }
    } else if (frame.requestId === this.#moreRequest?.id) {
      const { before } = this.#moreRequest;
      this.#moreRequest = undefined;
      if (frame.store !== undefined && frame.store === this.#held.store) {
        this.#held.takeNext(frame.notes, frame.more, before);
      } else if (frame.code === "stale" && this.takesNotes) {
        this.#askList();
      }
    } else {
      return;
    }
    this.#events.push({ kind: "notes" });
  }

  /** What an op that was never answered is told as: a part of a paste has its own kind of result (rule 450), every other op a `note_result`. */
  #unanswered(opId: string, frame: NoteOrSourceOpFrame, outcome: "offline" | "unknown"): ChatEvent {
    return frame.type === "source_import"
      ? { kind: "source_import_result", opId, outcome, import: frame.import, part: frame.part }
      : { kind: "note_result", opId, outcome };
  }

  /** The answer to a part of a paste this device keeps (rule 450); as an op's, one it doesn't keep is dropped and `no_keys` keeps it for when keys come. */
  #sourceImportResult(frame: SourceImportResultFrame): void {
    const op = this.#noteOps.get(frame.opId);
    const { type: _, ...result } = frame;
    if (op === undefined) {
      if (this.#givenUp.delete(frame.opId)) {
        this.#events.push({ kind: "source_import_result", ...result });
      }
      return;
    }
    if (frame.code === "no_keys") {
      op.waiting = "keys";
      this.#events.push({ kind: "notes" });
      return;
    }
    this.#noteOps.delete(frame.opId);
    const which = op.frame.type === "source_import" ? { import: op.frame.import, part: op.frame.part } : {};
    this.#events.push({ kind: "source_import_result", ...result, ...which }, { kind: "notes" });
  }

  /** The answer to an op this device keeps; one it doesn't keep is dropped. `no_keys` keeps the op for when keys come (rule 149). */
  #noteResult(frame: NoteResultFrame): void {
    const op = this.#noteOps.get(frame.opId);
    if (op === undefined) {
      // The answer to an op given up at its time, on the connection it last went on: told as it is, with nothing of the op kept (rule 174).
      if (this.#givenUp.delete(frame.opId)) {
        const { type: _, ...late } = frame;
        this.#events.push({ kind: "note_result", ...late });
      }
      return;
    }
    if (frame.code === "no_keys") {
      op.waiting = "keys";
      this.#events.push({ kind: "notes" });
      return;
    }
    this.#noteOps.delete(frame.opId);
    const { type: _, ...result } = frame;
    this.#events.push({ kind: "note_result", ...result }, { kind: "notes" });
    // Your Sylo holds another store than this client names: the newest page says which (rule 138).
    if (frame.code === "stale" && this.#notesWanted && this.takesNotes && this.#listRequest === undefined) {
      this.#askList();
    }
  }

  /**
   * Keys may have come (rule 149): the ops your Sylo answered `no_keys` go again, once after a session this device sent, and whenever your
   * Sylo wakes; a list it refused for the same reason is asked for again when it wakes. An op past the time its sender set does not go.
   */
  #keysMayHaveCome(how: "session" | "awake"): void {
    this.#resendForKeys(how);
    this.#keepingSetsAgain(how);
    this.#pages.keysMayHaveCome(how);
    this.#feed.keysMayHaveCome(how);
    this.#ideas.keysMayHaveCome(how);
    if (how === "session") {
      this.#voice.keysMayHaveCome();
    }
    this.#sources.keysMayHaveCome(how);
    this.#autonomySetsAgain(how);
    if (!this.takesNotes) {
      return;
    }
    const now = this.#now();
    for (const op of this.#noteOps.values()) {
      // One whose own time has come is never sent again, keys or no keys: it is given up as this input ends (rule 174).
      const due = op.giveUpAt !== undefined && now >= op.giveUpAt;
      const sent = this.#onWire(op.frame);
      if (!due && sent !== undefined && op.waiting === "keys" && !(how === "session" && op.triedSession)) {
        op.waiting = "result";
        op.triedSession ||= how === "session";
        this.#frames.push(sent);
      }
    }
    if (how === "awake" && this.#notesWanted && this.#notesLocked && this.#listRequest === undefined) {
      this.#notesLocked = false;
      this.#askList();
    }
  }

  /**
   * After a `welcome` (rule 148): each op kept goes again in the order made, to a Sylo that takes notes; one first sent 12 hours ago or more,
   * and every one when this Sylo takes none, is given up as `unknown`. A Sylo that takes no notes has none this client may show (rule 152).
   */
  #resendNoteOps(): void {
    this.#notesHeard = false;
    this.#notesLocked = false;
    this.#notesBusy = false;
    this.#listRequest = undefined;
    this.#moreRequest = undefined;
    const takes = this.#minor >= NOTES_MINOR;
    const now = this.#now();
    for (const [opId, op] of this.#noteOps) {
      // One whose own time has come goes the same way, and is never sent on this connection (rule 174).
      const due = op.giveUpAt !== undefined && now >= op.giveUpAt;
      // An edit of subjects alone, kept from a connection that took them, has nothing to send on one that doesn't (rule 184).
      const sent = takes ? this.#onWire(op.frame) : undefined;
      if (sent === undefined || due || now - op.sentAt >= NOTE_OP_GIVE_UP_MS) {
        this.#noteOps.delete(opId);
        this.#events.push(this.#unanswered(opId, op.frame, "unknown"));
        continue;
      }
      op.waiting = "result";
      op.triedSession = false;
      this.#frames.push(sent);
    }
    if (!takes) {
      this.#held.drop(undefined);
      this.#notesStale = false;
    }
    if (this.#notesWanted) {
      this.#events.push({ kind: "notes" });
    }
  }

  /**
   * Your Sylo refused the companion's proof (rule 251) and closes the connection. `unavailable` passes (the key-release Worker couldn't be
   * reached): the browser tries again, waiting longer each time. Any other code won't pass on another try, and ends the login.
   */
  #companionRefused(code: string): void {
    if (!this.#isCompanion) {
      return;
    }
    if (code !== "unavailable") {
      this.#hasEnded = true;
    }
    this.#events.push({ kind: "companion_refused", code });
  }

  /** The grant a companion's connection was opened under ended (rule 255). */
  #companionEnded(reason: CompanionEndReason): void {
    if (this.#isCompanion) {
      this.#hasEnded = true;
      this.#events.push({ kind: "companion_end", reason });
    }
  }

  /** The device list (rule 256), never a companion's (rule 254): a list sent to one is dropped. */
  #devicesFrame(frame: DevicesFrame): void {
    if (!this.#isCompanion) {
      this.#devices = frame;
      this.#events.push({ kind: "devices", devices: frame });
    }
  }

  /** This device was removed (rule 258): it names the device whose session intents this connection sent, which a companion never sends. */
  #deviceRemoved(frame: DeviceRemovedFrame): void {
    if (!this.#isCompanion) {
      this.#hasEnded = true;
      this.#events.push({ kind: "device_removed", removed: frame });
    }
  }

  /** What only a full device sends, which a companion's connection refuses (rule 253): told as your Sylo would refuse it, and never sent. */
  #deviceOnly(): boolean {
    if (this.#isCompanion) {
      this.#events.push({ kind: "refused", code: "device_required" });
    }
    return this.#isCompanion;
  }

  /** Answers an open request it hasn't answered on this connection with a sub-intent, when the device signs one for its scope (rule 103). */
  #intentRequest(frame: IntentRequestFrame): void {
    if (isPeersReason(frame.reason)) {
      if (frame.state === "open") {
        this.#peersRequests.set(frame.reason, frame);
      } else if (this.#peersRequests.get(frame.reason)?.requestId === frame.requestId) {
        this.#peersRequests.delete(frame.reason);
      }
    }
    this.#answerRequest(frame);
    this.#events.push({ kind: "intent_request", request: frame });
  }

  /**
   * Offers the device again the open requests for the `peers` secret it hasn't signed for on this connection (rule 1170): the person acted, the app came to
   * the front, or a wait of the device's own is over. Whether it signs is still its own to decide.
   */
  answerPeers(): Step {
    for (const request of this.#peersRequests.values()) {
      this.#answerRequest(request);
    }
    return this.#step();
  }

  #answerRequest(frame: IntentRequestFrame): void {
    const activationKey = this.#activationKey;
    const reason = isPeersReason(frame.reason) ? frame.reason : undefined;
    if (frame.state === "open" && activationKey !== undefined && !this.#isCompanion && !this.#answeredRequests.has(frame.requestId)) {
      const asked =
        reason === undefined ? this.#signer?.subIntent?.(activationKey, frame.scope) : this.#signer?.subIntent?.(activationKey, frame.scope, undefined, reason);
      if (asked !== undefined) {
        // Marked at once, so a request told again while the signature is on its way isn't signed twice; unmarked when no sub-intent comes of it.
        this.#answeredRequests.add(frame.requestId);
        const unmark = () => void this.#answeredRequests.delete(frame.requestId);
        this.#whenSigned(
          asked,
          (subIntent) => {
            if (subIntent === undefined) {
              unmark();
            } else {
              this.#frames.push(encodeClientFrame(reason === undefined ? subIntent : { ...subIntent, reason }));
            }
          },
          unmark,
        );
      }
    }
  }

  #welcome(frame: WelcomeFrame): void {
    // A companion's first welcome, which says nothing of the transcript before its proof (rule 250): only a companion saying hello reads it.
    if (frame.challenge !== undefined || frame.latestSeq === undefined) {
      if (this.#isCompanion && this.#phase === "hello") {
        this.#challenged(frame);
      }
      return;
    }
    if (!this.#opens(frame)) {
      return;
    }
    // A client ahead of the transcript holds one your Sylo no longer has, and replays it from the start (rule 41).
    const isReset = this.#helloAfterSeq > frame.latestSeq;
    if (isReset) {
      this.#highestSeq = 0;
      // The messages they were on are gone with the transcript (rule 72).
      this.#reacting.clear();
    }
    // Only a replay that may have hit its limit can leave messages out; within it, a skipped seq was erased (rule 40).
    this.#syncFrom = this.#highestSeq;
    this.#replayMayLack = frame.latestSeq - this.#highestSeq > REPLAY_LIMIT;
    this.#phase = "open";
    this.#hasWelcomed = true;
    this.#streams.clear();
    this.#announced.clear();
    this.#heardPresence = undefined;
    // The sync says it again while the history lags (rule 67).
    this.#historyLagging = false;
    this.#activationKey = frame.activationKey;
    this.#needsSession = false;
    this.#minor = frame.minor;
    this.#settledCaps = new Set(frame.caps ?? []);
    // A Sylo that doesn't say speaks the connection's minor and no newer: the lower of its own and this client's (rule 10).
    this.#serverMinor = frame.serverMinor ?? frame.minor;
    this.#helloRefused = false;
    this.#isSyncHeld = frame.activationKey !== undefined && frame.minor >= 1;
    this.#answeredRequests.clear();
    this.#peersRequests.clear();
    this.#events.push({ kind: "welcome", latestSeq: frame.latestSeq, isReset });
    // A Sylo of minor 0 lists no hosts; one that takes them lists them in the sync, so a list already on screen stays until then.
    if (frame.minor < 1) {
      this.#setHosts([]);
    }
    if (this.#isCompanion) {
      // The proof passed and the sync follows: the barrier goes first, so its pong comes once the sync is over. A companion signs no session.
      this.#pingsInFlight += 1;
      this.#frames.push(BARRIER_WIRE);
    } else if (frame.activationKey !== undefined) {
      // A sealed Sylo's keys come first, so what was waiting goes to a Sylo that can read it.
      this.#sign(frame.activationKey);
    }
    this.#opened();
  }

  /**
   * A companion's first `welcome` (rule 250): it waits for the proof, sending nothing else. One without an activation key to prove for comes
   * from a Sylo that takes no companion.
   */
  #challenged(frame: WelcomeFrame): void {
    if (frame.challenge === undefined || frame.activationKey === undefined) {
      this.#takesNoCompanion();
      return;
    }
    this.#phase = "proving";
    this.#challenge = frame.challenge;
    this.#events.push({ kind: "challenge", activationKey: frame.activationKey, challenge: frame.challenge });
  }

  /**
   * Whether a `welcome` opens the connection. A companion's opens only after its proof (rule 251): one before it is a Sylo that takes no companion now. A
   * proven connection's opens only once the server proved it (rule 1169): nothing is sent, signed or kept of one that didn't prove.
   */
  #opens(frame: WelcomeFrame): boolean {
    if (this.#isCompanion && this.#phase !== "proven") {
      this.#takesNoCompanion();
      return false;
    }
    // the frame carries a proof only where it settled `server_proof` (frames.ts), so one that didn't is a welcome with none
    return this.#proven("welcome", frame.activationKey, frame.serverProof);
  }

  /** A `rekey` on an open connection: signed for once a proven connection's server proved it (rule 1169), and on every other connection as it comes. */
  #rekey(frame: RekeyFrame): void {
    if (this.#phase === "open" && this.#proven("rekey", frame.activationKey, frame.serverProof)) {
      this.#sign(frame.activationKey, () => this.#keysMayHaveCome("session"));
    }
  }

  /**
   * Whether a frame of a proven connection is proven for its activation key (rule 1169), by the core's check of its proof; true at once on every other
   * connection. A refusal is told, with the core's code; a refused `welcome` closes the connection and the session connects no more until it is started
   * again (`serverUnproven`), so it never goes on unproven.
   */
  #proven(kind: "welcome" | "rekey", activationKey: string | undefined, proof: string | undefined): boolean {
    const proofs = this.#serverProofs;
    if (!this.#serverProving || proofs === undefined) {
      return true;
    }
    let checked: { readonly ok: true } | { readonly ok: false; readonly code: string };
    if (this.#serverNonce === undefined) {
      // a proven connection the device drew no nonce for proves nothing, and is taken no more than one whose proof failed
      checked = { ok: false, code: "no_nonce" };
    } else {
      checked = activationKey === undefined || proof === undefined ? { ok: false, code: "missing" } : proofs.check(activationKey, proof);
    }
    if (checked.ok) {
      return true;
    }
    if (kind === "welcome") {
      this.#serverUnproven = checked.code;
    }
    this.#events.push({ kind: "server_unproven", frame: kind, code: checked.code });
    return false;
  }

  /** On a proven connection, the activation another connection's `welcome` named is forgotten: nothing is signed for it before this one's is proven. */
  #forgetUnproven(): void {
    if (this.#serverProving) {
      this.#activationKey = undefined;
    }
  }

  /** A Sylo that takes no companion here, an older one or one that keeps nothing sealed (rule 250): told as `unavailable`, tried again later. */
  #takesNoCompanion(): void {
    this.#events.push({ kind: "companion_refused", code: "unavailable" });
    this.#shouldReconnect = true;
  }

  /** The connection is open: what waited goes now, the person's messages first. */
  #opened(): void {
    for (const pending of this.#pending.values()) {
      this.#wire(pending);
    }
    // After the messages, so an erasure asked for after them takes them too.
    for (const thread of this.#erasing) {
      this.#frames.push(encodeClientFrame({ type: "erase_thread", thread }));
    }
    if (this.canDeleteMessages) {
      for (const seq of this.#deleting) {
        this.#frames.push(encodeClientFrame({ type: "delete_message", seq }));
      }
    }
    this.#resendNoteOps();
    this.#resendKeepingSets();
    if (this.#language !== undefined && speaks(this.speech, "reply_language")) {
      this.#frames.push(encodeClientFrame({ type: "language_set", tag: this.#language }));
    }
    if (this.#placePending !== undefined && !this.#isCompanion && this.#minor >= ROUTINE_SET_MINOR) {
      this.#frames.push(encodeClientFrame({ type: "place_set", ...(this.#placePending.text === undefined ? {} : { text: this.#placePending.text }) }));
    }
    this.#placePending = undefined;
    this.#pages.welcomed();
    this.#feed.welcomed();
    this.#ideas.welcomed();
    this.#pays.welcomed();
    this.#calls.welcomed();
    this.#keptCalls.welcomed();
    this.#voice.welcomed();
    this.#sources.welcomed();
    this.#resendAutonomySets();
    if (this.#thumbsOn && this.takesThumbs) {
      this.#frames.push(encodeClientFrame({ type: "thumbs", on: true }));
    }
    if (this.#hidden && this.takesVisibility) {
      this.#frames.push(encodeClientFrame({ type: "visibility", hidden: true }));
    }
    this.#sendMovesWaiting();
  }

  #ack(frame: AckFrame): void {
    // A repeated ack (rule 18) can come for a message the replay already settled.
    if (this.#pending.delete(frame.clientMessageId) || this.#voice.settled(frame.clientMessageId)) {
      this.#events.push({ kind: "acked", clientMessageId: frame.clientMessageId, seq: frame.seq });
    }
  }

  #message(frame: MessageFrame): void {
    let streamed: string | undefined;
    if (frame.from === "person") {
      this.#pending.delete(frame.clientMessageId);
      this.#voice.settled(frame.clientMessageId);
    } else {
      streamed = this.#streams.get(frame.messageId);
      this.#streams.delete(frame.messageId);
    }
    // A repeated seq is the same message (rule 21).
    if (frame.seq <= this.#highestSeq) {
      return;
    }
    if (this.#replayMayLack && frame.seq > this.#syncFrom + 1) {
      this.#events.push({ kind: "gap", missing: frame.seq - this.#syncFrom - 1, before: frame.seq });
    }
    this.#replayMayLack = false;
    this.#highestSeq = frame.seq;
    this.#events.push({ kind: "message", message: frame, ...(streamed === undefined ? {} : { streamed }) });
  }

  #delta(frame: DeltaFrame): void {
    const whose = { ...(frame.turn === undefined ? {} : { turn: frame.turn }), ...(frame.runId === undefined ? {} : { runId: frame.runId }) };
    this.#events.push({
      kind: "delta",
      messageId: frame.messageId,
      text: frame.text,
      ...(frame.replace === true ? { replace: true as const } : {}),
      ...threadOf(frame),
      ...whose,
    });
    if (frame.replace === true && frame.text === "") {
      // Taken back: nothing of it is on the screen any more, so the committed message is not compared with a stream.
      this.#streams.delete(frame.messageId);
      return;
    }
    const text = `${frame.replace === true ? "" : (this.#streams.get(frame.messageId) ?? "")}${frame.text}`;
    // Kept to compare with the committed text; a runaway stream keeps only its tail, which can't match a message within the limits anyway.
    this.#streams.set(frame.messageId, text.length > MAX_STREAM_LENGTH ? text.slice(-MAX_STREAM_LENGTH) : text);
    const oldest = this.#streams.keys().next().value;
    if (this.#streams.size > MAX_STREAMS && oldest !== undefined) {
      this.#streams.delete(oldest);
    }
  }

  #setPresence(frame: PresenceFrame): void {
    if (frame.state === "sleeping" && this.#heardPresence !== undefined && this.#heardPresence !== "sleeping") {
      this.#needsSession = true;
    }
    const woke = this.#heardPresence === "sleeping" && frame.state !== "sleeping";
    this.#heardPresence = frame.state;
    if (woke) {
      this.#keysMayHaveCome("awake");
    }
    const before = this.#presence;
    this.#presence = frame;
    if (before === undefined || before.state !== frame.state || before.label !== frame.label) {
      this.#events.push({ kind: "presence", presence: frame });
    }
  }

  #setServerApps(frame: AppsFrame): void {
    const before = this.#apps;
    this.#apps = frame;
    if (before === undefined || before.at !== frame.at || !sameRecord(before, frame) || JSON.stringify(before.hub) !== JSON.stringify(frame.hub)) {
      this.#events.push({ kind: "apps", apps: frame });
    }
    if (this.#wantedApps !== undefined && appsShown(this.#cappedFor(this.#wantedApps), frame)) {
      this.#wantedApps = undefined;
    }
  }

  /** A preference this device changed that the server doesn't show yet goes again, after a sync (rule 1000). */
  #sendWantedPrefs(): void {
    const wanted = this.#wantedPrefs;
    if (wanted !== undefined && !prefsShown(wanted, this.#prefs)) {
      this.#sendPrefs(wanted);
    }
  }

  #setServerPrefs(frame: PrefsFrame): void {
    const before = this.#prefs;
    this.#prefs = frame;
    if (
      before === undefined ||
      before.at !== frame.at ||
      before.mepediaGraph !== frame.mepediaGraph ||
      before.tasksAtOnce !== frame.tasksAtOnce ||
      before.remoteJournal !== frame.remoteJournal ||
      before.driveView !== frame.driveView
    ) {
      this.#events.push({ kind: "prefs", prefs: frame });
    }
    if (this.#wantedPrefs !== undefined && prefsShown(this.#wantedPrefs, frame)) {
      this.#wantedPrefs = undefined;
    }
  }

  #setServerProfile(frame: SyloProfileFrame): void {
    const before = this.#profile;
    this.#profile = frame;
    if (
      before?.name !== frame.name ||
      before.character !== frame.character ||
      before.personName !== frame.personName ||
      JSON.stringify(before.words) !== JSON.stringify(frame.words) ||
      before.personality !== frame.personality ||
      before.personalityDefault !== frame.personalityDefault
    ) {
      this.#events.push({ kind: "profile", profile: frame });
    }
    if (this.#wantedProfile !== undefined && this.#shows(this.#wantedProfile, frame)) {
      this.#wantedProfile = undefined;
    }
  }

  #threadErased(frame: ThreadErasedFrame): void {
    this.#erasing.delete(frame.thread);
    // Its title, pin and archive went with it (rule 93).
    this.#threadChanges.delete(frame.thread);
    this.#highestSeq = Math.max(this.#highestSeq, frame.seq);
    for (const [seq, entry] of this.#reacting) {
      if (entry.thread === frame.thread && seq < frame.seq) {
        this.#reacting.delete(seq);
      }
    }
    // A quote held for a fact is the person's words from a message of that thread, perhaps: none is shown until the list is current (rule 369).
    if (this.#held.dropQuotes()) {
      this.#events.push({ kind: "notes" });
    }
    this.#events.push({ kind: "erased", thread: frame.thread, seq: frame.seq });
  }

  #messageDeleted(frame: MessageDeletedFrame): void {
    this.#deleting.delete(frame.message);
    this.#reacting.delete(frame.message);
    this.#highestSeq = Math.max(this.#highestSeq, frame.seq);
    // A quote held for a fact may be the deleted message's words: none is shown until the list is current (rule 646).
    if (this.#held.dropQuotes()) {
      this.#events.push({ kind: "notes" });
    }
    this.#events.push({ kind: "message_deleted", message: frame.message, seq: frame.seq });
  }

  #keptReaction(frame: KeptReactionFrame): void {
    // Your Sylo's own is never this device's shown back, whatever its emoji: only a reaction without `from` is the person's (rule 124).
    if (frame.from !== undefined) {
      this.#events.push({ kind: "sylo_reaction", reaction: { ...frame, from: frame.from } });
      return;
    }
    // Both may be undefined: a reaction taken back here is shown back as one taken back.
    const entry = this.#reacting.get(frame.seq);
    if (entry !== undefined && entry.emoji === frame.emoji) {
      this.#reacting.delete(frame.seq);
    }
    this.#events.push({ kind: "reaction", reaction: frame });
  }

  /** Settles this device's changes to the side threads chat entries show (rule 1105), as `thread` does (rule 93); an entry of another kind settles none. */
  #keptEntries(entries: readonly ChatEntry[]): void {
    for (const entry of entries) {
      if (entry.kind === "side") {
        this.#keptThread(threadOfEntry(entry), false);
      }
    }
  }

  /** Settles this device's change to the thread `frame` shows (rule 93), and tells the list unless `tell` is false (a chat entry is told as one). */
  #keptThread(frame: ThreadFrame, tell = true): void {
    const wanted = this.#threadChanges.get(frame.thread);
    if (wanted !== undefined) {
      // What your Sylo shows of this device's change is settled; what it shows otherwise is another device's, and this one's is sent again.
      const left = threadMembers({
        ...(wanted.title === frame.title ? {} : { title: wanted.title }),
        ...(wanted.pinned === frame.pinned ? {} : { pinned: wanted.pinned }),
        ...(wanted.archived === frame.archived ? {} : { archived: wanted.archived }),
      });
      if (Object.keys(left).length === 0) {
        this.#threadChanges.delete(frame.thread);
      } else {
        this.#threadChanges.set(frame.thread, left);
      }
    }
    if (tell) {
      this.#events.push({ kind: "thread", thread: frame });
    }
  }

  #setHosts(listed: readonly ListedHost[]): void {
    // The box's own code host is the platform `cloud` (rule 887), which no screen of the app shows yet.
    const hosts = listed.some((host) => host.platform === "cloud") ? listed.filter((host) => host.platform !== "cloud") : listed;
    // Both came through the same decoder, so equal lists serialise alike.
    if (JSON.stringify(hosts) !== JSON.stringify(this.#hosts)) {
      this.#hosts = hosts;
      this.#events.push({ kind: "hosts", hosts });
    }
  }

  #toHost(hostId: string, action: "pause" | "forget"): Step {
    if (!ID_PATTERN.test(hostId)) {
      this.#events.push({ kind: "not_sent", problem: "malformed" });
    } else if (this.#phase !== "open" || this.#minor < 1) {
      this.#events.push({ kind: "host_not_sent", action });
    } else {
      this.#frames.push(encodeClientFrame(action === "pause" ? { type: "pause_host", hostId } : { type: "forget_host", hostId }));
    }
    return this.#step();
  }

  #history(frame: HistoryFrame): void {
    this.#historyLagging = frame.state === "lagging";
    this.#events.push({ kind: "history", lagging: this.#historyLagging, since: frame.since });
  }

  #runStart(frame: RunStartFrame): void {
    this.#announced.add(`run ${frame.runId}`);
    // The sync announces every run that hasn't ended, the ones already on screen included, with the progress it has by then (rule 281).
    const held = this.#runs.get(frame.runId);
    if (held !== undefined) {
      this.#runAgain(held, frame);
      return;
    }
    const run: Run = {
      runId: frame.runId,
      title: frame.title,
      state: "running",
      ...threadOf(frame),
      startedAt: frame.at,
      ...(frame.progress === undefined ? {} : { progress: frame.progress }),
      ...(frame.brief === undefined ? {} : { brief: frame.brief }),
      ...(frame.kind === undefined ? {} : { kind: frame.kind }),
      ...(frame.parent === undefined ? {} : { parent: frame.parent }),
      ...(frame.emoji === undefined ? {} : { emoji: frame.emoji }),
      ...(frame.source === undefined ? {} : { source: frame.source }),
      ...(frame.page === undefined ? {} : { page: frame.page }),
      ...(frame.app === undefined ? {} : { app: frame.app }),
      ...startedIn(frame),
    };
    this.#leftOut.delete(frame.runId);
    this.#hold(run, this.#isCompanion ? undefined : { start: frame });
    this.#events.push({ kind: "run_start", run });
  }

  /** Follows `run`, letting go of the oldest past MAX_RUNS. */
  #hold(run: Run, told: { readonly start: RunStartFrame; readonly update?: RunUpdateFrame } | undefined): void {
    this.#runs.set(run.runId, run);
    if (told !== undefined) {
      this.#runFrames.set(run.runId, told);
    }
    const oldest = this.#runs.values().next().value;
    if (this.#runs.size > MAX_RUNS && oldest !== undefined) {
      this.#dropRun(oldest.runId);
      this.#events.push({ kind: "run_dropped", run: oldest });
    }
  }

  /** The run a frame changes: one held, or one the last sync left out, which the frame says is still going and so is listed again. */
  #runNamed(runId: string): Run | undefined {
    const left = this.#leftOut.get(runId);
    if (left === undefined) {
      return this.#runs.get(runId);
    }
    this.#leftOut.delete(runId);
    this.#hold(left.run, left.told);
    this.#events.push({ kind: "run_update", run: left.run });
    return left.run;
  }

  /** A "Not now" is about the wait it was made on: a run heard going on, or waiting on something else (another device took the browser, a new request), settles it (rule 342). */
  #settleDeclined(frame: RunUpdateFrame): void {
    const wait = this.#declinedWaits.get(frame.runId);
    if (wait !== undefined && (frame.state !== "waiting" || waitOf(frame) !== wait)) {
      this.#declinedWaits.delete(frame.runId);
    }
  }

  /** A run this client holds, announced again by a sync: it takes the progress and the title the sync has by then (capability `run_title`: a task may have changed the title since the start). */
  #runAgain(held: Run, frame: RunStartFrame): void {
    const progressed = frame.progress !== undefined && frame.progress > (held.progress ?? -1);
    const appChanged = frame.app !== undefined && !sameApp(held.app, frame.app);
    if (!progressed && frame.title === held.title && !appChanged) {
      return;
    }
    const run: Run = { ...held, title: frame.title, ...(progressed ? { progress: frame.progress } : {}), ...(appChanged ? { app: frame.app } : {}) };
    this.#runs.set(frame.runId, run);
    this.#keepTitle(frame.runId, frame.title);
    this.#events.push({ kind: "run_update", run });
  }

  /** The start this client keeps for a restart says the run's title as it is now, so a launch with no connection draws the title the person last saw. */
  #keepTitle(runId: string, title: string): void {
    const told = this.#runFrames.get(runId);
    if (told !== undefined) {
      // the kept update too, when it carries a title: both are replayed on a restart, in that order
      const update = told.update?.title === undefined ? told.update : { ...told.update, title };
      this.#runFrames.set(runId, { start: { ...told.start, title }, ...(update === undefined ? {} : { update }) });
    }
  }

  /** The latest update a restart replays after the run's start, which says the title the update changed. */
  #keepUpdate(frame: RunUpdateFrame): void {
    const told = this.#runFrames.get(frame.runId);
    if (told !== undefined) {
      // the app an earlier update named stays in the one kept, so a restart replays it
      const kept = frame.app === undefined && told.update?.app !== undefined ? { ...frame, app: told.update.app } : frame;
      this.#runFrames.set(frame.runId, { start: frame.title === undefined ? told.start : { ...told.start, title: frame.title }, update: kept });
    }
  }

  #runUpdate(frame: RunUpdateFrame): void {
    this.#announced.add(`run ${frame.runId}`);
    if (frame.state === "waiting") {
      // What the sync says about a wait, kept apart from the run as held: a run announced again keeps the state it had until a frame changes it.
      this.#announced.add(`waiting ${frame.runId}`);
    }
    const known = this.#runNamed(frame.runId);
    if (known === undefined) {
      return;
    }
    this.#keepUpdate(frame);
    this.#settleDeclined(frame);
    // Progress never goes down (rule 277), and a frame without it leaves it as held; the label, the site, a hand-over, control and `open` are as it says.
    const progress = Math.max(known.progress ?? -1, frame.progress ?? -1);
    // Sparks used only go up, and a frame without them leaves them as held (rule 634); a question is as the frame says it.
    const sparks = Math.max(known.sparks ?? -1, frame.sparks ?? -1);
    const where = whereAfter(known, frame);
    if (sameUpdate(known, frame, progress, sparks, where)) {
      return;
    }
    const {
      label: _,
      progress: __,
      site: ___,
      handover: ____,
      control: _____,
      open: ______,
      question: _______,
      sparks: ________,
      hostId: _________,
      vault: __________,
      place: ___________,
      holder: ____________,
      heldBy: _____________,
      // a code ask is as the update says it: one with none has stopped asking
      codeAsk: ______________,
      ...kept
    } = known;
    const run: Run = {
      ...kept,
      state: frame.state,
      // `title` (capability `run_title`): the task's title now; an update without one leaves the title held
      ...(frame.title === undefined ? {} : { title: frame.title }),
      ...(frame.app === undefined ? {} : { app: frame.app }),
      ...(frame.label === undefined ? {} : { label: frame.label }),
      ...(progress < 0 ? {} : { progress }),
      ...(frame.site === undefined ? {} : { site: frame.site }),
      ...whereMembers(where),
      ...waitMembers(frame),
      ...(frame.open === undefined ? {} : { open: frame.open }),
      ...(frame.question === undefined ? {} : { question: frame.question }),
      ...(sparks < 0 ? {} : { sparks }),
    };
    this.#runs.set(frame.runId, run);
    this.#events.push({ kind: "run_update", run });
  }

  /** One step of a run a client holds (rule 280): a step it holds comes again in place, a new one last, but the words of rule 790 where `withWords` puts them; a run it doesn't hold is ignored. */
  #runStep(frame: RunStepFrame): void {
    this.#announced.add(`run ${frame.runId}`);
    const known = this.#runNamed(frame.runId);
    if (known === undefined) {
      return;
    }
    const step: RunStep = {
      stepId: frame.stepId,
      state: frame.state,
      label: frame.label,
      at: frame.at,
      ...(frame.kind === undefined ? {} : { kind: frame.kind }),
      ...(frame.site === undefined ? {} : { site: frame.site }),
      ...(frame.detail === undefined ? {} : { detail: frame.detail }),
      ...(frame.words === undefined ? {} : { words: frame.words }),
      ...(frame.call === undefined ? {} : { call: frame.call }),
      ...(frame.result === undefined ? {} : { result: frame.result }),
    };
    const held = known.steps ?? [];
    const at = held.findIndex((other) => other.stepId === step.stepId);
    if (
      at >= 0 &&
      held[at]?.state === step.state &&
      held[at]?.label === step.label &&
      held[at]?.detail === step.detail &&
      held[at]?.words === step.words &&
      held[at]?.call === step.call &&
      held[at]?.result === step.result
    ) {
      return;
    }
    const words = step.kind === "steer" || step.kind === "told";
    const added = words ? withWords(held, step) : [...held, step];
    const steps = (at >= 0 ? held.map((other, index) => (index === at ? step : other)) : added).slice(-MAX_RUN_STEPS);
    const run: Run = { ...known, steps };
    this.#runs.set(frame.runId, run);
    this.#events.push({ kind: "run_update", run });
  }

  /** A run ended: live, or in the sync for one that ended while away (rule 154). An end of a run this session doesn't hold, and that the last sync didn't leave out, is ignored. */
  #runEnd(frame: RunEndFrame): void {
    const run = this.#runs.get(frame.runId) ?? this.#leftOut.get(frame.runId)?.run;
    if (run !== undefined) {
      this.#leftOut.delete(frame.runId);
      this.#dropRun(frame.runId);
      this.#events.push({
        kind: "run_end",
        run: endedRun(run, frame),
        outcome: frame.outcome,
        at: frame.at,
        ...(frame.reason === undefined ? {} : { reason: frame.reason }),
        ...(frame.summary === undefined ? {} : { summary: frame.summary }),
        ...(frame.sparks === undefined ? {} : { sparks: Math.max(frame.sparks, run.sparks ?? 0) }),
        ...(frame.debrief === undefined ? {} : { debrief: frame.debrief }),
        ...taskEndOf(frame),
      });
    }
  }

  #card(frame: CardFrame): void {
    this.#announced.add(`card ${frame.cardId}`);
    const known = this.#cards.get(frame.cardId);
    if (frame.state === "open") {
      this.#cards.set(frame.cardId, frame);
    } else {
      this.#cards.delete(frame.cardId);
    }
    // Both came through the same decoder, so equal cards serialise alike.
    if (known === undefined || JSON.stringify(known) !== JSON.stringify(frame)) {
      this.#events.push({ kind: "card", card: frame });
    }
  }

  #approvalCard(frame: ApprovalCardFrame): void {
    this.#announced.add(`approval ${frame.cardId}`);
    const known = this.#approvals.get(frame.cardId);
    if (frame.state !== "open") {
      this.#approvals.delete(frame.cardId);
      this.#changedApprovals.delete(frame.cardId);
      this.#answering.delete(frame.cardId);
      this.#events.push({ kind: "approval", card: frame });
      return;
    }
    if (known === undefined) {
      this.#approvals.set(frame.cardId, frame);
      const oldest = this.#approvals.keys().next().value;
      if (this.#approvals.size > MAX_APPROVALS && oldest !== undefined) {
        // Let go to hold this one: its mark and its answer go with it, so neither is shown on, or sent under, a later card of its id (rule 96).
        this.#approvals.delete(oldest);
        this.#changedApprovals.delete(oldest);
        this.#answering.delete(oldest);
      }
      this.#events.push({ kind: "approval", card: frame });
      return;
    }
    // Both came through the same decoder, so equal cards serialise alike: a sync's copy of the card held changes nothing.
    if (JSON.stringify(known) === JSON.stringify(frame) || this.#changedApprovals.has(frame.cardId)) {
      return;
    }
    // An open card is one action (rule 96). The frame that differs is never kept, so no device can read or sign what it holds, and the card
    // takes no approval from here on: not for what it said first either, which your Sylo no longer asks under this id.
    this.#changedApprovals.add(frame.cardId);
    if (this.#answering.get(frame.cardId)?.type === "approve") {
      this.#answering.delete(frame.cardId);
    }
    this.#events.push({ kind: "approval_changed", cardId: frame.cardId });
  }

  #reviseResult(frame: ReviseResultFrame): void {
    const { revised, code } = frame;
    this.#events.push({ kind: "revise_result", cardId: frame.cardId, ...(revised === undefined ? {} : { revised }), ...(code === undefined ? {} : { code }) });
  }

  #approvalRefused(frame: ApprovalRefusedFrame): void {
    this.#answering.delete(frame.cardId);
    this.#events.push({ kind: "approval_refused", cardId: frame.cardId, code: frame.code });
  }

  #routineCard(frame: RoutineCardFrame): void {
    this.#announced.add(`routine ${frame.cardId}`);
    const known = this.#routineCards.get(frame.cardId);
    if (frame.state !== "open") {
      this.#routineCards.delete(frame.cardId);
      this.#changedRoutineCards.delete(frame.cardId);
      this.#routineAnswers.delete(frame.cardId);
      this.#events.push({ kind: "routine_card", card: frame });
      return;
    }
    if (known === undefined) {
      this.#routineCards.set(frame.cardId, frame);
      const oldest = this.#routineCards.keys().next().value;
      if (this.#routineCards.size > MAX_ROUTINE_CARDS && oldest !== undefined) {
        // Let go to hold this one, as an approval card is: its mark and its answer go with it (rule 113).
        this.#routineCards.delete(oldest);
        this.#changedRoutineCards.delete(oldest);
        this.#routineAnswers.delete(oldest);
      }
      this.#events.push({ kind: "routine_card", card: frame });
      return;
    }
    // Both came through the same decoder, so equal cards serialise alike: a sync's copy of the card held changes nothing.
    if (JSON.stringify(known) === JSON.stringify(frame) || this.#changedRoutineCards.has(frame.cardId)) {
      return;
    }
    // An open card is one routine (rule 113): the frame that differs is never kept, and the card takes no routine intent from here on.
    this.#changedRoutineCards.add(frame.cardId);
    if (this.#routineAnswers.get(frame.cardId)?.type === "routine_intent") {
      this.#routineAnswers.delete(frame.cardId);
    }
    this.#events.push({ kind: "routine_card_changed", cardId: frame.cardId });
  }

  #routineRefused(frame: RoutineRefusedFrame): void {
    if (frame.cardId !== undefined) {
      this.#routineAnswers.delete(frame.cardId);
    }
    if (frame.routine !== undefined) {
      this.#renewals.delete(frame.routine);
    }
    this.#events.push({
      kind: "routine_refused",
      code: frame.code,
      ...(frame.cardId === undefined ? {} : { cardId: frame.cardId }),
      ...(frame.routine === undefined ? {} : { routine: frame.routine }),
    });
  }

  /** The answer to one of this connection's `routine_run` requests; one it didn't ask is dropped. */
  #routineRan(frame: RoutineRunResultFrame): void {
    if (!this.#runsAsked.delete(frame.requestId)) {
      return;
    }
    this.#events.push({
      kind: "routine_run",
      requestId: frame.requestId,
      outcome: frame.outcome,
      ...(frame.code === undefined ? {} : { code: frame.code }),
    });
  }

  /** The answer to one of this connection's `routine_set` ops; one it didn't ask is dropped. */
  #routineSet(frame: RoutineSetResultFrame): void {
    if (!this.#setsAsked.delete(frame.opId)) {
      return;
    }
    this.#events.push({
      kind: "routine_set",
      opId: frame.opId,
      outcome: frame.outcome,
      ...(frame.code === undefined ? {} : { code: frame.code }),
    });
  }

  /** The whole list, in place of the one before: what it shows of this device's renewals and pauses is settled (rule 119). */
  #setRoutines(frame: RoutinesFrame): void {
    const listed = new Map(frame.routines.map((routine) => [routine.routine, routine]));
    for (const [routine, renewal] of this.#renewals) {
      const shown = listed.get(routine);
      if (shown === undefined || shown.intent === renewal.intentId) {
        this.#renewals.delete(routine);
      }
    }
    for (const [routine, paused] of this.#pausing) {
      const shown = listed.get(routine);
      if (shown === undefined || shown.state === "stopping" || (shown.state === "paused") === paused) {
        this.#pausing.delete(routine);
      }
    }
    // Both came through the same decoder, so equal lists serialise alike.
    if (JSON.stringify(frame) !== JSON.stringify(this.#routines)) {
      this.#routines = frame;
      this.#events.push({ kind: "routines", routines: frame });
    }
  }

  #error(frame: ErrorFrame): void {
    // A Sylo on the person's computer that this app can't reach (rule 957): only a newer app can, so it stops and asks for an update.
    if (frame.code === "unsupported_version" || frame.code === "home_update_needed") {
      this.#outdate();
      return;
    }
    // A `hello` refused: a Sylo older than the one the last `welcome` named refuses its `zone` (rule 246). The next `hello` carries none,
    // until a `welcome` says a minor that takes it again.
    if (this.#phase === "hello") {
      this.#helloRefused = true;
      // A server that refuses a proven connection's `hello` as one it can't read takes no nonce, so it proves none of the connection: the session connects
      // no more (rule 1169).
      if (this.#serverProving && UNPROVABLE_HELLO.includes(frame.code)) {
        this.#serverUnproven = frame.code;
        this.#events.push({ kind: "server_unproven", frame: "welcome", code: frame.code });
        return;
      }
    }
    const pending = frame.clientMessageId === undefined ? undefined : this.#pending.get(frame.clientMessageId);
    // An older server refuses a companion's Files read with a bare `device_required` (rule 779): the reads open are told at once (see `HeldFiles`).
    if (frame.code === "device_required" && frame.clientMessageId === undefined && this.#files.refusedAsDevicesOnly()) {
      return;
    }
    if (pending === undefined) {
      // A take refused as a frame (rule 12) is not held and not sent again.
      if (frame.clientMessageId !== undefined) {
        this.#voice.refused(frame.clientMessageId);
      }
      this.#events.push({ kind: "refused", code: frame.code });
      return;
    }
    // Refused, not lost: resending it would be refused again (rule 12).
    this.#pending.delete(pending.frame.clientMessageId);
    this.#events.push({ kind: "refused", code: frame.code, pending });
  }

  #pong(): void {
    if (this.#pingsInFlight === 0) {
      return;
    }
    this.#pingsInFlight -= 1;
    if (this.#pingsInFlight === 0 && this.#isSyncing) {
      this.#isSyncing = false;
      this.#forgetUnannounced();
      this.#pays.synced();
      this.#calls.synced();
      this.#events.push({ kind: "synced" });
      const wanted = this.#wantedProfile;
      if (wanted !== undefined && !this.#shows(wanted, this.#profile)) {
        this.#sendProfile(wanted);
      }
      const wantedApps = this.#wantedApps;
      if (wantedApps !== undefined && this.takesApps && !(this.#apps !== undefined && appsShown(this.#cappedFor(wantedApps), this.#apps))) {
        this.#frames.push(encodeClientFrame(this.#appsSetFrame(wantedApps)));
      }
      this.#sendWantedPrefs();
      for (const [seq, { emoji }] of this.#reacting) {
        this.#frames.push(encodeClientFrame({ type: "reaction", seq, ...(emoji === undefined ? {} : { emoji }) }));
      }
      this.#sendThreadChanges();
      this.#sendAnswers();
      this.#sendRoutineAnswers();
      this.#sendConfirmAnswers();
      this.#sendVaultAnswers();
      this.#sendSigninReplies();
      this.#sendDeclinedWaits();
    }
  }

  /** Sends again each change to a side thread the sync didn't show, to a Sylo that keeps them (rule 93). */
  #sendThreadChanges(): void {
    if (!this.keepsThreads) {
      return;
    }
    for (const [thread, change] of this.#threadChanges) {
      this.#frames.push(encodeClientFrame({ type: "thread_set", thread, ...change }));
    }
  }

  /** Sends again each answer to an approval card the sync still shows open; one whose card it no longer shows is settled (rule 97). */
  #sendAnswers(): void {
    for (const [cardId, frame] of this.#answering) {
      if (this.#approvals.has(cardId)) {
        this.#frames.push(encodeClientFrame(frame));
      } else {
        this.#answering.delete(cardId);
      }
    }
  }

  /**
   * Sends again each answer to a routine card the sync still shows open, each renewal and each pause `routines` doesn't show yet; an answer
   * whose card it no longer shows is settled (rule 119). Only to a Sylo that takes routines: they wait on the device until one does.
   */
  #sendRoutineAnswers(): void {
    if (this.#minor < ROUTINES_MINOR) {
      return;
    }
    for (const [cardId, frame] of this.#routineAnswers) {
      if (this.#routineCards.has(cardId)) {
        this.#frames.push(encodeClientFrame(frame));
      } else {
        this.#routineAnswers.delete(cardId);
      }
    }
    for (const { frame } of this.#renewals.values()) {
      this.#frames.push(encodeClientFrame(frame));
    }
    for (const [routine, paused] of this.#pausing) {
      this.#frames.push(encodeClientFrame({ type: "routine_pause", routine, paused }));
    }
  }

  /** A run this client no longer holds, and the frames kept of it for the next launch (`keepableOpen`) with it. */
  #dropRun(runId: string): void {
    this.#runs.delete(runId);
    this.#runFrames.delete(runId);
  }

  #forgetUnannounced(): void {
    this.#leftOut.clear();
    for (const [runId, run] of this.#runs) {
      if (!this.#announced.has(`run ${runId}`)) {
        this.#leftOut.set(runId, { run, told: this.#runFrames.get(runId) });
        this.#dropRun(runId);
      }
    }
    for (const cardId of this.#cards.keys()) {
      if (!this.#announced.has(`card ${cardId}`)) {
        this.#cards.delete(cardId);
      }
    }
    for (const cardId of this.#approvals.keys()) {
      if (!this.#announced.has(`approval ${cardId}`)) {
        this.#approvals.delete(cardId);
        this.#changedApprovals.delete(cardId);
      }
    }
    for (const cardId of this.#routineCards.keys()) {
      if (!this.#announced.has(`routine ${cardId}`)) {
        this.#routineCards.delete(cardId);
        this.#changedRoutineCards.delete(cardId);
      }
    }
    this.#forgetGoneSignins();
    this.#forgetGoneVaultRequests();
    // A confirm card lives only as long as the work that waits on it: one the sync doesn't show went with it (rule 228).
    for (const cardId of this.#confirmCards.keys()) {
      if (!this.#announced.has(`confirm ${cardId}`)) {
        this.#confirmCards.delete(cardId);
        this.#changedConfirmCards.delete(cardId);
        this.#confirmAnswers.delete(cardId);
      }
    }
  }

  /** A request lives only as long as the call that waits on it: one the sync doesn't show ended with it (rule 820). */
  #forgetGoneVaultRequests(): void {
    for (const [requestId, request] of this.#vaultRequests) {
      if (!this.#announced.has(`vault ${requestId}`)) {
        this.#vaultRequests.delete(requestId);
        this.#vaultAnswers.delete(requestId);
        this.#events.push({ kind: "vault_request", request: { ...request, state: "closed" } });
      }
    }
  }

  /** A sign-in request the sync doesn't name is neither open nor filling any more (rule 39): it ended while this device was away. */
  #forgetGoneSignins(): void {
    for (const requestId of this.#signins.keys()) {
      if (!this.#announced.has(`signin ${requestId}`)) {
        this.#signins.delete(requestId);
        this.#signinReplies.delete(requestId);
        this.#events.push({ kind: "signin_gone", requestId });
      }
    }
  }

  #outdate(): void {
    if (!this.#isOutdated) {
      this.#isOutdated = true;
      this.#events.push({ kind: "outdated" });
    }
  }

  #queueText(text: string, frameFor: (clientMessageId: string) => SendFrame | SteerFrame, id?: string): void {
    const problem = textProblem(text);
    if (problem === undefined) {
      const frame = frameFor(id ?? this.#newId());
      this.#queue({ frame, text, ...threadOf(frame) });
    } else {
      this.#events.push({ kind: "not_sent", problem });
    }
  }

  #queue(pending: Pending): void {
    this.#pending.set(pending.frame.clientMessageId, pending);
    // The first key after a send says typing at once: a follow-up that is a few keys away holds the batch only if the server hears it in time.
    this.#lastTypingAt = Number.NEGATIVE_INFINITY;
    if (this.#phase === "open") {
      if (this.#needsSession && this.#activationKey !== undefined) {
        this.#sign(this.#activationKey);
      }
      this.#wire(pending);
    }
  }

  /** Puts one of the person's messages on the wire, noting whether a session of this device's went ahead of it on this connection. */
  #wire(pending: Pending): void {
    this.#frames.push(encodeClientFrame(this.#fitted(pending.frame)));
    // One pushed while a session is being signed is held behind it (`#step`) but counted as going without: the signature may not come.
    const behind = this.#signing === undefined && this.#sessionsSent > this.#sessionsAtConnect ? this.#sessionsSent : undefined;
    this.#wiredBehind.set(pending.frame.clientMessageId, behind);
  }

  /**
   * A message a sealed Sylo without keys answers with nothing (a reply, a send with attachments, a code awaited: rules 548, 640 and 744) goes again
   * under its id when keys may have come: after this device's session, each that went before it; on a wake, each that went with no session of this
   * device's ahead of it. One your Sylo took meanwhile is only acknowledged again (rule 18).
   */
  #resendForKeys(how: "session" | "awake"): void {
    if (this.#phase !== "open") {
      return;
    }
    for (const pending of this.#pending.values()) {
      const behind = this.#wiredBehind.get(pending.frame.clientMessageId);
      if (behind === undefined || (how === "session" && behind < this.#sessionsSent)) {
        this.#wire(pending);
      }
    }
  }

  /**
   * A person's frame as the open connection takes it: below `REPLY_MINOR` a send leaves out the message it answers, which its quote lines still say, without
   * `reply_selection` the words selected in it, which leaves a reply to the whole message, and below `TAPPED_MINOR` the message whose quick reply it taps, which
   * its server tells by the labels it offered.
   */
  #fitted(frame: PersonFrame): PersonFrame {
    if (frame.type !== "send") {
      return frame;
    }
    const { replyTo, tapped, ...rest } = frame;
    return {
      ...rest,
      ...(replyTo === undefined || this.#minor < REPLY_MINOR ? {} : { replyTo: speaks(this.speech, "reply_selection") ? replyTo : withoutSelected(replyTo) }),
      ...(tapped === undefined || this.#minor < TAPPED_MINOR ? {} : { tapped }),
    };
  }

  /**
   * Signs a session for `activationKey`, silently, when this client has a device to sign with. A device whose key answers later is waited on
   * with everything else held back behind it, so the session still comes first; `sent` runs once the session has gone, now or then.
   */
  #sign(activationKey: string, sent?: () => void): void {
    this.#activationKey = activationKey;
    // A companion holds no key to sign with, and your Sylo refuses its `session` (rule 253).
    if (this.#isCompanion) {
      return;
    }
    if (this.#signing !== undefined && this.#unsigned.get(this.#signing)?.activationKey === activationKey) {
      return;
    }
    const asked = this.#signer?.session(activationKey);
    if (!isPending(asked)) {
      this.#sendSession(asked, () => (asked === undefined ? undefined : sent?.()));
      return;
    }
    // What was held goes once the session has gone, and the lease with it: only for the signature this connection still waits on.
    const release = (waited: number, session: SessionFrame | undefined) => {
      if (this.#signing !== waited) {
        return;
      }
      this.#signing = undefined;
      this.#frames.push(...this.#heldFrames);
      this.#heldFrames = [];
      if (session !== undefined) {
        sent?.();
      }
    };
    const token: number = this.#whenSigned(asked, (session) => this.#sendSession(session, () => release(token, session)));
    this.#signing = token;
  }

  /** Puts the session on the wire, then the lease's sub-intent and the barrier after it; `then` runs once they have gone. */
  #sendSession(session: SessionFrame | undefined, then: () => void): void {
    if (session === undefined) {
      then();
      return;
    }
    this.#needsSession = false;
    this.#sessionsSent += 1;
    this.#frames.push(encodeClientFrame(session));
    this.#through = this.#frames.length;
    this.#leaseLogins(() => {
      // A sealed Sylo sends the rest of the sync once the session's keys open it: a barrier after the session says when that's done.
      if (this.#isSyncing) {
        this.#pingsInFlight += 1;
        this.#frames.push(BARRIER_WIRE);
      }
      then();
    }, then);
  }

  /**
   * Runs `then` with what the device signed: at once for a signature already made, or, for one the device's key is still making, when `signed` hears
   * it, and only if this connection and activation key are still the ones it was asked for (else `stale` runs, as for a sub-intent that won't come).
   * The token a step hands the caller names it.
   */
  #whenSigned(
    asked: SessionFrame | Promise<SessionFrame | undefined> | undefined,
    then: (frame: SessionFrame | undefined) => void,
    stale: () => void = () => undefined,
  ): number {
    if (!isPending(asked)) {
      then(asked);
      return 0;
    }
    this.#signTokens += 1;
    const token = this.#signTokens;
    this.#unsigned.set(token, { generation: this.#generation, activationKey: this.#activationKey, then, stale });
    this.#asked.push({ token, pending: asked });
    return token;
  }

  /**
   * The device's answer to a signature a step asked for (`Step.signing`): `frame` is what it signed, or undefined when it won't or couldn't. An
   * answer for a connection that has closed or ended, or for another activation key than this one's now, is dropped: a signature is never sent on
   * a connection it wasn't made for. The session's own answer, dropped or not, ends the wait that held the rest back.
   */
  signed(token: number, frame: SessionFrame | undefined): Step {
    const asked = this.#unsigned.get(token);
    this.#unsigned.delete(token);
    if (asked !== undefined && asked.generation === this.#generation && asked.activationKey === this.#activationKey && this.#phase !== "closed") {
      asked.then(frame);
    } else {
      if (token === this.#signing) {
        this.#signing = undefined;
        this.#frames.push(...this.#heldFrames);
        this.#heldFrames = [];
      }
      asked?.stale();
    }
    return this.#step();
  }

  /** A connection opened or closed: what it was waiting on to be signed, and what was held behind it, belong to the one before and are never sent. */
  #newGeneration(): void {
    this.#generation += 1;
    const dropped = [...this.#unsigned.values()];
    this.#unsigned.clear();
    this.#signing = undefined;
    this.#heldFrames = [];
    // What waited on a sub-intent is told it won't come, as for one the device wouldn't sign, so nothing waits on it for ever.
    for (const one of dropped) {
      one.stale();
    }
  }

  #step(): Step {
    // Every input ends here, so an op whose sender's time has come never outlasts the next thing that happens (rule 174).
    this.#giveUpDue();
    this.#feed.giveUp();
    this.#ideas.giveUp();
    // While the session is being signed nothing else goes, so its keys come first (rule 48); it is sent ahead of all this when it is signed.
    if (this.#signing !== undefined) {
      this.#heldFrames.push(...this.#frames.slice(this.#through));
      this.#frames = this.#frames.slice(0, this.#through);
    }
    this.#through = 0;
    const step: Step = {
      frames: this.#frames,
      events: this.#events,
      shouldReconnect: this.#shouldReconnect,
      ...(this.#asked.length === 0 ? {} : { signing: this.#asked }),
    };
    this.#asked = [];
    this.#frames = [];
    this.#events = [];
    this.#shouldReconnect = false;
    return step;
  }
}

/** Whether a signer's answer is still being made: a promise, not yet the frame. */
function isPending(asked: SessionFrame | Promise<SessionFrame | undefined> | undefined): asked is Promise<SessionFrame | undefined> {
  return asked !== undefined && "then" in asked;
}

/** A `keeping_set` without the store's marker, as a Sylo older than the marker takes it (rule 176). */
function unmarked(frame: KeepingSetFrame): KeepingSetFrame {
  const { store: _, ...rest } = frame;
  return rest;
}

/** The record an `apps` frame holds. */
function recordOfFrame(frame: AppsFrame): AppsRecord {
  return { ...(frame.apps === undefined ? {} : { apps: frame.apps }), saved: frame.saved, ...(frame.soul === undefined ? {} : { soul: frame.soul }) };
}

/** What this device changed, with `next` on top of `earlier`: each member of `next` replaces, and a soul and its removal replace each other (rule 836). */
function mergeApps(earlier: AppsChange | undefined, next: AppsChange): AppsChange {
  const soul = next.soulOff === true ? undefined : (next.soul ?? (earlier?.soulOff === true ? undefined : earlier?.soul));
  const soulOff = next.soul !== undefined ? false : next.soulOff === true || earlier?.soulOff === true;
  const apps = next.apps ?? earlier?.apps;
  const saved = next.saved ?? earlier?.saved;
  // What the person was shown goes with the apps it is for: one the merged list no longer holds is dropped, a later word for an app replaces an earlier one.
  const shown = Object.entries({ ...earlier?.shown, ...next.shown }).filter(([id]) => apps?.some((entry) => entry.app === id) === true);
  return {
    ...(apps === undefined ? {} : { apps }),
    ...(shown.length === 0 ? {} : { shown: Object.fromEntries(shown) }),
    ...(saved === undefined ? {} : { saved }),
    ...(soul === undefined ? {} : { soul }),
    ...(soulOff ? { soulOff: true as const } : {}),
  };
}

// Whether the server's record shows what this device changed (rule 838): each member it set, as it set it.
function appsShown(wanted: AppsChange, record: AppsFrame): boolean {
  const same = (a: Soul | undefined, b: Soul | undefined): boolean => a?.entry === b?.entry && a?.hash === b?.hash;
  return (
    (wanted.apps === undefined || sameRecord({ apps: wanted.apps, saved: [] }, { apps: record.apps, saved: [] })) &&
    (wanted.saved === undefined || sameRecord({ saved: wanted.saved }, { saved: record.saved })) &&
    (wanted.soul === undefined || same(wanted.soul, record.soul)) &&
    (wanted.soulOff !== true || record.soul === undefined)
  );
}

/** Why a name can't be your Sylo's, if it can't (the `profile` frame's rule): one line of at most 24 code points, no space at either end. */
export function nameProblem(name: string): InputProblem | undefined {
  if (name.trim() === "") {
    return "empty";
  }
  if (!name.isWellFormed() || /\p{Cc}/u.test(name) || name.trim() !== name) {
    return "malformed";
  }
  return [...name].length > MAX_SYLO_NAME ? "too_long" : undefined;
}

/**
 * Why a name can't be what the person would like to be called, if it can't (the `profile` frame's `personName`, rule 234): one line of at
 * most 40 code points, no space at either end, and nothing hidden in it (`HIDDEN`).
 */
export function personNameProblem(name: string): InputProblem | undefined {
  if (name.trim() === "") {
    return "empty";
  }
  if (!name.isWellFormed() || /\p{Cc}/u.test(name) || HIDDEN.test(name) || name.trim() !== name) {
    return "malformed";
  }
  return [...name].length > MAX_PERSON_NAME ? "too_long" : undefined;
}

/**
 * Why a text can't be your Sylo's personality, if it can't (the `profile` frame's `personality`, rule 615): at most `MAX_PERSONALITY_TOKENS` estimated tokens, with line feeds the
 * only control characters, nothing hidden in it (`HIDDEN`), and no white space at either end.
 */
export function personalityProblem(text: string): InputProblem | undefined {
  if (text.trim() === "") {
    return "empty";
  }
  if (!text.isWellFormed() || /[^\P{Cc}\n]/u.test(text) || HIDDEN.test(text) || text.trim() !== text) {
    return "malformed";
  }
  return [...text].length > MAX_PERSONALITY || estimateTokens(text) > MAX_PERSONALITY_TOKENS ? "too_long" : undefined;
}

/** Whether `id` is spelled as the catalog spells a sticker's id (client/stickers.ts), whether or not this version's catalog knows it. */
function isStickerId(id: string): boolean {
  return id.length <= MAX_STICKER_ID && STICKER_ID.test(id);
}

/** Why an emoji can't be a reaction, if it can't (the `reaction` frame's rule): at most 16 code points, with no control character or white space. */
export function reactionProblem(emoji: string): InputProblem | undefined {
  if (emoji === "") {
    return "empty";
  }
  if (!emoji.isWellFormed() || /[\p{Cc}\p{White_Space}]/u.test(emoji)) {
    return "malformed";
  }
  return [...emoji].length > MAX_REACTION ? "too_long" : undefined;
}

/** Why a title can't be a side thread's, if it can't (the `thread_set` frame's rule): one line of at most 80 code points, no space at either end. */
export function threadTitleProblem(title: string): InputProblem | undefined {
  if (title.trim() === "") {
    return "empty";
  }
  if (!title.isWellFormed() || /\p{Cc}/u.test(title) || title.trim() !== title) {
    return "malformed";
  }
  return [...title].length > MAX_THREAD_TITLE ? "too_long" : undefined;
}

// Only the members a change names, so a member left out is never sent or kept as undefined.
/** A side entry as the `thread` it stands for (rule 1105): its title, pin and archive, and when the entry last changed. */
function threadOfEntry(entry: ChatEntry): ThreadFrame {
  return {
    type: "thread",
    thread: entry.id,
    at: entry.at,
    ...(entry.title === undefined ? {} : { title: entry.title }),
    pinned: entry.pinned,
    archived: entry.archived,
  };
}

function threadMembers(change: {
  readonly title?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly archived?: boolean | undefined;
}): ThreadChange {
  return {
    ...(change.title === undefined ? {} : { title: change.title }),
    ...(change.pinned === undefined ? {} : { pinned: change.pinned }),
    ...(change.archived === undefined ? {} : { archived: change.archived }),
  };
}

/** Why a text can't be sent as a message, if it can't: the protocol's prose rules, counted in code points. */
export function textProblem(text: string): InputProblem | undefined {
  if (text.length === 0) {
    return "empty";
  }
  if (!text.isWellFormed()) {
    return "malformed";
  }
  return [...text].length > MAX_TEXT ? "too_long" : undefined;
}

// The `call` of an `app_result` whose text the codec refused, when the text is still JSON and the call id is a well-formed one; otherwise undefined.
function refusedAppCall(message: WireMessage): string | undefined {
  if (typeof message !== "string" || !message.includes('"app_result"')) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(message);
    const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
    return record?.type === "app_result" && typeof record.call === "string" && /^[A-Za-z0-9_-]{1,64}$/u.test(record.call) ? record.call : undefined;
  } catch {
    return undefined;
  }
}
