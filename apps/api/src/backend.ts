import { FEEDBACK_PER_DAY } from "@sylo/protocol/api/routes";
import type pg from "pg";
import { createApp, createListener, type NodeListener } from "./app.ts";
import { sweepAppleNotifications } from "./apple-notifications.ts";
import { listedAddresses } from "./auth/allowlist.ts";
import type { EmailSender } from "./auth/email.ts";
import { sweepCodes } from "./auth/email-codes.ts";
import type { PhoneVerifier } from "./auth/firebase.ts";
import type { CodeDelivery } from "./auth/printed-codes.ts";
import { sweepSessions } from "./auth/sessions.ts";
import { SessionTokens } from "./auth/tokens.ts";
import type { BlobStore } from "./blob-store.ts";
import type { Config } from "./config.ts";
import type { Core, KeyCaller } from "./core.ts";
import { extensionOrigins, withCors } from "./cors.ts";
import { deleteInBatches } from "./db/sweep.ts";
import { type EdgeClose, edgeClose } from "./edge-close.ts";
import { edgeWipe } from "./edge-purge.ts";
import type { Alert, Edition, HourlyJob } from "./edition.ts";
import { errFields } from "./errors.ts";
import type { HealthProblem } from "./health.ts";
import type { Logger } from "./log.ts";
import { sendNotices, sendNudges } from "./mail/outbox.ts";
import { sweepNonces } from "./nonces.ts";
import type { PushSenders } from "./push/notifications.ts";
import { sweepStripeEvents } from "./stripe-events.ts";
import { getArkWrap, putArkWrap } from "./v1/ark-wraps.ts";
import { postBackRecords, putBackBlob } from "./v1/back.ts";
import { deleteBlob, getBlob, listPackages, listScopes, putBlob, rewrapBlob } from "./v1/blobs.ts";
import { deleteBlock, listBlocks, putBlock } from "./v1/blocks.ts";
import { getBundle, postBundleHead } from "./v1/bundle.ts";
import { postCancel } from "./v1/cancels.ts";
import { ChainCache } from "./v1/chains.ts";
import { listContactCards, putContactCards } from "./v1/contact-cards.ts";
import { listContactPhotos, putContactPhotos } from "./v1/contact-photos.ts";
import { deleteContact, listContacts } from "./v1/contacts.ts";
import { deleteDeletion, type EdgeWipe, getDeletion, getPurged, type PurgePass, postDeletion, purgeDue } from "./v1/deletion.ts";
import { deleteDeposit, getDeposit, putDeposit, sweepDeposits } from "./v1/deposits.ts";
import { deleteDevice, getDevices, putDevice, sweepLogins } from "./v1/devices.ts";
import { getEvidence } from "./v1/evidence.ts";
import { type NoticeSender, postFeedback, sweepFeedback } from "./v1/feedback.ts";
import { getFeedback, listFeedback, postFeedbackAnswer, postFeedbackHandled } from "./v1/feedback-review.ts";
import { groupCloses } from "./v1/group-close.ts";
import { postIntent, sweepIntents } from "./v1/intents.ts";
import { deleteInvite, listInvites, listRedemptions, postInvite, postInvitePeek, postInviteUndo, postRedemption, sweepInvites } from "./v1/invites.ts";
import { getJoinNotice, type JoinNoticeLimits, postJoinNotice, sweepJoinNotices } from "./v1/join-notice.ts";
import { pairingHandlers, sweepPairingIds, sweepPairings } from "./v1/pairings.ts";
import { getPeopleSelf, getPerson, listCards, putCard, putLine, sweepPersonRecords } from "./v1/person-record.ts";
import { sweepPersonReports } from "./v1/person-reports.ts";
import { checkRequest, handleV1, type Outcome, type RawRequest } from "./v1/pipeline.ts";
import { getPlan } from "./v1/plan.ts";
import { deletePushToken, postNotify, putPushToken } from "./v1/push.ts";
import { getChanges, getEpochs, getRecord, listRecords, postChangeset } from "./v1/records.ts";
import { listReports, postLift, postReview, sweepReviewRecords } from "./v1/review.ts";
import { getScopeWraps, putScopeWrap } from "./v1/scope-wraps.ts";
import { slackHandlers, sweepSlackStates } from "./v1/slack-install.ts";
import { slackLinkDeviceHandlers, slackLinkEdgeHandlers, sweepSlackLinkStates } from "./v1/slack-link.ts";
import { deleteAiConsent, getStanding, putAiConsent, putTerms, sweepWarnings } from "./v1/standing.ts";
import { putTalkCard } from "./v1/talk-cards.ts";
import { deleteTalkWraps, getTalkWraps, putTalkWrap } from "./v1/talk-wraps.ts";
import { getUnlockLog, postRelease, postUnlockLog } from "./v1/unlock-log.ts";
import { getUsage, putStorageRoom, storageBoundOf } from "./v1/usage.ts";

