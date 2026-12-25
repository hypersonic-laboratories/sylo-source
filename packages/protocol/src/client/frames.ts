// The frames of the client protocol (docs/specs/client-protocol/v1.md): what a client and the person's Sylo send each other over a WebSocket.

import * as z from "zod";
import { permissionLevels, recordBackends } from "../connectors/record.ts";
import {
  announcedChannelsSchema,
  DATA_LARGE_TYPES,
  DATA_SERVER_TYPES,
  dataBlocksFrameSchema,
  dataCloseFrameSchema,
  dataCreditFrameSchema,
  dataEndFrameSchema,
  dataOkFrameSchema,
  dataOpenFrameSchema,
  dataRefusedFrameSchema,
  dataSessionsFrameSchema,
  hostDataOpenFrameSchema,
  hostDataSchema,
  MAX_DATA_FRAME_BYTES,
} from "../data-plane.ts";
import { utf8Length } from "../json.ts";
import { isHost, isOrigin, MAX_ORIGIN_LENGTH } from "../origin.ts";
import { SERVER_PROOF_CHARS } from "../server-proof.ts";
import { estimateTokens } from "../tokens.ts";
import {
  APPS_MINOR,
  appEntrySchema,
  appId,
  appsListSchema,
  appsProblem,
  cappedApps,
  DOCK_MINOR,
  HUB_SHOWN_MINOR,
  HUB_SPEND_MINOR,
  HUB_STATUS_MINOR,
  hubStatusSchema,
  MAX_APPS,
  routineSkillsSchema,
  SPARKS_APPS_MINOR,
  savedSkillsSchema,
  shownSchema,
  soulBaseShape,
} from "./apps.ts";
import {
  ARTIFACT_ID,
  artifactCodes,
  artifactCursor,
  artifactFormats,
  artifactOutcomes,
  artifactPageProblem,
  artifactRefSchema,
  artifactResultCodes,
  HTML_DOCUMENT_MINOR,
  MAX_ARTIFACT_BODY_FRAME_BYTES,
  MAX_ARTIFACT_BYTES,
  MAX_ARTIFACT_PAGE,
  messageArtifactsSchema,
  PICTURE_MINOR,
} from "./artifacts.ts";
import {
  ATTACH_FILE_MINOR,
  ATTACH_LIMITS,
  ATTACH_MINOR,
  type AttachmentRef,
  attachCodes,
  attachCutHolds,
  attachData,
  attachId,
  attachKinds,
  attachMime,
  attachmentsLine,
  attachName,
  attachOutcomes,
  attachViews,
  MAX_ATTACH_BODY_FRAME_BYTES,
  MAX_ATTACH_IDS,
  MAX_ATTACH_TEXT,
  messageAttachmentsSchema,
  sendAttachmentsSchema,
} from "./attachments.ts";
import { activityEntrySchema, auditEventSchema, MAX_ACTIVITY_PAGE } from "./audit.ts";
import { BUILTIN_SKILLS_CLIENT_TYPES, BUILTIN_SKILLS_SERVER_TYPES, builtinSkillSetFrameSchema, builtinSkillsFrameSchema } from "./builtin-skills.ts";
import {
  ALLOWED_LINES_MINOR,
  CALL_CLIENT_TYPES,
  CALL_MINOR,
  CALL_SERVER_TYPES,
  CALL_VOICES_MINOR,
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
  DEVICE_ONLY_CALL_TYPES,
  envelopeFrameSchema,
  envelopeResultFrameSchema,
  envelopeSetFrameSchema,
  settingsForMinor,
  voiceCloneDeleteFrameSchema,
  voiceCloneFrameSchema,
  voiceClonePutFrameSchema,
  voiceCloneRestoreFrameSchema,
  voiceCloneResultFrameSchema,
  voiceForMinor,
} from "./call.ts";
import { CAP_NAME, CAPS_MINOR, type Cap, MAX_HELLO_CAPS } from "./caps.ts";
import {
  CLIENT_LOG_CLIENT_TYPES,
  CLIENT_LOG_MINOR,
  CLIENT_LOG_SERVER_TYPES,
  clientLogFrameSchema,
  clientLogListFrameSchema,
  clientLogPageFrameSchema,
} from "./client-log.ts";
import { CODE_COMMAND_MINOR, CODE_REPORT_MINOR, MAX_CODE_COMMAND, MAX_CODE_RESULT_TEXT, MAX_CODE_SEQ } from "./code-reports.ts";
import { COMPANION_CONNECT_CLIENT_TYPES, COMPANION_CONNECT_MINOR, COMPANION_CONNECT_SERVER_TYPES, MAX_HELD_CONNECTIONS } from "./companion-connect.ts";
import { connectorPermissionsFrameSchema, PERMISSIONS_MINOR, permissionsResultFrameSchema } from "./connector-permissions.ts";
import {
  CONTACTS_CLIENT_TYPES,
  CONTACTS_SERVER_TYPES,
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
import {
  CUSTOM_CLIENT_TYPES,
  CUSTOM_SERVER_TYPES,
  customConnectFrameSchema,
  customConsentFrameSchema,
  customProbeFrameSchema,
  customProposedFrameSchema,
} from "./custom-connectors.ts";
import {
  DETAILS_CLIENT_TYPES,
  DETAILS_MINOR,
  DETAILS_SERVER_TYPES,
  detailOpFrameSchema,
  detailsFrameSchema,
  detailsGetFrameSchema,
  PEOPLE_MINOR,
} from "./details.ts";
import { DREAM_CLIENT_TYPES, DREAM_MINOR, DREAM_SERVER_TYPES, dreamOutcomes } from "./dream.ts";
import { DRIVE_USAGE_MINOR } from "./drive.ts";
import {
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
  lockPwKeepFrameSchema,
  lockPwOpenFrameSchema,
  lockPwRemoveFrameSchema,
  lockPwResultFrameSchema,
  lockPwSetFrameSchema,
  lockPwStateFrameSchema,
} from "./drive-locked-pw.ts";
import { FEED_BRIEF_MAX, feedBriefWireSchema, feedGoneSchema, feedWirePostSchema, postPlace, wirePostBeforeRating, wirePostBeforeVisuals } from "./feed.ts";
import {
  appClearFrameSchema,
  appFilesKeepFrameSchema,
  FILES_CLIENT_TYPES,
  FILES_MINOR,
  FILES_SERVER_TYPES,
  type FileRef,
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
  GHOST_CLIENT_TYPES,
  GHOST_SERVER_TYPES,
  ghostCloseFrameSchema,
  ghostLostFrameSchema,
  ghostReplyFrameSchema,
  ghostSendFrameSchema,
  ghostSyncFrameSchema,
} from "./ghost.ts";
import {
  channelClosedFrameSchema,
  channelCloseFrameSchema,
  channelDataFrameSchema,
  channelOpenFrameSchema,
  deliveredFrameSchema,
  devicesHomeSchema,
  HOME_BACK_SERVER_TYPES,
  HOME_CLIENT_TYPES,
  HOME_COMPANION_CLIENT_TYPES,
  HOME_COMPANION_MINOR,
  HOME_COMPANION_SERVER_TYPES,
  HOME_MINOR,
  HOME_MOVE_CLIENT_TYPES,
  HOME_MOVE_SERVER_TYPES,
  HOME_RECORD_CLIENT_TYPES,
  HOME_RECORD_SERVER_TYPES,
  HOME_SERVER_TYPES,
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
  welcomeHomeSchema,
} from "./home.ts";
import {
  HOST_UNIT_HOST_TYPES,
  HOST_UNIT_MINOR,
  HOST_UNIT_TO_HOST_TYPES,
  hostJournalFrameSchema,
  hostUnitFrameSchema,
  hostUnitResultFrameSchema,
} from "./host-units.ts";
import { HUB_LIVE_CLIENT_TYPES, HUB_LIVE_SERVER_TYPES, hubBlobFrameSchema, hubDataFrameSchema, hubGetFrameSchema, hubStateFrameSchema } from "./hub-live.ts";
import { IDEAS_WIRE_MAX, ideaId, ideaRatings, ideaStates, ideaWireSchema } from "./ideas.ts";
import {
  debriefSchema,
  endLinesSchema,
  isJournalDay,
  journalDaySchema,
  journalEntrySchema,
  journalPageProblem,
  MAX_JOURNAL_PAGE_DAYS,
  MAX_JOURNAL_SUMMARY,
  MAX_OLD_RUN_SUMMARY,
  MAX_RUN_DETAIL_STEPS,
  MAX_RUN_SUMMARY,
  RUN_DEBRIEF_MINOR,
  RUN_SUMMARY_MINOR,
  TASK_END_MINOR,
} from "./journal.ts";
import {
  JOURNAL_ITEMS_MINOR,
  journalChangedFrameSchema,
  journalItemsFrameSchema,
  journalItemsGetFrameSchema,
  journalPeriodFrameSchema,
  journalPeriodGetFrameSchema,
} from "./journal-items.ts";
import { leaveOutProblem, MAX_LEFT_OUT } from "./keeping.ts";
import {
  KNOW_HOW_CLIENT_TYPES,
  KNOW_HOW_MINOR,
  KNOW_HOW_SERVER_TYPES,
  knowHowForgetFrameSchema,
  knowHowFrameSchema,
  knowHowGetFrameSchema,
} from "./know-how.ts";
import {
  LIBRARY_THUMB_CLIENT_TYPES,
  LIBRARY_THUMB_MINOR,
  LIBRARY_THUMB_SERVER_TYPES,
  libraryThumbFrameSchema,
  libraryThumbPutFrameSchema,
  libraryThumbResultFrameSchema,
  libraryThumbsGetFrameSchema,
} from "./library-thumbs.ts";
import { LOOK_RECIPE_CLIENT_TYPES, LOOK_RECIPE_SERVER_TYPES, lookRecipeAskFrameSchema, lookRecipeResultFrameSchema } from "./look-recipe.ts";
import { MESSAGE_STATE_MINOR, MESSAGE_STATE_SERVER_TYPES, messageStateFrameSchema } from "./message-states.ts";
import {
  MODEL_CLIENT_TYPES,
  MODEL_LINK_CLIENT_TYPES,
  MODEL_LINK_MINOR,
  MODEL_LINK_SERVER_TYPES,
  MODEL_LOCAL_MINOR,
  MODEL_MINOR,
  MODEL_OPENAI_MINOR,
  MODEL_PROVIDERS_MINOR,
  MODEL_SERVER_TYPES,
  type ModelConnection,
  type ModelProblemKind,
  modelKeyCheckFrameSchema,
  modelLinkCancelFrameSchema,
  modelLinkFrameSchema,
  modelLinkGiveFrameSchema,
  modelLinkStartFrameSchema,
  modelProvidersBefore104,
  modelProvidersBefore110,
  modelProvidersBeforeLocal,
  modelResultFrameSchema,
  modelSetFrameSchema,
  modelSettingsFrameSchema,
} from "./model.ts";
import {
  MUSIC_CLIENT_TYPES,
  MUSIC_SERVER_TYPES,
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
import { MAX_PICTURE_DATA, MAX_PICTURE_GET, MAX_PICTURES, PICTURE_KEY, pictureRefusals } from "./pictures.ts";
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
  POD_APP_ROUTINES_CLIENT_TYPES,
  POD_APP_ROUTINES_SERVER_TYPES,
  POD_APP_SERVER_CLIENT_TYPES,
  POD_APP_SERVER_SERVER_TYPES,
  POD_BUNDLE_CLIENT_TYPES,
  POD_BUNDLE_SERVER_TYPES,
} from "./pod-bundles.ts";
import {
  POD_LOGIN_CLIENT_TYPES,
  POD_LOGIN_SERVER_TYPES,
  POD_MADE_CLIENT_TYPES,
  POD_MADE_SERVER_TYPES,
  podLoginCopyFrameSchema,
  podLoginDropFrameSchema,
  podLoginGetFrameSchema,
  podLoginPutFrameSchema,
  podLoginsFrameSchema,
} from "./pod-logins.ts";
import {
  heldCancelFrameSchema,
  heldFrameSchema,
  PREAPPROVAL_CLIENT_TYPES,
  PREAPPROVAL_MINOR,
  PREAPPROVAL_SERVER_TYPES,
  preapprovalDismissFrameSchema,
  preapprovalRenewFrameSchema,
  preapprovalResultFrameSchema,
  preapprovalSetFrameSchema,
  preapprovalsFrameSchema,
} from "./preapproval.ts";
import { driveViewSchema, mepediaGraphSchema, PREFS_CHROMES_MINOR, PREFS_MINOR, TASKS_AT_ONCE_MINOR, tasksAtOnceSchema } from "./prefs.ts";
import { MAX_REBUILD_PAGES, REBUILD_CLIENT_TYPES, REBUILD_MINOR, REBUILD_SERVER_TYPES, rebuildWhys } from "./rebuild.ts";
import { RECEIPT_CHANGES, RECEIPT_SCHEDULE_MINOR, RECEIPT_TARGET, RECEIPTS_MINOR, receiptStandings } from "./receipts.ts";
import { MAX_RELAYS, relayServerSchema } from "./relay.ts";
import {
  REMINDER_CLIENT_TYPES,
  REMINDER_SERVER_TYPES,
  REMINDERS_MINOR,
  reminderCancelFrameSchema,
  remindersFrameSchema,
  SCHEDULE_DATES_MINOR,
  scheduleDatesSchema,
} from "./reminders.ts";
import {
  isRemoteFilePath,
  MAX_REMOTE_FILE_BYTES,
  MAX_REMOTE_FILE_DATA,
  MAX_REMOTE_FILE_NAME,
  MAX_REMOTE_FILE_PARTS,
  MAX_REMOTE_FILE_PATH,
  MAX_REMOTE_FOLDER_ENTRIES,
  MAX_REMOTE_FOUND,
  MAX_REMOTE_PICTURE_LINE,
  MAX_REMOTE_PICTURES_OF_LINE,
  REMOTE_FILE_PART_BYTES,
  REMOTE_FILES_CLIENT_TYPES,
  REMOTE_FILES_MINOR,
  REMOTE_FILES_SERVER_TYPES,
  REMOTE_FIND_CLIENT_TYPES,
  REMOTE_FIND_SERVER_TYPES,
  REMOTE_FOLDER_CLIENT_TYPES,
  REMOTE_FOLDER_SERVER_TYPES,
  remoteFilePartBytes,
  remoteFolderEntryKinds,
} from "./remote-files.ts";
import {
  MAX_MODEL_DESCRIPTION,
  MAX_MODEL_NAME,
  MAX_MODEL_VALUE,
  MAX_REMOTE_MODELS,
  MODEL_VALUE,
  REMOTE_MODELS_CLIENT_TYPES,
  REMOTE_MODELS_MINOR,
  REMOTE_MODELS_SERVER_TYPES,
} from "./remote-models.ts";
import {
  REMOTE_SETUP_CLIENT_TYPES,
  REMOTE_SETUP_MINOR,
  REMOTE_SETUP_SERVER_TYPES,
  type RemoteSetupAct,
  type RemoteSetupFix,
  type RemoteSetupState,
  remoteSetupActs,
  remoteSetupFixes,
  remoteSetupFixOf,
  remoteSetupStates,
} from "./remote-setup.ts";
import {
  isPeersReason,
  peersReasons,
  REQUEST_ID,
  REQUESTS_CLIENT_TYPES,
  REQUESTS_SERVER_TYPES,
  requestActFrameSchema,
  requestAnswerFrameSchema,
  requestCardFrameSchema,
  requestEvidenceFrameSchema,
  requestEvidenceGetFrameSchema,
  requestGoneFrameSchema,
  requestResultFrameSchema,
  requestsEndFrameSchema,
  requestsGetFrameSchema,
} from "./requests.ts";
import { MAX_ALLOW_TEXT, ROUTINE_ALLOW_MINOR } from "./routine-allow.ts";
import { ROUTINE_TITLE_MINOR } from "./routine-title.ts";
import { BY_ITSELF_WHYS, type ByItselfWhy } from "./signin-by-itself.ts";
import { MAX_STARTER_ID, STARTER_ID } from "./starters.ts";
import { MAX_STICKER_ID, STICKER_ID } from "./stickers.ts";
import { taskEmojiSchema } from "./task-emoji.ts";
import {
  STILL_CLIENT_TYPES,
  STILL_MINOR,
  STILL_SERVER_TYPES,
  stillFrameSchema,
  stillGetFrameSchema,
  stillNoneFrameSchema,
  THUMB_CLIENT_TYPES,
  THUMB_MINOR,
  THUMB_SERVER_TYPES,
  thumbFrameSchema,
  thumbsFrameSchema,
} from "./thumbs.ts";
import { reminderReceiptHolds, todoReceiptHolds } from "./todo-receipts.ts";
import {
  MAX_STARTERS_OFFERED,
  MAX_TODO_ITEMS,
  MAX_TODO_ORDER,
  MAX_TODO_TITLE,
  TODO_ID,
  TODO_ORDER_KEY,
  todoBys,
  type todoCodes,
  todoItemsProblem,
  todoOps,
  todoOutcomes,
  todoStates,
  todoVias,
} from "./todos.ts";
import {
  UNCENSORED_CLIENT_TYPES,
  UNCENSORED_SERVER_TYPES,
  uncensoredAcceptFrameSchema,
  uncensoredChatFrameSchema,
  uncensoredFrameSchema,
  uncensoredGetFrameSchema,
  uncensoredSetFrameSchema,
} from "./uncensored.ts";
import {
  VAULT_REQUEST_CLIENT_TYPES,
  VAULT_REQUEST_MINOR,
  VAULT_REQUEST_SERVER_TYPES,
  VAULT_SHEET_MINOR,
  vaultAnswerFrameSchema,
  vaultAskMinor,
  vaultRequestFrameSchema,
} from "./vault-requests.ts";
import { VISIBILITY_CLIENT_TYPES, VISIBILITY_MINOR, visibilityFrameSchema } from "./visibility.ts";
import { customWordsSchema, MAX_VOICE_DATA, MAX_VOICE_MS, MAX_VOICE_PARTS, voiceAudioCodes, voiceFormats, voiceResultCodes } from "./voice.ts";
import {
  LOOK_MINOR,
  ROUTINE_SET_MINOR,
  WATCH_CADENCE_MINOR,
  WATCH_CADENCES,
  WATCH_CLIENT_TYPES,
  WATCH_MINOR,
  WATCH_PLAN_MINOR,
  WATCH_SERVER_TYPES,
  watchOutcomes,
  watchRefusals,
} from "./watch.ts";
import { WORK_SOURCE_MINOR, workSourceSchema } from "./work-source.ts";

export {
  ATTACH_FILE_MINOR,
  LIBRARY_THUMB_MINOR,
  MESSAGE_STATE_MINOR,
  PREFS_CHROMES_MINOR,
  PREFS_MINOR,
  RECEIPT_SCHEDULE_MINOR,
  RUN_DEBRIEF_MINOR,
  RUN_SUMMARY_MINOR,
  SCHEDULE_DATES_MINOR,
  TASK_END_MINOR,
  TASKS_AT_ONCE_MINOR,
  VISIBILITY_MINOR,
};
/**
 * The minor from which an `intent_request` may name `workspace`, the home folder of the person's Sylo's box (rule 102), which a connection
 * below it never gets. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a
 * renumbering touches.
 */
export const WORKSPACE_MINOR = 93;
/**
 * The minor from which a host may be the code host in the person's box, the platform `cloud` (rules 887 to 889), which a connection below it is
 * never told of. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const CLOUD_HOST_MINOR = 94;
export const PROTOCOL_MAJOR = 1;
/** The minor that added `vault` on a browser task's `run_update`: its hand-over waits on a request only a full device's Vault answers (rule 915). */
export const VAULT_HANDOVER_MINOR = 101;
/**
 * The minor from which a task's last page can be asked for at near full size (rules 890 to 892), which a connection below it never is sent. The highest,
 * so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export {
  ALLOWED_LINES_MINOR,
  CALL_VOICES_MINOR,
  COMPANION_CONNECT_MINOR,
  DREAM_MINOR,
  DRIVE_USAGE_MINOR,
  HOST_UNIT_MINOR,
  HTML_DOCUMENT_MINOR,
  hostJournalFrameSchema,
  hostUnitFrameSchema,
  hostUnitResultFrameSchema,
  isRemoteFilePath,
  JOURNAL_ITEMS_MINOR,
  journalChangedFrameSchema,
  journalItemsFrameSchema,
  journalItemsGetFrameSchema,
  journalPeriodFrameSchema,
  journalPeriodGetFrameSchema,
  LOOK_MINOR,
  MAX_HELD_CONNECTIONS,
  MAX_REMOTE_FILE_BYTES,
  MAX_REMOTE_FILE_DATA,
  MAX_REMOTE_FILE_NAME,
  MAX_REMOTE_FILE_PARTS,
  MAX_REMOTE_FILE_PATH,
  MAX_REMOTE_FOLDER_ENTRIES,
  MAX_REMOTE_FOUND,
  MODEL_LINK_MINOR,
  MODEL_LOCAL_MINOR,
  MODEL_MINOR,
  MODEL_OPENAI_MINOR,
  MODEL_PROVIDERS_MINOR,
  PICTURE_MINOR,
  REBUILD_MINOR,
  REMOTE_FILE_PART_BYTES,
  REMOTE_FILES_MINOR,
  REMOTE_MODELS_MINOR,
  REMOTE_SETUP_MINOR,
  type RemoteSetupAct,
  type RemoteSetupFix,
  type RemoteSetupState,
  ROUTINE_SET_MINOR,
  remoteFilePartBytes,
  remoteSetupActs,
  remoteSetupFixes,
  remoteSetupFixOf,
  remoteSetupStates,
  STILL_MINOR,
  VAULT_SHEET_MINOR,
  WATCH_CADENCE_MINOR,
  WATCH_MINOR,
  WATCH_PLAN_MINOR,
  WORK_SOURCE_MINOR,
};
/**
 * The minor that added the week's Sparks by category (rules 931 to 934): `breakdown` on `sparks_get` and on the `sparks` answer.
 * Code skips 105: that minor is on main and is spec-only (the email card, rule 294 amended; `hello.minor` and `session.minor` are unchanged), so no peer
 * ever puts 105 on the wire and no code constant names it. A connection below 106 is neither sent the members nor accepted with them. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const SPARKS_BREAKDOWN_MINOR = 106;
/**
 * The minor that added `Fares` and `Stays` to UI blocks (rules 937 to 939): flights and places to stay the person picks with a tap. A connection below
 * it reads a block that names one as its plain text.
 */
export const FARES_MINOR = 109;
/**
 * The minor that added `Quote` to UI blocks (rules 983 and 984): a written piece, such as an email draft with its To and Subject, shown whole on
 * one card and never split into messages. A connection below it reads a block that names one as its plain text. 134 and 135 are spec-only and
 * 136 is a host's, so this is the first client minor after `WATCH_PLAN_MINOR`, and `PROTOCOL_MINOR` follows it.
 */
export const QUOTE_MINOR = 137;
/**
 * The minor that added a thumbs up or down on a feed post (rules 964 to 966): the op `feed_rate`, which a connection below it is refused, and `rating`
 * on a post a thumbs up lights. 111 is the home spec, whose code is already here; 113 is spec-only (the mailbox's `mailbox_held`), and 114 is `HOME_COMPANION_MINOR`.
 * The highest a cloud Sylo speaks: its own `SERVER_MINOR` follows it, while the clients' `PROTOCOL_MINOR` is higher (below).
 */
export const FEED_RATE_MINOR = 112;
/**
 * The minor that lets a sealed `view_offer` carry `hands` (rule 766): the extension's signed `hands` grant, which the viewer checks against its own
 * chain to take the extension's key from, so any full device of the account can watch any of its Chromes. A connection below it is sent an offer
 * without the member and keeps the grants it made itself. 120 to 123 are other branches'. This number and the spec are all a renumbering touches;
 * It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const VIEW_HANDS_MINOR = 124;
/**
 * The minor that told a view's end apart by why it ended and let a viewer say its shape (rules 343 and 338): `view_end` with the reasons `window_gone`
 * (the task's window was closed in the person's Chrome) and `chrome_exit` (the Chrome itself was closed), and `shape` on `view_open`, the shape of the
 * picture the device draws, in points. A connection below it is written the first as `ended` and `expired`, and refused the second like any member it
 * doesn't know. 148 to 151 are other changes' and add no code, as 105 did. It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const VIEW_WHY_MINOR = 152;
/**
 * The minor that told a device a payment request is asked again and that the Chrome it depends on is away (rule 1001): `pay` with `asked`, how many times the task
 * offered the checkout (from 2; a first ask carries none), and `link` `away` while the Chrome's link is down (none while it is up). A connection below it is sent
 * the frame without them and reads the request as it always did. 159 is another change's, a spec version with no minor. It is the minor `PROTOCOL_MINOR`,
 * `SESSION_MINOR` and the server's speak.
 */
export const PAY_ASKED_MINOR = 160;
/**
 * The minor that gave a task its whole history of steps (rules 322 and 849): the second line `detail` on a `run_detail`'s steps, `earlier` on a
 * `run_detail` that has steps older than the ones it holds, and `before` on a `run_detail_get`, which asks for the steps just older than the
 * one it names. A connection below it is sent the frame without the first two and never asks with the third. 165 to 207 are other changes' and
 * add no code here. It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const STEP_HISTORY_MINOR = 228;
/**
 * The minor that told a device what a fact keeps of its past (rules 1015 and 1016): `until`, the local day it stops being current, `claim`, what kind of claim it is,
 * and `replacedBy`, the fact that took its place, on a note. A connection below it is sent the note without them. `PEOPLE_MINOR` (186) is after it.
 */
export const FACT_HISTORY_MINOR = 171;
export { PEOPLE_MINOR };
/**
 * The minor that added the sign-in request for a link emailed to the person (rule 739): a `signin` with `link`, which has no `fill`, `key`, `signed` or `grant`; and
 * the device's `signin_clear`, the one word that lets your Sylo look in the mail by itself. It goes to no connection below it, whole. 178 to 186 are other changes'. It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const SIGNIN_LINK_MINOR = 190;
/**
 * The minor that let a `Connect` card name an app other than the person's email (rule 291): `Connect("slack")` draws the card that connects it, and a connection
 * below it reads the card as a line of words naming the app (rule 275). It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const CONNECT_ANY_MINOR = 191;
/**
 * The minor that told a device which chat a choice card was asked in (rule 33): `thread` on a `choice` `card`, the side thread of the turn or run that asked, absent for the
 * main thread, as an approval card has it. A connection below it is sent the card without it and shows it in the main chat, as it always did. It is the minor `PROTOCOL_MINOR`,
 * `SESSION_MINOR` and the server's speak.
 */
export const CHOICE_THREAD_MINOR = 201;
/**
 * The minor that told a device how a rebuild of the pages stands (rules 969 to 971): `check` on a `pages_rebuild` asks only that, and `pages_rebuild_result` carries `done` and
 * `total` (the pages written of those elected, the rest waiting for the nights) and the reason `idle`. A connection below it is sent neither. It is the minor `PROTOCOL_MINOR`,
 * `SESSION_MINOR` and the server's speak.
 */
export const REBUILD_PROGRESS_MINOR = 203;
/**
 * The minor that let a device start a coding session that asks nothing before a tool (rule 844): `mode` `bypassPermissions` on a `remote_start`, the person's own choice on their
 * own device ("Don't ask"). A connection below it that sends it is refused as `invalid_frame` (rule 7), and a server of this minor passes it to a host that takes it (the device-host
 * spec, rule 43). It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak. 224 to 227 are other changes'.
 */
export const REMOTE_MODE_MINOR = 230;
/**
 * The minor that told a device which earlier session a coding run carries on (rule 844): `resumes` on the run's entry in a `remote_sessions`, the id of the session the person's
 * message continued, so a client shows that conversation in front of the run's and folds the ended session into the run. A connection below it is sent the entry without it.
 * It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak, above `REMOTE_MODE_MINOR` (230).
 */
export const REMOTE_RESUMES_MINOR = 239;
/**
 * The minor that told a device the folders a new coding session can start in (rule 1051): `remote_folders` asks a linked computer and `remote_folder_list` answers, and
 * `remote_send` may carry the `mode` and the `model` the words go with (rule 844). A connection below it is sent and takes none of it. It is the minor `PROTOCOL_MINOR`,
 * `SESSION_MINOR` and the server's speak, above `REMOTE_RESUMES_MINOR` (239).
 */
export const REMOTE_FOLDERS_MINOR = 240;
/**
 * The minor that told a device a coding session of the person's is listed though its folder is not one they turned Coding sessions on for (rule 844): `readable` `false` on the
 * session's entry in a `remote_sessions`, so a client lists it, and says plainly which folder to turn on for which computer when it is opened, and asks the computer for none of
 * its lines. A connection below it is sent the list without those sessions, which it could only show as sessions that cannot be opened. It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR`
 * and the server's speak, above `SPARKS_APPS_MINOR` (261).
 */
export const REMOTE_READABLE_MINOR = 262;
/**
 * The minor that told a device a payment is a repeat of one that ended earlier (rule 1001): `pay` and a purchase's approval card with `repeat`, when that earlier
 * purchase ended (epoch milliseconds), for the purchase the person asked for another of or a routine's next day. A connection below it is sent the frame without it. 161
 * to 176 are other changes'. 178 to 186 are other open changes' too.
 */
export const PAY_REPEAT_MINOR = 177;
/**
 * The minor that added task keys (rules 1022 to 1027): `task_key` and `task_intent`. A task started with `sylo task start --long` is offered once to a device,
 * which answers with a task intent signed with a presence key, and the server then works that task with no device connected. A connection below it is sent
 * none of it. It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const TASK_KEY_MINOR = 222;
/**
 * The minor that let a device read a session from its end and upwards (rule 844): `last` and `before` on a `remote_read` of a session, and `first` and `earlier` on
 * the `remote_lines` that answers one, so a long transcript opens on its newest lines in one call and its earlier lines come a page at a time. A connection below it
 * is sent the answer without them and can send neither. It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const REMOTE_TAIL_MINOR = 229;
/**
 * The minor that let `messages_around` carry `newest: true` instead of `seq` (rules 1074 and 1075): the newest messages of a side thread, for a chat
 * opened with none of its messages among the latest 200 a device holds. The highest wire minor of its time, so `PROTOCOL_MINOR` and the server's
 * follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const MESSAGES_NEWEST_MINOR = 244;

/**
 * The minor that let a device say a `send` is a tap on a quick reply (rules 269 and 1028): `tapped` on a `send`, the `messageId` of the message of your Sylo's whose `Button`, `Option`,
 * `@Reply`, fare or stay it tapped, beside the label as the words. A message from a device of this minor without it was typed, whatever its words; from a device below it, a tap and a
 * typed message are the same frame, so the server tells them by the quick replies of your Sylo's messages still in view (the commands spec, rule 169). A connection below it is sent nothing
 * different. It is 254, above main's top when it was taken (1.253, `MODEL_OPENAI_MINOR`, 1.249, a sign-in request that reaches the phones, which changed no wire, 1.248, `TASKS_AT_ONCE_MINOR`, 1.244, `MESSAGES_NEWEST_MINOR`, 1.242, one control for signing in by itself, which changed no wire, 1.241, `MODEL_LOCAL_MINOR`, 1.240, `REMOTE_FOLDERS_MINOR`, 1.239, `REMOTE_RESUMES_MINOR`, 1.238, `HUB_SPEND_MINOR`), and after the claims of 1.243 and 1.245 that other lanes made first (#2063, #2076). It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const TAPPED_MINOR = 254;
/**
 * The minor that let a task's step say what it was given and what came back (rules 322 and 849): `call` and `result` on a `run_step` and on a `run_detail`'s
 * steps, so a screen that reads a task as a transcript opens each tool call to its arguments and its answer. A connection below it is sent the frame
 * without them; and `wrote`, a kind of step for a message the task wrote to your Sylo, whole in `words` (a connection below it reads a plain step). The number is the next free one at the time of writing; it is renumbered to main's top plus one when it merges. It is the minor
 * `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak.
 */
export const STEP_CALLS_MINOR = 256;
/**
 * The minor that let a refused view say why (rule 338): `reason` on a `view_refused` that turns a browser's companion down `device_required` for a task in the
 * person's own Chrome, `fill` when a sign-in from the Vault was typed into the task's page (rule 729) and `no_view` when the browser's login carries no right to watch
 * (rule 766). A connection below it is sent the frame without the member and shows the refusal by its code alone. It is 265, above main's top when it was taken
 * (1.262, `REMOTE_READABLE_MINOR`) and the open claims through 1.264.
 */
export const VIEW_REASON_MINOR = 265;
/**
 * The minor that told a browser run's place on its own (rule 766): `place` on `run_update`, `cloud` or `chrome`, the browser the run is in, set when the run
 * is bound to a browser and sent on every update and in the sync, so a client never reads a run with no `hostId` as being in the cloud. It is 266, above main's top when it
 * landed (1.265, `VIEW_REASON_MINOR`), the highest wire minor of its time, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const RUN_PLACE_MINOR = 266;
/**
 * The minor that let a device see the background tasks of a session or a run (rule 844): `tasks` on the `remote_lines` that answers a read, and `task` on a
 * `remote_read` that reads one of them. A connection below it is sent the answer without `tasks` and can send no `task`. It is the minor `PROTOCOL_MINOR`,
 * `SESSION_MINOR` and the server's speak.
 */
export const REMOTE_TASKS_MINOR = 270;
/**
 * The minor the clients and the cloud Sylo speak, `CAPS_MINOR`, the last: `PROTOCOL_MINOR`, `SESSION_MINOR` and the edge's `SERVER_MINOR` are it for good, and
 * `hello.minor` never rises again. A change to the wire takes a capability name in `caps.ts` instead (specs README, Versions), spoken by the connections whose
 * `hello` said it (`hello.caps` and `welcome.caps`, rule 10). Every gate below `CAPS_MINOR` keeps working as it did.
 */
export const PROTOCOL_MINOR = CAPS_MINOR;
export const PROTOCOL_VERSION = `${PROTOCOL_MAJOR}.${PROTOCOL_MINOR}`;

/** The largest frame, in UTF-8 bytes. Every frame within its members' limits fits. */
export const MAX_FRAME_BYTES = 131_072;
/** The longest message or delta text, in Unicode code points. */
export const MAX_TEXT = 16_000;
/** The most messages the server replays after a `welcome`. */
export const REPLAY_LIMIT = 200;
/** The most side threads whose title, pin and archive the server sends in a sync: the ones changed most recently. */
export const THREAD_SYNC_LIMIT = 500;
/** The kinds of chat entry this version names (capability `chats`, rule 1105): `side` for a side thread; `group` and `direct` are reserved and never written yet. */
export const CHAT_KINDS = ["side", "group", "direct"] as const;
export type ChatKind = (typeof CHAT_KINDS)[number];
/** What a chat entry's kind looks like on the wire, a kind of a later version included (rule 1105): a client skips one it doesn't know. */
export const CHAT_KIND = /^[a-z][a-z_]{0,15}$/u;
/** The most chat entries a sync holds (rule 1105): those with the newest `last`. */
export const CHATS_SYNC_LIMIT = 500;
/** The highest `limit` a `chats_get` may ask (rule 1106). */
export const MAX_CHATS_GET = 500;
/** The most entries one `chats_page` carries, whatever `limit` asked (rule 1106): a page of the widest entries fits `MAX_FRAME_BYTES`. */
export const MAX_CHATS_PAGE = 200;
/** The exact texts of a keepalive, so the server can answer without waking. */
export const PING_WIRE = '{"v":1,"type":"ping"}';
export const PONG_WIRE = '{"v":1,"type":"pong"}';
/** The WebSocket close codes the server uses. */
export const closeCodes = { normal: 1000, restarting: 1001, refused: 1002, policy: 1008, internal: 1011 } as const;

/** Presence states, highest precedence first: the server sends the first that holds. */
export const presenceStates = ["thinking", "needs-you", "making", "working", "sleeping", "idle"] as const;
export const runStates = ["running", "waiting"] as const;
export const runOutcomes = ["done", "failed", "stopped"] as const;
/**
 * Why a run ended, as `run_end` may say it (rule 507): an opened browser that closed unused; with the capability `run_end_limit`, the week's Sparks (`sparks_out`)
 * or the account's day (`day_limit`) that refused its model's call.
 */
export const runEndReasons = ["unused", "sparks_out", "day_limit"] as const;
/** What a run is, as `run_detail` says it (rule 279): absent is `task`. */
export const runKinds = ["task", "import"] as const;
/**
 * What a run is, as `run_start` says (rule 279): a browser task besides, which a connection below `BROWSER_VIEW_MINOR` gets as `task` (rule 345),
 * and a coding run on a host (rule 843), which a connection below `APPS_MINOR` gets as `task` too.
 */
export const runStartKinds = [...runKinds, "browser", "coding"] as const;
export const cardStates = ["open", "answered", "closed"] as const;
export const stepStates = ["running", "done", "failed"] as const;
/** Searching the web, reading a page, the person's notes, working on one of their devices, or anything else a turn does that the person would recognize. */
export const stepKinds = ["search", "read", "memory", "device", "other"] as const;
/**
 * The labels of the `other` step a turn shows while it makes a picture (`sylo image make`, rule 58), one for each shape the picture is drawn in. A client may draw the
 * picture's place, in that shape, while the step runs; the picture itself comes as any picture does, under the next message the turn writes (rule 911).
 */
export const PICTURE_STEP_LABELS = { square: "Making a picture", wide: "Making a wide picture", tall: "Making a tall picture" } as const;
export type PictureStepShape = keyof typeof PICTURE_STEP_LABELS;

/** The shape of the picture a turn's step is making, or undefined for a step that makes none (rule 58). */
export function pictureStepShape(step: { readonly kind: string; readonly label: string }): PictureStepShape | undefined {
  if (step.kind !== "other") {
    return undefined;
  }
  return (Object.keys(PICTURE_STEP_LABELS) as PictureStepShape[]).find((shape) => PICTURE_STEP_LABELS[shape] === step.label);
}
/**
 * The kinds a run's step may have (rule 790): a turn's, and the three the host writes for words: `steer`, the person's own message, `told`, what your
 * Sylo passed on from the conversation, and, from `STEP_CALLS_MINOR` (rule 849), `wrote`, a message the task wrote to your Sylo, whole in `words`. A turn's `step` has none.
 */
export const runStepKinds = [...stepKinds, "steer", "told", "wrote"] as const;
/** Whether the history your Sylo keeps apart lags behind what it wrote, or caught up. */
export const historyStates = ["lagging", "current"] as const;
/**
 * Whose a connection is, fixed when it opens: a client's; a host's, which carries out your Sylo's calls on one of the person's devices; or,
 * from 1.20, a companion's, a browser's that opens with the grant a device signed for it (rule 250); or, with the capability `web_vault`, a vault
 * connection, the key page of a web device that holds the `vault` scope alone (rule 1077).
 */
/** Why a journal read was refused, in the order the server checks (rule 324). */
export const journalCodes = ["no_keys", "busy", "unknown", "unavailable"] as const;
export const roles = ["client", "host", "companion", "vault"] as const;
/**
 * `chrome` is the extension of the person's own browser, which only serves browser tasks as a box and runs no device-host op; `cloud`, from
 * `CLOUD_HOST_MINOR`, the code host in the person's box, which your Sylo links and connects to itself (rule 887); and `windows`, on a connection
 * that speaks `windows_host`, a Windows PC's desktop app, a device host as a Mac's is.
 */
export const hostPlatforms = ["macos", "chrome", "cloud", "windows"] as const;

/**
 * Whether a host of `platform` is one of the person's computers, a Mac or a Windows PC, whose desktop app carries out `sylo mac`'s calls: any platform
 * this build knows but the person's Chrome and the box's code host. A word it doesn't know is no computer.
 */
export function isComputerPlatform(platform: string): boolean {
  return platform !== "chrome" && platform !== "cloud" && (hostPlatforms as readonly string[]).includes(platform);
}

/** What the person calls one of their computers in the words your Sylo reads and says: a Mac, a Windows PC, or any other computer. */
export type ComputerWord = "Mac" | "PC" | "computer";

/** The word for a computer of `platform`. Absent is a Mac, as every host was before a PC could link, so words written for a Mac stay as they were. */
export function computerWord(platform: string | undefined): ComputerWord {
  if (platform === undefined || platform === "macos") {
    return "Mac";
  }
  return platform === "windows" ? "PC" : "computer";
}

/** The word for several computers at once: theirs when all are of one kind, "computer" when they differ, and a Mac with none, as before. */
export function computersWord(platforms: Iterable<string | undefined>): ComputerWord {
  const words = new Set([...platforms].map(computerWord));
  const [only] = words;
  return words.size > 1 ? "computer" : (only ?? "Mac");
}

/**
 * Words written for a Mac, said of a computer of kind `word`: each whole "Mac" or "Macs" becomes it ("Their Mac's screen" is "Their PC's screen"), so one
 * text serves every computer and a Mac's reads byte for byte as written. Only for our own words, never a host's or the person's ("MacBook" is left whole).
 */
export function forComputer(text: string, word: ComputerWord): string {
  return word === "Mac" ? text : text.replace(/\bMac(s?)\b/gu, `${word}$1`);
}

/**
 * Whether an online host of `platform` listing `ops` is a PC that lists no op. It offers no hands then, and the wire doesn't say why: Sylo there runs as
 * administrator (`host_elevated`, which it tells only its own page), or its app is older than a PC's hands.
 */
export function pcListsNoOp(platform: string | undefined, ops: Iterable<string> | undefined): boolean {
  return platform === "windows" && ops !== undefined && [...ops].length === 0;
}
export const hostStates = ["ready", "locked", "paused"] as const;
/** A host's state as `hosts` lists it: one that isn't connected is offline. */
export const listedHostStates = [...hostStates, "offline"] as const;
/**
 * The words a host says its Remote stands in (capability `remote_readiness`, device-host change `host-readiness`), in the order a person has to fix them in; the app and the edge
 * share this list. `until` goes only with `limit`. What only the edge knows (asleep, offline, no answer) is not a word of a host.
 */
export const remoteReadinessWords = [
  "remote_off",
  "update_sylo",
  "no_claude",
  "needs_setup",
  "signed_out",
  "no_login",
  "out_of_credits",
  "account",
  "limit",
  "needs_access",
  "ready",
] as const;
export type RemoteReadinessWord = (typeof remoteReadinessWords)[number];
/** The capabilities a host names in its `hello` to be told the server's back in `welcome.caps` at its own minor (device-host changes `host-readiness` and `host-remote-grant`). */
export const HOST_WELCOME_CAPS = ["host_readiness", "remote_grant"] as const;
/** The time a usage limit ends, as a host says it and `hosts` lists it: an ISO 8601 UTC time with milliseconds, `2026-11-13T15:00:00.000Z`. */
const readinessUntil = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u);
/** Why an offline computer is away beyond being offline: it said it was going to sleep before its link closed. */
export const hostAways = ["asleep"] as const;
export const hostEvents = ["asking", "answered"] as const;
/** How a call ended; `approved`, from `HOST_PROOF_MINOR`, answers a prepare alone: asked, and signed on the device (rule 975). */
export const callOutcomes = ["done", "refused", "failed", "cancelled", "approved"] as const;
/** What let a host carry out a call that changed something: the person's setting, an allowance for the rest of the work, or their yes to it. */
export const grants = ["policy", "task", "asked"] as const;
/** What started the work that made a call: the person's conversation, a task they started, a routine, or outside content such as an email. */
export const callOrigins = ["turn", "task", "routine", "outside", "channel"] as const;
export const cancelReasons = ["stopped", "budget"] as const;
/** An approval card from opening to how it ended (the client protocol, rule 95). */
export const approvalStates = ["open", "approved", "declined", "expired", "closed"] as const;
/** How carrying out an approved action ended: `interrupted` when it may or may not have taken effect. */
export const approvalOutcomes = ["done", "failed", "interrupted"] as const;
export const intentRequestStates = ["open", "closed"] as const;
/** Why your Sylo asks for a sub-intent: to seal a connecting account's tokens, to use a connected account, or to remove one (rule 102). */
export const intentReasons = ["connect", "use", "disconnect"] as const;
/** Where the browser comes back to after a provider's consent page: the app on the web, or the native apps (rule 105). */
export const accountReturns = ["web", "native"] as const;
export const accountOutcomes = ["connected", "disconnected", "declined", "expired", "failed"] as const;
/** A routine card from opening to how it ended (the client protocol, rule 112). */
export const routineCardStates = ["open", "signed", "declined", "expired", "closed"] as const;
/** The scopes a routine may read, in scope order (the crypto objects spec, rule 44): `core` always among them (rule 111). */
export const routineScopes = ["connectors", "conversation", "core", "files", "profile"] as const;
/** A listed routine: running, paused by the person, or stopped by your Sylo until a device's cancel arrives (rules 115 and 117). */
export const routineStates = ["active", "paused", "stopping"] as const;
/** What a listed routine waits on a device for: a renewal at newer epochs, or its newest intent's deposit made again (rule 116). */
export const routineNeeds = ["renewal", "deposit"] as const;
/** Who wrote the words a note holds now: your Sylo, the person on a device, or an import the person brought in (rule 137). */
export const noteAuthors = ["sylo", "you", "import"] as const;
/**
 * What changed a note: a device's op, or your Sylo in a turn or in a run (rule 141); from `SOURCE_IMPORT_MINOR` on, also the extraction of an
 * import (`import`) and the sweep of the person's messages (`sweep`), which a connection below it is told as `run` (rules 458 and 476).
 */
export const noteCauses = ["device", "turn", "run", "import", "sweep"] as const;
export const noteOutcomes = ["done", "refused"] as const;
/** Why an op wasn't carried out, or a list not made, in the order the server checks (rule 147). A later minor may add to them. */
export const noteCodes = [
  "no_keys",
  "busy",
  "stale",
  "labelling",
  "about_name_empty",
  "about_you",
  "about_twice",
  "empty",
  "gone",
  "full",
  "changed",
  "unavailable",
  "label_failed",
  "refused",
] as const;
/** Why a `source_import` part wasn't taken, in the order the server checks (rule 450). A later minor may add to them. */
export const importCodes = ["no_keys", "busy", "stale", "mismatch", "too_large", "too_many", "full", "unavailable", "refused"] as const;
export const keepingOutcomes = ["done", "refused"] as const;
/** Why a `keeping_set` wasn't carried out, in the order the server checks (rules 158 and 176). A later minor may add to them. */
export const keepingCodes = ["no_keys", "busy", "stale", "changed", "refused"] as const;
/** What a `greet` came to (rule 213): a greeting turn is to start, or none is. */
export const greetingOutcomes = ["started", "refused"] as const;
/** How a feed update ended (rule 330, capability `feed_end`): it kept posts, it looked and found nothing the person has not seen, or it could not finish. */
export const feedEnds = ["posts", "nothing", "failed"] as const;
export type FeedEnd = (typeof feedEnds)[number];
/** Why a `greet` started no greeting, in the order the server checks (rule 215). A later minor may add to them. */
export const greetingCodes = ["not_new", "greeted", "under_way", "unavailable"] as const;
/** The steps of the guided start in the conversation (rule 284), and where each stands (rule 285). */
export const onboardingSteps = ["email", "import", "place"] as const;
export const onboardingEmailStates = ["open", "asked", "connected", "checked", "skipped"] as const;
export const onboardingImportStates = ["open", "asked", "imported", "skipped"] as const;
/** Where the place step stands (capability `opening_place`). */
export const onboardingPlaceStates = ["open", "asked", "set", "skipped"] as const;
/** What an `onboarding_answer` came to (rule 290): done, or refused with a code. */
export const onboardingOutcomes = ["done", "refused"] as const;
/** Why an `onboarding_answer` changed nothing, in the order the server checks (rule 290). A later minor may add to them. */
export const onboardingCodes = ["unavailable", "no_onboarding", "settled"] as const;
/** The person's autonomy level (rule 222): `proactive` until they set one, which is what every server did before 1.17. */
export const autonomyLevels = ["conservative", "proactive", "transcendence"] as const;
/**
 * The level the server acts at (rules 224 and 227): `conservative` for `conservative` and for a level it can't read; `proactive` for
 * `proactive` and, until the Transcendence envelope exists, for `transcendence`.
 */
export const autonomyActs = ["conservative", "proactive"] as const;
/**
 * The level an `autonomy` says the server acts at (rules 224 and 720): from `CALL_MINOR`, also `transcendence`, while the level is
 * `transcendence` and the server holds a Transcendence envelope in force. A connection below it is told `proactive` in its place.
 */
export const autonomyFrameActs = [...autonomyActs, "transcendence"] as const;
export const autonomyOutcomes = ["done", "refused"] as const;
/** Why an `autonomy_set` wasn't carried out, in the order the server checks (rule 225). A later minor may add to them. */
export const autonomyCodes = ["no_keys", "busy", "stale", "changed", "refused"] as const;
/** A confirm card from opening to how it ended (rules 228 to 230). */
export const confirmStates = ["open", "confirmed", "declined", "expired", "closed"] as const;
/** What waits on a confirm card's yes: one action of the command line's, or a routine's occurrence (rule 228). */
export const confirmWhats = ["command", "routine"] as const;
/** The longest a confirm card waits, from when it opens (rule 230): provisional. */
export const CONFIRM_WAIT_MS = 3 * 60_000;

/** What a `stickers_seen` or a `sticker_claim` came to (rule 245): carried out, or not. */
export const stickerOutcomes = ["done", "refused"] as const;
/** Why a `stickers_seen` or a `sticker_claim` wasn't carried out, in the order the server checks (rule 245). A later minor may add to them. */
export const stickerCodes = ["no_keys", "busy", "not_claimable", "unavailable", "refused"] as const;
/** The most stickers a `stickers` frame says were earned (rule 242): all a book holds, ids a newer catalog wrote included. */
export const MAX_STICKERS_EARNED = 200;
/** The most sticker ids a `stickers` frame offers (rule 242): room for a catalog several times today's. */
export const MAX_STICKERS_OFFERED = 200;
/** The most stickers one `stickers_seen` names (rule 243). */
export const MAX_STICKERS_SEEN = 50;
/** The longest time zone name a `hello` may carry (rule 246): longer than any IANA name. */
export const MAX_ZONE = 64;
/** The longest `locale` a `hello` may carry (rule 990): a BCP 47 tag with its extensions. */
export const MAX_LOCALE = 35;
const LOCALE_TAG = /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/u;

/** The level the server acts at for a level it reads (rule 224). `transcendence` acts as `proactive` until its envelope exists. */
export function autonomyActsAt(level: (typeof autonomyLevels)[number]): (typeof autonomyActs)[number] {
  return level === "conservative" ? "conservative" : "proactive";
}
/** Whether your Sylo holds a session's keys, keeps the person's data sealed and holds none, or keeps nothing sealed (rule 169). */
export const diagnosticsKeys = ["awake", "sleeping", "unsealed"] as const;

/** Refusal codes, in the order a receiver checks for them, then the one the server answers a frame it took with. */
export const errorCodes = [
  "frame_too_large",
  "malformed",
  "unsupported_version",
  "unknown_frame",
  "hello_required",
  "hello_repeated",
  "device_required",
  "invalid_frame",
  // Not a check of the frame's: the server's answer to one it took, once the backend holds no such account (rule 262).
  "unknown_account",
  // Not checks of the frame's either: a relay's answers on a home account, to a frame it doesn't carry (rule 947) and to an older peer (rule 957).
  "home_channel_required",
  "home_update_needed",
  // Nor this: the server's answer to a person's message it took and could not keep, a second time for one id (capability `send_not_kept`, rule 17).
  "not_kept",
] as const;

export type PresenceState = (typeof presenceStates)[number];
export type ErrorCode = (typeof errorCodes)[number];

/** Thrown when encoding a frame the spec would refuse: a bug in the sender, never something to send anyway. */
export class FrameError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(`frame refused: ${code}`);
    this.name = "FrameError";
    this.code = code;
  }
}

export const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const CLIENT_NAME = /^[A-Za-z0-9._/+-]{1,64}$/;

/**
 * The name a store build of the app (the App Store's or Google Play's) gives itself in `hello.client`, followed by its version, such as
 * `sylo-app-store/1.0.0`. The server reads only this prefix: a client that says it is a store build is offered the store's smaller set of
 * commands and words (the commands spec, "Store builds"), and any other name, or none, is offered the full set.
 */
export const STORE_CLIENT_PREFIX = "sylo-app-store/";

/**
 * What a client puts at the end of its `hello.client` to say it speaks the words of Transcendence acting first (rule 224), such as `sylo-app/1.4.0+acts-first`.
 * No minor carries it: a server that does not know the mark ignores it, and a client that does not send it is never told `actsFirst` and never makes the
 * server act first.
 */
export const ACTS_FIRST_MARK = "+acts-first";

/**
 * What starts the text of a literal line (rule 982): a message of your Sylo's that a client draws exactly as its characters are, with no Markdown,
 * no link and no block, such as the line that shows a held call. Any message of your Sylo's that starts with it is drawn so, which only makes it
 * plainer; a held call counts only its own line as shown (the commands spec, rule 149).
 */
export const LITERAL_LINE = "\u2063";

/**
 * What a client puts in its `hello.client`, before `ACTS_FIRST_MARK` when it carries both, to say it draws a literal line as one (rule 982), such
 * as `sylo-app/1.4.0+literal+acts-first`. No minor carries it: a client that does not say it is drawing such a line as words of its own, so a
 * line it shows is never one the person had in front of them.
 */
export const LITERAL_MARK = "+literal";

/**
 * What a desktop app on a computer puts in its `hello.client`, before `HOME_BACK_MARK` and `ACTS_FIRST_MARK`, to say which computer it runs on (rule 824), such
 * as `sylo-app/1.4.0+literal+m.Zk3-9aQ.x0Pq+acts-first`: `+m.` and the first 12 characters of the id its Mac keeps for the person's account (rule 825) with
 * `_` written as `.`, which the client name's characters hold and 64 of them still fit. No minor carries it: a server that does not know it ignores it. It
 * only decides which Mac "this computer" is in the words a turn is given, and nothing it trusts for access.
 */
export const MACHINE_MARK = "+m.";
const MACHINE_MARK_CHARS = 12;
const MACHINE_PREFIX = /^[A-Za-z0-9_-]{12}$/;

/** The mark a computer's id makes, or none when the id is not one a Mac made. */
export function machineMark(machine: string | undefined): string {
  return machine !== undefined && machine.length >= MACHINE_MARK_CHARS && MACHINE_PREFIX.test(machine.slice(0, MACHINE_MARK_CHARS))
    ? `${MACHINE_MARK}${machine.slice(0, MACHINE_MARK_CHARS).replaceAll("_", ".")}`
    : "";
}

/** The first 12 characters of the computer id a `hello.client` names with `MACHINE_MARK`, as the Mac wrote them. */
export function declaredMachine(client: string | undefined): string | undefined {
  if (client === undefined || client.length > 64 || !CLIENT_NAME.test(client)) {
    return undefined;
  }
  const mark = client
    .split("+")
    .slice(1)
    .find((each) => each.startsWith(MACHINE_MARK.slice(1)));
  const prefix = mark?.slice(MACHINE_MARK.length - 1).replaceAll(".", "_");
  return prefix !== undefined && MACHINE_PREFIX.test(prefix) ? prefix : undefined;
}

/** The id prefix of a task's progress line, a message of your Sylo's that says the task's current step: it is no notification and no model's history. */
export const PROGRESS_ID_PREFIX = "progress-";

/** Whether a message of your Sylo's, by its id, is a task's progress line. */
export function isProgressMessage(messageId: string): boolean {
  return messageId.startsWith(PROGRESS_ID_PREFIX);
}

/** A message of your Sylo's whose id begins so lands in the chat without a push (a lab Heads-up that can wait). */
export const QUIET_ID_PREFIX = "quiet-";

/** Whether a message of your Sylo's, by its id, is one that notifies no one. */
export function isQuietMessage(messageId: string): boolean {
  return messageId.startsWith(QUIET_ID_PREFIX);
}

/** The text of a literal line: `text` behind `LITERAL_LINE`. */
export function literalLine(text: string): string {
  return `${LITERAL_LINE}${text}`;
}

/** The characters a literal line draws, or undefined for a message that is not one. */
export function literalText(text: string): string | undefined {
  return text.startsWith(LITERAL_LINE) ? text.slice(LITERAL_LINE.length) : undefined;
}

/** How the edge's line for a held call (the commands spec, rule 149) begins, and how it ends before its Ref. */
export const HELD_LEAD = "Held until you say yes: ";
export const HELD_ASK = "Say yes to go ahead, or no to leave it. Ref ";
/** What starts each line of a value in a held call's line: a bar, so no value can write a row of the line. */
export const HELD_VALUE_BAR = "│ ";

/** A held call's line read back: what the call does, each field with its whole value, and the hold's Ref. */
export interface HeldLine {
  readonly action: string;
  readonly fields: readonly { readonly name: string; readonly value: string }[];
  readonly ref: string;
}

/**
 * A literal line's characters (`literalText`) read as a held call's line (rule 982): undefined unless it is exactly one, a lead row, each field's
 * name on a row of its own and its value on barred rows, then the ask with its Ref. Only the server writes a literal line, so what this reads
 * is the edge's own record of the call; a value is text, never a row, since each of its rows carries the bar.
 */
export function heldLineOf(literal: string): HeldLine | undefined {
  const rows = literal.split("\n");
  const first = rows[0] ?? "";
  const last = rows.at(-1) ?? "";
  const ref = last.startsWith(HELD_ASK) ? last.slice(HELD_ASK.length) : "";
  if (rows.length < 2 || !first.startsWith(HELD_LEAD) || !first.endsWith(".") || !/^h[0-9a-f]{12}$/u.test(ref)) {
    return undefined;
  }
  const fields: { name: string; value: string[] }[] = [];
  for (const row of rows.slice(1, -1)) {
    const current = fields.at(-1);
    if (row.startsWith(HELD_VALUE_BAR) && current !== undefined) {
      current.value.push(row.slice(HELD_VALUE_BAR.length));
    } else if (!row.startsWith(HELD_VALUE_BAR) && row.endsWith(":") && (current === undefined || current.value.length > 0)) {
      fields.push({ name: row.slice(0, -1), value: [] });
    } else {
      return undefined;
    }
  }
  if (fields.some((field) => field.value.length === 0)) {
    return undefined;
  }
  return { action: first.slice(HELD_LEAD.length, -1), fields: fields.map((field) => ({ name: field.name, value: field.value.join("\n") })), ref };
}

/**
 * A build's own URL scheme, as the native return of a connected account comes back in (rule 105): `sylo`, the app's, or `sylo-` and a label
 * (`sylo-staging`, a staging build's). The server uses one only where its deployment lists it (the connectors spec, rule 18).
 */
export const RETURN_SCHEME = /^sylo(?:-[a-z][a-z0-9]{0,23})?$/;
/** The scheme of a native return on a connection that named none: the app's, which every build had before a staging build had its own. */
export const DEFAULT_RETURN_SCHEME = "sylo";

/**
 * What a phone build whose scheme is not the app's puts in its `hello.client`, before `ACTS_FIRST_MARK`, to say which scheme is its own (rule 105),
 * such as `sylo-app/1.4.0+literal+s.staging+acts-first` for `sylo-staging`: `+s.` and the scheme's label. No minor or capability carries it: a
 * server that does not know it ignores it and returns in `sylo`, as before. It only picks among the return addresses a deployment itself lists.
 */
export const SCHEME_MARK = "+s.";

/** The mark a build's scheme makes: none for the app's own scheme, for none, and for anything that is not one of the app's. */
export function schemeMark(scheme: string | undefined): string {
  return scheme !== undefined && scheme !== DEFAULT_RETURN_SCHEME && RETURN_SCHEME.test(scheme)
    ? `${SCHEME_MARK}${scheme.slice(DEFAULT_RETURN_SCHEME.length + 1)}`
    : "";
}

/** The scheme a `hello.client` names with `SCHEME_MARK`, whole (`sylo-staging`), or undefined where it names none or one that is not the app's. */
export function declaredScheme(client: string | undefined): string | undefined {
  if (client === undefined || client.length > 64 || !CLIENT_NAME.test(client)) {
    return undefined;
  }
  const marks = client
    .split("+")
    .slice(1)
    .filter((each) => each.startsWith(SCHEME_MARK.slice(1)));
  const scheme = marks.length === 1 ? `${DEFAULT_RETURN_SCHEME}-${(marks[0] ?? "").slice(SCHEME_MARK.length - 1)}` : undefined;
  return scheme !== undefined && RETURN_SCHEME.test(scheme) ? scheme : undefined;
}

/** Whether a `hello.client` says it draws a literal line as one: `LITERAL_MARK` among the marks after its name and version. */
export function declaresLiteral(client: string | undefined): boolean {
  if (client === undefined || !CLIENT_NAME.test(client)) {
    return false;
  }
  const at = client.indexOf("+");
  return at >= 0 && `${client.slice(at)}+`.includes(`${LITERAL_MARK}+`);
}

/** Whether a `hello.client` carries `ACTS_FIRST_MARK`. */
export function declaresActsFirst(client: string | undefined): boolean {
  return client?.endsWith(ACTS_FIRST_MARK) === true && CLIENT_NAME.test(client);
}

const BASE64URL = /^[A-Za-z0-9_-]+$/;
// A payment's merchant, currency, header and method (the crypto objects spec, rules 76 and 158).
const MERCHANT = /^[a-z0-9.-]{1,253}$/;
const CURRENCY = /^[A-Z]{3}$/;
const PAY_HEADER_NAME = /^[a-z0-9-]{1,64}$/;
const PAY_HEADER_VALUE = /^[\x20-\x7e]*$/;
const PAY_METHOD = /^[A-Z]{1,16}$/;
const CONTROL_BUT_LINE_FEED = /[^\P{Cc}\n]/u;
const VERSION = /^[1-9][0-9]{0,8}\.(?:0|[1-9][0-9]{0,8})$/;
const MAX_CHOICES = 12;
/** The longest name a person gives their Sylo, in Unicode code points. */
export const MAX_SYLO_NAME = 24;
/** The most code points in what the person would like to be called (rule 234): room for a given name and a family name or two. */
export const MAX_PERSON_NAME = 40;
// A C0 or C1 control character, which no name holds: a name is one line, as the person sees it.
const CONTROL = /\p{Cc}/u;
const WHITE_SPACE = /\p{White_Space}/u;
const ALL_WHITE_SPACE = /^\p{White_Space}*$/u;
const WHITE_SPACE_AT_ENDS = /^\p{White_Space}|\p{White_Space}$/u;
/**
 * A character that hides or reorders text, or breaks its line, without a control character's code: a format character other than the
 * zero-width non-joiner and joiner (U+200C, U+200D), which Persian, the Indic scripts and emoji sequences need, or a line or paragraph
 * separator. What the person would like to be called holds none (rule 234).
 */
export const HIDDEN = /(?![\u200C\u200D])\p{Cf}|\p{Zl}|\p{Zp}/u;
/** The longest emoji a reaction holds, in Unicode code points: room for a joined sequence, such as a family or a couple with skin tones. */
export const MAX_REACTION = 16;
const MAX_OPAQUE = 16_384;
const MAX_KEY = 1024;
/** The longest title a person gives a side thread, in Unicode code points. */
export const MAX_THREAD_TITLE = 80;
/** The longest action object an approval card carries, in bytes, and its base64url text: 65536 bytes are 87382 characters. */
export const MAX_ACTION_BYTES = 65_536;
export const MAX_ACTION_TEXT = 87_382;
/** A signed approval of at most 2048 bytes (the crypto objects spec, rule 49), in base64url. */
const MAX_APPROVAL_TEXT = 2731;
/** A signed routine intent or renewal of at most 4096 bytes (the crypto objects spec, rule 49), in base64url. */
export const MAX_ROUTINE_INTENT_TEXT = 5462;
/** The most routines your Sylo holds, and so what `routines` lists (rule 111). */
export const MAX_ROUTINES = 32;
/** The most roots a listed routine names as replaced and not yet cancelled (rule 992): a change replaces one, and the list keeps the last few. */
export const MAX_REPLACED_ROOTS = 8;
/** A schedule's most times of day (the key release spec, rule 8). */
export const MAX_SCHEDULE_TIMES = 48;
// The last minute of a day, as a schedule's times count them.
const LAST_MINUTE = 1439;
/** The longest title your Sylo gives a routine, in Unicode code points. */
export const MAX_ROUTINE_TITLE = 80;
/** The most scope epochs a routine's newest intent names (the crypto objects spec, rule 67). */
export const MAX_ROUTINE_EPOCHS = 32;
const MAX_EPOCH = 4_294_967_295;
const MAX_CONSENT_URL = 4096;
/** The most hosts a person has linked at once: what `hosts` can list. */
export const MAX_HOSTS = 8;
/** A call's arguments: at most 16 members, each text at most 20000 code points, all of them together 24000, so a call fits its frame. */
export const MAX_ARGS = 16;
export const MAX_ARG_TEXT = 20_000;
export const MAX_ARGS_TEXT = 24_000;
export const MAX_ARG_ITEMS = 20;
export const MAX_ARG_ITEM = 254;
/** The longest text a call's result holds, in code points. */
export const MAX_RESULT_TEXT = 20_000;
/** The most a note's words hold, and its topic, in Unicode code points: the limits of the store that keeps them. */
export const MAX_NOTE_TEXT = 2000;
export const MAX_NOTE_TOPIC = 48;
/** The most subjects a note is about; the first is its main one. */
export const MAX_NOTE_SUBJECTS = 3;
/** The most a subject's name holds, in Unicode code points, once trimmed: what a topic holds. */
export const MAX_SUBJECT_NAME = MAX_NOTE_TOPIC;
/** What kind of thing a note's subject is: these ten and no other. The one list every check of a kind reads. */
export const noteSubjectKinds = ["person", "pet", "place", "event", "project", "decision", "work", "org", "interest", "concept"] as const;
export type NoteSubjectKind = (typeof noteSubjectKinds)[number];
/** The most notes a `notes_page` holds, and the most code points of their words and topics together, so a page fits its frame (rule 6). */
export const MAX_PAGE_NOTES = 50;
export const MAX_PAGE_TEXT = 16_000;
/** The most lines a `notes_import` holds; together they hold at most `MAX_PAGE_TEXT` code points, as a page does. */
export const MAX_IMPORT_LINES = 50;
/** The most notes a `notes_remove` names by id, and so the most a `note_result` names. */
export const MAX_REMOVE_NOTES = 100;
/**
 * The largest article a page holds, in UTF-8 bytes: the store's own ceiling (`ARTICLE_MAX_BYTES` of `@sylo/mepedia/limits`, which a test
 * holds equal), so the wire carries every article the store keeps (rule 186).
 */
export const MAX_ARTICLE_BYTES = 131_072;
/**
 * The largest `page_edit` and `page_article`, in UTF-8 bytes (rule 194): room for the largest article with every code point written as a
 * six-byte escape, the widest JSON makes one of them, and the frame's other members. Every other frame stays within `MAX_FRAME_BYTES`.
 */
export const MAX_PAGE_FRAME_BYTES = 1_048_576;
/** The most pages a `pages_page` lists. Their titles and addresses are short, so the count alone keeps a page within its frame (rule 188). */
export const MAX_PAGE_LINES = 50;
/** The longest title a page has, in code points: a subject's name, as a note names it (rule 186). */
export const MAX_PAGE_TITLE = MAX_SUBJECT_NAME;
/** The longest slug of a page's address, in characters (ASCII): `SLUG_MAX_LENGTH` of `@sylo/mepedia/limits`, which a test holds equal. */
export const MAX_PAGE_SLUG = 80;
/** The minor that added your Sylo's diagnostics (rules 166 to 171) and `serverMinor` in `welcome` (rule 10). */
export const DIAGNOSTICS_MINOR = 10;
/**
 * The minor that added filing an import: the op `notes_label`, and `subjects`, `inUse` and `missed` in its `note_result`, with the codes
 * `labelling` and `label_failed`. Written here and in `PROTOCOL_MINOR` alone, outside the spec.
 */
export const LABELS_MINOR = 14;
/**
 * The minor that added your Sylo's greeting (rules 213 to 221), after 15's receipts for the pages your Sylo writes.
 */
export const GREETING_MINOR = 16;
/** The minor that added the person's autonomy level and the confirm card (rules 222 to 233), after 16's greeting. */
export const AUTONOMY_MINOR = 17;
/**
 * The minor that added the person's sticker book (rules 238 to 249): `stickers`, `stickers_seen`, `sticker_claim` and `sticker_result`,
 * and `zone` on `hello`, after 18's `personName`. The clients' shared session speaks it, and no newer minor, until it takes 1.20's frames.
 */
export const STICKERS_MINOR = 19;
/**
 * The minor that added a browser's companion connection and the device list (rules 250 to 260): the companion's role, `companion`,
 * `welcome`'s `challenge`, `companion_refused`, `companion_end`, `devices` and `device_removed`, and the code `device_required`.
 */
export const COMPANION_MINOR = 20;
/**
 * The minor that added the code `unknown_account` (rules 262 to 264), the server's answer to a session or a message once the backend holds
 * no such account.
 */
export const UNKNOWN_ACCOUNT_MINOR = 21;
/**
 * The minor that added UI blocks in your Sylo's replies (rules 265 to 276): a fenced `sylo-ui` block inside a message's text, read by
 * `@sylo/protocol/client/ui`. No frame or member changes; a connection below it gets each block as its plain text (rule 275). The highest,
 * so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const UI_BLOCKS_MINOR = 22;
/**
 * The minor that added a run's progress, its brief and kind, and `run_step` (rules 277 to 283). A connection below it gets `run_start` and
 * `run_update` without those members and no `run_step`. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number,
 * `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const RUN_PROGRESS_MINOR = 23;
/**
 * The minor that added the guided start in the conversation (rules 284 to 296): `onboarding`, `onboarding_answer` and `onboarding_result`, the
 * server's fixed opening messages in place of a model-written greeting, and the `Connect` and `Import` cards. This number, `PROTOCOL_MINOR` and
 * the spec are all a renumbering touches.
 */
export const ONBOARDING_MINOR = 24;
/**
 * The minor that added the import as a task (rules 297 to 303): `task` and `total` on `notes_import`, and the filing the server does on its
 * own once the lines it kept reach `total`. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and
 * the spec are all a renumbering touches.
 */
export const IMPORT_TASK_MINOR = 25;
/** The most lines an import says it brings in, in all its ops (rule 297); the most notes the server keeps. */
export const MAX_IMPORT_TOTAL = 2000;
/** The longest batch id of an import that is a task: the run is named `import-` and the batch (rule 297), and an id is at most 64. */
export const MAX_TASK_BATCH = 57;
/**
 * The minor that added the person's feed (rules 326 to 336): `feed`, `feed_brief`, `feed_page` and `feed_post`, and the ops `feed_list`,
 * `feed_refresh`, `feed_brief_set`, `feed_delete` and `feed_restore` with `feed_result`. The highest, so `PROTOCOL_MINOR` and the server's
 * follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const FEED_MINOR = 26;
/** The most posts a `feed_page` holds (rule 328); a page also stops when the next would carry it past `FEED_PAGE_BYTES`. */
export const MAX_FEED_POSTS = 50;
/** The most UTF-8 bytes of posts a server puts in one `feed_page`, so a page fits a frame whatever its posts hold (rule 328). */
export const FEED_PAGE_BYTES = 90_000;
/** What a refresh asks for (rule 331): the app opened, or the person pulled to refresh. */
export const feedTriggers = ["open", "pull"] as const;
/** Why an update was not started (rule 331), as an answer to `feed_refresh` and `feed_brief_set`. A later minor may add to them. */
export const feedWhys = ["fresh", "too_soon", "capped", "spent", "running", "unchanged", "unavailable"] as const;
/** What a feed op came to (rule 332): done, or refused with a code. */
export const feedOutcomes = ["done", "refused"] as const;
/** Why a feed op was refused, in the order the server checks (rule 332). A later minor may add to them. */
export const feedCodes = ["no_keys", "busy", "not_found", "refused"] as const;
/**
 * The minor that added the feed's pictures, cards and moves (rules 478 to 485): `feed_media_get` and `feed_media`, the op `feed_move`, and in a
 * post `media` as references, `card`, `place` and the added topic icons.
 */
export const FEED_VISUALS_MINOR = 35;
/** Where a post goes when the person moves it (rule 482): one place towards the newest, one towards the oldest, or to the very top. */
export const feedMoves = ["up", "down", "top"] as const;
/** The most pictures a `feed_media_get` asks for at once, and the most `feed_media` a connection is sent in a minute (rule 484). */
export const MAX_FEED_MEDIA_IDS = 8;
export const FEED_MEDIA_A_MINUTE = 120;
/** The largest picture a `feed_media` carries, in bytes: 160 KiB, which is 218454 characters in base64url. */
export const MAX_FEED_MEDIA_BYTES = 163_840;
export const MAX_FEED_MEDIA_TEXT = 218_454;
/** The longest `feed_media` frame, in UTF-8 bytes (rule 484): the picture's text and the frame's other members, past `MAX_FRAME_BYTES`. */
export const MAX_FEED_MEDIA_FRAME_BYTES = 262_144;
/** The minor that added the person's to-dos (rules 347 to 358): `todos`, `todo_op` and `todo_result`. */
export const TODOS_MINOR = 27;
/**
 * The minor that added `messages_around` and `messages_page` (rules 387 to 395): a read of the messages around one `seq` of a thread, for a link to
 * a message older than the latest 200 a device holds. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number,
 * `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const MESSAGES_AROUND_MINOR = 30;
/**
 * The minor that added the documents your Sylo writes (rules 427 to 446): the `artifacts` member of your Sylo's `message`, the frames `artifact`,
 * `artifact_gone`, `artifacts_page`, `artifact_body` and `artifact_result`, and the client's `artifacts_list`, `artifact_get`, `artifact_delete` and
 * `artifact_keep`. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const ARTIFACTS_MINOR = 33;
/** The most messages `messages_around` asks for on each side of the one it names, and so the most a `messages_page` holds is 41 (rule 388). */
export const MAX_AROUND = 20;
/** The most code points of `text` together in one `messages_page`, so the widest page fits its frame (rules 6 and 391). */
export const MAX_AROUND_TEXT = 16_000;
/**
 * The minor that added your Sylo's journal (rules 312 to 325): `journal`, `journal_entry`, `journal_summary`, `journal_page`, `journal_result`,
 * `run_detail`, and the client's `journal_list`, `journal_day` and `run_detail_get`.
 */
export const JOURNAL_MINOR = 28;
/**
 * The minor that added watching a browser task (rules 337 to 346): `view_open`, `view_control`, `view_close`, `view_offer`, `view_refused` and
 * `view_end`, the run kind `browser`, and `handover` and `control` on `run_update`.
 */
export const BROWSER_VIEW_MINOR = 36;
/** The minor that added `site` on a browser task's `run_update` (rule 504). */
export const RUN_SITE_MINOR = 38;
/**
 * The minor that added a browser opened for the person (rules 505 to 507): `open` on `run_update` and `reason` on `run_end`. The minors before
 * it are other work's; this number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const OPEN_BROWSER_MINOR = 39;
/**
 * The minor that added the person's ideas (rules 493 to 503): the frames `ideas` and `idea_result`, and the client's `ideas_list`, `idea_state`
 * and `idea_rate`. Above the open browser's (39), so a connection of 39 that does not know ideas is never sent
 * them.
 */
export const IDEAS_MINOR = 40;
/**
 * The minor that added searching the conversation (rules 509 to 517): the client's `messages_search` and the server's `search_page`, the
 * messages of every thread that hold a query's words, newest first, each with an excerpt.
 */
export const CHAT_SEARCH_MINOR = 41;
/**
 * The minor that added voice messages and custom words (rules 521 to 545): the client's `voice` and `voice_get`, the server's `voice_result` and
 * `voice_audio`, `voice` on a person's `message`, and `words` on both `profile` frames. The highest, so `PROTOCOL_MINOR` and the server's follow
 * it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const VOICE_MINOR = 42;
/**
 * The minor that added the person's Sparks (rules 576 to 583): the client's `sparks_get` and the server's `sparks`, how much of the week's allowance the
 * person's work has used and when it renews.
 */
export const SPARKS_MINOR = 44;
/**
 * The minor that added the pictures of the person's Mepedia pages (rules 618 to 632): the client's `picture_put`, `picture_remove` and `picture_get`,
 * and the server's `picture` and `pictures`. Above 49, which other branches hold, so neither is sent frames it does not know. The highest, so
 * `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const PICTURES_MINOR = 50;
/**
 * The minor that added Muse as the origin of an import (rule 691): `muse` among a source's and a `source_import`'s `from`. No frame is new; a
 * connection below it is told `unknown` where a source is `muse`, and its client never sends it. The highest, so `PROTOCOL_MINOR` and the
 * server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const MUSE_ORIGIN_MINOR = 53;
/** The plans a person can be on (rule 577): the Sparks a week each gives is the server's, never the client's. A later minor may add plans. */
export const sparksPlans = ["free", "plus", "pro", "max"] as const;
/**
 * What the week's Sparks went on (rule 931), a fixed set: replies and what is asked of your Sylo in the chat, work it does on its own, the browser,
 * pictures, video, songs (`music`, from the capability `sparks_music`; a connection without it reads them as `other`), the Uncensored model's own replies (`uncensored`, from the
 * capability `uncensored`; a connection without it reads them as `chat`), phone calls, Mepedia, imports, the Feed,
 * connected apps, and what is none of these. A later minor may add categories.
 */
export const sparksCategories = [
  "chat",
  "tasks",
  "browser",
  "images",
  "video",
  "music",
  "calls",
  "mepedia",
  "imports",
  "feed",
  "connectors",
  "uncensored",
  "other",
] as const;
export type SparksCategory = (typeof sparksCategories)[number];
/**
 * The rows of the week's breakdown (rule 933): the categories work is booked under, and `apps`, the work the person's Hub apps did, whatever kind it was (from
 * `SPARKS_APPS_MINOR`). `apps` is a row and never a category a booking is made under, and it is not the `connectors` row, the person's connected accounts.
 */
export const sparksRows = [...sparksCategories, "apps"] as const;
export type SparksRow = (typeof sparksRows)[number];
/** The longest query `messages_search` carries, in code points (rule 509). */
export const MAX_SEARCH_QUERY = 200;
/** The most hits one `search_page` holds (rule 512). */
export const MAX_SEARCH_HITS = 30;
/** The longest excerpt a hit carries, in code points: the stretch of rule 513 and its two ellipses, with room to spare. */
export const MAX_SEARCH_EXCERPT = 160;
/** The most marks a hit carries (rule 513). */
export const MAX_SEARCH_MARKS = 16;
/** What an ideas op came to (rules 493 to 503): done, or refused with a code. */
export const ideaOutcomes = ["done", "refused"] as const;
/** Why an ideas op or list was refused, in the order the server checks. A later minor may add to them. */
export const ideaCodes = ["no_keys", "busy", "not_found", "refused"] as const;
/** The states a device may put an idea in (rules 493 to 503): `open` takes it back from `chatted` or `dismissed`. */
export const ideaStateOps = ideaStates;
/** The ratings a device may give or take back. */
export const ideaRateOps = [...ideaRatings, "none"] as const;
/**
 * The minor that added signing in from a device (rules 591 to 600): `signin`, `signin_answer` and `signin_decline`, after 1.44's Sparks.
 * The minors before it are other work's; this number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const SIGNIN_MINOR = 45;
/**
 * The minor that added renaming a to-do (rules 611 to 614): the `rename` op of a `todo_op` and `name` on an item of a `todos` frame, after 1.45's
 * signing in from a device. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const TODO_NAME_MINOR = 46;
/**
 * The minor that added your Sylo's personality (rules 615 to 617): `personality` on both `profile` frames and `personalityDefault` on the server's, after 1.46's
 * renaming a to-do. This number, `PROTOCOL_MINOR` and the spec are all a
 * renumbering touches.
 */
export const PERSONALITY_MINOR = 47;
/**
 * The most your Sylo's prompt holds of a personality, in estimated tokens (`estimateTokens`, `@sylo/protocol/tokens`): the prompt's slot for it
 * less the line that heads it, with the same measure on both sides, so a text the server takes is a text the model reads in full, in any
 * script (rule 615). It is about 800 characters of plain English; text that counts more per character, such as accented letters, curly
 * quotes, Korean or emoji, gets fewer.
 */
export const MAX_PERSONALITY_TOKENS = 280;
/** The longest personality in Unicode code points, whatever it measures: a bound on the frame (at the lowest weight, 800 characters is the token limit). */
export const MAX_PERSONALITY = 800;
/**
 * The minor that added what a background helper is doing (rules 633 to 636): `question` and `sparks` on `run_update`, `sparks` and `summary` on
 * `run_end`, `kind` and `site` on `run_step`, `parent` on `run_start`, and `thread`, `parent`, `helpers`, `summary` and `sparks` on `run_detail`.
 * No frame type is new; a connection below it gets the frames without those members. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const RUN_HELPERS_MINOR = 48;
/**
 * The minor that added the person's ended browser tasks, read back after a reload or a relaunch (rules 637 to 639): the client's `browser_tasks_get`
 * and the server's `browser_tasks`. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a
 * renumbering touches.
 */
export const BROWSER_TASKS_MINOR = 49;
/**
 * The minor that added a reply naming the message it answers (rules 640 to 642): `replyTo` on a `send`, and on a person's `message` and its entry
 * of a `messages_page`. No frame type is new; a connection below it neither sends nor gets the member, and the quote lines of rule 261 carry the
 * reply as they always did. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a
 * renumbering touches.
 */
export const REPLY_MINOR = 51;
/** The longest quote a `replyTo` holds, in UTF-16 units: the part of the message a reply answers (rule 640). The longest `selected` too. */
export const MAX_REPLY_QUOTE = 1024;
/** The most browser tasks one `browser_tasks` holds (rule 638), and the most sites each names. */
export const MAX_BROWSER_TASKS = 20;
export const MAX_BROWSER_TASK_SITES = 8;
/**
 * The minor that added deleting one message for good (rules 643 to 648): the client's `delete_message` and the server's `message_deleted`. `PROTOCOL_MINOR`,
 * the session's and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const MESSAGE_DELETE_MINOR = 52;
/**
 * The minor that added paying from the card store (rules 655 to 664): the server's `pay`, `pay_request`, `pay_refused` and `pay_stop`, and the
 * client's `pay_approve`, `pay_decline`, `pay_answer`, `pay_failed` and `pay_stop_set`. The server and the clients' session (`PROTOCOL_MINOR`) take
 * it once they carry a payment out; the codec reads and writes it already. This number and the spec are all a renumbering touches.
 */
export const PAY_MINOR = 54;
/** Where a payment request stands (rules 655 to 661): open, approved, its request with the device, and the ways it ends. */
export const payStates = [
  "open",
  "approved",
  "paying",
  "paid",
  "submitted",
  "refused",
  "handed",
  "failed",
  "declined",
  "taken",
  "ended",
  "expired",
  "stopped",
] as const;
/** The longest held request's or answer's body: 32768 bytes (the crypto objects spec, rule 158), in base64url. */
export const MAX_PAY_BODY_TEXT = 43_691;
/** The most headers a held request or an answer carries, and the longest value of one (the crypto objects spec, rule 158). */
export const MAX_PAY_HEADERS = 32;
export const MAX_PAY_HEADER_VALUE = 1024;
/** The longest purchase action object a device sends, 4096 bytes, and its approval, 2048 bytes, in base64url (rule 657). */
export const MAX_PAY_ACTION_TEXT = 5462;
export const MAX_PAY_APPROVAL_TEXT = 2731;
/**
 * The minor that added the device's `audit_event` (rule 654). This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const AUDIT_MINOR = 58;
/** The most traces your Sylo keeps for a traced account, and for how long it keeps one (rule 649). */
export const MAX_DEBUG_TRACES = 400;
export const DEBUG_TRACE_DAYS = 14;
/**
 * The minor that added the person's own activity log (rules 682 to 686): the client's `activity_list` and the server's `activity_page`. The
 * highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const ACTIVITY_MINOR = 59;
/**
 * The minor that added a task's emoji (rule 692): `emoji` on `run_start` and `run_detail`, and on the params of a task's journal entries. No frame
 * type is new; a connection below it gets the frames without it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const TASK_EMOJI_MINOR = 60;
/**
 * The minor that names the viewer's own messages on a view's connection (rule 730): `sylo/viewport` and `sylo/focus`, which no frame of this
 * protocol carries. It is the one number a renumbering touches besides `PROTOCOL_MINOR` and the spec. 61 was held by another branch and is unused.
 */
export const VIEWER_MINOR = 62;
/**
 * The minor that added one-time codes on a sign-in (rules 736 to 744): `parts` and `mail` on a code's `signin`, and `signin_mail` both ways. The
 * highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const SIGNIN_CODE_MINOR = 64;
/** The most fields of one character a code is split over (rule 736; the browser-box spec's code group), and the fewest. */
export const MAX_CODE_PARTS = 8;
export const MIN_CODE_PARTS = 2;
/**
 * The minor that added the card payment's follow-ups: the server's `pay_waiting`, telling a companion that a payment waits on the person's phone
 * (rule 747), and the exact codes of a `pay_failed` whose card went (rule 660). The highest, so `PROTOCOL_MINOR` and the server's follow it; the
 * minors between it and the one before are other work's. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const PAY_WAITING_MINOR = 65;
/**
 * The minor that added revising an email before it is approved (rules 748 to 752): a device's `revise` and the server's `revise_result`. The
 * highest, so `PROTOCOL_MINOR` and the server's follow it.
 */
export const REVISE_MINOR = 66;
/** The most recipients a revised email names, to and cc each: what `sylo mail send` takes (the commands spec, rule 37). */
export const MAX_REVISE_ADDRESSES = 20;
export const MAX_REVISE_SUBJECT = 200;
export const MAX_REVISE_TEXT = 20_000;
/** The codes of a `pay_failed` whose card may have gone (rule 660): sending failed, or the core refused the processor's answer once it came. */
export const PAY_SENT_CODES: ReadonlySet<string> = new Set(["outcome_unknown", "bad_answer", "answer_holds_card"]);
/**
 * The minor that added token recognisers' payments (rules 753 to 756): `pay`'s state `submitted` and its member `follows`, and `pay_waiting`'s
 * state `submitted`. The highest, so `PROTOCOL_MINOR` and the server's follow it; 66 is another branch's. This number, `PROTOCOL_MINOR` and the
 * spec are all a renumbering touches.
 */
export const TOKEN_PAY_MINOR = 67;
/**
 * The minor that lets a browser's companion connection watch and take over a browser task (rules 725 to 732): `view_open`, `view_control` and
 * `view_close` leave the device-only frames for a companion of this minor or more. The highest, so `PROTOCOL_MINOR` and the server's follow it;
 * 68 is another branch's. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const COMPANION_VIEW_MINOR = 70;
/**
 * The minor that added the sealed view of a task in the person's own Chrome (rule 766): `sealed` on `view_offer`, and `hostId` on `run_update`,
 * which names the host the task runs on. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number, `PROTOCOL_MINOR` and the spec
 * are all a renumbering touches.
 */
export const SEALED_VIEW_MINOR = 71;
/**
 * The minor that lets a sign-in request come from the person's own Chrome (the crypto objects spec, rules 205 and 206): `signed` and `grant` on a
 * `signin` in place of `key`, the extension's fill key signed by its session key and the hands grant it was signed under, so the device seals to
 * the key only once it has checked that signature against that grant. Between Files' 72 and connectors' 74: `PROTOCOL_MINOR` and the server's follow 74, the highest. This number and the spec are all a renumbering
 * of it touches.
 */
export const HOST_KEY_MINOR = 73;
/**
 * The minor that added the `connectors` frame (rules 783 to 786): what each connector offers here, in the sync. The highest, so
 * `PROTOCOL_MINOR` and the server's follow it; 71 to 73 are other branches'. This number, `PROTOCOL_MINOR` and the spec are all a renumbering
 * touches.
 */
export const CONNECTORS_MINOR = 74;
/**
 * The minor that gave a `conversation` source to each occasion (rules 787 and 788): a run, a turn answering none of the person's messages, an
 * approved action. No frame or member changes (`anchor` and `title` are members of `source` already). Later minors are higher, so
 * `PROTOCOL_MINOR` and the server's follow them; this one only names where the change began.
 */
export const CONVERSATION_SOURCE_MINOR = 75;
/**
 * The minor that lets a take be written down without becoming a message (rule 789): `draft` on the client's `voice` and the server's `voice_text`,
 * which carries the words to the one connection that sent the take. The highest, so `PROTOCOL_MINOR` and the server's follow it; 75 is another
 * branch's. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const TRANSCRIBE_MINOR = 76;
/**
 * The minor that let a run's steps be the words that reached it (rules 790 and 791): `run_step` and `run_detail` steps may be of the kinds `steer` and
 * `told`. No frame type or member is new; a connection below it gets such a step without its kind. The highest, so `PROTOCOL_MINOR` and the server's
 * follow it; 75 is another branch's. This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const RUN_STEERS_MINOR = 77;
/**
 * The minor that let a host say which computer it runs on (rules 825 and 826): `machine` on `host_hello` and in `hosts`, so a Mac and the browsers on
 * it are told as one computer. The highest, so `PROTOCOL_MINOR` and the server's follow it; 83 is the vault requests' (`VAULT_REQUEST_MINOR`). This number, `PROTOCOL_MINOR` and
 * the spec are all a renumbering touches.
 */
export const HOST_MACHINE_MINOR = 84;
/**
 * The minor that let a host prove which device it runs on and have that device sign its sends and deletes (rules 972 to 977): `activationKey` in a
 * host's `welcome`, `proof` on `host_hello`, `action` and `commit` on `host_call`, and the outcome `approved` with `approval` on `host_result`. The
 * highest, so `PROTOCOL_MINOR`'s hosts and the server's follow it; 111 to 120 are other changes' minors. This number and the spec are all a renumbering touches.
 */
export const HOST_PROOF_MINOR = 121;
/**
 * The minor that let `host_call` say its work read content from outside (`readOutside`, rule 981): the Mac's outside-content rail asks before a send or
 * a delete once the work did, and a page read in the cloud box, a mail, a file or a skill never reaches the Mac as a read. The highest, so a host
 * connection speaks up to it; minors 122 to 127 change nothing on a host's connection. This number and the spec are all a renumbering touches.
 */
export const HOST_READ_MINOR = 128;
/**
 * The minor that let a held call be lifted by the person's yes on a Mac (rule 26.13 of the device-host spec): `lift` on a `host_call` (the lifts of the
 * person's yes your Sylo holds for a call like it, each an id and the digest of the target they agreed to), and `held` (what the call would have acted
 * on, with the digest) and `lifted` (the lift it used) on a `host_result`. The highest, so a host connection speaks up to it; 129 to 135 change nothing
 * on a host's connection. This number, `HOST_SERVER_MINOR` in the edge and the spec are all a renumbering touches.
 */
export const HOST_LIFT_MINOR = 136;
/** The most lifts one `host_call` carries. */
export const MAX_HOST_LIFTS = 4;
/** A host proof's and an approval's longest base64url: 2048 bytes, the crypto objects spec's limit for each (its rule 49). */
export const MAX_HOST_PROOF_TEXT = 2732;
/** A prepare's action object's longest base64url: 65536 bytes, as an approval card's (rule 975). */
export const MAX_HOST_ACTION_TEXT = 87_384;
/** The most connectors a `connectors` frame lists. */
export const MAX_CONNECTORS = 64;
/** The longest a connector's name in a `connectors` frame may be, in UTF-16 units (capability `connector_names`). */
export const MAX_CONNECTOR_NAME = 64;
/** Whether a connector's connections want connecting again through another backend (rule 783): this version always sends `off`. */
export const connectorMoves = ["off", "ask", "end"] as const;
/** The highest minor whose frames this codec reads and writes: a client sends only what its connection's minor defines (rule 10). */
export const CODEC_MINOR = CAPS_MINOR;
/** Where a sign-in request stands (rules 591, 595 and 596): open, an answer taken, and the ways it ends. */
export const signinStates = ["open", "filling", "filled", "failed", "declined", "taken", "ended", "expired"] as const;
/** What a sign-in request's field is for (the browser-box spec, rule 76). */
export const signinFields = ["password", "code", "username"] as const;
/** Where the server's look for an emailed code stands (rule 739): looking, or none found in its window. A later minor may add states. */
export const signinMailStates = ["looking", "none"] as const;
/** The longest fill key, in base64url: at most 2048 bytes (the crypto objects spec, rule 49). */
export const MAX_FILL_KEY_TEXT = 2731;
/** The longest fill seal, in base64url: an envelope of 16400 bytes, a header of 4096 and a fill of 12288 with its tag (crypto objects rule 126). */
export const MAX_FILL_SEAL_TEXT = 21_867;
/** Why the server offers no view (rule 338), in the order it checks. A later minor may add to them; a client shows one it doesn't know as a refusal. */
export const viewRefusedCodes = ["not_found", "unavailable"] as const;
/**
 * Why a browser was turned down `device_required` for a task in the person's own Chrome (rule 338), from `VIEW_REASON_MINOR`: `fill`, a sign-in from the Vault
 * was typed into the task's page, which only a full device may watch (rule 729), and `no_view`, the browser's login carries no right to watch (rule 766), so
 * signing in again on a device that can write one is what fixes it. State codes only: no site, no word of the page.
 */
export const viewRefusedReasons = ["fill", "no_view"] as const;
/**
 * Why a view ended (rule 343): the client closed it, its task or box ended, or its session or relay credential ran out. From `VIEW_WHY_MINOR` also
 * `window_gone`, the task's window was closed in the person's Chrome, and `chrome_exit`, the Chrome was closed; a connection below it is written them as
 * `ended` and `expired` (`forMinor`).
 */
export const viewEndReasons = ["closed", "ended", "expired", "window_gone", "chrome_exit"] as const;
/** The sides of the shape a `view_open` carries, in points: the same bounds the sealed channel's `shape` note has (the browser-box spec, rule 150). */
export const VIEW_SHAPE_MIN = 100;
export const VIEW_SHAPE_MAX = 8192;
/** The most relay servers an offer names, and the most addresses each has (rule 339). */
export const MAX_VIEW_RELAYS = MAX_RELAYS;
/** How many of a run's steps a client holds, and a sync sends, for each run that hasn't ended (rules 280 and 281). */
export const MAX_RUN_STEPS = 20;
/** The most helpers a run's `run_detail` names (rule 633): a helper starts at most 3, and all runs of a helper's tree are 8. */
export const MAX_RUN_HELPERS = 8;
/**
 * The minor that added the sources facts cite, and the sensitive mark on a fact (rules 359 to 386): the frames `sources`, `source`,
 * `sources_list`, `sources_page`, `source_get`, `source_view` and `source_forget`, and the members `sources`, `sensitive`, `key` and `value`
 * of a note. A connection below it gets none of them. The highest, so `PROTOCOL_MINOR` and the server's follow it. This number,
 * `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const SOURCES_MINOR = 29;
/**
 * The minor that added the import as a source (rules 447 to 477): `source_import` and `source_delete`, `source_import_result`, the `kind` and
 * `source` of a person's `message`, `part` on `source_get` and `body` on `source_view`, `hasBody` and `extraction` on a source, and the
 * causes `import` and `sweep` of a `note`. A connection below it gets none of them. The highest, so `PROTOCOL_MINOR` and the server's follow it.
 * This number, `PROTOCOL_MINOR` and the spec are all a renumbering touches.
 */
export const SOURCE_IMPORT_MINOR = 34;
/** The most a pasted body is, in UTF-8 bytes, and the most code points one part of it, one `source_view` body part, holds (rule 448). */
export const MAX_IMPORT_BYTES = 1_048_576;
export const MAX_IMPORT_PART = 16_000;
/** The most parts one import goes in, and the most parts a body is read in. */
export const MAX_IMPORT_PARTS = 80;
/**
 * What a history import (`history: true` on `source_import`, capability `history_import`) is let to hold, in place of the paste's limits above: the
 * whole body at most 16 MiB of UTF-8, in at most 1200 parts of at most `MAX_IMPORT_PART` code points, so every frame still fits `MAX_FRAME_BYTES`
 * (client protocol rule 448, change `history_import`).
 */
export const MAX_HISTORY_BYTES = 16 * 1_048_576;
export const MAX_HISTORY_PARTS = 1200;
/** The most parts the server takes in a minute for one person while a history is coming in; a paste's stays 100 (rule 451). */
export const HISTORY_PARTS_A_MINUTE = 600;
/** The most chunks an extraction reads, which is also the most calls an import makes (rule 460). */
export const MAX_EXTRACTION_CHUNKS = 200;
/** The most days a history's reading walks, plus the pages that follow: a history's `chunks` is at most this (change `history_import`). */
export const MAX_HISTORY_CHUNKS = 40_000;
/** The most facts an import can keep: the store holds no more (rule 137). */
export const MAX_EXTRACTION_COUNT = 2000;
/** The most facts a history import can keep: as many as a store holds at most (rule 137). */
export const MAX_HISTORY_FACTS = 20_000;
/** The most sources a person keeps, and the most a `sources_page` lists. */
export const MAX_SOURCES = 4000;
export const MAX_PAGE_SOURCES = 50;
/** The most sources a fact cites, and the longest quote a citation holds, in code points: the words of the message it rests on (rule 361). */
export const MAX_SOURCE_REFS = 8;
export const MAX_QUOTE = 200;
/**
 * What a citation spends of a `notes_page`'s `MAX_PAGE_TEXT` code points besides its quote, so that the ids and names around it fit the page's
 * frame (rule 374).
 */
export const SOURCE_REF_COST = 40;
/** The most facts a `source_forget` can name: as many as a person keeps (rule 137). */
export const MAX_FORGET_FACTS = 2000;
/** The longest key of a typed fact and the longest value, in code points (rule 373). */
export const MAX_SOURCE_KEY = 48;
export const MAX_SOURCE_VALUE = 200;
/** The kinds of source a client draws an icon for (rule 359): any other token is a kind too, shown with a generic icon, never refused or dropped. */
export const knownSourceKinds = ["import", "message", "conversation", "file", "email", "entry", "document", "photo", "audio", "link", "calendar"] as const;
/** What a source is (rule 359): a lower-case token, open-ended. A server of this version makes `message`, `conversation`, `import` and `entry`. */
export type SourceKind = string;
/** The longest media type of a source and the longest title, in code points (rule 359). */
export const MAX_SOURCE_MIME = 100;
export const MAX_SOURCE_TITLE = 120;
/** How much a fact matters and how sure it is: whole numbers 0 to 100 on the wire, which the store keeps as 0 to 1 with two places (rule 380). */
export const MAX_PERCENT = 100;
/** The most times a fact can be said again that a note holds; a count past it is held at it (rule 380). */
export const MAX_SEEN = 1000000;
/**
 * Whether the source's own content still stands: a source whose thread was erased, or whose body was deleted, is `deleted` (rule 369). An import the person
 * forgot is `forgotten` from capability `import_forgotten` on: its record stays as a tombstone, with its numbers and no words (change `import_forgotten`).
 */
export const sourceStates = ["kept", "deleted", "forgotten"] as const;
export type SourceState = (typeof sourceStates)[number];
/** Where an import came from, as the app classified the paste: a closed set, `unknown` when it could not tell (rule 359); `muse` from `MUSE_ORIGIN_MINOR` (rule 691). */
export const sourceOrigins = ["chatgpt", "claude", "gemini", "meta", "muse", "file", "unknown"] as const;
export type SourceOrigin = (typeof sourceOrigins)[number];
/** How sure the app was of an import's origin: `sure`, or `asked`, the person said (rule 359). */
export const sourceRecognitions = ["sure", "asked"] as const;
export type SourceRecognition = (typeof sourceRecognitions)[number];
/** What a person's message of the server's own making is, beside an ordinary one (rule 453): a paste kept as a source, and nothing else in this version. */
export const messageKinds = ["import"] as const;
export type MessageKind = (typeof messageKinds)[number];
/** Where reading an import stands (rule 459): under way, finished, or ended before the end of it; `cut` says why, when it ended early. */
export const extractionStates = ["reading", "done", "stopped"] as const;
export const extractionCuts = ["spend", "calls", "person", "keys", "failed"] as const;
export type ExtractionState = (typeof extractionStates)[number];
export type ExtractionCut = (typeof extractionCuts)[number];
/**
 * The frames only a full device sends, which a companion's connection refuses with `device_required` once it is open (rule 253). A companion's
 * view frames (`COMPANION_VIEW_TYPES`) are not here: they are refused below `COMPANION_VIEW_MINOR` alone (rule 345).
 */
export const DEVICE_ONLY_TYPES: ReadonlySet<string> = new Set([
  ...CUSTOM_CLIENT_TYPES,
  "session",
  // Signing needs a presence key, which only a full device holds (rule 1095).
  "remote_grant_set",
  // A move ends the program that runs a session: only a full device's own frame asks it (capability `remote_move`).
  "remote_move",
  // The person's passkey confirmation (capability `remote_peer_allow`): a companion holds no passkey (rules 253 and 1094).
  "remote_peer_allow",
  "activity_list",
  "client_log_list",
  "approve",
  "revise",
  "routine_intent",
  "task_intent",
  "routine_set",
  "place_set",
  "language_set",
  // `connect_account` is a companion's from `COMPANION_CONNECT_MINOR`, for `web` alone, and finished by a full device (rules 1039 and 1040): it is refused below that minor by the codec.
  "disconnect_account",
  "connector_permissions",
  "preapproval_set",
  "preapproval_renew",
  "autonomy_set",
  "source_import",
  "source_delete",
  "source_forget",
  "page_importance",
  "artifact_delete",
  "artifact_keep",
  "signin_answer",
  "signin_decline",
  "signin_mail",
  "signin_clear",
  "signin_hold",
  "picture_put",
  "picture_remove",
  "picture_get",
  "pay_approve",
  "pay_decline",
  "pay_answer",
  "pay_failed",
  "audit_event",
  "delete_message",
  // The Files reads (`files_list`, `file_get`, `usage_get`) are a companion's too, under a grant that names `files`; only the delete is a device's (rule 779). Keeping,
  // clearing and copying an app's files change what the person holds, so they are a device's as well (change `app_folders`).
  "file_delete",
  "app_files_keep",
  "app_clear",
  "file_copy",
  // Deleting items of the Drive's tree is a device's too (change `drive_folders`); making, moving, renaming and uploading are a browser's under a grant that names `files`.
  "items_delete",
  // Trashing, restoring and emptying Trash change what the person holds: a full device's alone (capability `drive_trash`).
  "items_trash",
  "items_restore",
  "trash_empty",
  // Writing to the Library is a device's alone: a browser under a files grant reads thumbnails (`library_thumbs_get`) and puts none (rule 1007).
  "library_thumb_put",
  ...KNOW_HOW_CLIENT_TYPES,
  ...VAULT_REQUEST_CLIENT_TYPES,
  ...DEVICE_ONLY_CALL_TYPES,
  // Writing the pages again spends the person's allowance, so only a full device asks (rule 969).
  ...REBUILD_CLIENT_TYPES,
  // Keeping a card of the nightly tidy files facts: only a full device answers (rule 1020).
  ...DREAM_CLIENT_TYPES,
  // Reading and removing an installed bundle is a full device's: an app's files and the registry are the person's own (rule 1087).
  ...POD_BUNDLE_CLIENT_TYPES,
  // Putting and dropping the copy of an "On its own" login is a full device's: the copy is made from the Vault, which only a full device holds (rule 1091).
  ...POD_LOGIN_CLIENT_TYPES,
  // Asking for the copy of a login your Sylo made is a full device's: it is the device that adopts it into the Vault (rule 1166).
  ...POD_MADE_CLIENT_TYPES,
  // The blocked, muted and contacts lists and a `hello` are a device's: a companion's connection is refused each frame of the capability (rule 1113).
  ...CONTACTS_CLIENT_TYPES,
  // A contact's cards are read and answered on the person's own devices, a web device among them, and never on a companion (rule 1175).
  ...REQUESTS_CLIENT_TYPES,
  // A key for an app is typed on a full device and sent from there alone (rule 1090).
  ...POD_APP_SERVER_CLIENT_TYPES,
  // An app's schedule is signed on a full device (rule 1094).
  ...POD_APP_ROUTINES_CLIENT_TYPES,
  // Turning a built-in skill off is a full device's, or a companion's where its connection said `pod_apps_any_client` (rule 1096).
  ...BUILTIN_SKILLS_CLIENT_TYPES,
  // The person's own model: a key is given only from a full device (rule 904).
  ...MODEL_CLIENT_TYPES,
  // The same holds for signing in to a ChatGPT plan: a sign-in is handed over only from a full device (rules 941, 942 and 253).
  ...MODEL_LINK_CLIENT_TYPES,
]);
/**
 * The Remote frames a browser's companion sends exactly as a full device does (rules 253 and 844), on a connection whose `welcome` said `remote_any_client`: the
 * person's words, a start, a stop, a file, the computer's models and its setup. A connection that did not say it is refused them with `device_required`, as every
 * companion was before the capability; the codec applies it in `phaseRefusal`, and the client in `ChatSession.remote()`. The list, the read, the folders and the
 * marks were a companion's always.
 */
export const REMOTE_ANY_CLIENT_TYPES: ReadonlySet<string> = new Set([
  "remote_send",
  "remote_start",
  "remote_interrupt",
  // Staging a file for a session is the person's own words' part (capability `remote_attach_stage`).
  "remote_attach_stage",
  ...REMOTE_FILES_CLIENT_TYPES,
  // A picture of a session's transcript is a read: a connection that said `remote_transcript_pictures` takes it without `remote_any_client` (rule 1083).
  "remote_picture",
  // A folder's listing is a read as a file is (capability `remote_folder_list`, rule 1101): a companion takes it under `remote_any_client`.
  ...REMOTE_FOLDER_CLIENT_TYPES,
  // A file found by its bare name is a read as a listing is (capability `remote_file_find`, rule 1111).
  ...REMOTE_FIND_CLIENT_TYPES,
  ...REMOTE_MODELS_CLIENT_TYPES,
  ...REMOTE_SETUP_CLIENT_TYPES,
]);
/**
 * The pod-app frames a browser's companion sends as a full device does, on a connection whose `welcome` said `pod_apps_any_client` (lab only; rules 1087 to 1090 and 253).
 * `app_routine` is not among them: a schedule signed for while every client is closed needs a presence key, which only a full device holds (rule 1094).
 */
export const POD_ANY_CLIENT_TYPES: ReadonlySet<string> = new Set([...POD_BUNDLE_CLIENT_TYPES, ...POD_APP_SERVER_CLIENT_TYPES, ...BUILTIN_SKILLS_CLIENT_TYPES]);
/** The frames a companion of `COMPANION_CONNECT_MINOR` or more may send that a companion below it may not, and for `return` `web` alone (rules 1039 and 1040). */
export const COMPANION_CONNECT_TYPES: ReadonlySet<string> = new Set(["connect_account", "connect_cancel"]);
/** The frames that watch and take over a browser task, which a companion of `COMPANION_VIEW_MINOR` or more may send (rule 345). */
export const COMPANION_VIEW_TYPES: ReadonlySet<string> = new Set(["view_open", "view_control", "view_close"]);
/** How a grant ended (rule 255): a device ended the login, its time ran out, or the device that signed it was removed. */
export const companionEndReasons = ["ended", "expired", "removed"] as const;
/** The most full devices `devices` lists: as many as a key bundle lists. */
export const MAX_LISTED_DEVICES = 16;
/** The most web logins `devices` lists (rule 256, provisional). */
export const MAX_LISTED_LOGINS = 64;
/** A web intent of at most 4096 bytes (the crypto objects spec, rule 49), in base64url. */
const MAX_GRANT_TEXT = 5462;
/** A connection's nonce (capability `server_proof`, rule 1168): the 32 bytes the device's core drew, in base64url. */
export const SERVER_NONCE_TEXT = 43;
/** A companion proof of at most 2048 bytes, in base64url. */
const MAX_PROOF_TEXT = 2731;
/** The most entries a `diagnostics` holds, and the most fields an entry holds, so the longest answer fits its frame (rule 6). */
export const MAX_DIAGNOSTICS_ENTRIES = 64;
export const MAX_ENTRY_FIELDS = 16;
/** The longest code a field holds, in characters. */
export const MAX_DIAGNOSTICS_CODE = 64;
const MAX_HOST_LABEL = 40;
// The largest line number of a coding run or session (rules 844 and 846).
const MAX_LINE_CURSOR = 1_000_000;
/** The longest second line of a run's step, in code points (rule 849). */
export const MAX_STEP_DETAIL = 120;
/** The longest `call` of a step, what the step was given, on one line (rule 849). */
export const MAX_STEP_CALL = 160;
/** The longest `result` of a step, what came back from it, on one line (rule 849). */
export const MAX_STEP_RESULT = 300;
/** The most code points of the whole words a `steer` or `told` step carries when its label cut them (rule 790): as long as a run's brief. */
export const MAX_STEP_WORDS = 600;
/** The most code points of the whole message a `wrote` step carries (rule 849): a task's report, which may run to several paragraphs. */
export const MAX_STEP_WROTE = 4000;
/** The most bytes of UTF-8 text the steps of one `run_detail` hold together, so a page of long messages fits its frame (rules 6 and 849). */
export const MAX_RUN_DETAIL_BYTES = 90_000;
// The words of a step: a `steer` or `told` step's whole words are one line of at most `MAX_STEP_WORDS`, a `wrote` step's the whole message, its paragraphs kept (a tab or a line break is no control character there).
const WROTE_CONTROL = /[^\P{Cc}\n\t]/u;
const stepWordsFit = (step: { readonly kind?: string | undefined; readonly words?: string | undefined }): boolean =>
  step.words === undefined ||
  (step.kind === "wrote"
    ? !WROTE_CONTROL.test(step.words) && step.words.trim() === step.words
    : step.words.length <= MAX_STEP_WORDS && !CONTROL.test(step.words));
// Remote (rules 843 to 846): a coding run's id as the device-host spec names it (`r` and 16 lowercase hex digits), a session's lowercase UUID, and a
// question's 16 bytes in base64url (22 characters).
const CODE_RUN_ID = /^r[0-9a-f]{16}$/;
const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE_REQUEST = /^[A-Za-z0-9_-]{22}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
// A folder in `~/` form (rule 844): `~`, or `~/` and segments joined by `/`, none empty, `.` or `..`.
/** A folder in `~/` form: what `remote_start` takes as its `folder` and a listed folder's `path` is (rules 844 and 1051). */
export const HOME_FOLDER = /^~(?:\/(?:(?!\.\.?(?:\/|$))[^/]+))*$/;
/** The most sessions a `remote_sessions` lists, the most lines a `remote_lines` holds, and the most code points in them (rule 844). */
export const MAX_REMOTE_SESSIONS = 50;
/** The longest folder a listed session shows, in code points: a longer one is cut to `…/` and its end (rule 844), so the list stays within rule 6. */
export const MAX_REMOTE_SESSION_FOLDER = 256;
export const MAX_REMOTE_LINES = 60;
export const MAX_REMOTE_LINES_TEXT = 12_000;
/** The longest `remote_lines` line, in code points: 2000 below the capability `remote_prose` (`withoutRemoteProse`), a page's whole size on a connection that speaks it (rule 844). */
export const MAX_REMOTE_LINE = 12_000;
/** The longest a line is to a connection that does not speak `remote_prose`. */
export const MAX_REMOTE_LINE_BEFORE_PROSE = 2000;
/** The longest words the person sends a coding session, in code points (rule 844). */
export const MAX_REMOTE_TEXT = 12_000;
/** The most attachments one `remote_send` or `remote_start` carries (capability `remote_attach`): the chat's own `ATTACH_LIMITS.perMessage`, 4 without capability `attach_eight`. */
export const MAX_REMOTE_ATTACHMENTS = ATTACH_LIMITS.perMessage;
/** The most a host's tool input holds, in code points (rule 845). */
export const MAX_CODE_INPUT = 8000;
/** The modes a coding run starts in (rule 844): ask before changes, edit files freely, and from `REMOTE_MODE_MINOR` ask nothing (the device-host spec, rule 43). */
export const codeModes = ["default", "acceptEdits", "bypassPermissions"] as const;
export const codeModels = ["opus", "sonnet", "haiku"] as const;
/** How a coding session stands (rule 844): `offline` is only a server's word for a host that isn't connected. */
export const remoteStates = ["working", "waiting", "asking", "needs_computer", "ended", "offline"] as const;
/** What a background task is, and where it stands (rule 844): a sub-agent or a command, going, done, ended in error, or ended without finishing. */
export const remoteTaskKinds = ["agent", "shell"] as const;
export const remoteTaskStates = ["running", "finished", "failed", "stopped"] as const;
/** The most tasks one `remote_lines` names, and the most code points of what a task is called. */
export const MAX_REMOTE_TASKS = 24;
export const MAX_REMOTE_TASK_TEXT = 120;
/** The latest time (ms since 1970, the year 2100), the most tokens and the most tool uses a task's facts may name. */
export const MAX_REMOTE_TASK_MS = 4_102_444_800_000;
export const MAX_REMOTE_TASK_TOKENS = 1_000_000_000_000;
export const MAX_REMOTE_TASK_USES = 10_000_000;
export const hostCodeStates = ["working", "waiting", "asking", "needs_computer", "ended"] as const;
export const hostCodeEvents = ["request", "settled", "state", "result", "command", "command_over", "grew"] as const;
/** The Remote frames a client sends (rule 844) and the server answers with (all from `APPS_MINOR`). */
export const REMOTE_CLIENT_TYPES = ["remote_list", "remote_read", "remote_send", "remote_start", "remote_interrupt", "remote_mark"] as const;
export const REMOTE_SERVER_TYPES = ["remote_sessions", "remote_lines", "remote_result", "remote_moved", "remote_marks"] as const;
/** The most marks the server keeps of the person's sessions and tells (rule 1080), and the longest name a mark carries, in code points (rule 1079). */
export const MAX_REMOTE_MARKS = 1000;
export const MAX_REMOTE_MARK_NAME = 80;
/**
 * The most bytes the marks of one set take as encoded (rule 1080). The set goes in one frame, which may not pass `MAX_FRAME_BYTES`: a mark at its longest (a 64-character
 * computer, a name of 80 four-byte characters, three times as long as any real one) takes under 540 bytes, so this leaves the frame room for its own words and the largest
 * legal set always fits. A set of ordinary marks (about 170 bytes each) reaches `MAX_REMOTE_MARKS` first.
 */
export const MAX_REMOTE_MARKS_BYTES = 120_000;

/** The bytes one mark takes in a set's encoding, with the comma that follows it. */
export function remoteMarkBytes(mark: object): number {
  return utf8Length(JSON.stringify(mark)) + 1;
}
/** The frames of the folder list (rule 1051), from `REMOTE_FOLDERS_MINOR`; a companion may ask, as it may list. */
export const REMOTE_FOLDERS_CLIENT_TYPES = ["remote_folders"] as const;
export const REMOTE_FOLDERS_SERVER_TYPES = ["remote_folder_list"] as const;
/** The most folders a `remote_folder_list` holds (rule 1051). */
export const MAX_REMOTE_FOLDERS = 80;
/** The longest folder a listed one shows, in code points: as long as `remote_start` takes (rule 844), so any listed folder is one a start may name. */
export const MAX_REMOTE_FOLDER = 1024;
/** The longest name a listed folder shows, in code points. */
export const MAX_REMOTE_FOLDER_NAME = 128;
/** What a listed folder is (rule 1051): one the person's coding program has a session in, or a project folder inside a folder they chose. */
export const remoteFolderKinds = ["session", "project"] as const;
/** The places macOS guards that a coding session can be in without the Mac's Full Disk Access (capability `remote_machine`, rule 844): a session there is listed and not read, and a request for it is refused `folder_access` with one of these as its detail. */
export const remoteFolderAccessPlaces = ["desktop", "documents", "downloads", "icloud"] as const;
export type RemoteFolderAccess = (typeof remoteFolderAccessPlaces)[number];
/** The code a computer refuses with for a session in one of those places (capability `remote_machine`); a connection that does not speak it is told `not_found`. */
export const REMOTE_FOLDER_ACCESS_CODE = "folder_access";
export const hostCodeAnswers = ["allow", "deny", "lapsed"] as const;
export const remoteOutcomes = ["ok", "refused", "failed"] as const;
/** What the owner of a session did with words sent through it (capability `remote_deliver`): took them, queued them behind its turn, or is holding them for the person. */
export const remoteDeliveries = ["taken", "queued", "held"] as const;
const MAX_OPS = 128;
const SECRET_LENGTH = 43;
const MIN_BUDGET_MS = 1000;
const MAX_BUDGET_MS = 780_000;
// The commands spec's value token and flag name, so an op, a code or an argument reads the same in both specs.
const VALUE_TOKEN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const ARG_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
// An argument's text may run over several lines; no other control character, so no character takes more than four bytes on the wire (rule 6).
const ARG_CONTROL = /(?![\t\n])\p{Cc}/u;
// An action as the commands spec's catalogue names it: two names of 1 to 24 code points, joined by one space (rule 228).
const COMMAND_PART = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const commandName = z
  .string()
  .max(49)
  .refine((name) => {
    const parts = name.split(" ");
    return parts.length === 2 && parts.every((part) => part.length <= 24 && COMMAND_PART.test(part));
  }, "two names joined by one space");

const id = z.string().max(64).regex(ID_PATTERN);
// A sub-intent's scope (the crypto objects spec, rule 68): a routine's is `routine:` and its 22-character id; `workspace` from `WORKSPACE_MINOR`; `logins` with `vault_pod`.
const SUB_INTENT_SCOPE = /^(?:connectors|files|logins|peers|profile|workspace|routine:[A-Za-z0-9_-]{22})$/;
// A consent page: https, then visible ASCII only, so what a device checks is what it opens (the connectors spec, rule 16).
const CONSENT_URL = /^https:\/\/[\x21-\x7e]+$/;
const HOST_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;
// A site as a `step` and a browser task's `run_update` name it (rules 58 and 504).
const hostName = z.string().min(1).max(253).regex(HOST_NAME);
/** Whether `text` is a site as `step` and `run_update` carry one: a host name of 1 to 253 characters (rules 58 and 504). */
export function isSiteName(text: string): boolean {
  return hostName.safeParse(text).success;
}
// A routine id (the crypto objects spec, rule 29): 22 base64url characters, compared as text and never decoded.
const ROUTINE_ID = /^[A-Za-z0-9_-]{22}$/;
// A time zone by its IANA name, in the characters those names use (the key release spec, rule 8); whether one is known is the Worker's to say.
const TIME_ZONE = /^[A-Za-z0-9_+/-]{1,64}$/;
const time = z.int().min(0);
const seq = z.int().min(1);
const opaque = (max: number) => z.string().max(max).regex(BASE64URL);
// Lone surrogates would encode as escapes a strict decoder refuses, so encoding refuses them first.
const prose = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => value.isWellFormed());
const oneLine = (max: number) => prose(max).refine((text) => !CONTROL.test(text));
// A run's one line of what it found (rule 634): the bound is against abuse, never a width, and a producer leaves a longer one out (`keptRunSummary`).
const runSummary = prose(MAX_RUN_SUMMARY);
// One line of terminal output a host relays: any control character but a tab would be an escape a screen reads as a command.
const CONTROL_BUT_TAB = /[^\P{Cc}\t]/u;
// Remote's texts, measured in code points as the spec counts every length (rule 844): a folder or a line cut right at its limit holds characters outside
// the Basic Multilingual Plane, which a count of UTF-16 units would refuse.
const pointsAtMost = (max: number) => (text: string) => [...text].length <= max;
const remoteLine = (max: number) =>
  z
    .string()
    .min(1)
    .refine((value) => value.isWellFormed() && pointsAtMost(max)(value) && !CONTROL.test(value));
const remoteHostLine = (max: number) =>
  z
    .string()
    .min(1)
    .refine((value) => value.isWellFormed() && pointsAtMost(max)(value) && !CONTROL_BUT_TAB.test(value), "no control character but a tab");
// Words that may be empty (a message of only attachments, rule 548): well formed, and no longer than `max`.
const wordsOrNone = (max: number) =>
  z
    .string()
    .max(max)
    .refine((value) => value.isWellFormed());
// One line the person sees as written: no control character, and no white space at either end.
const syloName = prose(MAX_SYLO_NAME).refine((name) => !CONTROL.test(name) && name.trim() === name);
// What the person would like to be called (rule 234): one line, as a name your Sylo is given, and a little longer. It goes into your Sylo's
// prompt, so it holds nothing the person can't see or that breaks its line either: no invisible format character (bidirectional overrides
// and isolates, zero-width spaces, a byte order mark, a soft hyphen, tag characters) except the two joiners names and emoji are written
// with, and no line or paragraph separator.
const personName = prose(MAX_PERSON_NAME).refine((name) => !CONTROL.test(name) && !HIDDEN.test(name) && name.trim() === name);
// Your Sylo's personality (rule 615): the person's own words, as many lines as they like. It goes into your Sylo's prompt, so it holds nothing the
// person can't see: no control character but the line feed, no invisible format character (see `HIDDEN`), no white space at either end, and no more
// than the prompt reads in full (`MAX_PERSONALITY_TOKENS`).
const personality = prose(MAX_PERSONALITY).refine(
  (text) => !/[^\P{Cc}\n]/u.test(text) && !HIDDEN.test(text) && text.trim() === text && estimateTokens(text) <= MAX_PERSONALITY_TOKENS,
);
// One emoji as the person picked it, joiners and selectors included: one line, with no space in it.
const reactionEmoji = prose(MAX_REACTION).refine((emoji) => !CONTROL.test(emoji) && !WHITE_SPACE.test(emoji));
const distinctIds = z
  .array(id)
  .min(1)
  .max(MAX_CHOICES)
  .refine((ids) => new Set(ids).size === ids.length);
const valueToken = (max: number) => z.string().max(max).regex(VALUE_TOKEN);
const distinct = (values: readonly string[]) => new Set(values).size === values.length;
// A sticker's id as the catalog spells them (client/stickers.ts), whether or not this version's catalog knows it (rule 242).
const stickerId = z.string().max(MAX_STICKER_ID).regex(STICKER_ID);
// One sticker the person earned (rule 238): when, whether a device celebrated it, whether it was awarded quietly, and the look it was earned
// in, which it is drawn in for good: a species, and a bot only with one. No look for one earned before your Sylo had any.
const earnedStickerSchema = z
  .strictObject({
    id: stickerId,
    at: time,
    seen: z.boolean(),
    quiet: z.literal(true).exactOptional(),
    species: id.exactOptional(),
    bot: id.exactOptional(),
  })
  .refine((sticker) => sticker.bot === undefined || sticker.species !== undefined, { message: "a bot only with a species" });
// A device's name as the person sees it on their other devices: one line, as they wrote it.
const hostLabel = prose(MAX_HOST_LABEL).refine((label) => !CONTROL.test(label) && label.trim() === label);
// A side thread's name in the person's list of chats: one line, as they wrote it.
const threadTitle = prose(MAX_THREAD_TITLE).refine((title) => !CONTROL.test(title) && title.trim() === title);
const routineId = z.string().regex(ROUTINE_ID);
const opaqueId = z.string().length(43).regex(BASE64URL);
const strictlyIncreasing = (values: readonly number[]) => values.every((value, index) => index === 0 || value > (values[index - 1] ?? value));
// When a routine runs (the key release spec, rule 8): the same members and values the routine intent signs, so a card shows what is signed.
const scheduleSchema = z
  .strictObject({
    tz: z.string().regex(TIME_ZONE),
    at: z.array(z.int().min(0).max(LAST_MINUTE)).min(1).max(MAX_SCHEDULE_TIMES).refine(strictlyIncreasing, "times strictly increase"),
    days: z.array(z.int().min(1).max(7)).min(1).max(7).refine(strictlyIncreasing, "days strictly increase").exactOptional(),
    // From `SCHEDULE_DATES_MINOR` on, the days of the month it runs on (rule 8), instead of `days`.
    dates: scheduleDatesSchema.exactOptional(),
  })
  .refine((schedule) => schedule.days === undefined || schedule.dates === undefined, "weekdays or days of the month, not both");
// What a routine reads, in scope order and once each, `core` among them: where your Sylo keeps the routine's instructions (rule 111).
const routineCardScopes = z
  .array(z.enum(routineScopes))
  .min(1)
  .max(routineScopes.length)
  .refine((scopes) => scopes.includes("core"), "core is among a routine's scopes")
  .refine((scopes) => strictlyIncreasing(scopes.map((scope) => routineScopes.indexOf(scope))), "scopes in scope order, none repeated");
// What your Sylo calls a routine: one line, as the person reads it in their list.
/** The most a routine's instructions hold: what `sylo schedule create --instructions` takes (commands spec, rule 47). */
export const MAX_ROUTINE_INSTRUCTIONS = 2000;
const routineInstructions = prose(MAX_ROUTINE_INSTRUCTIONS);
const routineTitle = prose(MAX_ROUTINE_TITLE).refine((title) => !CONTROL.test(title) && title.trim() === title);
const noteId = z.int().min(1);
const noteVersion = z.int().min(1);
const noteText = prose(MAX_NOTE_TEXT);
// A line or paragraph separator, which breaks a line as a control character does without being one.
const SEPARATOR = /[\u2028\u2029]/u;
// A topic is one line, whoever sets it and wherever it is read: no line break of any kind, no other control character, no space at either
// end. The store holds it to the same, so the server never has one a frame can't carry.
const noteTopic = prose(MAX_NOTE_TOPIC).refine((topic) => !CONTROL.test(topic) && !SEPARATOR.test(topic) && topic.trim() === topic);
const typedTopic = noteTopic;
const keptTopic = noteTopic;
// Who or what a note is about (rule 179): a name held to a topic's rule, at the store's own limit, and one of the store's kinds. The rest of
// the store's rule (a name that is nothing once compared, the person, a subject named twice) is the server's to answer, with the store's codes.
const noteSubject = z.strictObject({
  name: prose(MAX_SUBJECT_NAME).refine((name) => !CONTROL.test(name) && !SEPARATOR.test(name) && name.trim() === name),
  kind: z.enum(noteSubjectKinds),
});
// A note's subjects, the main one first: absent for none, never empty.
const noteAbout = z.array(noteSubject).min(1).max(MAX_NOTE_SUBJECTS);
// What a correction names: empty takes every subject away.
const changedAbout = z.array(noteSubject).max(MAX_NOTE_SUBJECTS);
// A page's id (rule 186): sixteen random bytes in base64url, made by the store, never from a name.
const PAGE_ID = /^[A-Za-z0-9_-]{22}$/;
const pageId = z.string().regex(PAGE_ID);
// A page's address (rule 186): its kind, one of a subject's, and a slug of lower-case ASCII letters and digits in groups joined by hyphens.
const PAGE_SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const pageAddress = z.string().refine((address) => {
  const [kind = "", slug = "", ...rest] = address.split("/");
  return rest.length === 0 && (noteSubjectKinds as readonly string[]).includes(kind) && slug.length <= MAX_PAGE_SLUG && PAGE_SLUG.test(slug);
}, "an address is kind/slug");
// A page's title: one line, as a subject's name is.
const pageTitle = prose(MAX_PAGE_TITLE).refine((title) => !CONTROL.test(title) && !SEPARATOR.test(title) && title.trim() === title);
// An article on the wire, either way (rules 186 and 191): well-formed text within the store's ceiling, empty for a page whose article was all
// cut away. Whether it is text, parses and holds its citations is the store's gate to say, with its own codes.
const article = z.string().refine((text) => text.isWellFormed() && utf8Length(text) <= MAX_ARTICLE_BYTES, "an article within its ceiling");
const pageVersion = z.int().min(1);
// How much a fact or page matters, and how sure the fact is (rules 380 and 385): whole numbers, as the wire carries no other.
const percent = z.int().min(0).max(MAX_PERCENT);
// What a page holds that a list and a `page` frame carry (rule 188): no word of its article, and its size in bytes for a device to tell.
const pageLineMembers = {
  page: pageId,
  address: pageAddress,
  title: pageTitle,
  version: pageVersion,
  by: z.enum(noteAuthors),
  at: time,
  size: z.int().min(0).max(MAX_ARTICLE_BYTES),
  // From `SOURCES_MINOR` on (rule 385): how much the page matters, 0 to 100, and `you` when the person set it; else derived on read.
  importance: percent.exactOptional(),
  importanceBy: z.literal("you").exactOptional(),
};
// A citation a refusal names (rule 191): a note by its id, or one of the person's messages by its seq.
const CITATION_REF = /^[nt][1-9][0-9]{0,14}$/;
// The person's setting for what their Sylo keeps (rules 155 and 156): two switches, and the topics left out, each as it is kept.
const keepingVersion = z.int().min(0);
const leaveOut = z
  .array(z.string())
  .max(MAX_LEFT_OUT)
  .refine((topics) => leaveOutProblem(topics) === undefined, "topics as rule 156 keeps them");
const keepingMembers = { remember: z.boolean(), say: z.boolean(), leaveOut };
// An imported line's source as the store keeps it: a fixed word, never anything the person wrote.
const NOTE_SOURCE = /^[a-z0-9_-]{1,32}$/;
// A source's id (rule 359): sixteen random bytes in base64url, made by the store, never from content. The shape of a page's.
const sourceId = z.string().regex(PAGE_ID);
// A quote and a typed fact's value: one line of the person's words as they wrote them, held to a topic's rule at their own limit.
// With no format character either (bidi controls and the like, which can make a line read other than it is), but the joiners that emoji and some scripts need.
const FORMAT = /(?![\u200C\u200D])\p{Cf}/u;
const oneLineOf = (max: number) => prose(max).refine((text) => !CONTROL.test(text) && !SEPARATOR.test(text) && !FORMAT.test(text) && text.trim() === text);
// A citation (rule 361): the source a fact rests on, and the exact words of it that the fact is grounded on, when it has them.
const sourceRef = z.strictObject({ source: sourceId, quote: oneLineOf(MAX_QUOTE).exactOptional() });
const sourceRefs = z
  .array(sourceRef)
  .min(1)
  .max(MAX_SOURCE_REFS)
  .refine((refs) => new Set(refs.map((ref) => ref.source)).size === refs.length, "a source once");
// A typed fact's key, from the template vocabulary, in snake case (rule 373).
const factKey = z
  .string()
  .min(1)
  .max(MAX_SOURCE_KEY)
  .regex(/^[a-z]+(?:_[a-z]+)*$/);
const factValue = oneLineOf(MAX_SOURCE_VALUE);
// Where a source takes the person (rule 359): a message, or a stretch of messages, of the main thread (no `thread`) or of a side thread.
const sourceAnchor = z.union([
  z.strictObject({ thread: id.exactOptional(), seq }),
  z.strictObject({ thread: id.exactOptional(), from: seq, to: seq }).refine((stretch) => stretch.from <= stretch.to, "a stretch runs forward"),
]);
// A kind of source (rule 359): a lower-case token, so a later minor's kind is never refused by this one.
const sourceKind = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/);
// A media type as `type/subtype`, lower case (rule 359).
const sourceMime = z
  .string()
  .max(MAX_SOURCE_MIME)
  .regex(/^[a-z][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/);
// How far the server's reading of an import has come, counts and a state only (rule 459): never a word of what it read.
const extractionCount = z.int().min(0).max(1_000_000);
/** Where a history import's reading is (change `history_import`): days replayed, then the per-subject tidy, then the pages, or paused for a reason. */
export const historyPhases = ["reading", "merging", "pages", "paused", "done"] as const;
/** Why a history import waits: no keys (rule 456), the model provider failing, or the week's Sparks used up until they renew. */
export const historyPauses = ["keys", "provider", "sparks"] as const;
export type HistoryPhase = (typeof historyPhases)[number];
export type HistoryPause = (typeof historyPauses)[number];
// A calendar day as `YYYY-MM-DD`, the person's local day of a message: counts and days only, never a word of the history (rule 465).
const historyDay = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u);
export const historyProgressSchema = z
  .strictObject({
    phase: z.enum(historyPhases),
    from: historyDay,
    to: historyDay,
    day: historyDay.exactOptional(),
    messages: z.int().min(0).max(4_000_000),
    read: z.int().min(0).max(4_000_000),
    // From capability `import_known` on: how many of the messages an earlier import had already read (they count in `read`), and when the earliest was brought in.
    known: z.int().min(0).max(4_000_000).exactOptional(),
    knownAt: time.exactOptional(),
    // From capability `import_forgotten` on: how many of the `known` messages rested on imports since forgotten (0 < knownGone <= known).
    knownGone: z.int().min(1).max(4_000_000).exactOptional(),
    pages: z.strictObject({ done: z.int().min(0).max(20_000), of: z.int().min(0).max(20_000) }).exactOptional(),
    paused: z.enum(historyPauses).exactOptional(),
  })
  .refine((history) => history.from <= history.to && (history.day === undefined || (history.from <= history.day && history.day <= history.to)), {
    message: "the days run forward and the day reached is among them",
  })
  .refine((history) => history.read <= history.messages && (history.pages === undefined || history.pages.done <= history.pages.of), {
    message: "no more read than there are messages, no more pages done than there are",
  })
  .refine((history) => (history.phase === "paused") === (history.paused !== undefined), { message: "a reason exactly when the reading is paused" })
  .refine((history) => (history.known ?? 0) <= history.read, { message: "no more known than read" })
  .refine((history) => (history.knownAt !== undefined) === (history.known ?? 0) > 0, {
    message: "when the known were brought in exactly when there are known",
  })
  .refine((history) => history.knownGone === undefined || history.knownGone <= (history.known ?? 0), { message: "no more known gone than known" });
export const extractionSchema = z
  .strictObject({
    state: z.enum(extractionStates),
    chunks: z.int().min(1).max(MAX_HISTORY_CHUNKS),
    done: z.int().min(0).max(MAX_HISTORY_CHUNKS),
    facts: z.int().min(0).max(MAX_HISTORY_FACTS),
    same: z.int().min(0).max(MAX_HISTORY_FACTS),
    leftOut: extractionCount,
    dropped: extractionCount,
    skipped: z.strictObject({ not_about_you: extractionCount, instruction: extractionCount, question: extractionCount, chatter: extractionCount }),
    cut: z.enum(extractionCuts).exactOptional(),
    // From capability `history_import` on, a deep import's own: the day it has reached, the pages it writes, why it waits (change `history_import`).
    history: historyProgressSchema.exactOptional(),
  })
  .refine((extraction) => extraction.done <= extraction.chunks && (extraction.state === "done") === (extraction.done === extraction.chunks), {
    message: "done never past the chunks, and all of them exactly when the reading is done",
  })
  .refine((extraction) => (extraction.state === "stopped") === (extraction.cut !== undefined), { message: "a cut exactly when the reading stopped" })
  // A paste's reading keeps the old limits; only a history reads by the day and keeps as many facts as a store holds.
  .refine(
    (extraction) =>
      extraction.history !== undefined ||
      (extraction.chunks <= MAX_EXTRACTION_CHUNKS && extraction.facts <= MAX_EXTRACTION_COUNT && extraction.same <= MAX_EXTRACTION_COUNT),
    { message: "a paste's reading within its chunks and facts" },
  )
  .refine((extraction) => extraction.history === undefined || (extraction.history.phase === "done") === (extraction.state === "done"), {
    message: "a history's reading is done exactly when its phase is",
  });
/**
 * What an import's status can be (change `import_status`): the server says it, once, and every screen draws it. Reading, waiting or stopped; forgetting; or how
 * it ended: brought facts, nothing new, everything in a forgotten import, nothing kept, all already there, nothing about the person, forgotten.
 */
export const importStatusPhases = [
  "reading",
  "paused",
  "stopped",
  "failed",
  "forgetting",
  "brought",
  "nothing_new",
  "in_forgotten",
  "none_kept",
  "already_there",
  "not_about_you",
  "forgotten",
] as const;
export type ImportStatusPhase = (typeof importStatusPhases)[number];
const statusCount = z.int().min(0).max(4_000_000);
// Fixed copy and numbers the server makes from the import's counts, the person's zone and the phase (change `import_status`); never a word the import held.
// `quiet` draws the title and `line` only (while forgetting and once forgotten); `later` is "Forgotten later" under Sylo's end message, forgotten alone.
export const importStatusSchema = z
  .strictObject({
    phase: z.enum(importStatusPhases),
    title: oneLineOf(80),
    line: oneLineOf(160).exactOptional(),
    detail: oneLineOf(320).exactOptional(),
    later: oneLineOf(40).exactOptional(),
    quiet: z.literal(true).exactOptional(),
    counts: z
      .strictObject({
        facts: statusCount,
        again: statusCount,
        pagesNew: statusCount,
        pagesUpdated: statusCount,
        messages: statusCount,
        read: statusCount,
        fresh: statusCount,
        known: statusCount,
        knownGone: statusCount,
      })
      .partial()
      .exactOptional(),
    reading: z.strictObject({ began: time, ended: time.exactOptional() }).exactOptional(),
    carryOn: z.literal(true).exactOptional(),
  })
  .refine((status) => status.later === undefined || status.phase === "forgotten", { message: "later only when forgotten" })
  .refine((status) => status.carryOn === undefined || status.phase === "stopped", { message: "carry on only when stopped" })
  .refine((status) => status.quiet === undefined || status.phase === "forgetting" || status.phase === "forgotten", {
    message: "quiet only while forgetting or once forgotten",
  })
  .refine((status) => status.quiet === undefined || status.counts === undefined, { message: "no counts when quiet" })
  .refine((status) => status.reading?.ended === undefined || status.reading.ended >= status.reading.began, { message: "a reading ends after it began" });
/** An import's status as the server says it (change `import_status`). */
export type ImportStatus = z.infer<typeof importStatusSchema>;
// A source as a list, a `source` frame and a `source_view` carry it (rule 359), and a body only in the part of a `source_view` (rule 462).
const sourceMembers = {
  source: sourceId,
  kind: sourceKind,
  at: time,
  version: z.int().min(1),
  state: z.enum(sourceStates),
  deletedAt: time.exactOptional(),
  anchor: sourceAnchor.exactOptional(),
  from: z.enum(sourceOrigins).exactOptional(),
  recognised: z.enum(sourceRecognitions).exactOptional(),
  mime: sourceMime.exactOptional(),
  title: oneLineOf(MAX_SOURCE_TITLE).exactOptional(),
  facts: z.int().min(0),
  // From `SOURCE_IMPORT_MINOR` on, an import's own: that it keeps its pasted words (rule 461), and how far reading them for facts has come (rule 459).
  hasBody: z.literal(true).exactOptional(),
  extraction: extractionSchema.exactOptional(),
  // With the capability `import_status`, an import's own: how it stands, as the server says it (change `import_status`).
  status: importStatusSchema.exactOptional(),
};
// Deleted or forgotten exactly with when; an import's origin, how it was recognised, its body, its extraction and its status belong to an import alone, and a body to a
// kept one; a forgotten source is an import's alone and holds no fact.
function sourceCoherent(source: {
  readonly kind: SourceKind;
  readonly state: SourceState;
  readonly deletedAt?: number;
  readonly facts?: number;
  readonly from?: unknown;
  readonly recognised?: unknown;
  readonly hasBody?: unknown;
  readonly extraction?: unknown;
  readonly status?: unknown;
}): boolean {
  return (
    (source.state !== "kept") === (source.deletedAt !== undefined) &&
    (source.kind === "import" ||
      (source.from === undefined &&
        source.recognised === undefined &&
        source.hasBody === undefined &&
        source.extraction === undefined &&
        source.status === undefined)) &&
    (source.state === "kept" || source.hasBody === undefined) &&
    (source.state !== "forgotten" || (source.kind === "import" && source.facts === 0))
  );
}
export const listedSourceSchema = z.strictObject(sourceMembers).refine(sourceCoherent, { message: "the members don't match the source's state or kind" });
/**
 * The most ops a `host_hello`, `host_ready` or `host_ops` lists (rule 77): the number is the client-protocol spec's `ops` row and its two vectors at the
 * limit and over it. A host whose table outgrows it is refused whole, so the real table is tested against this (`deviceHostOps` in the host's `ops.test.ts`).
 */
export const MAX_HOST_OPS = MAX_OPS;
const hostOps = z
  .array(valueToken(32))
  .max(MAX_OPS)
  .refine((ops) => new Set(ops).size === ops.length);
const argValue = z.union([
  prose(MAX_ARG_TEXT).refine((text) => !ARG_CONTROL.test(text)),
  z.int(),
  z.boolean(),
  z
    .array(prose(MAX_ARG_ITEM).refine((item) => !CONTROL.test(item)))
    .min(1)
    .max(MAX_ARG_ITEMS),
]);
// Flat on purpose: no nested object and no null, so host and server check the same shape (the client protocol, the host_call frame). The names
// are checked on the object as decoded, since a record skips a member named `__proto__` where it should refuse it.
// The one string that may pass `MAX_ARG_TEXT` is `data`, a part of an attachment in base64url, up to `MAX_WIDE_ARG_DATA` characters (device-host change `host-attach-wide`):
// it is bounded on its own and not counted in `MAX_ARGS_TEXT`, which still bounds every other string.
export const MAX_WIDE_ARG_DATA = 87_382;
const wideData = z
  .string()
  .min(1)
  .max(MAX_WIDE_ARG_DATA)
  .regex(/^[A-Za-z0-9_-]+$/);
const callArgs = z
  .custom<object>((args) => typeof args === "object" && args !== null && Object.keys(args).every((name) => name.length <= 32 && ARG_NAME.test(name)))
  .pipe(z.record(z.string(), z.union([argValue, wideData])))
  .refine((args) => Object.keys(args).length <= MAX_ARGS)
  .refine((args) => Object.entries(args).every(([name, value]) => typeof value !== "string" || name === "data" || [...value].length <= MAX_ARG_TEXT))
  .refine((args) => argsTextLength(args) <= MAX_ARGS_TEXT);
// What an entry of your Sylo's record holds: short names and codes the server chose, integers and flags (rule 170).
const EVENT_NAME = /^[a-z][a-z0-9_.]{0,47}$/;
const FIELD_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const DIAGNOSTICS_CODE = /^[A-Za-z0-9_.:-]+(?: [A-Za-z0-9_.:-]+)*$/;
const diagnosticsCode = z.string().max(MAX_DIAGNOSTICS_CODE).regex(DIAGNOSTICS_CODE);
const diagnosticsFieldValue = z.union([z.int(), z.boolean(), diagnosticsCode]);
// The names are checked on the object as decoded, as a call's arguments are: a record skips a member named `__proto__` where it should refuse it.
const entryFields = z
  .custom<object>((fields) => typeof fields === "object" && fields !== null && Object.keys(fields).every((name) => FIELD_NAME.test(name)))
  .pipe(z.record(z.string(), diagnosticsFieldValue))
  .refine((fields) => Object.keys(fields).length <= MAX_ENTRY_FIELDS);
/** One entry of your Sylo's record as `diagnostics` carries it (rule 166). */
export const diagnosticsEntrySchema = z.strictObject({ n: z.int().min(1), at: time, event: z.string().regex(EVENT_NAME), fields: entryFields });

/** Whether `name` names an event an entry may hold, so a server records only what the frame can carry. */
export function isDiagnosticsEvent(name: string): boolean {
  return EVENT_NAME.test(name);
}

/** Whether a field of an entry may be named `name` (rule 170). */
export function isDiagnosticsFieldName(name: string): boolean {
  return FIELD_NAME.test(name);
}

/** Whether a field of an entry may hold `value`: an integer, a flag or a code (rule 170). */
export function isDiagnosticsFieldValue(value: unknown): value is z.infer<typeof diagnosticsFieldValue> {
  return diagnosticsFieldValue.safeParse(value).success;
}

/** How many Unicode code points `texts` hold together. */
function codePoints(texts: readonly string[]): number {
  let length = 0;
  for (const text of texts) {
    for (const _ of text) {
      length += 1;
    }
  }
  return length;
}

/**
 * What a listed note spends of a page's `MAX_PAGE_TEXT` code points (rule 140): its words and its topic, from `NOTE_SUBJECTS_MINOR` on its
 * subjects' names too (rule 181), and from `SOURCES_MINOR` on each citation's quote plus `SOURCE_REF_COST`, and its key and value (rule 374),
 * whatever minor the page then goes to.
 */
export function noteTextLength(note: {
  readonly text: string;
  readonly topic?: string;
  readonly about?: readonly { readonly name: string }[];
  readonly sources?: readonly { readonly quote?: string }[];
  readonly key?: string;
  readonly value?: string;
}): number {
  const sources = note.sources ?? [];
  const words = [note.text, note.topic ?? "", ...(note.about ?? []).map((subject) => subject.name), note.key ?? "", note.value ?? ""];
  return codePoints([...words, ...sources.map((ref) => ref.quote ?? "")]) + sources.length * SOURCE_REF_COST;
}

function pageTextLength(notes: readonly Parameters<typeof noteTextLength>[0][]): number {
  return notes.reduce((length, note) => length + noteTextLength(note), 0);
}

function argsTextLength(args: Readonly<Record<string, z.infer<typeof argValue>>>): number {
  return Object.entries(args)
    .filter(([name]) => name !== "data")
    .flatMap(([, value]) => (typeof value === "string" || Array.isArray(value) ? value : []))
    .reduce((length, text) => length + [...text].length, 0);
}

// Client to server.

// The names of capabilities (`caps.ts`): any name of the right shape is taken, one the server does not know is ignored and never refused, and the list is bounded
// so a connection's attachment stays within what a hibernating socket may hold (rule 10).
const capNamesSchema = z
  .array(z.string().regex(CAP_NAME))
  .min(1)
  .max(MAX_HELLO_CAPS)
  .refine((names) => new Set(names).size === names.length, { message: "each name once" });

export const helloFrameSchema = z.strictObject({
  type: z.literal("hello"),
  minor: z.int().min(0),
  afterSeq: z.int().min(0),
  client: z.string().max(64).regex(CLIENT_NAME).exactOptional(),
  // From `STICKERS_MINOR` on, the time zone the device is in, by its IANA name, for the person's days (rule 246). Any text within the limit
  // is taken: one that isn't a zone the server knows is ignored, never refused, so a device's odd clock never costs it its connection.
  zone: z
    .string()
    .max(MAX_ZONE)
    .refine((zone) => zone.isWellFormed())
    .exactOptional(),
  // From `LOOK_MINOR` on, the language and region the device is set to, a BCP 47 tag such as `en-US`, so a forecast and a plan are told in the person's units
  // (rule 990). Taken in any hello; one that isn't a tag the server reads is ignored, never refused.
  locale: z.string().min(2).max(MAX_LOCALE).regex(LOCALE_TAG).exactOptional(),
  // From 1.126, a companion's web intent, in the inner hello of a home channel alone, which the computer checks before the channel opens
  // (rule 979). Taken in any hello and ignored everywhere else (rule 980), so the codec reads it whatever minor the hello names.
  grant: opaque(MAX_GRANT_TEXT).min(1).exactOptional(),
  // From `CAPS_MINOR` on, the capabilities this build has code for, by name (rule 10): taken in any hello, and the names the server does not know are ignored.
  caps: capNamesSchema.exactOptional(),
  // Capability `server_proof`: the connection's nonce, which its `welcome`'s and every `rekey`'s server proof name (rule 1168). Taken in any hello, as `grant`
  // is; a server reads it only beside the capability and where it has a server's identity.
  serverNonce: opaque(SERVER_NONCE_TEXT).length(SERVER_NONCE_TEXT).exactOptional(),
});
// The message a reply answers (rule 640): its id (a person's `clientMessageId` or your Sylo's `messageId`) and the part of its words quoted above
// the person's own, which the reply's text carries too (rule 261).
// With the capability `reply_selection`, `selected` is the words the person selected in it, when they replied to a part alone.
export const replyToSchema = z.strictObject({ messageId: id, quote: prose(MAX_REPLY_QUOTE), selected: prose(MAX_REPLY_QUOTE).exactOptional() });
/** The message a `send` answers, as the frame carries it. */
export type ReplyTo = Readonly<z.infer<typeof replyToSchema>>;
// The same as the server tells it back (rule 641): the id alone, as the quote lines of the words say the rest, so a page of messages stays within its frame.
export const toldReplyToSchema = z.strictObject({ messageId: id });
// A message's thread: where in the one conversation the person wrote it, absent for the main thread (the client protocol, rules 53 to 56).
// From `ATTACH_MINOR` on, the attachments it names (rule 548): the words may then be empty, but not when nothing is attached.
export const sendFrameSchema = z
  .strictObject({
    type: z.literal("send"),
    clientMessageId: id,
    text: wordsOrNone(MAX_TEXT),
    thread: id.exactOptional(),
    attachments: sendAttachmentsSchema.exactOptional(),
    // From `REPLY_MINOR` on, the message it answers (rule 640).
    replyTo: replyToSchema.exactOptional(),
    // From `TAPPED_MINOR` on, the message of your Sylo's whose quick reply it is a tap on, its words the reply's label (rule 1028).
    tapped: id.exactOptional(),
  })
  .refine((send) => send.text !== "" || send.attachments !== undefined, { path: ["text"], message: "words, or attachments" });
export const steerFrameSchema = z.strictObject({
  type: z.literal("steer"),
  clientMessageId: id,
  runId: id,
  text: prose(MAX_TEXT),
  thread: id.exactOptional(),
});
// With the capability `chat_turns`, `in` names the chat whose turn is stopped (`{}` is the main chat); with neither `in` nor `runId`, every chat's turn is.
export const stopFrameSchema = z
  .strictObject({ type: z.literal("stop"), runId: id.exactOptional(), in: z.strictObject({ thread: id.exactOptional() }).exactOptional() })
  .refine((stop) => stop.in === undefined || stop.runId === undefined, { path: ["in"], message: "a stop names a run or a chat" });
// Capability `task_card_ops`: the task card's Try again. It names the run that failed or was stopped and sends no message: the same work starts again as a new task
// (a `run_start`), or nothing changes when the run cannot be started again. Undo on a to-do is the `remove` op of a `todo_op`.
export const runRetryFrameSchema = z.strictObject({ type: z.literal("run_retry"), runId: id });
export const typingFrameSchema = z.strictObject({ type: z.literal("typing") });
export const cardAnswerFrameSchema = z.strictObject({ type: z.literal("card_answer"), clientMessageId: id, cardId: id, chosen: distinctIds });
export const sessionFrameSchema = z.strictObject({
  type: z.literal("session"),
  intent: opaque(MAX_OPAQUE),
  sealedKeys: opaque(MAX_OPAQUE),
  // Capability `requests`: what a sub-intent that names `peers` was signed for (rule 1170). Whether the intent names it is the server's to check.
  reason: z.enum(peersReasons).exactOptional(),
});
export const pingFrameSchema = z.strictObject({ type: z.literal("ping") });
// From `PERSON_NAME_MINOR` on, what the person would like to be called as well (rule 234): a name sets it, `null` takes it away, and absent
// leaves it as your Sylo holds it. Whether a connection's minor takes it is `receiveClientFrame`'s to say.
export const profileFrameSchema = z.strictObject({
  type: z.literal("profile"),
  name: syloName,
  character: id,
  personName: personName.nullable().exactOptional(),
  // From `VOICE_MINOR` on, the person's custom words, whole (rule 538): absent leaves them as your Sylo holds them, an empty list takes them all away.
  words: customWordsSchema.exactOptional(),
  // From `PERSONALITY_MINOR` on, your Sylo's personality (rule 615): a text sets it, `null` returns it to the default, and absent leaves it as held.
  personality: personality.nullable().exactOptional(),
});
// The Hub soul in use (rule 840): the entry, its body's hash and, as `before`, the personality text it replaced (absent when the person was on the default).
const soulSchema = z.strictObject({ ...soulBaseShape, before: personality.exactOptional() });
// What the person changed in their apps, saved skills and soul (rules 836 to 840). At least one member; `soul` and `soulOff` never together.
export const appsSetFrameSchema = z
  .strictObject({
    type: z.literal("apps_set"),
    apps: appsListSchema.exactOptional(),
    saved: savedSkillsSchema.exactOptional(),
    soul: soulSchema.exactOptional(),
    soulOff: z.literal(true).exactOptional(),
    // For each Hub tool app the change adds, the manifest hash the person was shown (rule 836): the server grants what that manifest asked for, never the
    // copy of the page it holds now.
    shown: shownSchema.exactOptional(),
  })
  .refine((set) => set.apps !== undefined || set.saved !== undefined || set.soul !== undefined || set.soulOff !== undefined, {
    message: "an apps_set changes something",
  })
  .refine((set) => set.soul === undefined || set.soulOff === undefined, { message: "a soul, or none" })
  .refine((set) => set.shown === undefined || Object.keys(set.shown).every((app) => set.apps?.some((entry) => entry.app === app) === true), {
    message: "a manifest shown for an app the change lists",
  });
// What the person changed in their preferences (rule 1000): each member given replaces the one kept. At least one member, whichever the version knows. The member
// `chromesOnly` is retired: a build that still has the switch may send it, on a connection of `PREFS_CHROMES_MINOR` or more, and it changes nothing.
export const prefsSetFrameSchema = z
  .strictObject({
    type: z.literal("prefs_set"),
    mepediaGraph: mepediaGraphSchema.exactOptional(),
    chromesOnly: z.boolean().exactOptional(),
    tasksAtOnce: tasksAtOnceSchema.exactOptional(),
    remoteJournal: z.boolean().exactOptional(),
    // With the capability `drive_folders`: the Drive's view, the same on every device.
    driveView: driveViewSchema.exactOptional(),
  })
  .refine((set) => Object.entries(set).some(([name, value]) => name !== "type" && value !== undefined), { message: "a prefs_set changes something" });
// Only a side thread is named, so the main thread can't be erased (the client protocol, rules 61 to 65).
export const eraseThreadFrameSchema = z.strictObject({ type: z.literal("erase_thread"), thread: id });
// One message of the person's or of your Sylo's, named by its seq, deleted for good (the client protocol, rules 643 to 648).
export const deleteMessageFrameSchema = z.strictObject({ type: z.literal("delete_message"), seq });
// The person's reaction on a message, named by its seq; without an emoji, taken back (the client protocol, rules 69 to 73). Always the
// person's: it has no `from`, so no client can set or take back your Sylo's (rule 124).
export const reactionFrameSchema = z.strictObject({ type: z.literal("reaction"), seq, emoji: reactionEmoji.exactOptional() });
// Any client may pause a host or unlink it; nothing resumes one but the person, on that device (the client protocol, rules 78 and 85).
export const pauseHostFrameSchema = z.strictObject({ type: z.literal("pause_host"), hostId: id });
export const forgetHostFrameSchema = z.strictObject({ type: z.literal("forget_host"), hostId: id });
// What changed about a side thread: each member present replaces the one kept, each left out stays (the client protocol, rules 89 to 93).
export const threadSetFrameSchema = z
  .strictObject({
    type: z.literal("thread_set"),
    thread: id,
    title: threadTitle.exactOptional(),
    pinned: z.boolean().exactOptional(),
    archived: z.boolean().exactOptional(),
  })
  .refine((set) => set.title !== undefined || set.pinned !== undefined || set.archived !== undefined, { message: "a thread_set changes something" });

// An approval a device signed for an approval card, or the person's no (the client protocol, rules 96 to 99). Neither is a message.
export const approveFrameSchema = z.strictObject({ type: z.literal("approve"), cardId: id, approval: opaque(MAX_APPROVAL_TEXT) });
export const declineFrameSchema = z.strictObject({ type: z.literal("decline"), cardId: id });
// The person's edit of an email while its approval card is open (rules 748 to 752): the whole message as they left it. Not an approval.
const reviseAddress = z.string().min(3).max(254);
export const reviseFrameSchema = z.strictObject({
  type: z.literal("revise"),
  cardId: id,
  to: z.array(reviseAddress).min(1).max(MAX_REVISE_ADDRESSES),
  cc: z.array(reviseAddress).max(MAX_REVISE_ADDRESSES),
  subject: z.string().max(MAX_REVISE_SUBJECT),
  text: z.string().max(MAX_REVISE_TEXT),
});
export const intentDeclineFrameSchema = z.strictObject({ type: z.literal("intent_decline"), requestId: id });
// A provider is named as the commands spec names a flag (the connectors spec, rule 1).
export const connectAccountFrameSchema = z.strictObject({
  type: z.literal("connect_account"),
  connectId: id,
  provider: z.string().max(32).regex(ARG_NAME),
  level: z.enum(permissionLevels),
  return: z.enum(accountReturns),
});
// A person stops a connection they started (rule 1042): the flow ends at the server, not only the wait for it.
export const connectCancelFrameSchema = z.strictObject({ type: z.literal("connect_cancel"), connectId: id });
export const disconnectAccountFrameSchema = z.strictObject({ type: z.literal("disconnect_account"), connectId: id, connection: id });
// A routine intent answering a routine card, or a renewal of a routine's root without one (the client protocol, rule 114). Neither is a message.
export const routineIntentFrameSchema = z.strictObject({
  type: z.literal("routine_intent"),
  intent: opaque(MAX_ROUTINE_INTENT_TEXT),
  cardId: id.exactOptional(),
});
export const routinePauseFrameSchema = z.strictObject({ type: z.literal("routine_pause"), routine: routineId, paused: z.boolean() });
// A device's answer to an open `task_key`: the task intent it signed with a presence key (the client protocol, rule 1023). Not a message.
export const taskIntentFrameSchema = z.strictObject({ type: z.literal("task_intent"), requestId: id, intent: opaque(MAX_ROUTINE_INTENT_TEXT) });
// A device turns the inbox watch on or off (rule 895). Not a message: the answer names its `opId`.
// From `WATCH_CADENCE_MINOR` on, `cadence` sets how often the brief goes (rule 936); the server refuses it from an older connection as `malformed`.
export const watchSetFrameSchema = z
  .strictObject({
    type: z.literal("watch_set"),
    opId: id,
    on: z.boolean(),
    cadence: z.enum(WATCH_CADENCES).exactOptional(),
    // From `WATCH_PLAN_MINOR` on, `plan` turns the morning plan on or off (rule 895) and nothing else: the check-in stays on, so `on` is true.
    plan: z.boolean().exactOptional(),
  })
  .refine((frame) => frame.plan === undefined || (frame.on && frame.cadence === undefined), {
    path: ["plan"],
    message: "a plan switch leaves the check-in on and sets no cadence",
  });
// A device asks your Sylo to write the person's Mepedia pages again (rule 969). Not a message: the answer names its `opId`.
export const pagesRebuildFrameSchema = z.strictObject({
  type: z.literal("pages_rebuild"),
  opId: id,
  // From `REBUILD_PROGRESS_MINOR` on (rule 969): only say how the rebuild stands, start nothing.
  check: z.literal(true).exactOptional(),
});
// A device keeps or drops a card of the nightly tidy (rule 1020). Not a message: the answer names its `opId`.
export const dreamAnswerFrameSchema = z.strictObject({ type: z.literal("dream_answer"), opId: id, proposal: valueToken(24), keep: z.boolean() });
// A device asks your Sylo to run a routine now (the client protocol, rule 132). Not a message: the answer names its `requestId`.
export const routineRunFrameSchema = z.strictObject({ type: z.literal("routine_run"), requestId: id, routine: routineId });
// A page of the person's notes: the newest, or those below `before`, which is an id of the store `store` marks (rules 138 and 140).
export const notesListFrameSchema = z
  .strictObject({ type: z.literal("notes_list"), requestId: id, before: noteId.exactOptional(), store: id.exactOptional() })
  .refine((list) => (list.before === undefined) === (list.store === undefined), { message: "store exactly with before" });
// The ops (rule 143): each carries an `opId`, and each that names a note the marker of the store the device holds it under (rule 138).
export const noteAddFrameSchema = z.strictObject({
  type: z.literal("note_add"),
  opId: id,
  text: noteText,
  topic: typedTopic.exactOptional(),
  // From `NOTE_SUBJECTS_MINOR` on (rule 179); whether a connection's minor takes it is `receiveClientFrame`'s to say.
  about: noteAbout.exactOptional(),
  // From `SOURCES_MINOR` on (rule 371): the person marks the new fact sensitive. Whether a connection's minor takes it is `receiveClientFrame`'s to say.
  sensitive: z.literal(true).exactOptional(),
});
export const noteEditFrameSchema = z
  .strictObject({
    type: z.literal("note_edit"),
    opId: id,
    store: id,
    note: noteId,
    version: noteVersion,
    text: noteText.exactOptional(),
    // Empty takes the topic away.
    topic: z.union([z.literal(""), typedTopic]).exactOptional(),
    // From `NOTE_SUBJECTS_MINOR` on (rule 179): replaces the subjects whole, and empty takes them all away.
    about: changedAbout.exactOptional(),
    // From `SOURCES_MINOR` on (rule 371): true marks the fact sensitive, false takes the mark away.
    sensitive: z.boolean().exactOptional(),
    // From `SOURCES_MINOR` on (rule 382): the person sets how much the fact matters, which no pass of your Sylo's changes after; `faded` archives
    // the fact out of lists and retrieval or brings it back.
    importance: percent.exactOptional(),
    faded: z.boolean().exactOptional(),
  })
  .refine(
    (edit) =>
      edit.text !== undefined ||
      edit.topic !== undefined ||
      edit.about !== undefined ||
      edit.sensitive !== undefined ||
      edit.importance !== undefined ||
      edit.faded !== undefined,
    { message: "a note_edit changes something" },
  );
export const notesRemoveFrameSchema = z
  .strictObject({
    type: z.literal("notes_remove"),
    opId: id,
    store: id,
    // Each with the version of the copy the person saw: an id alone could by now name a note that changed, or another note (rule 144).
    notes: z
      .array(z.strictObject({ note: noteId, version: noteVersion }))
      .min(1)
      .max(MAX_REMOVE_NOTES)
      .refine((notes) => new Set(notes.map((named) => named.note)).size === notes.length)
      .exactOptional(),
    batch: id.exactOptional(),
    through: noteId.exactOptional(),
  })
  .refine((remove) => [remove.notes, remove.batch, remove.through].filter((target) => target !== undefined).length === 1, {
    message: "notes, a batch or through: one of them",
  });
export const noteRestoreFrameSchema = z.strictObject({
  type: z.literal("note_restore"),
  opId: id,
  store: id,
  note: noteId,
  text: noteText,
  topic: typedTopic.exactOptional(),
  // From `NOTE_SUBJECTS_MINOR` on (rule 179): the subjects the device still holds, with the words.
  about: noteAbout.exactOptional(),
  // From `SOURCES_MINOR` on (rule 371): the mark the fact had, which only the device still holds.
  sensitive: z.literal(true).exactOptional(),
});
// The whole setting, and the version of the one the person changed (rule 158); from `TURN_NAMES_MINOR` on, the marker of the store that
// version was read under as well, which the server holds every set to (rule 176). Whether a connection's minor takes it is
// `receiveClientFrame`'s to say.
export const keepingSetFrameSchema = z.strictObject({
  type: z.literal("keeping_set"),
  opId: id,
  keeping: z.strictObject(keepingMembers),
  version: keepingVersion,
  store: id.exactOptional(),
});
export const notesImportFrameSchema = z
  .strictObject({
    type: z.literal("notes_import"),
    opId: id,
    batch: id,
    from: valueToken(32),
    lines: z
      .array(noteText)
      .min(1)
      .max(MAX_IMPORT_LINES)
      .refine((lines) => codePoints(lines) <= MAX_PAGE_TEXT, "the lines fit a frame"),
    // From `IMPORT_TASK_MINOR` on, both or neither: an import that is a task says how many lines it brings in, in all its ops (rule 297).
    task: z.literal(true).exactOptional(),
    total: z.int().min(1).max(MAX_IMPORT_TOTAL).exactOptional(),
  })
  .refine(
    (frame) =>
      (frame.task === undefined) === (frame.total === undefined) &&
      (frame.total === undefined || (frame.total >= frame.lines.length && frame.batch.length <= MAX_TASK_BATCH)),
    "an import task says its total, which holds its lines, and has a batch id that makes a run id",
  );
// Asks your Sylo to file the notes an import brought in that name no subject yet: one structured pass over that batch's lines, which says
// who or what each is about. From `LABELS_MINOR` on; the batch is the import's own id, of the store `store` marks (rule 138).
export const notesLabelFrameSchema = z.strictObject({ type: z.literal("notes_label"), opId: id, store: id, batch: id });
// A page of your Sylo's record: the newest, or the entries numbered below `before` (rule 167). Not a message: the answer names its `requestId`.
export const diagnosticsListFrameSchema = z.strictObject({ type: z.literal("diagnostics_list"), requestId: id, before: z.int().min(1).exactOptional() });
// A page of the person's Mepedia pages (rule 188): the most recently changed, or those after `before`, the last page a device was given.
export const pagesListFrameSchema = z.strictObject({
  type: z.literal("pages_list"),
  requestId: id,
  before: z.strictObject({ at: time, page: pageId }).exactOptional(),
});
// The messages around one `seq` of a thread, for a link to a message older than a device holds (rule 388). Not a message, and not an op: the
// answer names its `requestId`.
// From `MESSAGES_NEWEST_MINOR` on it may carry `newest: true` instead of `seq` (rule 1074): the newest `before` messages of the thread (the main
// thread without one), so `after` is 0 and `before` is 1 to `MAX_AROUND`.
export const messagesAroundFrameSchema = z
  .strictObject({
    type: z.literal("messages_around"),
    requestId: id,
    seq: seq.exactOptional(),
    newest: z.literal(true).exactOptional(),
    thread: id.exactOptional(),
    before: z.int().min(0).max(MAX_AROUND),
    after: z.int().min(0).max(MAX_AROUND),
  })
  .refine(
    (frame) => (frame.newest === true ? frame.seq === undefined && frame.after === 0 && frame.before >= 1 : frame.seq !== undefined),
    "exactly one of `seq` and `newest: true`; with `newest`, an `after` of 0 and a `before` of 1 to 20",
  );
// A search of the conversation (rule 509): a query of 1 to 200 code points, well formed and not white space alone, and where an earlier page
// stopped. Not a message, and not an op: the answer names its `requestId`.
export const messagesSearchFrameSchema = z.strictObject({
  type: z.literal("messages_search"),
  requestId: id,
  query: z
    .string()
    .min(1)
    .max(2 * MAX_SEARCH_QUERY)
    .refine((query) => query.isWellFormed() && codePoints([query]) <= MAX_SEARCH_QUERY, "1 to 200 code points, well formed")
    .refine((query) => !ALL_WHITE_SPACE.test(query), "a query that is not white space alone"),
  before: seq.exactOptional(),
});
// One part of a take, spoken by the person (rules 522 to 527): the same members on every part, so any part of it can be sent again alone.
export const voiceFrameSchema = z
  .strictObject({
    type: z.literal("voice"),
    clientMessageId: id,
    part: z.int().min(1).max(MAX_VOICE_PARTS),
    parts: z.int().min(1).max(MAX_VOICE_PARTS),
    format: z.enum(voiceFormats),
    ms: z.int().min(1).max(MAX_VOICE_MS),
    level: z.int().min(0).max(100).exactOptional(),
    data: z.string().min(1).max(MAX_VOICE_DATA).regex(BASE64URL),
    thread: id.exactOptional(),
    // From `TRANSCRIBE_MINOR` on (rule 789): write the take down and send the words back, as no message. The same on every part.
    draft: z.literal(true).exactOptional(),
  })
  .refine((frame) => frame.part <= frame.parts, { path: ["part"], message: "a part of the take" });
// A device asks for the clip of a voice message to play it (rule 532).
export const voiceGetFrameSchema = z.strictObject({ type: z.literal("voice_get"), requestId: id, clip: id });
// One page, whole, by its id or its address (rule 189).
export const pageGetFrameSchema = z
  .strictObject({ type: z.literal("page_get"), requestId: id, page: pageId.exactOptional(), address: pageAddress.exactOptional() })
  .refine((get) => (get.page === undefined) !== (get.address === undefined), { message: "a page or an address: one of them" });
// The person's own article for a page, whole, from the version they drew it at (rule 191): a page by its id, at a version it has; or a
// subject's page, or theirs, not made yet, at 0. Each names the marker of the store the device read the page under (rule 138).
export const pageEditFrameSchema = z
  .strictObject({
    type: z.literal("page_edit"),
    opId: id,
    store: id,
    version: z.int().min(0),
    article,
    page: pageId.exactOptional(),
    subject: noteSubject.exactOptional(),
    you: z.literal(true).exactOptional(),
  })
  .refine(
    (edit) => [edit.page, edit.subject, edit.you].filter((target) => target !== undefined).length === 1 && (edit.page === undefined) === (edit.version === 0),
    { message: "a page at its version, or a page to make at 0" },
  );
// The person removes a page's article, at the version they saw (rule 192). The notes it cites stay.
export const pageRemoveFrameSchema = z.strictObject({ type: z.literal("page_remove"), opId: id, store: id, page: pageId, version: pageVersion });
// The person sets how much a page matters, at the version they saw (rule 386): from then on it is theirs, and no pass of your Sylo's changes it.
export const pageImportanceFrameSchema = z.strictObject({
  type: z.literal("page_importance"),
  opId: id,
  store: id,
  page: pageId,
  version: pageVersion,
  importance: percent,
});
// A page of the person's sources (rule 364): the most recent, or those after `before`, the last source a device was given, of the kind asked
// for when one is. `before` is an id of the store `store` marks, as a note's is (rule 140).
export const sourcesListFrameSchema = z
  .strictObject({
    type: z.literal("sources_list"),
    requestId: id,
    before: z.strictObject({ at: time, source: sourceId }).exactOptional(),
    kind: sourceKind.exactOptional(),
    store: id.exactOptional(),
  })
  .refine((list) => (list.before === undefined) === (list.store === undefined), { message: "store exactly with before" });
// One source, by its id (rule 365), of the store the device read it under.
// From `SOURCE_IMPORT_MINOR` on, `part` asks for that part of an import's pasted words as well (rule 462).
const importPartNumber = z.int().min(1).max(MAX_IMPORT_PARTS);
// A part of a history import (change `history_import`): up to `MAX_HISTORY_PARTS`; a paste's parts stay within `importPartNumber`.
const historyPartNumber = z.int().min(1).max(MAX_HISTORY_PARTS);
export const sourceGetFrameSchema = z.strictObject({
  type: z.literal("source_get"),
  requestId: id,
  source: sourceId,
  store: id,
  part: importPartNumber.exactOptional(),
});
// The person forgets everything that rests on a source (rule 367): an op as rule 143 says, answered by a `note_result`.
// `facts` is the count the person saw on the source: past a difference the server refuses with `changed`, as a bulk delete needs the person's word.
export const sourceForgetFrameSchema = z.strictObject({
  type: z.literal("source_forget"),
  opId: id,
  store: id,
  source: sourceId,
  facts: z.int().min(0).max(MAX_FORGET_FACTS),
});
// A device brings in a paste as a source, one part of it (rule 448): an op as rule 143 says, answered by a `source_import_result`. The app classifies the
// paste (`from`, `recognised`); the server checks the shape and the size and classifies nothing. The parts of one import share `import`, `from`,
// `recognised`, `total` and `parts`; their words add up to `total` code points, which the server counts when the last part comes, so the schema holds only
// what one part shows: every part has words, and none is more than the whole or than the parts could hold.
export const sourceImportFrameSchema = z
  .strictObject({
    type: z.literal("source_import"),
    opId: id,
    import: id,
    from: z.enum(sourceOrigins),
    recognised: z.enum(sourceRecognitions),
    total: z.int().min(1).max(MAX_HISTORY_BYTES),
    part: historyPartNumber,
    parts: historyPartNumber,
    text: prose(MAX_IMPORT_PART),
    store: id.exactOptional(),
    // A deep import's body (change `history_import`, a connection that said `history_import` only): up to `MAX_HISTORY_BYTES` in up to `MAX_HISTORY_PARTS` parts.
    history: z.literal(true).exactOptional(),
  })
  .refine((frame) => frame.part <= frame.parts && frame.parts <= frame.total && frame.total <= frame.parts * MAX_IMPORT_PART, {
    message: "a part of the parts, each with words, and the whole no more than the parts hold",
  })
  .refine((frame) => [...frame.text].length <= frame.total, { message: "a part no longer than the whole" })
  // Without `history` the paste's limits stand exactly (rule 448): 80 parts and 1 MiB.
  .refine((frame) => frame.history === true || (frame.parts <= MAX_IMPORT_PARTS && frame.total <= MAX_IMPORT_BYTES), {
    message: "a paste in at most 80 parts and 1 MiB",
  });
// The person deletes the pasted words of an import (rule 463): an op as rule 143 says, answered by a `note_result`.
export const sourceDeleteFrameSchema = z.strictObject({ type: z.literal("source_delete"), opId: id, store: id, source: sourceId });
// The person carries a history import on after it stopped for want of its allowance (change `history_import`): an op as rule 143 says, answered by a
// `note_result`, from a connection that said `history_import`.
export const sourceResumeFrameSchema = z.strictObject({ type: z.literal("source_resume"), opId: id, store: id, source: sourceId });
// A device asks your Sylo to write the conversation's first message (rule 213): an id for the answer, and nothing else.
export const greetFrameSchema = z.strictObject({ type: z.literal("greet"), opId: id });
// A ulid, as a post's id is (rule 326).
const feedPostId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
// The feed a page at a time (rule 328): the newest posts, or those after `before`, the last post a device was given.
export const feedListFrameSchema = z.strictObject({
  type: z.literal("feed_list"),
  requestId: id,
  before: z.strictObject({ at: time, post: feedPostId }).exactOptional(),
});
// The app asks for an update (rule 331).
export const feedRefreshFrameSchema = z.strictObject({ type: z.literal("feed_refresh"), opId: id, trigger: z.enum(feedTriggers) });
// The person changes what their feed covers (rule 331): their words, at most 2000 code points, not empty once trimmed.
export const feedBriefSetFrameSchema = z.strictObject({
  type: z.literal("feed_brief_set"),
  opId: id,
  text: z
    .string()
    .refine(
      (text) => text.isWellFormed() && [...text.trim()].length <= FEED_BRIEF_MAX && /[^\s\p{Cf}]/u.test(text),
      "words within the brief's limit, with a visible character in them",
    ),
});
// The person deletes a post, or puts it back (rule 332).
export const feedDeleteFrameSchema = z.strictObject({ type: z.literal("feed_delete"), opId: id, post: feedPostId });
export const feedRestoreFrameSchema = z.strictObject({ type: z.literal("feed_restore"), opId: id, post: feedPostId });
// The person moves a post in the order (rule 482).
export const feedMoveFrameSchema = z.strictObject({ type: z.literal("feed_move"), opId: id, post: feedPostId, how: z.enum(feedMoves) });
/** A thumbs up or down on a post, or neither again (rule 964): `down` deletes the post as `feed_delete` does. */
export const feedRatings = ["up", "down", "none"] as const;
export const feedRateFrameSchema = z.strictObject({ type: z.literal("feed_rate"), opId: id, post: feedPostId, rating: z.enum(feedRatings) });
// A device asks for the bytes of pictures its posts name (rule 484): at most eight, none twice.
export const feedMediaGetFrameSchema = z.strictObject({
  type: z.literal("feed_media_get"),
  ids: z
    .array(feedPostId)
    .min(1)
    .max(MAX_FEED_MEDIA_IDS)
    .refine((ids) => new Set(ids).size === ids.length, "none twice"),
});
// A device brings in one attachment, one part of it (rule 549): the parts in order, one at a time, each answered by an `attach_result` before the next is
// sent. The parts of one attachment share `attach`, `total`, `parts`, `name` and `mime`; the schema holds what one part shows.
export const attachPutFrameSchema = z
  .strictObject({
    type: z.literal("attach_put"),
    opId: id,
    attach: attachId,
    total: z.int().min(1).max(ATTACH_LIMITS.perFileBytes),
    part: z.int().min(1),
    parts: z.int().min(1),
    name: attachName,
    mime: attachMime,
    data: attachData,
  })
  .refine(attachCutHolds, { message: "the parts are the whole in parts of 65536 bytes" });
// A device asks for the bytes of attachments its messages name (rule 556): at most eight, none twice, one view of them.
export const attachGetFrameSchema = z.strictObject({
  type: z.literal("attach_get"),
  ids: z
    .array(attachId)
    .min(1)
    .max(MAX_ATTACH_IDS)
    .refine((ids) => new Set(ids).size === ids.length, "none twice"),
  view: z.enum(attachViews),
});
// The person's ideas, whole (rules 493 to 503): asking for them also tells the server that the person is looking, which is when a round may begin.
export const ideasListFrameSchema = z.strictObject({ type: z.literal("ideas_list"), requestId: id });
// The person takes an idea up in the conversation, turns it down, or takes either back (rules 493 to 503): an op as the feed's are.
export const ideaStateFrameSchema = z.strictObject({ type: z.literal("idea_state"), opId: id, idea: ideaId, state: z.enum(ideaStateOps) });
// A thumb up or down on an idea, or taking it back (rules 493 to 503).
export const ideaRateFrameSchema = z.strictObject({ type: z.literal("idea_rate"), opId: id, idea: ideaId, rating: z.enum(ideaRateOps) });
// Skipping a step of the guided start (rule 290), from any device or a browser's companion.
export const onboardingAnswerFrameSchema = z.strictObject({
  type: z.literal("onboarding_answer"),
  opId: id,
  step: z.enum(onboardingSteps),
  answer: z.literal("skip"),
});

// A device sets the person's autonomy level from the version it changed, under the store's marker (rule 225).
export const autonomySetFrameSchema = z.strictObject({
  type: z.literal("autonomy_set"),
  opId: id,
  level: z.enum(autonomyLevels),
  version: z.int().min(0),
  store: id,
});
// The person's yes or no to a confirm card (rule 229): a plain answer, never a signature.
export const confirmAnswerFrameSchema = z.strictObject({ type: z.literal("confirm_answer"), cardId: id, yes: z.boolean() });
// A device saw stickers celebrated, and with `introduced` that the person met the book (rule 243): only the ids, never a word of them.
export const stickersSeenFrameSchema = z.strictObject({
  type: z.literal("stickers_seen"),
  opId: id,
  ids: z.array(stickerId).min(1).max(MAX_STICKERS_SEEN).refine(distinct, "no id twice"),
  introduced: z.literal(true).exactOptional(),
});
// A device claims a sticker only it can witness (rule 244). Whether the id is one a device may claim is the server's to say.
export const stickerClaimFrameSchema = z.strictObject({ type: z.literal("sticker_claim"), opId: id, id: stickerId });
// A browser opens its companion connection with the grant a device signed for it and a proof its session key signed for this connection
// (rule 251). Both are the crypto objects spec's; this protocol carries them and never reads them.
export const companionFrameSchema = z.strictObject({ type: z.literal("companion"), grant: opaque(MAX_GRANT_TEXT), proof: opaque(MAX_PROOF_TEXT) });
// Watching a browser task (rules 337 to 346): asking for a view of one, taking or handing back the browser, and leaving.
// `shape` (from `VIEW_WHY_MINOR`, rule 338) is the shape of the picture the device draws, in points, so a view of a task in the person's own Chrome is laid out in it
// before its first picture. Whole numbers, each side `VIEW_SHAPE_MIN` to `VIEW_SHAPE_MAX`.
const viewSide = z.number().int().min(VIEW_SHAPE_MIN).max(VIEW_SHAPE_MAX);
export const viewShapeSchema = z.strictObject({ width: viewSide, height: viewSide });
// `screen` (capability `screen_holds`): the opener's own screen id, 22 base64url characters, random and content-free. It is words only: it names the holder to the person's other screens and grants nothing.
export const screenId = z.string().regex(/^[A-Za-z0-9_-]{22}$/u);
export const viewOpenFrameSchema = z.strictObject({
  type: z.literal("view_open"),
  requestId: id,
  runId: id,
  shape: viewShapeSchema.exactOptional(),
  screen: screenId.exactOptional(),
});
export const viewControlFrameSchema = z.strictObject({ type: z.literal("view_control"), view: id, take: z.boolean() });
export const viewCloseFrameSchema = z.strictObject({ type: z.literal("view_close"), view: id });
// Signing in from a device (rules 591 to 600): a full device's seal for a sign-in request, or the person closing it without choosing.
export const signinAnswerFrameSchema = z.strictObject({ type: z.literal("signin_answer"), requestId: id, sealed: opaque(MAX_FILL_SEAL_TEXT) });
export const signinDeclineFrameSchema = z.strictObject({ type: z.literal("signin_decline"), requestId: id });
// From 1.64 (rule 739): a full device asks the server to look for a code's request's code in the person's mail.
export const signinMailFrameSchema = z.strictObject({ type: z.literal("signin_mail"), requestId: id });
// From 1.190 (rule 739): a full device says it judged an open request that offers mail against the person's never-fill sites, read from their vault, and the site is not one.
// It is the only word that lets your Sylo look in the person's mail by itself: silence, a device that could not read its list, or none connected, is no look.
export const signinClearFrameSchema = z.strictObject({ type: z.literal("signin_clear"), requestId: id });
// Capability `signin_hold`. A device's word for an open request is `answering` or `needs_you`; the edge tells the run's screens those and `waiting`, a device that
// speaks the capability connected and silent.
export const signinHoldStates = ["answering", "needs_you"] as const;
export const signinHoldSchema = z
  .strictObject({ state: z.enum([...signinHoldStates, "waiting"]), why: z.enum(BY_ITSELF_WHYS).exactOptional() })
  .refine((hold) => (hold.state === "needs_you") === (hold.why !== undefined), { message: "a reason with needs_you, and only then" });
// Capability `signin_hold`: a full device says, once for an open request, whether it is answering it by itself or the person has to, and why (a word of
// `BY_ITSELF_WHYS`, never a site, a login or a username). `answering` carries no `why`; `needs_you` always does.
export const signinHoldFrameSchema = z
  .strictObject({ type: z.literal("signin_hold"), requestId: id, state: z.enum(signinHoldStates), why: z.enum(BY_ITSELF_WHYS).exactOptional() })
  .refine((hold) => (hold.state === "needs_you") === (hold.why !== undefined), { message: "a reason with needs_you, and only then" });
// The vault connection (rules 1077 and 1078): the proof of the web device's background key for this connection, the unlock statement with its resume proof
// (crypto objects spec, rules 295 and 296), and the lock. Opaque to the protocol; the crypto core reads them.
export const MAX_VAULT_STATEMENT_TEXT = 5462;
export const MAX_VAULT_RESUME_TEXT = 1366;
export const vaultProofFrameSchema = z.strictObject({ type: z.literal("vault_proof"), proof: opaque(MAX_PROOF_TEXT) });
export const vaultUnlockFrameSchema = z.strictObject({
  type: z.literal("vault_unlock"),
  statement: opaque(MAX_VAULT_STATEMENT_TEXT),
  resume: opaque(MAX_VAULT_RESUME_TEXT),
});
export const vaultLockFrameSchema = z.strictObject({ type: z.literal("vault_lock") });
// Paying from the card store (rules 655 to 664). A header is a name and a value of visible ASCII (the crypto objects spec, rule 158).
const payHeaders = z.array(z.tuple([z.string().regex(PAY_HEADER_NAME), z.string().max(MAX_PAY_HEADER_VALUE).regex(PAY_HEADER_VALUE)])).max(MAX_PAY_HEADERS);
const payBody = z.string().min(1).max(MAX_PAY_BODY_TEXT).regex(BASE64URL);
export const payApproveFrameSchema = z.strictObject({
  type: z.literal("pay_approve"),
  requestId: id,
  action: z.string().min(1).max(MAX_PAY_ACTION_TEXT).regex(BASE64URL),
  approval: z.string().min(1).max(MAX_PAY_APPROVAL_TEXT).regex(BASE64URL),
});
export const payDeclineFrameSchema = z.strictObject({ type: z.literal("pay_decline"), requestId: id });
export const payAnswerFrameSchema = z.strictObject({
  type: z.literal("pay_answer"),
  requestId: id,
  status: z.int().min(100).max(599),
  headers: payHeaders,
  body: payBody.exactOptional(),
});
// The device's core refused the held request before sending anything, or the card may have gone: sending failed, or the core refused the
// answer (rule 660). `outcome_unknown` goes with `sent` alone; a code of an answer refused may go without it, as a device of 1.64 or less sent none.
export const payFailedFrameSchema = z
  .strictObject({ type: z.literal("pay_failed"), requestId: id, code: valueToken(48), sent: z.boolean() })
  .refine((failed) => (failed.code === "outcome_unknown" ? failed.sent : !failed.sent || PAY_SENT_CODES.has(failed.code)), {
    message: "sent only with a code of a card that may have gone, and always with outcome_unknown",
  });
export const payStopSetFrameSchema = z.strictObject({ type: z.literal("pay_stop_set"), on: z.boolean() });

// The title of a to-do or the person's own name for it (rules 348 and 611): prose, no control character, trimmed, and not empty.
const todoName = prose(MAX_TODO_TITLE).refine((title) => !CONTROL.test(title) && title.trim() === title);
// The person's own name for one (rule 611) is a title's rule and more: something to see in it, and no bidi override that makes it read other than it is.
const OWN_NAME_BIDI = /[\u202A-\u202E\u2066-\u2069]/u;
const OWN_NAME_SEEN = /[^\p{White_Space}\p{Cf}]/u;
// A card's title is shown beside the device's own words, so it also carries no line or paragraph break, no direction mark and no tag character.
// (The interlinear annotation marks are left out too: some renderers draw what they enclose in another place.)
const TITLE_UNSAFE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\u2028\u2029\uFFF9-\uFFFB\u{E0000}-\u{E007F}]/u;
// Something to see: a letter, number, mark of punctuation or symbol, and not one of the blank fillers that draw nothing (Hangul and Braille blanks).
const TITLE_SEEN = /(?![\u115F\u1160\u17B4\u17B5\u2800\u3164\uFFA0])[\p{L}\p{N}\p{P}\p{S}]/u;
const todoOwnName = todoName.refine((name) => OWN_NAME_SEEN.test(name) && !OWN_NAME_BIDI.test(name));
/** A routine card's title (rule 873): a routine's title with something to see in it and no bidi override that makes it read other than it is. */
export const routineCardTitleSchema = routineTitle.refine((title) => TITLE_SEEN.test(title) && !TITLE_UNSAFE.test(title));
// A device changes a routine itself (rule 992): its new words, when it changed them, and the intent it signed for the schedule it now has. Not a message: the answer names its `opId`.
export const routineSetFrameSchema = z
  .strictObject({
    type: z.literal("routine_set"),
    opId: id,
    routine: routineId,
    // The root the device's page started from (a listed routine's `root`): your Sylo refuses the change as `stale` when the routine has another root by now.
    replaces: opaqueId,
    title: routineCardTitleSchema.exactOptional(),
    instructions: routineInstructions.exactOptional(),
    // Only when the schedule changed: the words are the person's own and need no signature.
    intent: opaque(MAX_ROUTINE_INTENT_TEXT).exactOptional(),
  })
  .refine((frame) => frame.title !== undefined || frame.instructions !== undefined || frame.intent !== undefined, { message: "something to change" });

// Where the person is, in their own words or as the network guessed it (rule 994): a place as a name, as the edge's `cleanPlace` takes it.
export const MAX_PLACE = 80;
const placeText = z
  .string()
  .min(1)
  .max(MAX_PLACE)
  .regex(/^[\p{L}\p{M}\p{N} .,'’()-]+$/u)
  .refine((place) => place.trim() === place && place.normalize("NFC") === place, "trimmed, in NFC");
// A device says where the person is, or takes it back: `text` absent returns to the network's guess (rule 994).
export const placeSetFrameSchema = z.strictObject({ type: z.literal("place_set"), text: placeText.exactOptional() });
// Capability `reply_language`: the language the person set the app to, as a BCP 47 tag such as `ko` or `es-419`, sent after each `welcome` and whenever it changes.
export const languageSetFrameSchema = z.strictObject({ type: z.literal("language_set"), tag: z.string().min(2).max(MAX_LOCALE).regex(LOCALE_TAG) });
export const routinePlaceSchema = z.strictObject({ text: placeText, by: z.enum(["network", "you"]) });

// A device ticks a to-do, puts the To Do section in a new order, or renames a to-do (rules 352, 351 and 612). `set` names the item, whether it is
// done, and how the person moved it; `order` the whole top-level order; `rename` the item and the person's own name for it, none to take it back.
// All one frame so a client has one op, as a sticker's two ops have.
export const todoOpFrameSchema = z
  .strictObject({
    type: z.literal("todo_op"),
    opId: id,
    op: z.enum(todoOps),
    id: z.string().regex(TODO_ID).exactOptional(),
    done: z.boolean().exactOptional(),
    via: z.enum(todoVias).exactOptional(),
    keys: z.array(z.string().regex(TODO_ORDER_KEY)).max(MAX_TODO_ORDER).refine(distinct, "no key twice").exactOptional(),
    name: todoOwnName.exactOptional(),
  })
  .refine(
    (frame) => {
      if (frame.op === "set") {
        return frame.id !== undefined && frame.done !== undefined && frame.via !== undefined && frame.keys === undefined && frame.name === undefined;
      }
      if (frame.op === "rename") {
        return frame.id !== undefined && frame.done === undefined && frame.via === undefined && frame.keys === undefined;
      }
      if (frame.op === "remove") {
        return frame.id !== undefined && frame.done === undefined && frame.via === undefined && frame.keys === undefined && frame.name === undefined;
      }
      return frame.keys !== undefined && frame.id === undefined && frame.done === undefined && frame.via === undefined && frame.name === undefined;
    },
    { message: "a set with its item, state and way, a rename with its item and perhaps a name, a remove with its item, or an order with its keys" },
  );
// A device asks for a page of the journal's days, newest first, from the day after `before`, or from today (rule 320). The answer is one
// `journal_page` or a `journal_result` that refuses it.
const journalDay = z.string().refine(isJournalDay, "a calendar day");
export const journalListFrameSchema = z.strictObject({ type: z.literal("journal_list"), opId: id, before: journalDay.exactOptional() });
// A device asks for one day's entries, newest first, from the entry after the one numbered `before` (rule 321).
export const journalDayFrameSchema = z.strictObject({ type: z.literal("journal_day"), opId: id, day: journalDay, before: seq.exactOptional() });
// A device asks for what a run did, from its sealed record (rule 322).
// From `STEP_HISTORY_MINOR` on it may name a step (`before`): the answer holds the steps just older than it (rule 849).
export const runDetailGetFrameSchema = z.strictObject({ type: z.literal("run_detail_get"), opId: id, runId: id, before: id.exactOptional() });
// A device asks for the browser tasks that ended most recently, from their sealed records (rule 637). The answer is one `browser_tasks` or a
// `journal_result` that refuses it.
export const browserTasksGetFrameSchema = z.strictObject({ type: z.literal("browser_tasks_get"), opId: id });
// A device asks for the person's own activity log, newest first, a page at a time (rule 682). The answer is one `activity_page` or a `journal_result`
// that refuses it.
export const activityListFrameSchema = z.strictObject({
  type: z.literal("activity_list"),
  opId: id,
  // The number of the oldest event the device already has: the page holds the events before it.
  before: z.int().min(1).exactOptional(),
  limit: z.int().min(1).max(MAX_ACTIVITY_PAGE).exactOptional(),
});
// A full device's event for the audit trail (rule 654): what the person did to their vault there, metadata only. Never answered.
export const auditEventFrameSchema = z.strictObject({ type: z.literal("audit_event"), event: auditEventSchema });

// Server to client.

// From minor 10 on, the highest minor the server speaks as well, so a client can tell it is older than its Sylo (rule 10). From minor 20, a
// companion's first `welcome` carries the challenge its proof signs and, before the proof, nothing of the transcript: no `latestSeq`, which
// the `welcome` sent once the proof verifies carries (rules 250 and 251).
export const welcomeFrameSchema = z
  .strictObject({
    type: z.literal("welcome"),
    minor: z.int().min(0),
    latestSeq: z.int().min(0).exactOptional(),
    activationKey: opaque(MAX_KEY).exactOptional(),
    serverMinor: z.int().min(0).exactOptional(),
    challenge: opaqueId.exactOptional(),
    // From `HOME_MINOR` on, a relay's: the home device, its state and its newest ticket, never with an activation key (rule 947).
    home: welcomeHomeSchema.exactOptional(),
    // From `CAPS_MINOR` on, exactly when the `hello` carried `caps`: the ones the server settled, sorted, possibly none (rule 10).
    caps: z.array(z.string().regex(CAP_NAME)).max(MAX_HELLO_CAPS).exactOptional(),
    // Capability `server_proof`: a server proof for the connection's nonce, naming `activationKey` (rule 1168).
    serverProof: opaque(SERVER_PROOF_CHARS).min(1).exactOptional(),
  })
  // A host's `hello` is below `CAPS_MINOR` and may still name capabilities; its `welcome` names them back only when it said `host_readiness` or `remote_grant`, which an older host never does.
  .refine(
    (welcome) =>
      welcome.caps === undefined || welcome.minor >= CAPS_MINOR || welcome.caps.some((cap) => (HOST_WELCOME_CAPS as readonly string[]).includes(cap)),
    {
      path: ["caps"],
      message: "capabilities only from the minor that added them",
    },
  )
  .refine((welcome) => welcome.minor >= DIAGNOSTICS_MINOR === (welcome.serverMinor !== undefined) && (welcome.serverMinor ?? welcome.minor) >= welcome.minor, {
    path: ["serverMinor"],
    message: "the server's highest minor exactly from minor 10, and never below the connection's",
  })
  .refine((welcome) => welcome.challenge === undefined || welcome.minor >= COMPANION_MINOR, {
    path: ["challenge"],
    message: "a challenge only on a connection of minor 20 or more",
  })
  .refine((welcome) => (welcome.latestSeq === undefined) === (welcome.challenge !== undefined || welcome.home !== undefined), {
    path: ["latestSeq"],
    message: "the transcript's position exactly where no challenge and no home is",
  })
  .refine((welcome) => welcome.home === undefined || (welcome.minor >= HOME_MINOR && welcome.activationKey === undefined && welcome.challenge === undefined), {
    path: ["home"],
    message: "a relay's home only from minor 111, never with an activation key or a challenge",
  })
  .refine((welcome) => welcome.serverProof === undefined || (welcome.activationKey !== undefined && welcome.caps?.includes("server_proof") === true), {
    path: ["serverProof"],
    message: "a server proof only beside the activation key it names, on a connection that speaks server_proof",
  });
export const ackFrameSchema = z.strictObject({ type: z.literal("ack"), clientMessageId: id, seq, at: time });
export const messageFrameSchema = z.discriminatedUnion("from", [
  z
    .strictObject({
      type: z.literal("message"),
      seq,
      at: time,
      from: z.literal("person"),
      text: wordsOrNone(MAX_TEXT),
      clientMessageId: id,
      runId: id.exactOptional(),
      cardId: id.exactOptional(),
      thread: id.exactOptional(),
      // From `SOURCE_IMPORT_MINOR` on, the server's own message about a paste, and the import source it made (rule 453): both or neither.
      kind: z.enum(messageKinds).exactOptional(),
      source: sourceId.exactOptional(),
      // From `ATTACH_MINOR` on, the pictures and files it carries (rule 547); the words may then be empty.
      attachments: messageAttachmentsSchema.exactOptional(),
      // From `VOICE_MINOR` on, a message the person spoke (rule 535): how long, and the clip a device plays it from while your Sylo keeps one.
      voice: z.strictObject({ ms: z.int().min(1).max(MAX_VOICE_MS), clip: id.exactOptional() }).exactOptional(),
      // From `REPLY_MINOR` on, the message it answers (rule 641).
      replyTo: toldReplyToSchema.exactOptional(),
      // With the capability `slack_via`: the words came over Slack, not from a device. Only the server sets it (never a `send`): the person's words at reduced authority.
      via: z.literal("slack").exactOptional(),
    })
    .refine((message) => (message.kind === undefined) === (message.source === undefined), { message: "a kind exactly with its source" })
    .refine((message) => message.text !== "" || message.attachments !== undefined, { path: ["text"], message: "words, or attachments" }),
  z.strictObject({
    type: z.literal("message"),
    seq,
    at: time,
    from: z.literal("sylo"),
    text: prose(MAX_TEXT),
    messageId: id,
    runId: id.exactOptional(),
    thread: id.exactOptional(),
    // The documents it carries as cards, from `ARTIFACTS_MINOR` on (rule 432).
    artifacts: messageArtifactsSchema.exactOptional(),
    // The turn that wrote it, from `TURN_NAMES_MINOR` on (rule 172). A run's message names its run, and with the capability `reply_tasks` also the turn that
    // started the run, so a client draws the task's words in the reply that began it.
    turn: id.exactOptional(),
    // With the capability `reply_opener` (rule 172): on a run's message, the messageId of the message that opened the reply the run was started in.
    opener: id.exactOptional(),
    // With the capability `import_status`: on the message that ends an import, the import's source.
    source: sourceId.exactOptional(),
  }),
]);
// Whose words a delta appends, from `TURN_NAMES_MINOR` on (rule 172): a turn's, by its name, or a run's, by its id; never both.
// With the capability `delta_replace` (rule 22) a delta may carry `replace: true`: its text then replaces what the message's deltas built instead of appending
// to it, and may be empty (the message is then not shown until its next delta). An append is never empty.
export const deltaFrameSchema = z
  .strictObject({
    type: z.literal("delta"),
    messageId: id,
    text: prose(MAX_TEXT).or(z.literal("")),
    replace: z.literal(true).exactOptional(),
    thread: id.exactOptional(),
    turn: id.exactOptional(),
    runId: id.exactOptional(),
  })
  .refine((delta) => delta.turn === undefined || delta.runId === undefined, { message: "a turn's or a run's, not both" })
  .refine((delta) => delta.text !== "" || delta.replace === true, { message: "an empty delta is a replace" });
// What a turn is doing, as it does it (the client protocol, rules 57 to 60): never stored, never replayed.
export const stepFrameSchema = z
  .strictObject({
    type: z.literal("step"),
    stepId: id,
    state: z.enum(stepStates),
    kind: z.enum(stepKinds),
    label: prose(120),
    site: hostName.exactOptional(),
    app: valueToken(32).exactOptional(),
    thread: id.exactOptional(),
    // With the capability `step_code`: the error code of the command a failed step ran, which is no content.
    code: valueToken(32).exactOptional(),
  })
  .refine((step) => step.app === undefined || step.kind === "device", { path: ["app"], message: "app belongs to device steps" })
  .refine((step) => step.code === undefined || step.state === "failed", { path: ["code"], message: "a code belongs to a failed step" });
export const presenceFrameSchema = z.strictObject({
  type: z.literal("presence"),
  state: z.enum(presenceStates),
  since: time,
  label: prose(80).exactOptional(),
  // With the capability `chat_turns`: the chats with a turn showing, each by its thread (none for the main chat), in the order the turns began.
  turns: z
    .array(z.strictObject({ thread: id.exactOptional() }))
    .max(256)
    .exactOptional(),
});
/** The browsers a browser task can be in (rule 766): Sylo's own, or the person's own Chrome. */
export const runPlaces = ["cloud", "chrome"] as const;
export type RunPlace = (typeof runPlaces)[number];
// How far along a run is, 0 to 100 (rule 277).
const runProgress = z.int().min(0).max(100);
/**
 * The app a task is making (rule 172, capability `run_app`): `building` while its draft is open, `installed` once it is in the person's apps, `failed` when the task ended
 * with none (`why`, one line the server wrote). The `id` is the app's record id (`a-…`), which names the app in `/apps/<id>`; a task that has opened no draft has none yet.
 */
export const runAppStates = ["building", "installed", "failed"] as const;
export const runAppSchema = z
  .strictObject({
    id: z
      .string()
      .regex(/^a-[a-z0-9][a-z0-9._-]{0,21}$/u)
      .exactOptional(),
    state: z.enum(runAppStates),
    why: prose(120).exactOptional(),
  })
  .refine((app) => app.id !== undefined || app.state !== "installed", { message: "an installed app has its id" })
  .refine((app) => app.why === undefined || app.state === "failed", { message: "a reason only for a failure" });
export type RunApp = z.infer<typeof runAppSchema>;
export const runStartFrameSchema = z.strictObject({
  type: z.literal("run_start"),
  runId: id,
  title: prose(200),
  at: time,
  thread: id.exactOptional(),
  progress: runProgress.exactOptional(),
  brief: prose(600).exactOptional(),
  kind: z.enum(runStartKinds).exactOptional(),
  // The helper this one works for (rule 633).
  parent: id.exactOptional(),
  // The emoji your Sylo picked for it (rule 692).
  emoji: taskEmojiSchema.exactOptional(),
  // From `WORK_SOURCE_MINOR` on (rule 1029): where the task came from. Absent reads as asked for in the conversation by the person.
  source: workSourceSchema.exactOptional(),
  // With the capability `reply_tasks` (rule 172): the turn that started it, when a turn did. Routines, apps, imports and helpers have none.
  turn: id.exactOptional(),
  // With the capability `reply_opener` (rule 172): the messageId of the message that opened the reply it was started in, when one had been written.
  opener: id.exactOptional(),
  // With the capability `run_page` (rule 172): the document a lab page job owns, so a client draws its card on the task's chip while no message carries it.
  page: z.string().regex(ARTIFACT_ID).exactOptional(),
  // With the capability `run_app` (rule 172): the app the task is making, as the sync finds it.
  app: runAppSchema.exactOptional(),
});
// A browser task asking the person to take over, or held while they have the browser (rules 341 and 342): each only while it waits, never both.
// `site`: the host its page is on (rule 504). `open`: a browser opened for the person, in any state (rule 505).
export const runUpdateFrameSchema = z
  .strictObject({
    type: z.literal("run_update"),
    runId: id,
    state: z.enum(runStates),
    label: prose(80).exactOptional(),
    progress: runProgress.exactOptional(),
    handover: z.literal(true).exactOptional(),
    control: z.literal("person").exactOptional(),
    // `heldBy` (capability `screen_holds`): the screen that holds the browser, with `control` and never without it; absent on a hold made before the screen was named.
    heldBy: screenId.exactOptional(),
    // `vault`: the hand-over waits on a request only a full device's Vault answers, a sign-in or a payment (rule 915).
    vault: z.literal(true).exactOptional(),
    // `holder` (capability `vault_holder`): whether a full device that can answer that request is connected to your Sylo now, the edge's own count (never a secret);
    // `false` is the one value a client acts on, saying at once that no device can finish the step. It follows the connections while the request is open.
    holder: z.boolean().exactOptional(),
    // `hold` (capability `signin_hold`): what the full devices said of that request, the edge's own word and never a secret: `waiting` (a device that says it is
    // connected and has said nothing), `answering` (one is signing in by itself), or `needs_you` with the one `why` of `BY_ITSELF_WHYS`. Only `needs_you` draws the ask at once.
    hold: signinHoldSchema.exactOptional(),
    // `codeAsk` (capability `signin_code_ask`): the sign-in waits on the person to type a code, the one thing only they can give, and why, the edge's own word: `texted`
    // (the site texted it to their phone) or `missing` (every inbox was read and none held it). The device in use draws it as a card at every level, with `vault`.
    codeAsk: z.enum(["texted", "missing"]).exactOptional(),
    site: hostName.exactOptional(),
    // `hostId`: the host a browser task runs on, when it is the person's own Chrome: the id of the `hands` grant that Chrome was paired under.
    hostId: id.exactOptional(),
    // From `RUN_PLACE_MINOR` on (rule 766): the browser a browser task is in. `chrome` is the person's own Chrome (`hostId` names it when it is known), `cloud` is
    // Sylo's own browser. Absent means the place is not known yet, which a client words neutrally and never as the cloud.
    place: z.enum(runPlaces).exactOptional(),
    open: z.literal(true).exactOptional(),
    // `question`: what a helper waiting on the person asks (rule 633). `sparks`: the Sparks it has used (rule 634).
    question: prose(600).exactOptional(),
    sparks: z.int().min(0).exactOptional(),
    // `title` (capability `run_title`): the task's title now, sent once when the task's own words change what it is about (the person corrected a name); every later
    // `run_start` and `run_detail` of the run carries it. Absent: the title the client holds stands.
    title: prose(200).exactOptional(),
    // `app` (capability `run_app`): the app the task is making and where it stands, sent when that changes; an update without one leaves it as held.
    app: runAppSchema.exactOptional(),
  })
  .refine(
    (update) =>
      (update.handover === undefined && update.control === undefined) ||
      (update.state === "waiting" && (update.handover === undefined || update.control === undefined)),
    { message: "handover or control only while the run waits, and not both" },
  )
  .refine((update) => update.heldBy === undefined || update.control === "person", { message: "heldBy only with control" })
  .refine((update) => update.question === undefined || update.state === "waiting", { message: "a question only while the run waits" })
  .refine((update) => update.vault === undefined || update.handover === true, { message: "vault only with a hand-over" })
  .refine((update) => update.holder === undefined || update.vault === true, { message: "holder only with a request for the Vault" })
  .refine((update) => update.hold === undefined || update.vault === true, { message: "hold only with a request for the Vault" })
  .refine((update) => update.hostId === undefined || update.place !== "cloud", { message: "a host only for a task in the person's own Chrome" });
// One line of what a run is doing or has done (rules 280 and 281): never stored beyond the run, and replayed in the sync while the run lasts.
// `kind` and `site` are as a turn's `step` has them (rules 57 and 58); a run's own steps and the ones its commands make carry them (rule 635).
export const runStepFrameSchema = z
  .strictObject({
    type: z.literal("run_step"),
    runId: id,
    stepId: id,
    state: z.enum(stepStates),
    label: prose(80),
    at: time,
    kind: z.enum(runStepKinds).exactOptional(),
    site: hostName.exactOptional(),
    // From `APPS_MINOR` on, the step's second line (rule 849).
    detail: oneLine(MAX_STEP_DETAIL).exactOptional(),
    // From `STEP_HISTORY_MINOR` on, the whole words of a `steer` or `told` step whose label cut them (rule 790).
    words: prose(MAX_STEP_WROTE).exactOptional(),
    // From `STEP_CALLS_MINOR` on, what the step was given and what came back (rule 849): only on a step the run took, never on words that reached it.
    call: oneLine(MAX_STEP_CALL).exactOptional(),
    result: oneLine(MAX_STEP_RESULT).exactOptional(),
  })
  .refine((step) => step.words === undefined || step.kind === "steer" || step.kind === "told" || step.kind === "wrote", {
    message: "whole words only on words that reached the run or a message it wrote",
  })
  .refine(stepWordsFit, { message: "whole words as long as their kind allows" })
  .refine((step) => (step.call === undefined && step.result === undefined) || (step.kind !== "steer" && step.kind !== "told" && step.kind !== "wrote"), {
    message: "a call and its result only on a step the run took",
  });
export const runEndFrameSchema = z.strictObject({
  type: z.literal("run_end"),
  runId: id,
  outcome: z.enum(runOutcomes),
  at: time,
  reason: z.enum(runEndReasons).exactOptional(),
  // One line of what a helper found (rule 634), whole and never cut: up to `MAX_RUN_SUMMARY`, and 160 below `RUN_SUMMARY_MINOR` (`forMinor`); and the Sparks it used (rule 633).
  summary: runSummary.exactOptional(),
  sparks: z.int().min(0).exactOptional(),
  // From `RUN_DEBRIEF_MINOR` on, the helper's own account of what happened (rule 874).
  debrief: debriefSchema.exactOptional(),
  // From `TASK_END_MINOR` on, what a task kept for the person at its end, written only by `sylo task finish` (rule 634): plain text, any outcome.
  next: endLinesSchema.exactOptional(),
  notes: endLinesSchema.exactOptional(),
  blockers: endLinesSchema.exactOptional(),
  // With the capability `run_app` (rule 172): the app the task made or failed to make, as it stands at its end.
  app: runAppSchema.exactOptional(),
});
export const cardFrameSchema = z
  .strictObject({
    type: z.literal("card"),
    cardId: id,
    kind: z.literal("choice"),
    state: z.enum(cardStates),
    title: prose(300),
    note: prose(600).exactOptional(),
    options: z
      .array(z.strictObject({ id, label: prose(200) }))
      .min(1)
      .max(MAX_CHOICES),
    multiple: z.boolean(),
    chosen: distinctIds.exactOptional(),
    runId: id.exactOptional(),
    // From `CHOICE_THREAD_MINOR` on (rule 33): the side thread of the turn or run that asked; absent for the main thread.
    thread: id.exactOptional(),
    // From `WORK_SOURCE_MINOR` on (rule 1031): where the work that asked came from.
    source: workSourceSchema.exactOptional(),
  })
  .superRefine((card, context) => {
    const optionIds = new Set(card.options.map((option) => option.id));
    if (optionIds.size !== card.options.length) {
      context.addIssue({ code: "custom", path: ["options"], message: "option ids repeat" });
    }
    if ((card.state === "answered") !== (card.chosen !== undefined)) {
      context.addIssue({ code: "custom", path: ["chosen"], message: "chosen is present exactly when the card is answered" });
    }
    if (card.chosen !== undefined && (card.chosen.some((choice) => !optionIds.has(choice)) || (!card.multiple && card.chosen.length > 1))) {
      context.addIssue({ code: "custom", path: ["chosen"], message: "chosen names options the card can't take" });
    }
  });
// An approval card carries no words of the server's: the app writes them from the action object (the client protocol, rule 94).
export const approvalCardFrameSchema = z
  .strictObject({
    type: z.literal("card"),
    cardId: id,
    kind: z.literal("approval"),
    state: z.enum(approvalStates),
    action: opaque(MAX_ACTION_TEXT),
    expires: time,
    outcome: z.enum(approvalOutcomes).exactOptional(),
    runId: id.exactOptional(),
    thread: id.exactOptional(),
    // From `PREAPPROVAL_MINOR` on: a pre-approval could cover its action, so the device offers Always approve (rule 807).
    always: z.literal(true).exactOptional(),
    // From `PAY_REPEAT_MINOR` on (rule 1001): on a purchase's card, when the earlier purchase this one repeats ended.
    repeat: time.exactOptional(),
    // Capability `card_left_off` (rule 748): on an open reply's card, the plain addresses it left off its recipients because only a message's text names them.
    leftOff: z.array(z.string().min(3).max(254)).min(1).max(40).exactOptional(),
    // From `WORK_SOURCE_MINOR` on (rule 1031): where the work that asked came from.
    source: workSourceSchema.exactOptional(),
  })
  .refine((card) => card.outcome === undefined || card.state === "approved", { path: ["outcome"], message: "only an approved card has an outcome" })
  .refine((card) => card.leftOff === undefined || card.state === "open", { path: ["leftOff"], message: "only an open card names who it left off" });
// A routine card carries no words of the server's either: the device writes them from the schedule and the scopes (the client protocol, rule 113).
/** Why a routine's card asks to be signed again (capability `routine_resign`): its signing ends soon, has ended, or the day's allowance ran out; `ends` is when it ends. */
export const routineResignSchema = z.strictObject({ why: z.enum(["ends", "expired", "budget"]), ends: time.exactOptional() });
export const routineCardFrameSchema = z
  .strictObject({
    type: z.literal("card"),
    cardId: id,
    kind: z.literal("routine"),
    state: z.enum(routineCardStates),
    routine: routineId.exactOptional(),
    schedule: scheduleSchema,
    scopes: routineCardScopes,
    expires: time,
    runId: id.exactOptional(),
    thread: id.exactOptional(),
    // From `ROUTINE_ALLOW_MINOR` on, what the routine may do without asking: its allowances object's bytes (rule 793).
    allow: opaque(MAX_ALLOW_TEXT).exactOptional(),
    // From `APPS_MINOR` on, the skills the routine keeps, by their body's hash (rule 841); a card with them goes to no older connection.
    skills: routineSkillsSchema.exactOptional(),
    // From `ROUTINE_TITLE_MINOR` on, what your Sylo calls the routine, on an open card only: shown as its word, apart from the device's own (rule 873).
    title: routineCardTitleSchema.exactOptional(),
    // From `WATCH_MINOR` on, `true` on the card of the inbox watch (rule 894); a card with it goes to no older connection.
    watch: z.literal(true).exactOptional(),
    // From `LOOK_MINOR` on, `true` on a card the device signs with the background key and no tap (rule 988): a routine that can only look; a card with it goes to no older connection.
    look: z.literal(true).exactOptional(),
    // Capability `routine_resign`: on an open card that asks only for the routine's own signing again, with nothing changed: why it asks, and when the signing ends.
    resign: routineResignSchema.exactOptional(),
  })
  .refine((card) => card.title === undefined || card.state === "open", { path: ["title"], message: "only an open card has a title" })
  .refine((card) => card.resign === undefined || card.state === "open", { path: ["resign"], message: "only an open card says why it asks to sign again" });
/** Any kind of card: a choice, (minor 3 and up) an approval, or (minor 4 and up) a routine. */
export const anyCardFrameSchema = z.discriminatedUnion("kind", [cardFrameSchema, approvalCardFrameSchema, routineCardFrameSchema]);
// Capability `server_proof`: each connection's own server proof for its nonce, naming `activationKey` (rule 1168).
export const rekeyFrameSchema = z.strictObject({
  type: z.literal("rekey"),
  activationKey: opaque(MAX_KEY),
  serverProof: opaque(SERVER_PROOF_CHARS).min(1).exactOptional(),
});
export const errorFrameSchema = z.strictObject({
  type: z.literal("error"),
  code: z.enum(errorCodes),
  version: z.string().max(19).regex(VERSION),
  clientMessageId: id.exactOptional(),
});
export const pongFrameSchema = z.strictObject({ type: z.literal("pong") });
// From `PERSON_NAME_MINOR` on, what the person would like to be called, when your Sylo holds one (rule 235).
export const syloProfileFrameSchema = z
  .strictObject({
    type: z.literal("profile"),
    // With the capability `profile_person`, both empty when only what the person would like to be called is held.
    name: syloName.or(z.literal("")),
    character: id.or(z.literal("")),
    personName: personName.exactOptional(),
    words: customWordsSchema.exactOptional(),
    // From `PERSONALITY_MINOR` on, the personality in effect (rule 616): the person's own, or the default your Sylo starts with. `personalityDefault` is that
    // default, told only while the personality is the person's own, so a client can offer a reset without a copy of its own.
    personality: personality.exactOptional(),
    personalityDefault: personality.exactOptional(),
    at: time,
  })
  .refine((profile) => (profile.name === "") === (profile.character === "") && (profile.name !== "" || profile.personName !== undefined), {
    message: "a profile with no name holds the person's name",
  });
/** The longest base64url text of a signed Remote grant (the canonical CBOR object, signature included). */
export const MAX_REMOTE_GRANT_TEXT = 4096;
/**
 * The Remote grant that stands (capability `remote_grant`), as the Remote entry of the `apps` frame tells it: whether Remote is on, the grant's sequence and the id of the
 * device that signed it. Never the signed object: a device reads what stands, and each computer verifies the object itself.
 */
export const remoteGrantInfoSchema = z.strictObject({ on: z.boolean(), seq: z.int().min(1).max(Number.MAX_SAFE_INTEGER), signer: id });
// The entry of the `apps` frame: the record's entry, and for `remote` alone the grant that stands.
const wireAppEntrySchema = appEntrySchema
  .extend({ grant: remoteGrantInfoSchema.exactOptional() })
  .refine((entry) => entry.grant === undefined || entry.app === "remote", { message: "a grant only on the Remote entry" });
const wireAppsListSchema = z
  .array(wireAppEntrySchema)
  .min(1)
  .max(MAX_APPS)
  .refine((apps) => appsProblem(apps) === undefined, "chat first and a tab, no app twice");
// The whole record the server keeps and the time it took the latest change (rule 837): the apps once a device set them, the saved skills, the soul in use.
export const appsFrameSchema = z.strictObject({
  type: z.literal("apps"),
  apps: wireAppsListSchema.exactOptional(),
  saved: savedSkillsSchema,
  soul: soulSchema.exactOptional(),
  // From `HUB_STATUS_MINOR` on: how each Hub tool app of the record stands on the person's Sylo (rule 837), told again whenever that changes.
  hub: hubStatusSchema.exactOptional(),
  at: time,
});
// The preferences the server keeps and the time it took the latest change (rule 1000): each one a device has set.
export const prefsFrameSchema = z.strictObject({
  type: z.literal("prefs"),
  mepediaGraph: mepediaGraphSchema.exactOptional(),
  // Retired (rule 1000): a server of this version never sends it and a client never reads it. It stays decodable so that a frame from an older server is taken.
  chromesOnly: z.boolean().exactOptional(),
  // From `TASKS_AT_ONCE_MINOR` on: the person's own number of tasks that go at once (rule 1000); absent until a device set it, and the build's default (10) stands.
  tasksAtOnce: tasksAtOnceSchema.exactOptional(),
  // From `HOST_UNIT_MINOR` on: the person's Remote journal switch (rule 1076): whether a coding session on their computers may be handed over to the Journal; absent until a device set it, and then no session is.
  remoteJournal: z.boolean().exactOptional(),
  // With the capability `drive_folders`: the Drive's view (a connection that did not say it is sent none).
  driveView: driveViewSchema.exactOptional(),
  at: time,
});
export const threadErasedFrameSchema = z.strictObject({ type: z.literal("thread_erased"), seq, at: time, thread: id });
// A message deleted for good (rules 643 to 648): `seq` is the deletion's own, above the message's, and `message` is the seq of the message that is gone.
export const messageDeletedFrameSchema = z.strictObject({ type: z.literal("message_deleted"), seq, at: time, message: seq });
// Whether the store keeping the person's history apart has taken all your Sylo wrote (the client protocol, rules 66 to 68): no content, only since when.
export const historyFrameSchema = z.strictObject({ type: z.literal("history"), state: z.enum(historyStates), since: time });
// A reaction as your Sylo keeps it: the person's without `from`, the shape it always had, or your Sylo's own, which says so (rules 70 and 122).
export const keptReactionFrameSchema = z.strictObject({
  type: z.literal("reaction"),
  seq,
  at: time,
  emoji: reactionEmoji.exactOptional(),
  from: z.literal("sylo").exactOptional(),
});
// All your Sylo keeps of a side thread, so a client replaces what it showed: no title until the person gives one (the client protocol, rule 90).
export const threadFrameSchema = z.strictObject({
  type: z.literal("thread"),
  thread: id,
  at: time,
  title: threadTitle.exactOptional(),
  pinned: z.boolean(),
  archived: z.boolean(),
});
/**
 * One chat entry (capability `chats`, rule 1105): its kind, its id, when it began (`made`) and its newest message (`last`), the title, pin and archive
 * rule 90 keeps, and when the entry last changed. `kind` is any short word, so a client that meets a kind of a later version reads the frame and
 * skips the entry (`CHAT_KINDS` are those this version names) instead of refusing the frame (rule 10).
 */
export const chatEntrySchema = z.strictObject({
  kind: z.string().regex(CHAT_KIND),
  id,
  made: time,
  last: time,
  title: threadTitle.exactOptional(),
  pinned: z.boolean(),
  archived: z.boolean(),
  at: time,
});
/** A chat entry where rule 90 or 92 would send `thread`, to a connection that speaks `chats` once the backfill is done (rules 1105 and 1107). */
export const chatFrameSchema = chatEntrySchema.extend({ type: z.literal("chat") });
/** The entries past the oldest a client holds, in rule 1105's order (rule 1106): `before` names that oldest by its `last` and `id`. */
export const chatsGetFrameSchema = z.strictObject({
  type: z.literal("chats_get"),
  limit: z.int().min(1).max(MAX_CHATS_GET),
  before: z.strictObject({ last: time, id }).exactOptional(),
});
/** A page of chat entries (rule 1106): at most the `limit` asked and at most `MAX_CHATS_PAGE`, so a full page fits a frame; `more` says whether any follow. */
export const chatsPageFrameSchema = z.strictObject({
  type: z.literal("chats_page"),
  entries: z.array(chatEntrySchema).max(MAX_CHATS_PAGE),
  more: z.boolean(),
});
/** A computer's Remote state as a host says it and `hosts` lists it: a word, and the time it clears with `limit` alone. */
export const remoteReadinessSchema = z
  .strictObject({ state: z.enum(remoteReadinessWords), until: readinessUntil.exactOptional() })
  .refine((readiness) => readiness.until === undefined || readiness.state === "limit", { message: "a time only with the usage limit" });
// A host's label is the person's content, held only while its connection is open, so a host that isn't connected is listed without one (rule 79).
const listedHostSchema = z
  .strictObject({
    hostId: id,
    platform: z.enum(hostPlatforms),
    state: z.enum(listedHostStates),
    since: time,
    linkedAt: time,
    label: hostLabel.exactOptional(),
    acting: valueToken(32).exactOptional(),
    // From `HOST_MACHINE_MINOR` on, what the host said of the computer it runs on: kept with its link, so an offline host lists it too (rule 825).
    machine: id.exactOptional(),
    // Capability `remote_readiness`: how Remote stands on an online computer (kept only while its connection is open), and on an offline one, that it went to sleep.
    remote: remoteReadinessSchema.exactOptional(),
    away: z.enum(hostAways).exactOptional(),
    // Capability `code_session_first`: the online computer lists the session-first start, so it takes a session by its id and words for it with no run; absent on an older one, which the app says to update.
    first: z.literal(true).exactOptional(),
  })
  .refine((host) => host.state !== "offline" || (host.label === undefined && host.acting === undefined), {
    message: "an offline host has no label and carries out nothing",
  })
  .refine((host) => host.state !== "offline" || host.remote === undefined, { message: "an offline host says nothing of its Remote" })
  .refine((host) => host.state === "offline" || host.away === undefined, { message: "only an offline host is away" });
export const hostsFrameSchema = z.strictObject({
  type: z.literal("hosts"),
  hosts: z
    .array(listedHostSchema)
    .max(MAX_HOSTS)
    .refine((hosts) => new Set(hosts.map((host) => host.hostId)).size === hosts.length),
});

export const approvalRefusedFrameSchema = z.strictObject({ type: z.literal("approval_refused"), cardId: id, code: valueToken(48) });
export const reviseCodes = ["not_open", "not_revisable", "invalid_message", "unchanged"] as const;
// What came of a `revise` (rule 748): the card that stands in place of the one revised, or why there is none. Exactly one.
export const reviseResultFrameSchema = z
  .strictObject({ type: z.literal("revise_result"), cardId: id, revised: id.exactOptional(), code: z.enum(reviseCodes).exactOptional() })
  .refine((result) => (result.revised === undefined) !== (result.code === undefined), { message: "a revise_result has a new card or a code, never both" });
export const intentRequestFrameSchema = z
  .strictObject({
    type: z.literal("intent_request"),
    requestId: id,
    state: z.enum(intentRequestStates),
    scope: z.string().regex(SUB_INTENT_SCOPE),
    reason: z.enum([...intentReasons, ...peersReasons]),
  })
  .refine((request) => isPeersReason(request.reason) === (request.scope === "peers"), { message: "`send` and `open` go with the scope `peers`" });
export const taskKeyStates = ["open", "held", "ended", "closed"] as const;
export const taskKeyClosedCodes = ["declined", "refused", "taken", "ended", "expired"] as const;
/**
 * The scopes a task's key may name (the key release spec, rule 70): the task's own state, the conversation it reports to, the accounts, a browser's profile and, from capability
 * `vault_pod`, the pod copies of "On its own" logins (`logins`, asked only of a browser task when the pod keeps one).
 */
export const taskKeyScopes = ["core", "conversation", "connectors", "profile", "logins"] as const;
/** The most days a task key lasts (crypto objects spec, rule 69). */
export const MAX_TASK_KEY_DAYS = 31;
// What the server says of a task's own key (the client protocol, rules 1022 and 1024): the request to sign one, that it is held until a time, that the task is
// over and the intent is to be cancelled, or that the request is over. Content-free: ids, scope names and times.
export const taskKeyFrameSchema = z
  .strictObject({
    type: z.literal("task_key"),
    state: z.enum(taskKeyStates),
    requestId: id.exactOptional(),
    task: routineId.exactOptional(),
    run: id.exactOptional(),
    scopes: z.array(z.enum(taskKeyScopes)).min(2).max(taskKeyScopes.length).exactOptional(),
    days: z.int().min(1).max(MAX_TASK_KEY_DAYS).exactOptional(),
    until: time.exactOptional(),
    intent: opaqueId.exactOptional(),
    code: z.enum(taskKeyClosedCodes).exactOptional(),
  })
  .refine(
    (frame) => {
      const has = (name: keyof typeof frame): boolean => frame[name] !== undefined;
      const task = has("task") && has("run");
      switch (frame.state) {
        case "open":
          return has("requestId") && task && has("scopes") && has("days") && !has("until") && !has("intent") && !has("code");
        case "held":
          return !has("requestId") && task && has("until") && !has("scopes") && !has("days") && !has("intent") && !has("code");
        case "ended":
          return !has("requestId") && task && has("intent") && !has("scopes") && !has("days") && !has("until") && !has("code");
        case "closed":
          // `taken` names the intent the server kept, so a device whose own differs can cancel it (rule 1024); no other code carries one.
          return (
            has("requestId") &&
            has("code") &&
            !has("task") &&
            !has("run") &&
            !has("scopes") &&
            !has("days") &&
            !has("until") &&
            has("intent") === (frame.code === "taken")
          );
      }
    },
    { message: "a task_key carries the members of its state and no others" },
  )
  .refine(
    (frame) =>
      frame.scopes === undefined ||
      (frame.scopes.includes("core") && frame.scopes.includes("conversation") && new Set(frame.scopes).size === frame.scopes.length),
    {
      message: "a task key names core and conversation, each scope once",
    },
  );
export const accountConsentFrameSchema = z.strictObject({
  type: z.literal("account_consent"),
  connectId: id,
  url: z.string().min(9).max(MAX_CONSENT_URL).regex(CONSENT_URL),
  expires: time,
});
// A connector as the sync tells it (rule 783): its id, whether new connections are offered here and, when they are, through which backend and at
// which levels, and whether its connections want connecting again. Content-free: the edge's configuration, never the person's.
export const listedConnectorSchema = z
  .strictObject({
    id: z.string().max(32).regex(ARG_NAME),
    offered: z.boolean(),
    backend: z.enum(recordBackends).exactOptional(),
    levels: z
      .array(z.enum(permissionLevels))
      .min(1)
      .max(permissionLevels.length)
      .refine((levels) => new Set(levels).size === levels.length)
      .exactOptional(),
    move: z.enum(connectorMoves),
    // Capability `connector_names` (rule 783): what the server's table calls it, display text a device shows only for a connector its own build lacks.
    name: oneLineOf(MAX_CONNECTOR_NAME).exactOptional(),
  })
  .refine((listed) => listed.offered === (listed.backend !== undefined) && listed.offered === (listed.levels !== undefined), {
    message: "an offered connector names its backend and levels, and only one",
  });
// What of the Composio catalogue this deployment connects (rule 1143, capability `catalogue_connect`): the sign-in kinds, and up to 64 ids switched off. The edge's own
// configuration, never the person's.
export const catalogueOfferSchema = z.strictObject({
  access: z
    .array(z.enum(["managed", "open", "key"]))
    .max(3)
    .refine((kinds) => new Set(kinds).size === kinds.length),
  off: z
    .array(z.string().max(32).regex(ARG_NAME))
    .max(64)
    .refine((ids) => new Set(ids).size === ids.length),
});
export const connectorsFrameSchema = z.strictObject({
  type: z.literal("connectors"),
  connectors: z
    .array(listedConnectorSchema)
    .max(MAX_CONNECTORS)
    .refine((listed) => new Set(listed.map((connector) => connector.id)).size === listed.length),
  catalogue: catalogueOfferSchema.exactOptional(),
});
// A connection the server holds, as it tells a browser that holds no keys (rule 1038): the id, and what is kept in the clear beside the sealed record, which
// is the connector it is of, the backend it goes through and whether it lapsed. Never its account, label or level, which the record seals. A record whose app
// the server has not read yet names none.
export const heldConnectionSchema = z.strictObject({
  id,
  connector: z.string().max(32).regex(ARG_NAME).exactOptional(),
  backend: z.enum(recordBackends).exactOptional(),
  lapsed: z.boolean().exactOptional(),
});
export const connectionsHeldFrameSchema = z.strictObject({
  type: z.literal("connections_held"),
  /** Whether the server has read the person's list from the backend once: before it has, the connections may be fewer than the person has. */
  listed: z.boolean(),
  connections: z
    .array(heldConnectionSchema)
    .max(MAX_HELD_CONNECTIONS)
    .refine((held) => new Set(held.map((connection) => connection.id)).size === held.length),
});
// What an outcome takes with it: the account when one was connected or removed, its level when connected, a code when it failed (rule 107).
export const accountResultFrameSchema = z
  .strictObject({
    type: z.literal("account_result"),
    connectId: id,
    outcome: z.enum(accountOutcomes),
    connection: id.exactOptional(),
    level: z.enum(permissionLevels).exactOptional(),
    code: valueToken(48).exactOptional(),
  })
  .refine(
    (result) =>
      (result.outcome === "connected" || result.outcome === "disconnected") === (result.connection !== undefined) &&
      (result.outcome === "connected") === (result.level !== undefined) &&
      (result.outcome === "failed") === (result.code !== undefined),
    { message: "the members don't match the outcome" },
  );
// A refused routine intent names the card it answered or, for a renewal, the routine whose root it named; never both (rule 114).
export const routineRefusedFrameSchema = z
  .strictObject({ type: z.literal("routine_refused"), code: valueToken(48), cardId: id.exactOptional(), routine: routineId.exactOptional() })
  .refine((refused) => refused.cardId === undefined || refused.routine === undefined, { message: "a card or a routine, not both" });
/** How a `watch_set` went (rule 895): done, or refused with a code of `watchRefusals`. */
export const watchResultFrameSchema = z
  .strictObject({ type: z.literal("watch_result"), opId: id, outcome: z.enum(watchOutcomes), code: z.enum(watchRefusals).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });
/** How a `pages_rebuild` went (rule 970): `started` with how many pages will be written, or not started with why. */
export const pagesRebuildResultFrameSchema = z
  .strictObject({
    type: z.literal("pages_rebuild_result"),
    opId: id,
    started: z.boolean(),
    why: z.enum(rebuildWhys).exactOptional(),
    pages: z.int().min(1).max(MAX_REBUILD_PAGES).exactOptional(),
    // From `REBUILD_PROGRESS_MINOR` on (rule 970): the pages written of those elected, together, and only with `started` false.
    done: z.int().min(0).max(MAX_REBUILD_PAGES).exactOptional(),
    total: z.int().min(1).max(MAX_REBUILD_PAGES).exactOptional(),
  })
  .refine((result) => (result.started ? result.why === undefined && result.pages !== undefined : result.why !== undefined && result.pages === undefined), {
    message: "pages exactly with started, why exactly without it",
  })
  .refine(
    (result) =>
      (result.done === undefined) === (result.total === undefined) && (result.done === undefined || (!result.started && result.done <= (result.total ?? 0))),
    {
      message: "done and total together, with started false, done not above total",
    },
  );
/** How a `dream_answer` went (rule 1020): the card was kept, dropped, or was no longer open. */
export const dreamAnswerResultFrameSchema = z.strictObject({ type: z.literal("dream_answer_result"), opId: id, outcome: z.enum(dreamOutcomes) });
/** How a run now went (rule 132): started, or refused with rule 133's code. */
export const routineRunOutcomes = ["started", "refused"] as const;
export const routineRunResultFrameSchema = z
  .strictObject({ type: z.literal("routine_run_result"), requestId: id, outcome: z.enum(routineRunOutcomes), code: valueToken(48).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });
/** How a run now ended (rule 134, capability `routine_run_end`): `stopped` is a stop, `too_late` the hour of waiting for keys (rule 135). */
export const routineRunEnds = ["done", "failed", "stopped", "too_late"] as const;
/** Capability `routine_run_end` (rule 134): a run now of a routine is over, and whether it said anything. Content-free: the routine's id, how it ended and a flag, no text, title or count. */
export const routineRunEndFrameSchema = z.strictObject({
  type: z.literal("routine_run_end"),
  routine: routineId,
  ended: z.enum(routineRunEnds),
  said: z.boolean(),
});
/** How a `routine_set` went (rule 992): changed, or refused with a code. */
export const routineSetOutcomes = ["done", "refused"] as const;
export const routineSetResultFrameSchema = z
  .strictObject({ type: z.literal("routine_set_result"), opId: id, outcome: z.enum(routineSetOutcomes), code: valueToken(48).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });
// A routine as your Sylo lists it (rule 116): the next occurrence only while it runs.
const listedRoutineSchema = z
  .strictObject({
    routine: routineId,
    title: routineTitle.exactOptional(),
    schedule: scheduleSchema,
    scopes: z
      .array(z.strictObject({ scope: z.enum(routineScopes), epoch: z.int().min(1).max(MAX_EPOCH) }))
      .min(1)
      .max(MAX_ROUTINE_EPOCHS),
    root: opaqueId,
    intent: opaqueId,
    exp: time,
    state: z.enum(routineStates),
    next: time.exactOptional(),
    needs: z.enum(routineNeeds).exactOptional(),
    // From `ROUTINE_ALLOW_MINOR` on, its root's allowances object's bytes (rule 796).
    allow: opaque(MAX_ALLOW_TEXT).exactOptional(),
    // From `APPS_MINOR` on, the skills its newest intent keeps (rule 841).
    skills: routineSkillsSchema.exactOptional(),
    // From `WATCH_MINOR` on, `true` for the inbox watch (rule 894).
    watch: z.literal(true).exactOptional(),
    // From `WATCH_CADENCE_MINOR` on, how often the inbox watch's brief goes (rule 936); only the routine that carries `watch` has it.
    cadence: z.enum(WATCH_CADENCES).exactOptional(),
    // From `WATCH_PLAN_MINOR` on, `false` on the routine that carries `watch` while the person has the morning plan off (rule 895); absent while it is on.
    plan: z.literal(false).exactOptional(),
    // From `LOOK_MINOR` on, `true` for a routine whose root is a look intent (rule 988), and `default` for one that came with Sylo (rule 989); both content-free.
    look: z.literal(true).exactOptional(),
    origin: z.literal("default").exactOptional(),
    // From `ROUTINE_SET_MINOR` on, what the routine does, in the person's own words (rule 992): shown and edited on their device, sent while keys open it.
    instructions: routineInstructions.exactOptional(),
    // From `ROUTINE_SET_MINOR` on, the roots a change replaced whose cancel your Sylo has not recorded yet (rule 992): any device that signs cancels them.
    replaced: z.array(opaqueId).min(1).max(MAX_REPLACED_ROOTS).exactOptional(),
    // From `ROUTINE_SET_MINOR` on, only on the routine that uses it (the Morning plan): where the person is, as their Sylo holds it (rule 994).
    place: routinePlaceSchema.exactOptional(),
    // With the capability `routine_ran_now`: when the last run now of the routine ended `done`; a time alone, no content. Newer than the routine's last signed run only
    // as the person reads it: the device shows the later of the two.
    ranNow: time.exactOptional(),
    // With the capability `vault_pod`: `true` when its newest intent names `logins` (rule 113), the lease that lets an "On its own" login serve it while every device is away.
    // It is no scope the routine reads: `scopes` stays the five names the card shows.
    logins: z.literal(true).exactOptional(),
    // With the capability `pod_app_routines` (rule 1094): `true` on the routine of a pod app's schedule. It is listed so this device renews and deposits it again like any, and
    // shown on the app's page, never among the person's routines.
    app: z.literal(true).exactOptional(),
  })
  .refine((routine) => routine.next === undefined || routine.state === "active", { path: ["next"], message: "only an active routine has a next time" })
  .refine((routine) => routine.cadence === undefined || routine.watch === true, { path: ["cadence"], message: "only the inbox watch has a cadence" })
  .refine((routine) => routine.plan === undefined || routine.watch === true, { path: ["plan"], message: "only the inbox watch has a plan switch" });
// The key-release Worker's per-person object's storage start and, once it has signed a receipt since, its receipt chain head (rule 116).
const releasesSchema = z
  .strictObject({ since: time, seq: seq.exactOptional(), id: opaqueId.exactOptional() })
  .refine((releases) => (releases.seq === undefined) === (releases.id === undefined), { message: "seq and id together" });
export const routinesFrameSchema = z.strictObject({
  type: z.literal("routines"),
  routines: z
    .array(listedRoutineSchema)
    .max(MAX_ROUTINES)
    .refine((routines) => new Set(routines.map((routine) => routine.routine)).size === routines.length),
  paused: time.exactOptional(),
  releases: releasesSchema.exactOptional(),
  // With the capability `sylo_began`: when the storage of your Sylo's own object began, 0 for one older than the record of it (crypto objects rule 100).
  began: time.exactOptional(),
  // From `WATCH_MINOR` on, `true` where this deployment can run the inbox watch (rule 894); absent where it cannot, which hides the switch.
  watchable: z.literal(true).exactOptional(),
});
const FACT_DAY = /^\d{4}-\d{2}-\d{2}$/;
const factClaims = ["preference", "plan", "event", "person", "project", "state"] as const;
// What a fact weighs (rule 380): how much it matters and how sure it is, whether the person set its importance, how often it was said again,
// and whether it faded. From `SOURCES_MINOR` on; a 1.29 server sends them as it keeps them, so each is optional.
const factWeightMembers = {
  importance: percent.exactOptional(),
  confidence: percent.exactOptional(),
  importanceBy: z.literal("you").exactOptional(),
  seen: z.int().min(1).max(MAX_SEEN).exactOptional(),
  lastSeen: time.exactOptional(),
  faded: z.literal(true).exactOptional(),
  // From `FACT_HISTORY_MINOR` on (rules 1015 and 1016): the local day the fact stops being current, what kind of claim it is, and the fact that replaced it.
  until: z.string().regex(FACT_DAY).exactOptional(),
  claim: z.enum(factClaims).exactOptional(),
  replacedBy: noteId.exactOptional(),
  // From capability `fact_day` on: the local day the fact was said, for a fact read from a message or from a dated history (change `fact_day`).
  day: z.string().regex(FACT_DAY).exactOptional(),
};
const FACT_WEIGHT_KEYS = ["importance", "confidence", "importanceBy", "seen", "lastSeen", "faded", "until", "claim", "replacedBy", "day"] as const;
const FACT_HISTORY_KEYS = ["until", "claim", "replacedBy"] as const;
// The weight members a frame holds, as they are (undefined ones left out).
function weightOf(frame: { readonly [Key in (typeof FACT_WEIGHT_KEYS)[number]]?: unknown }): Record<string, unknown> {
  return Object.fromEntries(FACT_WEIGHT_KEYS.flatMap((key) => (frame[key] === undefined ? [] : [[key, frame[key]]])));
}
// A note as the server lists it (rule 137): the members a page and a `note` frame share.
const noteMembers = {
  note: noteId,
  version: noteVersion,
  at: time,
  by: z.enum(noteAuthors),
  text: noteText,
  changed: time.exactOptional(),
  topic: keptTopic.exactOptional(),
  from: z.string().regex(NOTE_SOURCE).exactOptional(),
  batch: id.exactOptional(),
  seq: seq.exactOptional(),
  // Who or what it is about, as the store keeps it, from `NOTE_SUBJECTS_MINOR` on (rule 179).
  about: noteAbout.exactOptional(),
  // From `SOURCES_MINOR` on (rules 361, 371 and 373). Optional here, as the server fills `sources` in a step of its own; a 1.29 server sends it on every kept note.
  sources: sourceRefs.exactOptional(),
  sensitive: z.literal(true).exactOptional(),
  key: factKey.exactOptional(),
  value: factValue.exactOptional(),
  ...factWeightMembers,
};
function noteCoherent(note: {
  readonly faded?: unknown;
  readonly replacedBy?: unknown;
  readonly key?: unknown;
  readonly value?: unknown;
  readonly importance?: unknown;
  readonly importanceBy?: unknown;
  readonly seen?: unknown;
  readonly lastSeen?: unknown;
}): boolean {
  return (
    (note.key === undefined) === (note.value === undefined) &&
    (note.importanceBy === undefined || note.importance !== undefined) &&
    (note.seen === undefined) === (note.lastSeen === undefined) &&
    (note.replacedBy === undefined || note.faded === true)
  );
}
export const listedNoteSchema = z.strictObject(noteMembers).refine(noteCoherent, {
  message: "a key exactly with its value, importanceBy only with importance, seen exactly with lastSeen, replacedBy only on a faded fact",
});
// One frame for a note kept and a note removed, told apart by `gone`: a removed note holds its id, the version its removal took and when,
// and nothing of what it held. `cause` says what made the change, and only your Sylo's changes say where they were made and what the
// words were before: a device's never do (rules 141 and 142). A removal is always a change, so it always has a cause.
export const noteFrameSchema = z
  .strictObject({
    type: z.literal("note"),
    note: noteId,
    version: noteVersion,
    gone: time.exactOptional(),
    at: time.exactOptional(),
    by: z.enum(noteAuthors).exactOptional(),
    text: noteText.exactOptional(),
    changed: time.exactOptional(),
    topic: keptTopic.exactOptional(),
    from: z.string().regex(NOTE_SOURCE).exactOptional(),
    batch: id.exactOptional(),
    seq: seq.exactOptional(),
    about: noteAbout.exactOptional(),
    sources: sourceRefs.exactOptional(),
    sensitive: z.literal(true).exactOptional(),
    key: factKey.exactOptional(),
    value: factValue.exactOptional(),
    ...factWeightMembers,
    cause: z.enum(noteCauses).exactOptional(),
    thread: id.exactOptional(),
    runId: id.exactOptional(),
    // The turn that made the change, from `TURN_NAMES_MINOR` on (rule 172): what its messages and deltas name too.
    turn: id.exactOptional(),
    // From `NOTE_SUBJECTS_MINOR` on, with the subjects before as well (rule 180).
    was: z.strictObject({ text: noteText, topic: keptTopic.exactOptional(), about: noteAbout.exactOptional() }).exactOptional(),
  })
  .refine(
    (frame) => {
      const { type: _, gone, cause, thread, runId, turn, was, ...note } = frame;
      const kept = gone === undefined ? listedNoteSchema.safeParse(note).success : Object.keys(note).length === 2 && cause !== undefined;
      // Your Sylo's own change: a turn, a run, the reading of an import or the sweep of the person's messages. A reading of an import names its run
      // and never changes a fact's words, so it has no `was`; a sweep's change has a `was` and no run (rules 458 and 476).
      const bySylo = cause === "turn" || cause === "run" || cause === "import" || cause === "sweep";
      const named = (runId === undefined || cause === "run" || cause === "import") && (turn === undefined || cause === "turn");
      const words = was === undefined || cause === "turn" || cause === "run" || cause === "sweep";
      return kept && (thread === undefined || bySylo) && named && words;
    },
    { message: "the members don't match the note's state or its cause" },
  );

/** The note a `note` frame holds as it is now, or undefined for a removed one (rule 141). */
export function keptNoteOf(frame: NoteFrame): ListedNote | undefined {
  const { note, version, at, by, text, changed, topic, from, batch, about, sources, sensitive, key, value } = frame;
  if (frame.gone !== undefined || at === undefined || by === undefined || text === undefined) {
    return undefined;
  }
  return {
    note,
    version,
    at,
    by,
    text,
    ...(changed === undefined ? {} : { changed }),
    ...(topic === undefined ? {} : { topic }),
    ...(from === undefined ? {} : { from }),
    ...(batch === undefined ? {} : { batch }),
    ...(frame.seq === undefined ? {} : { seq: frame.seq }),
    ...(about === undefined ? {} : { about }),
    ...(sources === undefined ? {} : { sources }),
    ...(sensitive === undefined ? {} : { sensitive }),
    ...(key === undefined ? {} : { key }),
    ...(value === undefined ? {} : { value }),
    ...weightOf(frame),
  };
}
// Content-free: how many notes, a time that stands for the latest change, and the marker of the store their ids belong to (rules 138 and 139).
export const notesFrameSchema = z
  .strictObject({
    type: z.literal("notes"),
    store: id,
    count: z.int().min(0),
    changed: time,
    after: time.exactOptional(),
    // `source` from `SOURCES_MINOR` on (rule 367): every fact that rests on that source alone went, and the others lose their citation of it.
    removed: z.union([z.strictObject({ batch: id }), z.strictObject({ through: noteId }), z.strictObject({ source: sourceId })]).exactOptional(),
  })
  .refine((notes) => notes.removed === undefined || notes.after !== undefined, { message: "a removal is a change" });
export const notesPageFrameSchema = z
  .strictObject({
    type: z.literal("notes_page"),
    requestId: id,
    notes: z
      .array(listedNoteSchema)
      .max(MAX_PAGE_NOTES)
      .refine((notes) => strictlyIncreasing(notes.map((note) => -note.note)), "newest first, none repeated")
      .refine((notes) => pageTextLength(notes) <= MAX_PAGE_TEXT, "the page fits a frame"),
    more: z.boolean(),
    store: id.exactOptional(),
    code: valueToken(48).exactOptional(),
  })
  .refine((page) => (page.code === undefined ? page.store !== undefined : page.store === undefined && page.notes.length === 0 && !page.more), {
    message: "a page of a store, or a code and nothing else",
  });
// Notes filed under subjects: each under one to three, so none for none, and at most three a note.
function filedUnder(notes: number, subjects: number): boolean {
  return (notes === 0) === (subjects === 0) && subjects <= notes * MAX_NOTE_SUBJECTS;
}
// What an op's outcome carries (rules 144 to 146): ids, counts and a code, never a word of a note, so the server may remember it in the clear.
export const noteResultFrameSchema = z
  .strictObject({
    type: z.literal("note_result"),
    opId: id,
    outcome: z.enum(noteOutcomes),
    code: valueToken(48).exactOptional(),
    notes: z.array(noteId).max(MAX_REMOVE_NOTES).refine(strictlyIncreasing, "ids strictly increase").exactOptional(),
    count: z.int().min(0).exactOptional(),
    same: z.int().min(0).max(MAX_IMPORT_LINES).exactOptional(),
    leftOut: z.int().min(0).max(MAX_IMPORT_LINES).exactOptional(),
    // What a filing came to, beside `count`, the batch's notes that name a subject once it ended (whoever filed them): how many subjects
    // they are filed under, how many subjects the notes kept name now, and how many of the batch's lines it couldn't read (a call failed,
    // or its calls or spend ran out). From `LABELS_MINOR` on.
    subjects: z.int().min(0).exactOptional(),
    inUse: z.int().min(0).exactOptional(),
    missed: z.int().min(0).exactOptional(),
  })
  .refine(
    (result) =>
      (result.outcome === "refused") === (result.code !== undefined) &&
      (result.outcome === "done" || (result.notes === undefined && result.count === undefined)) &&
      (result.notes === undefined || result.count === undefined) &&
      (result.same === undefined) === (result.leftOut === undefined) &&
      (result.same === undefined || result.notes !== undefined) &&
      (result.subjects === undefined) === (result.inUse === undefined) &&
      (result.subjects === undefined) === (result.missed === undefined) &&
      (result.subjects === undefined || (result.count !== undefined && filedUnder(result.count, result.subjects))),
    { message: "the members don't match the outcome" },
  );
// The setting as the server keeps it, to every connection (rule 157): the setting with its version, and with `at` once it was ever set; or,
// when the server can't read what it keeps, `unavailable` and the version alone, so nothing is shown as the setting that may not be it.
// Either shape carries `store` on a connection of `TURN_NAMES_MINOR` or more.
export const keepingFrameSchema = z
  .strictObject({
    type: z.literal("keeping"),
    version: keepingVersion,
    remember: z.boolean().exactOptional(),
    say: z.boolean().exactOptional(),
    leaveOut: leaveOut.exactOptional(),
    at: time.exactOptional(),
    unavailable: z.literal(true).exactOptional(),
    // The marker of the store the version counts in, from `TURN_NAMES_MINOR` on (rule 176): the one `notes` carries (rule 138).
    store: id.exactOptional(),
  })
  .refine(
    (frame) => {
      const { remember, say, leaveOut: topics, at, unavailable, version } = frame;
      if (unavailable === true) {
        return remember === undefined && say === undefined && topics === undefined && at === undefined;
      }
      return remember !== undefined && say !== undefined && topics !== undefined && (version === 0) === (at === undefined);
    },
    { message: "the setting whole, or unavailable and nothing of it" },
  );
// The person's ideas, whole (rules 493 to 503): the live ones, best first, at most `IDEAS_WIRE_MAX`; whether a round is going now; and, when the
// last one is done, when the next may begin. It answers an `ideas_list` (`requestId`) or follows a change to every connection (none). A code and
// nothing else says they cannot be read now.
export const ideasFrameSchema = z
  .strictObject({
    type: z.literal("ideas"),
    requestId: id.exactOptional(),
    store: id.exactOptional(),
    generating: z.boolean(),
    nextAt: time.exactOptional(),
    ideas: z
      .array(ideaWireSchema)
      .max(IDEAS_WIRE_MAX)
      .refine((ideas) => new Set(ideas.map((idea) => idea.id)).size === ideas.length, "none repeated"),
    code: valueToken(48).exactOptional(),
  })
  .refine((frame) => (frame.code === undefined ? frame.store !== undefined : frame.store === undefined && frame.ideas.length === 0 && !frame.generating), {
    message: "ideas of a store, or a code and nothing else",
  })
  .refine((frame) => frame.nextAt === undefined || frame.code === undefined, { message: "a time only with ideas" });
// What an ideas op came to (rules 493 to 503).
export const ideaResultFrameSchema = z
  .strictObject({ type: z.literal("idea_result"), opId: id, outcome: z.enum(ideaOutcomes), code: valueToken(48).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });

// The person's autonomy level as the server keeps it, to every connection (rule 224): the level chosen and the level acted at, with its version
// and `at` once it was ever set; or, when the server can't read what it keeps, `unavailable`, which it acts on as `conservative` (rule 227).
export const autonomyFrameSchema = z
  .strictObject({
    type: z.literal("autonomy"),
    version: z.int().min(0),
    level: z.enum(autonomyLevels).exactOptional(),
    acts: z.enum(autonomyFrameActs),
    // At the level `transcendence` alone, and only to a connection whose `hello.client` carries `ACTS_FIRST_MARK`: whether the server acts first at it (rule 224).
    actsFirst: z.boolean().exactOptional(),
    at: time.exactOptional(),
    unavailable: z.literal(true).exactOptional(),
    store: id,
  })
  .refine(
    (frame) => {
      if (frame.unavailable === true) {
        return frame.level === undefined && frame.at === undefined && frame.acts === "conservative";
      }
      const acts = frame.acts === "transcendence" ? frame.level === "transcendence" : frame.acts === autonomyActsAt(frame.level ?? "proactive");
      return (
        frame.level !== undefined &&
        acts &&
        (frame.version === 0) === (frame.at === undefined) &&
        (frame.actsFirst === undefined || frame.level === "transcendence")
      );
    },
    { message: "a level with the level it acts at, or unavailable acted on as conservative" },
  );
// What an `autonomy_set` came to (rule 225): an outcome and a code.
export const autonomyResultFrameSchema = z
  .strictObject({ type: z.literal("autonomy_result"), opId: id, outcome: z.enum(autonomyOutcomes), code: valueToken(48).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });
// A confirm card (rule 228): no words of the server's. A device writes them from what waits: an action by its catalogue name with the flags
// it was called with, written as a host call's arguments are, or a routine it lists.
export const confirmCardFrameSchema = z
  .strictObject({
    type: z.literal("confirm_card"),
    cardId: id,
    state: z.enum(confirmStates),
    what: z.enum(confirmWhats),
    command: commandName.exactOptional(),
    flags: callArgs.exactOptional(),
    routine: routineId.exactOptional(),
    expires: time,
    runId: id.exactOptional(),
    thread: id.exactOptional(),
  })
  .refine(
    (card) =>
      card.what === "command"
        ? card.command !== undefined && card.flags !== undefined && card.routine === undefined
        : card.routine !== undefined && card.command === undefined && card.flags === undefined && card.runId === undefined && card.thread === undefined,
    { message: "an action with its flags, or a routine alone" },
  );
// The person's sticker book, to every connection (rule 242): what they earned, in the order earned, what this server offers, and whether they
// met the book. Never sent while the book can't be read (rule 247).
export const stickersFrameSchema = z.strictObject({
  type: z.literal("stickers"),
  earned: z
    .array(earnedStickerSchema)
    .max(MAX_STICKERS_EARNED)
    .refine((earned) => distinct(earned.map((sticker) => sticker.id)), "no id twice"),
  offered: z.array(stickerId).max(MAX_STICKERS_OFFERED).refine(distinct, "no id twice"),
  introduced: z.boolean(),
});
// What a `stickers_seen` or a `sticker_claim` came to (rule 245): an outcome and a code, never an id.
export const stickerResultFrameSchema = z
  .strictObject({ type: z.literal("sticker_result"), opId: id, outcome: z.enum(stickerOutcomes), code: valueToken(48).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });
// Your Sylo's journal in the sync, content-free so it is sent before keys are held (rule 317): today's day, how many things it holds and how
// many of them are notable, when the newest was written, and when today's summary was.
export const journalFrameSchema = z
  .strictObject({
    type: z.literal("journal"),
    today: journalDay,
    count: z.int().min(0),
    notable: z.int().min(0),
    newestAt: time.exactOptional(),
    summaryAt: time.exactOptional(),
  })
  .refine((frame) => frame.notable <= frame.count, { message: "notable within count" });
// One entry, to every journal connection as it is written (rule 317).
export const journalEntryFrameSchema = z.strictObject({ type: z.literal("journal_entry"), entry: journalEntrySchema });
// A day's summary, whenever it changes (rule 318).
export const journalSummaryFrameSchema = z.strictObject({
  type: z.literal("journal_summary"),
  day: journalDay,
  summary: z
    .string()
    .min(1)
    .max(MAX_JOURNAL_SUMMARY)
    .refine((summary) => summary.isWellFormed() && !CONTROL.test(summary)),
  at: time,
});
// The answer to a `journal_list` or a `journal_day` (rules 320 and 321): days, newest first, and whether more follow. A list carries only
// today's entries; a day read carries that day alone, with its entries.
export const journalPageFrameSchema = z
  .strictObject({ type: z.literal("journal_page"), opId: id, days: z.array(journalDaySchema).max(MAX_JOURNAL_PAGE_DAYS), more: z.boolean() })
  .refine((page) => journalPageProblem(page.days) === undefined, { message: "days newest first and within the page's limits" });
// Why a `journal_list`, `journal_day` or `run_detail_get` was refused (rule 324), in the order the server checks. A later minor may add to them.
export const journalResultFrameSchema = z.strictObject({ type: z.literal("journal_result"), opId: id, code: z.enum(journalCodes) });
/**
 * What an ended task took (rule 322, capability `task_record`): counts and nothing else. `calls` are its own model calls, wrap-up included, `steps` the things it did
 * (at most the 400 its record keeps, `MAX_RUN_HISTORY_STEPS`), `input` the fresh tokens it sent, `cached` those read from the cache (the model read both), `output` those it wrote, and
 * `sparks` its cost in the unit the usage page uses. Made at the task's end from the same numbers the account's record gets (the `run.end` line).
 */
export const taskRecordSchema = z.strictObject({
  calls: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
  steps: z.int().min(0).max(400),
  input: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
  cached: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
  output: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
  sparks: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
});
export type TaskRecord = z.infer<typeof taskRecordSchema>;
/** What an ended task kept in the person's Files and the person still has (capability `task_kept`): how many files and their bytes, never a name. */
export const taskKeptSchema = z.strictObject({ files: z.int().min(1).max(Number.MAX_SAFE_INTEGER), bytes: z.int().min(0).max(Number.MAX_SAFE_INTEGER) });
export type TaskKept = z.infer<typeof taskKeptSchema>;
// What a run did (rule 322): the answer to a `run_detail_get`, read from the run's sealed record.
export const runDetailFrameSchema = z.strictObject({
  type: z.literal("run_detail"),
  opId: id,
  runId: id,
  title: prose(200),
  kind: z.enum(runKinds).exactOptional(),
  brief: prose(600).exactOptional(),
  // Rules 633 to 636: the chat it belongs to, the helper it works for and the helpers it started, what it found, and the Sparks used.
  thread: id.exactOptional(),
  parent: id.exactOptional(),
  helpers: z.array(id).max(MAX_RUN_HELPERS).refine(distinct, "no helper twice").exactOptional(),
  summary: runSummary.exactOptional(),
  sparks: z.int().min(0).exactOptional(),
  // From `RUN_DEBRIEF_MINOR` on, for an ended run, the helper's own account of what happened (rule 874).
  debrief: debriefSchema.exactOptional(),
  // From `TASK_END_MINOR` on, for an ended run, what it kept for the person at its end (rules 634 and 322), as `run_end` has it.
  next: endLinesSchema.exactOptional(),
  notes: endLinesSchema.exactOptional(),
  blockers: endLinesSchema.exactOptional(),
  // The emoji your Sylo picked for it (rule 692).
  emoji: taskEmojiSchema.exactOptional(),
  // From `WORK_SOURCE_MINOR` on (rule 1029): where the task came from.
  source: workSourceSchema.exactOptional(),
  // With the capability `reply_tasks` (rule 172): the turn that started it, as `run_start` has it.
  turn: id.exactOptional(),
  // With the capability `reply_opener` (rule 172): the message that opened the reply it was started in, as `run_start` has it.
  opener: id.exactOptional(),
  // With the capability `task_record` (rule 322): of an ended task that made a model call, what it took, as counts.
  record: taskRecordSchema.exactOptional(),
  // With the capability `task_kept`: of an ended task that kept files the person still has, how many and their bytes.
  kept: taskKeptSchema.exactOptional(),
  steps: z
    .array(
      z
        .strictObject({
          stepId: id,
          state: z.enum(stepStates),
          label: prose(80),
          at: time,
          kind: z.enum(runStepKinds).exactOptional(),
          site: hostName.exactOptional(),
          // From `STEP_HISTORY_MINOR` on, the step's second line (rule 849), as `run_step` has it from `APPS_MINOR`.
          detail: oneLine(MAX_STEP_DETAIL).exactOptional(),
          // From `STEP_HISTORY_MINOR` on, the whole words of a `steer` or `told` step whose label cut them (rule 790).
          words: prose(MAX_STEP_WROTE).exactOptional(),
          // From `STEP_CALLS_MINOR` on, what the step was given and what came back (rule 849), as `run_step` has them.
          call: oneLine(MAX_STEP_CALL).exactOptional(),
          result: oneLine(MAX_STEP_RESULT).exactOptional(),
        })
        .refine((step) => step.words === undefined || step.kind === "steer" || step.kind === "told" || step.kind === "wrote", {
          message: "whole words only on words that reached the run or a message it wrote",
        })
        .refine(stepWordsFit, { message: "whole words as long as their kind allows" })
        .refine((step) => (step.call === undefined && step.result === undefined) || (step.kind !== "steer" && step.kind !== "told" && step.kind !== "wrote"), {
          message: "a call and its result only on a step the run took",
        }),
    )
    .max(MAX_RUN_DETAIL_STEPS)
    .refine((steps) => distinct(steps.map((step) => step.stepId)), "no step twice"),
  // From `STEP_HISTORY_MINOR` on, whether the run keeps steps older than the oldest this frame holds (rule 849).
  earlier: z.literal(true).exactOptional(),
  outcome: z.enum(runOutcomes).exactOptional(),
  startedAt: time,
  endedAt: time.exactOptional(),
});
// One browser task that ended (rule 638): its own title, how and when it ended, and the sites its page reached, in order.
export const browserTaskSchema = z.strictObject({
  runId: id,
  title: prose(200),
  startedAt: time,
  endedAt: time,
  outcome: z.enum(runOutcomes),
  sites: z
    .array(z.string().refine(isSiteName, "a site's host name"))
    .max(MAX_BROWSER_TASK_SITES)
    .refine((sites) => distinct(sites), "no site twice"),
});
// A page of the person's own activity log (rule 683): the answer to an `activity_list`, newest first, each with its number in the log.
export const activityPageFrameSchema = z
  .strictObject({ type: z.literal("activity_page"), opId: id, events: z.array(activityEntrySchema).max(MAX_ACTIVITY_PAGE), more: z.boolean() })
  .refine((page) => page.events.every((entry, index) => index === 0 || entry.seq < (page.events[index - 1]?.seq ?? 0)), {
    message: "events newest first, none twice",
  });
// The browser tasks that ended most recently (rules 637 and 638): the answer to a `browser_tasks_get`, newest first, read from the runs' sealed records.
export const browserTasksFrameSchema = z.strictObject({
  type: z.literal("browser_tasks"),
  opId: id,
  tasks: z.array(browserTaskSchema).max(MAX_BROWSER_TASKS),
});
// Why a companion's connection wasn't opened (rule 251): a code of the crypto objects spec's or the key release spec's, or `unavailable`.
export const companionRefusedFrameSchema = z.strictObject({ type: z.literal("companion_refused"), code: valueToken(64) });
// The grant a companion's connection was opened under ended (rule 255); the connection then closes.
export const companionEndFrameSchema = z.strictObject({ type: z.literal("companion_end"), reason: z.enum(companionEndReasons) });
// A device's id as `devices` and `device_removed` carry it: 16 bytes in base64url.
const deviceId = z.string().length(22).regex(BASE64URL);
// A full device the pinned head lists, and when your Sylo last took a session intent it signed (rule 256).
const listedDeviceSchema = z.strictObject({ device: deviceId, seen: time.exactOptional() });
// A web login: its grant, the device that signed it, its times and its open connections, and how it ended once it did (rule 256).
const listedLoginSchema = z
  .strictObject({
    grant: opaqueId,
    device: deviceId,
    exp: time,
    first: time,
    last: time.exactOptional(),
    open: z.int().min(0),
    // Capability `companion_where`: the computer the browser said it runs on (the id kept with the grant; the name only while a connection is open, rule 1103).
    machine: id.exactOptional(),
    computer: hostLabel.exactOptional(),
    ended: time.exactOptional(),
    reason: z.enum(companionEndReasons).exactOptional(),
  })
  .refine((login) => login.last === undefined || login.open === 0, { message: "no last close while a connection is open" })
  .refine((login) => (login.ended === undefined) === (login.reason === undefined), { message: "ended exactly with a reason" });
// A browser's companion says which computer it runs on (capability `companion_where`, rule 1103): the id the Sylo app there keeps for the account and the computer's name.
export const companionWhereFrameSchema = z.strictObject({ type: z.literal("companion_where"), machine: id, computer: hostLabel.exactOptional() });
// The device list your Sylo keeps live (rule 256): ids, counts and times, and a name only where a browser said the computer it runs on (rule 1103), never a place.
export const devicesFrameSchema = z.strictObject({
  type: z.literal("devices"),
  // From `HOME_MINOR` on, a computer's Sylo's: where it lives and whether it is reachable (rule 952).
  home: devicesHomeSchema.exactOptional(),
  devices: z
    .array(listedDeviceSchema)
    .max(MAX_LISTED_DEVICES)
    .refine((devices) => distinct(devices.map((listed) => listed.device)), "no device twice"),
  logins: z
    .array(listedLoginSchema)
    .max(MAX_LISTED_LOGINS)
    .refine((logins) => distinct(logins.map((login) => login.grant)), "no grant twice"),
});
// The newest head no longer lists the device whose session intents this connection sent (rule 258); the connection then closes.
export const deviceRemovedFrameSchema = z.strictObject({ type: z.literal("device_removed"), device: deviceId, at: time });
// A vault connection's state (rule 1078): whether it is unlocked and, exactly then, until when the server takes its answers; and why the server refused it
// (the crypto core's code, or `unavailable`), after which it closes.
export const vaultStateFrameSchema = z
  .strictObject({ type: z.literal("vault_state"), unlocked: z.boolean(), until: time.exactOptional() })
  .refine((state) => state.unlocked === (state.until !== undefined), { path: ["until"], message: "until exactly when unlocked" });
export const vaultRefusedFrameSchema = z.strictObject({ type: z.literal("vault_refused"), code: valueToken(48) });
// One to-do (rule 348): a starter of the catalog, whose words the app writes, or a title the person wrote, and whether it is done, when and
// how. A starter id this version's catalog doesn't know is carried as any other.
const todoItemSchema = z
  .strictObject({
    id: z.string().regex(TODO_ID),
    starter: z.string().max(MAX_STARTER_ID).regex(STARTER_ID).exactOptional(),
    title: todoName.exactOptional(),
    // The person's own name for it (rule 611), shown instead of the starter's words or the title; any item may carry one.
    name: todoOwnName.exactOptional(),
    parent: z.string().regex(TODO_ID).exactOptional(),
    addedAt: time,
    state: z.enum(todoStates),
    doneAt: time.exactOptional(),
    by: z.enum(todoBys).exactOptional(),
    // From `WORK_SOURCE_MINOR` on (rule 1030): where the item came from; none on a starter, and absent reads as the conversation, by the person.
    source: workSourceSchema.exactOptional(),
    // Capability `requests` (rule 1173): the record of the contact's card it was made from; its `title` is then the fixed words.
    request: z.string().regex(REQUEST_ID).exactOptional(),
  })
  .refine((item) => (item.starter === undefined) !== (item.title === undefined), { message: "a starter or a title" })
  .refine(
    (item) => (item.state === "done") === (item.doneAt !== undefined && item.by !== undefined) && (item.doneAt === undefined) === (item.by === undefined),
    {
      message: "when and how exactly with done",
    },
  );
// The person's to-do list, to every connection of minor 27 or more (rule 350): the items in the order they were added, the To Do section's order,
// and the starter ids this server offers. Never sent while the list can't be read (rule 357).
export const todosFrameSchema = z
  .strictObject({
    type: z.literal("todos"),
    items: z.array(todoItemSchema).max(MAX_TODO_ITEMS),
    order: z.array(z.string().regex(TODO_ORDER_KEY)).max(MAX_TODO_ORDER).refine(distinct, "no key twice"),
    offered: z.array(z.string().max(MAX_STARTER_ID).regex(STARTER_ID)).max(MAX_STARTERS_OFFERED).refine(distinct, "no id twice"),
  })
  .refine((frame) => todoItemsProblem(frame.items) === undefined, { message: "no id twice, and a parent an item with no parent of its own" });
// What a `todo_op` came to (rule 353): an outcome and a code, never an id.
export const todoResultFrameSchema = z
  .strictObject({ type: z.literal("todo_result"), opId: id, outcome: z.enum(todoOutcomes), code: valueToken(48).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });
// A view of a task in the person's own browser is sealed (the browser-box spec, the sealed view): no relay carries it, so `ice` is empty
// and `sealed` is true, and the stream is the device's signed offer and the extension's reply through the `/view` connection.
export const viewOfferFrameSchema = z
  .strictObject({
    type: z.literal("view_offer"),
    requestId: id,
    runId: id,
    view: id,
    session: opaqueId,
    expires: time,
    ice: z.array(relayServerSchema).max(MAX_VIEW_RELAYS),
    iceExpires: time,
    sealed: z.literal(true).exactOptional(),
    // The extension's signed `hands` grant, base64url (rule 766): public, and only for a sealed view, which the viewer checks against its own chain.
    hands: opaque(MAX_FILL_KEY_TEXT).exactOptional(),
    // A window view of the cloud box (change `box_window_view`): the box sends its window's own pictures on the `/view` connection, so no relay.
    pictures: z.literal(true).exactOptional(),
  })
  .refine((offer) => (offer.sealed === true || offer.pictures === true) === (offer.ice.length === 0), {
    message: "a relay exactly when the view is neither sealed nor of pictures",
  })
  .refine((offer) => offer.sealed !== true || offer.pictures !== true, { message: "a sealed view or a view of pictures, not both" })
  .refine((offer) => offer.hands === undefined || offer.sealed === true, { message: "a grant only with a sealed view" });
export const viewRefusedFrameSchema = z
  .strictObject({ type: z.literal("view_refused"), requestId: id, code: valueToken(48), reason: z.enum(viewRefusedReasons).exactOptional() })
  .refine((refused) => refused.reason === undefined || refused.code === "device_required", { message: "a reason only with device_required" });
export const viewEndFrameSchema = z.strictObject({ type: z.literal("view_end"), view: id, reason: z.enum(viewEndReasons) });
// An origin of the crypto objects spec's rule 124, compared as text: where a sign-in's field is, and its top-level page.
const origin = z
  .string()
  .max(MAX_ORIGIN_LENGTH)
  .refine((text) => isOrigin(text), "an https origin");
// The box's fill id: 16 bytes in base64url (the browser-box spec, rule 79).
const fillId = z.string().length(22).regex(BASE64URL);
const ANSWERED: ReadonlySet<string> = new Set(["filling", "filled", "failed"]);
// A sign-in request (rule 591): every member as it opened, in every state; a code only with `failed`, and `mine` once an answer was taken.
export const signinFrameSchema = z
  .strictObject({
    type: z.literal("signin"),
    requestId: id,
    state: z.enum(signinStates),
    runId: id,
    fill: fillId.exactOptional(),
    key: opaque(MAX_FILL_KEY_TEXT).exactOptional(),
    signed: opaque(MAX_FILL_KEY_TEXT).exactOptional(),
    grant: opaque(MAX_FILL_KEY_TEXT).exactOptional(),
    origin,
    top: origin,
    field: z.enum(signinFields),
    username: z.boolean(),
    expires: time,
    code: valueToken(48).exactOptional(),
    mine: z.literal(true).exactOptional(),
    parts: z.int().min(MIN_CODE_PARTS).max(MAX_CODE_PARTS).exactOptional(),
    mail: z.literal(true).exactOptional(),
    link: z.literal(true).exactOptional(),
  })
  .refine(
    (request) =>
      request.link === true
        ? request.key === undefined && request.signed === undefined && request.grant === undefined
        : (request.key === undefined) === (request.signed !== undefined) && (request.signed === undefined) === (request.grant === undefined),
    { message: "a key, or a signed key with its grant, never both; none for a link" },
  )
  .refine((request) => (request.fill === undefined) === (request.link === true), { message: "a fill exactly when the request is no link" })
  .refine((request) => request.link !== true || (request.field === "code" && request.mail === true && request.parts === undefined), {
    message: "a link is a code's field, emailed, with no parts",
  })
  .refine((request) => (request.state === "failed") === (request.code !== undefined), { message: "a code exactly with failed" })
  .refine((request) => request.mine === undefined || ANSWERED.has(request.state), { message: "mine only once an answer was taken" })
  .refine((request) => request.field === "password" || !request.username, { message: "a code's page has no username field" })
  .refine((request) => request.field === "code" || (request.parts === undefined && request.mail === undefined), {
    message: "parts and mail only on a code's request",
  });
// From 1.64 (rule 739): where the server's look for an emailed code stands, to every full device's connection a request goes to.
export const signinMailServerFrameSchema = z.strictObject({ type: z.literal("signin_mail"), requestId: id, state: z.enum(signinMailStates) });
// A payment request (rule 655): every member as it opened, in every state; a reason exactly with `handed` and `failed`, and `mine` once an
// approval was taken.
const PAY_REASONED: ReadonlySet<string> = new Set(["handed", "failed"]);
/** The most times a task's offer of one checkout is counted: far past any task, so the count is a number a device can hold. */
const PAY_ASKED_MOST = 1_000_000;
const PAY_MINE: ReadonlySet<string> = new Set(["approved", "paying", "paid", "submitted", "refused", "handed", "failed"]);
export const payFrameSchema = z
  .strictObject({
    type: z.literal("pay"),
    requestId: id,
    state: z.enum(payStates),
    runId: id,
    top: origin,
    merchant: z.string().regex(MERCHANT),
    amount: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
    currency: z.string().regex(CURRENCY),
    recogniser: valueToken(32),
    host: z.string().refine((text) => isHost(text), "a host"),
    ship: prose(500)
      .refine((text) => !CONTROL_BUT_LINE_FEED.test(text), "no control character but a line feed")
      .exactOptional(),
    expires: time,
    reason: valueToken(48).exactOptional(),
    // From 1.67 (rule 755): the request this follow-up follows, for the same purchase.
    follows: id.exactOptional(),
    // From 1.160 (rule 1001): how many times the task offered this checkout (from 2, a first ask carries none), and that the Chrome's link is away.
    asked: z.int().min(2).max(PAY_ASKED_MOST).exactOptional(),
    link: z.literal("away").exactOptional(),
    // From 1.177 (rule 1001): when the earlier purchase this one repeats ended, as the server knows it.
    repeat: time.exactOptional(),
    mine: z.literal(true).exactOptional(),
  })
  .refine((request) => PAY_REASONED.has(request.state) === (request.reason !== undefined), { message: "a reason exactly with handed and failed" })
  .refine((request) => request.mine === undefined || PAY_MINE.has(request.state), { message: "mine only once an approval was taken" });
// The held request, to the approving device alone (rule 659), and the server's refusal of an approval (rule 658).
export const payRequestFrameSchema = z.strictObject({
  type: z.literal("pay_request"),
  requestId: id,
  method: z.string().regex(PAY_METHOD),
  url: z.string().min(1).max(2048),
  headers: payHeaders,
  body: payBody.exactOptional(),
});
export const payRefusedFrameSchema = z.strictObject({ type: z.literal("pay_refused"), requestId: id, code: valueToken(48) });
export const payStopFrameSchema = z.strictObject({ type: z.literal("pay_stop"), on: z.boolean(), at: time });
// To a companion, which holds no card (rule 747): that a payment request waits on the person's phone, as it stands, and nothing of what it pays.
export const payWaitingFrameSchema = z.strictObject({ type: z.literal("pay_waiting"), requestId: id, runId: id, state: z.enum(payStates), expires: time });
// What a `keeping_set` came to (rule 158): an outcome and a code, never anything of the setting.
export const keepingResultFrameSchema = z
  .strictObject({ type: z.literal("keeping_result"), opId: id, outcome: z.enum(keepingOutcomes), code: valueToken(48).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });
// What a `greet` came to (rule 215): an outcome and a code, never anything of the greeting.
export const greetingResultFrameSchema = z
  .strictObject({ type: z.literal("greeting_result"), opId: id, outcome: z.enum(greetingOutcomes), code: valueToken(48).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });
// The feed, content-free (rule 327): the store's marker, how many posts are kept, a time that stands for the latest change to them, and on a
// frame that follows a change the `changed` before it; whether an update is going now; and when the last one began.
export const feedFrameSchema = z.strictObject({
  type: z.literal("feed"),
  store: id,
  count: z.int().min(0),
  changed: time,
  after: time.exactOptional(),
  generating: z.boolean(),
  lastAt: time.exactOptional(),
  /** From capability `feed_end`: how the update that began at `lastAt` ended, told once it has and until another begins (rule 330). */
  ended: z.enum(feedEnds).exactOptional(),
});
// The brief the feed is written from (rule 327), in the person's words or the starting one.
export const feedBriefFrameSchema = z.strictObject({ type: z.literal("feed_brief"), brief: feedBriefWireSchema });
// In the feed's order (rules 328 and 481): by place, greatest first, then by id, each lower than the one before.
const feedOrdered = (posts: readonly { readonly createdAt: string; readonly place?: number | undefined; readonly id: string }[]) =>
  posts.every((post, index) => {
    const before = posts[index - 1];
    return before === undefined || postPlace(post) < postPlace(before) || (postPlace(post) === postPlace(before) && post.id < before.id);
  });
export const feedPageFrameSchema = z
  .strictObject({
    type: z.literal("feed_page"),
    requestId: id,
    posts: z
      .array(feedWirePostSchema)
      .max(MAX_FEED_POSTS)
      .refine((posts) => feedOrdered(posts) && new Set(posts.map((post) => post.id)).size === posts.length, "newest first, none repeated"),
    more: z.boolean(),
    store: id.exactOptional(),
    code: valueToken(48).exactOptional(),
  })
  .refine((page) => (page.code === undefined ? page.store !== undefined : page.store === undefined && page.posts.length === 0 && !page.more), {
    message: "a page of a store, or a code and nothing else",
  });
// A post made, changed or deleted (rule 329): a deleted one holds its id and when, and nothing it held.
export const feedPostFrameSchema = z.strictObject({ type: z.literal("feed_post"), post: z.union([feedWirePostSchema, feedGoneSchema]) });
// One picture's bytes (rule 484), word that it is not kept any more (`gone`), or that it cannot be given now (`busy`: no keys, or the connection's
// minute is used up; ask again later). The mime type is `mime`, as `type` names the frame.
export const feedMediaFrameSchema = z
  .strictObject({
    type: z.literal("feed_media"),
    id: feedPostId,
    mime: z.literal("image/webp").exactOptional(),
    data: z.string().max(MAX_FEED_MEDIA_TEXT).regex(BASE64URL).exactOptional(),
    gone: z.literal(true).exactOptional(),
    busy: z.literal(true).exactOptional(),
  })
  .refine(
    (media) => {
      const bytes = media.mime !== undefined && media.data !== undefined && media.gone === undefined && media.busy === undefined;
      const none = media.mime === undefined && media.data === undefined;
      return bytes || (none && (media.gone === true) !== (media.busy === true));
    },
    { message: "the picture's type and bytes, or gone, or busy" },
  );
// What became of a part of an attachment (rule 550): taken (`part`, with how many are held), kept (`done`, with what your Sylo found it to be), or refused with
// a code. Ids, counts and a code, never a name or a byte, so the server may remember it in the clear.
export const attachResultFrameSchema = z
  .strictObject({
    type: z.literal("attach_result"),
    opId: id,
    attach: attachId,
    outcome: z.enum(attachOutcomes),
    code: z.enum(attachCodes).exactOptional(),
    received: z.int().min(1).exactOptional(),
    kind: z.enum(attachKinds).exactOptional(),
    mime: attachMime.exactOptional(),
    size: z.int().min(1).max(ATTACH_LIMITS.perFileBytes).exactOptional(),
    w: z.int().min(1).max(16_384).exactOptional(),
    h: z.int().min(1).max(16_384).exactOptional(),
    pages: z.int().min(1).max(100_000).exactOptional(),
  })
  .refine(
    (result) => {
      const done = result.outcome === "done";
      const picture = result.w !== undefined && result.h !== undefined && result.kind === "image";
      return (
        (result.outcome === "refused") === (result.code !== undefined) &&
        (result.outcome === "part") === (result.received !== undefined) &&
        done === (result.kind !== undefined && result.mime !== undefined && result.size !== undefined) &&
        (result.w === undefined) === (result.h === undefined) &&
        (result.w === undefined || picture) &&
        (result.pages === undefined || (done && result.kind === "file"))
      );
    },
    { message: "the members don't match the outcome" },
  );
// One attachment's bytes or words (rule 556), word that it is gone, or that it cannot be given now (`busy`: no keys, or the connection's minute is used up),
// or that it has nothing of that view (`unavailable`: a thumbnail of a file, the words of a picture, a file read as nothing).
export const attachBodyFrameSchema = z
  .strictObject({
    type: z.literal("attach_body"),
    id: attachId,
    view: z.enum(attachViews),
    mime: z.literal("image/webp").exactOptional(),
    data: z
      .string()
      .max(Math.ceil((ATTACH_LIMITS.keptBytes * 4) / 3) + 4)
      .regex(BASE64URL)
      .exactOptional(),
    text: z
      .string()
      .max(MAX_ATTACH_TEXT * 4)
      .refine((words) => words.isWellFormed() && [...words].length <= MAX_ATTACH_TEXT)
      .exactOptional(),
    gone: z.literal(true).exactOptional(),
    busy: z.literal(true).exactOptional(),
    unavailable: z.literal(true).exactOptional(),
  })
  .refine(
    (body) => {
      const picture = body.mime !== undefined && body.data !== undefined && body.text === undefined && body.view !== "text";
      const words = body.text !== undefined && body.mime === undefined && body.data === undefined && body.view === "text";
      const none = body.mime === undefined && body.data === undefined && body.text === undefined;
      const flags = [body.gone, body.busy, body.unavailable].filter((flag) => flag === true).length;
      return flags === 0 ? picture || words : none && flags === 1;
    },
    { message: "the picture, the words, or exactly one of gone, busy and unavailable" },
  );
// What a feed op came to (rule 332).
export const feedResultFrameSchema = z
  .strictObject({
    type: z.literal("feed_result"),
    opId: id,
    outcome: z.enum(feedOutcomes),
    code: valueToken(48).exactOptional(),
    started: z.boolean().exactOptional(),
    why: z.enum(feedWhys).exactOptional(),
    nextAt: time.exactOptional(),
  })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" })
  .refine((result) => result.outcome === "done" || (result.started === undefined && result.why === undefined && result.nextAt === undefined), {
    message: "an answer to an update only when done",
  })
  .refine((result) => (result.started === false) === (result.why !== undefined), { message: "a reason exactly with an update not started" })
  .refine((result) => result.nextAt === undefined || result.why === "fresh" || result.why === "too_soon", {
    message: "a time only with fresh or too soon",
  });
// Where the guided start stands (rule 285): two states and nothing else, so it holds no words.
export const onboardingFrameSchema = z.strictObject({
  type: z.literal("onboarding"),
  email: z.enum(onboardingEmailStates),
  import: z.enum(onboardingImportStates),
  // With the capability `opening_place`: where the place step stands, present only when this start asks where the person is based.
  place: z.enum(onboardingPlaceStates).exactOptional(),
});
// What an `onboarding_answer` came to (rule 290): an outcome and a code.
export const onboardingResultFrameSchema = z
  .strictObject({ type: z.literal("onboarding_result"), opId: id, outcome: z.enum(onboardingOutcomes), code: valueToken(48).exactOptional() })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" });
// Your Sylo's record, a page at a time, with how it stands now (rules 167 to 169): content-free, so it is answered with or without keys.
export const diagnosticsFrameSchema = z.strictObject({
  type: z.literal("diagnostics"),
  requestId: id,
  serverMinor: z.int().min(DIAGNOSTICS_MINOR),
  version: diagnosticsCode.exactOptional(),
  model: z.boolean(),
  keys: z.enum(diagnosticsKeys),
  approvals: z.int().min(0),
  routineCards: z.int().min(0),
  routines: z.int().min(0).max(MAX_ROUTINES),
  entries: z
    .array(diagnosticsEntrySchema)
    .max(MAX_DIAGNOSTICS_ENTRIES)
    .refine((entries) => strictlyIncreasing(entries.map((entry) => -entry.n)), "newest first, none repeated"),
  more: z.boolean(),
});
const artifactId = z.string().regex(ARTIFACT_ID);
// A device asks for the documents your Sylo wrote, newest change first, a page at a time (rule 434). The answer is one `artifacts_page`.
export const artifactsListFrameSchema = z.strictObject({ type: z.literal("artifacts_list"), requestId: id, cursor: artifactCursor.exactOptional() });
// A device asks for one document's body (rule 436). `have` is the version it holds; the answer is one `artifact_body`.
export const artifactGetFrameSchema = z.strictObject({ type: z.literal("artifact_get"), requestId: id, id: artifactId, have: z.int().min(1).exactOptional() });
// The person deletes a document, for good (rule 439), or keeps it (rule 440). Each is answered by one `artifact_result`.
export const artifactDeleteFrameSchema = z.strictObject({ type: z.literal("artifact_delete"), opId: id, id: artifactId });
export const artifactKeepFrameSchema = z.strictObject({ type: z.literal("artifact_keep"), opId: id, id: artifactId, kept: z.boolean() });
// A document written or changed, to every connection of the person with keys (rule 433), and one gone (rule 439).
export const artifactFrameSchema = z.strictObject({ type: z.literal("artifact"), artifact: artifactRefSchema });
export const artifactGoneFrameSchema = z.strictObject({ type: z.literal("artifact_gone"), id: artifactId });
export const artifactsPageFrameSchema = z
  .strictObject({
    type: z.literal("artifacts_page"),
    requestId: id,
    artifacts: z.array(artifactRefSchema).max(MAX_ARTIFACT_PAGE),
    next: artifactCursor.exactOptional(),
    code: z.enum(artifactCodes).exactOptional(),
  })
  .refine((page) => artifactPageProblem(page.artifacts) === undefined, { message: "newest change first, none twice" })
  .refine((page) => page.code === undefined || (page.artifacts.length === 0 && page.next === undefined), { message: "a code and nothing else" });
// One document's body, whole (rule 437): its text, or `unchanged` when the client holds the version, or a code.
export const artifactBodyFrameSchema = z
  .strictObject({
    type: z.literal("artifact_body"),
    requestId: id,
    id: artifactId,
    version: z.int().min(1).exactOptional(),
    format: z.enum(artifactFormats).exactOptional(),
    text: z
      .string()
      .refine((text) => text.isWellFormed())
      .exactOptional(),
    bytes: z.int().min(0).max(MAX_ARTIFACT_BYTES).exactOptional(),
    unchanged: z.literal(true).exactOptional(),
    code: z.enum(artifactCodes).exactOptional(),
  })
  .refine(
    (body) => {
      const whole = body.version !== undefined && body.format !== undefined && body.text !== undefined && body.bytes !== undefined;
      const same = body.version !== undefined && body.unchanged === true;
      const refused = body.code !== undefined;
      const members =
        (body.version === undefined ? 0 : 1) + (body.format === undefined ? 0 : 1) + (body.text === undefined ? 0 : 1) + (body.bytes === undefined ? 0 : 1);
      if (refused) {
        return members === 0 && body.unchanged === undefined;
      }
      return whole ? body.unchanged === undefined : same && members === 1;
    },
    { message: "the body whole, or unchanged with its version, or a code and nothing else" },
  )
  .refine((body) => body.text === undefined || utf8Length(body.text) === body.bytes, { message: "bytes is the UTF-8 size of the text" });
export const artifactResultFrameSchema = z
  .strictObject({
    type: z.literal("artifact_result"),
    opId: id,
    outcome: z.enum(artifactOutcomes),
    code: z.enum(artifactResultCodes).exactOptional(),
    artifact: artifactRefSchema.exactOptional(),
  })
  .refine((result) => (result.outcome === "refused") === (result.code !== undefined), { message: "a code exactly with refused" })
  .refine((result) => result.artifact === undefined || result.outcome === "done", { message: "a document only with done" });
// A message as `messages_page` carries it (rule 390): the members of a `message` frame but `type` and `thread` (the request names it); `turn` only for a connection
// that speaks `page_turns`.
export const aroundMessageSchema = z.discriminatedUnion("from", [
  z
    .strictObject({
      seq,
      at: time,
      from: z.literal("person"),
      text: wordsOrNone(MAX_TEXT),
      clientMessageId: id,
      runId: id.exactOptional(),
      cardId: id.exactOptional(),
      // From `ATTACH_MINOR` on, the pictures and files it carries (rule 547); the words may then be empty.
      attachments: messageAttachmentsSchema.exactOptional(),
      // From `REPLY_MINOR` on, the message it answers (rule 641).
      replyTo: toldReplyToSchema.exactOptional(),
      // With the capability `slack_via`: as a `message` frame carries it.
      via: z.literal("slack").exactOptional(),
    })
    .refine((message) => message.text !== "" || message.attachments !== undefined, { path: ["text"], message: "words, or attachments" }),
  z.strictObject({
    seq,
    at: time,
    from: z.literal("sylo"),
    text: prose(MAX_TEXT),
    messageId: id,
    runId: id.exactOptional(),
    // With the capability `page_turns`, the name of the turn that wrote it (rule 172), as a `message` frame carries it; not on a run's message.
    turn: id.exactOptional(),
    // With the capability `reply_opener` (rule 172), on a run's message: the message that opened the reply the run was started in.
    opener: id.exactOptional(),
    // With the capability `import_status`: on the message that ends an import, the import's source.
    source: sourceId.exactOptional(),
    artifacts: messageArtifactsSchema.exactOptional(),
  }),
]);
/** One message of a `messages_page`. */
export type AroundMessage = z.infer<typeof aroundMessageSchema>;
// What `messages_around` read (rules 389 to 392): the messages in order of `seq`, whether the one asked for is among them, and whether the
// thread holds more on either side; or a code and nothing else.
export const messagesPageFrameSchema = z
  .strictObject({
    type: z.literal("messages_page"),
    requestId: id,
    messages: z
      .array(aroundMessageSchema)
      .max(2 * MAX_AROUND + 1)
      .refine((messages) => strictlyIncreasing(messages.map((message) => message.seq)), "oldest first, none repeated")
      .refine((messages) => codePoints(messages.map((message) => message.text)) <= MAX_AROUND_TEXT, "the page fits a frame"),
    found: z.boolean(),
    moreBefore: z.boolean(),
    moreAfter: z.boolean(),
    code: valueToken(48).exactOptional(),
  })
  .refine((page) => page.code === undefined || (page.messages.length === 0 && !page.found && !page.moreBefore && !page.moreAfter), {
    message: "a code and nothing else",
  })
  .refine((page) => !page.found || page.messages.length > 0, { message: "found means the message is there" });
// Why a take did not become a message (rule 528), on the connection that sent it alone.
export const voiceResultFrameSchema = z.strictObject({ type: z.literal("voice_result"), clientMessageId: id, code: z.enum(voiceResultCodes) });
// The words of a take sent as a draft (rule 789), on the connection that sent it alone: what the provider wrote, put right by the person's custom
// words, for the person to read and edit. No message is made and nothing is kept.
export const voiceTextFrameSchema = z.strictObject({
  type: z.literal("voice_text"),
  clientMessageId: id,
  text: prose(MAX_TEXT),
});
// A clip, one part at a time, or why not (rules 532 to 534), on the connection that asked alone.
export const voiceAudioFrameSchema = z
  .strictObject({
    type: z.literal("voice_audio"),
    requestId: id,
    clip: id,
    part: z.int().min(1).max(MAX_VOICE_PARTS).exactOptional(),
    parts: z.int().min(1).max(MAX_VOICE_PARTS).exactOptional(),
    format: z.enum(voiceFormats).exactOptional(),
    data: z.string().min(1).max(MAX_VOICE_DATA).regex(BASE64URL).exactOptional(),
    code: z.enum(voiceAudioCodes).exactOptional(),
  })
  .refine(
    (frame) => {
      const whole = frame.part !== undefined && frame.parts !== undefined && frame.format !== undefined && frame.data !== undefined;
      const none = frame.part === undefined && frame.parts === undefined && frame.format === undefined && frame.data === undefined;
      return frame.code === undefined ? whole && (frame.part ?? 0) <= (frame.parts ?? 0) : none;
    },
    { message: "a part and nothing else, or a code and nothing else" },
  );
// Where a hit's words are found in its excerpt (rule 513): code point offsets, each mark ending after it starts and before the next starts.
const searchMarks = z
  .array(z.tuple([z.int().min(0), z.int().min(1)]))
  .min(1)
  .max(MAX_SEARCH_MARKS)
  .refine((marks) => marks.every(([start, end], index) => start < end && (index === 0 || (marks[index - 1]?.[1] ?? 0) < start)), {
    message: "in order, apart",
  });
// One message that holds the query's words (rules 512 and 513): where it is, who wrote it, and an excerpt around the words with them marked.
export const searchHitSchema = z
  .strictObject({
    seq,
    at: time,
    from: z.enum(["person", "sylo"]),
    thread: id.exactOptional(),
    excerpt: z
      .string()
      .min(1)
      .max(2 * MAX_SEARCH_EXCERPT)
      .refine(
        (excerpt) => excerpt.isWellFormed() && codePoints([excerpt]) <= MAX_SEARCH_EXCERPT && !CONTROL.test(excerpt) && !WHITE_SPACE_AT_ENDS.test(excerpt),
        "one line of up to 160 code points",
      ),
    marks: searchMarks,
  })
  .refine((hit) => (hit.marks.at(-1)?.[1] ?? 0) <= codePoints([hit.excerpt]), { message: "marks within the excerpt" });
/** One hit of a `search_page`. */
export type SearchHit = z.infer<typeof searchHitSchema>;
// A page's picture, whole (rule 619): the page's key and a small square JPEG in base64url. Replaces the one the page had. For a page your Sylo has
// not written yet, the `subject` of the notes it will be made from takes the place of the key: your Sylo makes the page then (rule 619).
export const picturePutFrameSchema = z
  .strictObject({
    type: z.literal("picture_put"),
    key: z.string().regex(PICTURE_KEY).exactOptional(),
    subject: noteSubject.exactOptional(),
    data: z.string().min(1).max(MAX_PICTURE_DATA).regex(BASE64URL),
  })
  .refine((put) => (put.key === undefined) !== (put.subject === undefined), { message: "a key or a subject: one of them" });
// A page's picture taken away, so the page shows its own mark again (rule 620).
export const pictureRemoveFrameSchema = z.strictObject({ type: z.literal("picture_remove"), key: z.string().regex(PICTURE_KEY) });
// The pictures a device asks for by key (rule 621): the ones the sync's `pictures` told it of that it doesn't hold, or holds an older version of.
export const pictureGetFrameSchema = z.strictObject({
  type: z.literal("picture_get"),
  keys: z
    .array(z.string().regex(PICTURE_KEY))
    .min(1)
    .max(MAX_PICTURE_GET)
    .refine((keys) => new Set(keys).size === keys.length, { message: "a key once" }),
});
// A page's picture as the Sylo holds it (rule 622): `data` with its `version` while it has one, nothing once it has none, or why a `picture_put`
// was not kept (rule 623). Told to every connection as a picture changes, and to the one that asks (`picture_get`) for each it names.
export const pictureFrameSchema = z
  .strictObject({
    type: z.literal("picture"),
    key: z.string().regex(PICTURE_KEY).exactOptional(),
    // a refusal of a `picture_put` that named a subject, not a key (rule 619), says which
    subject: noteSubject.exactOptional(),
    version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).exactOptional(),
    data: z.string().min(1).max(MAX_PICTURE_DATA).regex(BASE64URL).exactOptional(),
    code: z.enum(pictureRefusals).exactOptional(),
  })
  .refine((frame) => (frame.key === undefined) === (frame.subject !== undefined), { message: "a key, or a subject with a code" })
  .refine((frame) => frame.subject === undefined || frame.code !== undefined, { message: "a subject comes with a code" })
  .refine((frame) => (frame.data === undefined) === (frame.version === undefined), { message: "a picture and its version come together" })
  .refine((frame) => frame.data === undefined || frame.code === undefined, { message: "a picture or a code, not both" });
// Which pictures the Sylo holds, and which version of each (rule 621): in every sync, instead of the pictures themselves, so a device that holds one
// at that version asks for nothing. A version only grows for a page, and begins again only once its picture was taken away.
export const picturesFrameSchema = z.strictObject({
  type: z.literal("pictures"),
  held: z
    .array(z.strictObject({ key: z.string().regex(PICTURE_KEY), version: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) }))
    .max(MAX_PICTURES)
    .refine((held) => new Set(held.map((one) => one.key)).size === held.length, { message: "a key once" }),
});
// A read of the person's Sparks (rule 576): nothing but the request's id. Not an op: the answer names its `requestId`.
// `breakdown` (from minor 106, rule 932) asks for the week by category as well; absent, the answer is as it always was.
export const sparksGetFrameSchema = z.strictObject({ type: z.literal("sparks_get"), requestId: id, breakdown: z.literal(true).exactOptional() });
// What `messages_search` found (rules 512 to 514): up to 30 hits, newest first, and where to go on from; or a code and nothing else.
export const searchPageFrameSchema = z
  .strictObject({
    type: z.literal("search_page"),
    requestId: id,
    hits: z
      .array(searchHitSchema)
      .max(MAX_SEARCH_HITS)
      .refine((hits) => strictlyIncreasing(hits.map((hit) => hit.seq).reverse()), "newest first, none repeated"),
    next: seq.exactOptional(),
    code: valueToken(48).exactOptional(),
  })
  .refine((page) => page.code === undefined || (page.hits.length === 0 && page.next === undefined), { message: "a code and nothing else" })
  .refine((page) => page.next === undefined || page.next <= (page.hits.at(-1)?.seq ?? page.next), { message: "next at or below the last hit" });
// The person's week of Sparks (rules 577 to 580): the plan, the Sparks the work has used in the window now running and the plan gives a window, and
// when the window ends and they renew. Numbers alone, whole: `used` may pass `limit` by what the last call cost.
// `breakdown` (from minor 106, rules 932 and 933) is the window's Sparks by category: the categories that used any, largest first, each once, and they add up
// to `used` exactly. Numbers and category names from the fixed set; no message, query, name or id.
export const sparksBreakdownSchema = z
  .array(z.strictObject({ category: z.enum(sparksRows), sparks: z.int().min(1).max(Number.MAX_SAFE_INTEGER) }))
  .max(sparksRows.length)
  .refine((rows) => new Set(rows.map((row) => row.category)).size === rows.length, { message: "each category once" })
  .refine((rows) => rows.every((row, index) => index === 0 || (rows[index - 1]?.sparks ?? 0) >= row.sparks), { message: "largest first" });
// `byApp` (from `SPARKS_APPS_MINOR`, rule 933) is the `apps` row shared out: each Hub app that used any of the week's Sparks, by its id, largest first, each once, adding up
// to that row exactly; it is there when the row is and never otherwise. Whole Sparks and the ids of the person's own apps, which `apps` already tells them.
export const sparksByAppSchema = z
  .array(z.strictObject({ app: appId, sparks: z.int().min(1).max(Number.MAX_SAFE_INTEGER) }))
  .max(MAX_APPS)
  .refine((rows) => new Set(rows.map((row) => row.app)).size === rows.length, { message: "each app once" })
  .refine((rows) => rows.every((row, index) => index === 0 || (rows[index - 1]?.sparks ?? 0) >= row.sparks), { message: "largest first" });
export const sparksFrameSchema = z
  .strictObject({
    type: z.literal("sparks"),
    requestId: id,
    plan: z.enum(sparksPlans),
    used: z.int().min(0).max(Number.MAX_SAFE_INTEGER),
    limit: z.int().min(1).max(Number.MAX_SAFE_INTEGER),
    renews: time,
    breakdown: sparksBreakdownSchema.exactOptional(),
    byApp: sparksByAppSchema.exactOptional(),
  })
  .refine((frame) => frame.breakdown === undefined || frame.breakdown.reduce((sum, row) => sum + row.sparks, 0) === frame.used, {
    message: "the breakdown adds up to used",
  })
  .refine(
    (frame) => {
      const row = frame.breakdown?.find((each) => each.category === "apps")?.sparks;
      return frame.byApp === undefined ? row === undefined : row === frame.byApp.reduce((sum, each) => sum + each.sparks, 0);
    },
    { message: "byApp adds up to the apps row, and each is there with the other" },
  );
// Content-free: how many pages, a time that stands for the latest change to them, and the marker of the store (rules 138 and 187).
export const pagesFrameSchema = z.strictObject({
  type: z.literal("pages"),
  store: id,
  count: z.int().min(0),
  changed: time,
  after: time.exactOptional(),
});
/** A page as a list and a `page` frame carry it (rule 188): who and what it is, and how long its article is, without a word of it. */
export const listedPageSchema = z.strictObject(pageLineMembers).refine((page) => page.importanceBy === undefined || page.importance !== undefined, {
  message: "importanceBy only with importance",
});
// Most recently changed first: by `at`, then by id, each lower than the one before (rule 188).
const recencyOrdered = (pages: readonly { readonly at: number; readonly page: string }[]) =>
  pages.every((page, index) => {
    const before = pages[index - 1];
    return before === undefined || page.at < before.at || (page.at === before.at && page.page < before.page);
  });
export const pagesPageFrameSchema = z
  .strictObject({
    type: z.literal("pages_page"),
    requestId: id,
    pages: z
      .array(listedPageSchema)
      .max(MAX_PAGE_LINES)
      .refine((pages) => recencyOrdered(pages) && new Set(pages.map((page) => page.page)).size === pages.length, "most recently changed first, none repeated"),
    more: z.boolean(),
    store: id.exactOptional(),
    code: valueToken(48).exactOptional(),
  })
  .refine((page) => (page.code === undefined ? page.store !== undefined : page.store === undefined && page.pages.length === 0 && !page.more), {
    message: "a page of a store, or a code and nothing else",
  });
// A page changed, or went (rule 190): every connection is told, without the article; a removed page holds its id, the version its removal
// took and when, and nothing of what it held.
export const pageFrameSchema = z
  .strictObject({
    type: z.literal("page"),
    page: pageId,
    version: pageVersion,
    gone: time.exactOptional(),
    address: pageAddress.exactOptional(),
    title: pageTitle.exactOptional(),
    by: z.enum(noteAuthors).exactOptional(),
    at: time.exactOptional(),
    size: z.int().min(0).max(MAX_ARTICLE_BYTES).exactOptional(),
    importance: percent.exactOptional(),
    importanceBy: z.literal("you").exactOptional(),
  })
  .refine(
    (frame) => {
      const { type: _, gone, ...line } = frame;
      return gone === undefined ? listedPageSchema.safeParse(line).success : Object.keys(line).length === 2;
    },
    { message: "a page whole, or one that went and nothing of it" },
  );
// One page whole, to the connection that asked (rule 189), or after an edit or a removal refused with `changed`, the page as it is now
// (rule 191): answering one `requestId` or one `opId`. A request your Sylo couldn't answer carries a code instead, and nothing else.
const pageArticleMembers = {
  store: id,
  page: pageId,
  address: pageAddress,
  title: pageTitle,
  article,
  version: pageVersion,
  by: z.enum(noteAuthors),
  at: time,
  pins: z.int().min(0),
  conflicts: z.int().min(0),
};
const pageArticleWhole = z.strictObject(pageArticleMembers);
export const pageArticleFrameSchema = z
  .strictObject({
    type: z.literal("page_article"),
    requestId: id.exactOptional(),
    opId: id.exactOptional(),
    code: valueToken(48).exactOptional(),
    store: id.exactOptional(),
    page: pageId.exactOptional(),
    address: pageAddress.exactOptional(),
    title: pageTitle.exactOptional(),
    article: article.exactOptional(),
    version: pageVersion.exactOptional(),
    by: z.enum(noteAuthors).exactOptional(),
    at: time.exactOptional(),
    pins: z.int().min(0).exactOptional(),
    conflicts: z.int().min(0).exactOptional(),
  })
  .refine(
    (answer) => {
      const { type: _, requestId, opId, code, ...page } = answer;
      if ((requestId === undefined) === (opId === undefined)) {
        return false;
      }
      return code === undefined ? pageArticleWhole.safeParse(page).success : requestId !== undefined && Object.keys(page).length === 0;
    },
    { message: "a page whole answering a request or an op, or a request's code and nothing else" },
  );
// What an edit or a removal came to (rule 191): ids, numbers and codes, never a word of a page, so your Sylo may remember it in the clear.
export const pageResultFrameSchema = z
  .strictObject({
    type: z.literal("page_result"),
    opId: id,
    outcome: z.enum(noteOutcomes),
    code: valueToken(48).exactOptional(),
    page: pageId.exactOptional(),
    version: pageVersion.exactOptional(),
    long: z.literal(true).exactOptional(),
    line: z.int().min(1).exactOptional(),
    ref: z.string().regex(CITATION_REF).exactOptional(),
  })
  .refine(
    (result) =>
      result.outcome === "done"
        ? result.code === undefined && result.page !== undefined && result.version !== undefined && result.line === undefined && result.ref === undefined
        : result.code !== undefined && result.page === undefined && result.version === undefined && result.long === undefined,
    { message: "the members don't match the outcome" },
  );

// Your Sylo changed a page in a turn of the conversation (rules 201 to 203): the receipt a client may show under the reply, after the `page`
// frame that told the change. Ids, numbers and fixed words, never a word of the page: the page's line is in its `page` frame, and what a
// write proposed where the person's pins held it reaches the model alone, never a device.
export const pageReceiptChanges = ["made", "written", "forgotten"] as const;
export const pageReceiptFrameSchema = z
  .strictObject({
    type: z.literal("page_receipt"),
    page: pageId,
    version: pageVersion,
    change: z.enum(pageReceiptChanges),
    cause: z.literal("turn"),
    turn: id.exactOptional(),
    thread: id.exactOptional(),
    seq: seq.exactOptional(),
    held: z.int().min(1).exactOptional(),
  })
  .refine((receipt) => receipt.change !== "forgotten" || receipt.held === undefined, { message: "a page forgotten was held to nothing" });

type ReceiptMembers = {
  readonly target: string;
  readonly change: string;
  readonly version?: number | undefined;
  readonly standing: (typeof receiptStandings)[number];
  readonly held?: number | undefined;
  readonly shown?: Record<string, unknown> | undefined;
};

// A note's card (rules 861 and 862): its number, the version the change took it to, and, only while it reads so now, the note as the `note` frame
// tells it, with nothing a change of it holds.
function noteReceiptHolds({ target, change, version, standing, held, shown }: ReceiptMembers): boolean {
  if (!(RECEIPT_CHANGES.note as readonly string[]).includes(change) || !/^[1-9][0-9]{0,14}$/.test(target) || version === undefined || held !== undefined) {
    return false;
  }
  if (shown === undefined) {
    return true;
  }
  const frame = "type" in shown ? undefined : noteFrameSchema.safeParse({ type: "note", ...shown });
  return (
    standing === "current" &&
    change !== "forgot" &&
    frame?.success === true &&
    frame.data.note === Number(target) &&
    frame.data.version === version &&
    frame.data.gone === undefined &&
    frame.data.cause === undefined &&
    frame.data.was === undefined
  );
}

// A page's card (rules 861 and 862): its id, the version the change took it to, how many places held it, and, while it is kept, its line.
function pageReceiptHolds({ target, change, version, standing, held, shown }: ReceiptMembers): boolean {
  if (!(RECEIPT_CHANGES.page as readonly string[]).includes(change) || !PAGE_ID.test(target) || version === undefined) {
    return false;
  }
  if (held !== undefined && change === "forgotten") {
    return false;
  }
  if (shown === undefined) {
    return true;
  }
  const frame = "type" in shown ? undefined : pageFrameSchema.safeParse({ type: "page", ...shown });
  return (
    change !== "forgotten" &&
    standing !== "gone" &&
    frame?.success === true &&
    frame.data.page === target &&
    frame.data.gone === undefined &&
    (standing !== "current" || frame.data.version === version)
  );
}

// A receipt your Sylo's reply left, told again in a sync (rules 860 to 866), and, for a to-do or a reminder, told live under the reply when the change
// commits (rule 1011). Ids, numbers and fixed words; `shown` is what the `note` or `page` frame of the target holds, and only where its standing and change
// allow (rule 862); for a to-do or a reminder it is the words of the card and the count (./todo-receipts).
export const receiptFrameSchema = z
  .strictObject({
    type: z.literal("receipt"),
    kind: valueToken(24),
    target: z.string().regex(RECEIPT_TARGET),
    change: valueToken(24),
    version: z.int().min(1).exactOptional(),
    at: time,
    turn: id,
    thread: id.exactOptional(),
    seq: seq.exactOptional(),
    standing: z.enum(receiptStandings),
    held: z.int().min(1).exactOptional(),
    shown: z.record(z.string(), z.unknown()).exactOptional(),
  })
  .refine(
    (receipt) => {
      if (receipt.kind === "note") {
        return noteReceiptHolds(receipt);
      }
      if (receipt.kind === "page") {
        return pageReceiptHolds(receipt);
      }
      if (receipt.kind === "todo") {
        return todoReceiptHolds(receipt);
      }
      if (receipt.kind === "reminder") {
        return reminderReceiptHolds(receipt);
      }
      return receipt.held === undefined;
    },
    { message: "the members don't match the receipt's kind and standing" },
  );

// Content-free: how many sources, a time that stands for the latest change to them, and the marker of the store: the one `notes` carries
// (rules 138 and 363). `removed` names a source forgotten for good, which no `source` frame follows (rule 367).
export const sourcesFrameSchema = z
  .strictObject({
    type: z.literal("sources"),
    store: id,
    count: z.int().min(0).max(MAX_SOURCES),
    changed: time,
    after: time.exactOptional(),
    removed: z.strictObject({ source: sourceId }).exactOptional(),
  })
  .refine((sources) => sources.removed === undefined || sources.after !== undefined, { message: "a removal is a change" });
// Most recent first: by `at`, then by id, each lower than the one before (rule 364).
const sourcesRecencyOrdered = (sources: readonly { readonly at: number; readonly source: string }[]) =>
  sources.every((source, index) => {
    const before = sources[index - 1];
    return before === undefined || source.at < before.at || (source.at === before.at && source.source < before.source);
  });
export const sourcesPageFrameSchema = z
  .strictObject({
    type: z.literal("sources_page"),
    requestId: id,
    sources: z.array(listedSourceSchema).max(MAX_PAGE_SOURCES).refine(sourcesRecencyOrdered, "most recent first, none repeated"),
    more: z.boolean(),
    store: id.exactOptional(),
    code: valueToken(48).exactOptional(),
  })
  .refine((page) => (page.code === undefined ? page.store !== undefined : page.store === undefined && page.sources.length === 0 && !page.more), {
    message: "a page of a store, or a code and nothing else",
  });
// A source that changed (rule 366): to every connection, as it is now. A source forgotten for good has no frame but `sources`' `removed`.
export const sourceFrameSchema = z
  .strictObject({ type: z.literal("source"), ...sourceMembers })
  .refine(sourceCoherent, { message: "the members don't match the source's state or kind" });
// One source, to the connection that asked (rule 365): the source whole as it is kept, or a code and nothing else.
// A part of an import's pasted words (rule 462): which of how many, and the words, at most as many as a part of the paste holds.
export const importBodySchema = z
  .strictObject({ part: importPartNumber, parts: importPartNumber, text: prose(MAX_IMPORT_PART) })
  .refine((body) => body.part <= body.parts, { message: "a part of the parts" });
export const sourceViewFrameSchema = z
  .strictObject({
    type: z.literal("source_view"),
    requestId: id,
    store: id.exactOptional(),
    source: listedSourceSchema.exactOptional(),
    body: importBodySchema.exactOptional(),
    code: valueToken(48).exactOptional(),
  })
  .refine((view) => (view.code === undefined ? view.store !== undefined && view.source !== undefined : view.store === undefined && view.source === undefined), {
    message: "a source of a store, or a code and nothing else",
  })
  .refine((view) => view.body === undefined || view.source?.hasBody === true, { message: "a body only of a source that keeps one" });
// What became of a part of a paste (rule 450): ids, counts and a code, never a word, so the server may remember it in the clear (rule 148). `received` is how
// many different parts it holds of the import; with `source` it is all of them, and `store` is the marker the source is under (rule 138).
export const sourceImportResultFrameSchema = z
  .strictObject({
    type: z.literal("source_import_result"),
    opId: id,
    outcome: z.enum(noteOutcomes),
    code: z.enum(importCodes).exactOptional(),
    received: z.int().min(1).max(MAX_HISTORY_PARTS).exactOptional(),
    source: sourceId.exactOptional(),
    store: id.exactOptional(),
  })
  .refine(
    (result) =>
      (result.outcome === "refused") === (result.code !== undefined) &&
      (result.outcome === "done") === (result.received !== undefined) &&
      (result.source === undefined) === (result.store === undefined) &&
      (result.source === undefined || result.outcome === "done"),
    { message: "the members don't match the outcome" },
  );

// Host to server: a host also opens with `hello` and keeps alive with `ping` (the client protocol, rules 74 to 88).

export const hostHelloFrameSchema = z.strictObject({
  type: z.literal("host_hello"),
  hostId: id,
  secret: z.string().length(SECRET_LENGTH).regex(BASE64URL),
  platform: z.enum(hostPlatforms),
  label: hostLabel,
  app: z.string().max(64).regex(CLIENT_NAME),
  ops: hostOps,
  state: z.enum(hostStates),
  // From `HOST_MACHINE_MINOR` on, an id the host made for the computer it runs on, the same in every host on it (rule 825).
  machine: id.exactOptional(),
  // From `HOST_PROOF_MINOR` on, a host proof its device made for this connection's activation (rule 972).
  proof: opaque(MAX_HOST_PROOF_TEXT).min(1).exactOptional(),
  // Capability `data_plane` (device-host rules 120 and 121): the data plane's version and kinds, and the session channels the host still holds after a link drop.
  data: hostDataSchema.exactOptional(),
  streams: announcedChannelsSchema.exactOptional(),
});
export const hostStatusFrameSchema = z.strictObject({
  type: z.literal("host_status"),
  state: z.enum(hostStates),
  ops: hostOps.exactOptional(),
  label: hostLabel.exactOptional(),
  // Capability `host_readiness` (device-host change `host-readiness`): how Remote stands on this computer, and `away` just before it lets the link drop to sleep.
  remote: remoteReadinessSchema.exactOptional(),
  away: z.enum(hostAways).exactOptional(),
});
/** A full device's signed Remote on or off (capability `remote_grant`, rule 1095): the object the Rust core made, base64url; the edge decodes it through the core. */
export const remoteGrantSetFrameSchema = z.strictObject({ type: z.literal("remote_grant_set"), grant: opaque(MAX_REMOTE_GRANT_TEXT).min(1) });
/** The signed grant the edge hands a host at welcome and when it changes (device-host change `host-remote-grant`); the host verifies it in the core. */
export const hostRemoteGrantFrameSchema = z.strictObject({ type: z.literal("remote_grant"), grant: opaque(MAX_REMOTE_GRANT_TEXT).min(1) });
export const hostEventFrameSchema = z.strictObject({ type: z.literal("host_event"), callId: id, event: z.enum(hostEvents) });
const MAX_LIFT_ID = 32;
// What a held call would have acted on, as the Mac read it (rule 26.13 of the device-host spec): the app, and where in it, each a line of the person's content,
// the text fields of the window the digest binds (each whole, a value possibly empty), and the digest of the whole target (a SHA-256, base64url) that a lift names.
// A record that can't show all of it is not sent, so what the person is shown is what their yes binds.
export const MAX_HELD_FIELDS = 64;
export const MAX_HELD_VALUE = 4000;
// A field is the window's own words, so none hides or reorders text, or breaks a line, without a control character's code (`HIDDEN`, which holds U+2028 and U+2029).
const heldFieldSchema = z.strictObject({
  role: oneLine(60).refine((text) => !HIDDEN.test(text)),
  label: oneLine(200)
    .refine((text) => !HIDDEN.test(text))
    .exactOptional(),
  value: z
    .string()
    .max(MAX_HELD_VALUE)
    .refine((value) => value.isWellFormed() && !CONTROL.test(value) && !HIDDEN.test(value)),
});
const heldTargetSchema = z.strictObject({
  app: oneLine(120),
  window: oneLine(200).exactOptional(),
  element: oneLine(200).exactOptional(),
  fields: z.array(heldFieldSchema).min(1).max(MAX_HELD_FIELDS).exactOptional(),
  digest: opaqueId,
});
const hostLiftSchema = z.strictObject({ id: valueToken(MAX_LIFT_ID), digest: opaqueId });
// What a call's outcome carries: text exactly when done, a device-host code exactly when refused or failed, a grant only when done (rule 86).
export const hostResultFrameSchema = z
  .strictObject({
    type: z.literal("host_result"),
    callId: id,
    outcome: z.enum(callOutcomes),
    text: prose(MAX_RESULT_TEXT).exactOptional(),
    code: valueToken(48).exactOptional(),
    detail: valueToken(32).exactOptional(),
    grant: z.enum(grants).exactOptional(),
    // From `HOST_PROOF_MINOR` on, the approval a prepare's device signed, exactly with `approved` (rule 975).
    approval: opaque(MAX_HOST_PROOF_TEXT).min(1).exactOptional(),
    // From `HOST_LIFT_MINOR` on (rule 26.13 of the device-host spec): what a held call would have acted on, exactly with the code `held`, and the lift a
    // call used, only with `done` or `failed`.
    held: heldTargetSchema.exactOptional(),
    lifted: valueToken(MAX_LIFT_ID).exactOptional(),
  })
  .refine(
    (result) =>
      (result.outcome === "done") === (result.text !== undefined) &&
      (result.outcome === "refused" || result.outcome === "failed") === (result.code !== undefined) &&
      (result.detail === undefined || result.code !== undefined) &&
      (result.grant === undefined || result.outcome === "done") &&
      (result.outcome === "approved") === (result.approval !== undefined) &&
      (result.held === undefined || (result.outcome === "refused" && result.code === "held")) &&
      (result.lifted === undefined || result.outcome === "done" || result.outcome === "failed"),
    { message: "the members don't match the outcome" },
  );
export const hostLeaveFrameSchema = z.strictObject({ type: z.literal("host_leave") });

// Server to host: a host also gets `welcome`, `error` and `pong`, and nothing of the conversation (the client protocol, rule 77).

export const hostCallFrameSchema = z
  .strictObject({
    type: z.literal("host_call"),
    callId: id,
    op: valueToken(32),
    args: callArgs,
    budgetMs: z.int().min(MIN_BUDGET_MS).max(MAX_BUDGET_MS),
    origin: z.enum(callOrigins),
    work: id,
    // From `HOST_PROOF_MINOR` on: a prepare's action object (rule 975), or a commit's approval id (rule 976), never both.
    action: opaque(MAX_HOST_ACTION_TEXT).min(1).exactOptional(),
    commit: opaqueId.exactOptional(),
    // From `HOST_READ_MINOR` on: the call's work read content from outside before it (rule 981). Only ever `true`; absent says nothing.
    readOutside: z.literal(true).exactOptional(),
    // From `HOST_LIFT_MINOR` on: the lifts of the person's yes for a call like this one (rule 26.13 of the device-host spec), one to four, each the
    // hold's id and the digest of the target they agreed to. Only for the person's own turn.
    lift: z.array(hostLiftSchema).min(1).max(MAX_HOST_LIFTS).exactOptional(),
  })
  .refine((call) => call.action === undefined || call.commit === undefined, { message: "a prepare or a commit, never both" })
  .refine((call) => call.lift === undefined || call.origin === "turn", { message: "a lift only for the person's own turn" });
export const hostCancelFrameSchema = z.strictObject({ type: z.literal("host_cancel"), callId: id, reason: z.enum(cancelReasons) });
export const hostPauseFrameSchema = z.strictObject({ type: z.literal("host_pause") });

// Remote (rules 843 to 849): what the person does with the coding runs on their hosts and the sessions they started there, the server's answers, and a
// host's reports. A line the person sees is one line; the words they send and a tool's input may run over several.
const codeRunId = z.string().regex(CODE_RUN_ID);
const sessionUuid = z.string().regex(SESSION_UUID);
/** A background task as the program names it (rule 844): a letter or digit, then up to 63 of those, `_` and `-`. */
const remoteTaskId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const manyLines = (max: number) => prose(max).refine((text) => !ARG_CONTROL.test(text));
// Exactly one of a run and a session names what a frame is about.
const oneOfRunAndSession = (frame: { readonly run?: string | undefined; readonly session?: string | undefined }) =>
  (frame.run === undefined) !== (frame.session === undefined);
const NAMES_ONE = { message: "exactly one of run and session" };
export const remoteListFrameSchema = z.strictObject({ type: z.literal("remote_list"), requestId: id });
export const remoteReadFrameSchema = z
  .strictObject({
    type: z.literal("remote_read"),
    requestId: id,
    hostId: id,
    run: codeRunId.exactOptional(),
    session: sessionUuid.exactOptional(),
    after: z.int().min(0).max(MAX_LINE_CURSOR).exactOptional(),
    // From `REMOTE_TAIL_MINOR` on (rule 844): a session's newest lines, or the lines that end just before a line; each alone, and a session's only.
    last: z.literal(true).exactOptional(),
    before: z.int().min(1).max(MAX_LINE_CURSOR).exactOptional(),
    // From `REMOTE_TASKS_MINOR` on (rule 844): one background task of the run or session, read as its own lines are.
    task: remoteTaskId.exactOptional(),
    // Capability `remote_follow` (rule 844): the read also asks to be told, with a `remote_moved`, when the session grows. A session's read only, not a run's and not a task's.
    follow: z.literal(true).exactOptional(),
  })
  .refine(oneOfRunAndSession, NAMES_ONE)
  .refine((frame) => frame.follow === undefined || (frame.session !== undefined && frame.task === undefined), { message: "follow reads a session" })
  .refine((frame) => [frame.after, frame.last, frame.before].filter((member) => member !== undefined).length <= 1, {
    message: "at most one of after, last and before",
  })
  .refine((frame) => frame.session !== undefined || frame.task !== undefined || (frame.last === undefined && frame.before === undefined), {
    message: "last and before read a session or a task",
  });
/**
 * The ids of kept attachments (rule 548) that go with the words of a `remote_send` or a `remote_start` (capabilities `remote_attach`, and `remote_session_attach`
 * for a session or a start): the edge reads them from the person's own store and hands them to the computer.
 */
const remoteAttachments = z
  .array(attachId)
  .min(1)
  .max(MAX_REMOTE_ATTACHMENTS)
  .refine((ids) => new Set(ids).size === ids.length, { message: "each attachment once" });
export const remoteSendFrameSchema = z
  .strictObject({
    type: z.literal("remote_send"),
    requestId: id,
    hostId: id,
    run: codeRunId.exactOptional(),
    session: sessionUuid.exactOptional(),
    // Capability `remote_attach_alone`: empty only with `attachments` (the refine below); a `remote_start` always needs words.
    text: manyLines(MAX_REMOTE_TEXT).or(z.literal("")),
    // From `REMOTE_FOLDERS_MINOR` on (rule 844): the mode and the model the words go with, applied to a live run before them, or taken by the run that carries an ended session on.
    // The model is in the form a `remote_start` takes (rule 1044): any name the computer's program lists.
    mode: z.enum(codeModes).exactOptional(),
    model: z.string().max(MAX_MODEL_VALUE).regex(MODEL_VALUE).exactOptional(),
    // Capability `remote_attach`: the ids of kept attachments that go with the words, to a run. To a session of the person's own they go only on a connection that
    // also says `remote_session_attach`.
    attachments: remoteAttachments.exactOptional(),
    // Capability `remote_send_once`: the request was asked before. `send` asks the words to go under the same key (the computer writes them once), `check` only asks whether
    // they did and never sends. A first ask carries none.
    again: z.enum(["send", "check"]).exactOptional(),
    // Capability `remote_attach_stage`: the folder the thread works in, which a session's files are held in; the computer refuses it as `moved` when it is no longer the session's.
    folder: oneLine(1024).regex(HOME_FOLDER).exactOptional(),
  })
  .refine(oneOfRunAndSession, NAMES_ONE)
  .refine((frame) => frame.text !== "" || frame.attachments !== undefined, { message: "words, or attachments" });
/**
 * Capability `remote_attach_stage`: the device hands the computer an attachment it already put in the edge's store, for a session, as soon as it is picked, under the attachment's own
 * id; with `drop` the computer is told to forget it (a removed chip). Answered with `remote_result`. Nothing is written to the computer's disk: the send that names the id does that.
 */
export const remoteAttachStageFrameSchema = z.strictObject({
  type: z.literal("remote_attach_stage"),
  requestId: id,
  hostId: id,
  session: sessionUuid,
  folder: oneLine(1024).regex(HOME_FOLDER),
  attach: attachId,
  drop: z.literal(true).exactOptional(),
});
export const remoteStartFrameSchema = z.strictObject({
  type: z.literal("remote_start"),
  requestId: id,
  hostId: id,
  folder: oneLine(1024).regex(HOME_FOLDER),
  text: manyLines(MAX_REMOTE_TEXT),
  mode: z.enum(codeModes).exactOptional(),
  // From `REMOTE_MODELS_MINOR` on, any name the computer's program lists (rule 1044); `codeModels` stays the fallback three.
  model: z.string().max(MAX_MODEL_VALUE).regex(MODEL_VALUE).exactOptional(),
  // Capability `remote_session_attach`: the pictures and files that go with the first words, handed to the program with them.
  attachments: remoteAttachments.exactOptional(),
  // Capability `code_session_first`: the id the device made for the session (a lowercase UUID), which the computer starts it under; the answer carries no run.
  session: sessionUuid.exactOptional(),
});
/** Asks a linked computer which models its Claude Code offers (rule 1044): a full device only, a companion's is refused with `device_required` (rule 253). */
export const remoteModelsFrameSchema = z.strictObject({ type: z.literal("remote_models"), requestId: id, hostId: id });
export const remoteInterruptFrameSchema = z.strictObject({ type: z.literal("remote_interrupt"), requestId: id, hostId: id, run: codeRunId });
/** Asks a linked computer for the folders a new session can start in (rule 1051): a companion may ask, as it may list. */
export const remoteFoldersFrameSchema = z.strictObject({ type: z.literal("remote_folders"), requestId: id, hostId: id });
/** One folder of a `remote_folder_list`, for a server to hold what a host said to it (rule 1051). */
export const remoteFolderSchema = z.strictObject({
  path: oneLine(MAX_REMOTE_FOLDER).regex(HOME_FOLDER),
  name: remoteLine(MAX_REMOTE_FOLDER_NAME),
  at: time.exactOptional(),
  kind: z.enum(remoteFolderKinds),
});
/** The folders one computer lists for a new session (rule 1051): those with a session first, newest first, then project folders by name; a path is one `remote_start` takes. */
export const remoteFolderListFrameSchema = z
  .strictObject({
    type: z.literal("remote_folder_list"),
    requestId: id,
    hostId: id,
    folders: z.array(remoteFolderSchema).max(MAX_REMOTE_FOLDERS),
    // `off` (capability `remote_machine`): Remote is switched off on that computer, which lists no folder (`folders` is `[]`) until the person turns it on there (rule 1051).
    off: z.literal(true).exactOptional(),
  })
  .refine((list) => list.off === undefined || list.folders.length === 0, { message: "a computer with Remote off lists no folder" })
  .refine((list) => new Set(list.folders.map((folder) => folder.path)).size === list.folders.length, { message: "each folder once" })
  .refine((list) => list.folders.every((folder) => (folder.kind === "session") === (folder.at !== undefined)), {
    message: "a time for a folder with a session, and for none other",
  });
// From `REMOTE_FILES_MINOR` on (rule 1045): one part of a file in the folders a run or a session works in. The path is the host's to confine; this only keeps the shape.
export const remoteFileFrameSchema = z
  .strictObject({
    type: z.literal("remote_file"),
    requestId: id,
    hostId: id,
    run: codeRunId.exactOptional(),
    session: sessionUuid.exactOptional(),
    path: z.string().refine((path) => utf8Length(path) <= MAX_REMOTE_FILE_PATH && isRemoteFilePath(path), "a path of at most 1024 bytes"),
    part: z.int().min(1).max(MAX_REMOTE_FILE_PARTS),
  })
  .refine(oneOfRunAndSession, NAMES_ONE);
// Capability `remote_folder_list` (rule 1101): the entries of a folder in the folders a run or a session works in. The path is the host's to confine; this only keeps the shape.
export const remoteFolderOpenFrameSchema = z
  .strictObject({
    type: z.literal("remote_folder_open"),
    requestId: id,
    hostId: id,
    run: codeRunId.exactOptional(),
    session: sessionUuid.exactOptional(),
    path: z.string().refine((path) => utf8Length(path) <= MAX_REMOTE_FILE_PATH && isRemoteFilePath(path), "a path of at most 1024 bytes"),
  })
  .refine(oneOfRunAndSession, NAMES_ONE);
// Capability `remote_file_find` (rule 1111): the files of a bare name under the folders a run or a session works in. The name is a bare file name; the host confines and judges.
export const remoteFileFindFrameSchema = z
  .strictObject({
    type: z.literal("remote_file_find"),
    requestId: id,
    hostId: id,
    run: codeRunId.exactOptional(),
    session: sessionUuid.exactOptional(),
    name: z
      .string()
      .refine(
        (name) =>
          name.isWellFormed() &&
          utf8Length(name) >= 1 &&
          utf8Length(name) <= MAX_REMOTE_FILE_NAME &&
          !name.includes("/") &&
          !name.includes("\\") &&
          !CONTROL.test(name) &&
          !name.startsWith("."),
        "a bare file name",
      ),
  })
  .refine(oneOfRunAndSession, NAMES_ONE);
/** What a `remote_move` asks (capability `remote_move`): move now (ending what runs there), move once the session is idle, or let a queued move go. */
export const remoteMoveModes = ["now", "when_idle", "cancel"] as const;
/** Capability `remote_move`: a running session of another Sylo program on the host moves to it, under the same session id. Answered with `remote_result` (a run id when it began here). */
export const remoteMoveFrameSchema = z.strictObject({
  type: z.literal("remote_move"),
  requestId: id,
  hostId: id,
  session: sessionUuid,
  mode: z.enum(remoteMoveModes),
});
// Capability `remote_transcript_pictures` (rule 1083): one part of one picture of a session's transcript, named by the transcript's raw line number and the picture's place
// in the line. No run and no path: the host finds the picture in its own copy of the line, and the answer is a `remote_file_part`.
export const remotePictureFrameSchema = z.strictObject({
  type: z.literal("remote_picture"),
  requestId: id,
  hostId: id,
  session: sessionUuid,
  line: z.int().min(1).max(MAX_REMOTE_PICTURE_LINE),
  n: z.int().min(1).max(MAX_REMOTE_PICTURES_OF_LINE),
  part: z.int().min(1).max(MAX_REMOTE_FILE_PARTS),
});
// From `REMOTE_SETUP_MINOR` on (rule 1052): what a device asks one host to do about Sylo in the person's Claude Code.
export const remoteSetupFrameSchema = z.strictObject({ type: z.literal("remote_setup"), requestId: id, hostId: id, do: z.enum(remoteSetupActs) });
/**
 * Capability `remote_peer_allow`: a device that confirmed with its passkey asks a computer to let other sessions' messages reach its Claude Code (it sets `crossSessionInbound`
 * to `accept` in the person's own settings). `confirm` is the literal `passkey`: a device that cannot confirm with one sends nothing, and a tap is no confirmation.
 */
export const remotePeerAllowFrameSchema = z.strictObject({ type: z.literal("remote_peer_allow"), requestId: id, hostId: id, confirm: z.literal("passkey") });
/** The programs a computer names as writing a session of the person's (capability `remote_elsewhere`): never an argument or a window title. */
export const remoteElsewherePrograms = ["terminal", "claude_app", "ide", "rs"] as const;
const remoteElsewhereSchema = z.strictObject({ program: z.enum(remoteElsewherePrograms).exactOptional() });
export type RemoteElsewhereProgram = (typeof remoteElsewherePrograms)[number];
const remoteSessionSchema = z
  .strictObject({
    hostId: id,
    run: codeRunId.exactOptional(),
    runId: id.exactOptional(),
    session: sessionUuid.exactOptional(),
    // From `REMOTE_RESUMES_MINOR` on (rule 844): the session this run carries on, the run's own entry only.
    resumes: sessionUuid.exactOptional(),
    // From `REMOTE_READABLE_MINOR` on (rule 844): `false` for a session of the person's whose folder is not one they turned Coding sessions on for, which can be listed and not read.
    // Absent for every other.
    readable: z.literal(false).exactOptional(),
    // `access` (capability `remote_machine`): the macOS-guarded place its folder is in (rule 844), which the person lets Sylo read in System Settings; only on a session that cannot be read.
    access: z.enum(remoteFolderAccessPlaces).exactOptional(),
    // `elsewhere` (capability `remote_elsewhere`): another program is writing this session now; `program` names it when the computer knows it.
    elsewhere: remoteElsewhereSchema.exactOptional(),
    // `deliver` (capability `remote_deliver`): words go to this session through the program on the computer that owns it, so a session with `elsewhere` may still be written to.
    deliver: z.literal(true).exactOptional(),
    // `release` (capability `remote_move`): the program that owns this session on the computer takes a release of it, so it can be moved here; without it a device offers a copy.
    release: z.literal(true).exactOptional(),
    folder: remoteLine(MAX_REMOTE_SESSION_FOLDER),
    title: remoteLine(80),
    state: z.enum(remoteStates),
    at: time,
  })
  .refine(oneOfRunAndSession, NAMES_ONE)
  .refine((session) => session.runId === undefined || session.run !== undefined, { message: "a coding run's id only with a run" })
  .refine((session) => session.resumes === undefined || session.run !== undefined, { message: "the session a run carries on only with a run" })
  .refine((session) => session.readable === undefined || session.session !== undefined, {
    message: "a session that cannot be read is the person's own, not a run",
  })
  .refine((session) => session.access === undefined || session.readable === false, {
    message: "the place that needs access only with a session that cannot be read",
  });
/** Why a linked computer's sessions are not in a `remote_sessions` (capability `remote_list_away`, rule 844): it is not connected, or it is and did not list them. */
export const remoteAwayWhys = ["offline", "asleep", "no_answer"] as const;
export const remoteAwaySchema = z.strictObject({ hostId: id, why: z.enum(remoteAwayWhys) });
export const remoteSessionsFrameSchema = z
  .strictObject({
    type: z.literal("remote_sessions"),
    requestId: id,
    sessions: z.array(remoteSessionSchema).max(MAX_REMOTE_SESSIONS),
    // Capability `remote_list_away` (rule 844): the linked computers whose sessions are not in `sessions`, each once, with why; absent when every computer's came.
    away: z.array(remoteAwaySchema).min(1).max(MAX_HOSTS).exactOptional(),
  })
  .refine((frame) => frame.away === undefined || new Set(frame.away.map((each) => each.hostId)).size === frame.away.length, {
    message: "away names each computer once",
  });
/** What a background task cost and when, from the host's records (rule 844, capability `remote_task_facts`): times in milliseconds since 1970, each absent when the records do not say it. */
const remoteTaskFactsSchema = z.strictObject({
  model: z
    .string()
    .regex(/^[A-Za-z0-9._:/[\]-]{1,64}$/u)
    .exactOptional(),
  startedMs: z.int().min(0).max(MAX_REMOTE_TASK_MS).exactOptional(),
  endedMs: z.int().min(0).max(MAX_REMOTE_TASK_MS).exactOptional(),
  tokens: z.int().min(0).max(MAX_REMOTE_TASK_TOKENS),
  uses: z.int().min(0).max(MAX_REMOTE_TASK_USES),
});
/** One background task of a `remote_lines` (rule 844): what the program called it, what kind it is and where it stands. */
const remoteTaskSchema = z.strictObject({
  id: remoteTaskId,
  kind: z.enum(remoteTaskKinds),
  state: z.enum(remoteTaskStates),
  text: remoteLine(MAX_REMOTE_TASK_TEXT),
  // capability `remote_task_facts`
  facts: remoteTaskFactsSchema.exactOptional(),
});
export const remoteLinesFrameSchema = z
  .strictObject({
    type: z.literal("remote_lines"),
    requestId: id,
    lines: z
      .array(remoteHostLine(MAX_REMOTE_LINE))
      .max(MAX_REMOTE_LINES)
      .refine((lines) => lines.reduce((total, line) => total + [...line].length, 0) <= MAX_REMOTE_LINES_TEXT),
    cursor: z.int().min(0).max(MAX_LINE_CURSOR),
    state: z.enum(remoteStates),
    more: z.boolean(),
    // From `REMOTE_TAIL_MINOR` on (rule 844), the answer to a read of a session by `last` or `before`: where the page above begins, and whether anything is above it.
    first: z
      .int()
      .min(1)
      .max(MAX_LINE_CURSOR + 1)
      .exactOptional(),
    earlier: z.boolean().exactOptional(),
    // From `REMOTE_TASKS_MINOR` on (rule 844): the background tasks of the run or session, newest first, running ones before the rest; never on the answer to a read of one task.
    tasks: z.array(remoteTaskSchema).max(MAX_REMOTE_TASKS).exactOptional(),
    // Capability `remote_follow` (rule 844): the edge and the computer took the read's `follow`, so a `remote_moved` will say when the session grows.
    follows: z.literal(true).exactOptional(),
    // Capability `remote_by_sylo` (rule 844): the lines (by index into `lines`) that are words your Sylo sent the session, with the work that asked; absent when none.
    bySylo: z
      .array(
        z.strictObject({
          at: z
            .int()
            .min(0)
            .max(MAX_REMOTE_LINES - 1),
          from: workSourceSchema.exactOptional(),
        }),
      )
      .max(MAX_REMOTE_LINES)
      .exactOptional(),
    // Capability `remote_line_times` (rule 844): when each of `lines` was said, in milliseconds since 1970 as the transcript's own records give it, one number to a line and 0
    // for a line whose record says none; absent when the computer gave none (an older Sylo on it).
    times: z.array(z.int().min(0).max(MAX_REMOTE_TASK_MS)).max(MAX_REMOTE_LINES).exactOptional(),
    // Capability `remote_model` (rule 844): the model the session last answered with, as the computer's records name it; of a session's read only.
    model: z
      .string()
      .regex(/^[A-Za-z0-9._:/[\]-]{1,64}$/u)
      .exactOptional(),
  })
  .refine((frame) => (frame.first === undefined) === (frame.earlier === undefined), { message: "first and earlier come together" })
  .refine(
    (frame) =>
      frame.bySylo === undefined || frame.bySylo.every((mark, i) => mark.at < frame.lines.length && (i === 0 || mark.at > (frame.bySylo?.[i - 1]?.at ?? -1))),
    {
      message: "bySylo names each line once, in order",
    },
  )
  .refine((frame) => frame.times === undefined || frame.times.length === frame.lines.length, { message: "times has one number for each line" })
  .refine((frame) => frame.tasks === undefined || new Set(frame.tasks.map((task) => task.id)).size === frame.tasks.length, { message: "each task once" });
/** Capability `remote_follow` (rule 844): a session the connection read with `follow` has grown, on that computer. It says which session and nothing of it: the client reads. */
export const remoteMovedFrameSchema = z.strictObject({ type: z.literal("remote_moved"), hostId: id, session: sessionUuid });
// Capability `remote_marks` (rules 1079 and 1080): what the person calls a session, whether they archived it and whether they deleted it, kept by their Sylo for every
// device. The key is what Remote names a session by, a run's id or a session's UUID.
const remoteMarkKey = z.union([codeRunId, sessionUuid]);
// One line: no control character, no Unicode line or paragraph separator, and no bidirectional override or isolate, which would turn the words around the name (rule 1079).
const NOT_ONE_LINE = /[\u2028\u2029\u202A-\u202E\u2066-\u2069]/u;
const remoteMarkName = remoteLine(MAX_REMOTE_MARK_NAME)
  .refine((name) => name.trim() === name, "no white space at either end")
  .refine((name) => !NOT_ONE_LINE.test(name), "one line");
/** A device's change to one session's mark: each member present replaces the one kept, each left out stays; `name` `null` takes the name away, `deleted` only ever goes up. */
export const remoteMarkFrameSchema = z
  .strictObject({
    type: z.literal("remote_mark"),
    hostId: id,
    key: remoteMarkKey,
    name: remoteMarkName.nullable().exactOptional(),
    archived: z.boolean().exactOptional(),
    deleted: z.literal(true).exactOptional(),
    // Capability `remote_read`: the session is read up to this time (ms, the computer's own time for it); it only ever goes up.
    read: time.exactOptional(),
  })
  .refine((frame) => frame.name !== undefined || frame.archived !== undefined || frame.deleted !== undefined || frame.read !== undefined, {
    message: "a remote_mark changes something",
  });
const keptRemoteMarkSchema = z.strictObject({
  hostId: id,
  key: remoteMarkKey,
  name: remoteMarkName.exactOptional(),
  archived: time.exactOptional(),
  deleted: time.exactOptional(),
  read: time.exactOptional(),
  at: time,
});
/** The whole set of marks the server keeps (rule 1080), each session once, at most `MAX_REMOTE_MARKS`. */
export const remoteMarksFrameSchema = z
  .strictObject({ type: z.literal("remote_marks"), marks: z.array(keptRemoteMarkSchema).max(MAX_REMOTE_MARKS) })
  .refine((frame) => new Set(frame.marks.map((mark) => `${mark.hostId}\n${mark.key}`)).size === frame.marks.length, { message: "each session once" });
const remoteModelSchema = z.strictObject({
  value: z.string().max(MAX_MODEL_VALUE).regex(MODEL_VALUE),
  name: remoteLine(MAX_MODEL_NAME),
  description: remoteLine(MAX_MODEL_DESCRIPTION).exactOptional(),
});
/** The models one computer's Claude Code offers (rule 1044): each a name to start a run with, a name to show and, if the program says, a line under it. */
export const remoteModelListFrameSchema = z.strictObject({
  type: z.literal("remote_model_list"),
  requestId: id,
  hostId: id,
  models: z
    .array(remoteModelSchema)
    .max(MAX_REMOTE_MODELS)
    .refine((models) => new Set(models.map((model) => model.value)).size === models.length, "each model once"),
});
export const remoteResultFrameSchema = z
  .strictObject({
    type: z.literal("remote_result"),
    requestId: id,
    outcome: z.enum(remoteOutcomes),
    runId: id.exactOptional(),
    // Capability `remote_deliver`: what the program that owns the session did with words sent to it.
    delivery: z.enum(remoteDeliveries).exactOptional(),
    code: valueToken(48).exactOptional(),
    detail: valueToken(32).exactOptional(),
  })
  .refine(
    (result) =>
      (result.outcome !== "ok" || result.code === undefined) &&
      (result.outcome === "ok" || (result.runId === undefined && result.delivery === undefined)) &&
      (result.detail === undefined || result.code !== undefined),
    { message: "the members don't match the outcome" },
  );
// The answer to `remote_setup` (rule 1053): how the computer stands after a look or a setup, or the host's refusal.
export const remoteSetupResultFrameSchema = z
  .strictObject({
    type: z.literal("remote_setup_result"),
    requestId: id,
    outcome: z.enum(remoteOutcomes),
    state: z.enum(remoteSetupStates).exactOptional(),
    fix: z.enum(remoteSetupFixes).exactOptional(),
    code: valueToken(48).exactOptional(),
    detail: valueToken(32).exactOptional(),
  })
  .refine(
    (result) =>
      (result.outcome !== "ok" || result.code === undefined) &&
      (result.outcome === "ok" || (result.state === undefined && result.code !== undefined)) &&
      (result.detail === undefined || result.code !== undefined) &&
      (result.fix === undefined) === (result.state === undefined || result.state === "ready") &&
      (result.fix === undefined || result.state !== undefined),
    { message: "the members don't match the outcome" },
  );

// One part of a file the host read (rule 1045): the whole file's size in the host's masked bytes, the part's place among the parts, and the part's bytes in base64url.
export const remoteFilePartFrameSchema = z
  .strictObject({
    type: z.literal("remote_file_part"),
    requestId: id,
    name: z
      .string()
      .min(1)
      .refine((name) => name.isWellFormed() && utf8Length(name) <= MAX_REMOTE_FILE_NAME && !name.includes("/") && !CONTROL.test(name), "a file's name"),
    size: z.int().min(1).max(MAX_REMOTE_FILE_BYTES),
    part: z.int().min(1).max(MAX_REMOTE_FILE_PARTS),
    parts: z.int().min(1).max(MAX_REMOTE_FILE_PARTS),
    data: z.string().min(1).max(MAX_REMOTE_FILE_DATA).regex(BASE64URL),
  })
  .refine(
    (file) => {
      const bytes = remoteFilePartBytes(file.size, file.part);
      return file.parts === Math.ceil(file.size / REMOTE_FILE_PART_BYTES) && bytes !== undefined && file.data.length === Math.ceil((bytes * 4) / 3);
    },
    { message: "the part's place and length follow from the size" },
  );
// The answer to `remote_folder_open` (rule 1101): the folder's name and what the host lists in it, folders first. An entry's `mtime` is in seconds since 1970; a link and a guarded
// place carry neither size nor time. `more` counts the entries the host left past the limit or the answer's size, `truncated` says it read only the first part of a very large folder.
const remoteFolderName = z
  .string()
  .min(1)
  .refine((name) => name.isWellFormed() && utf8Length(name) <= MAX_REMOTE_FILE_NAME && !name.includes("/") && !CONTROL.test(name), "a name");
export const remoteFolderFrameSchema = z.strictObject({
  type: z.literal("remote_folder"),
  requestId: id,
  path: z.string().refine((path) => utf8Length(path) <= MAX_REMOTE_FILE_PATH && isRemoteFilePath(path), "a path of at most 1024 bytes"),
  name: remoteFolderName,
  entries: z
    .array(
      z
        .strictObject({
          name: remoteFolderName,
          kind: z.enum(remoteFolderEntryKinds),
          size: z.int().min(0).max(Number.MAX_SAFE_INTEGER).exactOptional(),
          mtime: z.int().min(0).max(Number.MAX_SAFE_INTEGER).exactOptional(),
        })
        .refine((entry) => entry.size === undefined || entry.kind === "file", { message: "a size for a file alone" })
        .refine((entry) => entry.mtime === undefined || entry.kind === "file" || entry.kind === "folder", { message: "a time for a file or a folder alone" }),
    )
    .max(MAX_REMOTE_FOLDER_ENTRIES),
  more: z.int().min(0).max(1_000_000),
  truncated: z.boolean(),
});
// The answer to `remote_file_find` (rule 1111): up to 8 paths of files of that name, newest first, each judged by the host as a read of it; `more` counts the matches left past them,
// `cut` says the search stopped at its time or size limit before it had looked everywhere.
export const remoteFileFoundFrameSchema = z.strictObject({
  type: z.literal("remote_file_found"),
  requestId: id,
  name: z.string().min(1).max(MAX_REMOTE_FILE_NAME),
  paths: z
    .array(z.string().refine((path) => utf8Length(path) <= MAX_REMOTE_FILE_PATH && isRemoteFilePath(path), "a path of at most 1024 bytes"))
    .max(MAX_REMOTE_FOUND),
  more: z.int().min(0).max(1_000_000),
  cut: z.boolean(),
});
// A host's report of a coding run or a session (rules 845 and 846): a question opened (with all it asks), a question settled, or a state changed.
export const hostCodeFrameSchema = z
  .strictObject({
    type: z.literal("host_code"),
    run: codeRunId.exactOptional(),
    session: sessionUuid.exactOptional(),
    event: z.enum(hostCodeEvents),
    request: z.string().regex(CODE_REQUEST).exactOptional(),
    tool: oneLine(64).exactOptional(),
    input: manyLines(MAX_CODE_INPUT).exactOptional(),
    hash: z.string().regex(SHA256_HEX).exactOptional(),
    waitMs: z.int().min(60_000).max(600_000).exactOptional(),
    answer: z.enum(hostCodeAnswers).exactOptional(),
    state: z.enum(hostCodeStates).exactOptional(),
    exit: z.int().min(-255).max(255).exactOptional(),
    cursor: z.int().min(0).max(MAX_LINE_CURSOR).exactOptional(),
    // From `CODE_REPORT_MINOR` on (rules 882 and 883): the report's number in its stream, and the program's last words in a `result`.
    seq: z.int().min(1).max(MAX_CODE_SEQ).exactOptional(),
    text: manyLines(MAX_CODE_RESULT_TEXT).exactOptional(),
    // From `CODE_COMMAND_MINOR` on (rules 1036 and 1037): the host's name for a call of the `sylo` tool, and the command line the model wrote.
    call: z.string().regex(CODE_REQUEST).exactOptional(),
    command: manyLines(MAX_CODE_COMMAND).exactOptional(),
  })
  .refine(oneOfRunAndSession, NAMES_ONE)
  .refine(hostCodeCoherent, { message: "the members don't match the event" });
function hostCodeCoherent(report: {
  readonly run?: string | undefined;
  readonly event: (typeof hostCodeEvents)[number];
  readonly request?: string | undefined;
  readonly tool?: string | undefined;
  readonly input?: string | undefined;
  readonly hash?: string | undefined;
  readonly waitMs?: number | undefined;
  readonly answer?: string | undefined;
  readonly state?: string | undefined;
  readonly exit?: number | undefined;
  readonly cursor?: number | undefined;
  readonly text?: string | undefined;
  readonly call?: string | undefined;
  readonly command?: string | undefined;
}): boolean {
  const asks = [report.tool, report.input, report.hash, report.waitMs];
  const isRun = report.run !== undefined;
  // `text` is the last words of a `result` and of nothing else (rule 883).
  if (report.text !== undefined && report.event !== "result") {
    return false;
  }
  // `call` is a command's, and `command` the line of the event that opens one (rules 1036 and 1037); nothing else carries either.
  if ((report.call !== undefined) !== (report.event === "command" || report.event === "command_over")) {
    return false;
  }
  if ((report.command !== undefined) !== (report.event === "command")) {
    return false;
  }
  switch (report.event) {
    case "request":
      return (
        isRun &&
        report.request !== undefined &&
        asks.every((member) => member !== undefined) &&
        report.answer === undefined &&
        report.state === undefined &&
        report.exit === undefined
      );
    case "settled":
      return (
        isRun &&
        report.request !== undefined &&
        report.answer !== undefined &&
        asks.every((member) => member === undefined) &&
        report.state === undefined &&
        report.exit === undefined
      );
    case "state":
      return (
        report.state !== undefined &&
        report.request === undefined &&
        report.answer === undefined &&
        asks.every((member) => member === undefined) &&
        (report.state !== "asking" || isRun) &&
        (report.state !== "needs_computer" || !isRun) &&
        (report.exit === undefined || (report.state === "ended" && isRun))
      );
    // Once, after the run's `ended`: the run, its last line, and the exit and the last words when the program gave them (rule 883).
    case "result":
      return (
        isRun &&
        report.cursor !== undefined &&
        report.request === undefined &&
        report.answer === undefined &&
        report.state === undefined &&
        asks.every((member) => member === undefined)
      );
    // A call of the `sylo` tool by the model of a run or of a session the person started, and its end (rules 1036 and 1037): the call, and the
    // line for the first; no question's, answer's or state's members.
    case "command":
    case "command_over":
      return (
        report.request === undefined &&
        report.answer === undefined &&
        report.state === undefined &&
        report.exit === undefined &&
        report.cursor === undefined &&
        asks.every((member) => member === undefined)
      );
    case "grew":
      return isGrewReport(report);
    default:
      return false;
  }
}

// A followed session's transcript grew (device-host rule 65, capability `remote_follow`): the session and nothing else, no run, no number, no word of the transcript.
function isGrewReport(report: Record<string, unknown>): boolean {
  const Keep = new Set(["type", "session", "event"]);
  return report.run === undefined && report.session !== undefined && Object.entries(report).every(([member, value]) => Keep.has(member) || value === undefined);
}

export const clientFrameSchema = z.discriminatedUnion("type", [
  helloFrameSchema,
  sendFrameSchema,
  steerFrameSchema,
  stopFrameSchema,
  runRetryFrameSchema,
  typingFrameSchema,
  cardAnswerFrameSchema,
  sessionFrameSchema,
  pingFrameSchema,
  profileFrameSchema,
  appsSetFrameSchema,
  prefsSetFrameSchema,
  remoteListFrameSchema,
  remoteReadFrameSchema,
  remoteSendFrameSchema,
  remoteStartFrameSchema,
  remoteInterruptFrameSchema,
  remoteMarkFrameSchema,
  remoteGrantSetFrameSchema,
  dataOpenFrameSchema,
  dataCreditFrameSchema,
  dataCloseFrameSchema,
  bundleGetFrameSchema,
  bundleRemoveFrameSchema,
  appCallFrameSchema,
  appGrantFrameSchema,
  appActivityListFrameSchema,
  podLoginPutFrameSchema,
  podLoginDropFrameSchema,
  podLoginGetFrameSchema,
  contactsGetFrameSchema,
  contactsSetFrameSchema,
  peerSendFrameSchema,
  peerItemsGetFrameSchema,
  requestActFrameSchema,
  requestsGetFrameSchema,
  requestEvidenceGetFrameSchema,
  appRoutineFrameSchema,
  builtinSkillSetFrameSchema,
  hubGetFrameSchema,
  hubBlobFrameSchema,
  lookRecipeAskFrameSchema,
  customProbeFrameSchema,
  customConnectFrameSchema,
  ghostSendFrameSchema,
  ghostSyncFrameSchema,
  ghostCloseFrameSchema,
  musicAddFrameSchema,
  musicEditFrameSchema,
  musicKeepTakeFrameSchema,
  musicListFrameSchema,
  musicMakeCancelFrameSchema,
  musicMakeFrameSchema,
  musicPlayedFrameSchema,
  musicRemoveFrameSchema,
  uncensoredGetFrameSchema,
  uncensoredAcceptFrameSchema,
  uncensoredSetFrameSchema,
  uncensoredChatFrameSchema,
  playlistDeleteFrameSchema,
  playlistPutFrameSchema,
  companionWhereFrameSchema,
  appSecretSetFrameSchema,
  appSecretClearFrameSchema,
  remoteFileFrameSchema,
  remotePictureFrameSchema,
  remoteFolderOpenFrameSchema,
  remoteFileFindFrameSchema,
  remoteMoveFrameSchema,
  remoteAttachStageFrameSchema,
  remoteModelsFrameSchema,
  remoteSetupFrameSchema,
  remotePeerAllowFrameSchema,
  remoteFoldersFrameSchema,
  eraseThreadFrameSchema,
  deleteMessageFrameSchema,
  reactionFrameSchema,
  pauseHostFrameSchema,
  forgetHostFrameSchema,
  threadSetFrameSchema,
  chatsGetFrameSchema,
  approveFrameSchema,
  declineFrameSchema,
  reviseFrameSchema,
  intentDeclineFrameSchema,
  connectAccountFrameSchema,
  connectCancelFrameSchema,
  disconnectAccountFrameSchema,
  connectorPermissionsFrameSchema,
  preapprovalSetFrameSchema,
  preapprovalRenewFrameSchema,
  preapprovalDismissFrameSchema,
  heldCancelFrameSchema,
  reminderCancelFrameSchema,
  channelOpenFrameSchema,
  channelDataFrameSchema,
  channelCloseFrameSchema,
  mailboxPutFrameSchema,
  headsGetFrameSchema,
  homeMoveBeginFrameSchema,
  homeMoveAbortFrameSchema,
  recordRequestFrameSchema,
  clientLogFrameSchema,
  clientLogListFrameSchema,
  thumbsFrameSchema,
  visibilityFrameSchema,
  stillGetFrameSchema,
  routineIntentFrameSchema,
  routinePauseFrameSchema,
  taskIntentFrameSchema,
  watchSetFrameSchema,
  pagesRebuildFrameSchema,
  dreamAnswerFrameSchema,
  modelKeyCheckFrameSchema,
  modelSetFrameSchema,
  modelLinkStartFrameSchema,
  modelLinkGiveFrameSchema,
  modelLinkCancelFrameSchema,
  routineRunFrameSchema,
  routineSetFrameSchema,
  placeSetFrameSchema,
  languageSetFrameSchema,
  notesListFrameSchema,
  noteAddFrameSchema,
  noteEditFrameSchema,
  notesRemoveFrameSchema,
  noteRestoreFrameSchema,
  notesImportFrameSchema,
  notesLabelFrameSchema,
  keepingSetFrameSchema,
  diagnosticsListFrameSchema,
  messagesAroundFrameSchema,
  messagesSearchFrameSchema,
  voiceFrameSchema,
  voiceGetFrameSchema,
  sparksGetFrameSchema,
  picturePutFrameSchema,
  pictureRemoveFrameSchema,
  pictureGetFrameSchema,
  pagesListFrameSchema,
  pageGetFrameSchema,
  pageEditFrameSchema,
  pageRemoveFrameSchema,
  pageImportanceFrameSchema,
  sourcesListFrameSchema,
  sourceGetFrameSchema,
  sourceForgetFrameSchema,
  sourceImportFrameSchema,
  sourceDeleteFrameSchema,
  sourceResumeFrameSchema,
  greetFrameSchema,
  onboardingAnswerFrameSchema,
  feedListFrameSchema,
  feedRefreshFrameSchema,
  feedBriefSetFrameSchema,
  feedDeleteFrameSchema,
  feedRestoreFrameSchema,
  feedMoveFrameSchema,
  feedRateFrameSchema,
  feedMediaGetFrameSchema,
  attachPutFrameSchema,
  attachGetFrameSchema,
  ideasListFrameSchema,
  ideaStateFrameSchema,
  ideaRateFrameSchema,
  autonomySetFrameSchema,
  confirmAnswerFrameSchema,
  stickersSeenFrameSchema,
  stickerClaimFrameSchema,
  todoOpFrameSchema,
  journalListFrameSchema,
  journalDayFrameSchema,
  journalItemsGetFrameSchema,
  journalPeriodGetFrameSchema,
  runDetailGetFrameSchema,
  browserTasksGetFrameSchema,
  activityListFrameSchema,
  auditEventFrameSchema,
  artifactsListFrameSchema,
  artifactGetFrameSchema,
  artifactDeleteFrameSchema,
  artifactKeepFrameSchema,
  filesListFrameSchema,
  fileGetFrameSchema,
  fileDeleteFrameSchema,
  appFilesKeepFrameSchema,
  appClearFrameSchema,
  fileCopyFrameSchema,
  filePutFrameSchema,
  folderMakeFrameSchema,
  itemsMoveFrameSchema,
  itemRenameFrameSchema,
  itemsDeleteFrameSchema,
  itemsTrashFrameSchema,
  itemsRestoreFrameSchema,
  trashEmptyFrameSchema,
  lockSetupFrameSchema,
  lockDeleteFrameSchema,
  lockedListFrameSchema,
  lockedMakeFrameSchema,
  lockedUpdateFrameSchema,
  lockOpenFrameSchema,
  lockOpenDeclinedFrameSchema,
  lockPwOpenFrameSchema,
  lockPwStateFrameSchema,
  lockPwSetFrameSchema,
  lockPwKeepFrameSchema,
  lockPwRemoveFrameSchema,
  usageGetFrameSchema,
  libraryThumbPutFrameSchema,
  libraryThumbsGetFrameSchema,
  knowHowGetFrameSchema,
  knowHowForgetFrameSchema,
  vaultAnswerFrameSchema,
  detailsGetFrameSchema,
  detailOpFrameSchema,
  companionFrameSchema,
  viewOpenFrameSchema,
  viewControlFrameSchema,
  viewCloseFrameSchema,
  signinAnswerFrameSchema,
  signinDeclineFrameSchema,
  signinMailFrameSchema,
  signinClearFrameSchema,
  signinHoldFrameSchema,
  vaultProofFrameSchema,
  vaultUnlockFrameSchema,
  vaultLockFrameSchema,
  payApproveFrameSchema,
  payDeclineFrameSchema,
  payAnswerFrameSchema,
  payFailedFrameSchema,
  payStopSetFrameSchema,
  callNoteFrameSchema,
  callEndFrameSchema,
  callsListFrameSchema,
  callGetFrameSchema,
  callDeleteFrameSchema,
  callSettingsSetFrameSchema,
  voiceClonePutFrameSchema,
  voiceCloneDeleteFrameSchema,
  voiceCloneRestoreFrameSchema,
  envelopeSetFrameSchema,
  callListenFrameSchema,
  callListenAnswerFrameSchema,
  callListenCloseFrameSchema,
]);
export const serverFrameSchema = z.discriminatedUnion("type", [
  welcomeFrameSchema,
  connectorsFrameSchema,
  ackFrameSchema,
  messageFrameSchema,
  deltaFrameSchema,
  stepFrameSchema,
  presenceFrameSchema,
  runStartFrameSchema,
  runUpdateFrameSchema,
  runStepFrameSchema,
  runEndFrameSchema,
  anyCardFrameSchema,
  rekeyFrameSchema,
  errorFrameSchema,
  pongFrameSchema,
  syloProfileFrameSchema,
  appsFrameSchema,
  prefsFrameSchema,
  remoteSessionsFrameSchema,
  remoteLinesFrameSchema,
  remoteResultFrameSchema,
  remoteFilePartFrameSchema,
  remoteFolderFrameSchema,
  remoteFileFoundFrameSchema,
  remoteModelListFrameSchema,
  remoteSetupResultFrameSchema,
  remoteFolderListFrameSchema,
  remoteMovedFrameSchema,
  remoteMarksFrameSchema,
  dataOkFrameSchema,
  dataRefusedFrameSchema,
  dataBlocksFrameSchema,
  dataSessionsFrameSchema,
  dataEndFrameSchema,
  bundlesFrameSchema,
  bundleDataFrameSchema,
  appResultFrameSchema,
  appGrantsFrameSchema,
  appActivityFrameSchema,
  podLoginsFrameSchema,
  podLoginCopyFrameSchema,
  contactsFrameSchema,
  contactsPageFrameSchema,
  contactsResultFrameSchema,
  peerResultFrameSchema,
  peerItemFrameSchema,
  peerItemsFrameSchema,
  requestCardFrameSchema,
  requestAnswerFrameSchema,
  requestGoneFrameSchema,
  requestResultFrameSchema,
  requestsEndFrameSchema,
  requestEvidenceFrameSchema,
  appRoutinesFrameSchema,
  builtinSkillsFrameSchema,
  hubStateFrameSchema,
  hubDataFrameSchema,
  lookRecipeResultFrameSchema,
  customProposedFrameSchema,
  customConsentFrameSchema,
  ghostReplyFrameSchema,
  ghostLostFrameSchema,
  musicGoneFrameSchema,
  musicJobFrameSchema,
  musicPageFrameSchema,
  musicResultFrameSchema,
  musicTrackFrameSchema,
  uncensoredFrameSchema,
  playlistFrameSchema,
  playlistGoneFrameSchema,
  appSecretsFrameSchema,
  threadErasedFrameSchema,
  messageDeletedFrameSchema,
  historyFrameSchema,
  keptReactionFrameSchema,
  hostsFrameSchema,
  threadFrameSchema,
  chatFrameSchema,
  chatsPageFrameSchema,
  approvalRefusedFrameSchema,
  reviseResultFrameSchema,
  intentRequestFrameSchema,
  taskKeyFrameSchema,
  accountConsentFrameSchema,
  accountResultFrameSchema,
  permissionsResultFrameSchema,
  preapprovalResultFrameSchema,
  preapprovalsFrameSchema,
  heldFrameSchema,
  remindersFrameSchema,
  channelDataFrameSchema,
  channelClosedFrameSchema,
  homeStateFrameSchema,
  homeTicketFrameSchema,
  mailboxHeldFrameSchema,
  deliveredFrameSchema,
  mailboxRefusedFrameSchema,
  homeMovedFrameSchema,
  homeMoveFrameSchema,
  homeBackFrameSchema,
  homeBackProgressFrameSchema,
  headsFrameSchema,
  recordAnswerFrameSchema,
  clientLogPageFrameSchema,
  thumbFrameSchema,
  stillFrameSchema,
  stillNoneFrameSchema,
  routineRefusedFrameSchema,
  routinesFrameSchema,
  routineRunResultFrameSchema,
  routineRunEndFrameSchema,
  routineSetResultFrameSchema,
  watchResultFrameSchema,
  pagesRebuildResultFrameSchema,
  dreamAnswerResultFrameSchema,
  connectionsHeldFrameSchema,
  modelSettingsFrameSchema,
  modelResultFrameSchema,
  modelLinkFrameSchema,
  notesFrameSchema,
  notesPageFrameSchema,
  noteFrameSchema,
  noteResultFrameSchema,
  keepingFrameSchema,
  keepingResultFrameSchema,
  diagnosticsFrameSchema,
  messagesPageFrameSchema,
  searchPageFrameSchema,
  voiceResultFrameSchema,
  voiceTextFrameSchema,
  voiceAudioFrameSchema,
  sparksFrameSchema,
  pictureFrameSchema,
  picturesFrameSchema,
  pagesFrameSchema,
  pagesPageFrameSchema,
  pageFrameSchema,
  pageArticleFrameSchema,
  pageResultFrameSchema,
  pageReceiptFrameSchema,
  receiptFrameSchema,
  sourcesFrameSchema,
  sourcesPageFrameSchema,
  sourceFrameSchema,
  sourceViewFrameSchema,
  sourceImportResultFrameSchema,
  greetingResultFrameSchema,
  onboardingFrameSchema,
  onboardingResultFrameSchema,
  feedFrameSchema,
  feedBriefFrameSchema,
  feedPageFrameSchema,
  feedPostFrameSchema,
  feedResultFrameSchema,
  feedMediaFrameSchema,
  attachResultFrameSchema,
  attachBodyFrameSchema,
  ideasFrameSchema,
  ideaResultFrameSchema,
  autonomyFrameSchema,
  autonomyResultFrameSchema,
  confirmCardFrameSchema,
  stickersFrameSchema,
  stickerResultFrameSchema,
  todosFrameSchema,
  todoResultFrameSchema,
  journalFrameSchema,
  journalEntryFrameSchema,
  journalSummaryFrameSchema,
  journalPageFrameSchema,
  journalResultFrameSchema,
  journalItemsFrameSchema,
  journalPeriodFrameSchema,
  journalChangedFrameSchema,
  runDetailFrameSchema,
  browserTasksFrameSchema,
  activityPageFrameSchema,
  artifactFrameSchema,
  artifactGoneFrameSchema,
  artifactsPageFrameSchema,
  artifactBodyFrameSchema,
  artifactResultFrameSchema,
  fileFrameSchema,
  fileGoneFrameSchema,
  filesPageFrameSchema,
  fileBodyFrameSchema,
  filePutAckFrameSchema,
  filesResultFrameSchema,
  folderFrameSchema,
  folderGoneFrameSchema,
  lockedPageFrameSchema,
  lockOpenRequestFrameSchema,
  lockPutRequestFrameSchema,
  lockPwResultFrameSchema,
  usageFrameSchema,
  libraryThumbResultFrameSchema,
  libraryThumbFrameSchema,
  messageStateFrameSchema,
  knowHowFrameSchema,
  vaultRequestFrameSchema,
  detailsFrameSchema,
  companionRefusedFrameSchema,
  companionEndFrameSchema,
  devicesFrameSchema,
  deviceRemovedFrameSchema,
  vaultStateFrameSchema,
  vaultRefusedFrameSchema,
  viewOfferFrameSchema,
  viewRefusedFrameSchema,
  viewEndFrameSchema,
  signinFrameSchema,
  signinMailServerFrameSchema,
  payFrameSchema,
  payRequestFrameSchema,
  payRefusedFrameSchema,
  payStopFrameSchema,
  payWaitingFrameSchema,
  callFrameSchema,
  callLineFrameSchema,
  callResultFrameSchema,
  callsPageFrameSchema,
  callRecordFrameSchema,
  callGoneFrameSchema,
  callSettingsFrameSchema,
  callSettingsResultFrameSchema,
  voiceCloneFrameSchema,
  voiceCloneResultFrameSchema,
  envelopeFrameSchema,
  envelopeResultFrameSchema,
  callListenOfferFrameSchema,
  callListenEndFrameSchema,
]);
export const hostFrameSchema = z.discriminatedUnion("type", [
  helloFrameSchema,
  pingFrameSchema,
  hostHelloFrameSchema,
  hostStatusFrameSchema,
  hostEventFrameSchema,
  hostResultFrameSchema,
  hostCodeFrameSchema,
  hostUnitFrameSchema,
  hostLeaveFrameSchema,
  dataOkFrameSchema,
  dataRefusedFrameSchema,
  dataBlocksFrameSchema,
  dataSessionsFrameSchema,
  dataEndFrameSchema,
]);
export const toHostFrameSchema = z.discriminatedUnion("type", [
  welcomeFrameSchema,
  errorFrameSchema,
  pongFrameSchema,
  hostCallFrameSchema,
  hostCancelFrameSchema,
  hostPauseFrameSchema,
  hostRemoteGrantFrameSchema,
  hostUnitResultFrameSchema,
  hostJournalFrameSchema,
  hostDataOpenFrameSchema,
  dataCreditFrameSchema,
  dataCloseFrameSchema,
]);

// The frame types device hosts brought in 1.1 (the client protocol, rules 74 to 88).
const DEVICE_HOST_TYPES: readonly (ClientFrameType | ServerFrameType | HostFrameType | ToHostFrameType)[] = [
  "pause_host",
  "forget_host",
  "hosts",
  "host_hello",
  "host_status",
  "host_event",
  "host_result",
  "host_leave",
  "host_call",
  "host_cancel",
  "host_pause",
];
// The frame types side threads' titles, pins and archives brought in 1.2 (the client protocol, rules 89 to 93).
const THREAD_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["thread_set", "thread"];
// The frame types approvals, sub-intents and connected accounts brought in 1.3 (the client protocol, rules 94 to 110). The approval card is a
// `card`, a type of 1.0: `frameMinor` gives its minor.
const APPROVAL_TYPES: readonly (ClientFrameType | ServerFrameType)[] = [
  "approve",
  "decline",
  "intent_decline",
  "connect_account",
  "disconnect_account",
  "approval_refused",
  "intent_request",
  "account_consent",
  "account_result",
];
// The frame types routines brought in 1.4 (the client protocol, rules 111 to 120). The routine card is a `card`: `frameMinor` gives its minor.
const ROUTINE_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["routine_intent", "routine_pause", "routine_refused", "routines"];
// The frame types task keys brought in 1.222 (the client protocol, rules 1022 to 1027).
const TASK_KEY_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["task_key", "task_intent"];
// The frame types running a routine now brought in 1.6 (the client protocol, rules 132 to 136).
const RUN_NOW_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["routine_run", "routine_run_result", "routine_run_end"];
// The frame types a device changing a routine itself and telling where the person is brought in 1.145 (the client protocol, rules 992 and 994).
const ROUTINE_SET_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["routine_set", "routine_set_result", "place_set"];
// The frame types the person's notes brought in 1.7 (the client protocol, rules 137 to 153).
const NOTES_TYPES: readonly (ClientFrameType | ServerFrameType)[] = [
  "notes_list",
  "note_add",
  "note_edit",
  "notes_remove",
  "note_restore",
  "notes_import",
  "notes",
  "notes_page",
  "note",
  "note_result",
];
// The frame types the person's setting for what their Sylo keeps brought in 1.9 (the client protocol, rules 155 to 165).
const KEEPING_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["keeping_set", "keeping", "keeping_result"];
// The frame types your Sylo's diagnostics brought in 1.10 (the client protocol, rules 166 to 171).
const DIAGNOSTICS_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["diagnostics_list", "diagnostics"];
/**
 * The minor that added the person's Mepedia pages: listing them, reading one whole, the person's own edit and removal, and every connection
 * told of each change (rules 186 to 195). A connection of an older minor neither sends nor takes any of their frames.
 */
export const PAGES_MINOR = 13;
// The frame types the person's Mepedia pages brought in 1.13 (the client protocol, rules 186 to 195).
const PAGES_TYPES: readonly (ClientFrameType | ServerFrameType)[] = [
  "pages_list",
  "page_get",
  "page_edit",
  "page_remove",
  "pages",
  "pages_page",
  "page",
  "page_article",
  "page_result",
];
// The frame types the sources facts cite brought in 1.29 (the client protocol, rules 359 to 386).
const SOURCES_TYPES: readonly (ClientFrameType | ServerFrameType)[] = [
  "sources_list",
  "source_get",
  "source_forget",
  "sources",
  "sources_page",
  "source",
  "source_view",
  "page_importance",
];
// The frame types the import as a source brought in 1.34 (the client protocol, rules 447 to 477).
const IMPORT_SOURCE_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["source_import", "source_delete", "source_import_result"];
// The frame type filing an import brought in, at `LABELS_MINOR`.
const LABELS_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["notes_label"];
/**
 * The minor that added receipts for the pages your Sylo changes in a turn (rules 201 to 203). A connection of an older minor gets the
 * `page` frame of each change and no receipt.
 */
export const PAGE_RECEIPTS_MINOR = 15;
// The frame types your Sylo's greeting brought in 1.16 (the client protocol, rules 213 to 221).
const GREETING_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["greet", "greeting_result"];

// The frame types the guided start in the conversation brought in 1.24 (the client protocol, rules 284 to 296).
const ONBOARDING_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["onboarding_answer", "onboarding", "onboarding_result"];
// The frame types the person's feed brought in 1.26 (the client protocol, rules 326 to 336).
const FEED_TYPES: readonly (ClientFrameType | ServerFrameType)[] = [
  "feed_list",
  "feed_refresh",
  "feed_brief_set",
  "feed_delete",
  "feed_restore",
  "feed",
  "feed_brief",
  "feed_page",
  "feed_post",
  "feed_result",
];
// The frame types the feed's pictures and moves brought in 1.35 (the client protocol, rules 478 to 485).
const FEED_VISUALS_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["feed_move", "feed_media_get", "feed_media"];
// The frame types attachments brought in (the client protocol, rules 546 to 575).
const ATTACH_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["attach_put", "attach_get", "attach_result", "attach_body"];
// The frame types the person's ideas brought in (the client protocol, rules 493 to 503).
const IDEAS_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["ideas_list", "idea_state", "idea_rate", "ideas", "idea_result"];
// The frame types the autonomy level and the confirm card brought in 1.17 (the client protocol, rules 222 to 233).
const AUTONOMY_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["autonomy_set", "confirm_answer", "autonomy", "autonomy_result", "confirm_card"];
// The frame types the person's sticker book brought in 1.19 (the client protocol, rules 238 to 249).
const STICKERS_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["stickers_seen", "sticker_claim", "stickers", "sticker_result"];
// The frame types the person's to-dos brought in 1.27 (the client protocol, rules 347 to 358).
const TODOS_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["todo_op", "todos", "todo_result"];
// The frame types your Sylo's journal brought in 1.28 (the client protocol, rules 312 to 325).
const JOURNAL_TYPES: readonly (ClientFrameType | ServerFrameType)[] = [
  "journal_list",
  "journal_day",
  "run_detail_get",
  "journal",
  "journal_entry",
  "journal_summary",
  "journal_page",
  "journal_result",
  "run_detail",
];
// The frame types the Journal's items and period summaries brought in (the client protocol, rules 1046 to 1050).
const JOURNAL_ITEMS_TYPES: readonly (ClientFrameType | ServerFrameType)[] = [
  "journal_items_get",
  "journal_period_get",
  "journal_items",
  "journal_period",
  "journal_changed",
];
// The frame types the documents your Sylo writes brought in (the client protocol, rules 427 to 446).
const ARTIFACTS_TYPES: readonly (ClientFrameType | ServerFrameType)[] = [
  "artifacts_list",
  "artifact_get",
  "artifact_delete",
  "artifact_keep",
  "artifact",
  "artifact_gone",
  "artifacts_page",
  "artifact_body",
  "artifact_result",
];
// The frame types a browser's companion connection and the device list brought in 1.20 (the client protocol, rules 250 to 260).
const COMPANION_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["companion", "companion_refused", "companion_end", "devices", "device_removed"];
// The frame types watching a browser task brought in 1.36 (the client protocol, rules 337 to 346).
const VIEW_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["view_open", "view_control", "view_close", "view_offer", "view_refused", "view_end"];
// The frame types signing in from a device brought in 1.45 (the client protocol, rules 591 to 600).
const SIGNIN_TYPES: readonly (ClientFrameType | ServerFrameType)[] = ["signin", "signin_answer", "signin_decline"];
// The frame types paying from the card store brought (the client protocol, rules 655 to 664).
const PAY_TYPES: readonly (ClientFrameType | ServerFrameType)[] = [
  "pay",
  "pay_request",
  "pay_refused",
  "pay_stop",
  "pay_approve",
  "pay_decline",
  "pay_answer",
  "pay_failed",
  "pay_stop_set",
];
/** The minor that added each frame type, by its name; a type not listed is in 1.0. A connection of an older minor neither sends nor takes it. */
export const typeMinors: ReadonlyMap<string, number> = new Map([
  ...DEVICE_HOST_TYPES.map((type) => [type, 1] as const),
  ...THREAD_TYPES.map((type) => [type, 2] as const),
  ...APPROVAL_TYPES.map((type) => [type, 3] as const),
  ...ROUTINE_TYPES.map((type) => [type, 4] as const),
  ...RUN_NOW_TYPES.map((type) => [type, 6] as const),
  ...ROUTINE_SET_TYPES.map((type) => [type, ROUTINE_SET_MINOR] as const),
  ...NOTES_TYPES.map((type) => [type, 7] as const),
  ...KEEPING_TYPES.map((type) => [type, 9] as const),
  ...DIAGNOSTICS_TYPES.map((type) => [type, DIAGNOSTICS_MINOR] as const),
  ...PAGES_TYPES.map((type) => [type, PAGES_MINOR] as const),
  ...LABELS_TYPES.map((type) => [type, LABELS_MINOR] as const),
  ["page_receipt", PAGE_RECEIPTS_MINOR],
  ["receipt", RECEIPTS_MINOR],
  ["run_step", RUN_PROGRESS_MINOR],
  ["messages_around", MESSAGES_AROUND_MINOR],
  ["messages_page", MESSAGES_AROUND_MINOR],
  ["messages_search", CHAT_SEARCH_MINOR],
  ["search_page", CHAT_SEARCH_MINOR],
  ["voice", VOICE_MINOR],
  ["voice_get", VOICE_MINOR],
  ["voice_result", VOICE_MINOR],
  ["voice_text", TRANSCRIBE_MINOR],
  ["voice_audio", VOICE_MINOR],
  ["sparks_get", SPARKS_MINOR],
  ["sparks", SPARKS_MINOR],
  ["picture_put", PICTURES_MINOR],
  ["picture_remove", PICTURES_MINOR],
  ["picture_get", PICTURES_MINOR],
  ["picture", PICTURES_MINOR],
  ["pictures", PICTURES_MINOR],
  ...ONBOARDING_TYPES.map((type) => [type, ONBOARDING_MINOR] as const),
  ...FEED_TYPES.map((type) => [type, FEED_MINOR] as const),
  ...FEED_VISUALS_TYPES.map((type) => [type, FEED_VISUALS_MINOR] as const),
  ["feed_rate", FEED_RATE_MINOR],
  ...GREETING_TYPES.map((type) => [type, GREETING_MINOR] as const),
  ...AUTONOMY_TYPES.map((type) => [type, AUTONOMY_MINOR] as const),
  ...STICKERS_TYPES.map((type) => [type, STICKERS_MINOR] as const),
  ...COMPANION_TYPES.map((type) => [type, COMPANION_MINOR] as const),
  ...TODOS_TYPES.map((type) => [type, TODOS_MINOR] as const),
  ...JOURNAL_TYPES.map((type) => [type, JOURNAL_MINOR] as const),
  ...JOURNAL_ITEMS_TYPES.map((type) => [type, JOURNAL_ITEMS_MINOR] as const),
  ...SOURCES_TYPES.map((type) => [type, SOURCES_MINOR] as const),
  ...IMPORT_SOURCE_TYPES.map((type) => [type, SOURCE_IMPORT_MINOR] as const),
  ...ARTIFACTS_TYPES.map((type) => [type, ARTIFACTS_MINOR] as const),
  ...VIEW_TYPES.map((type) => [type, BROWSER_VIEW_MINOR] as const),
  ...IDEAS_TYPES.map((type) => [type, IDEAS_MINOR] as const),
  ...ATTACH_TYPES.map((type) => [type, ATTACH_MINOR] as const),
  ...SIGNIN_TYPES.map((type) => [type, SIGNIN_MINOR] as const),
  ...TASK_KEY_TYPES.map((type) => [type, TASK_KEY_MINOR] as const),
  ["signin_mail", SIGNIN_CODE_MINOR],
  ["signin_clear", SIGNIN_LINK_MINOR],
  ["signin_hold", SIGNIN_MINOR],
  ["browser_tasks_get", BROWSER_TASKS_MINOR],
  ["browser_tasks", BROWSER_TASKS_MINOR],
  ...PAY_TYPES.map((type) => [type, PAY_MINOR] as const),
  ["audit_event", AUDIT_MINOR],
  ["delete_message", MESSAGE_DELETE_MINOR],
  ["message_deleted", MESSAGE_DELETE_MINOR],
  ["activity_list", ACTIVITY_MINOR],
  ["activity_page", ACTIVITY_MINOR],
  ["pay_waiting", PAY_WAITING_MINOR],
  ...[...CALL_CLIENT_TYPES, ...CALL_SERVER_TYPES].map((type) => [type, CALL_MINOR] as const),
  ...[...FILES_CLIENT_TYPES, ...FILES_SERVER_TYPES].map((type) => [type, FILES_MINOR] as const),
  ...[...LIBRARY_THUMB_CLIENT_TYPES, ...LIBRARY_THUMB_SERVER_TYPES].map((type) => [type, LIBRARY_THUMB_MINOR] as const),
  ...MESSAGE_STATE_SERVER_TYPES.map((type) => [type, MESSAGE_STATE_MINOR] as const),
  ["revise", REVISE_MINOR],
  ["revise_result", REVISE_MINOR],
  ["connectors", CONNECTORS_MINOR],
  ...[...KNOW_HOW_CLIENT_TYPES, ...KNOW_HOW_SERVER_TYPES].map((type) => [type, KNOW_HOW_MINOR] as const),
  ...[...VAULT_REQUEST_CLIENT_TYPES, ...VAULT_REQUEST_SERVER_TYPES].map((type) => [type, VAULT_REQUEST_MINOR] as const),
  ["apps_set", APPS_MINOR],
  ["apps", APPS_MINOR],
  ["prefs_set", PREFS_MINOR],
  ["prefs", PREFS_MINOR],
  ...REMOTE_CLIENT_TYPES.map((type) => [type, APPS_MINOR] as const),
  ...REMOTE_SERVER_TYPES.map((type) => [type, APPS_MINOR] as const),
  ...[...REMOTE_FOLDERS_CLIENT_TYPES, ...REMOTE_FOLDERS_SERVER_TYPES].map((type) => [type, REMOTE_FOLDERS_MINOR] as const),
  ...[...REMOTE_FILES_CLIENT_TYPES, ...REMOTE_FILES_SERVER_TYPES].map((type) => [type, REMOTE_FILES_MINOR] as const),
  // The answer to `remote_picture` is a `remote_file_part`, so it is as new as that.
  ["remote_picture", REMOTE_FILES_MINOR],
  // Capability `remote_folder_list` (rule 1101): no minor of its own, so the frames are as new as the connection that can speak a capability.
  ...[...REMOTE_FOLDER_CLIENT_TYPES, ...REMOTE_FOLDER_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `remote_file_find` (rule 1111): no minor of its own either.
  ...[...REMOTE_FIND_CLIENT_TYPES, ...REMOTE_FIND_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  ...[...REMOTE_SETUP_CLIENT_TYPES, ...REMOTE_SETUP_SERVER_TYPES].map((type) => [type, REMOTE_SETUP_MINOR] as const),
  ["host_code", APPS_MINOR],
  ...[...HOST_UNIT_HOST_TYPES, ...HOST_UNIT_TO_HOST_TYPES].map((type) => [type, HOST_UNIT_MINOR] as const),
  ...[...DETAILS_CLIENT_TYPES, ...DETAILS_SERVER_TYPES].map((type) => [type, DETAILS_MINOR] as const),
  ["connector_permissions", PERMISSIONS_MINOR],
  ["permissions_result", PERMISSIONS_MINOR],
  ...[...PREAPPROVAL_CLIENT_TYPES, ...PREAPPROVAL_SERVER_TYPES].map((type) => [type, PREAPPROVAL_MINOR] as const),
  ...[...CLIENT_LOG_CLIENT_TYPES, ...CLIENT_LOG_SERVER_TYPES].map((type) => [type, CLIENT_LOG_MINOR] as const),
  ...[...REMINDER_CLIENT_TYPES, ...REMINDER_SERVER_TYPES].map((type) => [type, REMINDERS_MINOR] as const),
  ...[...THUMB_CLIENT_TYPES, ...THUMB_SERVER_TYPES].map((type) => [type, THUMB_MINOR] as const),
  ...VISIBILITY_CLIENT_TYPES.map((type) => [type, VISIBILITY_MINOR] as const),
  ...[...STILL_CLIENT_TYPES, ...STILL_SERVER_TYPES].map((type) => [type, STILL_MINOR] as const),
  ...[...WATCH_CLIENT_TYPES, ...WATCH_SERVER_TYPES].map((type) => [type, WATCH_MINOR] as const),
  ...[...REBUILD_CLIENT_TYPES, ...REBUILD_SERVER_TYPES].map((type) => [type, REBUILD_MINOR] as const),
  ...[...DREAM_CLIENT_TYPES, ...DREAM_SERVER_TYPES].map((type) => [type, DREAM_MINOR] as const),
  // Capability `pod_bundles` (rule 1087): no minor of its own, so the frames are as new as the connection that can speak a capability.
  ...[...POD_BUNDLE_CLIENT_TYPES, ...POD_BUNDLE_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `vault_pod` (rule 1091): the same.
  ...[...POD_LOGIN_CLIENT_TYPES, ...POD_LOGIN_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `pod_made` (rules 1164 to 1167): the same.
  ...[...POD_MADE_CLIENT_TYPES, ...POD_MADE_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `contacts` (rules 1112 to 1115): no minor of its own either.
  ...[...CONTACTS_CLIENT_TYPES, ...CONTACTS_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `requests` (rules 1170 to 1175): the same.
  ...[...REQUESTS_CLIENT_TYPES, ...REQUESTS_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `companion_where` (rule 1103): no minor of its own either.
  ["companion_where", CAPS_MINOR],
  // Capability `chats` (rules 1105 to 1107): no minor of its own either.
  ...(["chat", "chats_get", "chats_page"] as const).map((type) => [type, CAPS_MINOR] as const),
  // Capability `builtin_skills` (rule 1096): no minor of its own either.
  ...[...BUILTIN_SKILLS_CLIENT_TYPES, ...BUILTIN_SKILLS_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `hub_live`: no minor of its own either.
  ...[...HUB_LIVE_CLIENT_TYPES, ...HUB_LIVE_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `ghost` (rules 1127 to 1134): no minor of its own.
  ...[...GHOST_CLIENT_TYPES, ...GHOST_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `look_recipe` (rule 1116): no minor of its own either.
  ...[...LOOK_RECIPE_CLIENT_TYPES, ...LOOK_RECIPE_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `custom_connectors` (rules 1148 to 1155): no minor of its own either.
  ...[...CUSTOM_CLIENT_TYPES, ...CUSTOM_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `task_card_ops`: no minor of its own either.
  ["run_retry", CAPS_MINOR],
  // Capability `music`: no minor of its own either.
  ...[...MUSIC_CLIENT_TYPES, ...MUSIC_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `uncensored` (rules 1135 to 1142): no minor of its own either.
  ...[...UNCENSORED_CLIENT_TYPES, ...UNCENSORED_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `pod_app_routines` (rule 1094): no minor of its own either.
  ...[...POD_APP_ROUTINES_CLIENT_TYPES, ...POD_APP_ROUTINES_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  // Capability `pod_app_server` (rule 1090): no minor of its own either.
  ...[...POD_APP_SERVER_CLIENT_TYPES, ...POD_APP_SERVER_SERVER_TYPES].map((type) => [type, CAPS_MINOR] as const),
  ...[...COMPANION_CONNECT_CLIENT_TYPES, ...COMPANION_CONNECT_SERVER_TYPES].map((type) => [type, COMPANION_CONNECT_MINOR] as const),
  ...[...REMOTE_MODELS_CLIENT_TYPES, ...REMOTE_MODELS_SERVER_TYPES].map((type) => [type, REMOTE_MODELS_MINOR] as const),
  ...[...MODEL_CLIENT_TYPES, ...MODEL_SERVER_TYPES].map((type) => [type, MODEL_MINOR] as const),
  ...[...MODEL_LINK_CLIENT_TYPES, ...MODEL_LINK_SERVER_TYPES].map((type) => [type, MODEL_LINK_MINOR] as const),
  ...[...HOME_CLIENT_TYPES, ...HOME_SERVER_TYPES, ...HOME_RECORD_CLIENT_TYPES, ...HOME_RECORD_SERVER_TYPES].map((type) => [type, HOME_MINOR] as const),
  ...[...HOME_MOVE_CLIENT_TYPES, ...HOME_MOVE_SERVER_TYPES].map((type) => [type, HOME_MINOR] as const),
  ...[...HOME_COMPANION_CLIENT_TYPES, ...HOME_COMPANION_SERVER_TYPES].map((type) => [type, HOME_COMPANION_MINOR] as const),
  ...HOME_BACK_SERVER_TYPES.map((type) => [type, HOME_MINOR] as const),
]);
/** The minor that added the card kind `approval`. */
export const APPROVAL_CARD_MINOR = 3;
/** The minor that added the card kind `routine`. */
export const ROUTINE_CARD_MINOR = 4;
/** The minor that added your Sylo's own reactions: a `reaction` that says whose it is (rule 122). */
export const SYLO_REACTION_MINOR = 5;
/** The minor that added running a routine now (rules 132 to 136). */
export const ROUTINE_RUN_MINOR = 6;
/** The minor that added the person's notes (rules 137 to 153). */
export const NOTES_MINOR = 7;
/** The minor whose sync sends the `run_end` of the runs that ended most recently (rule 154). */
export const ENDED_RUNS_MINOR = 8;
/** How many of the runs that ended most recently a sync of minor 8 or more ends again (rule 154). */
export const ENDED_RUNS_SYNCED = 64;
/** The minor that added the person's setting for what their Sylo keeps (rules 155 to 165). */
export const KEEPING_MINOR = 9;
/**
 * The minor that added a turn's name to `note`, `message` and `delta`, a run's id to `delta`, and the store's marker to `keeping` and
 * `keeping_set` (rules 172 to 178). It added no frame type: a connection of an older minor gets the same frames without those members.
 */
export const TURN_NAMES_MINOR = 11;
/**
 * The minor that added who or what a note is about, `about`, to a listed note, `note` and its `was`, and the ops `note_add`, `note_edit`
 * and `note_restore` (rules 179 to 185). It added no frame type: a connection of an older minor gets and sends the same frames without it.
 */
export const NOTE_SUBJECTS_MINOR = 12;
/**
 * The minor that added what the person would like to be called, `personName`, to both `profile` frames (rules 234 to 237). It added no frame
 * type: a connection of an older minor gets your Sylo's `profile` without it, and sends its own without it, which leaves the name as held.
 */
export const PERSON_NAME_MINOR = 18;
/** The frame types that may be longer than `MAX_FRAME_BYTES`, up to `MAX_PAGE_FRAME_BYTES`: the two that carry an article whole (rule 194). */
export const ARTICLE_FRAME_TYPES: ReadonlySet<string> = new Set(["page_edit", "page_article"]);
/** The largest frame of any type: a document's body whole (rule 437). */
export const MAX_LONGEST_FRAME_BYTES = MAX_ARTIFACT_BODY_FRAME_BYTES;
/** The most UTF-8 bytes a frame of this type may be: rule 1's, but for an article whole (rule 194), a document's body (rule 437) and a picture (rule 484). */
export function frameLimit(type: string): number {
  if (type === "artifact_body") {
    return MAX_ARTIFACT_BODY_FRAME_BYTES;
  }
  if (type === "feed_media") {
    return MAX_FEED_MEDIA_FRAME_BYTES;
  }
  if (type === "attach_body") {
    return MAX_ATTACH_BODY_FRAME_BYTES;
  }
  if (DATA_LARGE_TYPES.has(type)) {
    return MAX_DATA_FRAME_BYTES;
  }
  return ARTICLE_FRAME_TYPES.has(type) ? MAX_PAGE_FRAME_BYTES : MAX_FRAME_BYTES;
}

/**
 * The minor a frame needs: its type's, for an approval or a routine card the minor that added that kind (rules 94 and 111), for a
 * `reaction` that says whose it is the minor that added `from` (rule 122), for a `welcome` the minor that added the newest member it
 * carries: a companion's challenge (rule 250), or the server's highest minor (rule 10), and for an `error` the minor that added its code.
 */
export function frameMinor(frame: { readonly type: string }): number {
  const kind: unknown = Reflect.get(frame, "kind");
  if (frame.type === "card" && kind === "approval") {
    return Math.max(APPROVAL_CARD_MINOR, repeatMemberMinor(frame));
  }
  if (frame.type === "card" && kind === "routine") {
    return routineCardMinor(frame);
  }
  // Any `from`, not only the one this version knows: a frame an older client would refuse never reaches it.
  if (frame.type === "reaction" && Reflect.get(frame, "from") !== undefined) {
    return SYLO_REACTION_MINOR;
  }
  const welcomed = frame.type === "welcome" ? welcomeMinor(frame) : undefined;
  if (welcomed !== undefined) {
    return welcomed;
  }
  if (frame.type === "error" && Reflect.get(frame, "code") === "unknown_account") {
    return UNKNOWN_ACCOUNT_MINOR;
  }
  // A fact marked sensitive is told to no connection below `SOURCES_MINOR`, whole: it has no way to hide it (rule 377). Its removal holds no word and goes to all.
  if (frame.type === "note" && Reflect.get(frame, "sensitive") === true) {
    return SOURCES_MINOR;
  }
  return Math.max(typeMinors.get(frame.type) ?? 0, memberMinor(frame), scopeMinor(frame), receiptMinor(frame), shownMinor(frame));
}

// The minor a `welcome` needs: the capabilities it answers with (rule 10), a companion's challenge (rule 250), or the server's highest minor (rule 10).
function welcomeMinor(frame: { readonly type: string }): number | undefined {
  if (Reflect.get(frame, "caps") !== undefined) {
    return CAPS_MINOR;
  }
  if (Reflect.get(frame, "challenge") !== undefined) {
    return COMPANION_MINOR;
  }
  return Reflect.get(frame, "serverMinor") === undefined ? undefined : DIAGNOSTICS_MINOR;
}

// An `apps_set` that carries `shown` goes to no connection below the minor that added it (rule 836): an older server would refuse the whole frame.
function shownMinor(frame: { readonly type: string }): number {
  return frame.type === "apps_set" && Reflect.get(frame, "shown") !== undefined ? HUB_SHOWN_MINOR : 0;
}

// The card for an item taken off the list is told to no connection below the minor that added it: an older client would refuse its change (rule 1011).
function receiptMinor(frame: { readonly type: string }): number {
  return frame.type === "receipt" && Reflect.get(frame, "kind") === "todo" && Reflect.get(frame, "change") === "removed" ? RECEIPT_SCHEDULE_MINOR : 0;
}

// A request naming `workspace` goes to no connection below the minor that added it (rule 102): an older client would refuse its scope.
function scopeMinor(frame: { readonly type: string }): number {
  return frame.type === "intent_request" && Reflect.get(frame, "scope") === "workspace" ? WORKSPACE_MINOR : 0;
}

// A routine card's minor: one that names skills goes to no connection below the minor that added them (rule 841).
function routineCardMinor(frame: { readonly type: string }): number {
  const schedule: unknown = Reflect.get(frame, "schedule");
  if (typeof schedule === "object" && schedule !== null && Reflect.get(schedule, "dates") !== undefined) {
    return SCHEDULE_DATES_MINOR;
  }
  if (Reflect.get(frame, "look") !== undefined) {
    return LOOK_MINOR;
  }
  if (Reflect.get(frame, "watch") !== undefined) {
    return WATCH_MINOR;
  }
  return Reflect.get(frame, "skills") === undefined ? ROUTINE_CARD_MINOR : APPS_MINOR;
}

// The minor a host frame's member needs: the proof of a host's device and what it signs (rules 972 to 977), the box's code host (rule 888), the computer a
// `host_hello` names (rule 825), the number and the `result` of a `host_code` (rules 882 to 884), its `command` and `command_over` (rules 1036 and 1037), what a call says of its work (rule 981) and the lift of the
// person's yes (rule 981). The highest of what the frame carries, for a server that has said it reads them.
function hostMemberMinor(frame: { readonly type: string }): number {
  const has = (name: string): boolean => Reflect.get(frame, name) !== undefined;
  const needs: readonly (readonly [boolean, number])[] = [
    [frame.type === "host_hello" && has("proof"), HOST_PROOF_MINOR],
    [frame.type === "host_result" && Reflect.get(frame, "outcome") === "approved", HOST_PROOF_MINOR],
    [frame.type === "host_call" && (has("action") || has("commit")), HOST_PROOF_MINOR],
    [frame.type === "host_call" && has("lift"), HOST_LIFT_MINOR],
    [frame.type === "host_result" && (has("held") || has("lifted")), HOST_LIFT_MINOR],
    [frame.type === "host_call" && has("readOutside"), HOST_READ_MINOR],
    [frame.type === "host_hello" && Reflect.get(frame, "platform") === "cloud", CLOUD_HOST_MINOR],
    [frame.type === "host_hello" && has("machine"), HOST_MACHINE_MINOR],
    [frame.type === "host_code" && (has("seq") || Reflect.get(frame, "event") === "result"), CODE_REPORT_MINOR],
    [frame.type === "host_code" && (Reflect.get(frame, "event") === "command" || Reflect.get(frame, "event") === "command_over"), CODE_COMMAND_MINOR],
  ];
  return Math.max(0, ...needs.flatMap(([applies, minor]) => (applies ? [minor] : [])));
}

// A login to add with no site, and a request for the person's details, go to no connection below the minor that added them (rule 824): an older device would refuse the ask.
function vaultRequestMinor(frame: { readonly type: string }): number {
  const ask = Reflect.get(frame, "ask");
  const what = typeof ask === "object" && ask !== null ? Reflect.get(ask, "what") : undefined;
  if (what === "details" || (what === "login" && Reflect.get(ask, "site") === undefined)) {
    return vaultAskMinor(ask as Parameters<typeof vaultAskMinor>[0]);
  }
  return 0;
}

// A token recogniser's payment goes to no older connection whole (rule 753); these members are what show it in a frame.
function payMemberMinor(frame: { readonly type: string }): number {
  const payState = frame.type === "pay" || frame.type === "pay_waiting" ? Reflect.get(frame, "state") : undefined;
  return payState === "submitted" || (frame.type === "pay" && Reflect.get(frame, "follows") !== undefined) ? TOKEN_PAY_MINOR : 0;
}

// A payment request, and a purchase's approval card, that repeats an earlier purchase go to no connection below the minor that shows it (rule 1001): an older build would
// show a second payment as an ordinary one.
function repeatMemberMinor(frame: { readonly type: string }): number {
  const shown = frame.type === "pay" || (frame.type === "card" && Reflect.get(frame, "kind") === "approval");
  return shown && Reflect.get(frame, "repeat") !== undefined ? PAY_REPEAT_MINOR : 0;
}

// A link's request is told whole or not at all: stripped of `link` it would be a code's request with nothing to fill (rule 739).
function linkMemberMinor(frame: { readonly type: string }): number {
  return frame.type === "signin" && Reflect.get(frame, "link") === true ? SIGNIN_LINK_MINOR : 0;
}

// A rebuild's `check` asks of none below the minor that added it (rule 969).
function rebuildMemberMinor(frame: { readonly type: string }): number {
  return frame.type === "pages_rebuild" && Reflect.get(frame, "check") !== undefined ? REBUILD_PROGRESS_MINOR : 0;
}

// A read of a session from its end, or above a line, asks of none below the minor that added it, nor is it answered with `first` and `earlier` (rule 844).
function remoteTailMemberMinor(frame: { readonly type: string }): number {
  const asks = frame.type === "remote_read" && (Reflect.get(frame, "last") !== undefined || Reflect.get(frame, "before") !== undefined);
  // Only a read that names a task asks of the minor; the answer's `tasks` are told or left out by the connection's minor (`forMinor`), as a run's `resumes` are, since the edge names them whenever the host does.
  if (frame.type === "remote_read" && Reflect.get(frame, "task") !== undefined) {
    return REMOTE_TASKS_MINOR;
  }
  return asks || (frame.type === "remote_lines" && Reflect.get(frame, "first") !== undefined) ? REMOTE_TAIL_MINOR : 0;
}

// The minor a view frame's member needs: a sealed offer's grant goes to no connection below the minor that added it (rule 766), and a view's shape is asked of
// none below the minor that added it (rule 338).
function viewMemberMinor(frame: { readonly type: string }): number {
  if (frame.type === "view_open" && Reflect.get(frame, "shape") !== undefined) {
    return VIEW_WHY_MINOR;
  }
  return frame.type === "view_offer" && Reflect.get(frame, "hands") !== undefined ? VIEW_HANDS_MINOR : 0;
}

// The minor a frame's member needs, where the member is all that is new about it: a `send` that names attachments (rule 548) or the message it
// answers (rule 640), a `todo_op` that renames (rule 613), and a `pay` or `pay_waiting` that is submitted or follows another (rule 756).
function memberMinor(frame: { readonly type: string }): number {
  if (frame.type === "todo_op" && Reflect.get(frame, "op") === "rename") {
    return TODO_NAME_MINOR;
  }
  if (frame.type === "send" && Reflect.get(frame, "replyTo") !== undefined) {
    return REPLY_MINOR;
  }
  if (frame.type === "vault_request") {
    return vaultRequestMinor(frame);
  }
  // A picture's library item goes to no connection below the minor that added it (rule 910).
  if (frame.type === "artifact" && Reflect.get(Reflect.get(frame, "artifact") ?? {}, "kind") === "picture") {
    return PICTURE_MINOR;
  }
  const viewed = Math.max(viewMemberMinor(frame), linkMemberMinor(frame), rebuildMemberMinor(frame), remoteTailMemberMinor(frame));
  if (viewed > 0) {
    return viewed;
  }
  const hosted = hostMemberMinor(frame);
  if (hosted > 0) {
    return hosted;
  }
  if (payMemberMinor(frame) > 0) {
    return TOKEN_PAY_MINOR;
  }
  if (repeatMemberMinor(frame) > 0) {
    return PAY_REPEAT_MINOR;
  }
  return frame.type === "send" && Reflect.get(frame, "attachments") !== undefined ? ATTACH_MINOR : 0;
}

/**
 * A server frame as a connection of `minor` reads it: below the minor that added them, without the subjects of a note, a page's notes and
 * a `was` (rule 184), the turn a `note`, a `message` or a `delta` names, the run a `delta` names, and the marker a `keeping` carries (rule
 * 177), and a run's progress, brief and kind (rule 282). An older client refuses a member it doesn't know, and loses nothing by their absence:
 * the frame says what it always said. A UI block
 * in a `message`'s or a `delta`'s text changes no member, so it isn't written here: below `UI_BLOCKS_MINOR` the server sends the block's
 * plain text in its place (rule 275), with `uiTextForMinor` from `@sylo/protocol/client/ui`, which reads this module and so can't be read by it.
 */
export function forMinor(frame: ServerFrame, minor: number): ServerFrame {
  const attached = minor >= ATTACH_MINOR ? frame : withoutAttachments(frame);
  const unnamed = minor >= TODO_NAME_MINOR ? attached : withoutTodoNames(attached);
  const opened = minor >= OPEN_BROWSER_MINOR ? unnamed : withoutOpenBrowser(unnamed);
  const sited = minor >= RUN_SITE_MINOR ? opened : withoutRunSite(opened);
  const documented = minor >= ARTIFACTS_MINOR ? sited : withoutArtifacts(sited);
  const pasted = minor >= SOURCE_IMPORT_MINOR ? documented : withoutImports(documented);
  const cited = minor >= SOURCES_MINOR ? pasted : withoutSources(pasted);
  const browser = minor >= BROWSER_VIEW_MINOR ? cited : withoutBrowserView(cited);
  const progress = minor >= RUN_PROGRESS_MINOR ? browser : withoutRunProgress(browser);
  const spoken = minor >= VOICE_MINOR ? progress : withoutVoice(progress);
  const later = forMinorLater(spoken, minor);
  const named = minor >= PERSON_NAME_MINOR ? later : withoutPersonName(later);
  const read = minor >= NOTE_SUBJECTS_MINOR ? named : withoutSubjects(named);
  const turned = minor >= TURN_NAMES_MINOR ? read : withoutTurns(read);
  return minor >= FEED_VISUALS_MINOR ? turned : withoutFeedVisuals(turned);
}

/**
 * How a server frame is lowered for a connection that does not speak a capability (`caps.ts`): the frame without the members and values the capability added,
 * or a throw of `FrameError` for a frame type it added whole, as a type a minor doesn't define throws. One entry for each capability that adds to the wire, sorted
 * by name, one to a line. `encodeServerFrame` applies them with the connection's `Speech`; a bare minor speaks no capabilities, so a call site that does not pass
 * one is sent the lowered frame (rule 10).
 */
export const CAP_LOWERINGS: Lowerings = [
  ["app_folders", withoutAppFolders],
  ["attach_eight", withoutAttachEight],
  ["box_window_view", withoutBoxWindowView],
  ["builtin_skills", withoutBuiltinSkills],
  ["card_left_off", withoutCardLeftOff],
  ["catalogue_connect", withoutCatalogueOffer],
  ["chat_turns", withoutChatTurns],
  ["chats", withoutChats],
  ["code_session_first", withoutCodeSessionFirst],
  ["companion_where", withoutCompanionWhere],
  ["connector_names", withoutConnectorNames],
  // one that says `requests` without `contacts` is read as saying neither
  ["contacts", (frame) => withoutRequests(withoutContacts(frame))],
  ["custom_connectors", withoutCustomConnectors],
  ["data_plane", withoutDataPlane],
  ["delta_replace", withoutDeltaReplace],
  ["doc_trash", withoutDocTrash],
  ["docs_in_drive", withoutDocsInDrive],
  ["drive_big_files", withoutDriveBigFiles],
  ["drive_folders", withoutDriveFolders],
  ["drive_locked", withoutDriveLocked],
  ["drive_media", withoutDriveMedia],
  ["drive_places", withoutDrivePlaces],
  ["drive_trash", withoutDriveTrash],
  ["fact_day", withoutFactDay],
  ["feed_end", withoutFeedEnd],
  ["ghost", withoutGhost],
  ["history_import", withoutHistoryImport],
  ["home_back_counts", withoutHomeBackCounts],
  ["home_back_partial", withoutHomeBackPartial],
  ["home_back_progress", withoutHomeBackProgress],
  ["hub_live", withoutHubLive],
  ["hub_says", withoutHubSays],
  ["import_forgotten", withoutImportForgotten],
  ["import_known", withoutImportKnown],
  ["import_status", withoutImportStatus],
  ["journal_today", withoutJournalToday],
  ["know_how_told", withoutKnowHowTold],
  ["look_recipe", withoutLookRecipe],
  ["music", withoutMusic],
  ["music_limit", withoutMusicLimit],
  ["opening_place", withoutOpeningPlace],
  ["page_turns", withoutPageTurns],
  ["pod_app_numbers", withoutPodAppNumbers],
  ["pod_app_routines", withoutPodAppRoutines],
  ["pod_app_server", withoutPodAppServer],
  ["pod_app_update", withoutPodAppUpdate],
  ["pod_bundles", withoutPodBundles],
  ["pod_made", withoutPodMade],
  ["profile_person", withoutPersonOnlyProfile],
  ["remote_by_sylo", withoutRemoteBySylo],
  ["remote_deliver", withoutRemoteDeliver],
  ["remote_elsewhere", withoutRemoteElsewhere],
  ["remote_file_find", withoutRemoteFileFind],
  ["remote_folder_list", withoutRemoteFolderList],
  ["remote_follow", withoutRemoteFollow],
  ["remote_grant", withoutRemoteGrant],
  ["remote_line_times", withoutRemoteLineTimes],
  ["remote_list_away", withoutRemoteListAway],
  ["remote_machine", withoutRemoteMachine],
  ["remote_marks", withoutRemoteMarks],
  ["remote_model", withoutRemoteModel],
  ["remote_move", withoutRemoteMove],
  ["remote_prose", withoutRemoteProse],
  ["remote_read", withoutRemoteRead],
  ["remote_readiness", withoutRemoteReadiness],
  ["remote_task_facts", withoutRemoteTaskFacts],
  ["reply_opener", withoutReplyOpener],
  ["reply_tasks", withoutReplyTasks],
  ["requests", withoutRequests],
  ["routine_ran_now", withoutRoutineRanNow],
  ["routine_resign", withoutRoutineResign],
  ["routine_run_end", withoutRoutineRunEnd],
  ["run_app", withoutRunApp],
  ["run_end_limit", withoutRunEndLimit],
  ["run_page", withoutRunPage],
  ["run_title", withoutRunTitle],
  ["screen_holds", withoutScreenHolds],
  ["send_not_kept", withoutSendNotKept],
  ["server_proof", withoutServerProof],
  ["signin_code_ask", withoutSigninCodeAsk],
  ["signin_hold", withoutSigninHold],
  ["signin_username", withoutSigninUsername],
  ["signin_vault_unreadable", withoutSigninVaultUnreadable],
  ["slack_via", withoutSlackVia],
  ["sparks_music", withoutSparksMusic],
  ["step_code", withoutStepCode],
  ["storage_overage", withoutStorageOverage],
  ["sylo_began", withoutSyloBegan],
  ["task_kept", withoutTaskKept],
  ["task_record", withoutTaskRecord],
  ["uncensored", withoutUncensored],
  ["vault_holder", withoutVaultHolder],
  ["vault_login_choices", withoutVaultLoginChoices],
  ["vault_make", withoutVaultMake],
  ["vault_pod", withoutVaultPod],
  ["web_vault", withoutWebVault],
  ["windows_host", withoutWindowsHosts],
];

// A person's message as a connection that did not say `attach_eight` reads it: its first 6 attachments, the most that connection's build takes in a message
// (change `attach_eight`). A message of 6 or fewer is as it was.
function withoutAttachEight(frame: ServerFrame): ServerFrame {
  const cut = <Message extends { readonly from: string; readonly attachments?: readonly unknown[] }>(message: Message): Message =>
    message.from === "person" && message.attachments !== undefined && message.attachments.length > ATTACH_LIMITS.perMessageBeforeEight
      ? { ...message, attachments: message.attachments.slice(0, ATTACH_LIMITS.perMessageBeforeEight) }
      : message;
  if (frame.type === "messages_page") {
    return frame.messages.some((message) => cut(message) !== message) ? { ...frame, messages: frame.messages.map(cut) } : frame;
  }
  return frame.type === "message" ? cut(frame) : frame;
}

// A person's message that came over Slack as a connection that did not say `slack_via` reads it: without `via`, which its strict schema refuses. On a `message` and in a
// `messages_page`; no other frame carries a person's message.
function withoutSlackVia(frame: ServerFrame): ServerFrame {
  const bare = <Message extends { readonly from: string }>(message: Message): Message => {
    if (message.from !== "person" || !("via" in message)) {
      return message;
    }
    const { via: _via, ...rest } = message as Message & { readonly via?: unknown };
    return rest as unknown as Message;
  };
  if (frame.type === "messages_page") {
    return frame.messages.some((message) => bare(message) !== message) ? { ...frame, messages: frame.messages.map(bare) } : frame;
  }
  return frame.type === "message" ? bare(frame) : frame;
}

// The usage frame as a connection that did not say `storage_overage` reads it (change `storage_overage`): without the overage member.
function withoutStorageOverage(frame: ServerFrame): ServerFrame {
  if (frame.type !== "usage" || frame.overage === undefined) {
    return frame;
  }
  const { overage: _overage, ...rest } = frame;
  return rest;
}

// The usage frame as a connection that did not say `docs_in_drive` reads it (change `docs_in_drive`): without the member, so its Library counts 600 documents as today.
function withoutDocsInDrive(frame: ServerFrame): ServerFrame {
  if (frame.type !== "usage" || frame.docsInDrive === undefined) {
    return frame;
  }
  const { docsInDrive: _docsInDrive, ...rest } = frame;
  return rest;
}

// A note as a connection that did not say `fact_day` reads it: without the day the fact was said (change `fact_day`).
function withoutFactDay(frame: ServerFrame): ServerFrame {
  const bare = <Note extends { readonly day?: unknown }>(note: Note): Note => {
    if (note.day === undefined) {
      return note;
    }
    const { day: _day, ...rest } = note;
    return rest as unknown as Note;
  };
  if (frame.type === "note") {
    return bare(frame);
  }
  if (frame.type === "notes_page") {
    return frame.notes.every((note) => bare(note) === note) ? frame : { ...frame, notes: frame.notes.map(bare) };
  }
  if (frame.type === "receipt" && frame.kind === "note" && frame.shown !== undefined) {
    const shown = bare(frame.shown);
    return shown === frame.shown ? frame : { ...frame, shown };
  }
  return frame;
}

// Today's page as a connection that did not say `journal_today` reads it (change `journal_today`): without the lines of conversations that are over, and without
// `live` when none is left, so an older app never draws a finished conversation as going.
function withoutJournalToday(frame: ServerFrame): ServerFrame {
  if (frame.type !== "journal_items" || frame.live === undefined) {
    return frame;
  }
  const going = frame.live.filter((each) => each.over !== true);
  if (going.length === frame.live.length) {
    return frame;
  }
  const { live: _live, ...rest } = frame;
  return going.length === 0 ? rest : { ...rest, live: going };
}

// The feed's marker as a connection that did not say `feed_end` reads it (change `feed_end`): without how the last update ended, which that connection's
// schema refuses as a member it does not know.
function withoutFeedEnd(frame: ServerFrame): ServerFrame {
  if (frame.type !== "feed" || frame.ended === undefined) {
    return frame;
  }
  const { ended: _ended, ...rest } = frame;
  return rest;
}

// The apps record as a connection that did not say `hub_says` reads it (change `hub_says`): without the app's words, and `paused` as `running`, which is what that
// connection's schema knows of an app that is not held, failing or off.
function withoutHubSays(frame: ServerFrame): ServerFrame {
  if (frame.type !== "apps" || frame.hub === undefined) {
    return frame;
  }
  const lowered = Object.fromEntries(
    Object.entries(frame.hub).map(([app, each]) => {
      const { says: _says, ...rest } = each;
      return [app, each.state === "paused" ? { ...rest, state: "running" as const } : rest];
    }),
  );
  return { ...frame, hub: lowered };
}

// A history import's reading (change `history_import`) as a connection that did not say `history_import` reads it: the `history` member gone, and what its
// schema refuses made right. A reading of a history walks its days and may keep more facts than a paste can, so `chunks` and `done` are cut to the 200 a paste's
// reading has, in proportion (a reading is `done` exactly when all chunks are, and never before: the fraction of the bar stays right) and `facts` and `same` to 2000.
// A client without the capability also never sees a `source_resume` result of a history it does not know: it has no way to send the frame (`CAP_CLIENT_CHECKS`).
function withoutHistoryImport(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "source":
      return frame.extraction === undefined ? frame : { ...frame, extraction: oldExtraction(frame.extraction) };
    case "sources_page":
      return frame.sources.every((source) => source.extraction === undefined)
        ? frame
        : {
            ...frame,
            sources: frame.sources.map((source) => (source.extraction === undefined ? source : { ...source, extraction: oldExtraction(source.extraction) })),
          };
    case "source_view": {
      const extraction = frame.source?.extraction;
      return frame.source === undefined || extraction === undefined ? frame : { ...frame, source: { ...frame.source, extraction: oldExtraction(extraction) } };
    }
    default:
      return frame;
  }
}

// An import the person forgot (change `import_forgotten`) as a connection that did not say `import_forgotten` reads it: never listed (a page of sources
// without it), a `source_view` of it the `gone` of a source nothing keeps, and a `source` frame of it the record of a source that is no more, `deleted` with
// the time it was forgotten and no word (a `source` frame has no older form for "removed": that is a `sources` frame, which the desk's own telling sends). A
// history's `knownGone` is dropped in every frame that holds one.
function withoutImportForgotten(frame: ServerFrame): ServerFrame {
  const bare = (extraction: Extraction): Extraction => {
    const { history } = extraction;
    if (history?.knownGone === undefined) {
      return extraction;
    }
    const { knownGone: _knownGone, ...rest } = history;
    return { ...extraction, history: rest };
  };
  const plain = <Source extends { readonly extraction?: Extraction }>(source: Source): Source =>
    source.extraction === undefined ? source : { ...source, extraction: bare(source.extraction) };
  switch (frame.type) {
    case "source": {
      if (frame.state !== "forgotten") {
        return plain(frame);
      }
      const { extraction: _extraction, hasBody: _hasBody, ...rest } = frame;
      return { ...rest, state: "deleted" };
    }
    case "sources_page":
      return { ...frame, sources: frame.sources.filter((source) => source.state !== "forgotten").map(plain) };
    case "source_view":
      if (frame.source?.state === "forgotten") {
        return { type: "source_view", requestId: frame.requestId, code: "gone" };
      }
      return frame.source === undefined ? frame : { ...frame, source: plain(frame.source) };
    default:
      return frame;
  }
}

// A history's progress (change `import_known`) as a connection that did not say `import_known` reads it: without `known` and `knownAt`; `read` stays as it is.
function withoutImportKnown(frame: ServerFrame): ServerFrame {
  const bare = (extraction: Extraction): Extraction => {
    const { history } = extraction;
    if (history === undefined || (history.known === undefined && history.knownAt === undefined && history.knownGone === undefined)) {
      return extraction;
    }
    const { known: _known, knownAt: _knownAt, knownGone: _knownGone, ...rest } = history;
    return { ...extraction, history: rest };
  };
  switch (frame.type) {
    case "source":
      return frame.extraction === undefined ? frame : { ...frame, extraction: bare(frame.extraction) };
    case "sources_page":
      return {
        ...frame,
        sources: frame.sources.map((source) => (source.extraction === undefined ? source : { ...source, extraction: bare(source.extraction) })),
      };
    case "source_view":
      return frame.source?.extraction === undefined ? frame : { ...frame, source: { ...frame.source, extraction: bare(frame.source.extraction) } };
    default:
      return frame;
  }
}

// The guided start's place step (change `opening_place`) as a connection that did not say `opening_place` reads it: the `place` member gone. Its `PlaceAsk()` card is
// lowered with the block's other capability-gated components, to the plain text it reads as.
function withoutOpeningPlace(frame: ServerFrame): ServerFrame {
  if (frame.type !== "onboarding" || frame.place === undefined) {
    return frame;
  }
  const { place: _place, ...rest } = frame;
  return rest;
}

// An import's status, and the source Sylo's end message names, as a connection that did not say `import_status` reads them: both gone (change `import_status`).
function withoutImportStatus(frame: ServerFrame): ServerFrame {
  const bare = <Source extends { readonly status?: unknown }>(source: Source): Source => {
    if (source.status === undefined) {
      return source;
    }
    const { status: _status, ...rest } = source;
    return rest as unknown as Source;
  };
  const bareMessage = <Message extends { readonly from: string; readonly source?: unknown }>(message: Message): Message => {
    if (message.from !== "sylo" || message.source === undefined) {
      return message;
    }
    const { source: _source, ...rest } = message;
    return rest as unknown as Message;
  };
  switch (frame.type) {
    case "source":
      return bare(frame);
    case "sources_page":
      return frame.sources.every((source) => bare(source) === source) ? frame : { ...frame, sources: frame.sources.map(bare) };
    case "source_view": {
      if (frame.source === undefined) {
        return frame;
      }
      const source = bare(frame.source);
      return source === frame.source ? frame : { ...frame, source };
    }
    case "message":
      return bareMessage(frame);
    case "messages_page":
      return frame.messages.every((message) => bareMessage(message) === message) ? frame : { ...frame, messages: frame.messages.map(bareMessage) };
    default:
      return frame;
  }
}

function oldExtraction(extraction: Extraction): Extraction {
  const { history, ...rest } = extraction;
  if (history === undefined) {
    return extraction;
  }
  const chunks = Math.min(extraction.chunks, MAX_EXTRACTION_CHUNKS);
  return {
    ...rest,
    chunks,
    done: oldDone(extraction, chunks),
    facts: Math.min(extraction.facts, MAX_EXTRACTION_COUNT),
    same: Math.min(extraction.same, MAX_EXTRACTION_COUNT),
  };
}

// The days read as a share of the 200 chunks an old client reads: never all of them before the reading is done, and all of them when it is.
function oldDone(extraction: Extraction, chunks: number): number {
  if (chunks === extraction.chunks) {
    return extraction.done;
  }
  return extraction.state === "done" ? chunks : Math.min(Math.floor((extraction.done * chunks) / extraction.chunks), chunks - 1);
}

// A view of pictures has no older form (change box_window_view): a connection that does not speak it is never offered one, and is refused it here.
function withoutBoxWindowView(frame: ServerFrame): ServerFrame {
  if (frame.type === "view_offer" && frame.pictures === true) {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The turn a page's message names (rule 172) goes to a connection that said `page_turns` only: a client that did not refuses a member it does not know.
function withoutPageTurns(frame: ServerFrame): ServerFrame {
  if (frame.type !== "messages_page" || !frame.messages.some((message) => message.from === "sylo" && message.turn !== undefined)) {
    return frame;
  }
  return {
    ...frame,
    messages: frame.messages.map((message) => {
      if (message.from !== "sylo" || message.turn === undefined) {
        return message;
      }
      const { turn: _, ...rest } = message;
      return rest;
    }),
  };
}

// The turn that started a task (rule 172) goes to a connection that said `reply_tasks` only: on `run_start` and `run_detail`, and on the messages the task wrote (a
// `message` or a page's member that carries a `runId`). A client that did not refuses a member it does not know, and a message that names both a turn and a run.
function withoutReplyTasks(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "run_start":
    case "run_detail": {
      if (frame.turn === undefined) {
        return frame;
      }
      const { turn: _, ...rest } = frame;
      return rest;
    }
    case "message": {
      if (frame.from !== "sylo" || frame.runId === undefined || frame.turn === undefined) {
        return frame;
      }
      const { turn: _, ...rest } = frame;
      return rest;
    }
    case "messages_page": {
      if (!frame.messages.some((message) => message.from === "sylo" && message.runId !== undefined && message.turn !== undefined)) {
        return frame;
      }
      return {
        ...frame,
        messages: frame.messages.map((message) => {
          if (message.from !== "sylo" || message.runId === undefined || message.turn === undefined) {
            return message;
          }
          const { turn: _, ...rest } = message;
          return rest;
        }),
      };
    }
    default:
      return frame;
  }
}

// The message that opened the reply a task was started in (rule 172) goes to a connection that said `reply_opener` only: on `run_start` and `run_detail`, and on the
// messages the task wrote (a `message` or a page's member that carries a `runId`). A client that did not refuses a member it does not know.
function withoutReplyOpener(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "run_start":
    case "run_detail":
    case "message": {
      if (frame.type === "message" && frame.from !== "sylo") {
        return frame;
      }
      if (frame.opener === undefined) {
        return frame;
      }
      const { opener: _, ...rest } = frame;
      return rest as ServerFrame;
    }
    case "messages_page": {
      if (!frame.messages.some((message) => message.from === "sylo" && message.opener !== undefined)) {
        return frame;
      }
      return {
        ...frame,
        messages: frame.messages.map((message) => {
          if (message.from !== "sylo" || message.opener === undefined) {
            return message;
          }
          const { opener: _, ...rest } = message;
          return rest;
        }),
      };
    }
    default:
      return frame;
  }
}

// A read's lines as a connection that does not speak `remote_prose` reads them (rule 844): each line break the host wrote in the program's words (U+2028) a space, and
// no line longer than 2000 code points (cut at a space, with an ellipsis), which its schema refuses. A line is cut and never dropped, so `cursor` and `more` stay right,
// and the sum of the lines only shrinks.
function withoutRemoteProse(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_lines" || !frame.lines.some((line) => line.includes("\u2028") || [...line].length > MAX_REMOTE_LINE_BEFORE_PROSE)) {
    return frame;
  }
  return { ...frame, lines: frame.lines.map(flatRemoteLine) };
}

function flatRemoteLine(line: string): string {
  const flat = line.replace(/[ \t]*\u2028+/gu, " ");
  const points = [...flat];
  if (points.length <= MAX_REMOTE_LINE_BEFORE_PROSE) {
    return flat;
  }
  // 1999 points and the ellipsis: a word the cut falls inside goes whole, as the host's own cuts do
  const kept = points.slice(0, MAX_REMOTE_LINE_BEFORE_PROSE - 1);
  const inside = points[MAX_REMOTE_LINE_BEFORE_PROSE - 1] !== " ";
  const end = inside ? kept.lastIndexOf(" ") : kept.length;
  return `${kept
    .slice(0, end > 0 ? end : kept.length)
    .join("")
    .trimEnd()}…`;
}

// The follow (capability `remote_follow`, rule 844) as a connection that does not speak it reads a read's answer: without `follows`, which its strict schema refuses; and
// `remote_moved` is a type it does not define.
function withoutRemoteFollow(frame: ServerFrame): ServerFrame {
  if (frame.type === "remote_moved") {
    throw new FrameError("unknown_frame");
  }
  if (frame.type !== "remote_lines" || frame.follows === undefined) {
    return frame;
  }
  const { follows: _, ...rest } = frame;
  return rest;
}

// A read's marks of the lines your Sylo sent (capability `remote_by_sylo`, rule 844) as a connection that does not speak it reads the answer: without `bySylo`, which its strict
// schema refuses. Those lines are then the transcript's `you said:` lines, as they were before.
function withoutRemoteBySylo(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_lines" || frame.bySylo === undefined) {
    return frame;
  }
  const { bySylo: _, ...rest } = frame;
  return rest;
}

// A read's line times (capability `remote_line_times`, rule 844) as a connection that does not speak it reads the answer: without `times`, which its strict schema refuses.
// Those lines then carry no time, as they did.
function withoutRemoteLineTimes(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_lines" || frame.times === undefined) {
    return frame;
  }
  const { times: _, ...rest } = frame;
  return rest;
}

// The computers whose sessions are not in a list (capability `remote_list_away`, rule 844) as a connection that does not speak it reads the list: without `away`, which its strict
// schema refuses. It then lists what came, as it did.
function withoutRemoteListAway(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_sessions" || frame.away === undefined) {
    return frame;
  }
  const { away: _, ...rest } = frame;
  return rest;
}

// What the person has read, kept with the marks (capability `remote_read`) as a connection that does not speak it reads the set: without `read`, which its strict schema refuses; a mark
// that held only that is left out.
function withoutRemoteRead(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_marks" || !frame.marks.some((mark) => mark.read !== undefined)) {
    return frame;
  }
  const marks = frame.marks.flatMap((mark) => {
    const { read: _, ...rest } = mark;
    return mark.read !== undefined && rest.name === undefined && rest.archived === undefined && rest.deleted === undefined ? [] : [rest];
  });
  return { ...frame, marks };
}

// A session whose words go through the program that owns it (capability `remote_deliver`) as a connection that does not speak it reads the list: without `deliver`, which its strict schema
// refuses, so the session stays the read-only `elsewhere` it was.
function withoutRemoteDeliver(frame: ServerFrame): ServerFrame {
  if (frame.type === "remote_result") {
    const { delivery: _, ...rest } = frame;
    return rest;
  }
  if (frame.type !== "remote_sessions" || !frame.sessions.some((session) => session.deliver !== undefined)) {
    return frame;
  }
  return { ...frame, sessions: frame.sessions.map(({ deliver: _, ...session }) => session) };
}

// A session whose owner takes a release (capability `remote_move`) as a connection that does not speak it reads the list: without `release`, which its strict schema refuses.
function withoutRemoteMove(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_sessions" || !frame.sessions.some((session) => session.release !== undefined)) {
    return frame;
  }
  return { ...frame, sessions: frame.sessions.map(({ release: _, ...session }) => session) };
}

// A session another program is writing (capability `remote_elsewhere`) as a connection that does not speak it reads the list: without `elsewhere`, which its strict schema refuses.
function withoutRemoteElsewhere(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_sessions" || !frame.sessions.some((session) => session.elsewhere !== undefined)) {
    return frame;
  }
  return { ...frame, sessions: frame.sessions.map(({ elsewhere: _, ...session }) => session) };
}

// The grant that stands (capability `remote_grant`, rule 1095) as a connection that does not speak it reads the apps: without it on the Remote entry.
function withoutRemoteGrant(frame: ServerFrame): ServerFrame {
  if (frame.type !== "apps" || frame.apps === undefined || !frame.apps.some((entry) => entry.grant !== undefined)) {
    return frame;
  }
  return { ...frame, apps: frame.apps.map(({ grant: _, ...entry }) => entry) };
}

// A computer that speaks the session-first start (capability `code_session_first`) as a connection that does not speak it reads `hosts`: without `first`, which its strict schema refuses.
function withoutCodeSessionFirst(frame: ServerFrame): ServerFrame {
  if (frame.type !== "hosts" || !frame.hosts.some((host) => host.first !== undefined)) {
    return frame;
  }
  return { ...frame, hosts: frame.hosts.map(({ first: _first, ...host }) => host) };
}

// How each computer's Remote stands (capability `remote_readiness`) as a connection that does not speak it reads the frames: `hosts` without `remote` and `away`, and an
// asleep computer of a list as offline, which is what it was.
function withoutRemoteReadiness(frame: ServerFrame): ServerFrame {
  if (frame.type === "hosts" && frame.hosts.some((host) => host.remote !== undefined || host.away !== undefined)) {
    return { ...frame, hosts: frame.hosts.map(({ remote: _remote, away: _away, ...host }) => host) };
  }
  if (frame.type === "remote_sessions" && frame.away?.some((each) => each.why === "asleep") === true) {
    return { ...frame, away: frame.away.map((each) => (each.why === "asleep" ? { ...each, why: "offline" as const } : each)) };
  }
  return frame;
}

// An app's answer with a number that has a fraction or an exponent (capability `pod_app_numbers`, rule 1097) is one a connection without it would refuse whole: it is
// told the call failed at once (`invalid`), not left to wait out the bridge's deadline.
function withoutPodAppNumbers(frame: ServerFrame): ServerFrame {
  if (frame.type === "app_result" && frame.ok && hasFraction(frame.result)) {
    return { type: "app_result", call: frame.call, ok: false, error: { code: "invalid" } };
  }
  return frame;
}

function hasFraction(value: unknown): boolean {
  if (typeof value === "number") {
    return !Number.isSafeInteger(value) || Object.is(value, -0);
  }
  if (Array.isArray(value)) {
    return value.some(hasFraction);
  }
  return typeof value === "object" && value !== null && Object.values(value).some(hasFraction);
}

// An update that waits for the person's OK (capability `pod_app_update`, rule 1087) is a member a connection that does not speak it does not define.
function withoutPodAppUpdate(frame: ServerFrame): ServerFrame {
  if (frame.type !== "bundles" || !frame.items.some((item) => item.update !== undefined)) {
    return frame;
  }
  return { ...frame, items: frame.items.map(({ update: _update, ...item }) => item) };
}

// The registry of pod bundles and a bundle's files (capability `pod_bundles`, rule 1087) are types a connection that does not speak it does not define.
function withoutPodBundles(frame: ServerFrame): ServerFrame {
  if (frame.type === "bundles" || frame.type === "bundle_data" || frame.type === "app_result" || frame.type === "app_grants" || frame.type === "app_activity") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The copy of a made login is a type a connection that does not speak `pod_made` does not define, and the list says neither that the mode makes nor which copies were made (rule 1165).
function withoutPodMade(frame: ServerFrame): ServerFrame {
  if (frame.type === "pod_login_copy") {
    throw new FrameError("unknown_frame");
  }
  if (frame.type === "pod_logins") {
    const { makes: _, refused, logins, ...rest } = frame;
    // A refusal of `not_made` answers a `pod_login_get`, which only this capability sends, so none reaches a connection without it.
    return { ...rest, logins: logins.map(({ made: __, ...kept }) => kept), ...(refused === undefined || refused.code === "not_made" ? {} : { refused }) };
  }
  return frame;
}

// The lists, their pages and answers, and a `hello` that came (capability `contacts`, rules 1112 to 1115) are types a connection that does not speak it does not define.
function withoutContacts(frame: ServerFrame): ServerFrame {
  if ((CONTACTS_SERVER_TYPES as readonly string[]).includes(frame.type)) {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The list of pod copies (capability `vault_pod`, rule 1091) is a type a connection that does not speak it does not define.
function withoutVaultPod(frame: ServerFrame): ServerFrame {
  if (frame.type === "pod_logins") {
    throw new FrameError("unknown_frame");
  }
  // A listed routine says its intent names `logins` only to a device that speaks the capability.
  if (frame.type === "routines" && frame.routines.some((routine) => routine.logins !== undefined)) {
    return {
      ...frame,
      routines: frame.routines.map((routine) => {
        const { logins: _, ...rest } = routine;
        return rest;
      }),
    };
  }
  // A request to sign a task's key names `logins` only to a device that speaks the capability; an older one signs the rest, which the edge takes (rule 1093).
  if (frame.type === "task_key" && frame.scopes?.includes("logins") === true) {
    return { ...frame, scopes: frame.scopes.filter((scope) => scope !== "logins") };
  }
  return frame;
}

// A file found by its bare name (capability `remote_file_find`, rule 1111) is a type a connection that does not speak it does not define.
function withoutRemoteFileFind(frame: ServerFrame): ServerFrame {
  if (frame.type === "remote_file_found") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// A folder's listing (capability `remote_folder_list`, rule 1101) is a type a connection that does not speak it does not define.
function withoutRemoteFolderList(frame: ServerFrame): ServerFrame {
  if (frame.type === "remote_folder") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The computer a browser said it runs on (capability `companion_where`, rule 1103) is a member a connection that does not speak it does not define.
function withoutCompanionWhere(frame: ServerFrame): ServerFrame {
  if (frame.type !== "devices" || !frame.logins.some((login) => login.machine !== undefined || login.computer !== undefined)) {
    return frame;
  }
  return { ...frame, logins: frame.logins.map(({ machine: _machine, computer: _computer, ...login }) => login) };
}

// The custom connector frames the server sends (capability `custom_connectors`) are types a connection that does not speak it does not define.
function withoutCustomConnectors(frame: ServerFrame): ServerFrame {
  if ((CUSTOM_SERVER_TYPES as readonly string[]).includes(frame.type)) {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The ghost frames the server sends (capability `ghost`) are types a connection that does not speak it does not define.
function withoutGhost(frame: ServerFrame): ServerFrame {
  if ((GHOST_SERVER_TYPES as readonly string[]).includes(frame.type)) {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// A recipe for the person's picture (capability `look_recipe`, rule 1116) is a type a connection that does not speak it does not define.
function withoutLookRecipe(frame: ServerFrame): ServerFrame {
  if (frame.type === "look_recipe_result") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The music frames the server sends (capability `music`) are types a connection that does not speak it does not define.
function withoutMusic(frame: ServerFrame): ServerFrame {
  if ((MUSIC_SERVER_TYPES as readonly string[]).includes(frame.type)) {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The Hub read through the Sylo (capability `hub_live`) is a pair of types a connection that does not speak it does not define.
function withoutHubLive(frame: ServerFrame): ServerFrame {
  if (frame.type === "hub_state" || frame.type === "hub_data") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// A chat entry and a page of them (capability `chats`, rules 1105 and 1106) are types a connection that does not speak it does not define: it is sent `thread`.
function withoutChats(frame: ServerFrame): ServerFrame {
  if (frame.type === "chat" || frame.type === "chats_page") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The built-in skills (capability `builtin_skills`, rule 1096) are a type a connection that does not speak it does not define.
function withoutBuiltinSkills(frame: ServerFrame): ServerFrame {
  if (frame.type === "builtin_skills") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The state of an app's signed schedules (capability `pod_app_routines`, rule 1094) is a type a connection that does not speak it does not define.
function withoutPodAppRoutines(frame: ServerFrame): ServerFrame {
  if (frame.type === "app_routines") {
    throw new FrameError("unknown_frame");
  }
  // An app's routine is not one the person's list names to a connection that cannot tell it apart.
  if (frame.type === "routines" && frame.routines.some((routine) => routine.app === true)) {
    return { ...frame, routines: frame.routines.filter((routine) => routine.app !== true) };
  }
  return frame;
}

// The keys of an app (capability `pod_app_server`, rule 1090) are a type a connection that does not speak it does not define.
function withoutPodAppServer(frame: ServerFrame): ServerFrame {
  if (frame.type === "app_secrets") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The set of marks (capability `remote_marks`, rule 1080) is a type a connection that does not speak it does not define.
function withoutRemoteMarks(frame: ServerFrame): ServerFrame {
  if (frame.type === "remote_marks") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// A read's model as a connection that does not speak `remote_model` reads it (rule 844): without `model`, which its strict schema refuses.
function withoutRemoteModel(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_lines" || frame.model === undefined) {
    return frame;
  }
  const { model: _, ...rest } = frame;
  return rest;
}

// A read's tasks as a connection that does not speak `remote_task_facts` reads them (rule 844): without their facts, which its strict schema refuses.
function withoutRemoteTaskFacts(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_lines" || !frame.tasks?.some((task) => task.facts !== undefined)) {
    return frame;
  }
  return { ...frame, tasks: frame.tasks.map(({ facts: _, ...task }) => task) };
}

// The data plane's frames (capability `data_plane`, rules 1084 to 1086) are types a connection that does not speak it does not define.
const DATA_SERVER_TYPE_NAMES: ReadonlySet<string> = new Set(DATA_SERVER_TYPES);
function withoutDataPlane(frame: ServerFrame): ServerFrame {
  if (DATA_SERVER_TYPE_NAMES.has(frame.type)) {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// A file as a connection that does not speak `app_folders` reads it: without whose app folder holds it and which app it came from (change `app_folders`).
function withoutAppFolders(frame: ServerFrame): ServerFrame {
  const bare = (file: FileRef): FileRef => {
    const { app: _app, appFolder: _folder, fromApp: _from, ...rest } = file;
    return rest;
  };
  const tagged = (file: FileRef): boolean => file.app !== undefined || file.appFolder !== undefined || file.fromApp !== undefined;
  if (frame.type === "file") {
    return tagged(frame.file) ? { ...frame, file: bare(frame.file) } : frame;
  }
  if (frame.type === "files_page" && frame.files.some(tagged)) {
    return { ...frame, files: frame.files.map(bare) };
  }
  return frame;
}

// An ended task's `run_detail` as a connection that does not speak `task_kept` reads it: without `kept` (change `task_kept`).
function withoutTaskKept(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_detail" || frame.kept === undefined) {
    return frame;
  }
  const { kept: _, ...rest } = frame;
  return rest;
}

// An ended task's `run_detail` as a connection that does not speak `task_record` reads it: without `record` (change `task_record`).
function withoutTaskRecord(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_detail" || frame.record === undefined) {
    return frame;
  }
  const { record: _, ...rest } = frame;
  return rest;
}

// The routines list as a connection that does not speak `routine_ran_now` reads it: each routine without `ranNow`, the last run now's time (change `routine_ran_now`).
function withoutRoutineRanNow(frame: ServerFrame): ServerFrame {
  if (frame.type !== "routines" || !frame.routines.some((routine) => routine.ranNow !== undefined)) {
    return frame;
  }
  return {
    ...frame,
    routines: frame.routines.map((routine) => {
      const { ranNow: _, ...rest } = routine;
      return rest;
    }),
  };
}

// The routines list as a connection that does not speak `sylo_began` reads it: without when your Sylo's own storage began.
function withoutSyloBegan(frame: ServerFrame): ServerFrame {
  if (frame.type !== "routines" || frame.began === undefined) {
    return frame;
  }
  const { began: _, ...rest } = frame;
  return rest;
}

// A `replace` delta (capability `delta_replace`, rule 22) cannot be lowered to an append: the connection that did not say the capability is sent no
// delta of a message that may be taken back (the edge's fan-out holds those frames back), and one that reaches the encoder is refused, never written.
function withoutDeltaReplace(frame: ServerFrame): ServerFrame {
  if (frame.type === "delta" && frame.replace === true) {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The end notice of a run now (capability `routine_run_end`, rule 134) is a type a connection that does not speak it does not define.
function withoutRoutineRunEnd(frame: ServerFrame): ServerFrame {
  if (frame.type === "routine_run_end") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The frames only a vault connection is sent (rules 1077 and 1078): a connection that did not say `web_vault` is sent neither, as it is sent no type a minor does not define.
function withoutWebVault(frame: ServerFrame): ServerFrame {
  if (frame.type === "vault_state" || frame.type === "vault_refused") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The hosts as a connection that did not say `windows_host` reads them (change `windows_host`): without the Windows PCs, whose platform its build would refuse,
// and so the whole frame with it, as `withoutCloudHosts` leaves out the box's host below its minor.
function withoutWindowsHosts(frame: ServerFrame): ServerFrame {
  if (frame.type !== "hosts" || !frame.hosts.some((host) => host.platform === "windows")) {
    return frame;
  }
  return { ...frame, hosts: frame.hosts.filter((host) => host.platform !== "windows") };
}

/** A list of lowerings: each capability with how a frame is lowered for a connection that does not speak it. */
export type Lowerings = readonly (readonly [Cap, (frame: ServerFrame) => ServerFrame])[];

/** `frame` as a connection that speaks `caps` reads it: each lowering whose capability it lacks applied, in the order of the list. */
export function forCaps(frame: ServerFrame, caps: ReadonlySet<string>, lowerings: Lowerings = CAP_LOWERINGS): ServerFrame {
  return lowerings.reduce((lowered, [cap, lower]) => (caps.has(cap) ? lowered : lower(lowered)), frame);
}

// The cards are types a connection that did not say `requests` doesn't define, and it reads the to-dos and reminders made from one without the record's id
// (rule 1173), so they show the fixed words.
function withoutRequests(frame: ServerFrame): ServerFrame {
  if ((REQUESTS_SERVER_TYPES as readonly string[]).includes(frame.type)) {
    throw new FrameError("unknown_frame");
  }
  if (frame.type === "todos" && frame.items.some((item) => item.request !== undefined)) {
    return { ...frame, items: frame.items.map(({ request: _, ...item }) => item) };
  }
  if (frame.type === "reminders" && frame.reminders.some((reminder) => reminder.request !== undefined)) {
    return { ...frame, reminders: frame.reminders.map(({ request: _, ...reminder }) => reminder) };
  }
  return frame;
}

// The newest minors' members, apart so `forMinor` stays within the complexity the linter allows: a profile without its personality (47), a run's
// frames without what a helper is doing (48), a source's origin as `unknown` where it is Muse (53), `transcendence` acted at as `proactive` (69).
function forMinorLater(frame: ServerFrame, minor: number): ServerFrame {
  const titled = forMinorNewest(frame, minor);
  const voiced = minor >= PERSONALITY_MINOR ? titled : withoutPersonality(titled);
  const helped = minor >= RUN_HELPERS_MINOR ? voiced : withoutRunHelpers(voiced);
  const replied = minor >= REPLY_MINOR ? helped : withoutReplyTo(helped);
  const imported = minor >= MUSE_ORIGIN_MINOR ? replied : withoutMuse(replied);
  const emoji = minor >= TASK_EMOJI_MINOR ? imported : withoutTaskEmoji(imported);
  const acting = minor >= CALL_MINOR ? emoji : withoutTranscendenceActs(emoji);
  const coded = minor >= SIGNIN_CODE_MINOR ? acting : withoutCodeParts(acting);
  const sealed = minor >= SEALED_VIEW_MINOR ? coded : withoutHostId(coded);
  const granted = minor >= HOST_KEY_MINOR ? sealed : withoutHostGrant(sealed);
  const allowed = minor >= ROUTINE_ALLOW_MINOR ? granted : withoutRoutineAllow(granted);
  const preapproved = minor >= PREAPPROVAL_MINOR ? allowed : withoutAlways(allowed);
  const steered = minor >= RUN_STEERS_MINOR ? preapproved : withoutRunSteers(preapproved);
  const machined = minor >= HOST_MACHINE_MINOR ? steered : withoutHostMachine(steered);
  const threaded = forMinorNewest2(machined, minor);
  return minor >= APPS_MINOR ? threaded : withoutCodingRuns(withoutRoutineSkills(threaded));
}

// What the newest minors add to a frame: a payment request's `asked` and `link` (160), a stored thumbnail's reference (162), the Library file an
// attachment was kept as (164), a fact's `until`, `claim` and `replacedBy` (171), the people a person books for (186), how a reminder's card repeats and the card told at any standing (195).
function withoutNewestMembers(frame: ServerFrame, minor: number): ServerFrame {
  const noted = withoutEarlierMembers(frame, minor);
  const reasoned = minor >= VIEW_REASON_MINOR ? noted : withoutViewReason(noted);
  const counted = minor >= TASKS_AT_ONCE_MINOR ? reasoned : withoutTasksAtOnce(reasoned);
  const journaled = minor >= HOST_UNIT_MINOR ? counted : withoutRemoteJournal(counted);
  const spent = minor >= HUB_SPEND_MINOR ? journaled : withoutHubSpend(journaled);
  const hubbed = minor >= HUB_STATUS_MINOR ? spent : withoutHubStatus(spent);
  const peopled = minor >= PEOPLE_MINOR ? hubbed : withoutPeople(hubbed);
  const scheduled = minor >= RECEIPT_SCHEDULE_MINOR ? peopled : withoutCardSchedule(peopled);
  const stepped = minor >= STEP_HISTORY_MINOR ? scheduled : withoutStepHistory(scheduled);
  const called = minor >= STEP_CALLS_MINOR ? stepped : withoutStepCalls(stepped);
  const historied = minor >= DRIVE_USAGE_MINOR ? called : withoutDriveUsage(called);
  return minor >= DOCK_MINOR ? historied : withCappedDock(historied);
}

// The members the minors up to `PREFS_CHROMES_MINOR` add, for `withoutNewestMembers`: a payment request's `asked` and `link`, a stored thumbnail's reference, the
// Library file an attachment was kept as, a fact's history and the retired chromes switch, taken off a frame for a connection below the minor of each.
function withoutEarlierMembers(frame: ServerFrame, minor: number): ServerFrame {
  const asked = minor >= PAY_ASKED_MINOR ? frame : withoutPayAsked(frame);
  const thumbed = minor >= LIBRARY_THUMB_MINOR ? asked : (withoutLibraryThumbs(asked) as ServerFrame);
  const filed = minor >= ATTACH_FILE_MINOR ? thumbed : (withoutAttachmentFiles(thumbed) as ServerFrame);
  const kept = minor >= FACT_HISTORY_MINOR ? filed : withoutFactHistory(filed);
  return minor >= PREFS_CHROMES_MINOR ? kept : withoutChromesOnly(kept);
}

// The storage as a connection below `DRIVE_USAGE_MINOR` reads it (rule 780): `used` and `limit` alone, without the parts, the apps and the places.
function withoutDriveUsage(frame: ServerFrame): ServerFrame {
  if (frame.type !== "usage" || (frame.parts === undefined && frame.apps === undefined && frame.places === undefined)) {
    return frame;
  }
  const { parts: _parts, apps: _apps, places: _places, ...rest } = frame;
  return rest;
}

// The cloud's word that the Sylo is back as a connection that did not say `home_back_counts` reads it (change `home_back_counts`): when the package it took
// was made and when it came back, without which package or what is left or set aside, as it always was.
function withoutHomeBackCounts(frame: ServerFrame): ServerFrame {
  if (frame.type !== "home_back" || (frame.package === undefined && frame.left === undefined && frame.aside === undefined)) {
    return frame;
  }
  const { package: _package, left: _left, aside: _aside, ...rest } = frame;
  return rest;
}

// A partial word (change `home_back_partial`) never names its package to a connection that doesn't speak it: an older window would take it as whole.
function withoutHomeBackPartial(frame: ServerFrame): ServerFrame {
  if (frame.type !== "home_back" || frame.partial === undefined) {
    return frame;
  }
  const { partial: _partial, package: _package, ...rest } = frame;
  return rest;
}

// The cloud's steps of a move back (change `home_back_progress`, rule 997) go to a connection that said it only: `home_back_progress` is a type no other defines.
function withoutHomeBackProgress(frame: ServerFrame): ServerFrame {
  if (frame.type === "home_back_progress") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// Locked's frames go only to a connection that said `drive_locked` (change `drive_locked`): none of them is a type another defines.
function withoutDriveLocked(frame: ServerFrame): ServerFrame {
  if (frame.type === "locked_page" || frame.type === "lock_open_request" || frame.type === "lock_put_request" || frame.type === "lock_pw_result") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// A video's length as a connection that did not say `drive_media` reads a file's thumbnail reference (change `drive_media`): no `ms` in it.
function withoutDriveMedia(frame: ServerFrame): ServerFrame {
  const bare = (file: FileRef): FileRef => {
    if (file.thumb?.ms === undefined) {
      return file;
    }
    const { ms: _ms, ...thumb } = file.thumb;
    return { ...file, thumb };
  };
  switch (frame.type) {
    case "file":
      return frame.file.thumb?.ms === undefined ? frame : { ...frame, file: bare(frame.file) };
    case "files_page":
      return frame.files.some((file) => file.thumb?.ms !== undefined) ? { ...frame, files: frame.files.map(bare) } : frame;
    default:
      return frame;
  }
}

// Documents in Trash as a connection that did not say `doc_trash` reads them (change `doc_trash`): a document moved to Trash is gone for it and a list of Trash carries none.
function withoutDocTrash(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "artifact":
      return frame.artifact.trashed === undefined ? frame : { type: "artifact_gone", id: frame.artifact.id };
    case "artifacts_page":
      return frame.artifacts.some((ref) => ref.trashed !== undefined)
        ? { ...frame, artifacts: frame.artifacts.filter((ref) => ref.trashed === undefined) }
        : frame;
    case "files_page": {
      const { docs: _docs, ...rest } = frame;
      return frame.docs === undefined ? frame : rest;
    }
    case "artifact_result":
      return withoutDocTrashResult(frame);
    default:
      return frame;
  }
}

// `invalid` is only ever sent to a connection that said `doc_trash` (a delete of a document not in Trash); kept off any other as `not_found`, with no trashed document in it.
function withoutDocTrashResult(frame: Extract<ServerFrame, { type: "artifact_result" }>): ServerFrame {
  const code = frame.code === "invalid" ? "not_found" : frame.code;
  const artifact = frame.artifact?.trashed === undefined ? frame.artifact : undefined;
  if (code === frame.code && artifact === frame.artifact) {
    return frame;
  }
  const { code: _code, artifact: _artifact, ...rest } = frame;
  return { ...rest, ...(code === undefined ? {} : { code }), ...(artifact === undefined ? {} : { artifact }) };
}

// Trash as a connection that did not say `drive_trash` reads it (change `drive_trash`): no `trashed` on a file or a folder, a trashed locked item left out of a locked page, and no
// `trash` in the usage. The server sends such a connection `file_gone` at a trash; this only keeps a trashed member off the wire.
function withoutDriveTrash(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "file": {
      const { trashed: _trashed, ...rest } = frame.file;
      return frame.file.trashed === undefined ? frame : { ...frame, file: rest };
    }
    case "folder": {
      const { trashed: _trashed, ...rest } = frame;
      return frame.trashed === undefined ? frame : rest;
    }
    case "files_page":
      return frame.files.some((file) => file.trashed !== undefined) ? { ...frame, files: frame.files.filter((file) => file.trashed === undefined) } : frame;
    case "locked_page":
      return frame.items.some((item) => item.trashed !== undefined) ? { ...frame, items: frame.items.filter((item) => item.trashed === undefined) } : frame;
    case "usage": {
      const { trash: _trash, ...rest } = frame;
      return frame.trash === undefined ? frame : rest;
    }
    default:
      return frame;
  }
}

// Big files as a connection that did not say `drive_big_files` reads them (change `drive_big_files`): no `file_put_ack`, and no file past `MAX_FILE_BYTES`, whose size its schema would refuse.
// A `file` frame is a type the connection is sent whole, so one for a big file is skipped by the server before it is built; this only keeps it off the wire.
function withoutDriveBigFiles(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "file_put_ack":
      throw new FrameError("unknown_frame");
    case "file":
      if (frame.file.size > MAX_FILE_BYTES) {
        throw new FrameError("unknown_frame");
      }
      return frame;
    case "files_page":
      return frame.files.some((file) => file.size > MAX_FILE_BYTES) ? { ...frame, files: frame.files.filter((file) => file.size <= MAX_FILE_BYTES) } : frame;
    default:
      return frame;
  }
}

// The folders as a connection that did not say `drive_folders` reads them (change `drive_folders`): no `folder` or `folder_gone` frame, no tree on a page, and a file without
// the members the capability added (its `path` is derived by the server, so a client reading only that still places it); a result without the id and name it made.
function withoutDriveFolders(frame: ServerFrame): ServerFrame {
  const bare = (file: FileRef): FileRef => {
    const { folder: _folder, changed: _changed, device: _device, w: _w, h: _h, taken: _taken, pages: _pages, ...rest } = file;
    return rest;
  };
  const tagged = (file: FileRef): boolean =>
    file.folder !== undefined ||
    file.changed !== undefined ||
    file.device !== undefined ||
    file.w !== undefined ||
    file.h !== undefined ||
    file.taken !== undefined ||
    file.pages !== undefined;
  switch (frame.type) {
    case "folder":
    case "folder_gone":
      throw new FrameError("unknown_frame");
    case "file":
      return tagged(frame.file) ? { ...frame, file: bare(frame.file) } : frame;
    case "files_page": {
      if (frame.folders === undefined && !frame.files.some(tagged)) {
        return frame;
      }
      const { folders: _folders, ...rest } = frame;
      return { ...rest, files: frame.files.map(bare) };
    }
    case "files_result": {
      if (frame.id === undefined && frame.name === undefined) {
        return frame;
      }
      const { id: _id, name: _name, ...rest } = frame;
      return rest;
    }
    case "prefs": {
      if (frame.driveView === undefined) {
        return frame;
      }
      const { driveView: _driveView, ...rest } = frame;
      return rest;
    }
    default:
      return frame;
  }
}

// The storage as a connection that did not say `drive_places` reads it (change `drive_places`): without the places, since none of them was ever sent one and a bucket is a
// kind it does not know.
function withoutDrivePlaces(frame: ServerFrame): ServerFrame {
  if (frame.type !== "usage" || frame.places === undefined) {
    return frame;
  }
  const { places: _places, ...rest } = frame;
  return rest;
}

// The record as a connection below `DOCK_MINOR` reads it (rules 836 and 837): at most five `tab` entries, the rest `sidebar`, so the older schema, which refuses a
// sixth `tab`, still takes the whole frame, and with it the saved skills and the soul. The server tells such a connection `olderView` (the apps its record does
// not show it docked, which a count cannot know), so this only keeps a frame that came here without it, whatever its caller, a frame an older client would refuse.
function withCappedDock(frame: ServerFrame): ServerFrame {
  return frame.type === "apps" && frame.apps !== undefined ? { ...frame, apps: cappedApps(frame.apps) } : frame;
}

// The preferences as a connection below `PREFS_CHROMES_MINOR` reads them (rule 1000): without the retired member, which that connection's schema refuses.
function withoutChromesOnly(frame: ServerFrame): ServerFrame {
  if (frame.type !== "prefs" || frame.chromesOnly === undefined) {
    return frame;
  }
  const { chromesOnly: _chromesOnly, ...rest } = frame;
  return rest;
}

// The preferences as a connection below `HOST_UNIT_MINOR` reads them (rule 1076): without the Remote journal switch, which it does not know.
function withoutRemoteJournal(frame: ServerFrame): ServerFrame {
  if (frame.type !== "prefs" || frame.remoteJournal === undefined) {
    return frame;
  }
  const { remoteJournal: _remoteJournal, ...rest } = frame;
  return rest;
}

// A refused view as a connection below `VIEW_REASON_MINOR` reads it (rule 338): by its code alone, without the reason, which its schema refuses.
function withoutViewReason(frame: ServerFrame): ServerFrame {
  if (frame.type !== "view_refused" || frame.reason === undefined) {
    return frame;
  }
  const { reason: _reason, ...rest } = frame;
  return rest;
}

// The preferences as a connection below `TASKS_AT_ONCE_MINOR` reads them (rule 1000): without the person's number of tasks at once, which it does not know.
function withoutTasksAtOnce(frame: ServerFrame): ServerFrame {
  if (frame.type !== "prefs" || frame.tasksAtOnce === undefined) {
    return frame;
  }
  const { tasksAtOnce: _tasksAtOnce, ...rest } = frame;
  return rest;
}

// The apps record as a connection below `HUB_SPEND_MINOR` reads it (rule 837): the standing of each Hub tool app without what its AI calls cost.
function withoutHubSpend(frame: ServerFrame): ServerFrame {
  if (frame.type !== "apps" || frame.hub === undefined) {
    return frame;
  }
  return { ...frame, hub: Object.fromEntries(Object.entries(frame.hub).map(([app, each]) => [app, { state: each.state, manifest: each.manifest }])) };
}

// The apps record as a connection below `HUB_STATUS_MINOR` reads it (rule 837): without how the Hub tool apps stand, which it does not know.
function withoutHubStatus(frame: ServerFrame): ServerFrame {
  if (frame.type !== "apps" || frame.hub === undefined) {
    return frame;
  }
  const { hub: _hub, ...rest } = frame;
  return rest;
}

// The details as a connection below `PEOPLE_MINOR` reads them (rule 1017): without `people`, and without any detail that is a booked person's, for it would
// read that detail as the person's own. The id of a person, and the receipt of a change to one's detail, are left out with them.
function withoutPeople(frame: ServerFrame): ServerFrame {
  if (frame.type !== "details") {
    return frame;
  }
  const { people: _people, id: named, receipt: noted, details: all, ...rest } = frame;
  return {
    ...rest,
    details: all.filter((detail) => detail.for === undefined),
    ...(named === undefined || named.startsWith("p-") ? {} : { id: named }),
    ...(noted === undefined || noted.for !== undefined ? {} : { receipt: noted }),
  };
}

// A note as a connection below `FACT_HISTORY_MINOR` reads it (rules 1015 and 1016): without when it stops being current, what kind of claim it is and what replaced it.
function withoutFactHistory(frame: ServerFrame): ServerFrame {
  const bare = <Note extends { readonly [Key in (typeof FACT_HISTORY_KEYS)[number]]?: unknown }>(note: Note): Note => {
    if (FACT_HISTORY_KEYS.every((key) => note[key] === undefined)) {
      return note;
    }
    const rest: Record<string, unknown> = { ...note };
    for (const key of FACT_HISTORY_KEYS) {
      delete rest[key];
    }
    return rest as Note;
  };
  if (frame.type === "note") {
    return bare(frame);
  }
  if (frame.type === "notes_page") {
    return frame.notes.every((note) => bare(note) === note) ? frame : { ...frame, notes: frame.notes.map(bare) };
  }
  // a note's card carries the note as the `note` frame tells it (rule 862), so an older codec reads it as strictly as it reads the frame
  if (frame.type === "receipt" && frame.kind === "note" && frame.shown !== undefined) {
    const shown = bare(frame.shown);
    return shown === frame.shown ? frame : { ...frame, shown };
  }
  return frame;
}

// A to-do's or a reminder's card as a connection below `RECEIPT_SCHEDULE_MINOR` reads it (rules 862 and 1011): its words only while the item stands as the change
// left it, and no `schedule` on the reminder or on a reminder's row of the list. Such a client refuses a card told otherwise, so it gets the card it always got.
function withoutCardSchedule(frame: ServerFrame): ServerFrame {
  if (frame.type !== "receipt" || (frame.kind !== "todo" && frame.kind !== "reminder") || frame.shown === undefined) {
    return frame;
  }
  const { shown, ...rest } = frame;
  if (frame.standing !== "current") {
    return rest;
  }
  const { schedule: _schedule, rows, ...own } = shown as Record<string, unknown>;
  const plain = Array.isArray(rows)
    ? rows.map((row) => {
        if (row === null || typeof row !== "object") {
          return row;
        }
        const { schedule: _each, ...kept } = row as Record<string, unknown>;
        return kept;
      })
    : undefined;
  return { ...rest, shown: plain === undefined ? own : { ...own, rows: plain } };
}

// An attachment's reference as a connection below `ATTACH_FILE_MINOR` reads it (rule 1010): without the Library file it was kept as. A reference is found
// by its shape wherever it is (an id, a kind of `image` or `file`, a media type and a `file`), as `withoutLibraryThumbs` finds one, so a frame that carries
// one later is covered as it is.
function withoutAttachmentFiles(value: unknown): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = withoutAttachmentFiles(item);
      changed ||= next !== item;
      return next;
    });
    return changed ? out : value;
  }
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const reference = "file" in record && typeof record.id === "string" && typeof record.mime === "string" && (record.kind === "image" || record.kind === "file");
  let out: Record<string, unknown> | undefined;
  if (reference) {
    const { file: _file, ...rest } = record;
    out = rest;
  }
  for (const [key, item] of Object.entries(record)) {
    if (reference && key === "file") {
      continue;
    }
    const next = withoutAttachmentFiles(item);
    if (next !== item) {
      out ??= { ...record };
      out[key] = next;
    }
  }
  return out ?? value;
}

/** The week's Sparks as a connection of `minor` is told them: the Hub apps' row and `byApp` and the breakdown are each left out below the minor that brought them. */
function forMinorSparks(frame: ServerFrame, minor: number): ServerFrame {
  const shared = minor >= SPARKS_APPS_MINOR ? frame : withoutSparksApps(frame);
  return minor >= SPARKS_BREAKDOWN_MINOR ? shared : withoutSparksBreakdown(shared);
}

// The model's members of the newest minors, the other apps' (rule 1070 as amended), the local model's, its link's and the providers', each cut from a connection below it.
function forMinorModel(frame: ServerFrame, minor: number): ServerFrame {
  const apps = minor >= MODEL_OPENAI_MINOR ? frame : withoutOpenaiApp(frame);
  const local = minor >= MODEL_LOCAL_MINOR ? apps : withoutModelLocal(apps);
  const linked = minor >= MODEL_LINK_MINOR ? local : withoutModelLink(local);
  return minor >= MODEL_PROVIDERS_MINOR ? linked : withoutLaterModel(linked);
}

// The very newest minors' members, apart again for the linter's sake: a routine card's title (87), a helper's debrief (88), the box's host (94), a call's voice (100),
// the numbers a person allows (103).
function forMinorNewest(frame: ServerFrame, minor: number): ServerFrame {
  const homed = minor >= HOME_MINOR ? frame : withoutUsageLocal(withoutDevicesHome(frame));
  const counted = forMinorSparks(homed, minor);
  const listed = minor >= ALLOWED_LINES_MINOR ? counted : withoutAllowedLines(counted, minor);
  const vaulted = minor >= VAULT_HANDOVER_MINOR ? listed : withoutVaultHandover(listed);
  const modelled = forMinorModel(vaulted, minor);
  const voiced = minor >= CALL_VOICES_MINOR ? modelled : withFirstVoices(modelled, minor);
  const pictured = minor >= PICTURE_MINOR ? voiced : withoutPictures(voiced);
  const watched = withoutPlace(
    withoutLook(withoutPlanSwitch(withoutCadence(minor >= WATCH_MINOR ? pictured : withoutWatch(pictured), minor), minor), minor),
    minor,
  );
  const hosted = minor >= CLOUD_HOST_MINOR ? watched : withoutCloudHosts(watched);
  const ended = minor >= TASK_END_MINOR ? hosted : withoutTaskEnd(hosted);
  const debriefed = minor >= RUN_DEBRIEF_MINOR ? ended : withoutRunDebrief(ended);
  const titled = minor >= ROUTINE_TITLE_MINOR ? debriefed : withoutRoutineTitle(debriefed);
  const rated = minor >= FEED_RATE_MINOR ? titled : withoutFeedRating(titled);
  const handed = withOlderViews(withoutNewestMembers(rated, minor), minor);
  return withoutScheduleDates(withShortSummary(minor >= HTML_DOCUMENT_MINOR ? handed : withPagesAsText(handed), minor), minor);
}

// The files and documents as a connection below `LIBRARY_THUMB_MINOR` reads them (rule 1008): without the reference to their stored thumbnail. A reference is
// found by its shape wherever it is, as `pagesAsText` finds one, so a frame that carries one later is covered as it is: an object that names a file by its
// `sha256` or a document by its `changedAt` and holds a `thumb`.
function withoutLibraryThumbs(value: unknown): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = withoutLibraryThumbs(item);
      changed ||= next !== item;
      return next;
    });
    return changed ? out : value;
  }
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const reference = "thumb" in record && typeof record.id === "string" && (typeof record.sha256 === "string" || typeof record.changedAt === "string");
  let out: Record<string, unknown> | undefined;
  if (reference) {
    const { thumb: _thumb, ...rest } = record;
    out = rest;
  }
  for (const [key, item] of Object.entries(record)) {
    if (reference && key === "thumb") {
      continue;
    }
    const next = withoutLibraryThumbs(item);
    if (next !== item) {
      out ??= { ...record };
      out[key] = next;
    }
  }
  return out ?? value;
}

// The library as a connection below `HTML_DOCUMENT_MINOR` reads it (rule 985): a document that is a web page is sent as Markdown, its source as its
// text, which is how such a client drew it before it knew pages. Nothing is left out. A reference is found by its shape wherever it is, not by a
// list of the frames that carry one, so a frame that carries one later is covered as it is (artifacts.test.ts walks the schema to hold that).
function withPagesAsText(frame: ServerFrame): ServerFrame {
  if (frame.type === "artifact_body") {
    return frame.format === "html" ? { ...frame, format: "md" } : frame;
  }
  return pagesAsText(frame) as ServerFrame;
}

/** The value with every reference to a page in it as a reference to Markdown; the same value when it holds none. */
export function pagesAsText(value: unknown): unknown {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((item) => {
      const next = pagesAsText(item);
      changed ||= next !== item;
      return next;
    });
    return changed ? out : value;
  }
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) {
    return value;
  }
  const record = value as Record<string, unknown>;
  if (record.kind === "document" && record.format === "html") {
    return { ...record, format: "md" };
  }
  let out: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(record)) {
    const next = pagesAsText(item);
    if (next !== item) {
      out ??= { ...record };
      out[key] = next;
    }
  }
  return out ?? value;
}

// The view frames as a connection below the minor that added each member reads them: a sealed offer without the extension's grant below `VIEW_HANDS_MINOR`
// (rule 766), and a view's end below `VIEW_WHY_MINOR` (rule 343) with a window the person closed as `ended`, as the task's end is, and a Chrome that was closed
// as `expired`, as a lapsed session is, which is what those clients showed and retried for before they were told why.
function withOlderViews(frame: ServerFrame, minor: number): ServerFrame {
  if (frame.type === "view_end" && minor < VIEW_WHY_MINOR) {
    if (frame.reason === "window_gone") {
      return { ...frame, reason: "ended" };
    }
    return frame.reason === "chrome_exit" ? { ...frame, reason: "expired" } : frame;
  }
  return minor >= VIEW_HANDS_MINOR ? frame : withoutViewHands(frame);
}

// A sealed offer as a connection below `VIEW_HANDS_MINOR` reads it (rule 766): without the extension's grant, which such a client would refuse as a member it
// doesn't know and could not use; it takes the extension's key from the grants it made itself.
function withoutViewHands(frame: ServerFrame): ServerFrame {
  if (frame.type !== "view_offer" || frame.hands === undefined) {
    return frame;
  }
  const { hands: _, ...rest } = frame;
  return rest;
}

// A post as a connection below `FEED_RATE_MINOR` reads it (rule 966): without its `rating`, a thumbs up it knows nothing of.
function withoutFeedRating(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "feed_post":
      return "title" in frame.post && frame.post.rating !== undefined ? { ...frame, post: wirePostBeforeRating(frame.post) } : frame;
    case "feed_page":
      return frame.posts.some((post) => post.rating !== undefined) ? { ...frame, posts: frame.posts.map(wirePostBeforeRating) } : frame;
    default:
      return frame;
  }
}

// The device list as a connection below `HOME_MINOR` reads it (rule 962): without where the Sylo lives.
function withoutDevicesHome(frame: ServerFrame): ServerFrame {
  if (frame.type !== "devices" || frame.home === undefined) {
    return frame;
  }
  const { home: _, ...rest } = frame;
  return rest;
}

// The storage as a connection below `HOME_MINOR` reads it (rule 956): without the computer's own bytes.
function withoutUsageLocal(frame: ServerFrame): ServerFrame {
  if (frame.type !== "usage" || frame.local === undefined) {
    return frame;
  }
  const { local: _, ...rest } = frame;
  return rest;
}

// The week's Sparks as a connection below `SPARKS_BREAKDOWN_MINOR` reads them (rule 932): without the categories.
function withoutSparksBreakdown(frame: ServerFrame): ServerFrame {
  if (frame.type !== "sparks" || frame.breakdown === undefined) {
    return frame;
  }
  const { breakdown: _, ...rest } = frame;
  return rest;
}

// The week's Sparks as a connection below `SPARKS_APPS_MINOR` reads them (rule 933): the Hub apps' share told as `other`, folded into any `other` row, and no `byApp`.
function withoutSparksApps(frame: ServerFrame): ServerFrame {
  if (frame.type !== "sparks" || (frame.breakdown === undefined && frame.byApp === undefined)) {
    return frame;
  }
  const { byApp: _, breakdown, ...rest } = frame;
  if (breakdown === undefined) {
    return rest;
  }
  const apps = breakdown.find((row) => row.category === "apps")?.sparks ?? 0;
  const kept = breakdown.filter((row) => row.category !== "apps" && row.category !== "other");
  const other = apps + (breakdown.find((row) => row.category === "other")?.sparks ?? 0);
  const rows = other > 0 ? [...kept, { category: "other" as const, sparks: other }] : kept;
  return { ...rest, breakdown: rows.sort((a, b) => b.sparks - a.sparks) };
}

// What your Sylo learned as a connection that does not speak `know_how_told` reads it (rule 817): its notes, with nothing of the person's standing instructions.
function withoutKnowHowTold(frame: ServerFrame): ServerFrame {
  if (frame.type !== "know_how" || frame.told === undefined) {
    return frame;
  }
  const { told: _, ...rest } = frame;
  return rest;
}

// A refused music frame as a connection that does not speak `music_limit` reads it: `limit_reached` with no word of which limit.
function withoutMusicLimit(frame: ServerFrame): ServerFrame {
  if (frame.type === "music_result" && frame.limit !== undefined) {
    const { limit: _, ...rest } = frame;
    return rest;
  }
  if (frame.type === "music_job" && frame.takes.some((take) => take.limit !== undefined)) {
    return { ...frame, takes: frame.takes.map(({ limit: _, ...take }) => take) };
  }
  return frame;
}

// The week's Sparks as a connection that does not speak `sparks_music` reads them (rule 931): the songs' row told as `other`, folded into any `other` row.
function withoutSparksMusic(frame: ServerFrame): ServerFrame {
  if (frame.type !== "sparks" || frame.breakdown?.some((row) => row.category === "music") !== true) {
    return frame;
  }
  const music = frame.breakdown.find((row) => row.category === "music")?.sparks ?? 0;
  const kept = frame.breakdown.filter((row) => row.category !== "music" && row.category !== "other");
  const other = music + (frame.breakdown.find((row) => row.category === "other")?.sparks ?? 0);
  return { ...frame, breakdown: [...kept, { category: "other" as const, sparks: other }].sort((a, b) => b.sparks - a.sparks) };
}

// The Uncensored frame is a type a connection that does not speak the capability does not define; its Sparks row is told as `chat`, folded into any `chat` row (rule 1135).
function withoutUncensored(frame: ServerFrame): ServerFrame {
  if ((UNCENSORED_SERVER_TYPES as readonly string[]).includes(frame.type)) {
    throw new FrameError("unknown_frame");
  }
  if (frame.type !== "sparks" || frame.breakdown?.some((row) => row.category === "uncensored") !== true) {
    return frame;
  }
  const moved = frame.breakdown.find((row) => row.category === "uncensored")?.sparks ?? 0;
  const kept = frame.breakdown.filter((row) => row.category !== "uncensored" && row.category !== "chat");
  const chat = moved + (frame.breakdown.find((row) => row.category === "chat")?.sparks ?? 0);
  return { ...frame, breakdown: [...kept, { category: "chat" as const, sparks: chat }].sort((a, b) => b.sparks - a.sparks) };
}

// The call settings as a connection below `ALLOWED_LINES_MINOR` reads them (rule 920): without the numbers the person allows.
function withoutAllowedLines(frame: ServerFrame, minor: number): ServerFrame {
  return frame.type === "call_settings" && frame.settings?.allowed !== undefined ? { ...frame, settings: settingsForMinor(frame.settings, minor) } : frame;
}

// A browser task's `run_update` as a connection below `VAULT_HANDOVER_MINOR` reads it: without `vault`, a hand-over as it always was (rule 915).
function withoutVaultHandover(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_update" || frame.vault === undefined) {
    return frame;
  }
  const { vault: _, ...rest } = frame;
  return rest;
}

// Remote's answers as a connection that does not speak `remote_machine` reads them (rules 844 and 1051): a computer with Remote off lists no folder and says nothing more,
// a session that needs folder access is a session that cannot be read (`readable` `false`) without the place, and the refusal `folder_access` is `not_found` without its detail.
function withoutRemoteMachine(frame: ServerFrame): ServerFrame {
  if (frame.type === "remote_folder_list" && frame.off !== undefined) {
    const { off: _, ...rest } = frame;
    return rest;
  }
  if (frame.type === "remote_sessions" && frame.sessions.some((session) => session.access !== undefined)) {
    return { ...frame, sessions: frame.sessions.map(({ access: _, ...session }) => session) };
  }
  if (frame.type === "remote_result" && frame.code === REMOTE_FOLDER_ACCESS_CODE) {
    const { detail: _, ...rest } = frame;
    return { ...rest, code: "not_found" };
  }
  return frame;
}

// A routine's card as a connection that does not speak `routine_resign` reads it: without why it asks, so it shows the change copy it always did.
function withoutRoutineResign(frame: ServerFrame): ServerFrame {
  if (frame.type !== "card" || frame.kind !== "routine" || frame.resign === undefined) {
    return frame;
  }
  const { resign: _, ...rest } = frame;
  return rest;
}

// An approval card as a connection that does not speak `card_left_off` reads it (rule 748): without who it left off, its recipients as they are.
function withoutCardLeftOff(frame: ServerFrame): ServerFrame {
  if (frame.type !== "card" || frame.kind !== "approval" || frame.leftOff === undefined) {
    return frame;
  }
  const { leftOff: _, ...rest } = frame;
  return rest;
}

// The app a task is making (rule 172) goes to a connection that said `run_app` only, on `run_start`, `run_update` and `run_end`: a client that did not refuses a member it does not know.
function withoutRunApp(frame: ServerFrame): ServerFrame {
  if ((frame.type !== "run_start" && frame.type !== "run_update" && frame.type !== "run_end") || frame.app === undefined) {
    return frame;
  }
  const { app: _, ...rest } = frame;
  return rest;
}

// The limit that stopped a run (rule 507) goes to a connection that said `run_end_limit` only: a client that did not refuses a reason it does not know.
function withoutRunEndLimit(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_end" || (frame.reason !== "sparks_out" && frame.reason !== "day_limit")) {
    return frame;
  }
  const { reason: _, ...rest } = frame;
  return rest;
}

// The document a page job owns (rule 172) goes to a connection that said `run_page` only, on `run_start`: a client that did not refuses a member it does not know.
function withoutRunPage(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_start" || frame.page === undefined) {
    return frame;
  }
  const { page: _, ...rest } = frame;
  return rest;
}

// What of the Composio catalogue connects goes to a connection that said `catalogue_connect` only: one that did not refuses a member it does not know.
function withoutCatalogueOffer(frame: ServerFrame): ServerFrame {
  if (frame.type !== "connectors" || frame.catalogue === undefined) {
    return frame;
  }
  const { catalogue: _, ...rest } = frame;
  return rest;
}

// A connector's name goes to a connection that said `connector_names` only: one that did not refuses a member it does not know.
function withoutConnectorNames(frame: ServerFrame): ServerFrame {
  if (frame.type !== "connectors" || !frame.connectors.some((connector) => connector.name !== undefined)) {
    return frame;
  }
  return { ...frame, connectors: frame.connectors.map(({ name: _, ...rest }) => rest) };
}

// A profile that holds only the person's name goes to a connection that said `profile_person` only: one that did not refuses an empty name, so the frame is left out for it.
function withoutPersonOnlyProfile(frame: ServerFrame): ServerFrame {
  if (frame.type === "profile" && frame.name === "") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The chats with a turn go to a connection that said `chat_turns` only: a client that did not refuses a member it does not know.
function withoutChatTurns(frame: ServerFrame): ServerFrame {
  if (frame.type !== "presence" || frame.turns === undefined) {
    return frame;
  }
  const { turns: _, ...rest } = frame;
  return rest;
}

// A failed step's error code goes to a connection that said `step_code` only: a client that did not refuses a member it does not know.
function withoutStepCode(frame: ServerFrame): ServerFrame {
  if (frame.type !== "step" || frame.code === undefined) {
    return frame;
  }
  const { code: _, ...rest } = frame;
  return rest;
}

// A run's `run_update` as a connection that does not speak `run_title` reads it: without `title`, so the title it holds stands (change `run_title`).
function withoutRunTitle(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_update" || frame.title === undefined) {
    return frame;
  }
  const { title: _, ...rest } = frame;
  return rest;
}

// A browser task's `run_update` as a connection that does not speak `screen_holds` reads it: without `heldBy`, a hold that does not say whose it is (change `screen_holds`).
function withoutScreenHolds(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_update" || frame.heldBy === undefined) {
    return frame;
  }
  const { heldBy: _, ...rest } = frame;
  return rest;
}

// A browser task's `run_update` as a connection that does not speak `signin_hold` reads it: without `hold`, a hand-over that waits on the Vault as it always was.
function withoutSigninHold(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_update" || frame.hold === undefined) {
    return frame;
  }
  const { hold: _, ...rest } = frame;
  return rest;
}

// Capability `signin_username`: a connection without it reads an identifier step as today's frame (field `password` with `username` true), and the word `no_username` of
// a hold as the word it was before (`no_password`: a `needs_you` always carries a word, and that is the one a device without the capability said for this step).
function withoutSigninUsername(frame: ServerFrame): ServerFrame {
  if (frame.type === "signin" && frame.field === "username") {
    return { ...frame, field: "password", username: true };
  }
  if (frame.type === "run_update" && frame.hold?.why === "no_username") {
    return { ...frame, hold: { ...frame.hold, why: "no_password" } };
  }
  return frame;
}

// Capability `signin_vault_unreadable`: a connection without it reads the word `vault_unreadable` of a hold as `never_fill`, the word the device used before for a
// Vault it could not read (it declined as for a site that may be one); a `needs_you` always carries a word, and that is the nearest one it can read.
function withoutSigninVaultUnreadable(frame: ServerFrame): ServerFrame {
  if (frame.type === "run_update" && frame.hold?.why === "vault_unreadable") {
    return { ...frame, hold: { ...frame.hold, why: "never_fill" } };
  }
  return frame;
}

// A message answered `not_kept` (capability `send_not_kept`): a connection that does not speak it does not define the code, and is sent nothing in its place.
function withoutSendNotKept(frame: ServerFrame): ServerFrame {
  if (frame.type === "error" && frame.code === "not_kept") {
    throw new FrameError("invalid_frame");
  }
  return frame;
}

// A `welcome` or `rekey` as a connection that did not say `server_proof` reads it (rule 1168): with no proof, as every connection had before. The edge makes
// none for such a connection; this keeps one that reached the encoder off the wire.
function withoutServerProof(frame: ServerFrame): ServerFrame {
  if ((frame.type !== "welcome" && frame.type !== "rekey") || frame.serverProof === undefined) {
    return frame;
  }
  const { serverProof: _, ...rest } = frame;
  return rest;
}

// A browser task's `run_update` as a connection that does not speak `signin_code_ask` reads it: without `codeAsk`, the wait on a code as it always was.
function withoutSigninCodeAsk(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_update" || frame.codeAsk === undefined) {
    return frame;
  }
  const { codeAsk: _, ...rest } = frame;
  return rest;
}

// A browser task's `run_update` as a connection that does not speak `vault_holder` reads it: without `holder`, a hand-over that waits on the Vault as it always was.
function withoutVaultHolder(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_update" || frame.holder === undefined) {
    return frame;
  }
  const { holder: _, ...rest } = frame;
  return rest;
}

// A login request as a connection that does not speak `vault_login_choices` reads it: without the sign-in method, the provider and who signs in, so the
// form opens as it always did.
function withoutVaultLoginChoices(frame: ServerFrame): ServerFrame {
  if (frame.type !== "vault_request" || frame.ask.what !== "login") {
    return frame;
  }
  const { method: _m, provider: _p, fills: _f, ...ask } = frame.ask;
  return { ...frame, ask };
}

// A request to confirm the making of a login (capability `vault_make`) is a request a connection that does not speak it can neither show nor answer.
function withoutVaultMake(frame: ServerFrame): ServerFrame {
  if (frame.type === "vault_request" && frame.ask.what === "login" && frame.ask.op === "make") {
    throw new FrameError("unknown_frame");
  }
  return frame;
}

// The person's own model as a connection below `MODEL_PROVIDERS_MINOR` reads it (rule 922): xAI is not offered and a choice of it reads as Sylo's model, the kinds
// `overloaded` and `bad_model` read as `down`, the code `overloaded` as `provider_down`, a list has no source, a refusal carries no list and the frame has no `connections`.
function withoutLaterModel(frame: ServerFrame): ServerFrame {
  const earlier = (kind: ModelProblemKind): ModelProblemKind => (kind === "overloaded" || kind === "bad_model" ? "down" : kind);
  if (frame.type === "model_settings") {
    const offered = frame.offered.filter((provider) => (modelProvidersBefore104 as readonly string[]).includes(provider));
    const problem = frame.problem === undefined ? {} : { problem: { ...frame.problem, kind: earlier(frame.problem.kind) } };
    if (frame.provider === "xai") {
      const { provider: _p, tail: _t, model: _m, problem: _q, connections: _c, ...rest } = frame;
      return { ...rest, use: "sylo", offered };
    }
    const { problem: _, connections: _c, ...rest } = frame;
    return { ...rest, ...problem, offered };
  }
  if (frame.type === "model_result") {
    const { source: _, models: _m, ...rest } = frame;
    const listed = rest.outcome === "done" ? { ...rest, ...(frame.models === undefined ? {} : { models: frame.models }) } : rest;
    return listed.code === "overloaded" ? { ...listed, code: "provider_down" } : listed;
  }
  return frame;
}

// The person's own model as a connection below `MODEL_OPENAI_MINOR` reads it (rule 1070 as amended): a local choice that names an app of any kind reads as Sylo's
// model, with no row of its own, as for a connection below `MODEL_LOCAL_MINOR`; the two apps it knows are told as they are.
function withoutOpenaiApp(frame: ServerFrame): ServerFrame {
  if (frame.type !== "model_settings") {
    return frame;
  }
  const { connections: all, ...kept } = frame;
  const connections = all?.filter((row) => !(row.provider === "local" && row.app === "openai"));
  const listed = connections === undefined ? {} : { connections: connections.some((row) => row.answering) ? connections : syloAnswering(connections) };
  if (frame.provider === "local" && frame.local?.app === "openai") {
    const { provider: _p, model: _m, problem: _q, local: _l, ...rest } = kept;
    return { ...rest, use: "sylo", ...listed };
  }
  return { ...kept, ...listed };
}

// The person's own model as a connection below `MODEL_LOCAL_MINOR` reads it (rule 1070): a local model is not offered, has no row and a choice of it reads as
// Sylo's model, with no problem of its own. The members `local` and `app` exist only with it, so they go with it.
function withoutModelLocal(frame: ServerFrame): ServerFrame {
  if (frame.type !== "model_settings") {
    return frame;
  }
  const offered = frame.offered.filter((provider) => (modelProvidersBeforeLocal as readonly string[]).includes(provider));
  const connections = frame.connections?.filter((row) => row.provider !== "local");
  const { connections: _c, local: _l, ...kept } = frame;
  const listed = connections === undefined ? {} : { connections: connections.some((row) => row.answering) ? connections : syloAnswering(connections) };
  if (frame.provider === "local") {
    const { provider: _p, model: _m, problem: _q, ...rest } = kept;
    return { ...rest, use: "sylo", ...listed, offered };
  }
  return { ...kept, ...listed, offered };
}

// The person's own model as a connection below `MODEL_LINK_MINOR` reads it (rule 940): ChatGPT is not offered, has no row and a choice of it reads as Sylo's
// model; the kinds `signed_out` and `not_eligible` read as `refused` and `plan_limit` as `rate_limited`, with no reset time; the codes of rule 944 likewise.
function withoutModelLink(frame: ServerFrame): ServerFrame {
  const earlier = (kind: ModelProblemKind): ModelProblemKind => {
    switch (kind) {
      case "signed_out":
      case "not_eligible":
        return "refused";
      case "plan_limit":
        return "rate_limited";
      default:
        return kind;
    }
  };
  if (frame.type === "model_settings") {
    const offered = frame.offered.filter((provider) => (modelProvidersBefore110 as readonly string[]).includes(provider));
    const connections = frame.connections?.filter((row) => row.provider !== "chatgpt").map(earlierRow);
    const { linkRoute: _l, connections: _c, problem: _q, ...kept } = frame;
    const listed = connections === undefined ? {} : { connections: connections.some((row) => row.answering) ? connections : syloAnswering(connections) };
    if (frame.provider === "chatgpt") {
      const { provider: _p, model: _m, ...rest } = kept;
      return { ...rest, use: "sylo", ...listed, offered };
    }
    const problem =
      frame.problem === undefined ? {} : { problem: { kind: earlier(frame.problem.kind), at: frame.problem.at, fellBack: frame.problem.fellBack } };
    return { ...kept, ...problem, ...listed, offered };
  }
  if (frame.type === "model_result") {
    switch (frame.code) {
      case "not_linked":
      case "signed_out":
      case "not_eligible":
        return { ...frame, code: "key_refused" };
      case "plan_limit":
        return { ...frame, code: "rate_limited" };
      default:
        return frame;
    }
  }
  return frame;
}

// A row as a connection below `MODEL_LINK_MINOR` reads it: the states of rule 944 never reach it, since only a ChatGPT row has them.
function earlierRow(row: ModelConnection): ModelConnection {
  const { resetAt: _r, ...rest } = row;
  return rest;
}

// The rows with Sylo's model answering, for a list whose answering row was left out.
function syloAnswering(rows: readonly ModelConnection[]): ModelConnection[] {
  return rows.map((row) => ({ ...row, answering: row.provider === "sylo" }));
}

// A call's voice as a connection below `CALL_VOICES_MINOR` reads it (rule 714): each of the eight voices that minor added as its family's first.
function withFirstVoices(frame: ServerFrame, minor: number): ServerFrame {
  switch (frame.type) {
    case "call":
    case "call_record":
      return frame.voice === voiceForMinor(frame.voice, minor) ? frame : { ...frame, voice: voiceForMinor(frame.voice, minor) };
    case "call_settings":
      return frame.settings === undefined || frame.settings.voice === voiceForMinor(frame.settings.voice, minor)
        ? frame
        : { ...frame, settings: { ...frame.settings, voice: voiceForMinor(frame.settings.voice, minor) } };
    default:
      return frame;
  }
}

// The library as a connection below `PICTURE_MINOR` reads it (rule 910): the pictures your Sylo made are left out of a message's cards and of a page of the
// library, since a document is the only kind it knows.
function withoutPictures(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "message":
      return frame.from === "sylo" && frame.artifacts?.some(isPictureRef) ? withDocumentCards(frame) : frame;
    case "messages_page":
      return frame.messages.some((message) => message.from === "sylo" && message.artifacts?.some(isPictureRef))
        ? {
            ...frame,
            messages: frame.messages.map((message) =>
              message.from === "sylo" && message.artifacts?.some(isPictureRef) ? withDocumentCards(message) : message,
            ),
          }
        : frame;
    case "artifacts_page":
      return frame.artifacts.some(isPictureRef) ? { ...frame, artifacts: frame.artifacts.filter((ref) => !isPictureRef(ref)) } : frame;
    default:
      return frame;
  }
}

function isPictureRef(ref: { readonly kind: string }): boolean {
  return ref.kind === "picture";
}

// A message's cards without its pictures; none left, no `artifacts` member.
function withDocumentCards<Message extends { readonly artifacts?: readonly { readonly kind: string }[] | undefined }>(message: Message): Message {
  const documents = (message.artifacts ?? []).filter((ref) => !isPictureRef(ref));
  if (documents.length === 0) {
    const { artifacts: _, ...rest } = message;
    return rest as Message;
  }
  return { ...message, artifacts: documents };
}

// The routines as a connection below `WATCH_MINOR` reads them (rule 894): the inbox watch is listed as the routine it is, without the mark it carries.
function withoutWatch(frame: ServerFrame): ServerFrame {
  if (frame.type === "routines" && (frame.watchable !== undefined || frame.routines.some((routine) => routine.watch !== undefined))) {
    const { watchable: _, ...rest } = frame;
    return { ...rest, routines: frame.routines.map(({ watch: __, ...routine }) => routine) };
  }
  return frame;
}

// The routines as a connection reads them around `LOOK_MINOR` (rules 987 to 991): below it, without `look` and `origin`, which it would refuse; from it, without the
// inbox watch's `watch`, `cadence` and `plan` and without `watchable`, since the watch is an ordinary routine there and nothing in them is read.
function withoutLook(frame: ServerFrame, minor: number): ServerFrame {
  if (frame.type !== "routines") {
    return frame;
  }
  // Below `ROUTINE_SET_MINOR` the words of a routine (rule 992) are not told either.
  if (minor < ROUTINE_SET_MINOR && frame.routines.some((routine) => routine.instructions !== undefined)) {
    return withoutLook({ ...frame, routines: frame.routines.map(({ instructions: _instructions, ...routine }) => routine) }, minor);
  }
  if (minor < LOOK_MINOR) {
    return frame.routines.some((routine) => routine.look !== undefined || routine.origin !== undefined)
      ? { ...frame, routines: frame.routines.map(({ look: _look, origin: _origin, ...routine }) => routine) }
      : frame;
  }
  const { watchable: _, ...rest } = frame;
  return { ...rest, routines: frame.routines.map(({ watch: __, cadence: ___, plan: ____, ...routine }) => routine) };
}

// The routines as a connection below `ROUTINE_SET_MINOR` reads them (rules 992 and 994): without the place the person is in nor the roots a change replaced, which it would refuse.
function withoutPlace(frame: ServerFrame, minor: number): ServerFrame {
  if (
    minor >= ROUTINE_SET_MINOR ||
    frame.type !== "routines" ||
    !frame.routines.some((routine) => routine.place !== undefined || routine.replaced !== undefined)
  ) {
    return frame;
  }
  return { ...frame, routines: frame.routines.map(({ place: _, replaced: __, ...routine }) => routine) };
}

// The routines as a connection below `WATCH_CADENCE_MINOR` reads them (rule 936): the inbox watch's routine without the cadence it keeps.
function withoutCadence(frame: ServerFrame, minor: number): ServerFrame {
  if (minor >= WATCH_CADENCE_MINOR || frame.type !== "routines" || !frame.routines.some((routine) => routine.cadence !== undefined)) {
    return frame;
  }
  return { ...frame, routines: frame.routines.map(({ cadence: _, ...routine }) => routine) };
}

// The routines as a connection below `WATCH_PLAN_MINOR` reads them (rule 895): the inbox watch's routine without the plan switch it keeps.
function withoutPlanSwitch(frame: ServerFrame, minor: number): ServerFrame {
  if (minor >= WATCH_PLAN_MINOR || frame.type !== "routines" || !frame.routines.some((routine) => routine.plan !== undefined)) {
    return frame;
  }
  return { ...frame, routines: frame.routines.map(({ plan: _, ...routine }) => routine) };
}

// The hosts as a connection below `CLOUD_HOST_MINOR` reads them (rule 888): without the box's code host, whose platform it would refuse.
function withoutCloudHosts(frame: ServerFrame): ServerFrame {
  if (frame.type !== "hosts" || !frame.hosts.some((host) => host.platform === "cloud")) {
    return frame;
  }
  return { ...frame, hosts: frame.hosts.filter((host) => host.platform !== "cloud") };
}

// What a run's summary had to be below `RUN_SUMMARY_MINOR` and is now (rule 634): the schema's own check, so "fits" is decided by the validator an older
// app runs, in its unit (code points past the first 160 UTF-16 units), and by the current one in ours. Never by a length of our own.
const oldRunSummary = prose(MAX_OLD_RUN_SUMMARY);

/**
 * The summary a frame may carry (rule 634), or none: the text when a connection of `RUN_SUMMARY_MINOR` or more validates it, nothing when it is empty,
 * not well formed or over `MAX_RUN_SUMMARY`. A producer uses this where it builds a `run_end` or `run_detail`, so a summary over the bound is left out
 * there and never reaches the codec, which refuses it. It never cuts.
 */
export function keptRunSummary(summary: string | undefined): string | undefined {
  return summary !== undefined && runSummary.safeParse(summary).success ? summary : undefined;
}

/** A `run_end` or `run_detail` with the summary `keptRunSummary` leaves out taken off; any other frame, and one that keeps its summary, as it is. */
export function withKeptRunSummary<T extends ServerFrame>(frame: T): T {
  if ((frame.type === "run_end" || frame.type === "run_detail") && frame.summary !== undefined && keptRunSummary(frame.summary) === undefined) {
    const { summary: _, ...rest } = frame;
    return rest as T;
  }
  return frame;
}

// A reminders list and a routines list as a connection below `SCHEDULE_DATES_MINOR` reads them (rules 114 and 878): a reminder without its schedule,
// which has the nearest `repeat` beside it, and no routine that runs on days of the month, which such a device could not show or sign again.
function withoutScheduleDates(frame: ServerFrame, minor: number): ServerFrame {
  if (minor >= SCHEDULE_DATES_MINOR) {
    return frame;
  }
  if (frame.type === "reminders" && frame.reminders.some((reminder) => reminder.schedule !== undefined)) {
    return { ...frame, reminders: frame.reminders.map(({ schedule: _, ...reminder }) => reminder) };
  }
  if (frame.type === "routines" && frame.routines.some((routine) => routine.schedule.dates !== undefined)) {
    return { ...frame, routines: frame.routines.filter((routine) => routine.schedule.dates === undefined) };
  }
  return frame;
}

// A run's end and detail as a connection below `RUN_SUMMARY_MINOR` reads them (rule 634): a summary that passes the check it runs (`oldRunSummary`) is
// sent as it is, and one that does not is left out. It is never cut: the person's device clamps what it draws, and a line cut here would show a half word
// at any width wide enough.
function withShortSummary(frame: ServerFrame, minor: number): ServerFrame {
  if (minor >= RUN_SUMMARY_MINOR) {
    return frame;
  }
  if ((frame.type === "run_end" || frame.type === "run_detail") && frame.summary !== undefined && !oldRunSummary.safeParse(frame.summary).success) {
    const { summary: _, ...rest } = frame;
    return rest;
  }
  return frame;
}

// A run's end and detail as a connection below `TASK_END_MINOR` reads them (rule 636): without what the task kept for the person at its end.
function withoutTaskEnd(frame: ServerFrame): ServerFrame {
  if ((frame.type === "run_end" || frame.type === "run_detail") && (frame.next !== undefined || frame.notes !== undefined || frame.blockers !== undefined)) {
    const { next: _n, notes: _o, blockers: _b, ...rest } = frame;
    return rest;
  }
  return frame;
}

// A run's end and detail as a connection below `RUN_DEBRIEF_MINOR` reads them: without the helper's own account of what happened (rule 876).
function withoutRunDebrief(frame: ServerFrame): ServerFrame {
  if ((frame.type === "run_end" || frame.type === "run_detail") && frame.debrief !== undefined) {
    const { debrief: _, ...rest } = frame;
    return rest;
  }
  return frame;
}

// A run's frames as a connection below `APPS_MINOR` reads them: a coding run as a task (rule 843) and a step, live or in a `run_detail`, without its second line (rule 849).
function withoutCodingRuns(frame: ServerFrame): ServerFrame {
  if (frame.type === "run_start" && frame.kind === "coding") {
    return { ...frame, kind: "task" };
  }
  if (frame.type === "run_step" && frame.detail !== undefined) {
    const { detail: _, ...rest } = frame;
    return rest;
  }
  return frame;
}

// A run's frames as a connection below `STEP_HISTORY_MINOR` reads them (rules 790 and 849): a detail without the steps' second lines, their whole words and
// `earlier`, and a live step without its whole words.
function withoutStepHistory(frame: ServerFrame): ServerFrame {
  if (frame.type === "run_step") {
    const { words: _, ...rest } = frame;
    return frame.words === undefined ? frame : rest;
  }
  if (frame.type !== "run_detail" || (frame.earlier === undefined && !frame.steps.some((step) => step.detail !== undefined || step.words !== undefined))) {
    return frame;
  }
  const { earlier: _, ...rest } = frame;
  return { ...rest, steps: frame.steps.map(({ detail: _detail, words: _words, ...step }) => step) };
}

// A run's frames as a connection below `STEP_CALLS_MINOR` reads them (rule 849): a step, live or in a `run_detail`, without what it was given and what came back.
// A `wrote` step is a plain step there, without its kind or its whole words, as a `steer` step is below `RUN_STEERS_MINOR` (rule 791).
function withoutStepCalls(frame: ServerFrame): ServerFrame {
  const plain = <T extends { readonly kind?: string; readonly words?: string; readonly call?: string; readonly result?: string }>(step: T): T => {
    const { call: _call, result: _result, ...rest } = step;
    if (step.kind !== "wrote") {
      return rest as T;
    }
    const { kind: _kind, words: _words, ...bare } = rest;
    return bare as T;
  };
  const changes = (step: { readonly kind?: string; readonly call?: string; readonly result?: string }): boolean =>
    step.call !== undefined || step.result !== undefined || step.kind === "wrote";
  if (frame.type === "run_step") {
    return changes(frame) ? plain(frame) : frame;
  }
  if (frame.type !== "run_detail" || !frame.steps.some(changes)) {
    return frame;
  }
  return { ...frame, steps: frame.steps.map(plain) };
}

// The routine list as a connection below `APPS_MINOR` reads it (rule 841): without the skills each routine keeps. A card that names skills is sent to no such connection at all.
function withoutRoutineSkills(frame: ServerFrame): ServerFrame {
  if (frame.type === "routines" && frame.routines.some((routine) => routine.skills !== undefined)) {
    return { ...frame, routines: frame.routines.map(({ skills: _, ...routine }) => routine) };
  }
  return frame;
}

// The hosts as a connection below `HOST_MACHINE_MINOR` reads them (rule 826): without the computer each says it runs on, which such a client would refuse.
function withoutHostMachine(frame: ServerFrame): ServerFrame {
  if (frame.type !== "hosts" || !frame.hosts.some((host) => host.machine !== undefined)) {
    return frame;
  }
  return { ...frame, hosts: frame.hosts.map(({ machine: _, ...host }) => host) };
}

// What minors 201, 203, 223, 229, 239 and 262 add to a frame, taken from a connection below them: a choice card's `thread`, a rebuild answer's counts, a work's source, where a read's page begins, the session a run carries on, the sessions that cannot be read.
function forMinorNewest2(frame: ServerFrame, minor: number): ServerFrame {
  const threaded = minor >= CHOICE_THREAD_MINOR ? frame : withoutChoiceThread(frame);
  const rebuilt = minor >= REBUILD_PROGRESS_MINOR ? threaded : withoutRebuildProgress(threaded);
  const sourced = minor >= WORK_SOURCE_MINOR ? rebuilt : withoutWorkSource(rebuilt);
  const resumed = minor >= REMOTE_RESUMES_MINOR ? sourced : withoutRemoteResumes(sourced);
  const tailed = minor >= REMOTE_TAIL_MINOR ? resumed : withoutRemoteTail(resumed);
  const readable = minor >= REMOTE_READABLE_MINOR ? tailed : withoutUnreadable(tailed);
  const placed = minor >= RUN_PLACE_MINOR ? readable : withoutRunPlace(readable);
  return minor >= REMOTE_TASKS_MINOR ? placed : withoutRemoteTasks(placed);
}

// A read's answer as a connection below `REMOTE_TASKS_MINOR` reads it (rule 844): without the background tasks, which it never asked for.
function withoutRemoteTasks(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_lines" || frame.tasks === undefined) {
    return frame;
  }
  const { tasks: _, ...rest } = frame;
  return rest;
}

// The remote list as a connection below `REMOTE_RESUMES_MINOR` reads it (rule 844): without the session a run carries on, which it couldn't read.
function withoutRemoteResumes(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_sessions" || !frame.sessions.some((session) => session.resumes !== undefined)) {
    return frame;
  }
  return { ...frame, sessions: frame.sessions.map(({ resumes: _, ...session }) => session) };
}

// The remote list as a connection below `REMOTE_READABLE_MINOR` reads it (rule 844): without the sessions that cannot be read, which it would show as sessions that cannot be opened.
function withoutUnreadable(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_sessions" || !frame.sessions.some((session) => session.readable !== undefined)) {
    return frame;
  }
  return { ...frame, sessions: frame.sessions.filter((session) => session.readable === undefined) };
}

// The frames that carry a work's source (rules 1029 to 1031) as a connection below `WORK_SOURCE_MINOR` reads them: without it, which its strict schema refuses.
function withoutWorkSource(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "run_start":
    case "run_detail": {
      if (frame.source === undefined) {
        return frame;
      }
      const { source: _, ...rest } = frame;
      return rest;
    }
    case "card": {
      if (frame.kind === "routine" || frame.source === undefined) {
        return frame;
      }
      const { source: _, ...rest } = frame;
      return rest;
    }
    case "todos":
      return frame.items.some((item) => item.source !== undefined) ? { ...frame, items: frame.items.map(({ source: _, ...item }) => item) } : frame;
    default:
      return frame;
  }
}

// A read's answer as a connection below `REMOTE_TAIL_MINOR` reads it (rule 844): without where the page above begins, which it never asked for.
function withoutRemoteTail(frame: ServerFrame): ServerFrame {
  if (frame.type !== "remote_lines" || frame.first === undefined) {
    return frame;
  }
  const { first: _, earlier: __, ...rest } = frame;
  return rest;
}

// A rebuild's answer as a connection below `REBUILD_PROGRESS_MINOR` reads it (rule 970): without `done` and `total`, which it couldn't read.
function withoutRebuildProgress(frame: ServerFrame): ServerFrame {
  if (frame.type !== "pages_rebuild_result" || frame.done === undefined) {
    return frame;
  }
  const { done: _, total: __, ...rest } = frame;
  return rest;
}

// A choice card as a connection below `CHOICE_THREAD_MINOR` reads it (rule 33): without `thread`, which it couldn't read, so it sits in the main chat as it did.
function withoutChoiceThread(frame: ServerFrame): ServerFrame {
  if (frame.type !== "card" || frame.kind !== "choice" || frame.thread === undefined) {
    return frame;
  }
  const { thread: _, ...rest } = frame;
  return rest;
}

// An approval card as a connection below `PREAPPROVAL_MINOR` reads it (rule 807): without `always`, which it couldn't act on.
function withoutAlways(frame: ServerFrame): ServerFrame {
  if (frame.type !== "card" || frame.kind !== "approval" || frame.always === undefined) {
    return frame;
  }
  const { always: _, ...rest } = frame;
  return rest;
}

// A routine card and the routine list as a connection below `ROUTINE_ALLOW_MINOR` reads them (rules 793 and 796): without allowances, so a
// routine such a device signs has none and asks before every action.
function withoutRoutineAllow(frame: ServerFrame): ServerFrame {
  if (frame.type === "card" && frame.kind === "routine" && frame.allow !== undefined) {
    const { allow: _, ...rest } = frame;
    return rest;
  }
  if (frame.type === "routines" && frame.routines.some((routine) => routine.allow !== undefined)) {
    return { ...frame, routines: frame.routines.map(({ allow: _, ...routine }) => routine) };
  }
  return frame;
}

// A routine card as a connection below `ROUTINE_TITLE_MINOR` reads it (rule 873): without its title, so such a device shows the words it writes.
// A payment request as a connection below `PAY_ASKED_MINOR` reads it (rule 1001): without how often the task asked and whether the Chrome's link is away.
function withoutPayAsked(frame: ServerFrame): ServerFrame {
  if (frame.type === "pay" && (frame.asked !== undefined || frame.link !== undefined)) {
    const { asked: _asked, link: _link, ...rest } = frame;
    return rest;
  }
  return frame;
}

function withoutRoutineTitle(frame: ServerFrame): ServerFrame {
  if (frame.type === "card" && frame.kind === "routine" && frame.title !== undefined) {
    const { title: _, ...rest } = frame;
    return rest;
  }
  return frame;
}

// A run's update as a connection below `SEALED_VIEW_MINOR` reads it (rule 766): without the host it runs on, which such a client could not use.
function withoutHostId(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_update" || frame.hostId === undefined) {
    return frame;
  }
  const { hostId: _, ...rest } = frame;
  return rest;
}

// A run's update as a connection below `RUN_PLACE_MINOR` reads it (rule 766): without the place, which its strict schema refuses; such a client reads the host alone.
function withoutRunPlace(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_update" || frame.place === undefined) {
    return frame;
  }
  const { place: _, ...rest } = frame;
  return rest;
}

// A sign-in request as a connection below `HOST_KEY_MINOR` reads it: its signed key in `key`, without the grant. A device of that minor decodes
// `key` as a fill key, which a signed key is not, so it seals to nothing and the request fills nothing there.
function withoutHostGrant(frame: ServerFrame): ServerFrame {
  if (frame.type !== "signin" || frame.signed === undefined) {
    return frame;
  }
  const { signed, grant: _, ...rest } = frame;
  return { ...rest, key: signed };
}

/**
 * `steps` with the words `note` (a `steer` or `told` step) placed as rule 790 says: before the step the run is on when that began after the
 * words were sent, so they read where the run was when they came, and last otherwise. The server places the step it writes this way and a
 * client that gets one live does too, so both read the same order.
 */
export function withWords<T extends { readonly state: string; readonly at: number }>(steps: readonly T[], note: T): T[] {
  const running = steps.findLastIndex((step) => step.state === "running");
  const before = running >= 0 && (steps[running]?.at ?? 0) > note.at ? running : steps.length;
  return [...steps.slice(0, before), note, ...steps.slice(before)];
}

// A run's steps as a connection below `RUN_STEERS_MINOR` reads them (rule 791): a `steer` or `told` step is a plain step, without its kind.
function withoutRunSteers(frame: ServerFrame): ServerFrame {
  const plain = <T extends { readonly kind?: string }>(step: T): T => {
    if (step.kind !== "steer" && step.kind !== "told") {
      return step;
    }
    const { kind: _, ...rest } = step;
    return rest as T;
  };
  switch (frame.type) {
    case "run_step":
      return plain(frame);
    case "run_detail":
      return frame.steps.some((step) => step.kind === "steer" || step.kind === "told") ? { ...frame, steps: frame.steps.map(plain) } : frame;
    default:
      return frame;
  }
}

// The level acted at as a connection below `CALL_MINOR` reads it (rule 723): `transcendence` is told as `proactive`, which that minor's
// `autonomy` says of `transcendence` always.
function withoutTranscendenceActs(frame: ServerFrame): ServerFrame {
  return frame.type === "autonomy" && frame.acts === "transcendence" ? { ...frame, acts: "proactive" } : frame;
}

// A code's sign-in request as a connection below `SIGNIN_CODE_MINOR` reads it (rule 743): without its parts and without the emailed code.
function withoutCodeParts(frame: ServerFrame): ServerFrame {
  if (frame.type !== "signin" || (frame.parts === undefined && frame.mail === undefined)) {
    return frame;
  }
  const { parts: _, mail: __, ...rest } = frame;
  return rest;
}

// A task's frames as a connection below `TASK_EMOJI_MINOR` reads them (rule 692): without its emoji, on its start, its detail and its journal entries.
function withoutTaskEmoji(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "run_start":
    case "run_detail": {
      const { emoji: _, ...rest } = frame;
      return rest;
    }
    case "journal_entry":
      return { ...frame, entry: withoutEntryEmoji(frame.entry) };
    case "journal_page":
      return { ...frame, days: frame.days.map((day) => (day.entries === undefined ? day : { ...day, entries: day.entries.map(withoutEntryEmoji) })) };
    default:
      return frame;
  }
}

function withoutEntryEmoji<Entry extends { readonly p?: { readonly emoji?: string | undefined } | undefined }>(entry: Entry): Entry {
  if (entry.p?.emoji === undefined) {
    return entry;
  }
  const { emoji: _, ...p } = entry.p;
  // an entry whose only param was the emoji has none left
  if (Object.keys(p).length === 0) {
    const { p: __, ...rest } = entry;
    return rest as Entry;
  }
  return { ...entry, p };
}

// A person's message as a connection below `REPLY_MINOR` reads it (rule 642): without the message it answers. Its quote lines say the same, as they
// always did (rule 261).
function withoutReplyTo(frame: ServerFrame): ServerFrame {
  if (frame.type === "messages_page") {
    return frame.messages.every((message) => message.from !== "person" || message.replyTo === undefined)
      ? frame
      : { ...frame, messages: frame.messages.map(withoutReplied) };
  }
  return frame.type === "message" ? withoutReplied(frame) : frame;
}

function withoutReplied<Message extends { readonly from: string; readonly replyTo?: unknown }>(message: Message): Message {
  if (message.from !== "person" || message.replyTo === undefined) {
    return message;
  }
  const { replyTo: _, ...rest } = message;
  return rest as unknown as Message;
}

// A source as a connection below `MUSE_ORIGIN_MINOR` reads it (rule 691): its origin `unknown` where it is `muse`, the word an older client has for an
// origin it has no name for. The message of the import says "Pasted 12 lines from Muse" in plain text, which any client shows.
function withoutMuse(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "source":
      return frame.from === "muse" ? { ...frame, from: "unknown" } : frame;
    case "sources_page":
      return frame.sources.some((source) => source.from === "muse") ? { ...frame, sources: frame.sources.map(unknownIfMuse) } : frame;
    case "source_view":
      return frame.source?.from === "muse" ? { ...frame, source: unknownIfMuse(frame.source) } : frame;
    default:
      return frame;
  }
}

function unknownIfMuse<Source extends { readonly from?: SourceOrigin }>(source: Source): Source {
  return source.from === "muse" ? { ...source, from: "unknown" } : source;
}

// A `todos` frame as a connection below `TODO_NAME_MINOR` reads it (rule 613): without the person's names for items, which show the starter's
// words or the title as they always did.
function withoutTodoNames(frame: ServerFrame): ServerFrame {
  if (frame.type !== "todos" || frame.items.every((item) => item.name === undefined)) {
    return frame;
  }
  return { ...frame, items: frame.items.map(({ name: _, ...item }) => item) };
}

// A person's message as a connection below `ATTACH_MINOR` reads it (rule 558): without its attachments, and in fixed words when it had none of its own.
function withoutAttachments(frame: ServerFrame): ServerFrame {
  if (frame.type === "messages_page") {
    return frame.messages.every((message) => message.from !== "person" || message.attachments === undefined)
      ? frame
      : { ...frame, messages: frame.messages.map(withoutAttached) };
  }
  return frame.type === "message" ? withoutAttached(frame) : frame;
}

function withoutAttached<Message extends { readonly from: string; readonly text: string; readonly attachments?: readonly Pick<AttachmentRef, "kind">[] }>(
  message: Message,
): Message {
  if (message.from !== "person" || message.attachments === undefined) {
    return message;
  }
  const { attachments, ...rest } = message;
  return (message.text === "" ? { ...rest, text: attachmentsLine(attachments) } : rest) as Message;
}

// A post as a connection below `FEED_VISUALS_MINOR` reads it (rule 485): no pictures, no card, no place, and its topic's original icon.
function withoutFeedVisuals(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "feed_post":
      return "title" in frame.post ? { ...frame, post: wirePostBeforeVisuals(frame.post) } : frame;
    case "feed_page":
      return { ...frame, posts: frame.posts.map(wirePostBeforeVisuals) };
    default:
      return frame;
  }
}

// A connection below `SOURCE_IMPORT_MINOR` is told of an import as of a plain person's message with the fixed words, of an import source without its body or
// its reading, and of a change made by an import's reading or the sweep as of a change made in a run (rule 464). `source_import_result` is a type it never gets.
function withoutImports(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "message": {
      if (frame.from !== "person" || (frame.kind === undefined && frame.source === undefined)) {
        return frame;
      }
      const { kind: _, source: __, ...rest } = frame;
      return rest;
    }
    case "note":
      return frame.cause === "import" || frame.cause === "sweep" ? { ...frame, cause: "run" } : frame;
    case "source": {
      const { hasBody: _, extraction: __, ...rest } = frame;
      return rest;
    }
    case "sources_page":
      return frame.sources.every((source) => source.hasBody === undefined && source.extraction === undefined)
        ? frame
        : { ...frame, sources: frame.sources.map(({ hasBody: _, extraction: __, ...rest }) => rest) };
    case "source_view": {
      if (frame.body === undefined && frame.source?.hasBody === undefined && frame.source?.extraction === undefined) {
        return frame;
      }
      const { body: _, source, ...rest } = frame;
      if (source === undefined) {
        return rest;
      }
      const { hasBody: __, extraction: ___, ...line } = source;
      return { ...rest, source: line };
    }
    default:
      return frame;
  }
}

// The cards of documents on a message, as a connection below `ARTIFACTS_MINOR` reads it: none (rule 432).
function withoutArtifacts(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "message": {
      if (frame.from !== "sylo" || frame.artifacts === undefined) {
        return frame;
      }
      const { artifacts: _, ...rest } = frame;
      return rest;
    }
    case "messages_page":
      return frame.messages.every((message) => message.from !== "sylo" || message.artifacts === undefined)
        ? frame
        : {
            ...frame,
            messages: frame.messages.map((message) => (message.from === "sylo" && message.artifacts !== undefined ? withoutCards(message) : message)),
          };
    default:
      return frame;
  }
}

function withoutCards<Message extends { readonly artifacts?: unknown }>(message: Message): Omit<Message, "artifacts"> {
  const { artifacts: _, ...rest } = message;
  return rest;
}

// A fact's citations, its key and value and its weight, and a page's importance, are nothing a connection below `SOURCES_MINOR` is told, and a sensitive fact is told to it in no frame (rule 377). A removal
// for good by a source is told as a change it did not follow, so the connection lists again (rule 367).
function withoutSources(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "page": {
      const { importance: _, importanceBy: __, ...rest } = frame;
      return rest;
    }
    case "pages_page":
      return frame.pages.every((page) => page.importance === undefined && page.importanceBy === undefined)
        ? frame
        : { ...frame, pages: frame.pages.map(({ importance: _, importanceBy: __, ...rest }) => rest) };
    case "note":
      return stripCitations(frame);
    case "notes_page": {
      // A sensitive fact is not in a page for a connection that cannot hide it (rule 377); the server cuts the page without them first, so `more` and its cursor hold.
      const open = frame.notes.filter((note) => note.sensitive !== true);
      return open.length === frame.notes.length && open.every((note) => stripCitations(note) === note) ? frame : { ...frame, notes: open.map(stripCitations) };
    }
    case "notes": {
      if (frame.removed === undefined || !("source" in frame.removed)) {
        return frame;
      }
      const { removed: _, after: __, ...rest } = frame;
      return rest;
    }
    default:
      return frame;
  }
}

// A run's frames as a connection below `OPEN_BROWSER_MINOR` reads them: no `open` on `run_update` and no `reason` on `run_end` (rules 505 and 507).
function withoutOpenBrowser(frame: ServerFrame): ServerFrame {
  if (frame.type === "run_update" && frame.open !== undefined) {
    const { open: _, ...rest } = frame;
    return rest;
  }
  if (frame.type === "run_end" && frame.reason !== undefined) {
    const { reason: _, ...rest } = frame;
    return rest;
  }
  return frame;
}

// A browser task's `run_update` as a connection below `RUN_SITE_MINOR` reads it: no site, which its label says all the same (rule 504).
function withoutRunSite(frame: ServerFrame): ServerFrame {
  if (frame.type !== "run_update" || frame.site === undefined) {
    return frame;
  }
  const { site: _, ...rest } = frame;
  return rest;
}

// A run's frames as a connection below `BROWSER_VIEW_MINOR` reads them: a browser task as a task, and no hand-over or control (rule 345).
function withoutBrowserView(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "run_start":
      return frame.kind === "browser" ? { ...frame, kind: "task" } : frame;
    case "run_update": {
      const { handover: _, control: __, ...rest } = frame;
      return rest;
    }
    default:
      return frame;
  }
}

type Weighted = { readonly [Key in (typeof FACT_WEIGHT_KEYS)[number]]?: unknown };
function stripCitations<Note extends Weighted & { readonly sources?: unknown; readonly sensitive?: unknown; readonly key?: unknown; readonly value?: unknown }>(
  note: Note,
): Omit<Note, "sources" | "sensitive" | "key" | "value" | (typeof FACT_WEIGHT_KEYS)[number]> {
  const held = ["sources", "sensitive", "key", "value", ...FACT_WEIGHT_KEYS].some((key) => (note as Record<string, unknown>)[key] !== undefined);
  if (!held) {
    return note;
  }
  const rest: Record<string, unknown> = { ...note };
  for (const key of ["sources", "sensitive", "key", "value", ...FACT_WEIGHT_KEYS]) {
    delete rest[key];
  }
  return rest as Omit<Note, "sources" | "sensitive" | "key" | "value" | (typeof FACT_WEIGHT_KEYS)[number]>;
}

// A run's frames as a connection below `RUN_PROGRESS_MINOR` reads them: no progress, brief or kind (rule 282). `run_step` is a type it never gets.
function withoutRunProgress(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "run_start": {
      const { progress: _, brief: __, kind: ___, ...rest } = frame;
      return rest;
    }
    case "run_update": {
      const { progress: _, ...rest } = frame;
      return rest;
    }
    default:
      return frame;
  }
}

// A run's frames as a connection below `RUN_HELPERS_MINOR` reads them: none of what a helper is doing (rule 636), the rest as it always was.
function withoutRunHelpers(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "run_start": {
      const { parent: _, ...rest } = frame;
      return rest;
    }
    case "run_update": {
      const { question: _, sparks: __, ...rest } = frame;
      return rest;
    }
    case "run_step": {
      const { kind: _, site: __, ...rest } = frame;
      return rest;
    }
    case "run_end": {
      const { summary: _, sparks: __, ...rest } = frame;
      return rest;
    }
    case "run_detail": {
      const { thread: _, parent: __, helpers: ___, summary: ____, sparks: _____, ...rest } = frame;
      return { ...rest, steps: rest.steps.map(({ kind: _kind, site: _site, ...step }) => step) };
    }
    default:
      return frame;
  }
}

// A connection below `VOICE_MINOR` is told of a spoken message as of a plain person's message with its transcript, and of a profile without the
// custom words (rule 545). The voice frames are types it never gets.
function withoutVoice(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "message": {
      if (frame.from !== "person" || frame.voice === undefined) {
        return frame;
      }
      const { voice: _, ...rest } = frame;
      return rest;
    }
    case "profile": {
      if (frame.words === undefined) {
        return frame;
      }
      const { words: _, ...rest } = frame;
      return rest;
    }
    default:
      return frame;
  }
}

// Your Sylo's `profile` as a connection below `PERSON_NAME_MINOR` reads it: its name and character, and not what it calls the person (rule 237).
function withoutPersonName(frame: ServerFrame): ServerFrame {
  if (frame.type !== "profile" || frame.personName === undefined) {
    return frame;
  }
  const { personName: _, ...rest } = frame;
  return rest;
}

// Your Sylo's `profile` as a connection below `PERSONALITY_MINOR` reads it: without its personality (rule 617).
function withoutPersonality(frame: ServerFrame): ServerFrame {
  if (frame.type !== "profile" || (frame.personality === undefined && frame.personalityDefault === undefined)) {
    return frame;
  }
  const { personality: _, personalityDefault: __, ...rest } = frame;
  return rest;
}

// A frame as a connection below `NOTE_SUBJECTS_MINOR` reads it: no note in it says who or what it is about (rule 184).
function withoutSubjects(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "note": {
      if (frame.about === undefined && frame.was?.about === undefined) {
        return frame;
      }
      const { about: _, was, ...rest } = frame;
      if (was === undefined) {
        return rest;
      }
      const { about: __, ...words } = was;
      return { ...rest, was: words };
    }
    case "notes_page":
      return frame.notes.every((note) => note.about === undefined) ? frame : { ...frame, notes: frame.notes.map(({ about: _, ...note }) => note) };
    default:
      return frame;
  }
}

// A frame as a connection below `TURN_NAMES_MINOR` reads it (rule 177).
function withoutTurns(frame: ServerFrame): ServerFrame {
  switch (frame.type) {
    case "note": {
      const { turn: _, ...rest } = frame;
      return rest;
    }
    case "message": {
      if (frame.from === "person") {
        return frame;
      }
      const { turn: _, ...rest } = frame;
      return rest;
    }
    case "delta": {
      const { turn: _, runId: __, ...rest } = frame;
      return rest;
    }
    case "keeping": {
      const { store: _, ...rest } = frame;
      return rest;
    }
    default:
      return frame;
  }
}

/**
 * Whether a `keeping_set` holds what a connection of `minor` takes (rule 176): the store's marker on one of the minor that added it, and
 * none below, where the server knows no such member.
 */
export function keepingSetFits(frame: KeepingSetFrame, minor: number): boolean {
  return (frame.store !== undefined) === minor >= TURN_NAMES_MINOR;
}

/**
 * Whether an op holds what a connection of `minor` takes (rules 184, 297, 371 and 382): subjects only on one of the minor that added them, and the
 * sensitive mark, importance and fading only on one of the minor that added those. Below it the server knows no such member, and a client sends the op without it.
 */
export function noteOpFits(frame: NoteOrSourceOpFrame, minor: number): boolean {
  if (frame.type === "notes_import" && frame.task !== undefined && minor < IMPORT_TASK_MINOR) {
    return false;
  }
  if ((frame.type === "source_import" || frame.type === "source_delete" || frame.type === "source_resume") && minor < SOURCE_IMPORT_MINOR) {
    return false;
  }
  const aboutFits = !("about" in frame) || frame.about === undefined || minor >= NOTE_SUBJECTS_MINOR;
  const weighed = ["sensitive", "importance", "faded"].every((member) => (frame as Record<string, unknown>)[member] === undefined);
  return aboutFits && (weighed || minor >= SOURCES_MINOR);
}

/** Whether a `voice` holds what a connection of `minor` takes (rule 789): `draft` only on one of the minor that added it. */
export function voiceFits(frame: VoiceFrame, minor: number): boolean {
  return frame.draft === undefined || minor >= TRANSCRIBE_MINOR;
}

/**
 * Whether a `source_get` holds what a connection of `minor` takes (rule 462): `part` only on one of the minor that added bodies. Below it the server
 * knows no such member, and a client asks for the source without it.
 */
export function sourceGetFits(frame: SourceGetFrame, minor: number): boolean {
  return frame.part === undefined || minor >= SOURCE_IMPORT_MINOR;
}

/**
 * Whether a `profile` holds what a connection of `minor` takes (rule 237): what the person would like to be called, set or taken away, only
 * on one of the minor that added it. Below it the server knows no such member, and a client sends the profile without it.
 */
export function profileFits(frame: ProfileFrame, minor: number): boolean {
  return (
    (frame.personName === undefined || minor >= PERSON_NAME_MINOR) &&
    (frame.words === undefined || minor >= VOICE_MINOR) &&
    (frame.personality === undefined || minor >= PERSONALITY_MINOR)
  );
}

export type HelloFrame = z.infer<typeof helloFrameSchema>;
export type SendFrame = z.infer<typeof sendFrameSchema>;
export type SteerFrame = z.infer<typeof steerFrameSchema>;
export type StopFrame = z.infer<typeof stopFrameSchema>;
export type RunRetryFrame = z.infer<typeof runRetryFrameSchema>;
export type TypingFrame = z.infer<typeof typingFrameSchema>;
export type CardAnswerFrame = z.infer<typeof cardAnswerFrameSchema>;
export type SessionFrame = z.infer<typeof sessionFrameSchema>;
export type PingFrame = z.infer<typeof pingFrameSchema>;
export type ProfileFrame = z.infer<typeof profileFrameSchema>;
export type AppsSetFrame = z.infer<typeof appsSetFrameSchema>;
export type AppsFrame = z.infer<typeof appsFrameSchema>;
export type PrefsSetFrame = z.infer<typeof prefsSetFrameSchema>;
export type PrefsFrame = z.infer<typeof prefsFrameSchema>;
export type RemoteListFrame = z.infer<typeof remoteListFrameSchema>;
export type RemoteReadFrame = z.infer<typeof remoteReadFrameSchema>;
export type RemoteSendFrame = z.infer<typeof remoteSendFrameSchema>;
export type RemoteStartFrame = z.infer<typeof remoteStartFrameSchema>;
export type RemoteInterruptFrame = z.infer<typeof remoteInterruptFrameSchema>;
export type RemoteFileFrame = z.infer<typeof remoteFileFrameSchema>;
export type RemotePictureFrame = z.infer<typeof remotePictureFrameSchema>;
export type RemoteMoveFrame = z.infer<typeof remoteMoveFrameSchema>;
export type RemoteAttachStageFrame = z.infer<typeof remoteAttachStageFrameSchema>;
export type RemoteFolderOpenFrame = z.infer<typeof remoteFolderOpenFrameSchema>;
export type RemoteFolderFrame = z.infer<typeof remoteFolderFrameSchema>;
export type RemoteFileFindFrame = z.infer<typeof remoteFileFindFrameSchema>;
export type RemoteFileFoundFrame = z.infer<typeof remoteFileFoundFrameSchema>;
export type RemoteSessionsFrame = z.infer<typeof remoteSessionsFrameSchema>;
export type RemoteAway = z.infer<typeof remoteAwaySchema>;
export type RemoteLinesFrame = z.infer<typeof remoteLinesFrameSchema>;
export type RemoteResultFrame = z.infer<typeof remoteResultFrameSchema>;
export type RemoteFoldersFrame = z.infer<typeof remoteFoldersFrameSchema>;
export type RemoteFolder = z.infer<typeof remoteFolderSchema>;
export type RemoteFolderListFrame = z.infer<typeof remoteFolderListFrameSchema>;
export type RemoteMovedFrame = z.infer<typeof remoteMovedFrameSchema>;
export type RemoteMarkFrame = z.infer<typeof remoteMarkFrameSchema>;
export type RemoteGrantSetFrame = z.infer<typeof remoteGrantSetFrameSchema>;
export type HostRemoteGrantFrame = z.infer<typeof hostRemoteGrantFrameSchema>;
export type RemoteGrantInfo = z.infer<typeof remoteGrantInfoSchema>;
export type RemoteReadiness = z.infer<typeof remoteReadinessSchema>;
export type RemoteMarksFrame = z.infer<typeof remoteMarksFrameSchema>;
export type { BuiltinSkillItem, BuiltinSkillSetFrame, BuiltinSkillsFrame } from "./builtin-skills.ts";
export type {
  CameItem,
  ContactsFrame,
  ContactsGetFrame,
  ContactsPageFrame,
  ContactsResultFrame,
  ContactsSetFrame,
  PeerItemFrame,
  PeerItemsFrame,
  PeerItemsGetFrame,
  PeerResultFrame,
  PeerSendFrame,
} from "./contacts.ts";
export type { CustomConnectFrame, CustomConsentFrame, CustomProbeFailure, CustomProbeFrame, CustomProposedFrame } from "./custom-connectors.ts";
export type { GhostCloseFrame, GhostCode, GhostLine, GhostLostFrame, GhostReplyFrame, GhostSendFrame, GhostSyncFrame } from "./ghost.ts";
export type { HubBlobFrame, HubDataFrame, HubGetFrame, HubStateFrame } from "./hub-live.ts";
export type { LookBrief, LookRecipe, LookRecipeAskFrame, LookRecipeCode, LookRecipeResultFrame } from "./look-recipe.ts";
export type {
  AppActivityFrame,
  AppActivityListFrame,
  AppCallFrame,
  AppGrantFrame,
  AppGrantsFrame,
  AppResultFrame,
  AppRoutineFrame,
  AppRoutinesFrame,
  AppSecretClearFrame,
  AppSecretSetFrame,
  AppSecretsFrame,
  BundleDataFrame,
  BundleGetFrame,
  BundleRemoveFrame,
  BundlesFrame,
} from "./pod-bundles.ts";
export type { PodLoginCopyFrame, PodLoginDropFrame, PodLoginGetFrame, PodLoginPutFrame, PodLoginsFrame } from "./pod-logins.ts";
export type {
  RequestActFrame,
  RequestAnswerFrame,
  RequestCardFrame,
  RequestEvidenceFrame,
  RequestEvidenceGetFrame,
  RequestGoneFrame,
  RequestResultFrame,
  RequestsEndFrame,
  RequestsGetFrame,
} from "./requests.ts";
export type RemoteFilePartFrame = z.infer<typeof remoteFilePartFrameSchema>;
export type RemoteModelsFrame = z.infer<typeof remoteModelsFrameSchema>;
export type RemoteModelListFrame = z.infer<typeof remoteModelListFrameSchema>;
export type RemoteSetupFrame = z.infer<typeof remoteSetupFrameSchema>;
export type RemotePeerAllowFrame = z.infer<typeof remotePeerAllowFrameSchema>;
export type RemoteSetupResultFrame = z.infer<typeof remoteSetupResultFrameSchema>;
export type HostCodeFrame = z.infer<typeof hostCodeFrameSchema>;
export type HostUnitFrame = z.infer<typeof hostUnitFrameSchema>;
export type { HostUnitOutcome } from "./host-units.ts";
export type HostUnitResultFrame = z.infer<typeof hostUnitResultFrameSchema>;
export type HostJournalFrame = z.infer<typeof hostJournalFrameSchema>;
export type EraseThreadFrame = z.infer<typeof eraseThreadFrameSchema>;
export type DeleteMessageFrame = z.infer<typeof deleteMessageFrameSchema>;
export type ReactionFrame = z.infer<typeof reactionFrameSchema>;
export type WelcomeFrame = z.infer<typeof welcomeFrameSchema>;
export type AckFrame = z.infer<typeof ackFrameSchema>;
export type MessageFrame = z.infer<typeof messageFrameSchema>;
export type DeltaFrame = z.infer<typeof deltaFrameSchema>;
export type StepFrame = z.infer<typeof stepFrameSchema>;
export type PresenceFrame = z.infer<typeof presenceFrameSchema>;
export type RunStartFrame = z.infer<typeof runStartFrameSchema>;
export type RunUpdateFrame = z.infer<typeof runUpdateFrameSchema>;
export type RunStepFrame = z.infer<typeof runStepFrameSchema>;
export type RunEndFrame = z.infer<typeof runEndFrameSchema>;
/** A choice card. An approval card is `ApprovalCardFrame`; a `card` on the wire is either. */
export type CardFrame = z.infer<typeof cardFrameSchema>;
export type ApprovalCardFrame = z.infer<typeof approvalCardFrameSchema>;
export type RoutineCardFrame = z.infer<typeof routineCardFrameSchema>;
/** When a routine runs: its zone, times of day and weekdays (the key release spec, rule 8). */
export type Schedule = z.infer<typeof scheduleSchema>;
export type RekeyFrame = z.infer<typeof rekeyFrameSchema>;
export type ErrorFrame = z.infer<typeof errorFrameSchema>;
export type PongFrame = z.infer<typeof pongFrameSchema>;
export type SyloProfileFrame = z.infer<typeof syloProfileFrameSchema>;
export type ThreadErasedFrame = z.infer<typeof threadErasedFrameSchema>;
export type MessageDeletedFrame = z.infer<typeof messageDeletedFrameSchema>;
export type HistoryFrame = z.infer<typeof historyFrameSchema>;
export type KeptReactionFrame = z.infer<typeof keptReactionFrameSchema>;
/** Your Sylo's own reaction on one of the person's messages, as the server sends it (rule 122). */
export type SyloReactionFrame = KeptReactionFrame & { readonly from: "sylo" };
export type PauseHostFrame = z.infer<typeof pauseHostFrameSchema>;
export type ForgetHostFrame = z.infer<typeof forgetHostFrameSchema>;
export type ThreadSetFrame = z.infer<typeof threadSetFrameSchema>;
export type ThreadFrame = z.infer<typeof threadFrameSchema>;
export type ChatEntry = z.infer<typeof chatEntrySchema>;
export type ChatFrame = z.infer<typeof chatFrameSchema>;
export type ChatsGetFrame = z.infer<typeof chatsGetFrameSchema>;
export type ChatsPageFrame = z.infer<typeof chatsPageFrameSchema>;
export type HostsFrame = z.infer<typeof hostsFrameSchema>;
export type ListedHost = HostsFrame["hosts"][number];
export type HostHelloFrame = z.infer<typeof hostHelloFrameSchema>;
export type HostStatusFrame = z.infer<typeof hostStatusFrameSchema>;
export type HostEventFrame = z.infer<typeof hostEventFrameSchema>;
export type HostResultFrame = z.infer<typeof hostResultFrameSchema>;
export type HostLeaveFrame = z.infer<typeof hostLeaveFrameSchema>;
export type HostCallFrame = z.infer<typeof hostCallFrameSchema>;
export type HostCancelFrame = z.infer<typeof hostCancelFrameSchema>;
export type HostPauseFrame = z.infer<typeof hostPauseFrameSchema>;
export type ApproveFrame = z.infer<typeof approveFrameSchema>;
export type DeclineFrame = z.infer<typeof declineFrameSchema>;
export type ReviseFrame = z.infer<typeof reviseFrameSchema>;
export type ReviseResultFrame = z.infer<typeof reviseResultFrameSchema>;
export type IntentDeclineFrame = z.infer<typeof intentDeclineFrameSchema>;
export type ConnectAccountFrame = z.infer<typeof connectAccountFrameSchema>;
export type ConnectCancelFrame = z.infer<typeof connectCancelFrameSchema>;
export type DisconnectAccountFrame = z.infer<typeof disconnectAccountFrameSchema>;
export type ApprovalRefusedFrame = z.infer<typeof approvalRefusedFrameSchema>;
export type IntentRequestFrame = z.infer<typeof intentRequestFrameSchema>;
export type AccountConsentFrame = z.infer<typeof accountConsentFrameSchema>;
export type AccountResultFrame = z.infer<typeof accountResultFrameSchema>;
export type ConnectorsFrame = z.infer<typeof connectorsFrameSchema>;
export type ConnectionsHeldFrame = z.infer<typeof connectionsHeldFrameSchema>;
export type HeldConnection = z.infer<typeof heldConnectionSchema>;
export type ListedConnector = z.infer<typeof listedConnectorSchema>;
export type CatalogueOffer = z.infer<typeof catalogueOfferSchema>;
export type RoutineIntentFrame = z.infer<typeof routineIntentFrameSchema>;
export type RoutinePauseFrame = z.infer<typeof routinePauseFrameSchema>;
export type TaskIntentFrame = z.infer<typeof taskIntentFrameSchema>;
export type TaskKeyFrame = z.infer<typeof taskKeyFrameSchema>;
export type RoutineRunFrame = z.infer<typeof routineRunFrameSchema>;
export type WatchSetFrame = z.infer<typeof watchSetFrameSchema>;
export type WatchResultFrame = z.infer<typeof watchResultFrameSchema>;
export type PagesRebuildFrame = z.infer<typeof pagesRebuildFrameSchema>;
export type DreamAnswerFrame = z.infer<typeof dreamAnswerFrameSchema>;
export type DreamAnswerResultFrame = z.infer<typeof dreamAnswerResultFrameSchema>;
export type PagesRebuildResultFrame = z.infer<typeof pagesRebuildResultFrameSchema>;
export type WatchRefusal = (typeof watchRefusals)[number];
export type RoutineRunResultFrame = z.infer<typeof routineRunResultFrameSchema>;
export type RoutineRunEndFrame = z.infer<typeof routineRunEndFrameSchema>;
export type RoutineSetFrame = z.infer<typeof routineSetFrameSchema>;
export type LanguageSetFrame = z.infer<typeof languageSetFrameSchema>;
export type PlaceSetFrame = z.infer<typeof placeSetFrameSchema>;
export type RoutineSetResultFrame = z.infer<typeof routineSetResultFrameSchema>;
export type RoutineRefusedFrame = z.infer<typeof routineRefusedFrameSchema>;
export type RoutinesFrame = z.infer<typeof routinesFrameSchema>;
export type ListedRoutine = RoutinesFrame["routines"][number];
export type NotesListFrame = z.infer<typeof notesListFrameSchema>;
export type NoteAddFrame = z.infer<typeof noteAddFrameSchema>;
export type NoteEditFrame = z.infer<typeof noteEditFrameSchema>;
export type NotesRemoveFrame = z.infer<typeof notesRemoveFrameSchema>;
export type NoteRestoreFrame = z.infer<typeof noteRestoreFrameSchema>;
export type NotesImportFrame = z.infer<typeof notesImportFrameSchema>;
export type NotesLabelFrame = z.infer<typeof notesLabelFrameSchema>;
/** A change to the notes that a device asks for (rule 143). */
export type NoteOpFrame = NoteAddFrame | NoteEditFrame | NotesRemoveFrame | NoteRestoreFrame | NotesImportFrame | NotesLabelFrame;
/**
 * Every op a device keeps and sends again until an answer comes (rule 148): forgetting a source is one too (rule 367), and so are bringing in a part of a
 * paste (answered by a `source_import_result`, rule 450) and deleting an import's words (rule 463).
 */
export type NoteOrSourceOpFrame = NoteOpFrame | SourceForgetFrame | SourceImportFrame | SourceDeleteFrame | SourceResumeFrame;
/** A note as the server lists it (rule 137). */
export type ListedNote = z.infer<typeof listedNoteSchema>;
export type NotesFrame = z.infer<typeof notesFrameSchema>;
export type NotesPageFrame = z.infer<typeof notesPageFrameSchema>;
export type NoteFrame = z.infer<typeof noteFrameSchema>;
export type NoteResultFrame = z.infer<typeof noteResultFrameSchema>;
export type KeepingSetFrame = z.infer<typeof keepingSetFrameSchema>;
export type KeepingFrame = z.infer<typeof keepingFrameSchema>;
export type KeepingResultFrame = z.infer<typeof keepingResultFrameSchema>;
export type AutonomyLevel = (typeof autonomyLevels)[number];
export type AutonomyActs = (typeof autonomyActs)[number];
export type AutonomySetFrame = z.infer<typeof autonomySetFrameSchema>;
export type AutonomyFrame = z.infer<typeof autonomyFrameSchema>;
export type AutonomyResultFrame = z.infer<typeof autonomyResultFrameSchema>;
export type ConfirmAnswerFrame = z.infer<typeof confirmAnswerFrameSchema>;
export type ConfirmCardFrame = z.infer<typeof confirmCardFrameSchema>;
export type StickersSeenFrame = z.infer<typeof stickersSeenFrameSchema>;
export type StickerClaimFrame = z.infer<typeof stickerClaimFrameSchema>;
export type StickersFrame = z.infer<typeof stickersFrameSchema>;
export type EarnedStickerLine = StickersFrame["earned"][number];
export type StickerResultFrame = z.infer<typeof stickerResultFrameSchema>;
export type StickerCode = (typeof stickerCodes)[number];
export type TodoOpFrame = z.infer<typeof todoOpFrameSchema>;
export type TodosFrame = z.infer<typeof todosFrameSchema>;
export type TodoItem = TodosFrame["items"][number];
export type TodoResultFrame = z.infer<typeof todoResultFrameSchema>;
export type TodoCode = (typeof todoCodes)[number];
export type ArtifactsListFrame = z.infer<typeof artifactsListFrameSchema>;
export type ArtifactGetFrame = z.infer<typeof artifactGetFrameSchema>;
export type ArtifactDeleteFrame = z.infer<typeof artifactDeleteFrameSchema>;
export type ArtifactKeepFrame = z.infer<typeof artifactKeepFrameSchema>;
export type ArtifactFrame = z.infer<typeof artifactFrameSchema>;
export type ArtifactGoneFrame = z.infer<typeof artifactGoneFrameSchema>;
export type ArtifactsPageFrame = z.infer<typeof artifactsPageFrameSchema>;
export type ArtifactBodyFrame = z.infer<typeof artifactBodyFrameSchema>;
export type ArtifactResultFrame = z.infer<typeof artifactResultFrameSchema>;
export type JournalListFrame = z.infer<typeof journalListFrameSchema>;
export type JournalDayFrame = z.infer<typeof journalDayFrameSchema>;
export type RunDetailGetFrame = z.infer<typeof runDetailGetFrameSchema>;
export type JournalFrame = z.infer<typeof journalFrameSchema>;
export type JournalEntryFrame = z.infer<typeof journalEntryFrameSchema>;
export type JournalSummaryFrame = z.infer<typeof journalSummaryFrameSchema>;
export type JournalPageFrame = z.infer<typeof journalPageFrameSchema>;
export type JournalResultFrame = z.infer<typeof journalResultFrameSchema>;
export type { JournalChangedFrame, JournalItemsFrame, JournalItemsGetFrame, JournalPeriodFrame, JournalPeriodGetFrame } from "./journal-items.ts";
export type JournalCode = (typeof journalCodes)[number];
export type RunDetailFrame = z.infer<typeof runDetailFrameSchema>;
export type BrowserTasksGetFrame = z.infer<typeof browserTasksGetFrameSchema>;
export type BrowserTasksFrame = z.infer<typeof browserTasksFrameSchema>;
export type ActivityListFrame = z.infer<typeof activityListFrameSchema>;
export type ActivityPageFrame = z.infer<typeof activityPageFrameSchema>;
export type AuditEventFrame = z.infer<typeof auditEventFrameSchema>;
export type BrowserTask = z.infer<typeof browserTaskSchema>;
export type CompanionFrame = z.infer<typeof companionFrameSchema>;
export type CompanionRefusedFrame = z.infer<typeof companionRefusedFrameSchema>;
export type CompanionEndFrame = z.infer<typeof companionEndFrameSchema>;
export type CompanionEndReason = (typeof companionEndReasons)[number];
export type DevicesFrame = z.infer<typeof devicesFrameSchema>;
/** A full device as `devices` lists it (rule 256). */
export type ListedDevice = DevicesFrame["devices"][number];
/** A web login as `devices` lists it (rule 256). */
export type ListedLogin = DevicesFrame["logins"][number];
export type DeviceRemovedFrame = z.infer<typeof deviceRemovedFrameSchema>;
export type ViewOpenFrame = z.infer<typeof viewOpenFrameSchema>;
export type ViewControlFrame = z.infer<typeof viewControlFrameSchema>;
export type ViewCloseFrame = z.infer<typeof viewCloseFrameSchema>;
export type ViewOfferFrame = z.infer<typeof viewOfferFrameSchema>;
export type ViewRefusedFrame = z.infer<typeof viewRefusedFrameSchema>;
export type ViewRefusedReason = (typeof viewRefusedReasons)[number];
export type ViewEndFrame = z.infer<typeof viewEndFrameSchema>;
export type ViewEndReason = (typeof viewEndReasons)[number];
export type SigninFrame = z.infer<typeof signinFrameSchema>;
export type SigninAnswerFrame = z.infer<typeof signinAnswerFrameSchema>;
export type SigninDeclineFrame = z.infer<typeof signinDeclineFrameSchema>;
export type SigninMailFrame = z.infer<typeof signinMailFrameSchema>;
export type SigninClearFrame = z.infer<typeof signinClearFrameSchema>;
export type SigninHoldFrame = z.infer<typeof signinHoldFrameSchema>;
export type SigninHold = z.infer<typeof signinHoldSchema>;
/** A device's word on an open request: answering by itself, or the person has to and the one word why. */
export type SigninHoldWord = { readonly state: "answering" } | { readonly state: "needs_you"; readonly why: ByItselfWhy };
export type VaultProofFrame = z.infer<typeof vaultProofFrameSchema>;
export type VaultUnlockFrame = z.infer<typeof vaultUnlockFrameSchema>;
export type VaultLockFrame = z.infer<typeof vaultLockFrameSchema>;
export type VaultStateFrame = z.infer<typeof vaultStateFrameSchema>;
export type VaultRefusedFrame = z.infer<typeof vaultRefusedFrameSchema>;
export type SigninMailServerFrame = z.infer<typeof signinMailServerFrameSchema>;
export type SigninMailState = (typeof signinMailStates)[number];
export type PayFrame = z.infer<typeof payFrameSchema>;
export type PayRequestFrame = z.infer<typeof payRequestFrameSchema>;
export type PayRefusedFrame = z.infer<typeof payRefusedFrameSchema>;
export type PayStopFrame = z.infer<typeof payStopFrameSchema>;
export type PayWaitingFrame = z.infer<typeof payWaitingFrameSchema>;
export type PayApproveFrame = z.infer<typeof payApproveFrameSchema>;
export type PayDeclineFrame = z.infer<typeof payDeclineFrameSchema>;
export type PayAnswerFrame = z.infer<typeof payAnswerFrameSchema>;
export type PayFailedFrame = z.infer<typeof payFailedFrameSchema>;
export type PayStopSetFrame = z.infer<typeof payStopSetFrameSchema>;
export type PayState = (typeof payStates)[number];
export type SigninState = (typeof signinStates)[number];
export type SigninField = (typeof signinFields)[number];
/** The flags a confirm card carries: written as a host call's arguments are (rule 228). */
export type ConfirmFlags = z.infer<typeof callArgs>;
export type NoteAuthor = (typeof noteAuthors)[number];
/** Who or what a note is about, as a frame carries it (rule 179). */
export type NoteSubject = z.infer<typeof noteSubject>;
export type NoteCause = (typeof noteCauses)[number];
export type DiagnosticsListFrame = z.infer<typeof diagnosticsListFrameSchema>;
export type MessagesAroundFrame = z.infer<typeof messagesAroundFrameSchema>;
export type MessagesPageFrame = z.infer<typeof messagesPageFrameSchema>;
export type MessagesSearchFrame = z.infer<typeof messagesSearchFrameSchema>;
export type SearchPageFrame = z.infer<typeof searchPageFrameSchema>;
export type VoiceFrame = z.infer<typeof voiceFrameSchema>;
export type VoiceGetFrame = z.infer<typeof voiceGetFrameSchema>;
export type VoiceResultFrame = z.infer<typeof voiceResultFrameSchema>;
export type VoiceTextFrame = z.infer<typeof voiceTextFrameSchema>;
export type VoiceAudioFrame = z.infer<typeof voiceAudioFrameSchema>;
export type SparksGetFrame = z.infer<typeof sparksGetFrameSchema>;
export type SparksFrame = z.infer<typeof sparksFrameSchema>;
export type PicturePutFrame = z.infer<typeof picturePutFrameSchema>;
export type PictureRemoveFrame = z.infer<typeof pictureRemoveFrameSchema>;
export type PictureGetFrame = z.infer<typeof pictureGetFrameSchema>;
export type PictureFrame = z.infer<typeof pictureFrameSchema>;
export type PicturesFrame = z.infer<typeof picturesFrameSchema>;
export type PagesListFrame = z.infer<typeof pagesListFrameSchema>;
export type PageGetFrame = z.infer<typeof pageGetFrameSchema>;
export type PageEditFrame = z.infer<typeof pageEditFrameSchema>;
export type PageRemoveFrame = z.infer<typeof pageRemoveFrameSchema>;
/** A change to the person's pages that a device asks for (rule 191). */
export type PageImportanceFrame = z.infer<typeof pageImportanceFrameSchema>;
export type PageOpFrame = PageEditFrame | PageRemoveFrame;
/** Every op on a page a device keeps and sends again until a `page_result` answers it: the person setting its importance is one too (rule 386). */
export type PageKeptOpFrame = PageOpFrame | PageImportanceFrame;
export type PagesFrame = z.infer<typeof pagesFrameSchema>;
export type PagesPageFrame = z.infer<typeof pagesPageFrameSchema>;
/** A page as a list carries it (rule 188). */
export type ListedPage = z.infer<typeof listedPageSchema>;
export type PageFrame = z.infer<typeof pageFrameSchema>;
export type PageArticleFrame = z.infer<typeof pageArticleFrameSchema>;
export type PageResultFrame = z.infer<typeof pageResultFrameSchema>;
export type PageReceiptFrame = z.infer<typeof pageReceiptFrameSchema>;
export type ReceiptFrame = z.infer<typeof receiptFrameSchema>;
export type SourcesListFrame = z.infer<typeof sourcesListFrameSchema>;
export type SourceGetFrame = z.infer<typeof sourceGetFrameSchema>;
export type SourceForgetFrame = z.infer<typeof sourceForgetFrameSchema>;
export type SourceImportFrame = z.infer<typeof sourceImportFrameSchema>;
export type SourceDeleteFrame = z.infer<typeof sourceDeleteFrameSchema>;
export type SourceResumeFrame = z.infer<typeof sourceResumeFrameSchema>;
export type HistoryProgress = z.infer<typeof historyProgressSchema>;
export type SourceImportResultFrame = z.infer<typeof sourceImportResultFrameSchema>;
export type ImportBody = z.infer<typeof importBodySchema>;
export type Extraction = z.infer<typeof extractionSchema>;
export type SourcesFrame = z.infer<typeof sourcesFrameSchema>;
export type SourcesPageFrame = z.infer<typeof sourcesPageFrameSchema>;
export type SourceFrame = z.infer<typeof sourceFrameSchema>;
export type SourceViewFrame = z.infer<typeof sourceViewFrameSchema>;
/** A source as a list and a `source` frame carry it (rule 359). */
export type ListedSource = z.infer<typeof listedSourceSchema>;
/** A citation: the source a fact rests on, and the words it is grounded on (rule 361). */
export type SourceRef = z.infer<typeof sourceRef>;
export type DiagnosticsFrame = z.infer<typeof diagnosticsFrameSchema>;
export type GreetFrame = z.infer<typeof greetFrameSchema>;
export type GreetingResultFrame = z.infer<typeof greetingResultFrameSchema>;
export type GreetingCode = (typeof greetingCodes)[number];
export type OnboardingAnswerFrame = z.infer<typeof onboardingAnswerFrameSchema>;
export type OnboardingFrame = z.infer<typeof onboardingFrameSchema>;
export type OnboardingResultFrame = z.infer<typeof onboardingResultFrameSchema>;
export type OnboardingStep = (typeof onboardingSteps)[number];
export type FeedListFrame = z.infer<typeof feedListFrameSchema>;
export type FeedRefreshFrame = z.infer<typeof feedRefreshFrameSchema>;
export type FeedBriefSetFrame = z.infer<typeof feedBriefSetFrameSchema>;
export type FeedDeleteFrame = z.infer<typeof feedDeleteFrameSchema>;
export type FeedRestoreFrame = z.infer<typeof feedRestoreFrameSchema>;
export type FeedMoveFrame = z.infer<typeof feedMoveFrameSchema>;
export type FeedRateFrame = z.infer<typeof feedRateFrameSchema>;
export type FeedMediaGetFrame = z.infer<typeof feedMediaGetFrameSchema>;
export type FeedMediaFrame = z.infer<typeof feedMediaFrameSchema>;
export type AttachPutFrame = z.infer<typeof attachPutFrameSchema>;
export type AttachGetFrame = z.infer<typeof attachGetFrameSchema>;
export type AttachResultFrame = z.infer<typeof attachResultFrameSchema>;
export type AttachBodyFrame = z.infer<typeof attachBodyFrameSchema>;
export type FeedFrame = z.infer<typeof feedFrameSchema>;
export type FeedBriefFrame = z.infer<typeof feedBriefFrameSchema>;
export type FeedPageFrame = z.infer<typeof feedPageFrameSchema>;
export type FeedPostFrame = z.infer<typeof feedPostFrameSchema>;
export type FeedResultFrame = z.infer<typeof feedResultFrameSchema>;
export type IdeasListFrame = z.infer<typeof ideasListFrameSchema>;
export type IdeaStateFrame = z.infer<typeof ideaStateFrameSchema>;
export type IdeaRateFrame = z.infer<typeof ideaRateFrameSchema>;
export type IdeasFrame = z.infer<typeof ideasFrameSchema>;
export type IdeaResultFrame = z.infer<typeof ideaResultFrameSchema>;
export type FeedCode = (typeof feedCodes)[number];
export type FeedWhy = (typeof feedWhys)[number];
export type OnboardingEmailState = (typeof onboardingEmailStates)[number];
export type OnboardingImportState = (typeof onboardingImportStates)[number];
export type OnboardingPlaceState = (typeof onboardingPlaceStates)[number];
/** One entry of your Sylo's record (rule 166). */
export type DiagnosticsEntry = DiagnosticsFrame["entries"][number];
/** What an entry's field holds: an integer, a flag or a code (rule 170). */
export type DiagnosticsFieldValue = DiagnosticsEntry["fields"][string];
export type DiagnosticsKeys = (typeof diagnosticsKeys)[number];
export type Role = (typeof roles)[number];

export type ClientFrame = z.infer<typeof clientFrameSchema>;
export type ServerFrame = z.infer<typeof serverFrameSchema>;
/** A frame a host sends the server. */
export type HostFrame = z.infer<typeof hostFrameSchema>;
/** A frame the server sends a host. */
export type ToHostFrame = z.infer<typeof toHostFrameSchema>;
export type ClientFrameType = ClientFrame["type"];
export type ServerFrameType = ServerFrame["type"];
export type HostFrameType = HostFrame["type"];
export type ToHostFrameType = ToHostFrame["type"];
