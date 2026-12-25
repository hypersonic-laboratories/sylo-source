// Reads and writes client protocol frames (docs/specs/client-protocol/v1.md). The server's Durable Object and every client use this codec, so
// both sides accept and refuse the same frames, in the order the spec checks them.

import type * as z from "zod";
import {
  DATA_CLIENT_TYPES,
  DATA_HOST_TYPES,
  type DataPart,
  type DataPartRefusal,
  dataBlocksFrameSchema,
  dataCloseFrameSchema,
  dataCreditFrameSchema,
  dataEndFrameSchema,
  dataOkFrameSchema,
  dataOpenFrameSchema,
  dataRefusedFrameSchema,
  dataSessionsFrameSchema,
  decodeDataPart,
  hostDataOpenFrameSchema,
} from "../data-plane.ts";
import { type JsonResult, parseStrictJson, utf8Length } from "../json.ts";
import { BAR_TABS, DOCK_MINOR, HUB_SHOWN_MINOR } from "./apps.ts";
import { ATTACH_LIMITS, ATTACH_MINOR, REMOTE_BEFORE_EIGHT } from "./attachments.ts";
import { builtinSkillSetFrameSchema, builtinSkillsFrameSchema } from "./builtin-skills.ts";
import {
  ALLOWED_LINES_MINOR,
  callDeleteFrameSchema,
  callEndFrameSchema,
  callFrameSchema,
  callGetFrameSchema,
  callGoneFrameSchema,
  callLineFrameSchema,
  callListenAnswerFrameSchema,
  callListenCloseFrameSchema,
  callListenEndFrameSchema,
  callListenFrameSchema,
  callListenOfferFrameSchema,
  callNoteFrameSchema,
  callRecordFrameSchema,
  callResultFrameSchema,
  callSettingsFrameSchema,
  callSettingsResultFrameSchema,
  callSettingsSetFrameSchema,
  callsListFrameSchema,
  callsPageFrameSchema,
  envelopeFrameSchema,
  envelopeResultFrameSchema,
  envelopeSetFrameSchema,
  voiceCloneDeleteFrameSchema,
  voiceCloneFrameSchema,
  voiceClonePutFrameSchema,
  voiceCloneRestoreFrameSchema,
  voiceCloneResultFrameSchema,
} from "./call.ts";
import { ADVERTISED_CAPS, type Cap, INSTALL_CAPS, type Speech, speaks } from "./caps.ts";
import { clientLogFrameSchema, clientLogListFrameSchema, clientLogPageFrameSchema } from "./client-log.ts";
import { CODE_COMMAND_MINOR, CODE_REPORT_MINOR } from "./code-reports.ts";
import { connectorPermissionsFrameSchema, permissionsResultFrameSchema } from "./connector-permissions.ts";
import {
  CONTACTS_CLIENT_TYPES,
  contactsFrameSchema,
  contactsGetFrameSchema,
  contactsPageFrameSchema,
  contactsResultFrameSchema,
  contactsSetFrameSchema,
  peerItemFrameSchema,
  peerItemsFrameSchema,
  peerItemsGetFrameSchema,
  peerResultFrameSchema,
  peerSendFrameSchema,
} from "./contacts.ts";
import { customConnectFrameSchema, customConsentFrameSchema, customProbeFrameSchema, customProposedFrameSchema } from "./custom-connectors.ts";
import { detailOpFrameSchema, detailsFrameSchema, detailsGetFrameSchema } from "./details.ts";
import {
  DRIVE_LOCKED_CLIENT_FRAMES,
  lockDeleteFrameSchema,
  lockedListFrameSchema,
  lockedMakeFrameSchema,
  lockedPageFrameSchema,
  lockedUpdateFrameSchema,
  lockOpenDeclinedFrameSchema,
  lockOpenFrameSchema,
  lockOpenRequestFrameSchema,
  lockPutRequestFrameSchema,
  lockSetupFrameSchema,
} from "./drive-locked.ts";
import {
  DRIVE_LOCKED_PW_CLIENT_FRAMES,
  lockPwKeepFrameSchema,
  lockPwOpenFrameSchema,
  lockPwRemoveFrameSchema,
  lockPwResultFrameSchema,
  lockPwSetFrameSchema,
  lockPwStateFrameSchema,
} from "./drive-locked-pw.ts";
import {
  appClearFrameSchema,
  appFilesKeepFrameSchema,
  FILE_PART_BYTES,
  fileBodyFrameSchema,
  fileCopyFrameSchema,
  fileDeleteFrameSchema,
  fileFrameSchema,
  fileGetFrameSchema,
  fileGoneFrameSchema,
  filePutAckFrameSchema,
  filePutFrameSchema,
  filesListFrameSchema,
  filesPageFrameSchema,
  filesResultFrameSchema,
  folderFrameSchema,
  folderGoneFrameSchema,
  folderMakeFrameSchema,
  itemRenameFrameSchema,
  itemsDeleteFrameSchema,
  itemsMoveFrameSchema,
  itemsRestoreFrameSchema,
  itemsTrashFrameSchema,
  MAX_FILE_BYTES,
  trashEmptyFrameSchema,
  usageFrameSchema,
  usageGetFrameSchema,
} from "./files.ts";
import {
  accountConsentFrameSchema,
  accountResultFrameSchema,
  ackFrameSchema,
  activityListFrameSchema,
  activityPageFrameSchema,
  anyCardFrameSchema,
  approvalRefusedFrameSchema,
  approveFrameSchema,
  appsFrameSchema,
  appsSetFrameSchema,
  artifactBodyFrameSchema,
  artifactDeleteFrameSchema,
  artifactFrameSchema,
  artifactGetFrameSchema,
  artifactGoneFrameSchema,
  artifactKeepFrameSchema,
  artifactResultFrameSchema,
  artifactsListFrameSchema,
  artifactsPageFrameSchema,
  attachBodyFrameSchema,
  attachGetFrameSchema,
  attachPutFrameSchema,
  attachResultFrameSchema,
  auditEventFrameSchema,
  autonomyFrameSchema,
  autonomyResultFrameSchema,
  autonomySetFrameSchema,
  browserTasksFrameSchema,
  browserTasksGetFrameSchema,
  CAP_LOWERINGS,
  CLOUD_HOST_MINOR,
  type ClientFrame,
  type ClientFrameType,
  CODEC_MINOR,
  COMPANION_CONNECT_MINOR,
  COMPANION_CONNECT_TYPES,
  COMPANION_MINOR,
  COMPANION_VIEW_MINOR,
  COMPANION_VIEW_TYPES,
  cardAnswerFrameSchema,
  chatFrameSchema,
  chatsGetFrameSchema,
  chatsPageFrameSchema,
  closeCodes,
  codeModels,
  companionEndFrameSchema,
  companionFrameSchema,
  companionRefusedFrameSchema,
  companionWhereFrameSchema,
  confirmAnswerFrameSchema,
  confirmCardFrameSchema,
  connectAccountFrameSchema,
  connectCancelFrameSchema,
  connectionsHeldFrameSchema,
  connectorsFrameSchema,
  DEVICE_ONLY_TYPES,
  declineFrameSchema,
  deleteMessageFrameSchema,
  deltaFrameSchema,
  deviceRemovedFrameSchema,
  devicesFrameSchema,
  diagnosticsFrameSchema,
  diagnosticsListFrameSchema,
  disconnectAccountFrameSchema,
  dreamAnswerFrameSchema,
  dreamAnswerResultFrameSchema,
  type ErrorCode,
  type ErrorFrame,
  eraseThreadFrameSchema,
  errorFrameSchema,
  FrameError,
  feedBriefFrameSchema,
  feedBriefSetFrameSchema,
  feedDeleteFrameSchema,
  feedFrameSchema,
  feedListFrameSchema,
  feedMediaFrameSchema,
  feedMediaGetFrameSchema,
  feedMoveFrameSchema,
  feedPageFrameSchema,
  feedPostFrameSchema,
  feedRateFrameSchema,
  feedRefreshFrameSchema,
  feedRestoreFrameSchema,
  feedResultFrameSchema,
  forCaps,
  forgetHostFrameSchema,
  forMinor,
  frameLimit,
  frameMinor,
  greetFrameSchema,
  greetingResultFrameSchema,
  type HelloFrame,
  HOST_MACHINE_MINOR,
  HOST_UNIT_MINOR,
  type HostFrame,
  type HostFrameType,
  helloFrameSchema,
  historyFrameSchema,
  hostCallFrameSchema,
  hostCancelFrameSchema,
  hostCodeFrameSchema,
  hostEventFrameSchema,
  hostHelloFrameSchema,
  hostJournalFrameSchema,
  hostLeaveFrameSchema,
  hostPauseFrameSchema,
  hostRemoteGrantFrameSchema,
  hostResultFrameSchema,
  hostStatusFrameSchema,
  hostsFrameSchema,
  hostUnitFrameSchema,
  hostUnitResultFrameSchema,
  ID_PATTERN,
  ideaRateFrameSchema,
  ideaResultFrameSchema,
  ideaStateFrameSchema,
  ideasFrameSchema,
  ideasListFrameSchema,
  intentDeclineFrameSchema,
  intentRequestFrameSchema,
  journalChangedFrameSchema,
  journalDayFrameSchema,
  journalEntryFrameSchema,
  journalFrameSchema,
  journalItemsFrameSchema,
  journalItemsGetFrameSchema,
  journalListFrameSchema,
  journalPageFrameSchema,
  journalPeriodFrameSchema,
  journalPeriodGetFrameSchema,
  journalResultFrameSchema,
  journalSummaryFrameSchema,
  keepingFrameSchema,
  keepingResultFrameSchema,
  keepingSetFits,
  keepingSetFrameSchema,
  keptReactionFrameSchema,
  type Lowerings,
  languageSetFrameSchema,
  MAX_FRAME_BYTES,
  MAX_LONGEST_FRAME_BYTES,
  MESSAGES_NEWEST_MINOR,
  messageDeletedFrameSchema,
  messageFrameSchema,
  messagesAroundFrameSchema,
  messagesPageFrameSchema,
  messagesSearchFrameSchema,
  type NoteOpFrame,
  noteAddFrameSchema,
  noteEditFrameSchema,
  noteFrameSchema,
  noteOpFits,
  noteRestoreFrameSchema,
  noteResultFrameSchema,
  notesFrameSchema,
  notesImportFrameSchema,
  notesLabelFrameSchema,
  notesListFrameSchema,
  notesPageFrameSchema,
  notesRemoveFrameSchema,
  onboardingAnswerFrameSchema,
  onboardingFrameSchema,
  onboardingResultFrameSchema,
  POD_ANY_CLIENT_TYPES,
  PROTOCOL_MAJOR,
  PROTOCOL_MINOR,
  pageArticleFrameSchema,
  pageEditFrameSchema,
  pageFrameSchema,
  pageGetFrameSchema,
  pageImportanceFrameSchema,
  pageReceiptFrameSchema,
  pageRemoveFrameSchema,
  pageResultFrameSchema,
  pagesFrameSchema,
  pagesListFrameSchema,
  pagesPageFrameSchema,
  pagesRebuildFrameSchema,
  pagesRebuildResultFrameSchema,
  pauseHostFrameSchema,
  payAnswerFrameSchema,
  payApproveFrameSchema,
  payDeclineFrameSchema,
  payFailedFrameSchema,
  payFrameSchema,
  payRefusedFrameSchema,
  payRequestFrameSchema,
  payStopFrameSchema,
  payStopSetFrameSchema,
  payWaitingFrameSchema,
  pictureFrameSchema,
  pictureGetFrameSchema,
  picturePutFrameSchema,
  pictureRemoveFrameSchema,
  picturesFrameSchema,
  pingFrameSchema,
  placeSetFrameSchema,
  pongFrameSchema,
  prefsFrameSchema,
  prefsSetFrameSchema,
  presenceFrameSchema,
  profileFits,
  profileFrameSchema,
  REMOTE_ANY_CLIENT_TYPES,
  REMOTE_FOLDERS_MINOR,
  REMOTE_MODE_MINOR,
  REMOTE_TAIL_MINOR,
  REMOTE_TASKS_MINOR,
  REPLY_MINOR,
  type Role,
  reactionFrameSchema,
  receiptFrameSchema,
  rekeyFrameSchema,
  remoteAttachStageFrameSchema,
  remoteFileFindFrameSchema,
  remoteFileFoundFrameSchema,
  remoteFileFrameSchema,
  remoteFilePartFrameSchema,
  remoteFolderFrameSchema,
  remoteFolderListFrameSchema,
  remoteFolderOpenFrameSchema,
  remoteFoldersFrameSchema,
  remoteGrantSetFrameSchema,
  remoteInterruptFrameSchema,
  remoteLinesFrameSchema,
  remoteListFrameSchema,
  remoteMarkFrameSchema,
  remoteMarksFrameSchema,
  remoteModelListFrameSchema,
  remoteModelsFrameSchema,
  remoteMovedFrameSchema,
  remoteMoveFrameSchema,
  remotePeerAllowFrameSchema,
  remotePictureFrameSchema,
  remoteReadFrameSchema,
  remoteResultFrameSchema,
  remoteSendFrameSchema,
  remoteSessionsFrameSchema,
  remoteSetupFrameSchema,
  remoteSetupResultFrameSchema,
  remoteStartFrameSchema,
  reviseFrameSchema,
  reviseResultFrameSchema,
  routineIntentFrameSchema,
  routinePauseFrameSchema,
  routineRefusedFrameSchema,
  routineRunEndFrameSchema,
  routineRunFrameSchema,
  routineRunResultFrameSchema,
  routineSetFrameSchema,
  routineSetResultFrameSchema,
  routinesFrameSchema,
  runDetailFrameSchema,
  runDetailGetFrameSchema,
  runEndFrameSchema,
  runRetryFrameSchema,
  runStartFrameSchema,
  runStepFrameSchema,
  runUpdateFrameSchema,
  type SendFrame,
  type ServerFrame,
  type ServerFrameType,
  type SessionFrame,
  SPARKS_BREAKDOWN_MINOR,
  type SteerFrame,
  searchPageFrameSchema,
  sendFrameSchema,
  sessionFrameSchema,
  signinAnswerFrameSchema,
  signinClearFrameSchema,
  signinDeclineFrameSchema,
  signinFrameSchema,
  signinHoldFrameSchema,
  signinMailFrameSchema,
  signinMailServerFrameSchema,
  sourceDeleteFrameSchema,
  sourceForgetFrameSchema,
  sourceFrameSchema,
  sourceGetFits,
  sourceGetFrameSchema,
  sourceImportFrameSchema,
  sourceImportResultFrameSchema,
  sourceResumeFrameSchema,
  sourcesFrameSchema,
  sourcesListFrameSchema,
  sourcesPageFrameSchema,
  sourceViewFrameSchema,
  sparksFrameSchema,
  sparksGetFrameSchema,
  steerFrameSchema,
  stepFrameSchema,
  stickerClaimFrameSchema,
  stickerResultFrameSchema,
  stickersFrameSchema,
  stickersSeenFrameSchema,
  stopFrameSchema,
  syloProfileFrameSchema,
  TAPPED_MINOR,
  TODO_NAME_MINOR,
  type ToHostFrame,
  type ToHostFrameType,
  taskIntentFrameSchema,
  taskKeyFrameSchema,
  threadErasedFrameSchema,
  threadFrameSchema,
  threadSetFrameSchema,
  todoOpFrameSchema,
  todoResultFrameSchema,
  todosFrameSchema,
  typeMinors,
  typingFrameSchema,
  UNKNOWN_ACCOUNT_MINOR,
  VIEW_WHY_MINOR,
  vaultLockFrameSchema,
  vaultProofFrameSchema,
  vaultRefusedFrameSchema,
  vaultStateFrameSchema,
  vaultUnlockFrameSchema,
  viewCloseFrameSchema,
  viewControlFrameSchema,
  viewEndFrameSchema,
  viewOfferFrameSchema,
  viewOpenFrameSchema,
  viewRefusedFrameSchema,
  voiceAudioFrameSchema,
  voiceFits,
  voiceFrameSchema,
  voiceGetFrameSchema,
  voiceResultFrameSchema,
  voiceTextFrameSchema,
  watchResultFrameSchema,
  watchSetFrameSchema,
  welcomeFrameSchema,
} from "./frames.ts";
import { GHOST_CLIENT_TYPES, ghostCloseFrameSchema, ghostLostFrameSchema, ghostReplyFrameSchema, ghostSendFrameSchema, ghostSyncFrameSchema } from "./ghost.ts";
import {
  channelClosedFrameSchema,
  channelCloseFrameSchema,
  channelDataFrameSchema,
  channelOpenFrameSchema,
  deliveredFrameSchema,
  headsFrameSchema,
  headsGetFrameSchema,
  homeBackFrameSchema,
  homeBackProgressFrameSchema,
  homeMoveAbortFrameSchema,
  homeMoveBeginFrameSchema,
  homeMovedFrameSchema,
  homeMoveFrameSchema,
  homeStateFrameSchema,
  homeTicketFrameSchema,
  mailboxHeldFrameSchema,
  mailboxPutFrameSchema,
  mailboxRefusedFrameSchema,
  recordAnswerFrameSchema,
  recordRequestFrameSchema,
} from "./home.ts";
import { hubBlobFrameSchema, hubDataFrameSchema, hubGetFrameSchema, hubStateFrameSchema } from "./hub-live.ts";
import { knowHowForgetFrameSchema, knowHowFrameSchema, knowHowGetFrameSchema } from "./know-how.ts";
import { libraryThumbFrameSchema, libraryThumbPutFrameSchema, libraryThumbResultFrameSchema, libraryThumbsGetFrameSchema } from "./library-thumbs.ts";
import { lookRecipeAskFrameSchema, lookRecipeResultFrameSchema } from "./look-recipe.ts";
import { messageStateFrameSchema } from "./message-states.ts";
import {
  isLinkProvider,
  isLocalProvider,
  MODEL_LINK_MINOR,
  MODEL_LOCAL_MINOR,
  MODEL_OPENAI_MINOR,
  MODEL_PROVIDERS_MINOR,
  modelKeyCheckFrameSchema,
  modelLinkCancelFrameSchema,
  modelLinkFrameSchema,
  modelLinkGiveFrameSchema,
  modelLinkStartFrameSchema,
  modelResultFrameSchema,
  modelSetFrameSchema,
  modelSettingsFrameSchema,
} from "./model.ts";
import {
  MUSIC_CLIENT_TYPES,
  musicAddFrameSchema,
  musicEditFrameSchema,
  musicGoneFrameSchema,
  musicJobFrameSchema,
  musicKeepTakeFrameSchema,
  musicListFrameSchema,
  musicMakeCancelFrameSchema,
  musicMakeFrameSchema,
  musicPageFrameSchema,
  musicPlayedFrameSchema,
  musicRemoveFrameSchema,
  musicResultFrameSchema,
  musicTrackFrameSchema,
  playlistDeleteFrameSchema,
  playlistFrameSchema,
  playlistGoneFrameSchema,
  playlistPutFrameSchema,
} from "./music.ts";
import {
  appActivityFrameSchema,
  appActivityListFrameSchema,
  appCallFrameSchema,
  appGrantFrameSchema,
  appGrantsFrameSchema,
  appResultFrameSchema,
  appRoutineFrameSchema,
  appRoutinesFrameSchema,
  appSecretClearFrameSchema,
  appSecretSetFrameSchema,
  appSecretsFrameSchema,
  bundleDataFrameSchema,
  bundleGetFrameSchema,
  bundleRemoveFrameSchema,
  bundlesFrameSchema,
} from "./pod-bundles.ts";
import { podLoginCopyFrameSchema, podLoginDropFrameSchema, podLoginGetFrameSchema, podLoginPutFrameSchema, podLoginsFrameSchema } from "./pod-logins.ts";
import {
  heldCancelFrameSchema,
  heldFrameSchema,
  preapprovalDismissFrameSchema,
  preapprovalRenewFrameSchema,
  preapprovalResultFrameSchema,
  preapprovalSetFrameSchema,
  preapprovalsFrameSchema,
} from "./preapproval.ts";
import { PREFS_CHROMES_MINOR, TASKS_AT_ONCE_MINOR } from "./prefs.ts";
import { reminderCancelFrameSchema, remindersFrameSchema } from "./reminders.ts";
import { REMOTE_MODELS_MINOR } from "./remote-models.ts";
import {
  REQUESTS_CLIENT_TYPES,
  requestActFrameSchema,
  requestAnswerFrameSchema,
  requestCardFrameSchema,
  requestEvidenceFrameSchema,
  requestEvidenceGetFrameSchema,
  requestGoneFrameSchema,
  requestResultFrameSchema,
  requestsEndFrameSchema,
  requestsGetFrameSchema,
  speaksRequests,
} from "./requests.ts";
import { stillFrameSchema, stillGetFrameSchema, stillNoneFrameSchema, thumbFrameSchema, thumbsFrameSchema } from "./thumbs.ts";
import {
  UNCENSORED_CLIENT_TYPES,
  uncensoredAcceptFrameSchema,
  uncensoredChatFrameSchema,
  uncensoredFrameSchema,
  uncensoredGetFrameSchema,
  uncensoredSetFrameSchema,
} from "./uncensored.ts";
import { vaultAnswerFrameSchema, vaultRequestFrameSchema } from "./vault-requests.ts";
import { visibilityFrameSchema } from "./visibility.ts";
import { WATCH_CADENCE_MINOR, WATCH_PLAN_MINOR } from "./watch.ts";