export interface BackendDeps<Settings extends object = object> {
  readonly config: Pick<
    Config,
    | "deployment"
    | "environment"
    | "standalone"
    | "sessionTokens"
    | "serviceKeys"
    | "keyreleaseServiceKeys"
    | "reviewServiceKeys"
    | "slackServiceKeys"
    | "multiplayerTerms"
    | "peopleTestPairs"
    | "keyreleaseKeySet"
    | "devSignInKeys"
    | "origin"
    | "appOrigins"
    | "apnsApps"
    | "deletionWaitMs"
    | "edgeOrigin"
    | "reviewLogin"
    | "clientAddressHeader"
  >;
  /** The edition's own settings, read with the core's variables at start (`Edition.variables`): what its routes and its customer end are made with. */
  readonly settings: Settings;
  readonly pool: pg.Pool;
  readonly core: Core;
  /** Sends a deletion's emails (rule 126), the queued notices and the reminders; undefined sends none. */
  readonly email: EmailSender | undefined;
  /** Gives sign-in codes: the sender, or a standalone server's printer (`codeDelivery`); undefined turns email sign-in off. */
  readonly codes: CodeDelivery | undefined;
  /** Checks Firebase ID tokens for phone verification; undefined leaves it unavailable. */
  readonly phone: PhoneVerifier | undefined;
  /** Where blobs' bytes live; undefined leaves the blob routes unserved, answered 503. */
  readonly blobs: BlobStore | undefined;
  /** The push services' senders this environment has credentials for; none, and `post_notify` sends nothing (rule 108). */
  readonly push?: PushSenders;
  /** How the team hears of each report (rule 116), and, for a test that sends many, how many a user may send a day. */
  readonly feedback?: { readonly notice?: NoticeSender | undefined; readonly perDay?: number };
  /** How the edge wipes a purged account's objects (rule 122): a call to `config.edgeOrigin` unless given, and none without one. */
  readonly wipe?: EdgeWipe;
  /** How the edge closes a group a reviewer closed (rule 242): a call to `config.edgeOrigin` unless given, and none without one. */
  readonly close?: EdgeClose;
  /**
   * The edition's parts requests meet: the gates sign-in codes and the pairing routes pass, made here for this backend alone, the note of a day's use,
   * its own routes, its way to end a purged account's customer, and its way to stop a deleting account's renewal.
   */
  readonly edition: Pick<Edition<Settings>, "codeSends" | "pairing" | "noteActive" | "routes" | "endCustomer" | "endRenewal">;
  /** The `put_line` requests an account makes in an hour (rule 209): the spec's 60 unless given, for a test that reaches the limit. */
  readonly lineAttemptsPerHour?: number;
  /** The `get_person` requests an account makes in an hour (rule 204): the spec's 600 unless given, for a test that reaches the limit. */
  readonly personReadsPerHour?: number;
  /** The reads of its own record a web device makes in an hour (rule 204): the spec's 1200 unless given, for a test that reaches the limit. */
  readonly personWebReadsPerHour?: number;
  /** The join notice's limits (rule 155): the spec's unless given, for a test that asks many. */
  readonly joinNoticeLimits?: JoinNoticeLimits;
  /** The transport the edition's own calls go out on (Stripe's, in the commercial edition): the global `fetch` unless a test gives a fake that keeps them. */
  readonly editionFetch?: typeof fetch;
  readonly health: () => Promise<HealthProblem | undefined>;
  readonly now: () => number;
  readonly log: Logger;
  readonly report: (error: unknown) => void;
  /** Tells a maintainer of something they act on by hand, through the same error tracker (`Alert`). */
  readonly alert: Alert;
}

export interface Backend {
  /** The whole backend as one request listener: the health check, sign-in, and the backend API spec's routes. */
  readonly listener: NodeListener;
  /** Rule 10 and the route's own checks for a request held in memory, as the listener runs them for one that came over HTTP. */
  readonly check: (request: RawRequest) => Promise<Outcome>;
  /**
   * One pass of the purge (rule 121): due deletions purged, purged accounts' objects wiped at the edge, and pending deletions' renewal stopped (rule
   * 177). The sweep runs it each minute.
   */
  readonly purge: () => Promise<PurgePass>;
  /** Sends the queued notices (rules 211 and 212); the sweep runs it each minute. Answers how many went. */
  readonly notices: () => Promise<number>;
  /** One pass of the asking to close groups (rule 242): each group a reviewer closed that the edge hasn't, whose next try is due. Answers how many ended. */
  readonly closes: () => Promise<number>;
  /** Sends the reminders that are due (rule 213); the sweep runs it each hour. Answers how many went. */
  readonly nudges: () => Promise<number>;
}

export function createBackend<Settings extends object>(deps: BackendDeps<Settings>): Backend {
  const { config, pool, core, now, log, report } = deps;
  if (core.environment !== config.environment) {
    throw new Error("the crypto core was made for another environment than the one the backend checks under");
  }
  const tokens = new SessionTokens(config.sessionTokens, config.deployment);
  const chains = new ChainCache(core);
  const sends = deps.edition.codeSends();
  const outbound = { fetch: deps.editionFetch ?? fetch, log, alert: deps.alert };
  const app = createApp({
    health: deps.health,
    log,
    report,
    auth: { pool, config, tokens, codes: deps.codes, phone: deps.phone, now, log, sends, noteActive: deps.edition.noteActive },
    mail: { pool, now, log },
    routes: (hono) => deps.edition.routes(hono, { pool, config, tokens, now, ...outbound }, deps.settings),
  });
  const store = { pool, core, chains, storage: storageBoundOf(config.deployment) };
  const blobs = deps.blobs === undefined ? {} : blobHandlers({ ...store, store: deps.blobs, log, report });
  const counts = deps.edition.pairing();
  const keys = new Map<string, { readonly pk: Uint8Array; readonly caller: KeyCaller }>([
    ...[...config.serviceKeys].map(([name, pk]) => [name, { pk, caller: "edge" as const }] as const),
    ...[...config.keyreleaseServiceKeys].map(([name, pk]) => [name, { pk, caller: "keyrelease" as const }] as const),
  ]);
  const notifier = { pool, core, senders: deps.push ?? {}, log };
  const pairings = pairingHandlers({ pool, core, chains, tokens, counts, notifier, keys, allowed: listedAddresses(config.standalone) });
  const scopes = listScopes(pool);
  const invites = { pool, core, required: config.multiplayerTerms };
  const people = { pool, deployment: config.deployment, testPairs: config.peopleTestPairs, required: config.multiplayerTerms };
  const talkWraps = { pool, core, chains, deployment: config.deployment };
  const handlers = {
    get_bundle: getBundle(pool),
    post_bundle_head: postBundleHead(pool, core, chains),
    put_device: putDevice(pool, core),
    get_devices: getDevices(pool, core),
    delete_device: deleteDevice(pool),
    ...slackLinkDeviceHandlers(pool),
    post_intent: postIntent(pool, core, chains),
    post_cancel: postCancel(pool, chains),
    put_scope_wrap: putScopeWrap(pool, core),
    get_scope_wraps: getScopeWraps(pool, core),
    post_changeset: postChangeset(store),
    get_record: getRecord(store),
    list_records: listRecords(store),
    get_changes: getChanges(store),
    get_epochs: getEpochs(store),
    get_usage: getUsage(pool, store.storage),
    put_storage_room: putStorageRoom(pool, store.storage),
    get_plan: getPlan(pool),
    list_packages: listPackages(pool),
    post_back_records: postBackRecords(store),
    list_kinds: scopes.kinds,
    list_blobs: scopes.blobs,
    post_unlock_log: postUnlockLog(pool, core, chains),
    get_unlock_log: getUnlockLog(pool),
    put_ark_wrap: putArkWrap(pool, core, chains),
    get_ark_wrap: getArkWrap(pool),
    put_deposit: putDeposit(pool, core, chains),
    get_deposit: getDeposit(pool),
    post_release: postRelease(pool, core, chains, config.keyreleaseKeySet),
    delete_deposit: deleteDeposit(pool),
    put_push_token: putPushToken(pool, core, config.apnsApps),
    delete_push_token: deletePushToken(pool, core),
    post_notify: postNotify({ pool, core, senders: deps.push ?? {}, log }, config.deployment),
    post_feedback: postFeedback({
      pool,
      core,
      log,
      notice: deps.feedback?.notice,
      perDay: deps.feedback?.perDay ?? FEEDBACK_PER_DAY,
      deployment: config.deployment,
    }),
    post_deletion: postDeletion(pool, config.deletionWaitMs, { email: deps.email, log }),
    delete_deletion: deleteDeletion(pool, { email: deps.email, log }),
    get_deletion: getDeletion(pool),
    post_join_notice: postJoinNotice({ pool, core, notifier, ...(deps.joinNoticeLimits === undefined ? {} : { limits: deps.joinNoticeLimits }) }),
    get_join_notice: getJoinNotice(pool),
    put_block: putBlock(pool),
    delete_block: deleteBlock(pool),
    list_blocks: listBlocks(pool),
    get_standing: getStanding(pool, config.multiplayerTerms, config.reviewLogin?.email),
    put_terms: putTerms(pool, config.multiplayerTerms),
    put_ai_consent: putAiConsent(pool),
    delete_ai_consent: deleteAiConsent(pool),
    post_invite: postInvite(invites),
    delete_invite: deleteInvite(pool),
    list_invites: listInvites(pool),
    post_redemption: postRedemption(invites),
    post_invite_peek: postInvitePeek(invites),
    post_invite_undo: postInviteUndo(pool),
    list_redemptions: listRedemptions(pool),
    list_contacts: listContacts(pool),
    delete_contact: deleteContact(pool),
    put_contact_cards: putContactCards(pool),
    list_contact_cards: listContactCards(pool),
    put_contact_photos: putContactPhotos(pool),
    list_contact_photos: listContactPhotos(pool),
    put_card: putCard(store),
    put_line: putLine({ ...store, ...(deps.lineAttemptsPerHour === undefined ? {} : { lineAttemptsPerHour: deps.lineAttemptsPerHour }) }),
    put_talk_card: putTalkCard({ pool, chains, deployment: config.deployment }),
    put_talk_wrap: putTalkWrap(talkWraps),
    get_talk_wraps: getTalkWraps(talkWraps),
    delete_talk_wraps: deleteTalkWraps(talkWraps),
    get_person: getPerson({
      ...people,
      core,
      ...(deps.personReadsPerHour === undefined ? {} : { readsPerHour: deps.personReadsPerHour }),
      ...(deps.personWebReadsPerHour === undefined ? {} : { webReadsPerHour: deps.personWebReadsPerHour }),
    }),
    get_people_self: getPeopleSelf(people),
    ...pairings.app,
    ...blobs,
  };
  const close = deps.close ?? (config.edgeOrigin === undefined ? undefined : edgeClose(config.edgeOrigin, tokens, now));
  const review = { pool, notifier, log, deployment: config.deployment, close };
  const closing = groupCloses({ pool, close, log });
  const feedback = { pool, email: deps.email, reviewEmail: config.reviewLogin?.email, log };
  const reviewHandlers = {
    list_reports: listReports(pool),
    post_review: postReview(review),
    post_lift: postLift(review),
    list_cards: listCards(pool),
    get_evidence: getEvidence(pool),
    list_feedback: listFeedback(pool),
    get_feedback: getFeedback(feedback),
    post_feedback_handled: postFeedbackHandled(feedback),
    post_feedback_answer: postFeedbackAnswer(feedback),
  };
  const wipe = deps.wipe ?? (config.edgeOrigin === undefined ? undefined : edgeWipe(config.edgeOrigin, tokens, now));
  const purging = {
    pool,
    blobs: deps.blobs,
    wipe,
    email: deps.email,
    log,
    endCustomer: deps.edition.endCustomer(outbound, deps.settings),
    endRenewal: deps.edition.endRenewal({ ...outbound, pool, now }, deps.settings),
  };
  let running: Promise<PurgePass> | undefined;
  const mail = { pool, email: deps.email, log, origin: config.origin, reviewEmail: config.reviewLogin?.email, environment: config.environment };
  let sending: Promise<number> | undefined;
  let nudging: Promise<number> | undefined;
  let asking: Promise<number> | undefined;
  const pipeline = {
    pool,
    core,
    chains,
    config,
    tokens,
    handlers,
    joinerHandlers: { ...pairings.joiner, get_purged: getPurged(pool) },
    reviewHandlers,
    slackHandlers: { ...slackHandlers(pool), ...slackLinkEdgeHandlers(pool) },
    counts,
    now,
    log,
    report,
  };
  return {
    listener: withCors(
      createListener(app, (incoming, outgoing) => handleV1(incoming, outgoing, pipeline)),
      config.appOrigins,
      extensionOrigins(config.deployment),
    ),
    check: (request) => checkRequest(request, pipeline),
    // One pass at a time: a slow edge or bucket can hold a pass past the next minute's sweep, which then waits for it.
    purge: () => {
      running ??= purgeDue(purging, now()).finally(() => {
        running = undefined;
      });
      return running;
    },
    // One pass of each at a time, as the purge's: a slow sender can hold a pass past the next one's turn, which then waits for it.
    notices: () => {
      sending ??= sendNotices(mail, now()).finally(() => {
        sending = undefined;
      });
      return sending;
    },
    nudges: () => {
      nudging ??= sendNudges(mail, now()).finally(() => {
        nudging = undefined;
      });
      return nudging;
    },
    // One pass at a time, as the others': a slow edge can hold a pass past the next minute's, which then waits for it.
    closes: () => {
      asking ??= closing(now()).finally(() => {
        asking = undefined;
      });
      return asking;
    },
  };
}