/** A WebSocket message as a runtime hands it over: text, or binary data, which is never a frame. */
export type WireMessage = string | ArrayBuffer | ArrayBufferView;

/** A frame refused with a code from the spec's error table, and the refused frame's `clientMessageId` when it had a valid one. */
export interface Refusal {
  readonly ok: false;
  readonly code: ErrorCode;
  readonly clientMessageId?: string;
}

export type Decoded<Frame> = { readonly ok: true; readonly frame: Frame } | Refusal;

/**
 * A server connection's phase: waiting for `hello`, a host's waiting for `host_hello` after it, a companion's waiting for `companion` after
 * it, a vault connection's waiting for `vault_proof`, or open once those were accepted.
 */
export type Phase = "hello" | "host_hello" | "companion" | "vault" | "open";

/**
 * What the server knows of a connection: whose it is, fixed when it opens, and the minor it speaks, which its `hello` settles. Before then
 * `minor` is the highest the server speaks.
 */
export interface Connection {
  readonly role: Role;
  readonly minor: number;
  /** The capabilities its `welcome` named (`caps.ts`); missing means none, so a frame that needs one is refused (rule 10). */
  readonly caps?: ReadonlySet<string>;
}

const NO_CAPS: ReadonlySet<string> = new Set();

// A history import (change `history_import`) is a `source_import` with `history`, and the frame `source_resume`; neither is taken from a connection that did not say it.
function historyImportUse(frame: ClientFrame | HostFrame): "invalid_frame" | "unknown_frame" | undefined {
  if (frame.type === "source_resume") {
    return "unknown_frame";
  }
  return frame.type === "source_import" && frame.history !== undefined ? "invalid_frame" : undefined;
}

// The data plane's frames, a device's and a host's, and the `data` and `streams` of a `host_hello`, are taken only from a connection that said `data_plane`.
function dataPlaneUse(frame: ClientFrame | HostFrame): "invalid_frame" | "unknown_frame" | undefined {
  if (frame.type === "host_hello") {
    return frame.data !== undefined || frame.streams !== undefined ? "invalid_frame" : undefined;
  }
  return (DATA_CLIENT_TYPES as readonly string[]).includes(frame.type) || (DATA_HOST_TYPES as readonly string[]).includes(frame.type)
    ? "unknown_frame"
    : undefined;
}