function blobHandlers(deps: Parameters<typeof putBlob>[0]) {
  return { put_blob: putBlob(deps), get_blob: getBlob(deps), rewrap_blob: rewrapBlob(deps), delete_blob: deleteBlob(deps), put_back_blob: putBackBlob(deps) };
}

export const SWEEP_MS = 60_000;
// Ended intents and sessions go on the first minute's sweep and every hour's after it, so a backend deployed more often than hourly still
// forgets them, and their tables aren't read each minute.
export const ENDED_SWEEP_EVERY = 60;

/**
 * Forgets, once a minute, the nonces and sign-in codes nothing can use any more and the pairings past their time, and once an hour the
 * intents and sessions that ended more than a day ago, the deposits whose intent has ended, the reports kept 90 days (a person report's from its
 * newest entry), the warnings kept 90 days, the review records kept a year, the invites kept 90 days, the replaced cards, lines and talk cards
 * kept 90 days, the pairing ids taken a day ago, the logins that ended 30 days ago, the join notices' asks a day old, the Stripe events and Apple's notifications kept 30 days and the
 * billing counts of the hours before the previous one, and with it the edition's `hourly` jobs, in their order. Each minute it also runs the purge's
 * pass, when given one (rule 121), and the `minutely` jobs (the queued notices' emails, rules 211 and 212). Returns the stop.
 */
export function startSweeps(
  pool: pg.Pool,
  now: () => number,
  log: Logger,
  purge?: () => Promise<unknown>,
  hourly: readonly HourlyJob[] = [],
  minutely: readonly HourlyJob[] = [],
): () => void {
  let ticks = 0;
  const timer = setInterval(() => {
    const at = now();
    const sweeps = [
      sweepNonces(pool, at),
      sweepCodes(pool, at),
      sweepPairings(pool, at),
      ...(purge === undefined ? [] : [purge()]),
      ...minutely.map((job) => job()),
    ];
    if (ticks % ENDED_SWEEP_EVERY === 0) {
      sweeps.push(sweepEnded(pool, at, log), ...hourly.map((job) => job()));
    }
    ticks += 1;
    Promise.all(sweeps).catch((error: unknown) => log.event("sweep.failed", errFields(error)));
  }, SWEEP_MS);
  timer.unref();
  return () => clearInterval(timer);
}

// The Stripe events, Apple's notifications and the billing counts stay in this sweep, not among the edition's hourly jobs: their counts are fields of
// its line, and their failure withholds the line.
async function sweepEnded(pool: Pick<pg.Pool, "query">, at: number, log: Logger): Promise<number> {
  const started = performance.now();
  const swept = await Promise.all([
    sweepIntents(pool, at),
    sweepSessions(pool, at),
    sweepDeposits(pool, at),
    sweepFeedback(pool, at),
    sweepPeople(pool, at),
    sweepPairingIds(pool, at),
    sweepLogins(pool, at),
    sweepJoinNotices(pool, at),
    sweepStripeEvents(pool, at),
    sweepAppleNotifications(pool, at),
    sweepBillingCounts(pool, at),
    Promise.all([sweepSlackStates(pool, at), sweepSlackLinkStates(pool, at)]).then(([installs, links]) => installs + links),
  ]);
  const [intents, sessions, deposits, feedback, people, pairingIds, logins, joinNotices, stripeEvents, appleNotifications, billingCounts, slackStates] = swept;
  log.event("sweep.ended", {
    intents,
    sessions,
    deposits,
    feedback,
    people,
    pairingIds,
    logins,
    joinNotices,
    stripeEvents,
    appleNotifications,
    billingCounts,
    slackStates,
    ms: Math.round(performance.now() - started),
  });
  return swept.reduce((sum, count) => sum + count, 0);
}