// Pictures and files with the words of a start, or of a send to a session of the person's own, are taken only from a connection that said `remote_session_attach`
// (a send to a run only needs `remote_attach`).
function remoteSessionAttachUse(frame: ClientFrame | HostFrame): "invalid_frame" | undefined {
  if (frame.type === "remote_start") {
    return frame.attachments !== undefined ? "invalid_frame" : undefined;
  }
  return frame.type === "remote_send" && frame.session !== undefined && frame.attachments !== undefined ? "invalid_frame" : undefined;
}

// A message past the 6 it carried before, or a Remote message past the 4 (`remote_send`, `remote_start`), is taken only from a connection that said `attach_eight`.
function attachedPastBeforeEight(frame: ClientFrame | HostFrame): "invalid_frame" | undefined {
  if (frame.type === "send") {
    return frame.attachments !== undefined && frame.attachments.length > ATTACH_LIMITS.perMessageBeforeEight ? "invalid_frame" : undefined;
  }
  return (frame.type === "remote_send" || frame.type === "remote_start") && frame.attachments !== undefined && frame.attachments.length > REMOTE_BEFORE_EIGHT
    ? "invalid_frame"
    : undefined;
}

/** What only a connection that said `remote_attach_stage` sends: the frame, and a `remote_send` that names the thread's folder. */
function remoteAttachStageUse(frame: ClientFrame | HostFrame): "invalid_frame" | "unknown_frame" | undefined {
  if (frame.type === "remote_attach_stage") {
    return "unknown_frame";
  }
  return frame.type === "remote_send" && frame.folder !== undefined ? "invalid_frame" : undefined;
}

/**
 * For each capability that adds a frame or a member to what a client or a host sends, how a frame that uses it is refused: `unknown_frame` for a type, `invalid_frame`
 * for a member or a value, or undefined for a frame that does not. One entry for each such capability, sorted by name, one to a line. `receiveClientFrame` applies it
 * to a connection that has not said the capability, so a capability's frames are never taken from one that did not declare it (rule 10).
 */
export const CAP_CLIENT_CHECKS: readonly (readonly [Cap, (frame: ClientFrame | HostFrame) => "invalid_frame" | "unknown_frame" | undefined])[] = [
  // Keeping, clearing and copying an app's files are taken only from a connection that said `app_folders`.
  ["app_folders", (frame) => (frame.type === "app_files_keep" || frame.type === "app_clear" || frame.type === "file_copy" ? "unknown_frame" : undefined)],
  ["attach_eight", attachedPastBeforeEight],
  // A start that names its session is taken only from a connection that said `code_session_first`.
  ["code_session_first", (frame) => (frame.type === "remote_start" && frame.session !== undefined ? "invalid_frame" : undefined)],
  ["data_plane", dataPlaneUse],
  // Documents named in a move to Trash or a restore are taken only from a connection that said `doc_trash`.
  ["doc_trash", (frame) => ((frame.type === "items_trash" || frame.type === "items_restore") && frame.docs !== undefined ? "invalid_frame" : undefined)],
  // A file past `MAX_FILE_BYTES`, a SHA-256 on a later part and a read by piece are taken only from a connection that said `drive_big_files`.
  [
    "drive_big_files",
    (frame) => {
      if (frame.type === "file_get") {
        return frame.pieces === undefined ? undefined : "invalid_frame";
      }
      if (frame.type !== "file_put") {
        return undefined;
      }
      return (frame.total ?? 0) > MAX_FILE_BYTES || frame.parts > Math.ceil(MAX_FILE_BYTES / FILE_PART_BYTES) || (frame.part > 1 && frame.sha256 !== undefined)
        ? "invalid_frame"
        : undefined;
    },
  ],
  // The folder frames, and a list of one folder, are taken only from a connection that said `drive_folders`; an upload (`file_put`) too.
  [
    "drive_folders",
    (frame) => {
      if (
        frame.type === "folder_make" ||
        frame.type === "items_move" ||
        frame.type === "item_rename" ||
        frame.type === "items_delete" ||
        frame.type === "file_put"
      ) {
        return "unknown_frame";
      }
      if (frame.type === "prefs_set" && frame.driveView !== undefined) {
        return "invalid_frame";
      }
      return frame.type === "files_list" && frame.folder !== undefined ? "invalid_frame" : undefined;
    },
  ],
  // Locked's frames, and the members that move an item into or out of it, are taken only from a connection that said `drive_locked`.
  [
    "drive_locked",
    (frame) => {
      if ((DRIVE_LOCKED_CLIENT_FRAMES as readonly string[]).includes(frame.type) || (DRIVE_LOCKED_PW_CLIENT_FRAMES as readonly string[]).includes(frame.type)) {
        return "unknown_frame";
      }
      if (frame.type === "file_put" && frame.locked !== undefined) {
        return "invalid_frame";
      }
      return frame.type === "items_move" && (frame.locked !== undefined || frame.lockPut !== undefined || frame.opens !== undefined)
        ? "invalid_frame"
        : undefined;
    },
  ],
  // A video's length on a thumbnail put is taken only from a connection that said `drive_media`.
  ["drive_media", (frame) => (frame.type === "library_thumb_put" && frame.ms !== undefined ? "invalid_frame" : undefined)],
  // Trash's frames, and a list of it, are taken only from a connection that said `drive_trash`.
  [
    "drive_trash",
    (frame) => {
      if (frame.type === "items_trash" || frame.type === "items_restore" || frame.type === "trash_empty") {
        return "unknown_frame";
      }
      return frame.type === "files_list" && frame.folder === "trash" ? "invalid_frame" : undefined;
    },
  ],
  ["history_import", historyImportUse],
  // A host's Remote state and sleep notice are taken only from a connection that said `host_readiness` (device-host change `host-readiness`).
  ["host_readiness", (frame) => (frame.type === "host_status" && (frame.remote !== undefined || frame.away !== undefined) ? "invalid_frame" : undefined)],
  // The reads and removals of a pod bundle are taken only from a connection that said `pod_bundles` (rule 1087).
  [
    "pod_bundles",
    (frame) =>
      frame.type === "bundle_get" ||
      frame.type === "bundle_remove" ||
      frame.type === "app_call" ||
      frame.type === "app_grant" ||
      frame.type === "app_activity_list"
        ? "unknown_frame"
        : undefined,
  ],
  // A pod copy is put and dropped only by a connection that said `vault_pod` (rule 1091).
  ["vault_pod", (frame) => (frame.type === "pod_login_put" || frame.type === "pod_login_drop" ? "unknown_frame" : undefined)],
  // The copy of a login your Sylo made is asked only by a connection that said `pod_made` (rule 1166).
  ["pod_made", (frame) => (frame.type === "pod_login_get" ? "unknown_frame" : undefined)],
  // The lists are read and changed, and a `hello` asked for, only on a connection that said `contacts` (rules 1112 to 1115).
  ["contacts", (frame) => ((CONTACTS_CLIENT_TYPES as readonly string[]).includes(frame.type) ? "unknown_frame" : undefined)],
  // The rest of the chats list is asked only on a connection that said `chats` (rule 1106).
  ["chats", (frame) => (frame.type === "chats_get" ? "unknown_frame" : undefined)],
  // Turning a built-in skill off is taken only from a connection that said `builtin_skills` (rule 1096).
  ["builtin_skills", (frame) => (frame.type === "builtin_skill_set" ? "unknown_frame" : undefined)],
  // The Hub is read through the Sylo only by a connection that said `hub_live`.
  ["hub_live", (frame) => (frame.type === "hub_get" || frame.type === "hub_blob" ? "unknown_frame" : undefined)],
  // A ghost is spoken only on a connection that said `ghost` (rules 1127 to 1134).
  ["ghost", (frame) => ((GHOST_CLIENT_TYPES as readonly string[]).includes(frame.type) ? "unknown_frame" : undefined)],
  // The task card's Undo (a `todo_op` that removes) and Try again (`run_retry`) are taken only from a connection that said `task_card_ops`.
  [
    "task_card_ops",
    (frame) => {
      if (frame.type === "run_retry") {
        return "unknown_frame";
      }
      return frame.type === "todo_op" && frame.op === "remove" ? "invalid_frame" : undefined;
    },
  ],
  // An MCP server is probed and connected only on a connection that said `custom_connectors` (rules 1148 and 1149).
  ["custom_connectors", (frame) => (frame.type === "custom_probe" || frame.type === "custom_connect" ? "unknown_frame" : undefined)],
  // A recipe for the person's picture is asked only on a connection that said `look_recipe` (rule 1116).
  ["look_recipe", (frame) => (frame.type === "look_recipe_ask" ? "unknown_frame" : undefined)],
  // The music frames are taken only from a connection that said `music`.
  ["music", (frame) => ((MUSIC_CLIENT_TYPES as readonly string[]).includes(frame.type) ? "unknown_frame" : undefined)],
  // The Uncensored frames are taken only from a connection that said `uncensored`.
  ["uncensored", (frame) => ((UNCENSORED_CLIENT_TYPES as readonly string[]).includes(frame.type) ? "unknown_frame" : undefined)],
  // A browser says where it runs only on a connection that said `companion_where` (rule 1103).
  ["companion_where", (frame) => (frame.type === "companion_where" ? "unknown_frame" : undefined)],
  // A signed schedule of an app is taken only from a connection that said `pod_app_routines` (rule 1094).
  ["pod_app_routines", (frame) => (frame.type === "app_routine" ? "unknown_frame" : undefined)],
  // A key for an app is taken only from a connection that said `pod_app_server` (rule 1090).
  ["pod_app_server", (frame) => (frame.type === "app_secret_set" || frame.type === "app_secret_clear" ? "unknown_frame" : undefined)],
  [
    "remote_attach",
    (frame) => ((frame.type === "remote_send" || frame.type === "remote_start") && frame.attachments !== undefined ? "invalid_frame" : undefined),
  ],
  // A `remote_send` with no words (`text` is `""`, which the frame schema takes only with attachments) is taken only from a connection that said so.
  // A file staged for a session, and the thread's folder on a send, are taken only from a connection that said `remote_attach_stage`.
  ["remote_attach_stage", remoteAttachStageUse],
  ["remote_attach_alone", (frame) => (frame.type === "remote_send" && frame.text === "" ? "invalid_frame" : undefined)],
  // A folder's listing is asked only on a connection that said `remote_folder_list` (rule 1101).
  ["remote_folder_list", (frame) => (frame.type === "remote_folder_open" ? "unknown_frame" : undefined)],
  // A file found by its bare name is asked only on a connection that said `remote_file_find` (rule 1111).
  ["remote_file_find", (frame) => (frame.type === "remote_file_find" ? "unknown_frame" : undefined)],
  ["remote_follow", (frame) => (frame.type === "remote_read" && frame.follow !== undefined ? "invalid_frame" : undefined)],
  // A signed Remote grant is taken only from a connection that said `remote_grant` (rule 1095).
  ["remote_grant", (frame) => (frame.type === "remote_grant_set" ? "unknown_frame" : undefined)],
  ["remote_marks", (frame) => (frame.type === "remote_mark" ? "unknown_frame" : undefined)],
  // A move is asked only on a connection that said `remote_move`.
  ["remote_move", (frame) => (frame.type === "remote_move" ? "unknown_frame" : undefined)],
  // Allowing other sessions' messages is taken only from a connection that said `remote_peer_allow`.
  ["remote_peer_allow", (frame) => (frame.type === "remote_peer_allow" ? "unknown_frame" : undefined)],
  // A `remote_send` that says it is asked again is taken only from a connection that said `remote_send_once`.
  ["remote_send_once", (frame) => (frame.type === "remote_send" && frame.again !== undefined ? "invalid_frame" : undefined)],
  ["remote_session_attach", remoteSessionAttachUse],
  ["remote_transcript_pictures", (frame) => (frame.type === "remote_picture" ? "unknown_frame" : undefined)],
  // The app's language is taken only from a connection that said `reply_language`.
  ["reply_language", (frame) => (frame.type === "language_set" ? "unknown_frame" : undefined)],
  // The words selected in the message a reply answers are taken only from a connection that said `reply_selection`.
  ["reply_selection", (frame) => (frame.type === "send" && frame.replyTo?.selected !== undefined ? "invalid_frame" : undefined)],
  ["screen_holds", (frame) => (frame.type === "view_open" && frame.screen !== undefined ? "invalid_frame" : undefined)],
  ["signin_hold", (frame) => (frame.type === "signin_hold" ? "unknown_frame" : undefined)],
  ["signin_vault_unreadable", (frame) => (frame.type === "signin_hold" && frame.why === "vault_unreadable" ? "invalid_frame" : undefined)],
  ["web_vault", (frame) => (VAULT_ONLY_TYPES.has(frame.type) ? "unknown_frame" : undefined)],
  // A Windows PC links only from a connection whose `hello` said `windows_host`: a value its minor alone doesn't define, so refused as one (rule 7).
  ["windows_host", (frame) => (frame.type === "host_hello" && frame.platform === "windows" ? "invalid_frame" : undefined)],
];

/** What a frame that only `requests` defines is refused with elsewhere: its types, and its members of `session` and `contacts_set`. */
function usesRequests(frame: ClientFrame | HostFrame): "invalid_frame" | "unknown_frame" | undefined {
  if ((REQUESTS_CLIENT_TYPES as readonly string[]).includes(frame.type)) {
    return "unknown_frame";
  }
  const member = (frame.type === "session" && frame.reason !== undefined) || (frame.type === "contacts_set" && frame.forget !== undefined);
  return member ? "invalid_frame" : undefined;
}

/** The refusal for a frame that uses a capability the connection has not said, or undefined. */
export function undeclaredCap(
  frame: ClientFrame | HostFrame,
  speech: Speech,
  checks: readonly (readonly [Cap, (frame: ClientFrame | HostFrame) => "invalid_frame" | "unknown_frame" | undefined])[] = CAP_CLIENT_CHECKS,
): "invalid_frame" | "unknown_frame" | undefined {
  // What `requests` defines takes `contacts` too, so it is asked of the two together, not as one of `checks` (rules 1113 and 1170 to 1175).
  const asks = speaksRequests(speech.caps) ? undefined : usesRequests(frame);
  if (asks !== undefined) {
    return asks;
  }
  for (const [cap, uses] of checks) {
    const code = speaks(speech, cap) ? undefined : uses(frame);
    if (code !== undefined) {
      return code;
    }
  }
  return undefined;
}

/**
 * What a server connection does with a binary message: it is a data-plane part only on an open connection that said `data_plane` (rule 1085); anywhere else it is `malformed`, as a binary
 * message always was (rule 1). A part that is none is refused with what `decodeDataPart` says; a refusal on an open connection closes nothing.
 */
export function receiveDataPart(
  phase: Phase,
  message: WireMessage,
  connection: Connection,
): { readonly ok: true; readonly part: DataPart } | { readonly ok: false; readonly code: DataPartRefusal; readonly close: boolean } {
  if (typeof message === "string" || phase !== "open" || !speaks({ minor: connection.minor, caps: connection.caps ?? NO_CAPS }, "data_plane")) {
    return { ok: false, code: "malformed", close: closes(phase, "malformed") };
  }
  const decoded = decodeDataPart(message);
  return decoded.ok ? decoded : { ...decoded, close: closes(phase, decoded.code) };
}

/** What the server does with a frame: the frame and the phase it leaves the connection in, or a refusal and whether to close. */
export type Received<Frame = ClientFrame | HostFrame> =
  | { readonly ok: true; readonly phase: Phase; readonly frame: Frame }
  | (Refusal & { readonly close: boolean });

export { FrameError };

type SchemaTable<Frame> = ReadonlyMap<string, z.ZodType<Frame>>;

const clientSchemas: { readonly [Type in ClientFrameType]: z.ZodType<Extract<ClientFrame, { type: Type }>> } = {
  hello: helloFrameSchema,
  send: sendFrameSchema,
  steer: steerFrameSchema,
  stop: stopFrameSchema,
  run_retry: runRetryFrameSchema,
  typing: typingFrameSchema,
  card_answer: cardAnswerFrameSchema,
  session: sessionFrameSchema,
  ping: pingFrameSchema,
  profile: profileFrameSchema,
  erase_thread: eraseThreadFrameSchema,
  delete_message: deleteMessageFrameSchema,
  reaction: reactionFrameSchema,
  pause_host: pauseHostFrameSchema,
  forget_host: forgetHostFrameSchema,
  thread_set: threadSetFrameSchema,
  chats_get: chatsGetFrameSchema,
  approve: approveFrameSchema,
  decline: declineFrameSchema,
  revise: reviseFrameSchema,
  intent_decline: intentDeclineFrameSchema,
  connect_account: connectAccountFrameSchema,
  connect_cancel: connectCancelFrameSchema,
  disconnect_account: disconnectAccountFrameSchema,
  connector_permissions: connectorPermissionsFrameSchema,
  preapproval_set: preapprovalSetFrameSchema,
  preapproval_renew: preapprovalRenewFrameSchema,
  preapproval_dismiss: preapprovalDismissFrameSchema,
  held_cancel: heldCancelFrameSchema,
  reminder_cancel: reminderCancelFrameSchema,
  channel_open: channelOpenFrameSchema,
  channel_data: channelDataFrameSchema,
  channel_close: channelCloseFrameSchema,
  mailbox_put: mailboxPutFrameSchema,
  heads_get: headsGetFrameSchema,
  home_move_begin: homeMoveBeginFrameSchema,
  home_move_abort: homeMoveAbortFrameSchema,
  record_request: recordRequestFrameSchema,
  client_log: clientLogFrameSchema,
  client_log_list: clientLogListFrameSchema,
  thumbs: thumbsFrameSchema,
  visibility: visibilityFrameSchema,
  still_get: stillGetFrameSchema,
  watch_set: watchSetFrameSchema,
  pages_rebuild: pagesRebuildFrameSchema,
  dream_answer: dreamAnswerFrameSchema,
  model_key_check: modelKeyCheckFrameSchema,
  model_set: modelSetFrameSchema,
  model_link_start: modelLinkStartFrameSchema,
  model_link_give: modelLinkGiveFrameSchema,
  model_link_cancel: modelLinkCancelFrameSchema,
  routine_intent: routineIntentFrameSchema,
  task_intent: taskIntentFrameSchema,
  routine_pause: routinePauseFrameSchema,
  routine_run: routineRunFrameSchema,
  routine_set: routineSetFrameSchema,
  place_set: placeSetFrameSchema,
  language_set: languageSetFrameSchema,
  notes_list: notesListFrameSchema,
  note_add: noteAddFrameSchema,
  note_edit: noteEditFrameSchema,
  notes_remove: notesRemoveFrameSchema,
  note_restore: noteRestoreFrameSchema,
  notes_import: notesImportFrameSchema,
  notes_label: notesLabelFrameSchema,
  keeping_set: keepingSetFrameSchema,
  diagnostics_list: diagnosticsListFrameSchema,
  messages_around: messagesAroundFrameSchema,
  messages_search: messagesSearchFrameSchema,
  voice: voiceFrameSchema,
  voice_get: voiceGetFrameSchema,
  sparks_get: sparksGetFrameSchema,
  picture_put: picturePutFrameSchema,
  picture_remove: pictureRemoveFrameSchema,
  picture_get: pictureGetFrameSchema,
  pages_list: pagesListFrameSchema,
  page_get: pageGetFrameSchema,
  page_edit: pageEditFrameSchema,
  page_remove: pageRemoveFrameSchema,
  page_importance: pageImportanceFrameSchema,
  sources_list: sourcesListFrameSchema,
  source_get: sourceGetFrameSchema,
  source_forget: sourceForgetFrameSchema,
  source_import: sourceImportFrameSchema,
  source_delete: sourceDeleteFrameSchema,
  source_resume: sourceResumeFrameSchema,
  greet: greetFrameSchema,
  onboarding_answer: onboardingAnswerFrameSchema,
  feed_list: feedListFrameSchema,
  feed_refresh: feedRefreshFrameSchema,
  feed_brief_set: feedBriefSetFrameSchema,
  feed_delete: feedDeleteFrameSchema,
  feed_restore: feedRestoreFrameSchema,
  feed_move: feedMoveFrameSchema,
  feed_rate: feedRateFrameSchema,
  feed_media_get: feedMediaGetFrameSchema,
  attach_put: attachPutFrameSchema,
  attach_get: attachGetFrameSchema,
  ideas_list: ideasListFrameSchema,
  idea_state: ideaStateFrameSchema,
  idea_rate: ideaRateFrameSchema,
  autonomy_set: autonomySetFrameSchema,
  confirm_answer: confirmAnswerFrameSchema,
  stickers_seen: stickersSeenFrameSchema,
  sticker_claim: stickerClaimFrameSchema,
  todo_op: todoOpFrameSchema,
  journal_list: journalListFrameSchema,
  journal_day: journalDayFrameSchema,
  journal_items_get: journalItemsGetFrameSchema,
  journal_period_get: journalPeriodGetFrameSchema,
  run_detail_get: runDetailGetFrameSchema,
  browser_tasks_get: browserTasksGetFrameSchema,
  activity_list: activityListFrameSchema,
  audit_event: auditEventFrameSchema,
  artifacts_list: artifactsListFrameSchema,
  artifact_get: artifactGetFrameSchema,
  artifact_delete: artifactDeleteFrameSchema,
  artifact_keep: artifactKeepFrameSchema,
  files_list: filesListFrameSchema,
  file_get: fileGetFrameSchema,
  file_delete: fileDeleteFrameSchema,
  app_files_keep: appFilesKeepFrameSchema,
  app_clear: appClearFrameSchema,
  file_copy: fileCopyFrameSchema,
  file_put: filePutFrameSchema,
  folder_make: folderMakeFrameSchema,
  items_move: itemsMoveFrameSchema,
  item_rename: itemRenameFrameSchema,
  items_delete: itemsDeleteFrameSchema,
  items_trash: itemsTrashFrameSchema,
  items_restore: itemsRestoreFrameSchema,
  trash_empty: trashEmptyFrameSchema,
  lock_setup: lockSetupFrameSchema,
  lock_delete: lockDeleteFrameSchema,
  locked_list: lockedListFrameSchema,
  locked_update: lockedUpdateFrameSchema,
  locked_make: lockedMakeFrameSchema,
  lock_open: lockOpenFrameSchema,
  lock_open_declined: lockOpenDeclinedFrameSchema,
  lock_pw_open: lockPwOpenFrameSchema,
  lock_pw_state: lockPwStateFrameSchema,
  lock_pw_set: lockPwSetFrameSchema,
  lock_pw_keep: lockPwKeepFrameSchema,
  lock_pw_remove: lockPwRemoveFrameSchema,
  usage_get: usageGetFrameSchema,
  library_thumb_put: libraryThumbPutFrameSchema,
  library_thumbs_get: libraryThumbsGetFrameSchema,
  apps_set: appsSetFrameSchema,
  prefs_set: prefsSetFrameSchema,
  remote_list: remoteListFrameSchema,
  remote_read: remoteReadFrameSchema,
  remote_send: remoteSendFrameSchema,
  remote_start: remoteStartFrameSchema,
  remote_interrupt: remoteInterruptFrameSchema,
  remote_mark: remoteMarkFrameSchema,
  remote_grant_set: remoteGrantSetFrameSchema,
  data_open: dataOpenFrameSchema,
  data_credit: dataCreditFrameSchema,
  data_close: dataCloseFrameSchema,
  bundle_get: bundleGetFrameSchema,
  bundle_remove: bundleRemoveFrameSchema,
  app_call: appCallFrameSchema,
  app_grant: appGrantFrameSchema,
  app_activity_list: appActivityListFrameSchema,
  pod_login_put: podLoginPutFrameSchema,
  pod_login_drop: podLoginDropFrameSchema,
  pod_login_get: podLoginGetFrameSchema,
  contacts_get: contactsGetFrameSchema,
  contacts_set: contactsSetFrameSchema,
  request_act: requestActFrameSchema,
  requests_get: requestsGetFrameSchema,
  request_evidence_get: requestEvidenceGetFrameSchema,
  peer_send: peerSendFrameSchema,
  peer_items_get: peerItemsGetFrameSchema,
  app_routine: appRoutineFrameSchema,
  builtin_skill_set: builtinSkillSetFrameSchema,
  hub_get: hubGetFrameSchema,
  hub_blob: hubBlobFrameSchema,
  look_recipe_ask: lookRecipeAskFrameSchema,
  custom_probe: customProbeFrameSchema,
  custom_connect: customConnectFrameSchema,
  ghost_send: ghostSendFrameSchema,
  ghost_sync: ghostSyncFrameSchema,
  ghost_close: ghostCloseFrameSchema,
  music_add: musicAddFrameSchema,
  music_edit: musicEditFrameSchema,
  music_keep_take: musicKeepTakeFrameSchema,
  music_list: musicListFrameSchema,
  music_make_cancel: musicMakeCancelFrameSchema,
  music_make: musicMakeFrameSchema,
  music_played: musicPlayedFrameSchema,
  music_remove: musicRemoveFrameSchema,
  uncensored_accept: uncensoredAcceptFrameSchema,
  uncensored_chat: uncensoredChatFrameSchema,
  uncensored_get: uncensoredGetFrameSchema,
  uncensored_set: uncensoredSetFrameSchema,
  playlist_delete: playlistDeleteFrameSchema,
  playlist_put: playlistPutFrameSchema,
  companion_where: companionWhereFrameSchema,
  app_secret_set: appSecretSetFrameSchema,
  app_secret_clear: appSecretClearFrameSchema,
  remote_file: remoteFileFrameSchema,
  remote_picture: remotePictureFrameSchema,
  remote_folder_open: remoteFolderOpenFrameSchema,
  remote_file_find: remoteFileFindFrameSchema,
  remote_move: remoteMoveFrameSchema,
  remote_attach_stage: remoteAttachStageFrameSchema,
  remote_models: remoteModelsFrameSchema,
  remote_setup: remoteSetupFrameSchema,
  remote_peer_allow: remotePeerAllowFrameSchema,
  remote_folders: remoteFoldersFrameSchema,
  know_how_get: knowHowGetFrameSchema,
  know_how_forget: knowHowForgetFrameSchema,
  details_get: detailsGetFrameSchema,
  detail_op: detailOpFrameSchema,
  vault_answer: vaultAnswerFrameSchema,
  companion: companionFrameSchema,
  view_open: viewOpenFrameSchema,
  view_control: viewControlFrameSchema,
  view_close: viewCloseFrameSchema,
  signin_answer: signinAnswerFrameSchema,
  signin_decline: signinDeclineFrameSchema,
  signin_mail: signinMailFrameSchema,
  signin_clear: signinClearFrameSchema,
  signin_hold: signinHoldFrameSchema,
  vault_proof: vaultProofFrameSchema,
  vault_unlock: vaultUnlockFrameSchema,
  vault_lock: vaultLockFrameSchema,
  pay_approve: payApproveFrameSchema,
  pay_decline: payDeclineFrameSchema,
  pay_answer: payAnswerFrameSchema,
  pay_failed: payFailedFrameSchema,
  pay_stop_set: payStopSetFrameSchema,
  call_note: callNoteFrameSchema,
  call_end: callEndFrameSchema,
  calls_list: callsListFrameSchema,
  call_get: callGetFrameSchema,
  call_delete: callDeleteFrameSchema,
  call_settings_set: callSettingsSetFrameSchema,
  voice_clone_put: voiceClonePutFrameSchema,
  voice_clone_delete: voiceCloneDeleteFrameSchema,
  voice_clone_restore: voiceCloneRestoreFrameSchema,
  envelope_set: envelopeSetFrameSchema,
  call_listen: callListenFrameSchema,
  call_listen_answer: callListenAnswerFrameSchema,
  call_listen_close: callListenCloseFrameSchema,
};