/** A billing count's window, the clock hour, as `commercial/billing/counts.ts` counts it. */
const BILLING_COUNT_HOUR_MS = 3_600_000;

/**
 * Forgets the billing counts of every hour before the previous one, whatever the edition, as their table is in every edition's schema. A count limits
 * its own clock hour alone; the previous hour stays so an instance whose clock runs behind the sweep's adds to the count it shares, not a fresh one.
 * Returns how many.
 */
export function sweepBillingCounts(db: Pick<pg.Pool, "query">, at: number): Promise<number> {
  return deleteInBatches(
    db,
    "DELETE FROM api.billing_counts WHERE ctid IN (SELECT ctid FROM api.billing_counts WHERE hour < $1 LIMIT $2)",
    Math.floor(at / BILLING_COUNT_HOUR_MS) - 1,
  );
}

/**
 * The people records past their time (rules 115, 182, 186, 205, 209 and 236): person reports 90 days from their newest entry, warnings at 90 days,
 * review records at a year, invites 90 days from when they were made, and a replaced card, line or talk card 90 days from when it was replaced.
 */
export async function sweepPeople(pool: Pick<pg.Pool, "query">, at: number): Promise<number> {
  const swept = await Promise.all([
    sweepPersonReports(pool, at),
    sweepWarnings(pool, at),
    sweepReviewRecords(pool, at),
    sweepInvites(pool, at),
    sweepPersonRecords(pool, at),
  ]);
  return swept.reduce((sum, count) => sum + count, 0);
}