const serverSchemas: { readonly [Type in ServerFrameType]: z.ZodType<Extract<ServerFrame, { type: Type }>> } = {
  welcome: welcomeFrameSchema,
  ack: ackFrameSchema,
  message: messageFrameSchema,
  delta: deltaFrameSchema,
  step: stepFrameSchema,
  presence: presenceFrameSchema,
  run_start: runStartFrameSchema,
  run_update: runUpdateFrameSchema,
  run_step: runStepFrameSchema,
  run_end: runEndFrameSchema,
  card: anyCardFrameSchema,
  rekey: rekeyFrameSchema,
  error: errorFrameSchema,
  pong: pongFrameSchema,
  profile: syloProfileFrameSchema,
  thread_erased: threadErasedFrameSchema,
  message_deleted: messageDeletedFrameSchema,
  history: historyFrameSchema,
  reaction: keptReactionFrameSchema,
  hosts: hostsFrameSchema,
  thread: threadFrameSchema,
  chat: chatFrameSchema,
  chats_page: chatsPageFrameSchema,
  approval_refused: approvalRefusedFrameSchema,
  revise_result: reviseResultFrameSchema,
  connectors: connectorsFrameSchema,
  intent_request: intentRequestFrameSchema,
  task_key: taskKeyFrameSchema,
  account_consent: accountConsentFrameSchema,
  account_result: accountResultFrameSchema,
  permissions_result: permissionsResultFrameSchema,
  preapproval_result: preapprovalResultFrameSchema,
  preapprovals: preapprovalsFrameSchema,
  held: heldFrameSchema,
  reminders: remindersFrameSchema,
  channel_data: channelDataFrameSchema,
  channel_closed: channelClosedFrameSchema,
  home_state: homeStateFrameSchema,
  home_ticket: homeTicketFrameSchema,
  mailbox_held: mailboxHeldFrameSchema,
  delivered: deliveredFrameSchema,
  mailbox_refused: mailboxRefusedFrameSchema,
  home_moved: homeMovedFrameSchema,
  home_back: homeBackFrameSchema,
  home_back_progress: homeBackProgressFrameSchema,
  home_move: homeMoveFrameSchema,
  heads: headsFrameSchema,
  record_answer: recordAnswerFrameSchema,
  client_log_page: clientLogPageFrameSchema,
  thumb: thumbFrameSchema,
  still: stillFrameSchema,
  still_none: stillNoneFrameSchema,
  watch_result: watchResultFrameSchema,
  pages_rebuild_result: pagesRebuildResultFrameSchema,
  dream_answer_result: dreamAnswerResultFrameSchema,
  connections_held: connectionsHeldFrameSchema,
  model_settings: modelSettingsFrameSchema,
  model_result: modelResultFrameSchema,
  model_link: modelLinkFrameSchema,
  routine_refused: routineRefusedFrameSchema,
  routines: routinesFrameSchema,
  routine_run_result: routineRunResultFrameSchema,
  routine_run_end: routineRunEndFrameSchema,
  routine_set_result: routineSetResultFrameSchema,
  notes: notesFrameSchema,
  notes_page: notesPageFrameSchema,
  note: noteFrameSchema,
  note_result: noteResultFrameSchema,
  keeping: keepingFrameSchema,
  keeping_result: keepingResultFrameSchema,
  diagnostics: diagnosticsFrameSchema,
  messages_page: messagesPageFrameSchema,
  search_page: searchPageFrameSchema,
  voice_result: voiceResultFrameSchema,
  voice_text: voiceTextFrameSchema,
  voice_audio: voiceAudioFrameSchema,
  sparks: sparksFrameSchema,
  picture: pictureFrameSchema,
  pictures: picturesFrameSchema,
  pages: pagesFrameSchema,
  pages_page: pagesPageFrameSchema,
  page: pageFrameSchema,
  page_article: pageArticleFrameSchema,
  page_result: pageResultFrameSchema,
  page_receipt: pageReceiptFrameSchema,
  receipt: receiptFrameSchema,
  sources: sourcesFrameSchema,
  sources_page: sourcesPageFrameSchema,
  source: sourceFrameSchema,
  source_view: sourceViewFrameSchema,
  source_import_result: sourceImportResultFrameSchema,
  greeting_result: greetingResultFrameSchema,
  onboarding: onboardingFrameSchema,
  onboarding_result: onboardingResultFrameSchema,
  feed: feedFrameSchema,
  feed_brief: feedBriefFrameSchema,
  feed_page: feedPageFrameSchema,
  feed_post: feedPostFrameSchema,
  feed_result: feedResultFrameSchema,
  feed_media: feedMediaFrameSchema,
  attach_result: attachResultFrameSchema,
  attach_body: attachBodyFrameSchema,
  ideas: ideasFrameSchema,
  idea_result: ideaResultFrameSchema,
  autonomy: autonomyFrameSchema,
  autonomy_result: autonomyResultFrameSchema,
  confirm_card: confirmCardFrameSchema,
  stickers: stickersFrameSchema,
  sticker_result: stickerResultFrameSchema,
  todos: todosFrameSchema,
  todo_result: todoResultFrameSchema,
  journal: journalFrameSchema,
  journal_entry: journalEntryFrameSchema,
  journal_summary: journalSummaryFrameSchema,
  journal_page: journalPageFrameSchema,
  journal_result: journalResultFrameSchema,
  journal_items: journalItemsFrameSchema,
  journal_period: journalPeriodFrameSchema,
  journal_changed: journalChangedFrameSchema,
  run_detail: runDetailFrameSchema,
  browser_tasks: browserTasksFrameSchema,
  activity_page: activityPageFrameSchema,
  artifact: artifactFrameSchema,
  artifact_gone: artifactGoneFrameSchema,
  artifacts_page: artifactsPageFrameSchema,
  artifact_body: artifactBodyFrameSchema,
  artifact_result: artifactResultFrameSchema,
  file: fileFrameSchema,
  file_gone: fileGoneFrameSchema,
  files_page: filesPageFrameSchema,
  file_body: fileBodyFrameSchema,
  file_put_ack: filePutAckFrameSchema,
  files_result: filesResultFrameSchema,
  folder: folderFrameSchema,
  folder_gone: folderGoneFrameSchema,
  locked_page: lockedPageFrameSchema,
  lock_open_request: lockOpenRequestFrameSchema,
  lock_put_request: lockPutRequestFrameSchema,
  lock_pw_result: lockPwResultFrameSchema,
  usage: usageFrameSchema,
  library_thumb_result: libraryThumbResultFrameSchema,
  library_thumb: libraryThumbFrameSchema,
  message_state: messageStateFrameSchema,
  apps: appsFrameSchema,
  prefs: prefsFrameSchema,
  remote_sessions: remoteSessionsFrameSchema,
  remote_lines: remoteLinesFrameSchema,
  remote_result: remoteResultFrameSchema,
  remote_file_part: remoteFilePartFrameSchema,
  remote_folder: remoteFolderFrameSchema,
  remote_file_found: remoteFileFoundFrameSchema,
  remote_model_list: remoteModelListFrameSchema,
  remote_setup_result: remoteSetupResultFrameSchema,
  remote_folder_list: remoteFolderListFrameSchema,
  remote_moved: remoteMovedFrameSchema,
  remote_marks: remoteMarksFrameSchema,
  data_ok: dataOkFrameSchema,
  data_refused: dataRefusedFrameSchema,
  data_blocks: dataBlocksFrameSchema,
  data_sessions: dataSessionsFrameSchema,
  data_end: dataEndFrameSchema,
  bundles: bundlesFrameSchema,
  bundle_data: bundleDataFrameSchema,
  app_result: appResultFrameSchema,
  app_grants: appGrantsFrameSchema,
  app_activity: appActivityFrameSchema,
  pod_logins: podLoginsFrameSchema,
  pod_login_copy: podLoginCopyFrameSchema,
  contacts: contactsFrameSchema,
  contacts_page: contactsPageFrameSchema,
  contacts_result: contactsResultFrameSchema,
  peer_result: peerResultFrameSchema,
  peer_item: peerItemFrameSchema,
  peer_items: peerItemsFrameSchema,
  request_card: requestCardFrameSchema,
  request_answer: requestAnswerFrameSchema,
  request_gone: requestGoneFrameSchema,
  request_result: requestResultFrameSchema,
  requests_end: requestsEndFrameSchema,
  request_evidence: requestEvidenceFrameSchema,
  app_routines: appRoutinesFrameSchema,
  builtin_skills: builtinSkillsFrameSchema,
  hub_state: hubStateFrameSchema,
  hub_data: hubDataFrameSchema,
  look_recipe_result: lookRecipeResultFrameSchema,
  custom_proposed: customProposedFrameSchema,
  custom_consent: customConsentFrameSchema,
  ghost_reply: ghostReplyFrameSchema,
  ghost_lost: ghostLostFrameSchema,
  music_gone: musicGoneFrameSchema,
  music_job: musicJobFrameSchema,
  music_page: musicPageFrameSchema,
  music_result: musicResultFrameSchema,
  music_track: musicTrackFrameSchema,
  uncensored: uncensoredFrameSchema,
  playlist: playlistFrameSchema,
  playlist_gone: playlistGoneFrameSchema,
  app_secrets: appSecretsFrameSchema,
  know_how: knowHowFrameSchema,
  details: detailsFrameSchema,
  vault_request: vaultRequestFrameSchema,
  companion_refused: companionRefusedFrameSchema,
  companion_end: companionEndFrameSchema,
  devices: devicesFrameSchema,
  device_removed: deviceRemovedFrameSchema,
  vault_state: vaultStateFrameSchema,
  vault_refused: vaultRefusedFrameSchema,
  view_offer: viewOfferFrameSchema,
  view_refused: viewRefusedFrameSchema,
  view_end: viewEndFrameSchema,
  signin: signinFrameSchema,
  signin_mail: signinMailServerFrameSchema,
  pay: payFrameSchema,
  pay_request: payRequestFrameSchema,
  pay_refused: payRefusedFrameSchema,
  pay_stop: payStopFrameSchema,
  pay_waiting: payWaitingFrameSchema,
  call: callFrameSchema,
  call_line: callLineFrameSchema,
  call_result: callResultFrameSchema,
  calls_page: callsPageFrameSchema,
  call_record: callRecordFrameSchema,
  call_gone: callGoneFrameSchema,
  call_settings: callSettingsFrameSchema,
  call_settings_result: callSettingsResultFrameSchema,
  voice_clone: voiceCloneFrameSchema,
  voice_clone_result: voiceCloneResultFrameSchema,
  envelope: envelopeFrameSchema,
  envelope_result: envelopeResultFrameSchema,
  call_listen_offer: callListenOfferFrameSchema,
  call_listen_end: callListenEndFrameSchema,
};

const hostSchemas: { readonly [Type in HostFrameType]: z.ZodType<Extract<HostFrame, { type: Type }>> } = {
  hello: helloFrameSchema,
  ping: pingFrameSchema,
  host_hello: hostHelloFrameSchema,
  host_status: hostStatusFrameSchema,
  host_event: hostEventFrameSchema,
  host_result: hostResultFrameSchema,
  host_code: hostCodeFrameSchema,
  host_unit: hostUnitFrameSchema,
  host_leave: hostLeaveFrameSchema,
  data_ok: dataOkFrameSchema,
  data_refused: dataRefusedFrameSchema,
  data_blocks: dataBlocksFrameSchema,
  data_sessions: dataSessionsFrameSchema,
  data_end: dataEndFrameSchema,
};

const toHostSchemas: { readonly [Type in ToHostFrameType]: z.ZodType<Extract<ToHostFrame, { type: Type }>> } = {
  welcome: welcomeFrameSchema,
  error: errorFrameSchema,
  pong: pongFrameSchema,
  host_call: hostCallFrameSchema,
  host_cancel: hostCancelFrameSchema,
  host_pause: hostPauseFrameSchema,
  remote_grant: hostRemoteGrantFrameSchema,
  host_unit_result: hostUnitResultFrameSchema,
  host_journal: hostJournalFrameSchema,
  data_open: hostDataOpenFrameSchema,
  data_credit: dataCreditFrameSchema,
  data_close: dataCloseFrameSchema,
};

// Maps, not the objects above: the type comes from the wire, and a plain object would answer `toString` or `__proto__`.
const clientTable: SchemaTable<ClientFrame> = new Map(Object.entries(clientSchemas));
// The frames of the vault connection (rule 1077) and the ones only it sends: no other role's connection takes them (rule 75).
const VAULT_ONLY_TYPES: ReadonlySet<string> = new Set(["vault_proof", "vault_unlock", "vault_lock"]);
// What a client's connection takes: every client frame but `companion`, the companion's role's own (rules 75 and 250), and the vault connection's.
const deviceClientTable: SchemaTable<ClientFrame> = new Map([...clientTable].filter(([type]) => type !== "companion" && !VAULT_ONLY_TYPES.has(type)));
// What a browser's companion takes: every client frame but the vault connection's.
const companionTable: SchemaTable<ClientFrame> = new Map([...clientTable].filter(([type]) => !VAULT_ONLY_TYPES.has(type)));
// What the vault connection takes (rule 1077): its own three, the sign-in answer and decline (rule 1078), `hello` and `ping`, and nothing else.
// Beside those, the Locked frames the key page relays for its app tab (client protocol, the web relay): the statements a web passkey signs are taken only here, where the
// edge proved the device that signed them (crypto objects spec, rule 250). `file_put` and `items_move` are taken only as Locked's (`vaultRefusal`).
// Not `lock_setup` or `lock_delete`: they carry no statement, so a page unlocked by the unlock check alone (not a fresh Locked check) could install a lock it chose or wipe every locked item.
// Nor `locked_update`: a rename takes no statement, so a script in the app tab could overwrite every record inside Locked; a browser does not rename there.
export const VAULT_LOCK_TYPES: readonly string[] = [
  ...DRIVE_LOCKED_CLIENT_FRAMES.filter((type) => type !== "lock_setup" && type !== "lock_delete" && type !== "locked_update"),
  "lock_pw_open",
  "lock_pw_state",
  "file_put",
  "items_move",
];
const VAULT_TAKES: ReadonlySet<string> = new Set(["hello", "ping", "signin_answer", "signin_decline", "signin_hold", ...VAULT_ONLY_TYPES, ...VAULT_LOCK_TYPES]);
const vaultTable: SchemaTable<ClientFrame> = new Map([...clientTable].filter(([type]) => VAULT_TAKES.has(type)));
const serverTable: SchemaTable<ServerFrame> = new Map(Object.entries(serverSchemas));
const hostTable: SchemaTable<HostFrame> = new Map(Object.entries(hostSchemas));
const toHostTable: SchemaTable<ToHostFrame> = new Map(Object.entries(toHostSchemas));

/** Every frame type a client sends. */
export const clientFrameTypes: readonly string[] = [...clientTable.keys()];
/** Every frame type the server sends a client. */
export const serverFrameTypes: readonly string[] = [...serverTable.keys()];
/** Every frame type a host sends. */
export const hostFrameTypes: readonly string[] = [...hostTable.keys()];
/** Every frame type the server sends a host. */
export const toHostFrameTypes: readonly string[] = [...toHostTable.keys()];

/** Decodes a frame a client sent, without the connection's phase; the server uses `receiveClientFrame`. */
export function decodeClientFrame(message: WireMessage): Decoded<ClientFrame> {
  const envelope = readEnvelope(message, clientTable, Number.POSITIVE_INFINITY, true);
  return envelope.ok ? readMembers(envelope) : envelope;
}

/** Decodes a frame the server sent a client. A client drops a refused frame; a newer server's frames refuse as `unsupported_version`. */
export function decodeServerFrame(message: WireMessage): Decoded<ServerFrame> {
  const envelope = readEnvelope(message, serverTable, Number.POSITIVE_INFINITY, true);
  return envelope.ok ? readMembers(envelope) : envelope;
}

/** Decodes a frame a host sent, without the connection's phase; the server uses `receiveClientFrame`. */
export function decodeHostFrame(message: WireMessage): Decoded<HostFrame> {
  const envelope = readEnvelope(message, hostTable);
  return envelope.ok ? readMembers(envelope) : envelope;
}

/** Decodes a frame the server sent a host. A host drops a refused frame, as a client does. */
export function decodeToHostFrame(message: WireMessage): Decoded<ToHostFrame> {
  const envelope = readEnvelope(message, toHostTable);
  return envelope.ok ? readMembers(envelope) : envelope;
}

/**
 * Whether a `watch_set` names what its connection's minor doesn't know, so it is refused as malformed: the cadence of the inbox brief (rule 936) below
 * `WATCH_CADENCE_MINOR`, the morning plan's switch (rule 895) below `WATCH_PLAN_MINOR`.
 */
function watchSetTooNew(frame: { readonly cadence?: unknown; readonly plan?: unknown }, minor: number): boolean {
  return (frame.cadence !== undefined && minor < WATCH_CADENCE_MINOR) || (frame.plan !== undefined && minor < WATCH_PLAN_MINOR);
}

/**
 * Decodes a frame from a client, a host or a companion on a server connection in `phase`. Before `hello` only `hello` and `ping` are taken;
 * a host's connection then takes only `host_hello` and `ping`, and a companion's only `companion` and `ping`; until it is open, any refusal
 * closes it. An open companion's connection refuses what only a full device sends (rule 253).
 */
export function receiveClientFrame(
  phase: Phase,
  message: WireMessage,
  connection: Connection & { readonly role: "client" | "companion" | "vault" },
): Received<ClientFrame>;
export function receiveClientFrame(phase: Phase, message: WireMessage, connection: Connection & { readonly role: "host" }): Received<HostFrame>;
export function receiveClientFrame(phase: Phase, message: WireMessage, connection: Connection): Received;
export function receiveClientFrame(phase: Phase, message: WireMessage, connection: Connection): Received {
  const isHost = connection.role === "host";
  const table: SchemaTable<ClientFrame | HostFrame> = tableOf(connection.role);
  const envelope = readEnvelope(message, table, connection.minor, connection.caps?.has("pod_app_numbers") === true);
  if (!envelope.ok) {
    return { ...envelope, close: closes(phase, envelope.code) };
  }
  const phaseCode = phaseRefusal(phase, envelope.type, connection.role, connection.caps);
  const decoded = phaseCode === undefined ? readMembers(envelope) : refuse(phaseCode, envelope.clientMessageId);
  if (!decoded.ok) {
    return { ...decoded, close: closes(phase, decoded.code) };
  }
  // A host speaks minor 1 or more, and has no transcript to resume (rule 76); a companion speaks minor 20 or more (rule 250).
  if (decoded.frame.type === "hello" && ((isHost && !opensHost(decoded.frame)) || (connection.role === "companion" && decoded.frame.minor < COMPANION_MINOR))) {
    return { ok: false, code: "invalid_frame", close: closes(phase, "invalid_frame") };
  }
  if (decoded.frame.type === "watch_set" && watchSetTooNew(decoded.frame, connection.minor)) {
    return { ok: false, code: "malformed", close: closes(phase, "malformed") };
  }
  // A frame names only what the connection's minor defines (rules 176, 184, 237, 297, 371 and 462).
  if (!fitsMinor(decoded.frame, connection.minor)) {
    return { ok: false, code: "invalid_frame", close: closes(phase, "invalid_frame") };
  }
  const capCode = undeclaredCap(decoded.frame, { minor: connection.minor, caps: connection.caps ?? NO_CAPS });
  if (capCode !== undefined) {
    return { ok: false, code: capCode, close: closes(phase, capCode) };
  }
  const roleCode = roleRefusal(decoded.frame, connection);
  if (roleCode !== undefined) {
    return { ok: false, code: roleCode, close: false };
  }
  return { ok: true, phase: nextPhase(phase, decoded.frame.type, connection.role), frame: decoded.frame };
}

// What a browser's companion is refused after the frame decodes: a view frame below 1.70, where the person's browser task is watched from a full device
// (rules 345 and 725); a connect from COMPANION_CONNECT_MINOR on is for the web alone, where the browser comes back to is never a phone's return (rules 1039
// and 1040); and what a full device's word alone gives, such as taking the mark off a fact or setting an importance (rule 253).
function companionRefusal(frame: ClientFrame | HostFrame, minor: number): "device_required" | "invalid_frame" | undefined {
  if (COMPANION_VIEW_TYPES.has(frame.type) && minor < COMPANION_VIEW_MINOR) {
    return "device_required";
  }
  if (COMPANION_CONNECT_TYPES.has(frame.type)) {
    if (minor < COMPANION_CONNECT_MINOR) {
      return "device_required";
    }
    if (frame.type === "connect_account" && frame.return !== "web") {
      return "invalid_frame";
    }
  }
  return setsByDeviceOnly(frame) ? "device_required" : undefined;
}

// What a companion or the vault connection is refused after the frame decodes.
function roleRefusal(frame: ClientFrame | HostFrame, connection: Connection): "device_required" | "invalid_frame" | undefined {
  if (connection.role === "companion") {
    return companionRefusal(frame, connection.minor);
  }
  return connection.role === "vault" && vaultRefused(frame, connection.caps ?? NO_CAPS) ? "invalid_frame" : undefined;
}

// Whether the vault connection may not take this frame: a first file part or a move that is not Locked's, or a Locked frame on a connection that did not say `drive_locked`. Only the web relay of the key page sends them.
function vaultRefused(frame: ClientFrame | HostFrame, caps: ReadonlySet<string>): boolean {
  if (!VAULT_LOCK_TYPES.includes(frame.type)) {
    return false;
  }
  if (!caps.has("drive_locked")) {
    return true;
  }
  if (frame.type === "file_put") {
    // a part after the first carries no `locked`: it continues the upload this connection opened with a Locked first part (an upload is kept per connection), so alone it opens nothing
    return frame.part === 1 && frame.locked === undefined;
  }
  return frame.type === "items_move" && frame.locked === undefined && frame.opens === undefined;
}

// Whether a frame of a client names only members the connection's `minor` defines: the setting's store marker, a note op's subjects, the
// mark, importance and fade and an import's task, `part` on a read of a source, and what a profile calls the person, and `draft` on a take.
function fitsMinor(frame: ClientFrame | HostFrame, minor: number): boolean {
  if (frame.type === "keeping_set") {
    return keepingSetFits(frame, minor);
  }
  if (isNoteOp(frame)) {
    return noteOpFits(frame, minor);
  }
  if (frame.type === "source_get") {
    return sourceGetFits(frame, minor);
  }
  if (frame.type === "voice") {
    return voiceFits(frame, minor);
  }
  // the retired switch "fill by itself only into my paired Chromes" and the number of tasks at once are members only a connection of the minor that added each defines (rule 1000)
  if (frame.type === "prefs_set") {
    return (
      (frame.chromesOnly === undefined || minor >= PREFS_CHROMES_MINOR) &&
      (frame.tasksAtOnce === undefined || minor >= TASKS_AT_ONCE_MINOR) &&
      (frame.remoteJournal === undefined || minor >= HOST_UNIT_MINOR)
    );
  }
  // the mode that asks nothing before a tool is a value only a connection of the minor that added it defines (rule 844)
  if (frame.type === "remote_start") {
    return frame.mode !== "bypassPermissions" || minor >= REMOTE_MODE_MINOR;
  }
  return frame.type !== "profile" || profileFits(frame, minor);
}

// An edit that takes the sensitive mark away or sets an importance (rules 381 and 382), a profile that sets or resets the personality (rule 615),
// and letting your Sylo pay again (rule 662): a browser's companion never makes one. The number of tasks at once (rule 1000) is the same: it changes what the person's work may spend, so only a full device sets it.
function setsByDeviceOnly(frame: ClientFrame | HostFrame): boolean {
  return (
    (frame.type === "note_edit" && (frame.sensitive === false || frame.importance !== undefined)) ||
    (frame.type === "profile" && frame.personality !== undefined) ||
    // The soul in use is the person's word, given on a device (rule 836). Adding an app is checked against the record the server holds, in the object.
    (frame.type === "apps_set" && (frame.soul !== undefined || frame.soulOff !== undefined || frame.shown !== undefined)) ||
    (frame.type === "pay_stop_set" && !frame.on) ||
    (frame.type === "prefs_set" && (frame.tasksAtOnce !== undefined || frame.remoteJournal !== undefined))
  );
}

// The frames a connection of `role` sends: a host's, a companion's (every client frame), or a client's (all but `companion`).
function tableOf(role: Role): SchemaTable<ClientFrame | HostFrame> {
  switch (role) {
    case "host":
      return hostTable;
    case "companion":
      return companionTable;
    case "vault":
      return vaultTable;
    case "client":
      return deviceClientTable;
  }
}

/**
 * The wire text of a client frame, of any minor this codec knows. Throws `FrameError` for a frame the server would refuse; whether the
 * connection's minor defines it is the client's to check (rule 10).
 */
export function encodeClientFrame(frame: ClientFrame): string {
  return encode(frame, clientTable, CODEC_MINOR);
}

/**
 * The wire text of a server frame for a client whose connection speaks `minor`, the newest by default. Throws `FrameError` for a frame that client
 * would refuse: a type or a card kind its minor doesn't define, below minor 5 a `reaction` of your Sylo's (rule 122), below minor 10 a
 * `welcome` that says the server's highest minor (rule 10), or below minor 20 one with a challenge (rule 250). A client of minor 0 gets a
 * `device` step as `other`, without its app (rule 87),
 * and one below the minor that added them gets a frame without the subjects of its notes (rule 184), the turn it names, a delta's run and
 * the setting's marker (rule 177), your Sylo's `profile` without what it calls the person (rule 237), a run without its progress, brief and
 * kind (rule 282), and below minor 36 a browser task as a task, without a hand-over or control (rule 345). A capability's frames, members and values reach a
 * connection only when its `speech` names it (`caps.ts`, rule 10): a bare minor speaks none, so a call site that does not pass one is sent the lowered frame.
 */
export function encodeServerFrame(frame: ServerFrame, speech: Speech | number = PROTOCOL_MINOR, lowerings: Lowerings = CAP_LOWERINGS): string {
  const { minor, caps } = typeof speech === "number" ? { minor: speech, caps: NO_CAPS } : speech;
  return encode(frame, serverTable, minor, (checked) => forCaps(forMinor(minor < 1 ? withoutDeviceStep(checked) : checked, minor), caps, lowerings));
}

/** What this build speaks: its newest minor and every capability it says in its `hello`, an install's own among them. */
export const OWN_SPEECH: Speech = { minor: PROTOCOL_MINOR, caps: new Set<string>([...ADVERTISED_CAPS, ...INSTALL_CAPS]) };

/**
 * A server frame this build kept, read back the way this build read it live: written with the build's own full speech (`OWN_SPEECH`), so no lowering strips a
 * member it speaks, then decoded. Every keeper of frames (a kept chat, the open frames a session restores) reads through this one function: a bare minor writes
 * a frame for a connection that speaks no capability, and the kept frame would lose `turn`, `opener` and the rest. Throws `FrameError` for a frame this build
 * would refuse.
 */
export function rereadOwn(frame: ServerFrame): Decoded<ServerFrame> {
  return decodeServerFrame(encodeServerFrame(frame, OWN_SPEECH));
}

/**
 * The wire text of a host's frame, up to the newest minor this codec writes: a host's frames past a client's own minor (a host's proof, rule 972)
 * are for a connection whose minor defines them, which the sender knows. Throws `FrameError` for a frame the server would refuse.
 */
export function encodeHostFrame(frame: HostFrame): string {
  return encode(frame, hostTable, CODEC_MINOR);
}

/** The wire text of a frame for a host, up to the newest minor this codec writes (rules 975 and 976). Throws `FrameError` for a frame hosts would refuse. */
export function encodeToHostFrame(frame: ToHostFrame): string {
  return encode(frame, toHostTable, CODEC_MINOR);
}

/**
 * The `error` frame the server sends for a refusal. It names the version the server implements, of the `minor` it speaks (the newest by default),
 * so a client can tell a version mismatch from a bug.
 */
export function errorFrame(refusal: Refusal, minor: number = PROTOCOL_MINOR): ErrorFrame {
  return {
    type: "error",
    code: refusal.code,
    version: `${PROTOCOL_MAJOR}.${minor}`,
    ...(refusal.clientMessageId === undefined ? {} : { clientMessageId: refusal.clientMessageId }),
  };
}

/**
 * What a sealed server answers a `session`, `send` or `steer` it can't check or store, holding none of the account's chain, once the
 * backend's last answer for it was `unknown_account` (rule 262): on a connection of `minor` 21 or more, `error` `unknown_account`, carrying a
 * message's `clientMessageId`; on an older one, nothing (rule 264). The error names `serverMinor`, the server's own, as every refusal does.
 */
export function accountGoneAnswer(
  frame: Pick<SessionFrame, "type"> | Pick<SendFrame | SteerFrame, "type" | "clientMessageId">,
  minor: number,
  serverMinor: number = PROTOCOL_MINOR,
): ErrorFrame | undefined {
  if (minor < UNKNOWN_ACCOUNT_MINOR) {
    return undefined;
  }
  return errorFrame(frame.type === "session" ? { ok: false, code: "unknown_account" } : refuse("unknown_account", frame.clientMessageId), serverMinor);
}

/**
 * What the server does with a person's message it took and could not keep, `times` the times it has so far failed for that `clientMessageId` (rule 17): the first
 * time it closes the connection with 1011, so the client connects again and resends it at once (rule 19); again, on a connection that speaks `send_not_kept`, it
 * answers `error` `not_kept` carrying the id, which the client shows as not sent (rule 12), and on one that doesn't, nothing, as before.
 */
export function notKeptAnswer(
  clientMessageId: string,
  times: number,
  speech: Speech,
  serverMinor: number = PROTOCOL_MINOR,
): { readonly close: typeof closeCodes.internal } | ErrorFrame | undefined {
  if (times <= 1) {
    return { close: closeCodes.internal };
  }
  return speaks(speech, "send_not_kept") ? errorFrame(refuse("not_kept", clientMessageId), serverMinor) : undefined;
}

interface Envelope<Frame> {
  readonly ok: true;
  readonly type: string;
  readonly members: Readonly<Record<string, unknown>>;
  readonly schema: z.ZodType<Frame>;
  readonly clientMessageId: string | undefined;
}

// The members of an app's frame that hold the app's data, whose numbers need not be whole (rule 1097).
const APP_DATA_MEMBERS = ["args", "result"] as const;

function isAppFrameType(type: unknown): boolean {
  return type === "app_call" || type === "app_result";
}

// Strict JSON; but an `app_call` or `app_result` may have a number with a fraction or an exponent inside its `args` or `result` where `appNumbers` takes it,
// every other member staying strict.
function readJson(message: string, appNumbers: boolean): JsonResult {
  const strict = parseStrictJson(message);
  if (strict.ok || !appNumbers) {
    return strict;
  }
  const app = parseStrictJson(message, { fractionsIn: APP_DATA_MEMBERS });
  return app.ok && isRecord(app.value) && isAppFrameType(app.value.type) ? app : strict;
}

// `minor` is the connection's, when the receiver knows it: a type a later minor added is unknown on it (rule 75).
function readEnvelope<Frame>(message: WireMessage, table: SchemaTable<Frame>, minor = Number.POSITIVE_INFINITY, appNumbers = true): Envelope<Frame> | Refusal {
  if (typeof message !== "string") {
    return refuse(message.byteLength > MAX_FRAME_BYTES ? "frame_too_large" : "malformed");
  }
  if (isLonger(message, MAX_LONGEST_FRAME_BYTES)) {
    return refuse("frame_too_large");
  }
  // Past rule 1's limit only a frame that carries an article or a document whole may go, on a connection that takes it, and within its own
  // limit; anything else, readable or not, is too large, as it was before those frames were (rules 194 and 437).
  const long = isLonger(message, MAX_FRAME_BYTES);
  const json = readJson(message, appNumbers);
  if (long && !(json.ok && isRecord(json.value) && json.value.v === PROTOCOL_MAJOR && carriesLong(json.value.type, table, minor, message))) {
    return refuse("frame_too_large");
  }
  if (!json.ok || !isRecord(json.value)) {
    return refuse("malformed");
  }
  const { v, ...members } = json.value;
  const clientMessageId = idOf(members.clientMessageId);
  if (v !== PROTOCOL_MAJOR) {
    return refuse("unsupported_version", clientMessageId);
  }
  const type = members.type;
  const schema = typeof type === "string" ? table.get(type) : undefined;
  if (typeof type !== "string" || schema === undefined || minorOf(type) > minor) {
    return refuse("unknown_frame", clientMessageId);
  }
  if (newerThan(type, members, minor)) {
    return refuse("invalid_frame", clientMessageId);
  }
  return { ok: true, type, members, schema, clientMessageId };
}

// The part of `newerThan` for the person's own model: `xai` and `forget` (rule 922), `chatgpt` (rule 940) `local` (rule 1070) and an `openai` app of a local choice (rule 1071), each on a connection below the minor that added it.
function newerModelThan(type: string, members: Record<string, unknown>, minor: number): boolean {
  return (
    (type === "model_key_check" && members.provider === "xai" && minor < MODEL_PROVIDERS_MINOR) ||
    (type === "model_set" && (members.provider === "xai" || typeof members.forget === "string") && minor < MODEL_PROVIDERS_MINOR) ||
    ((type === "model_key_check" || type === "model_set") &&
      typeof members.provider === "string" &&
      isLinkProvider(members.provider) &&
      minor < MODEL_LINK_MINOR) ||
    (type === "model_set" && typeof members.forget === "string" && isLinkProvider(members.forget) && minor < MODEL_LINK_MINOR) ||
    ((type === "model_key_check" || type === "model_set") &&
      typeof members.provider === "string" &&
      isLocalProvider(members.provider) &&
      minor < MODEL_LOCAL_MINOR) ||
    (type === "model_set" && typeof members.forget === "string" && isLocalProvider(members.forget) && minor < MODEL_LOCAL_MINOR) ||
    (type === "model_set" && isRecord(members.local) && members.local.app === "openai" && minor < MODEL_OPENAI_MINOR)
  );
}

// The `mode` and `model` words to a coding session go with are a member only a connection of `REMOTE_FOLDERS_MINOR` defines, a `remote_read` that says `last` or `before` (a session read from its end) one of `REMOTE_TAIL_MINOR` (rule 844), and one that names a `task` one of `REMOTE_TASKS_MINOR` (rule 844).
function newerRemoteThan(type: string, members: Record<string, unknown>, minor: number): boolean {
  if (type === "remote_read") {
    return (
      ((members.last !== undefined || members.before !== undefined) && minor < REMOTE_TAIL_MINOR) || (members.task !== undefined && minor < REMOTE_TASKS_MINOR)
    );
  }
  return type === "remote_send" && (members.mode !== undefined || members.model !== undefined) && minor < REMOTE_FOLDERS_MINOR;
}

// Whether `model` is one of the three a `remote_start` named before `REMOTE_MODELS_MINOR` (rule 844).
function isFallbackModel(model: string): boolean {
  return (codeModels as readonly string[]).includes(model);
}

// Whether `apps` (the list of an `apps_set`, not yet checked) docks more than `BAR_TABS` apps, which no connection below `DOCK_MINOR` is shown or sends (rule 836):
// its record holds at most five `tab` entries, so a list with more is a frame this connection's own build never makes.
function dockedPastTheBar(apps: unknown): boolean {
  return Array.isArray(apps) && apps.filter((entry) => isRecord(entry) && entry.place === "tab").length > BAR_TABS;
}

// The part of `newerThan` for an `apps_set`: its `shown` (rule 836) and a sixth docked app, each on a connection below the minor that added it.
function newerAppsThan(type: string, members: Record<string, unknown>, minor: number): boolean {
  return type === "apps_set" && ((members.shown !== undefined && minor < HUB_SHOWN_MINOR) || (minor < DOCK_MINOR && dockedPastTheBar(members.apps)));
}

/** Whether a `send` carries a member a later minor added than the connection's: its attachments (rule 558), the message it replies to (rule 642) or the message it taps (rule 1028). */
function newerSend(members: Record<string, unknown>, minor: number): boolean {
  return (
    (members.attachments !== undefined && minor < ATTACH_MINOR) ||
    (members.replyTo !== undefined && minor < REPLY_MINOR) ||
    (members.tapped !== undefined && minor < TAPPED_MINOR)
  );
}

// Whether a client frame carries a member a later minor added than the connection's, which is not one of the frame on a connection below it:
// `attachments` of a `send` (rule 558), its `replyTo` (rule 642), the `rename` op of a `todo_op` (rule 613), the `machine` of a `host_hello` (rule 825) and
// its platform `cloud` (rule 888), the `newest` of a `messages_around` (rule 1074), the `seq` and the event `result` of a `host_code` (rule 884), the numbers a person allows in the call
// settings (rule 920), and the `shown` and a sixth docked app of an `apps_set` (rule 836).
function newerThan(type: string, members: Record<string, unknown>, minor: number): boolean {
  return (
    (type === "sparks_get" && members.breakdown !== undefined && minor < SPARKS_BREAKDOWN_MINOR) ||
    (type === "call_settings_set" && isRecord(members.settings) && members.settings.allowed !== undefined && minor < ALLOWED_LINES_MINOR) ||
    (type === "host_hello" && members.platform === "cloud" && minor < CLOUD_HOST_MINOR) ||
    (type === "send" && newerSend(members, minor)) ||
    (type === "view_open" && members.shape !== undefined && minor < VIEW_WHY_MINOR) ||
    (type === "todo_op" && members.op === "rename" && minor < TODO_NAME_MINOR) ||
    (type === "host_hello" && members.machine !== undefined && minor < HOST_MACHINE_MINOR) ||
    newerRemoteThan(type, members, minor) ||
    (type === "messages_around" && members.newest !== undefined && minor < MESSAGES_NEWEST_MINOR) ||
    (type === "remote_start" && typeof members.model === "string" && !isFallbackModel(members.model) && minor < REMOTE_MODELS_MINOR) ||
    (type === "host_code" && (members.seq !== undefined || members.event === "result") && minor < CODE_REPORT_MINOR) ||
    (type === "host_code" && (members.event === "command" || members.event === "command_over") && minor < CODE_COMMAND_MINOR) ||
    newerAppsThan(type, members, minor) ||
    newerModelThan(type, members, minor)
  );
}

// Whether `text` is longer than `limit` UTF-8 bytes. A UTF-16 unit is one to three UTF-8 bytes (a surrogate pair is two units, four bytes), so
// most texts need no count.
function isLonger(text: string, limit: number): boolean {
  return text.length > limit || (text.length * 3 > limit && utf8Length(text) > limit);
}

// Whether `type` is a frame of `table`'s that may carry an article or a document whole, on a connection of `minor`, and `message` is within
// the limit of its type (rules 194 and 437).
function carriesLong(type: unknown, table: SchemaTable<unknown>, minor: number, message: string): boolean {
  return typeof type === "string" && frameLimit(type) > MAX_FRAME_BYTES && table.has(type) && minorOf(type) <= minor && !isLonger(message, frameLimit(type));
}

function readMembers<Frame>(envelope: Envelope<Frame>): Decoded<Frame> {
  const parsed = envelope.schema.safeParse(envelope.members);
  return parsed.success ? { ok: true, frame: parsed.data } : refuse("invalid_frame", envelope.clientMessageId);
}

function encode<Frame extends { readonly type: string }>(
  frame: Frame,
  table: SchemaTable<Frame>,
  minor: number = PROTOCOL_MINOR,
  adapt: (checked: Frame) => Frame = (checked) => checked,
): string {
  const parsed = frameMinor(frame) > minor ? undefined : table.get(frame.type)?.safeParse(frame);
  if (parsed === undefined) {
    throw new FrameError("unknown_frame");
  }
  if (!parsed.success) {
    throw new FrameError("invalid_frame");
  }
  const text = JSON.stringify({ v: PROTOCOL_MAJOR, ...adapt(parsed.data) });
  if (utf8Length(text) > frameLimit(frame.type)) {
    throw new FrameError("frame_too_large");
  }
  // What an app's frame carries must read back the way a peer reads it: one it would refuse whole (an unpaired surrogate in a string) is not sent (rule 1097).
  if (isAppFrameType(frame.type) && !parseStrictJson(text, { fractionsIn: APP_DATA_MEMBERS }).ok) {
    throw new FrameError("invalid_frame");
  }
  return text;
}

function phaseRefusal(phase: Phase, type: string, role: Role, caps: ReadonlySet<string> | undefined): ErrorCode | undefined {
  switch (phase) {
    case "hello":
      return type === "hello" || type === "ping" ? undefined : "hello_required";
    case "host_hello":
    case "companion":
    case "vault":
      if (type === "hello") {
        return "hello_repeated";
      }
      return takenWhileWaiting(phase, type) ? undefined : "hello_required";
    case "open":
      if (type === "hello" || type === "host_hello" || type === "companion" || type === "vault_proof") {
        return "hello_repeated";
      }
      return role === "companion" && companionRefused(type, caps) ? "device_required" : undefined;
  }
}

// What a companion's open connection leaves to a full device (rule 253): the device-only frames, and the Remote requests that act on the computer unless its
// connection said `remote_any_client` (rule 844). `remote_picture` is a read, so a connection that said `remote_transcript_pictures` takes it as well (rule 1083).
function companionRefused(type: string, caps: ReadonlySet<string> | undefined): boolean {
  if (DEVICE_ONLY_TYPES.has(type)) {
    // A pod app's frames are a companion's where its connection said `pod_apps_any_client` (lab only); `app_routine` never is.
    return !(POD_ANY_CLIENT_TYPES.has(type) && caps?.has("pod_apps_any_client") === true);
  }
  if (!REMOTE_ANY_CLIENT_TYPES.has(type) || caps?.has("remote_any_client") === true) {
    return false;
  }
  return !(type === "remote_picture" && caps?.has("remote_transcript_pictures") === true);
}

// What a host's or a companion's connection takes before it is open: its own frame and `ping`, and a companion the account's public chain, to
// know where the person's Sylo lives before it proves anything (rule 967).
function takenWhileWaiting(phase: "host_hello" | "companion" | "vault", type: string): boolean {
  return type === (phase === "vault" ? "vault_proof" : phase) || type === "ping" || (phase === "companion" && type === "heads_get");
}

// A client's connection is open once its hello is taken; a host's then waits for `host_hello`, and a companion's for `companion`.
const AFTER_HELLO: { readonly [Kind in Role]: Phase } = { client: "open", host: "host_hello", companion: "companion", vault: "vault" };

function nextPhase(phase: Phase, type: string, role: Role): Phase {
  if (type === "hello") {
    return AFTER_HELLO[role];
  }
  return type === "host_hello" || type === "companion" || type === "vault_proof" ? "open" : phase;
}

function opensHost(hello: HelloFrame): boolean {
  return hello.minor >= 1 && hello.afterSeq === 0;
}

// A client of minor 0 knows no `device` step, so it gets one as `other`, the kind for anything else, and without the app it can't read.
function withoutDeviceStep(frame: ServerFrame): ServerFrame {
  if (frame.type !== "step" || frame.kind !== "device") {
    return frame;
  }
  const { app, ...step } = frame;
  return { ...step, kind: "other" };
}

function isNoteOp(frame: ClientFrame | HostFrame): frame is NoteOpFrame {
  return frame.type === "note_add" || frame.type === "note_edit" || frame.type === "note_restore" || frame.type === "notes_import";
}

function minorOf(type: string): number {
  return typeMinors.get(type) ?? 0;
}

// Until a connection is open the server can't know its peer speaks this protocol (or, for a host, is one), and one of another major never will.
function closes(phase: Phase, code: ErrorCode): boolean {
  return phase !== "open" || code === "unsupported_version";
}

function refuse(code: ErrorCode, clientMessageId?: string): Refusal {
  return clientMessageId === undefined ? { ok: false, code } : { ok: false, code, clientMessageId };
}

function idOf(value: unknown): string | undefined {
  return typeof value === "string" && ID_PATTERN.test(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
