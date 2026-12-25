// Your Sylo's side of routines (docs/specs/commands/v1.md, rules 47 to 49; client protocol, rules 111 to 120; key release spec, rules 13, 37,
// 40 to 51). A command drafts a routine; the desk opens a routine card holding its schedule and scopes, and only a routine intent a device signed
// with a presence key, checked here in the background role against the card, makes it one. The desk keeps each routine's root and newest
// renewal, whether it is paused or stopping and its next occurrence, sets one alarm for the earliest, and hands each occurrence that comes due
// to the runs (routine-runs.ts), which tell it what each refusal means for the routine. Before a root ends it asks a device to sign it again.
//
// A routine may also carry allowances (client protocol, rules 793 to 796; crypto objects spec, rules 216 to 219): the actions its runs may take
// without an approval card. The desk makes their object for the card, keeps it sealed with the routine's words, and keeps the routine's
// allowances only when the intent a device signed names that object's id.
//
// Storage holds what rule 120 leaves in the clear, as the signed intents hold it (schedules, scope names and epochs, ids, states, times, an
// allowances object's id), and the title, instructions and allowances object sealed to `core` (rule 46). Cancel records are the edge's cancel route's (cancels.ts), kept for good.
import type { AppManifest } from "@sylo/bundle/manifest";
import { routineTimes, runsAt, type ScheduleEntry } from "@sylo/bundle/schedule";
import { CommandError } from "@sylo/cli/command";
import {
  type AlikeCard,
  type PendingCard,
  type RoutineChange,
  type RoutineDraft,
  type RoutineRequest,
  type RoutineSchedule,
  type RoutineScope,
  type RoutineSkill,
  type Routines,
  type RoutineView,
  routineScopes,
} from "@sylo/cli/context";
import { routineOutcomeText } from "@sylo/cli/output";
import type { CancelRecord, Result, ScopeEpoch, TapeMap, TapeValue, VerifiedIntent } from "@sylo/crypto";
import { LOOK_SCOPES } from "@sylo/loop/routine-defaults";
import type { OutcomeInbox, TurnOutcome } from "@sylo/loop/turns";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { BODY_HASH, MAX_ROUTINE_SKILLS, routineSkillsSchema } from "@sylo/protocol/client/apps";
import {
  type ListedRoutine,
  MAX_REPLACED_ROOTS,
  MAX_ROUTINE_INSTRUCTIONS,
  MAX_ROUTINES,
  type RoutineCardFrame,
  type RoutineIntentFrame,
  type RoutineSetFrame,
  routineCardTitleSchema,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { type RoutineAllowance, routineAllowanceSchema } from "@sylo/protocol/client/routine-allow";
import { routineSource, type WorkSource } from "@sylo/protocol/client/work-source";
import { checkSchedule, type DueResult, dueCheck, LATE_MS, occurrences, type Schedule } from "@sylo/protocol/keyrelease/schedule";
import { SETTLED_CARD_MS, STORAGE_START_KEY, type Work } from "./approvals.ts";
import { cancelRecords } from "./cancels.ts";
import { type Log, logEvent } from "./log.ts";
import { proactiveWords } from "./proactive-words.ts";
import type { RecordContext, Sealer } from "./sealed-store.ts";
import type { StickerSighting } from "./stickers.ts";
import type { HeadSource, SyloKeys } from "./sylo-keys.ts";

/** How long a routine card waits for a device: the most the client protocol allows (rule 111, provisional). */
export const ROUTINE_CARD_MS = 24 * 60 * 60_000;
/** How long a declined (or unanswered) change card keeps the same change from being proposed again. */
export const CHANGE_DECLINED_MS = 7 * 24 * 60 * 60_000;
/** When background work was paused because no device was around (rule 118), content-free. */
export const ROUTINES_PAUSED_KEY = "routinesPaused";
/** Your Sylo owes the person the message saying why their routines stopped, once keys come to write it (rule 118). */
const NOTICE_OWED_KEY = "routinesNotice";
/** The key-release Worker's per-person object's storage start and receipt chain head, as `routines` lists them (rule 116), content-free. */
const RELEASES_KEY = "routineReleases";
/** How long before a root's `exp` your Sylo asks a device to sign the routine again (key release spec, rule 42; provisional). */
const RESIGN_BEFORE_MS = 14 * 24 * 60 * 60_000;
/** The least time between two such asks of one routine, unless a refusal says it can't run without one. */
const RESIGN_EVERY_MS = 7 * 24 * 60 * 60_000;
/** The work a card asking to sign a routine again names: your Sylo's own, no turn's or run's, so its outcome goes to none. */
const RESIGN_WORK = "resign";
/**
 * The least time between two occurrences of one routine that are handed to the runs: a schedule may name times a minute apart, which no
 * routine needs, so one that comes sooner after the last is skipped and the routine waits for its next (a belt beside the day's spend ceiling).
 */
export const ROUTINE_MIN_GAP_MS = 10 * 60_000;
/** The refusals after which a routine just waits for its next occurrence (key release spec, rule 50). */
const SKIPPING_CODES: readonly string[] = Object.freeze(["too_late", "not_an_occurrence", "invalid_schedule"]);
/** Codes that say your Sylo's own request broke the binding's rules: nothing a device can mend, so it only waits for the next occurrence. */
const REQUEST_CODES: readonly string[] = Object.freeze(["invalid_request", "not_found", "too_large", "malformed", "activation_refused"]);
/**
 * How long a routine the backend didn't take waits before it is sent again, after each try in a row, the last repeated (backend API spec,
 * rule 27; client protocol, rule 114: sent again until it is taken). Provisional.
 */
export const REGISTER_RETRY_MS: readonly number[] = Object.freeze([60_000, 5 * 60_000, 30 * 60_000, 2 * 3_600_000, 6 * 3_600_000]);
/**
 * The crypto objects spec's codes (rule 70) an `intent_refused` from the backend can carry and that may pass later: a chain the backend hasn't
 * caught up with, or a clock ahead of its own. Every other code holds for as long as the intent does, so sending it again changes nothing.
 */
const PASSING_REFUSALS: readonly string[] = Object.freeze(["unknown_bundle_head", "unknown_key", "not_yet_valid"]);
/**
 * The intent refusals (crypto objects spec, rule 70) that say the key which signed a routine's intent no longer stands, as when its device left the chain: no
 * deposit or renewal mends them, only a device that is still listed signing the routine again. `unknown_key` comes only after a newer chain was fetched.
 */
const SIGNER_GONE: readonly string[] = Object.freeze(["unknown_key", "wrong_key_role", "bad_signature", "wrong_device"]);
/** The least time between two prunings of the settled cards. */
const PRUNE_EVERY_MS = 60 * 60_000;
/**
 * A routine request is one card however many works ask for it. The works beyond the one that opened it are kept apart from the card, content-free, in
 * `routine.askers.<card>` (a list of `Asker`), so each is told the card's outcome; `routine.asker-seq` numbers them.
 */
const ASKERS_PREFIX = "routine.askers.";
const ASKER_SEQ_KEY = "routine.asker-seq";
/** The ids of the cards that have askers: a `kv.list` would end another iterator the runs hold open (only one can exist at a time). */
const ASKED_KEY = "routine.asked";
/**
 * The ids of the cards whose opener had met no outside content when it opened them (`Work.met`), content-free, kept in kv beside the table so the
 * storage layout stays. A card's words are unsigned: a work that reads them without having opened the card is marked as having read outside content
 * unless its card is listed here, which keeps a card opened before this was recorded marked.
 */
const CLEAN_KEY = "routine.clean";
/** Where the turn inbox's ids for those works start: apart from the cards' own, which count up from 1 (and below the late results', which start at 2^32). */
const ASKER_ID_BASE = 2 ** 28;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS routine_cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    card_id TEXT NOT NULL UNIQUE,
    state TEXT NOT NULL CHECK (state IN ('open', 'signed', 'declined', 'expired', 'closed')),
    routine TEXT,
    is_change INTEGER NOT NULL CHECK (is_change IN (0, 1)),
    schedule TEXT NOT NULL,
    scopes TEXT NOT NULL,
    origin TEXT NOT NULL CHECK (origin IN ('turn', 'run')),
    work TEXT NOT NULL,
    thread TEXT,
    opened_at INTEGER NOT NULL,
    expires INTEGER NOT NULL,
    settled_at INTEGER,
    inbox TEXT NOT NULL CHECK (inbox IN ('turn', 'run')),
    told INTEGER NOT NULL DEFAULT 0 CHECK (told IN (0, 1)),
    record TEXT NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS routines (
    routine TEXT PRIMARY KEY,
    root BLOB NOT NULL,
    root_id TEXT NOT NULL,
    root_nbf INTEGER NOT NULL,
    exp INTEGER NOT NULL,
    intent BLOB NOT NULL,
    intent_id TEXT NOT NULL,
    intent_nbf INTEGER NOT NULL,
    schedule TEXT NOT NULL,
    scopes TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('active', 'paused', 'stopping')),
    next INTEGER,
    needs TEXT CHECK (needs IN ('renewal', 'deposit')),
    last_due INTEGER,
    registered INTEGER NOT NULL DEFAULT 0 CHECK (registered IN (0, 1)),
    record TEXT NOT NULL,
    sealed BLOB NOT NULL,
    created_at INTEGER NOT NULL
  );
`;

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const ROUTINE_TABLES = ["routine_cards", "routines"] as const;

/** The columns a table has now. */
function columnsOf(sql: SqlStorage, table: "routines" | "routine_cards"): Set<string> {
  return new Set(
    sql
      .exec(`PRAGMA table_info(${table})`)
      .toArray()
      .map((column) => String(column.name)),
  );
}

/**
 * Columns added since the tables were first made: a card's allowances object's id and where its allowances stand, content-free; a routine's,
 * the id its root names (client protocol, rules 793 to 795).
 */
function addAllowColumns(sql: SqlStorage): void {
  const cards = columnsOf(sql, "routine_cards");
  if (!cards.has("allow_id")) {
    sql.exec("ALTER TABLE routine_cards ADD COLUMN allow_id TEXT");
  }
  if (!cards.has("allow_state")) {
    sql.exec("ALTER TABLE routine_cards ADD COLUMN allow_state TEXT CHECK (allow_state IN ('offered', 'kept', 'dropped'))");
  }
  if (!columnsOf(sql, "routines").has("allow_id")) {
    sql.exec("ALTER TABLE routines ADD COLUMN allow_id TEXT");
  }
}

/**
 * Columns added for the skills a routine keeps (client protocol, rule 841): the hash of each body, in order, as JSON. The hashes are in the routine intent
 * the backend holds, so they are no more content than the intent's; the names a card shows them by are sealed with the card's words.
 */
function addSkillsColumns(sql: SqlStorage): void {
  for (const table of ["routine_cards", "routines"] as const) {
    if (!columnsOf(sql, table).has("skills")) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN skills TEXT`);
    }
  }
}

/**
 * The look mark (client protocol, rule 988): a card a device signs with no tap, and the routine whose root is a look intent. The column keeps the name it
 * had as the inbox watch's mark. `slot` names the default a card or routine is, and `paused` a card for a routine that starts paused. Content-free.
 */
function addWatchColumns(sql: SqlStorage): void {
  for (const table of ["routine_cards", "routines"] as const) {
    const columns = columnsOf(sql, table);
    if (!columns.has("watch")) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN watch INTEGER NOT NULL DEFAULT 0`);
    }
    if (!columns.has("slot")) {
      sql.exec(`ALTER TABLE ${table} ADD COLUMN slot TEXT`);
    }
  }
  if (!columnsOf(sql, "routine_cards").has("paused")) {
    sql.exec("ALTER TABLE routine_cards ADD COLUMN paused INTEGER NOT NULL DEFAULT 0");
  }
}

/** Columns added to `routines` since it was first made: when a device was last asked to sign it again, and how its last occurrence ended. */
function addColumns(sql: SqlStorage): void {
  const columns = columnsOf(sql, "routines");
  if (!columns.has("resign_at")) {
    sql.exec("ALTER TABLE routines ADD COLUMN resign_at INTEGER");
  }
  if (!columns.has("outcome")) {
    sql.exec("ALTER TABLE routines ADD COLUMN outcome TEXT");
  }
  // Registering with the backend: the tries in a row it didn't take, when the next may go, and the code of a refusal that holds for good.
  if (!columns.has("register_tries")) {
    sql.exec("ALTER TABLE routines ADD COLUMN register_tries INTEGER NOT NULL DEFAULT 0");
  }
  if (!columns.has("register_at")) {
    sql.exec("ALTER TABLE routines ADD COLUMN register_at INTEGER");
  }
  if (!columns.has("register_refused")) {
    sql.exec("ALTER TABLE routines ADD COLUMN register_refused TEXT");
  }
}

const RECORD_KIND = "routine";
/** Where the roots a change replaced are kept until their cancel is recorded: `routine.replaced.<routine>`, a list of root ids. */
const REPLACED_PREFIX = "routine.replaced.";
/** Where the time a run now of a routine last ended `done` is kept as a number: `routine.ran_now.<routine>`. The routine's list carries it as `ranNow` (capability `routine_ran_now`). */
export const RAN_NOW_PREFIX = "routine.ran_now.";
const CARD_ID_BYTES = 12;
/** Occurrences looked at when an alarm fires: more than a routine's window can hold (six hours of at most 48 a day). */
const MAX_CANDIDATES = 64;

type CardState = RoutineCardFrame["state"];
type Origin = "turn" | "run";

/** A work that asked for a routine an open card already asked for, after the work that opened it: it is told the card's outcome as the opener is. */
interface Asker {
  /** Its id in the turn inbox, offset by `ASKER_ID_BASE`. */
  readonly n: number;
  readonly origin: Origin;
  readonly work: string;
  /** Where its outcome goes: a run's mail while it lives, else the turns. */
  readonly inbox: Origin;
}
type RoutineState = RoutineView["state"];

/** A card as the desk keeps it: content-free metadata, the schedule and scopes it carries, and the title and instructions sealed. */
interface Card {
  readonly id: number;
  readonly cardId: string;
  readonly state: CardState;
  /** The routine a change is for, or once signed, the routine it made. */
  readonly routine: string | undefined;
  readonly isChange: boolean;
  readonly schedule: RoutineSchedule;
  readonly scopes: readonly RoutineScope[];
  readonly origin: Origin;
  readonly work: string;
  readonly thread: string | undefined;
  readonly expires: number;
  readonly settledAt: number | undefined;
  readonly inbox: Origin;
  readonly told: boolean;
  readonly record: string;
  readonly sealed: Uint8Array;
  /** The id of the allowances object the card carries, in base64url, when it carries one (client protocol, rule 793). */
  readonly allowId: string | undefined;
  /** Whether a device signed the card's allowances once it was signed: offered until then (rule 795). */
  readonly allowState: "offered" | "kept" | "dropped" | undefined;
  /** The hash of each skill body the card names, in the card's order (client protocol, rule 841); undefined for a card that names none. */
  readonly skills: readonly string[] | undefined;
  /** Whether it is a look card (client protocol, rule 988): a device signs it with the background key and no screen of its own. */
  readonly look: boolean;
  /** The default it makes or changes, when it is one. */
  readonly slot: DefaultSlot | undefined;
  /** Whether the routine it makes starts paused. */
  readonly paused: boolean;
}

/** A routine as the desk keeps it (key release spec, rule 46). */
interface Kept {
  readonly routine: string;
  readonly root: Uint8Array;
  readonly rootId: string;
  readonly rootNbf: number;
  readonly exp: number;
  readonly intent: Uint8Array;
  readonly intentId: string;
  readonly intentNbf: number;
  readonly schedule: RoutineSchedule;
  /** The scope epochs its newest intent names. */
  readonly scopes: readonly ScopeEpoch[];
  readonly state: RoutineState;
  readonly next: number | undefined;
  readonly needs: "renewal" | "deposit" | undefined;
  readonly registered: boolean;
  readonly record: string;
  readonly sealed: Uint8Array;
  /** When a device was last asked to sign it again (rule 42). */
  readonly resignAt: number | undefined;
  /** The last occurrence handed to the runs. */
  readonly lastDue: number | undefined;
  /** The tries in a row the backend didn't take its intents, and when the next may go. */
  readonly registerTries: number;
  readonly registerAt: number | undefined;
  /** The code the backend refused its intents with for good, so they aren't sent again until a device signs anew. */
  readonly registerRefused: string | undefined;
  /** The id of the allowances object its root names, in base64url; none for a routine without allowances. */
  readonly allowId: string | undefined;
  /** The hash of each skill body its root names, in order (client protocol, rule 841); none for a routine without skills. */
  readonly skills: readonly string[] | undefined;
  /** Whether its root is a look intent (client protocol, rule 988). */
  readonly look: boolean;
  /** The default it is, when it is one (client protocol, rule 989). */
  readonly slot: DefaultSlot | undefined;
}

/** The backend's answer to registering an intent (backend API spec, rule 27): taken, or the code and detail it refused with. */
export type RegisterAnswer = { readonly ok: true } | { readonly ok: false; readonly code: string; readonly detail?: string };

/** What a routine holds sealed to `core`. */
export interface Words {
  readonly title: string;
  readonly instructions: string;
}

/** A routine as its run reads it: the intents it presents (key release spec, rules 41 and 47), its schedule, and whether it may run. */
export interface RoutineToRun {
  readonly routine: string;
  readonly root: Uint8Array;
  readonly rootId: string;
  /** Its newest intent: the root, or the newest renewal. */
  readonly intent: Uint8Array;
  readonly intentId: string;
  readonly state: RoutineState;
  readonly schedule: RoutineSchedule;
  /** The scopes its newest intent names, each once: what a run now may reach of the session's (client protocol, rule 134). */
  readonly scopes: readonly string[];
  /** Whether its root names allowances (crypto objects spec, rule 217): their object is `allowancesOf`'s, opened with a key of `core`. */
  readonly allowed: boolean;
  /** The hash of each skill body its root names, in order (crypto objects spec, rule 227): the only bodies a run of it may read (commands spec, rule 185); absent for a routine that names none. */
  readonly skills?: readonly string[];
  /** Whether its root is a look intent (client protocol, rule 988): its run is held to looking. */
  readonly look: boolean;
  /** The default it is, when it is one (client protocol, rule 989): the Morning plan is the one told where the person is (rule 994). */
  readonly slot?: DefaultSlot;
}

/** The crypto core's part, through the object's keys: no keyed operation happens here. */
export type RoutineKeys = Pick<SyloKeys, "decodeObject" | "verifyBackground" | "listedEpochs" | "encodeAllowances"> & Sealer;

export interface RoutineHost {
  /** Where events go: Workers Logs, and your Sylo's record (client protocol, rule 166). Workers Logs alone when absent. */
  readonly log?: Log;
  readonly storage: DurableObjectStorage;
  readonly keys: RoutineKeys;
  /** Where newer heads of the account's chain come from, for an intent naming a head the pin hasn't reached. */
  readonly heads: HeadSource;
  now(): number;
  /** Whether the turns and runs have read their state, with keys: outcomes and the list's titles wait for them until then. */
  ready(): boolean;
  /** Sends a frame to every connection whose minor reads it. */
  broadcast(frame: ServerFrame): void;
  /** Sends a frame to one connection. */
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  /** The open cards changed: presence follows. */
  changed(): void;
  /** Registers an intent with the backend (backend API spec, rule 27): taken, or why not (`unreachable` with no answer). */
  register(intent: Uint8Array): Promise<RegisterAnswer>;
  /** Writes your Sylo's own message in the main thread, which needs keys. */
  say(text: string): Promise<void>;
  /** The language the person set their app to which the pause notice is said in; none says it in English. */
  language?(): string | undefined;
  /** An occurrence came due, to be served until `until`, its window's end (rule 12): the runs take it from here. */
  due?(routine: string, occurrence: number, until: number): void;
  /** An occurrence came due too soon after the routine's last to be served, and is skipped (`code` is why): it is told to the journal. */
  skipped?(routine: string, code: string): void;
  /** A routine was forgotten, for a cancel: a run of it stops, and its keys go. */
  forgotten?(routine: string): void;
  /**
   * A routine was paused, stopped or forgotten: no occurrence of it is asked for any more, so a confirm card its occurrence waits on is
   * withdrawn (client protocol, rule 230).
   */
  halted?(routine: string): void;
  /** Posts an outcome to the run that asked; false when that run has ended. */
  toRun(runId: string, text: string): Promise<boolean>;
  /** An outcome waits in the turns' inbox. */
  toTurns(): void;
  /** Runs `task` in the order frames are handled in. */
  serialize(task: () => Promise<void>): Promise<void>;
  /** Asks to be called back at `at`, durably: an alarm. */
  wakeAt(at: number): void;
  /** Something failed that the person can't see. */
  failed(error: unknown): void;
  /** The pod app installed under `id`, with what the person allowed it, for the schedules a device signs from its grant sheet; absent where the account's mode offers no pod apps. */
  readonly installedApp?: (id: string) => InstalledAppSchedule | undefined;
  /** The sticker desk, told once a signed routine is kept, active. It queues, and never fails or holds up the intent. */
  saw?(seen: StickerSighting): void;
  /** Whether this deployment can run a look routine: it has a key-release binding to release its keys. Absent reads as no, so a host that forgets it seeds none. */
  seedable?(): boolean;
  /** Where the person is, for the page of the routine that uses it (client protocol, rule 994); none while none is held. */
  place?(): { readonly text: string; readonly by: "network" | "you" } | undefined;
}

/** What `set` made of a `routine_set` (rule 992): changed, or refused with a code. */
export type RoutineSetAnswer = { readonly outcome: "done" } | { readonly outcome: "refused"; readonly code: string };

/** What `intent` or `decline` made of a frame: taken, or one naming a card the desk doesn't hold, which its sender is refused (rule 114). */
export type RoutineAnswered = "taken" | "unknown_card";

/** The routines that come with Sylo (client protocol, rule 989): where a routine sits in the table that seeds them, and how the old inbox switch finds them. */
export const DEFAULT_SLOTS = ["plan", "headsup", "week", "month"] as const;
export type DefaultSlot = (typeof DEFAULT_SLOTS)[number];
/** The kv key holding the slots whose card has been signed once: a default the person deletes is not seeded again. */
export const DEFAULTS_SEEDED_KEY = "defaults.seeded";
/** The kv key holding the defaults the person has made their own, by changing one: what only they made or changed counts as theirs (stickers, `madeCount`). */
export const DEFAULTS_TOUCHED_KEY = "defaults.touched";
/** The kv key holding the defaults whose times the person set, by changing their schedule: what Sylo chose is moved with the person's zone, what they set never is. */
export const DEFAULTS_TIMED_KEY = "defaults.timed";
/** The work a default's card is opened for: no turn or run, so a card carrying it is Sylo's own offer and never something the person asked for. */
const DEFAULT_WORK = "default";

/** What `offerDefault` opens a card for: a slot, whether it starts paused, and the routine it changes when it changes one. */
export interface DefaultOffer {
  readonly slot: DefaultSlot;
  readonly paused?: boolean;
  readonly routine?: string;
}

/** The skills a draft names, by name and hash; none when it names none. */
function skillsOfDraft(draft: RoutineDraft): { name: string; hash: string }[] | undefined {
  return draft.skills === undefined || draft.skills.length === 0 ? undefined : draft.skills.map(({ name, hash }) => ({ name, hash }));
}

/** Whether a draft can only look (crypto objects spec, rule 67): no allowances, no skills, and no scope beyond the four a look routine reads with. */
function lookShaped(draft: RoutineDraft, allowance: boolean): boolean {
  return (
    !allowance &&
    (draft.allow?.length ?? 0) === 0 &&
    skillsOfDraft(draft) === undefined &&
    draft.scopes.every((scope) => LOOK_SCOPES.some((each) => each === scope))
  );
}

/** The rules a card's draft keeps; a card that says a device signs it with no tap is look-shaped only, and this is the one place that makes sure of it. */
function checkDraft(draft: RoutineDraft, breaksLook: boolean): void {
  if (breaksLook) {
    throw new Error("a look card names allowances, skills or a scope a look routine may not have");
  }
  if (!checkSchedule(draft.schedule).ok || !draft.scopes.includes("core")) {
    // The handler builds both from flags it checked: a bug of the handler's.
    throw new Error("a routine draft breaks the schedule's or the scopes' rules");
  }
}

/** A `routine_set` that changed nothing, with the code that says why. */
function refusedSet(code: string): RoutineSetAnswer {
  return { outcome: "refused", code };
}

/** The words a device reads and edits for a routine (rule 992), when they are there and fit the frame: longer ones are held back, not cut. */
function shownInstructions(instructions: string | undefined): { readonly instructions?: string } {
  return instructions === undefined || instructions === "" || instructions.length > MAX_ROUTINE_INSTRUCTIONS ? {} : { instructions };
}

/** The schedule an intent names, as the desk keeps one, when it is a schedule the key-release Worker takes; none otherwise. */
function scheduleOfIntent(signed: TapeValue | undefined): RoutineSchedule | undefined {
  if (typeof signed !== "object" || signed === null || Array.isArray(signed) || signed instanceof Uint8Array) {
    return undefined;
  }
  const { tz, at, days, dates } = signed as Readonly<Record<string, unknown>>;
  const numbers = (value: unknown): value is number[] => Array.isArray(value) && value.every((each) => typeof each === "number" && Number.isInteger(each));
  if (typeof tz !== "string" || !numbers(at) || (days !== undefined && !numbers(days)) || (dates !== undefined && !numbers(dates))) {
    return undefined;
  }
  const schedule: RoutineSchedule = { tz, at, ...(days === undefined ? {} : { days }), ...(dates === undefined ? {} : { dates }) };
  return checkSchedule(schedule).ok ? schedule : undefined;
}

/** The state a signed card leaves its routine in: a paused one stays paused and a stopping one stopping (rules 115 and 117), a new default may start paused. */
function stateAfterSigning(before: Kept | undefined, card: Card): RoutineState {
  if (before?.state === "stopping" || before?.state === "paused") {
    return before.state;
  }
  return before === undefined && card.paused ? "paused" : "active";
}

/** Whether a signed intent carries the look mark, `!look` or the older `!check-in` (crypto objects spec, rule 67). */
function lookMarked(intent: TapeMap): boolean {
  const ext = intent.ext;
  if (typeof ext !== "object" || ext === null || Array.isArray(ext) || ext instanceof Uint8Array) {
    return false;
  }
  return (ext as TapeMap)["!look"] === true || (ext as TapeMap)["!check-in"] === true;
}

/**
 * What a routine request is, as a device signs it (client protocol, rule 114): the schedule's zone, times and days, and the scopes. Two cards whose
 * keys are the same ask the person to sign the same thing, however each was worded: the order times, days and scopes are given in says nothing, and
 * every day is the same whether the days are named or left out.
 */
function askKey(schedule: RoutineSchedule, scopes: readonly RoutineScope[]): string {
  const days = schedule.days === undefined || new Set(schedule.days).size === 7 ? null : [...new Set(schedule.days)].sort((a, b) => a - b);
  // Days of the month are kept apart, and only when there are some: a key made before they existed stays what it was.
  const dates = schedule.dates === undefined ? [] : [[...new Set(schedule.dates)].sort((a, b) => a - b)];
  return JSON.stringify([schedule.tz, [...new Set(schedule.at)].sort((a, b) => a - b), days, [...new Set(scopes)].sort(), ...dates]);
}

/** How the skills a card or a routine keeps differ from the draft's, in words; none when they are the same, in the same order. */
function skillsDifference(held: readonly string[], asked: readonly string[]): string | undefined {
  if (held.join(",") === asked.join(",")) {
    return undefined;
  }
  const count = (n: number): string => {
    if (n === 0) {
      return "no skills";
    }
    return n === 1 ? "1 skill" : `${n} skills`;
  };
  return count(held.length) === count(asked.length)
    ? "it keeps other skills than this one"
    : `it keeps ${count(held.length)}; this one names ${count(asked.length)}`;
}

/** How the allowances a card or a routine carries differ from the draft's (`#allowFingerprint` says each), in words; none when they are the same. */
function allowanceDifference(held: string | undefined, asked: string | undefined): string | undefined {
  if (held === asked) {
    return undefined;
  }
  if (held === undefined || asked === undefined) {
    return "its allowances can't be compared here";
  }
  if (held === "none") {
    return "it carries no allowances; this one asks for some";
  }
  return asked === "none" ? "it carries allowances; this one asks for none" : "it carries other allowances than this one";
}

/** What a device signs for a routine, in the forms the desk compares: the draft's side of a join. */
interface Signed {
  readonly schedule: RoutineSchedule;
  readonly scopes: readonly RoutineScope[];
  readonly skills: readonly string[];
  /** What the allowances allow, as `#allowFingerprint` says it. */
  readonly allow: string | undefined;
}

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

/** The days half of that, in words. */
function daysOfScheduleText(schedule: RoutineSchedule): string {
  if (schedule.dates !== undefined) {
    return `days ${schedule.dates.map((date) => (date === -1 ? "last" : String(date))).join(", ")} of the month`;
  }
  if (schedule.days === undefined || new Set(schedule.days).size === 7) {
    return "every day";
  }
  return [...new Set(schedule.days)]
    .sort((a, b) => a - b)
    .map((day) => DAY_NAMES[day - 1] ?? String(day))
    .join(", ");
}

/** A schedule in words for the refusal that names a difference: `every day at 18:15 (Europe/Lisbon)`. */
function scheduleText(schedule: RoutineSchedule): string {
  const days = daysOfScheduleText(schedule);
  const times = [...new Set(schedule.at)]
    .sort((a, b) => a - b)
    .map((minutes) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`)
    .join(", ");
  return `${days} at ${times} (${schedule.tz})`;
}

/** What a routine reads, by the names `--reads` takes: its notes always, and what else. */
function readsText(scopes: readonly RoutineScope[]): string {
  const more = routineScopes.filter((scope) => scope !== "core" && scopes.includes(scope));
  return more.length === 0 ? "your notes only" : `your notes and ${more.join(", ")}`;
}

/** A tape value as one string with its members in order of name, numbers and big integers alike, so two decodings of the same words compare equal. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (value instanceof Uint8Array) {
    return `b${encodeBase64url(value)}`;
  }
  if (typeof value === "object" && value !== null) {
    const members = Object.entries(value).filter(([, member]) => member !== undefined);
    return `{${members
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, member]) => `${JSON.stringify(name)}:${canonical(member)}`)
      .join(",")}}`;
  }
  return typeof value === "number" || typeof value === "bigint" ? `n${value}` : JSON.stringify(value);
}

/** The words a card seals: the title and instructions, with the allowances and skills it offers. */
function cardWords(draft: RoutineDraft, allow: { readonly bytes: Uint8Array } | undefined, skills: unknown): Record<string, unknown> {
  return {
    title: draft.title,
    instructions: draft.instructions,
    ...(allow === undefined ? {} : { allow: encodeBase64url(allow.bytes) }),
    ...(skills === undefined ? {} : { skills }),
  };
}

/** The part of an installed pod app a signed schedule is checked against: its version, title, manifest and the capabilities the person allowed it. */
export interface InstalledAppSchedule {
  readonly version: number;
  readonly title: string;
  readonly manifest: AppManifest["app"];
  readonly granted: readonly string[];
}

/** What `keepApp` answers for one schedule entry: the routine is kept, or why not. */
export type AppRoutineState = "kept" | "refused" | "full";

/** The app function a routine of a pod app runs: its sealed record names it, and a run of the routine calls that function instead of the model. */
export interface AppRoutine {
  readonly id: string;
  readonly run: string;
}

/** How a card is opened beyond the draft: a look card (rule 988), the default it is, whether its routine starts paused, and whether it is asked for from inside a frame. */
interface OpenOptions {
  readonly look?: boolean;
  readonly slot?: DefaultSlot | undefined;
  readonly paused?: boolean;
  readonly direct?: boolean;
}

export class RoutineDesk {
  readonly #host: RoutineHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;
  /** The list changed while no keys could open its titles: sent once they come. */
  #listOwed: boolean = false;
  /** An open card was asked for while no keys could open it: it goes to the connections already in sync once they come (the others get it in their sync). */
  #cardsOwed: boolean = false;
  /** The list as last sent, so a refresh sends it only when it changed. */
  #lastList: string | undefined;
  /** When the settled cards were last pruned, in memory: a restart prunes again at the next alarm. */
  #prunedAt: number = Number.NEGATIVE_INFINITY;

  constructor(host: RoutineHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
    addColumns(this.#sql);
    addAllowColumns(this.#sql);
    addSkillsColumns(this.#sql);
    addWatchColumns(this.#sql);
  }

  /** The routine cards waiting for a device: presence is `needs-you` while there is one (client protocol, rule 24). */
  openCount(): number {
    // A look card is signed by the device with no screen of its own (rule 988), so it needs the person for nothing.
    return Number(this.#sql.exec("SELECT count(*) AS open FROM routine_cards WHERE state = 'open' AND watch = 0").one().open);
  }

  /** How many routines it holds, stopping ones included: what `routines` lists (rule 116). */
  heldCount(): number {
    return Number(this.#sql.exec("SELECT count(*) AS held FROM routines").one().held);
  }

  /**
   * How many routines the person made or changed: every routine that is not a default, and a default only once they changed it. The two that come with
   * Sylo are not something the person set up, so they earn and complete nothing by themselves.
   */
  madeCount(): number {
    const touched = new Set<string>(this.#touchedSlots());
    return this.#sql
      .exec("SELECT slot FROM routines")
      .toArray()
      .filter((row) => typeof row.slot !== "string" || touched.has(row.slot)).length;
  }

  /**
   * Whether a signing is the person's doing, so that it earns the sticker for a first routine. What Sylo offered a default (a card of its own, `DEFAULT_WORK`) is not:
   * only a routine they asked for, or a default they changed, is theirs. A default they change is recorded as theirs, once, and a change from a routine's page
   * (`silent`) counts only that once.
   */
  #theirs(slot: DefaultSlot | undefined, card: Card, silent: boolean): boolean {
    const theirs = slot === undefined || card.work !== DEFAULT_WORK;
    const newlyTheirs = slot !== undefined && theirs && this.#touch(slot);
    return silent ? newlyTheirs : theirs;
  }

  /** The defaults the person has changed (`DEFAULTS_TOUCHED_KEY`). */
  #touchedSlots(): DefaultSlot[] {
    const held: unknown = this.#host.storage.kv.get(DEFAULTS_TOUCHED_KEY);
    return Array.isArray(held) ? DEFAULT_SLOTS.filter((slot) => held.includes(slot)) : [];
  }

  /** The defaults whose schedule the person changed (`DEFAULTS_TIMED_KEY`). */
  #timedSlots(): DefaultSlot[] {
    const held: unknown = this.#host.storage.kv.get(DEFAULTS_TIMED_KEY);
    return Array.isArray(held) ? DEFAULT_SLOTS.filter((slot) => held.includes(slot)) : [];
  }

  /**
   * A schedule the person changed on a default is theirs: its times, or the zone they named, are not Sylo's to move any more (`DEFAULTS_TIMED_KEY`). Sylo's own
   * card (`DEFAULT_WORK`) is not theirs, and nor is a signing that keeps the schedule.
   */
  #noteTimes(before: Kept | undefined, card: Card): void {
    const slot = before?.slot;
    if (before === undefined || slot === undefined || card.work === DEFAULT_WORK || askKey(before.schedule, []) === askKey(card.schedule, [])) {
      return;
    }
    const timed = this.#timedSlots();
    if (!timed.includes(slot)) {
      this.#host.storage.kv.put(DEFAULTS_TIMED_KEY, [...timed, slot]);
    }
  }

  /** Records that the person changed the default in `slot`; true the first time it is told. */
  #touch(slot: DefaultSlot): boolean {
    const touched = this.#touchedSlots();
    if (touched.includes(slot)) {
      return false;
    }
    this.#host.storage.kv.put(DEFAULTS_TOUCHED_KEY, [...touched, slot]);
    return true;
  }

  /**
   * A default that still holds, exactly, words Sylo once seeded it with and no longer does (`replaced`) is given `words`, sealed anew. Holding one of those wordings
   * to the letter is what says the person never changed the words, so a default whose times or title they changed is freshened too: `defaults.touched` records any
   * change of theirs, and would keep a wording Sylo replaced standing for good. Nothing is signed, because an intent never covers the words (rule 992), and it is
   * not the person's change: it counts for nothing they did (`madeCount`). Needs keys; nothing happens without them, and the next session tries again.
   */
  freshenWords(slot: DefaultSlot, replaced: readonly string[], words: string): void {
    if (!(this.#host.ready() && this.#host.keys.unlocked)) {
      return;
    }
    const kept = this.#kept("slot = ? AND state <> 'stopping'", slot)[0];
    if (kept === undefined) {
      return;
    }
    const held = this.#wordsOfKept(kept)?.instructions;
    if (held === undefined || !replaced.includes(held)) {
      return;
    }
    const card = this.#setCard(
      kept,
      { type: "routine_set", opId: "freshen", routine: kept.routine, replaces: kept.rootId, instructions: words },
      kept.schedule,
    );
    // as the person's own words-only edit: the routine's allowances stay exactly the ones it had
    if (card.allowId !== kept.allowId) {
      return;
    }
    this.#sql.exec("UPDATE routines SET record = ?, sealed = ? WHERE routine = ?", card.record, buffer(card.sealed), kept.routine);
    this.#log("routine.set", { title: false, instructions: true, schedule: false });
    this.#host.changed();
    this.#listChanged();
  }

  /** The ids of the routines it holds, for the to-do list's order, whose keys name them (client protocol, rule 351). */
  heldIds(): string[] {
    return this.#sql
      .exec("SELECT routine FROM routines")
      .toArray()
      .map((row) => String(row.routine));
  }

  /** The routines a turn or run's commands reach (`ctx.routines`). */
  routinesFor(work: Work): Routines {
    return {
      draft: (draft) => this.#draft(work, draft),
      change: (id, change) => this.#change(work, id, change),
      list: async () => this.#own().map((kept) => this.#view(kept)),
      requests: async () => this.#requests(work),
      stop: async (id) => this.#stop(id),
      pause: async (id, paused) => this.#view(this.#found(this.#pause(id, paused))),
    };
  }

  /**
   * The titles of the routines the person has, by title: those `routinesFor(...).list` reads, less the stopping and the cancelled, and less any whose words do not open
   * (keys locked). The intake call reads them to know a routine ask when it hears one. A local read, no network.
   */
  titles(): readonly string[] {
    const named = this.#namedByCancels();
    const cancelled = (kept: Kept): boolean =>
      named.has(cancelKey("routine", kept.routine)) || named.has(cancelKey("intent", kept.rootId)) || named.has(cancelKey("intent", kept.intentId));
    return this.#own()
      .filter((kept) => kept.state !== "stopping" && !cancelled(kept))
      .flatMap((kept) => this.#wordsOfKept(kept)?.title ?? [])
      .sort((a, b) => (a < b ? -1 : 1));
  }

  /** The turns' inbox: outcomes of the cards a turn opened, and of those a run opened that ended before its outcome came. */
  readonly outcomes: OutcomeInbox = {
    pending: async () => [...this.#untold("turn").flatMap((card): TurnOutcome[] => this.#outcomeOf(card)), ...this.#askerOutcomes()],
    consume: async (ids) => {
      for (const id of ids) {
        if (id >= ASKER_ID_BASE) {
          this.#dropAsker(id - ASKER_ID_BASE);
        } else {
          this.#sql.exec("UPDATE routine_cards SET told = 1 WHERE id = ?", id);
          const card = this.#cards("id = ?", id)[0];
          if (card !== undefined) {
            this.#setAskers(
              card.cardId,
              this.#askersOf(card.cardId).filter((asker) => asker.inbox !== "turn"),
            );
          }
        }
      }
    },
  };

  /** The open cards' frames, oldest first, for a connection's sync (rule 39, step 4). */
  cardFrames(): RoutineCardFrame[] {
    return this.#cards("state = 'open'").flatMap((card) => this.#openFrame(card) ?? []);
  }

  /** `routines` (rule 116): every routine, with its title once keys can open it, the inactivity pause, the Worker's receipt chain head, and when this storage began. */
  listFrame(): ServerFrame {
    const paused = this.pausedSince();
    const releases = this.#releases();
    const began: unknown = this.#host.storage.kv.get(STORAGE_START_KEY);
    const listed = this.#every().map((kept) => this.#listed(kept));
    return {
      type: "routines",
      routines: listed,
      ...(paused === undefined ? {} : { paused }),
      ...(releases === undefined ? {} : { releases }),
      ...(typeof began === "number" ? { began } : {}),
      // Told to a connection below 143 alone (frames.ts): its switch is shown where this deployment can seed a look routine.
      ...(this.seedable() ? { watchable: true as const } : {}),
    };
  }

  /**
   * Once keys came: outcomes not yet handed on go on, cards past their time expire, a root that ends soon asks to be signed again, the list
   * goes out if it changed meanwhile, the inactivity notice owed is written, and what the backend hasn't taken is sent again.
   */
  async recover(): Promise<void> {
    this.expireDue();
    this.askResign(this.#host.now());
    await this.#resignOrphaned(this.#host.now());
    for (const card of this.#untold("run")) {
      this.#tell(card.cardId);
    }
    for (const cardId of this.#askedCards()) {
      this.#tell(cardId);
    }
    if (this.#untold("turn").length > 0 || this.#askerOutcomes().length > 0) {
      this.#host.toTurns();
    }
    if (this.#listOwed) {
      this.#listChanged();
    }
    if (this.#cardsOwed) {
      this.#cardsOwed = false;
      for (const frame of this.cardFrames()) {
        this.#host.broadcast(frame);
      }
    }
    if (this.#host.storage.kv.get(NOTICE_OWED_KEY) === true) {
      this.#host.storage.kv.delete(NOTICE_OWED_KEY);
      await this.#host.say(proactiveWords(this.#host.language?.()).routinesPaused);
    }
    this.#retryBackend(this.#host.now());
    this.wake();
  }

  /** Each open card whose time has passed expires (rule 112), and the turn or run that asked learns it; cards long settled go. */
  expireDue(): void {
    const now = this.#host.now();
    for (const card of this.#cards("state = 'open' AND expires <= ?", now)) {
      this.#settle(card, "expired");
      this.#log("routine.card_expired", {});
    }
    this.#pruneSettled(now);
  }

  /**
   * Drops the cards settled more than `SETTLED_CARD_MS` ago whose outcome was told, at most once an hour: a device that answers one then is
   * refused as for a card the desk doesn't hold (rule 114), and the routine a card made keeps its own copy of the sealed words.
   */
  #pruneSettled(now: number): void {
    if (now - this.#prunedAt < PRUNE_EVERY_MS) {
      return;
    }
    this.#prunedAt = now;
    const pruned = this.#sql.exec("DELETE FROM routine_cards WHERE state != 'open' AND told = 1 AND settled_at < ?", now - SETTLED_CARD_MS).rowsWritten;
    if (pruned > 0) {
      this.#log("routine.cards_pruned", { count: pruned });
    }
    const clean = this.#cleanCards();
    if (clean.some((cardId) => this.#card(cardId) === undefined)) {
      this.#host.storage.kv.put(
        CLEAN_KEY,
        clean.filter((cardId) => this.#card(cardId) !== undefined),
      );
    }
    // the works that asked for a card that is gone have nothing left to be told
    for (const cardId of this.#askedCards()) {
      if (this.#card(cardId) === undefined) {
        this.#setAskers(cardId, []);
      }
    }
  }

  /** Withdraws the open cards of a run that was stopped (rule 112): they get no outcome. */
  closeRun(runId: string): void {
    this.#withdraw("run", runId);
  }

  /** Withdraws the open cards of the turn `turnId`, which was stopped. Returns how many were closed (a signed routine is not a card, so it is never one). */
  closeTurn(turnId: string): number {
    return this.#withdraw("turn", turnId);
  }

  /** Withdraws the open cards of a side thread being erased. */
  closeThread(thread: string): void {
    this.#close("thread = ?", thread);
  }

  /**
   * A device's `routine_intent` (rule 114): with `cardId`, a routine intent answering that card, checked in the background role and against the
   * card's schedule, scopes and routine; without, a renewal of a root the desk keeps. Taken whether or not keys are held: it opens nothing.
   */
  async intent(socket: WebSocket, frame: RoutineIntentFrame): Promise<RoutineAnswered> {
    const bytes = decodeBase64url(frame.intent) ?? new Uint8Array();
    if (frame.cardId === undefined) {
      await this.#renewal(socket, bytes);
      return "taken";
    }
    this.expireDue();
    const card = this.#card(frame.cardId);
    if (card === undefined) {
      return "unknown_card";
    }
    if (card.state !== "open") {
      this.#host.sendTo(socket, this.#settledFrame(card));
      return "taken";
    }
    const checked = await this.#checkCard(card, bytes);
    // The check may have waited on the chain: frames go one at a time, but the card's time may have run out meanwhile.
    this.expireDue();
    const still = this.#card(card.cardId);
    if (still?.state !== "open") {
      if (still !== undefined) {
        this.#host.sendTo(socket, this.#settledFrame(still));
      }
      return "taken";
    }
    if (!checked.ok) {
      this.#log("routine.refused", { code: checked.code });
      this.#host.sendTo(socket, { type: "routine_refused", cardId: card.cardId, code: checked.code });
      return "taken";
    }
    this.#keep(still, bytes, checked);
    return "taken";
  }

  /**
   * A device's `routine_set` (rule 992): the routine as the person changed it on that device, from the root its page started from (`replaces`), the words that changed
   * and, when the schedule changed, the intent it signed for it. No card is opened: the intent is checked against what the desk keeps of the routine (same routine, scopes,
   * allowances and skills, and the same look mark) and kept as the routine's root in place of the one before, as a signed change is (rule 114); words alone are sealed anew
   * and nothing is signed. A change from a page that is out of date is refused `stale`, so it can never put back what another device changed. A paused routine stays paused.
   * Needs keys: the words are sealed. The root it replaces is listed in `replaced` until a device's cancel is recorded (rule 992).
   */
  async set(frame: RoutineSetFrame): Promise<RoutineSetAnswer> {
    const kept = this.#setTarget(frame);
    if (typeof kept === "string") {
      return refusedSet(kept);
    }
    if (frame.intent === undefined) {
      return this.#rewrite(kept, frame);
    }
    const bytes = decodeBase64url(frame.intent) ?? new Uint8Array();
    const intent = this.#setIntent(bytes);
    if ("code" in intent) {
      return refusedSet(intent.code);
    }
    const card = this.#setCard(kept, frame, intent.schedule);
    const checked = await this.#checkCard(card, bytes);
    // The check may have waited on the chain: the routine may have been stopped or replaced meanwhile.
    const still = this.#setTarget(frame);
    if (typeof still === "string") {
      return refusedSet(still);
    }
    if (!checked.ok) {
      this.#log("routine.set_refused", { code: checked.code });
      return refusedSet(checked.code);
    }
    // Whether it only looks is what the device signed: a look routine stays one, and one that is not stays one that is not. Its allowances are the routine's own, or none, as before.
    if (lookMarked(intent.object) !== kept.look || namedAllowances(intent.object) !== kept.allowId) {
      this.#log("routine.set_refused", { code: "wrong_routine" });
      return refusedSet("wrong_routine");
    }
    // A root this routine had and a device has not cancelled yet still verifies: it is not a new schedule, and keeping it would put the old one back.
    if (this.#replacedOf(kept.routine).includes(encodeBase64url(checked.id))) {
      this.#log("routine.set_refused", { code: "stale" });
      return refusedSet("stale");
    }
    this.#keep(card, bytes, checked, true);
    this.#log("routine.set", { title: frame.title !== undefined, instructions: frame.instructions !== undefined, schedule: true });
    return { outcome: "done" };
  }

  /** Words alone: the routine keeps its root and its schedule, and its words are sealed anew. Nothing was signed, because the intent never covered the words. */
  #rewrite(kept: Kept, frame: RoutineSetFrame): RoutineSetAnswer {
    const card = this.#setCard(kept, frame, kept.schedule);
    if (card.allowId !== kept.allowId) {
      this.#log("routine.set_refused", { code: "wrong_routine" });
      return refusedSet("wrong_routine");
    }
    this.#sql.exec("UPDATE routines SET record = ?, sealed = ? WHERE routine = ?", card.record, buffer(card.sealed), kept.routine);
    this.#log("routine.set", { title: frame.title !== undefined, instructions: frame.instructions !== undefined, schedule: false });
    if (kept.slot !== undefined && this.#touch(kept.slot) && kept.state === "active") {
      this.#host.saw?.({ fact: "routine_signed" });
    }
    this.#host.changed();
    this.#listChanged();
    return { outcome: "done" };
  }

  /**
   * The routine a `routine_set` names as the desk keeps it, or the code that refuses it: not kept, on its way out, words that are sealed and keys that are not held, or
   * a root other than the one the device's page started from.
   */
  #setTarget(frame: RoutineSetFrame): Kept | string {
    const kept = this.#row(frame.routine);
    if (kept === undefined) {
      return "unknown_routine";
    }
    if (kept.state === "stopping") {
      return "stopping";
    }
    if (!(this.#host.ready() && this.#host.keys.unlocked)) {
      return "locked";
    }
    return kept.rootId === frame.replaces ? kept : "stale";
  }

  /** The intent a `routine_set` carries, decoded, with the schedule it signed; or the code that refuses it. */
  #setIntent(bytes: Uint8Array): { readonly object: TapeMap; readonly schedule: RoutineSchedule } | { readonly code: string } {
    const decoded = this.#host.keys.decodeObject("intent", bytes);
    if (!decoded.ok) {
      return { code: decoded.code };
    }
    const schedule = scheduleOfIntent(decoded.object.schedule);
    return schedule === undefined ? { code: "invalid_schedule" } : { object: decoded.object, schedule };
  }

  /** The card a signed change would have been for `routine_set`, held in memory only: nothing is opened, announced or told. Its words are sealed under a record of their own. */
  #setCard(kept: Kept, frame: RoutineSetFrame, schedule: RoutineSchedule): Card {
    if (this.#appIn(kept.record, kept.sealed) !== undefined) {
      throw new CommandError({ code: "not_allowed", message: "That routine belongs to an app.", hint: "Change it in the app, or stop it." });
    }
    const words = this.#words(kept.record, kept.sealed);
    const keptSkills = kept.skills === undefined ? undefined : this.#skillsOf(kept.record, kept.sealed);
    if (kept.skills !== undefined && keptSkills?.map((skill) => skill.hash).join(",") !== kept.skills.join(",")) {
      throw new Error("a routine's sealed skill names don't match the skills it keeps");
    }
    const draft: RoutineDraft = {
      title: frame.title ?? words.title,
      instructions: frame.instructions ?? words.instructions,
      schedule,
      scopes: scopeNames(kept.scopes),
      ...skillsFor(undefined, keptSkills),
    };
    const keptAllow = kept.allowId !== undefined ? this.#allowOf(kept.record, kept.sealed) : undefined;
    const allow = this.#allowances(draft, keptAllow);
    const skills = skillsOfDraft(draft);
    const record = `${RECORD_KIND}-${encodeBase64url(crypto.getRandomValues(new Uint8Array(CARD_ID_BYTES)))}`;
    const sealed = this.#host.keys.seal(context(record), new TextEncoder().encode(JSON.stringify(cardWords(draft, allow, skills))));
    const now = this.#host.now();
    return {
      id: 0,
      cardId: "",
      state: "open",
      routine: kept.routine,
      isChange: true,
      schedule,
      scopes: draft.scopes,
      origin: "turn",
      work: "set",
      thread: undefined,
      expires: now,
      settledAt: undefined,
      inbox: "turn",
      told: true,
      record,
      sealed,
      allowId: allow?.id,
      allowState: allow === undefined ? undefined : "offered",
      skills: skills?.map((skill) => skill.hash),
      look: kept.look,
      slot: kept.slot,
      paused: false,
    };
  }

  /** A device's `decline` naming a routine card (rule 113). */
  decline(socket: WebSocket, cardId: string): RoutineAnswered {
    this.expireDue();
    const card = this.#card(cardId);
    if (card === undefined) {
      return "unknown_card";
    }
    if (card.state !== "open") {
      this.#host.sendTo(socket, this.#settledFrame(card));
      return "taken";
    }
    this.#settle(card, "declined");
    this.#log("routine.declined", {});
    return "taken";
  }

  /**
   * The Sylo came back to the cloud from a computer, where no routine has a deposit (backend API rule 163): each routine waits on a device's
   * deposit made again (client protocol, rules 116 and 996), but one that waits on a renewal, which brings its own.
   */
  needDeposits(): void {
    const changed = this.#sql.exec("UPDATE routines SET needs = 'deposit' WHERE needs IS NULL").rowsWritten;
    if (changed > 0) {
      this.#listChanged();
    }
  }

  /** A device's `routine_pause` (rule 115): your Sylo's own record, no presence key needed. One naming a routine it doesn't list is dropped. */
  pause(routine: string, paused: boolean): void {
    this.#pause(routine, paused);
  }

  /**
   * The alarm (key release spec, rule 47): for each active routine whose next occurrence is due, the latest occurrence whose window is open is
   * handed to the runs, never an earlier one missed, and its next one set. A root that ends soon asks to be signed again (rule 42). Needs no
   * keys: what it reads is in the clear.
   */
  due(now: number): void {
    let changed = false;
    for (const kept of this.#kept("state = 'active' AND next IS NOT NULL AND next <= ?", now)) {
      const schedule = asSchedule(kept.schedule);
      const from = Math.max(kept.next ?? now, now - LATE_MS, kept.rootNbf);
      const latest = occurrences(schedule, from, MAX_CANDIDATES, now).at(-1);
      const checked = latest === undefined ? undefined : dueCheck({ schedule, nbf: kept.rootNbf, since: 0, occurrence: latest, now });
      const missed = windowEnded(kept, now);
      // Measured from the last occurrence handed over, so closely spaced times keep to the gap instead of sliding along with each skip.
      const tooSoon = checked?.ok === true && comesTooSoon(kept, checked.due);
      const served = checked?.ok === true && !tooSoon ? checked.due : null;
      // The next one the routine would serve: no alarm is set for an occurrence it would only skip.
      const next = nextOccurrence({ ...kept, lastDue: served ?? kept.lastDue }, latest === undefined ? from : latest + 1);
      this.#sql.exec("UPDATE routines SET next = ?, last_due = coalesce(?, last_due) WHERE routine = ?", next ?? null, served, kept.routine);
      this.#handOver(kept.routine, tooSoon ? "too_soon" : checked, now, missed);
      changed = true;
    }
    this.askResign(now);
    this.#retryBackend(now);
    if (changed) {
      this.#listChanged();
    }
    this.wake();
  }

  /**
   * What the alarm made of a routine's latest occurrence: handed to the runs, skipped as too soon after the last, or missed. One it was set for and came
   * too late to serve (`missed`) is told as skipped, as any occurrence that couldn't be served is (key release spec, rule 67; client protocol, rule 316).
   */
  #handOver(routine: string, found: "too_soon" | DueResult | undefined, now: number, missed: boolean): void {
    if (missed) {
      this.#log("routine.missed", { reason: "too_late" });
      this.ended(routine, "too_late");
      this.#host.skipped?.(routine, "too_late");
    }
    if (found === "too_soon") {
      this.#log("routine.unrun", { code: "too_soon" });
      this.ended(routine, "too_soon");
      this.#host.skipped?.(routine, "too_soon");
    } else if (found?.ok === true) {
      this.#log("routine.due", { late_ms: Math.max(0, now - found.due) });
      this.#host.due?.(routine, found.due, found.until);
    } else if (!missed) {
      this.#log("routine.missed", {});
    }
  }

  /** Sets the alarm for the earliest next occurrence of an active routine, or an open card's time: after a restart too (rule 47). */
  wake(): void {
    const next = this.#sql.exec("SELECT min(next) AS next FROM routines WHERE state = 'active'").one().next;
    const expires = this.#sql.exec("SELECT min(expires) AS next FROM routine_cards WHERE state = 'open'").one().next;
    const times = [next, expires].filter((time): time is number => typeof time === "number");
    if (times.length > 0) {
      this.#host.wakeAt(Math.min(...times));
    }
  }

  /**
   * Once the edge's cancel route recorded a statement (key release spec, rule 45): a routine a record names, or whose root one names, is
   * forgotten with its alarm and its open cards; one whose newest renewal a record names runs on its root, at the root's epochs.
   */
  forgetCancelled(): void {
    let changed = false;
    const named = this.#namedByCancels();
    for (const kept of this.#kept("1 = 1")) {
      if (named.has(cancelKey("routine", kept.routine)) || named.has(cancelKey("intent", kept.rootId))) {
        this.#forget(kept.routine);
        changed = true;
      } else if (kept.intentId !== kept.rootId && named.has(cancelKey("intent", kept.intentId))) {
        const root = this.#host.keys.decodeObject("intent", kept.root);
        const scopes = root.ok ? parseEpochs(JSON.stringify(root.object.scopes)) : [];
        // The root is registered again, which the backend answers as before: a refusal of the renewal says nothing of it.
        this.#sql.exec(
          `UPDATE routines SET intent = root, intent_id = root_id, intent_nbf = root_nbf, scopes = ?, registered = 0, register_tries = 0,
             register_at = NULL, register_refused = NULL WHERE routine = ?`,
          JSON.stringify(scopes),
          kept.routine,
        );
        changed = true;
      }
    }
    if (changed) {
      this.#listChanged();
      this.wake();
    }
  }

  /** When background work was paused because no device was around (rule 118), while it is. */
  pausedSince(): number | undefined {
    const since: unknown = this.#host.storage.kv.get(ROUTINES_PAUSED_KEY);
    return typeof since === "number" ? since : undefined;
  }

  /**
   * The key-release Worker refused an occurrence `inactive` (rule 118): background work is listed as paused since `at`, and your Sylo tells the
   * person why, once for each pause, as soon as keys let it write.
   */
  async inactive(at: number): Promise<void> {
    if (this.pausedSince() !== undefined) {
      return;
    }
    this.#host.storage.kv.put(ROUTINES_PAUSED_KEY, at);
    this.#log("routine.inactive", {});
    this.#listChanged();
    // Ready alone outlives a session that ran out: with no key to write under, the notice is owed to the next keys.
    if (this.#host.ready() && this.#host.keys.unlocked) {
      await this.#host.say(proactiveWords(this.#host.language?.()).routinesPaused);
    } else {
      this.#host.storage.kv.put(NOTICE_OWED_KEY, true);
    }
  }

  /** The Worker took a session intent as a stamp again: the pause is over (rule 118). */
  active(): void {
    if (this.pausedSince() === undefined) {
      return;
    }
    this.#host.storage.kv.delete(ROUTINES_PAUSED_KEY);
    this.#host.storage.kv.delete(NOTICE_OWED_KEY);
    this.#log("routine.active", {});
    this.#listChanged();
  }

  /** The place the person is in changed: the routine that shows it is listed again. */
  relist(): void {
    this.#listChanged();
  }

  /** A routine as its run reads it, while the desk keeps it; none once it is forgotten. */
  forRun(routine: string): RoutineToRun | undefined {
    const kept = this.#row(routine);
    return kept === undefined
      ? undefined
      : {
          routine: kept.routine,
          root: kept.root,
          rootId: kept.rootId,
          intent: kept.intent,
          intentId: kept.intentId,
          state: kept.state,
          schedule: kept.schedule,
          scopes: [...new Set(kept.scopes.map((named) => named.scope))],
          allowed: kept.allowId !== undefined,
          ...(kept.skills === undefined ? {} : { skills: kept.skills }),
          look: kept.look,
          ...(kept.slot === undefined ? {} : { slot: kept.slot }),
        };
  }

  /**
   * The allowances object routine `routine`'s root names, opened with a key of `core`, which every routine names (rule 46): what a run of it
   * checks each consequential action against (commands spec, rule 155). None for a routine without allowances.
   */
  allowancesOf(routine: string): Uint8Array | undefined {
    const kept = this.#found(this.#row(routine));
    return kept.allowId === undefined ? undefined : this.#allowOf(kept.record, kept.sealed);
  }

  /** The title and instructions a run follows, opened with a key of `core`, which every routine names (rule 46). */
  wordsOf(routine: string): Words {
    const kept = this.#found(this.#row(routine));
    return this.#words(kept.record, kept.sealed);
  }

  /**
   * The title of the routine a card draws or a routine kept, opened with a key of `core` (rule 46) for the notification that says what waits for the
   * person (client protocol, rule 111); none when a key of `core` is not held or the card or routine is gone. Never logged.
   */
  titleOf(ref: { readonly card: string } | { readonly routine: string }): string | undefined {
    try {
      if ("card" in ref) {
        const card = this.#card(ref.card);
        return card === undefined ? undefined : this.#words(card.record, card.sealed).title;
      }
      return this.wordsOf(ref.routine).title;
    } catch {
      return undefined;
    }
  }

  /** The cancel records this Sylo keeps, as the crypto core takes them: never redeemed under (rule 51). */
  cancelled(): CancelRecord[] {
    return this.#cancelled();
  }

  /** Whether a record names the routine, its root or its newest intent: it is then never asked for again (rule 51). */
  isCancelled(routine: RoutineToRun): boolean {
    const named = this.#namedByCancels();
    return (
      named.has(cancelKey("routine", routine.routine)) || named.has(cancelKey("intent", routine.rootId)) || named.has(cancelKey("intent", routine.intentId))
    );
  }

  /**
   * Registers the routine's root, then its newest renewal, unless the backend has taken them (backend API spec, rule 27). True once it has;
   * false at once, sending nothing, for intents it refused for good.
   */
  async registered(routine: string): Promise<boolean> {
    const kept = this.#row(routine);
    if (kept === undefined || kept.registerRefused !== undefined) {
      return false;
    }
    return kept.registered || (await this.#register(kept));
  }

  /** How the routine's last occurrence ended, content-free: `ran`, or the code that kept it from running. */
  ended(routine: string, outcome: string): void {
    this.#sql.exec("UPDATE routines SET outcome = ? WHERE routine = ?", outcome, routine);
  }

  /** An occurrence ran under a release: whatever the routine waited on a device for has come (rule 116). */
  ran(routine: string): void {
    const kept = this.#row(routine);
    this.ended(routine, "ran");
    if (kept?.needs !== undefined) {
      this.#sql.exec("UPDATE routines SET needs = NULL WHERE routine = ?", routine);
      this.#listChanged();
    }
  }

  /**
   * What a refusal of the key-release Worker's, or of your Sylo's own checks before it asks, means for the routine (key release spec, rule 50),
   * once nothing more is asked for the occurrence: a pause for inactivity, a cancelled routine forgotten, a root that can't run any more signed
   * again, or a device's deposit or renewal awaited. The runs handle `not_due` and failures that may be retried.
   */
  async refused(routine: string, code: string, detail: string | undefined, at: number): Promise<void> {
    const kept = this.#row(routine);
    if (kept === undefined) {
      return;
    }
    this.ended(routine, code);
    if (code === "inactive") {
      await this.inactive(at);
    } else if (code === "intent_refused" && detail === "cancelled") {
      this.#forget(routine);
      this.#listChanged();
      this.wake();
    } else if ((code === "intent_refused" && (detail === "expired" || SIGNER_GONE.includes(detail ?? ""))) || code === "budget_exhausted") {
      this.#resign(kept, at, "now");
    } else if (!SKIPPING_CODES.includes(code) && !REQUEST_CODES.includes(code)) {
      // `no_deposit`, `deposit_refused`, `nothing_released`, `rotated_epoch`, `chain_refused`, any other intent refusal, and any code this version doesn't know.
      const needs = this.#renewalNeeded(kept) ? "renewal" : "deposit";
      if (kept.needs !== needs) {
        this.#sql.exec("UPDATE routines SET needs = ? WHERE routine = ?", needs, routine);
        this.#listChanged();
      }
    }
  }

  /** The per-person object's storage start and receipt chain head (rule 37), listed once they change; a head never moves back. */
  setReleases(state: { readonly since: number; readonly receipts?: { readonly seq: number; readonly id: string } }): void {
    const before = this.#releases();
    // A `state` read before a receipt your Sylo took was recorded names an older head under the same storage start: the newer stays.
    const head =
      before?.since === state.since && before.seq !== undefined && before.id !== undefined && before.seq > (state.receipts?.seq ?? 0)
        ? { seq: before.seq, id: before.id }
        : state.receipts;
    const releases = { since: state.since, ...(head === undefined ? {} : { seq: head.seq, id: head.id }) };
    if (JSON.stringify(releases) !== JSON.stringify(before)) {
      this.#host.storage.kv.put(RELEASES_KEY, releases);
      this.#listChanged();
    }
  }

  /** A receipt your Sylo took moves the head forward, under the storage start it last read. */
  receiptTaken(receipt: { readonly seq: number; readonly id: string }): void {
    const before = this.#releases();
    if (before !== undefined && (before.seq === undefined || receipt.seq > before.seq)) {
      this.setReleases({ since: before.since, receipts: receipt });
    }
  }

  /**
   * Asks a device to sign again each routine whose newest intent no longer verifies because the key that signed it is gone (`SIGNER_GONE`): its device was
   * removed, and no device left holds what a deposit or renewal needs. Checked as each session's keys come, so the routine is re-signed before an occurrence fails.
   */
  async #resignOrphaned(now: number): Promise<void> {
    for (const kept of this.#kept("state <> 'stopping'")) {
      const parent = kept.intentId === kept.rootId ? {} : { parent: kept.root };
      const verified = await this.#host.keys.verifyBackground({ intent: kept.intent, ...parent, cancelled: this.#cancelled() }, this.#host.heads);
      if (!verified.ok && SIGNER_GONE.includes(verified.code)) {
        this.#log("routine.signer_gone", { code: verified.code });
        this.#resign(kept, now, "now");
      }
    }
  }

  /** Asks a device to sign each routine whose root ends within `RESIGN_BEFORE_MS` again (rule 42), once a week at most. */
  askResign(now: number): void {
    for (const kept of this.#kept("state != 'stopping' AND exp - ? <= ?", now, RESIGN_BEFORE_MS)) {
      this.#resign(kept, now, "when_due");
    }
  }

  // ── The routines that come with Sylo (client protocol, rules 987 to 991) ───────────────────────────────────────────────────────────────

  /** Whether this deployment can run a look routine at all: nothing is seeded, and no switch is shown, where it cannot. */
  seedable(): boolean {
    return this.#host.seedable?.() === true;
  }

  /** The routine each default slot holds, whatever its state; a slot a device has not signed yet, or the person deleted, is absent. */
  slots(): Partial<Record<DefaultSlot, { readonly routine: string; readonly state: RoutineState }>> {
    const held: Partial<Record<DefaultSlot, { readonly routine: string; readonly state: RoutineState }>> = {};
    for (const kept of this.#kept("slot IS NOT NULL")) {
      if (kept.slot !== undefined && held[kept.slot] === undefined) {
        held[kept.slot] = { routine: kept.routine, state: kept.state };
      }
    }
    return held;
  }

  /**
   * The routine Heads-up is: the one in its slot, else the check-in an older app signed, which has no slot until its change card is signed
   * (`legacy`). An older app's switch finds it here.
   */
  headsUp(): { readonly routine: string; readonly state: RoutineState; readonly legacy: boolean; readonly schedule: RoutineSchedule } | undefined {
    const kept = this.#headsUp();
    return kept === undefined ? undefined : { routine: kept.routine, state: kept.state, legacy: kept.slot === undefined, schedule: kept.schedule };
  }

  #headsUp(): Kept | undefined {
    return this.#kept("slot = 'headsup'")[0] ?? this.#kept("watch = 1 AND slot IS NULL")[0];
  }

  /**
   * Opens the look card of a default for a device to sign with no screen of its own (rule 988): a new routine, or a change of `offer.routine`. `pending`
   * while a card for that slot waits for the device, `busy` while a cancel of the routine is on its way, `unavailable` for a schedule that breaks the rules,
   * a routine that is gone, or a deployment that cannot run it. A change keeps the state the routine is in: this never resumes a paused one.
   */
  async offerDefault(draft: RoutineDraft, offer: DefaultOffer): Promise<"opened" | "pending" | "busy" | "unavailable"> {
    if (!this.seedable() || !checkSchedule(draft.schedule).ok || !lookShaped(draft, false)) {
      return "unavailable";
    }
    const kept = offer.routine === undefined ? undefined : this.#row(offer.routine);
    if (offer.routine !== undefined && kept === undefined) {
      return "unavailable";
    }
    if (kept?.state === "stopping") {
      return "busy";
    }
    if (this.#cards("state = 'open' AND slot = ?", offer.slot).length > 0) {
      return "pending";
    }
    // Your Sylo offers it, on no firing of the person's: a routine's own, named when the offer changes one.
    const source: WorkSource = offer.routine === undefined ? { app: "routine", by: "sylo" } : routineSource(offer.routine);
    const work: Work = { origin: "turn", id: DEFAULT_WORK, thread: () => undefined, source: () => source };
    await this.#open(work, offer.routine, draft, undefined, { look: true, slot: offer.slot, paused: offer.paused === true, direct: true });
    this.#log("default.offered", { slot: offer.slot, change: offer.routine !== undefined });
    return "opened";
  }

  /**
   * The defaults that follow the person to `zone`: a routine in the slot that is running or paused, only looks, signed for another zone, whose times Sylo
   * chose. The person's own are not: a default they changed the schedule of (`DEFAULTS_TIMED_KEY`), and one they touched before that was recorded unless
   * `plain` says its times are still the ones Sylo first gave it.
   */
  zoneFollowers(zone: string, plain: (slot: DefaultSlot, schedule: RoutineSchedule) => boolean): DefaultSlot[] {
    if (!this.seedable()) {
      return [];
    }
    const timed = this.#timedSlots();
    const touched = this.#touchedSlots();
    return DEFAULT_SLOTS.filter((slot) => {
      const kept = this.#followable(slot);
      return (
        kept?.look === true &&
        kept.allowId === undefined &&
        kept.skills === undefined &&
        kept.schedule.tz !== zone &&
        !timed.includes(slot) &&
        (!touched.includes(slot) || plain(slot, kept.schedule))
      );
    });
  }

  #followable(slot: DefaultSlot): Kept | undefined {
    return this.#kept("slot = ? AND state IN ('active', 'paused')", slot)[0];
  }

  /**
   * Opens the look card that moves a default to `zone` and nothing else: its words, times, days and scopes are the routine's own, and a signing keeps it in the
   * state it is in. A card of Sylo's own for this slot that asks for another zone is withdrawn first, so the device signs this one; a card the person's own work
   * opened is left, and the slot is `pending` until it is answered.
   */
  async retimeDefault(slot: DefaultSlot, zone: string): Promise<"opened" | "pending" | "busy" | "unavailable"> {
    const kept = this.#followable(slot);
    if (kept === undefined || !(this.#host.ready() && this.#host.keys.unlocked)) {
      return "unavailable";
    }
    for (const card of this.#cards("state = 'open' AND slot = ? AND work = ?", slot, DEFAULT_WORK)) {
      if (card.schedule.tz !== zone) {
        this.#settle(card, "declined");
      }
    }
    const words = this.#words(kept.record, kept.sealed);
    const draft: RoutineDraft = { ...words, schedule: { ...kept.schedule, tz: zone }, scopes: scopeNames(kept.scopes) };
    return this.offerDefault(draft, { slot, routine: kept.routine });
  }

  /**
   * A device's `app_routine` (client protocol, rule 1094): the routine intent it signed from an app's grant sheet for one schedule entry. The desk builds the routine itself from the
   * installed manifest and keeps the intent only when it signs exactly that: same app version, a schedule entry, `background` granted, the schedule and scopes the manifest gives, no
   * allowances or skills, no look mark, a new routine. It is kept with the app named in its sealed record and opens no card; the person's own routines do not list it.
   */
  async keepApp(ref: { readonly app: string; readonly version: number; readonly run: string }, bytes: Uint8Array): Promise<AppRoutineState> {
    const expected = this.#expectedApp(ref, bytes);
    if (expected === undefined) {
      this.#log("routine.app_refused", { code: "not_installed" });
      return "refused";
    }
    const checked = await this.#checkCard(expected.card, bytes);
    // The check may have waited on the chain: what the app, its grant and the list hold is read again here, with no wait between it and the keeping.
    const now = this.#expectedApp(ref, bytes);
    if (now === undefined || now.card.scopes.join() !== expected.card.scopes.join()) {
      this.#log("routine.app_refused", { code: "not_installed" });
      return "refused";
    }
    if (!checked.ok) {
      this.#log("routine.app_refused", { code: checked.code });
      return "refused";
    }
    // the entry signed again, by its times: another entry of the same function keeps its own routine
    const same = this.appRoutines().find(
      (each) => each.app.id === ref.app && each.app.run === ref.run && each.state !== "stopping" && runsAt(expected.entry, each.schedule),
    );
    if (same === undefined && this.heldCount() >= MAX_ROUTINES) {
      this.#log("routine.app_refused", { code: "full" });
      return "full";
    }
    const sealed = this.#host.keys.seal(context(expected.card.record), new TextEncoder().encode(JSON.stringify(expected.words)));
    if (same !== undefined) {
      this.#stop(same.routine);
    }
    this.#keep({ ...expected.card, sealed }, bytes, checked, true);
    this.#log("routine.app_kept", { replaced: same !== undefined });
    return "kept";
  }

  /** The routine card-shaped record the manifest asks for, with the words it seals; undefined when the app, version, entry, grant or the intent's shape do not fit. */
  #expectedApp(
    ref: { readonly app: string; readonly version: number; readonly run: string },
    bytes: Uint8Array,
  ): { readonly card: Card; readonly words: Record<string, unknown>; readonly entry: ScheduleEntry } | undefined {
    const installed = this.#host.installedApp?.(ref.app);
    const entries = installed?.manifest.server?.schedule?.filter((each) => each.run === ref.run) ?? [];
    const decoded = this.#host.keys.decodeObject("intent", bytes);
    if (installed === undefined || installed.version !== ref.version || !installed.granted.includes("background") || !decoded.ok) {
      return undefined;
    }
    const zone = decoded.object.schedule;
    const tz = typeof zone === "object" && zone !== null && !Array.isArray(zone) && !(zone instanceof Uint8Array) ? (zone as TapeMap).tz : undefined;
    const forms = entries.flatMap((each) => {
      const signs = typeof tz === "string" ? routineTimes(each, tz) : undefined;
      return signs === undefined ? [] : [{ entry: each, times: signs }];
    });
    // The function may have several entries: the one the intent signs, or the first, which the check of the card then refuses.
    const { entry, times } = forms.find((each) => sameSchedule(zone, each.times)) ?? forms[0] ?? {};
    // A look mark is another kind of routine, and an app's is never one.
    if (entry === undefined || times === undefined || lookMarked(decoded.object)) {
      return undefined;
    }
    const scopes: RoutineScope[] = installed.granted.includes("files") ? ["core", "files"] : ["core"];
    const draft: RoutineDraft = { title: installed.title, instructions: `Runs ${ref.run} of ${installed.title}.`, schedule: times, scopes };
    const record = `${RECORD_KIND}-${encodeBase64url(crypto.getRandomValues(new Uint8Array(CARD_ID_BYTES)))}`;
    const now = this.#host.now();
    const card: Card = {
      id: 0,
      cardId: "",
      state: "open",
      routine: undefined,
      isChange: false,
      schedule: times,
      scopes,
      origin: "turn",
      work: "app",
      thread: undefined,
      expires: now,
      settledAt: undefined,
      inbox: "turn",
      told: true,
      record,
      sealed: new Uint8Array(),
      allowId: undefined,
      allowState: undefined,
      skills: undefined,
      look: false,
      slot: undefined,
      paused: false,
    };
    return { card, entry, words: { ...cardWords(draft, undefined, undefined), app: { id: ref.app, run: ref.run } } };
  }

  /** The routines of pod apps that are kept, with the app function each runs; empty while the keys cannot open their words. */
  appRoutines(): { readonly routine: string; readonly app: AppRoutine; readonly state: RoutineState; readonly schedule: RoutineSchedule }[] {
    return this.#every().flatMap((kept) => {
      const app = this.#appIn(kept.record, kept.sealed);
      return app === undefined ? [] : [{ routine: kept.routine, app, state: kept.state, schedule: kept.schedule }];
    });
  }

  /** The app function a routine runs, when its sealed record names one (read with a key of `core`, so only while keys are held). */
  appOf(routine: string): AppRoutine | undefined {
    const kept = this.#row(routine);
    return kept === undefined ? undefined : this.#appIn(kept.record, kept.sealed);
  }

  /** The app was removed, or its version no longer has the entry: its routines stop and any open card of it is withdrawn, except those `keep` still names. */
  stopApp(app: string, keep: (run: string, signed?: RoutineSchedule) => boolean = () => false): void {
    this.#closeCards(
      this.#cards("state = 'open' AND is_change = 0").filter((card) => {
        const named = this.#appIn(card.record, card.sealed);
        return named?.id === app && !keep(named.run);
      }),
    );
    for (const each of this.appRoutines()) {
      if (each.app.id === app && each.state !== "stopping" && !keep(each.app.run, each.schedule)) {
        this.#stop(each.routine);
      }
    }
  }

  /**
   * Withdraws every open card that names a pod app, so no device shows one: an app's schedule is never asked for in the thread. Cards an earlier build opened are closed here
   * once the keys are held (their words are sealed). Returns how many.
   */
  closeAppCards(): number {
    const open = this.#cards("state = 'open' AND is_change = 0").filter((card) => this.#appIn(card.record, card.sealed) !== undefined);
    this.#closeCards(open);
    return open.length;
  }

  #appIn(record: string, sealed: Uint8Array): AppRoutine | undefined {
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(this.#host.keys.open(context(record), sealed)));
      const app = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "app") : undefined;
      const id = typeof app === "object" && app !== null ? Reflect.get(app, "id") : undefined;
      const run = typeof app === "object" && app !== null ? Reflect.get(app, "run") : undefined;
      return typeof id === "string" && typeof run === "string" ? { id, run } : undefined;
    } catch {
      return undefined;
    }
  }

  /** Withdraws the open cards of a default's slot, for a switch that no longer wants one signed. */
  declineDefault(slot: DefaultSlot): void {
    for (const card of this.#cards("state = 'open' AND slot = ?", slot)) {
      this.#settle(card, "declined");
    }
  }

  async #draft(work: Work, draft: RoutineDraft): Promise<PendingCard> {
    // A work that names the card or routine it means joins it: one card, and the person signs it once. Nothing else is joined, whatever it shares with
    // one: only the model that asked knows whether this is that routine or another.
    if (draft.sameAs !== undefined) {
      // a card past its time that the alarm has not swept yet is expired now, not joined
      this.expireDue();
      return this.#sameAs(work, draft, draft.sameAs);
    }
    // The model decides sameness, never the desk: a call that names neither a card nor a new routine, while anything has its schedule (a card of this
    // conversation that waits, or a routine the person keeps), opens nothing and is told what, so it can say whether this is one of them or another.
    if (draft.fresh !== true) {
      this.expireDue();
      const alike = this.#alikeTo(work, draft);
      const [first] = alike;
      if (first !== undefined) {
        this.#log("routine.card_alike", { origin: work.origin, cards: alike.length });
        return { cardId: first.id, alike };
      }
    }
    const newCards = Number(this.#sql.exec("SELECT count(*) AS open FROM routine_cards WHERE state = 'open' AND is_change = 0").one().open);
    const held = Number(this.#sql.exec("SELECT count(*) AS held FROM routines").one().held);
    if (held + newCards >= MAX_ROUTINES) {
      throw new CommandError({ code: "limit_reached", message: `The person has ${MAX_ROUTINES} routines, the most there can be.`, hint: "Cancel one first." });
    }
    return this.#open(work, undefined, draft);
  }

  async #change(work: Work, id: string, change: RoutineChange): Promise<PendingCard> {
    const kept = this.#found(this.#row(id));
    if (kept.state === "stopping") {
      throw notFound();
    }
    const words = this.#words(kept.record, kept.sealed);
    const keptSkills = kept.skills === undefined ? undefined : this.#skillsOf(kept.record, kept.sealed);
    // The skills column is the routine's word on what it keeps: sealed names that don't match it never stand in, so no change drops a skill unseen.
    if (kept.skills !== undefined && keptSkills?.map((skill) => skill.hash).join(",") !== kept.skills.join(",")) {
      throw new Error("a routine's sealed skill names don't match the skills it keeps");
    }
    const draft: RoutineDraft = {
      title: change.title ?? words.title,
      instructions: change.instructions ?? words.instructions,
      schedule: change.schedule ?? kept.schedule,
      scopes: change.scopes ?? scopeNames(kept.scopes),
      ...(change.allow === undefined ? {} : { allow: change.allow }),
      // A change that names no skills keeps the routine's own, as it does its allowances (commands spec, rule 185).
      ...skillsFor(change.skills, keptSkills),
    };
    // A change that names no allowances keeps the routine's own: the same object, which the new intent names again (client protocol, rule 793).
    const keptAllow = change.allow === undefined && kept.allowId !== undefined ? this.#allowOf(kept.record, kept.sealed) : undefined;
    // A look routine changed to something that still only looks is signed with no tap; a change that gives it more to do asks the person (rule 988).
    const look = kept.look && lookShaped(draft, keptAllow !== undefined);
    const already = this.#alreadyAsked(work, kept, draft, keptAllow, change.asked);
    if (already !== undefined) {
      return already;
    }
    return this.#open(work, id, draft, keptAllow, { look, slot: kept.slot });
  }

  /**
   * A change that needs no new card: it is what the routine already is, or what an open card for it already asks, or what the person declined (or left
   * unanswered) within `CHANGE_DECLINED_MS`. "The same" is every signed field and the card's words, so a change that differs in any is never taken for one
   * of these. Nothing here writes a change: a card that does open is still signed by a device.
   */
  #alreadyAsked(work: Work, kept: Kept, draft: RoutineDraft, keptAllow: Uint8Array | undefined, asked: boolean | undefined): PendingCard | undefined {
    const mine: Signed = {
      schedule: draft.schedule,
      scopes: routineScopes.filter((scope) => draft.scopes.includes(scope)),
      skills: (skillsOfDraft(draft) ?? []).map((skill) => skill.hash),
      allow: this.#allowFingerprint(this.#allowances(draft, keptAllow)?.bytes),
    };
    const same = (held: Card | Kept): boolean => {
      const words = this.#wordsOf(held);
      return words !== undefined && words.title === draft.title && words.instructions === draft.instructions && this.#differences(held, mine).length === 0;
    };
    if (same(kept)) {
      this.#log("routine.change_unchanged", { origin: work.origin });
      return { cardId: kept.routine, live: { routine: kept.routine, title: draft.title } };
    }
    const open = this.#cards("state = 'open' AND is_change = 1 AND routine = ?", kept.routine).find((card) => !this.#readsOutside(card, work) && same(card));
    if (open !== undefined) {
      this.#join(open, work);
      return { cardId: open.cardId, joined: true, title: draft.title };
    }
    const now = this.#host.now();
    // The person's own words asking for this very change (and nothing from outside read) are never refused for an earlier no: Sylo fulfils what they ask.
    if (asked === true && work.met?.() === false) {
      return undefined;
    }
    // Only a card its opener opened before meeting outside content counts: otherwise an outsider's proposal, once turned down, would block the person's own.
    const clean = this.#cleanCards();
    const turnedDown = this.#cards(
      "state IN ('declined', 'expired') AND is_change = 1 AND routine = ? AND work <> ? AND settled_at >= ?",
      kept.routine,
      DEFAULT_WORK,
      now - CHANGE_DECLINED_MS,
    ).find((card) => clean.includes(card.cardId) && same(card));
    // A change the person signed since is a new word from them: the same change asked for after it is theirs again, not a repeat.
    const signedSince =
      turnedDown !== undefined &&
      this.#cards("state = 'signed' AND is_change = 1 AND routine = ? AND settled_at >= ?", kept.routine, turnedDown.settledAt ?? now).length > 0;
    if (turnedDown !== undefined && !signedSince) {
      this.#log("routine.change_turned_down", { origin: work.origin });
      return { cardId: turnedDown.cardId, declined: true };
    }
    return undefined;
  }

  /**
   * What `draft` is the same routine as, which the work that proposed it named: a new routine of this thread that waits (a change's words are the
   * point of it, no default of Sylo's own), joined; or one that was signed since, or a routine the person keeps, which is live and so opens nothing. The
   * words are not signed (rule 992), so the work's say that they mean one routine is the only thing joining them; but what a device signs (schedule,
   * scopes, allowances, skills) must be the draft's, or the refusal names the difference. A card whose opener had met outside content is joined only by
   * the work that opened it: its words are unsigned and an outsider may have written them, and a join would carry them under this request.
   */
  #sameAs(work: Work, draft: RoutineDraft, id: string): PendingCard {
    const mine = this.#signedBy(draft);
    const waiting = this.#cards("state = 'open' AND is_change = 0 AND slot IS NULL AND watch = 0 AND card_id = ?", id).find(
      (each) => each.thread === work.thread(),
    );
    if (waiting !== undefined) {
      if (this.#readsOutside(waiting, work)) {
        throw new CommandError({
          code: "invalid_flag_value",
          message: "That card was asked for after reading something from outside, so it can't stand for this request; make this one its own card.",
          hint: "Run it again without --same-as.",
        });
      }
      this.#mustMatch(waiting, mine, "card");
      this.#join(waiting, work);
      const title = this.#titleOf(waiting);
      return { cardId: waiting.cardId, joined: true, ...(title === undefined ? {} : { title }) };
    }
    // a card of this thread signed since the work was told of it is the routine it made
    const signed = this.#cards("state = 'signed' AND is_change = 0 AND slot IS NULL AND watch = 0 AND card_id = ?", id).find(
      (each) => each.thread === work.thread(),
    );
    const kept = this.#kept("state != 'stopping' AND routine = ?", signed?.routine ?? id)[0];
    if (kept !== undefined) {
      this.#mustMatch(kept, mine, "routine");
      const title = this.#wordsOf(kept)?.title;
      return { cardId: kept.routine, live: { routine: kept.routine, ...(title === undefined ? {} : { title }) } };
    }
    throw new CommandError({
      code: "not_found",
      message: "No routine is waiting for the person's signature as that card.",
      hint: "sylo schedule list shows the ones that are. Leave out --same-as to make a new one.",
    });
  }

  /** Refuses, naming the difference, a join with something whose signed fields are not the draft's. */
  #mustMatch(held: Card | Kept, mine: Signed, noun: "card" | "routine"): void {
    const differs = this.#differences(held, mine);
    if (differs.length > 0) {
      throw new CommandError({
        code: "invalid_flag_value",
        message: `That ${noun} is not the same routine: ${differs.join("; ")}.`,
        hint: "Ask for the same times, reads, allowances and skills to join it, or run it again with --new for a card of its own.",
      });
    }
  }

  /**
   * Everything that has the schedule `draft` asks for, for the work to say which it is: the cards of a new routine that wait in this work's thread,
   * oldest first, then the routines the person keeps. Each with the words it shows and, only where its signed fields differ from the draft's, how.
   * Not a change's, a default's card or another thread's. A card whose opener had met outside content is left out for any other work: it is not a
   * routine this work may take as its own, and its unsigned words are not shown to it. Nothing here guesses sameness; the model says it.
   */
  #alikeTo(work: Work, draft: RoutineDraft): AlikeCard[] {
    const mine = this.#signedBy(draft);
    const times = askKey(draft.schedule, []);
    const waiting = this.#cards("state = 'open' AND is_change = 0 AND slot IS NULL AND watch = 0")
      // the main conversation has no thread id: its cards and its works' are alike in having none
      .filter((card) => card.thread === work.thread() && !this.#readsOutside(card, work) && askKey(card.schedule, []) === times);
    const kept = this.#kept("state != 'stopping'").filter((each) => askKey(each.schedule, []) === times);
    return [...waiting, ...kept].map((held): AlikeCard => {
      const words = this.#wordsOf(held);
      const differs = this.#differences(held, mine);
      return {
        id: "cardId" in held ? held.cardId : held.routine,
        ...("cardId" in held ? {} : { live: true as const }),
        ...(words === undefined ? {} : { title: words.title, instructions: words.instructions }),
        ...(differs.length === 0 ? {} : { differs: differs.join("; ") }),
      };
    });
  }

  /** What a device signs for `draft`, to set against a card's or a routine's. */
  #signedBy(draft: RoutineDraft): Signed {
    return {
      schedule: draft.schedule,
      scopes: routineScopes.filter((scope) => draft.scopes.includes(scope)),
      skills: (skillsOfDraft(draft) ?? []).map((skill) => skill.hash),
      allow: this.#allowFingerprint(this.#allowances(draft, undefined)?.bytes),
    };
  }

  /**
   * How the signed fields of a card or a routine differ from what is asked for, in words, empty when a device's signature on it would cover the draft:
   * the schedule (in any order of times, days and scopes), the scopes, the allowances (what they allow, not their object's id) and the skills.
   */
  #differences(held: Card | Kept, mine: Signed): string[] {
    const differs: string[] = [];
    if (askKey(held.schedule, []) !== askKey(mine.schedule, [])) {
      differs.push(`it runs ${scheduleText(held.schedule)}; this one runs ${scheduleText(mine.schedule)}`);
    }
    const scopes = "cardId" in held ? held.scopes : scopeNames(held.scopes);
    if (askKey(held.schedule, scopes) !== askKey(held.schedule, mine.scopes)) {
      differs.push(`it reads ${readsText(scopes)}; this one reads ${readsText(mine.scopes)}`);
    }
    const skills = skillsDifference(held.skills ?? [], mine.skills);
    if (skills !== undefined) {
      differs.push(skills);
    }
    const allow = allowanceDifference(this.#allowFingerprintOf(held), mine.allow);
    if (allow !== undefined) {
      differs.push(allow);
    }
    return differs;
  }

  /** The title and instructions a card or a routine shows, while keys can open them. */
  #wordsOf(held: Card | Kept): Words | undefined {
    try {
      return this.#words(held.record, held.sealed);
    } catch {
      return undefined;
    }
  }

  /** What an allowances object allows, as one string the same allowances give whichever object (its nonce differs) holds them; `none` for no object. */
  #allowFingerprint(bytes: Uint8Array | undefined): string | undefined {
    if (bytes === undefined) {
      return "none";
    }
    const decoded = this.#host.keys.decodeObject("allowances", bytes);
    return decoded.ok ? canonical([...(Array.isArray(decoded.object.allow) ? decoded.object.allow : [])].map(canonical).sort()) : undefined;
  }

  /** The allowances a card or a routine carries, as `#allowFingerprint` says them; undefined while keys can't open its words, which never matches. */
  #allowFingerprintOf(card: Pick<Card, "allowId" | "record" | "sealed">): string | undefined {
    if (card.allowId === undefined) {
      return "none";
    }
    try {
      // sealed words that hold no allowances object for a card that names one match nothing, not a request with none
      const bytes = this.#allowOf(card.record, card.sealed);
      return bytes === undefined ? undefined : this.#allowFingerprint(bytes);
    } catch {
      return undefined;
    }
  }

  /** What a card says the routine does, while keys can open it. */
  #instructionsOf(card: Card): string | undefined {
    try {
      return this.#words(card.record, card.sealed).instructions;
    } catch {
      return undefined;
    }
  }

  /** The title a card shows, while keys can open it. */
  #titleOf(card: Card): string | undefined {
    try {
      return this.#words(card.record, card.sealed).title;
    } catch {
      return undefined;
    }
  }

  /** The new routines this work's thread has asked for and a device has not yet signed, oldest first: what the model lists beside the routines kept. */
  #requests(work: Work): RoutineRequest[] {
    return this.#cards("state = 'open' AND is_change = 0 AND slot IS NULL AND watch = 0")
      .filter((card) => card.thread === work.thread())
      .flatMap((card): RoutineRequest[] => {
        const title = this.#titleOf(card);
        const instructions = this.#instructionsOf(card);
        return title === undefined || instructions === undefined
          ? []
          : [
              {
                cardId: card.cardId,
                title,
                instructions,
                schedule: scheduleOf(card.schedule),
                scopes: card.scopes,
                ...(this.#readsOutside(card, work) ? { outside: true as const } : {}),
              },
            ];
      });
  }

  /**
   * Whether `work` reading the words of `card` reads outside content: they are unsigned, and the work that opened the card may have met a page or a
   * mail by then, so another work that sees them is marked as having read outside content (the way it is by `task peek`). The opener's own words are
   * nothing new to it.
   */
  #readsOutside(card: Card, work: Work): boolean {
    return !this.#cleanCards().includes(card.cardId) && !(card.origin === work.origin && card.work === work.id);
  }

  /** The ids of the cards whose opener had met no outside content when it opened them; any other card, one opened before this was kept included, counts as marked. */
  #cleanCards(): string[] {
    const held: unknown = this.#host.storage.kv.get(CLEAN_KEY);
    return Array.isArray(held) ? held.filter((each): each is string => typeof each === "string") : [];
  }

  /** `work` asked for what an open card asks: it is told that card's outcome too, unless it is the work that is already told it. */
  #join(card: Card, work: Work): void {
    const askers = this.#askersOf(card.cardId);
    const heard = (card.origin === work.origin && card.work === work.id) || askers.some((each) => each.origin === work.origin && each.work === work.id);
    if (!heard) {
      const n = Number(this.#host.storage.kv.get(ASKER_SEQ_KEY) ?? 0) + 1;
      this.#host.storage.kv.put(ASKER_SEQ_KEY, n);
      this.#setAskers(card.cardId, [...askers, { n, origin: work.origin, work: work.id, inbox: work.origin }]);
    }
    this.#log("routine.card_joined", { origin: work.origin });
  }

  #askersOf(cardId: string): Asker[] {
    const held: unknown = this.#host.storage.kv.get(`${ASKERS_PREFIX}${cardId}`);
    return Array.isArray(held)
      ? held.flatMap((each): Asker[] =>
          typeof each === "object" &&
          each !== null &&
          typeof each.n === "number" &&
          (each.origin === "turn" || each.origin === "run") &&
          typeof each.work === "string" &&
          (each.inbox === "turn" || each.inbox === "run")
            ? [{ n: each.n, origin: each.origin, work: each.work, inbox: each.inbox }]
            : [],
        )
      : [];
  }

  #setAskers(cardId: string, askers: readonly Asker[]): void {
    const asked = this.#askedCards();
    if (askers.length === 0) {
      if (asked.includes(cardId)) {
        this.#host.storage.kv.delete(`${ASKERS_PREFIX}${cardId}`);
        this.#host.storage.kv.put(
          ASKED_KEY,
          asked.filter((each) => each !== cardId),
        );
      }
      return;
    }
    this.#host.storage.kv.put(`${ASKERS_PREFIX}${cardId}`, askers);
    if (!asked.includes(cardId)) {
      this.#host.storage.kv.put(ASKED_KEY, [...asked, cardId]);
    }
  }

  /** The cards some work besides their opener asked for. */
  #askedCards(): string[] {
    const held: unknown = this.#host.storage.kv.get(ASKED_KEY);
    return Array.isArray(held) ? held.filter((each): each is string => typeof each === "string") : [];
  }

  /** Forgets the asker numbered `n`, which a turn has taken the outcome of. */
  #dropAsker(n: number): void {
    for (const cardId of this.#askedCards()) {
      const askers = this.#askersOf(cardId);
      if (askers.some((each) => each.n === n)) {
        this.#setAskers(
          cardId,
          askers.filter((each) => each.n !== n),
        );
      }
    }
  }

  /**
   * What the works that asked after the opener are owed in the turns' inbox: the outcome of each settled card, unless the card's own is waiting there
   * for the same conversation (it is read once; taking it forgets these, `outcomes.consume`).
   */
  #askerOutcomes(): TurnOutcome[] {
    return this.#askedCards().flatMap((cardId): TurnOutcome[] => {
      const card = this.#card(cardId);
      const [outcome] = card === undefined || (card.inbox === "turn" && !card.told) ? [] : this.#outcomeOf(card);
      return outcome === undefined
        ? []
        : this.#askersOf(cardId)
            .filter((asker) => asker.inbox === "turn")
            .map((asker) => ({ ...outcome, id: ASKER_ID_BASE + asker.n }));
    });
  }

  /** The allowances object a card carries: `kept`, the routine's own, or one made now from the draft's; none for a draft without. */
  #allowances(draft: RoutineDraft, kept: Uint8Array | undefined): { readonly bytes: Uint8Array; readonly id: string } | undefined {
    if (kept !== undefined) {
      const decoded = this.#host.keys.decodeObject("allowances", kept);
      if (!decoded.ok) {
        throw new Error(`a kept allowances object didn't decode: ${decoded.code}`);
      }
      return { bytes: kept, id: encodeBase64url(decoded.id) };
    }
    if (draft.allow === undefined || draft.allow.length === 0) {
      return undefined;
    }
    const encoded = this.#host.keys.encodeAllowances(draft.allow.map(allowanceTape));
    if (!encoded.ok && encoded.code === "too_large") {
      throw new CommandError({
        code: "limit_reached",
        message: "Those allowances are too long for one routine to carry.",
        hint: "Give fewer recipients or fewer --allow.",
      });
    }
    if (!encoded.ok) {
      // The handler built them from flags it checked: a bug of the handler's.
      throw new Error(`the crypto core refused a routine's allowances: ${encoded.code}`);
    }
    return { bytes: encoded.bytes, id: encodeBase64url(encoded.id) };
  }

  async #open(work: Work, routine: string | undefined, draft: RoutineDraft, keptAllow?: Uint8Array, options: OpenOptions = {}): Promise<PendingCard> {
    const host = this.#host;
    const direct = options.direct === true;
    const look = options.look === true;
    checkDraft(draft, look && !lookShaped(draft, keptAllow !== undefined));
    const now = host.now();
    const cardId = encodeBase64url(crypto.getRandomValues(new Uint8Array(CARD_ID_BYTES)));
    const record = `${RECORD_KIND}-${cardId}`;
    const allow = this.#allowances(draft, keptAllow);
    const skills = skillsOfDraft(draft);
    if (skills !== undefined && !routineSkillsSchema.safeParse(skills).success) {
      // A handler passes the hashes of bodies it read: a list that breaks the wire's rules (rule 841) is its bug, and no card is opened for it.
      throw new CommandError({ code: "invalid_flag_value", message: "Those skills can't go on a routine.", hint: "Name at most 8 skills, each once." });
    }
    const words = cardWords(draft, allow, skills);
    const sealed = host.keys.seal(context(record), new TextEncoder().encode(JSON.stringify(words)));
    const expires = now + ROUTINE_CARD_MS;
    const scopes = routineScopes.filter((scope) => draft.scopes.includes(scope));
    this.#sql.exec(
      `INSERT INTO routine_cards (card_id, state, routine, is_change, schedule, scopes, origin, work, thread, opened_at, expires, inbox, record, sealed,
         allow_id, allow_state, skills, watch, slot, paused, told)
       VALUES (?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      cardId,
      routine ?? null,
      routine === undefined ? 0 : 1,
      JSON.stringify(scheduleOf(draft.schedule)),
      JSON.stringify(scopes),
      work.origin,
      work.id,
      work.thread() ?? null,
      now,
      expires,
      work.origin,
      record,
      buffer(sealed),
      allow?.id ?? null,
      allow === undefined ? null : "offered",
      skills === undefined ? null : JSON.stringify(skills.map((skill) => skill.hash)),
      Number(look),
      options.slot ?? null,
      Number(options.paused === true),
      // No turn or run asked for a default's card: its outcome is the routine's listing, so none is owed anyone.
      Number(direct),
    );
    // the words are the opener's own and unsigned: whoever reads them later is marked unless the opener had met nothing from outside by now
    if (work.met?.() === false) {
      this.#host.storage.kv.put(CLEAN_KEY, [...this.#cleanCards(), cardId]);
    }
    this.#log("routine.card_opened", { origin: work.origin, change: routine !== undefined, allowances: draft.allow?.length ?? 0, skills: skills?.length ?? 0 });
    const card = this.#card(cardId);
    const frame = card === undefined ? undefined : this.#openFrame(card);
    if (frame !== undefined) {
      await this.#announce(frame, direct);
    }
    host.wakeAt(expires);
    return { cardId };
  }

  /** Tells the connections a card opened. A default's may be asked for by a frame, which already holds the object's queue: waiting for it here would wait for the frame itself. */
  async #announce(frame: ServerFrame, direct: boolean): Promise<void> {
    const tell = (): void => {
      this.#host.broadcast(frame);
      this.#host.changed();
    };
    if (direct) {
      tell();
    } else {
      await this.#host.serialize(async () => tell());
    }
  }

  /**
   * Rule 114's check of an intent answering `card`: in the background role against the pinned chain, the clock and the cancel records; then a
   * routine intent whose schedule and scopes are the card's, whose skills are the card's, and whose routine is the card's, or for a new routine
   * one the desk neither keeps nor holds a cancel record for.
   */
  async #checkCard(card: Card, bytes: Uint8Array): Promise<Result<VerifiedIntent & { readonly routine: string; readonly allowId?: string }>> {
    const verified = await this.#host.keys.verifyBackground({ intent: bytes, cancelled: this.#cancelled() }, this.#host.heads);
    if (!verified.ok) {
      return verified;
    }
    const decoded = this.#host.keys.decodeObject("intent", bytes);
    const routine = verified.routine;
    const named = decoded.ok ? namedAllowances(decoded.object) : undefined;
    const fits =
      verified.kind === "routine" &&
      routine !== null &&
      decoded.ok &&
      sameSchedule(decoded.object.schedule, card.schedule) &&
      sameScopes(verified.scopes, card.scopes) &&
      // An intent names the card's allowances object or none: one naming none is a routine without them (client protocol, rule 795).
      (named === undefined || named === card.allowId) &&
      // An intent names the card's skills, in order, or both name none (client protocol, rule 841): the hashes a device signed are those it showed.
      sameSkills(decoded.object, card.skills) &&
      (card.isChange ? routine === card.routine : this.#row(routine) === undefined && !this.#isCancelled("routine", routine));
    return fits && routine !== null ? { ...verified, routine, ...(named === undefined ? {} : { allowId: named }) } : { ok: false, code: "wrong_routine" };
  }

  /** Keeps a signed intent as its routine's root, in place of the root a change replaces, sets the alarm and lists it (rule 114). */
  #keep(card: Card, bytes: Uint8Array, verified: VerifiedIntent & { readonly routine: string; readonly allowId?: string }, silent = false): void {
    const now = this.#host.now();
    const before = this.#row(verified.routine);
    // A change of a paused routine keeps it paused, and of one stopping keeps it stopping: asked for no occurrence until its cancel (rule 117).
    // A new default may start paused (the person's choice before it came); no card resumes a routine, because only the person does (rule 115).
    const state = stateAfterSigning(before, card);
    this.#noteTimes(before, card);
    // Whether it only looks is what the person's device signed, never what the card said.
    const decoded = this.#host.keys.decodeObject("intent", bytes);
    const look = decoded.ok && lookMarked(decoded.object);
    const intentId = encodeBase64url(verified.id);
    const kept: Kept = {
      routine: verified.routine,
      root: bytes,
      rootId: intentId,
      rootNbf: verified.nbf,
      exp: verified.exp,
      intent: bytes,
      intentId,
      intentNbf: verified.nbf,
      schedule: card.schedule,
      scopes: verified.scopes,
      state,
      next: undefined,
      needs: undefined,
      registered: false,
      record: card.record,
      sealed: card.sealed,
      resignAt: undefined,
      lastDue: before?.lastDue,
      registerTries: 0,
      registerAt: undefined,
      registerRefused: undefined,
      allowId: verified.allowId,
      skills: card.skills,
      look,
      slot: card.slot ?? before?.slot,
    };
    const next = state === "active" ? nextOccurrence(kept, afterServed(kept, now)) : undefined;
    const allowState = allowStateOf(card, verified.allowId);
    // The root this one replaces stays a live root at key release until a device's cancel is recorded: it is listed until then, whichever connection heard the answer.
    if (before !== undefined && before.rootId !== intentId) {
      this.#replaced(before.routine, before.rootId);
    }
    this.#host.storage.transactionSync(() => {
      this.#sql.exec(
        `INSERT INTO routines (routine, root, root_id, root_nbf, exp, intent, intent_id, intent_nbf, schedule, scopes, state, next, record, sealed, created_at,
           allow_id, skills, watch, slot)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (routine) DO UPDATE SET root = excluded.root, root_id = excluded.root_id, root_nbf = excluded.root_nbf, exp = excluded.exp,
           intent = excluded.intent, intent_id = excluded.intent_id, intent_nbf = excluded.intent_nbf, schedule = excluded.schedule,
           scopes = excluded.scopes, state = excluded.state, next = excluded.next, needs = NULL, registered = 0, register_tries = 0,
           register_at = NULL, register_refused = NULL, record = excluded.record, sealed = excluded.sealed, allow_id = excluded.allow_id, skills = excluded.skills,
           watch = excluded.watch, slot = excluded.slot`,
        kept.routine,
        buffer(bytes),
        intentId,
        kept.rootNbf,
        kept.exp,
        buffer(bytes),
        intentId,
        kept.intentNbf,
        JSON.stringify(scheduleOf(card.schedule)),
        JSON.stringify(scopeEpochs(verified.scopes)),
        state,
        next ?? null,
        card.record,
        buffer(card.sealed),
        now,
        kept.allowId ?? null,
        card.skills === undefined ? null : JSON.stringify(card.skills),
        kept.look ? 1 : 0,
        kept.slot ?? null,
      );
      if (!silent) {
        this.#sql.exec(
          "UPDATE routine_cards SET state = 'signed', routine = ?, settled_at = ?, allow_state = ? WHERE id = ?",
          kept.routine,
          now,
          allowState,
          card.id,
        );
      }
    });
    if (kept.slot !== undefined) {
      this.#seeded(kept.slot);
    }
    // A change a device makes from a routine's page (`silent`) is not a signing of a card: it counts as `routine.set` alone.
    const theirs = this.#theirs(kept.slot, card, silent);
    if (!silent) {
      this.#log("routine.signed", { change: card.isChange, role: verified.role, ...(allowState === null ? {} : { allowances: allowState }) });
    }
    // A change of a paused routine keeps it paused: set up, but not yet running for the person.
    if (theirs && state === "active") {
      this.#host.saw?.({ fact: "routine_signed" });
    }
    const signed = silent ? undefined : this.#card(card.cardId);
    if (signed !== undefined) {
      this.#host.broadcast(this.#settledFrame(signed));
    }
    this.#host.changed();
    this.#registerKept(kept.routine);
    this.#listChanged();
    if (!silent) {
      this.#tell(card.cardId);
    }
    this.wake();
  }

  /** A renewal (rule 114, second paragraph): checked with the root it names as its parent, kept as the newest when it is. */
  async #renewal(socket: WebSocket, bytes: Uint8Array): Promise<void> {
    const decoded = this.#host.keys.decodeObject("intent", bytes);
    const parent = decoded.ok ? decoded.object.parent : undefined;
    const kept = parent instanceof Uint8Array ? this.#kept("root_id = ?", encodeBase64url(parent))[0] : undefined;
    if (kept === undefined) {
      this.#log("routine.renewal_refused", { code: "wrong_parent" });
      this.#host.sendTo(socket, { type: "routine_refused", code: decoded.ok ? "wrong_parent" : decoded.code });
      return;
    }
    const verified = await this.#host.keys.verifyBackground({ intent: bytes, parent: kept.root, cancelled: this.#cancelled() }, this.#host.heads);
    const still = this.#row(kept.routine);
    if (!verified.ok || verified.kind !== "renewal" || still === undefined) {
      const code = verified.ok ? "wrong_parent" : verified.code;
      this.#log("routine.renewal_refused", { code });
      this.#host.sendTo(socket, { type: "routine_refused", code, ...(still === undefined ? {} : { routine: kept.routine }) });
      return;
    }
    if (verified.nbf > still.intentNbf) {
      this.#sql.exec(
        `UPDATE routines SET intent = ?, intent_id = ?, intent_nbf = ?, scopes = ?, needs = NULL, registered = 0, register_tries = 0, register_at = NULL,
           register_refused = NULL WHERE routine = ?`,
        buffer(bytes),
        encodeBase64url(verified.id),
        verified.nbf,
        JSON.stringify(scopeEpochs(verified.scopes)),
        kept.routine,
      );
      this.#log("routine.renewed", { role: verified.role });
      this.#registerKept(kept.routine);
    }
    this.#listChanged();
  }

  /** Pauses or resumes a routine; undefined, changing nothing, for one the desk doesn't list. */
  #pause(routine: string, paused: boolean): Kept | undefined {
    const kept = this.#row(routine);
    if (kept === undefined) {
      return undefined;
    }
    if (kept.state !== "stopping") {
      const state: RoutineState = paused ? "paused" : "active";
      const next = paused ? undefined : nextOccurrence(kept, afterServed(kept, this.#host.now()));
      this.#sql.exec("UPDATE routines SET state = ?, next = ? WHERE routine = ?", state, next ?? null, routine);
      this.#log("routine.paused", { paused });
      if (paused) {
        this.#host.halted?.(routine);
      }
      this.#listChanged();
      this.wake();
    }
    return this.#row(routine);
  }

  /** Forgets a routine with its alarm and its open cards, as a cancel does (key release spec, rules 45 and 50); a run of it stops. */
  #forget(routine: string): void {
    this.#sql.exec("DELETE FROM routines WHERE routine = ?", routine);
    this.#host.storage.kv.delete(this.#replacedKey(routine));
    this.#close("routine = ?", routine);
    this.#log("routine.forgotten", {});
    this.#host.halted?.(routine);
    this.#host.forgotten?.(routine);
  }

  /**
   * Asks a device to sign the routine again, with the same id, schedule and scopes (key release spec, rule 42; client protocol, rule 111): a
   * card holding the routine's own sealed words, whose outcome goes to no turn. One at a time; `when_due` a week after the last ask at most,
   * `now` (a refusal that needs it) a day after it.
   */
  #resign(kept: Kept, now: number, urgency: "when_due" | "now"): void {
    const open = Number(this.#sql.exec("SELECT count(*) AS open FROM routine_cards WHERE state = 'open' AND routine = ?", kept.routine).one().open);
    const spacing = urgency === "now" ? ROUTINE_CARD_MS : RESIGN_EVERY_MS;
    if (open > 0 || kept.state === "stopping" || (kept.resignAt !== undefined && now - kept.resignAt < spacing)) {
      return;
    }
    // A "Not now" (or no answer) to the last ask holds the next for a week, a refusal that needs it included: asking every day is a nag, not a repair.
    const turnedDown = this.#sql
      .exec(
        "SELECT count(*) AS n FROM routine_cards WHERE routine = ? AND work = ? AND state IN ('declined', 'expired') AND settled_at >= ?",
        kept.routine,
        RESIGN_WORK,
        now - RESIGN_EVERY_MS,
      )
      .one().n;
    if (Number(turnedDown) > 0) {
      return;
    }
    const cardId = encodeBase64url(crypto.getRandomValues(new Uint8Array(CARD_ID_BYTES)));
    const expires = now + ROUTINE_CARD_MS;
    this.#host.storage.transactionSync(() => {
      this.#sql.exec(
        `INSERT INTO routine_cards (card_id, state, routine, is_change, schedule, scopes, origin, work, thread, opened_at, expires, inbox, told, record, sealed,
           allow_id, allow_state, skills, watch, slot)
         VALUES (?, 'open', ?, 1, ?, ?, 'turn', ?, NULL, ?, ?, 'turn', 1, ?, ?, ?, ?, ?, ?, ?)`,
        cardId,
        kept.routine,
        JSON.stringify(scheduleOf(kept.schedule)),
        JSON.stringify(scopeNames(kept.scopes)),
        RESIGN_WORK,
        now,
        expires,
        kept.record,
        buffer(kept.sealed),
        kept.allowId ?? null,
        kept.allowId === undefined ? null : "offered",
        kept.skills === undefined ? null : JSON.stringify(kept.skills),
        // A check-in an older app signed has no slot yet, and that app is sent no look card: its re-sign is the plain card it always was.
        Number(kept.look && kept.slot !== undefined),
        kept.slot ?? null,
      );
      this.#sql.exec("UPDATE routines SET resign_at = ? WHERE routine = ?", now, kept.routine);
    });
    this.#log("routine.resign_asked", { urgency });
    const card = this.#card(cardId);
    // Without the keys that open its title and allowances, the card goes to a connection in sync once they come, and to any other in its
    // sync, whole either way (client protocol, rule 112).
    const frame = card === undefined ? undefined : this.#openFrame(card);
    if (frame === undefined) {
      this.#cardsOwed = true;
    } else {
      this.#host.broadcast(frame);
    }
    this.#host.changed();
    this.#host.wakeAt(expires);
  }

  #releases(): { readonly since: number; readonly seq?: number; readonly id?: string } | undefined {
    const value: unknown = this.#host.storage.kv.get(RELEASES_KEY);
    if (typeof value !== "object" || value === null) {
      return undefined;
    }
    const since = Reflect.get(value, "since");
    const seq = Reflect.get(value, "seq");
    const id = Reflect.get(value, "id");
    if (typeof since !== "number") {
      return undefined;
    }
    return typeof seq === "number" && typeof id === "string" ? { since, seq, id } : { since };
  }

  /** At the person's word in chat (commands spec, rule 49): asks for no more of it and lists it `stopping` until a device's cancel comes. */
  #stop(id: string): RoutineView {
    this.#found(this.#row(id));
    this.#sql.exec("UPDATE routines SET state = 'stopping', next = NULL WHERE routine = ?", id);
    this.#log("routine.stopping", {});
    this.#host.halted?.(id);
    this.#listChanged();
    return this.#view(this.#found(this.#row(id)));
  }

  /**
   * Registers the kept routines' intents the backend hasn't taken whose next try has come: each sent again, waiting longer after each try it
   * didn't take, until it is, unless it refused them for good. Returns at once.
   */
  #retryBackend(now: number): void {
    for (const kept of this.#kept("registered = 0 AND register_refused IS NULL AND (register_at IS NULL OR register_at <= ?)", now)) {
      this.#registerKept(kept.routine);
    }
  }

  /** Registers a routine's root, then its newest renewal (backend API spec, rule 27: a root before its renewals). Returns at once. */
  #registerKept(routine: string): void {
    const kept = this.#row(routine);
    if (kept === undefined) {
      return;
    }
    this.#register(kept).catch((error: unknown) => this.#host.failed(error));
  }

  /**
   * One try at registering a routine's root, then its newest renewal. The next try's time is written before the request goes, so alarms
   * meanwhile send nothing more. A refusal that holds for good stops the tries until a device signs anew, and means for the routine what
   * the key-release Worker's refusal with the same code does (key release spec, rule 50): a device asked to sign it again, or to mend it.
   */
  async #register(kept: Kept): Promise<boolean> {
    const now = this.#host.now();
    const tries = kept.registerTries + 1;
    const wait = REGISTER_RETRY_MS[Math.min(tries, REGISTER_RETRY_MS.length) - 1] ?? 0;
    this.#sql.exec(
      "UPDATE routines SET register_tries = ?, register_at = ? WHERE routine = ? AND intent_id = ?",
      tries,
      now + wait,
      kept.routine,
      kept.intentId,
    );
    const root = await this.#host.register(kept.root);
    const answer = root.ok && kept.intentId !== kept.rootId ? await this.#host.register(kept.intent) : root;
    if (answer.ok) {
      this.#sql.exec(
        "UPDATE routines SET registered = 1, register_tries = 0, register_at = NULL WHERE routine = ? AND intent_id = ?",
        kept.routine,
        kept.intentId,
      );
      return true;
    }
    const lasting = answer.code === "intent_refused" && !PASSING_REFUSALS.includes(answer.detail ?? "");
    this.#log("routine.unregistered", { code: answer.code, ...(answer.detail === undefined ? {} : { detail: answer.detail }), tries, lasting });
    if (lasting) {
      const code = answer.detail ?? answer.code;
      this.#sql.exec("UPDATE routines SET register_refused = ? WHERE routine = ? AND intent_id = ?", code, kept.routine, kept.intentId);
      // The answer may be for an intent a change has replaced while it was in flight: only the one still kept is refused.
      await this.#host.serialize(async () => {
        const still = this.#row(kept.routine);
        if (still?.intentId === kept.intentId && still.rootId === kept.rootId) {
          await this.refused(kept.routine, "intent_refused", answer.detail, now);
        }
      });
    }
    return false;
  }

  /** Settles a card: its new state, sent and handed on. */
  #settle(card: Card, state: "declined" | "expired"): void {
    this.#sql.exec("UPDATE routine_cards SET state = ?, settled_at = ? WHERE id = ?", state, this.#host.now(), card.id);
    const settled = this.#card(card.cardId);
    if (settled !== undefined) {
      this.#host.broadcast(this.#settledFrame(settled));
    }
    this.#host.changed();
    this.#tell(card.cardId);
  }

  /**
   * Hands a settled card's outcome on: to the run that asked while it hasn't ended, else to the turns, once they're ready; the same to each work that
   * asked for it after. Returns at once.
   */
  #tell(cardId: string): void {
    if (!this.#host.ready()) {
      return;
    }
    const tell = async (): Promise<void> => {
      const card = this.#card(cardId);
      if (card === undefined || card.state === "open") {
        return;
      }
      const turns = [await this.#tellOpener(card), await this.#tellAskers(card)];
      if (turns.includes(true)) {
        this.#host.toTurns();
      }
    };
    tell().catch((error: unknown) => this.#host.failed(error));
  }

  /** Hands the opener its card's outcome; true when it is left to the turns. */
  async #tellOpener(card: Card): Promise<boolean> {
    if (card.told) {
      return false;
    }
    if (card.inbox === "run") {
      const [outcome] = this.#outcomeOf(card);
      if (outcome !== undefined && (await this.#host.toRun(card.work, outcome.text))) {
        this.#sql.exec("UPDATE routine_cards SET told = 1 WHERE id = ?", card.id);
        return false;
      }
      this.#sql.exec("UPDATE routine_cards SET inbox = 'turn' WHERE id = ?", card.id);
    }
    return true;
  }

  /** Hands each work that asked after the opener the card's outcome: a run's mail while it lives, else it is left to the turns (true then). */
  async #tellAskers(card: Card): Promise<boolean> {
    const asked = this.#askersOf(card.cardId);
    const [outcome] = asked.length === 0 ? [] : this.#outcomeOf(card);
    if (outcome === undefined) {
      return false;
    }
    // The turns' askers are written back, and the run ones taken, before the first await: a second telling of this card (the next wake) mails no run
    // twice, and a restart inside a run's mail loses no turn's outcome.
    const turns = asked.filter((asker) => asker.inbox !== "run").map((asker): Asker => ({ ...asker, inbox: "turn" }));
    this.#setAskers(card.cardId, turns);
    const left: Asker[] = [];
    for (const asker of asked.filter((each) => each.inbox === "run")) {
      if (!(await this.#host.toRun(asker.work, outcome.text))) {
        left.push({ ...asker, inbox: "turn" });
      }
    }
    if (left.length > 0) {
      this.#setAskers(card.cardId, [...this.#askersOf(card.cardId), ...left]);
    }
    return turns.length + left.length > 0;
  }

  #close(where: string, value: string): void {
    this.#closeCards(this.#cards(`state = 'open' AND ${where}`, value));
  }

  /** Withdraws open cards: they get no outcome, and the works that asked for them are forgotten. */
  #closeCards(cards: readonly Card[]): void {
    if (cards.length === 0) {
      return;
    }
    for (const card of cards) {
      this.#sql.exec("UPDATE routine_cards SET state = 'closed', settled_at = ?, told = 1 WHERE id = ?", this.#host.now(), card.id);
      this.#setAskers(card.cardId, []);
      const closed = this.#card(card.cardId);
      if (closed !== undefined) {
        this.#host.broadcast(this.#settledFrame(closed));
      }
      this.#log("routine.card_closed", {});
    }
    this.#host.changed();
  }

  /**
   * The turn or run `work` was stopped: the cards it opened are withdrawn (rule 112), unless another work asked for the same routine, in which case the
   * card stays open for that work and the stopped one is told nothing. A card it only asked for after another work loses it as an asker.
   */
  #withdraw(origin: Origin, work: string): number {
    for (const cardId of this.#askedCards()) {
      const askers = this.#askersOf(cardId);
      if (askers.some((each) => each.origin === origin && each.work === work)) {
        this.#setAskers(
          cardId,
          askers.filter((each) => each.origin !== origin || each.work !== work),
        );
      }
    }
    const closing: Card[] = [];
    for (const card of this.#cards("state = 'open' AND origin = ? AND work = ?", origin, work)) {
      if (this.#askersOf(card.cardId).length === 0) {
        closing.push(card);
      } else {
        this.#sql.exec("UPDATE routine_cards SET told = 1 WHERE id = ?", card.id);
      }
    }
    this.#closeCards(closing);
    return closing.length;
  }

  /**
   * Sends the list again if what it says changed without the desk changing it: the pin moved to a head listing newer epochs, so a routine now
   * waits on a renewal (rule 116).
   */
  refresh(): void {
    if (this.#host.ready() && this.#host.keys.unlocked && JSON.stringify(this.listFrame()) !== this.#lastList) {
      this.#listChanged();
    }
  }

  /** The list changed: sent now while keys can open its titles, otherwise once they come. */
  #listChanged(): void {
    if (!this.#host.ready() || !this.#host.keys.unlocked) {
      this.#listOwed = true;
      return;
    }
    this.#listOwed = false;
    const frame = this.listFrame();
    this.#lastList = JSON.stringify(frame);
    this.#host.broadcast(frame);
  }

  /** The outcome a settled card's turn or run reads (commands spec, rule 48), unless it has none: open or withdrawn. */
  #outcomeOf(card: Card): TurnOutcome[] {
    const text = this.#outcomeText(card);
    return text === undefined ? [] : [{ id: card.id, text, at: card.settledAt ?? 0, ...(card.thread === undefined ? {} : { thread: card.thread }) }];
  }

  #outcomeText(card: Card): string | undefined {
    if (card.state === "signed" && card.routine !== undefined) {
      const allow = card.allowState === "kept" || card.allowState === "dropped" ? card.allowState : undefined;
      // when it runs next, as it stands as the turn reads this: the model says that day, never guesses it
      const kept = this.#row(card.routine);
      const next = kept?.state === "active" && kept.next !== undefined ? { at: kept.next, tz: scheduleOf(kept.schedule).tz, now: this.#host.now() } : undefined;
      return routineOutcomeText("signed", card.routine, allow, next);
    }
    return card.state === "declined" || card.state === "expired" ? routineOutcomeText(card.state) : undefined;
  }

  #untold(inbox: Origin): Card[] {
    return this.#cards("told = 0 AND inbox = ? AND state IN ('signed', 'declined', 'expired')", inbox);
  }

  /** Records that a default's card was signed once, so a routine the person deletes is not seeded again. */
  #seeded(slot: DefaultSlot): void {
    const held: unknown = this.#host.storage.kv.get(DEFAULTS_SEEDED_KEY);
    const slots = Array.isArray(held) ? held.filter((each) => DEFAULT_SLOTS.some((one) => one === each)) : [];
    if (!slots.includes(slot)) {
      this.#host.storage.kv.put(DEFAULTS_SEEDED_KEY, [...slots, slot]);
    }
  }

  /** Where the roots a routine's change replaced, and whose cancel is not recorded yet, are kept (content-free ids): `routine.replaced.<routine>`. */
  #replacedKey(routine: string): string {
    return `${REPLACED_PREFIX}${routine}`;
  }

  /** Remembers that a change replaced `rootId`, which stays listed until a cancel record names it. */
  #replaced(routine: string, rootId: string): void {
    const held = this.#replacedOf(routine);
    if (!held.includes(rootId)) {
      this.#host.storage.kv.put(this.#replacedKey(routine), [...held, rootId].slice(-MAX_REPLACED_ROOTS));
    }
  }

  /** The roots of `routine` a change replaced that no cancel record names yet; the ones one names are dropped here. */
  #replacedOf(routine: string): string[] {
    const held: unknown = this.#host.storage.kv.get(this.#replacedKey(routine));
    const roots = Array.isArray(held) ? held.filter((each): each is string => typeof each === "string") : [];
    if (roots.length === 0) {
      return [];
    }
    const named = this.#namedByCancels();
    const open = roots.filter((root) => !named.has(cancelKey("intent", root)));
    if (open.length !== roots.length) {
      if (open.length === 0) {
        this.#host.storage.kv.delete(this.#replacedKey(routine));
      } else {
        this.#host.storage.kv.put(this.#replacedKey(routine), open);
      }
    }
    return open;
  }

  #listed(kept: Kept): ListedRoutine {
    const words = this.#host.keys.unlocked ? this.#wordsOfKept(kept) : undefined;
    const title = words?.title;
    const allow = this.#host.keys.unlocked && kept.allowId !== undefined ? this.#allowTextOf(kept) : undefined;
    const skills = this.#host.keys.unlocked && kept.skills !== undefined ? this.#shownSkills(kept.record, kept.sealed, kept.skills) : undefined;
    const scopes = kept.scopes.filter((epoch) => (routineScopes as readonly string[]).includes(epoch.scope)) as ListedRoutine["scopes"];
    const needs = kept.needs ?? (this.#renewalNeeded(kept) ? "renewal" : undefined);
    return {
      routine: kept.routine,
      ...(title === undefined ? {} : { title }),
      ...shownInstructions(words?.instructions),
      schedule: scheduleOf(kept.schedule),
      scopes,
      root: kept.rootId,
      intent: kept.intentId,
      exp: kept.exp,
      state: kept.state,
      ...(kept.state === "active" && kept.next !== undefined ? { next: kept.next } : {}),
      ...(needs === undefined ? {} : { needs }),
      ...this.#replacedListing(kept.routine),
      ...this.#placeOf(kept),
      ...(allow === undefined ? {} : { allow }),
      ...(skills === undefined ? {} : { skills }),
      ...(kept.look ? { look: true as const } : {}),
      ...(kept.slot === undefined ? {} : { origin: "default" as const }),
      ...this.#ranNowOf(kept.routine),
      ...leaseOf(kept),
      ...this.#appFlag(kept),
      ...this.#forOldApps(kept),
    };
  }

  /** `app: true` on the routine of a pod app's schedule (capability `pod_app_routines`). */
  #appFlag(kept: Kept): { readonly app?: true } {
    return this.#appIn(kept.record, kept.sealed) === undefined ? {} : { app: true };
  }

  /** When the last run now of `routine` ended `done`, once one has: the number kept and nothing else (capability `routine_ran_now`). */
  #ranNowOf(routine: string): Pick<ListedRoutine, "ranNow"> {
    const at: unknown = this.#host.storage.kv.get(`${RAN_NOW_PREFIX}${routine}`);
    return typeof at === "number" && Number.isSafeInteger(at) && at > 0 ? { ranNow: at } : {};
  }

  /** The roots a change replaced that await their cancel, as `routines` lists them (rule 992). */
  #replacedListing(routine: string): Pick<ListedRoutine, "replaced"> {
    const replaced = this.#replacedOf(routine);
    return replaced.length === 0 ? {} : { replaced };
  }

  /** Where the person is, on the Morning plan alone: it is the only routine that uses it, so only its page shows it (rule 994). */
  #placeOf(kept: Kept): Pick<ListedRoutine, "place"> {
    const place = this.#host.keys.unlocked && kept.slot === "plan" ? this.#host.place?.() : undefined;
    return place === undefined ? {} : { place };
  }

  /** What a connection below minor 143 reads of the two defaults (frames.ts removes it for a newer one): `watch` on Heads-up, and `plan: false` on it while Morning plan is paused. */
  #forOldApps(kept: Kept): { readonly watch?: true; readonly plan?: false } {
    if (this.#headsUp()?.routine !== kept.routine) {
      return {};
    }
    return this.slots().plan?.state === "paused" ? { watch: true as const, plan: false as const } : { watch: true as const };
  }

  /**
   * The skills a sealed card or routine names, each by its name and hash, when keys open them and they are the hashes `hashes` names, in that order;
   * undefined otherwise, so a frame never shows names for other bodies than the ones signed.
   */
  #shownSkills(record: string, sealed: Uint8Array, hashes: readonly string[]): ListedRoutine["skills"] {
    try {
      const named = this.#skillsOf(record, sealed);
      const matches = named.length === hashes.length && named.every((skill, at) => skill.hash === hashes[at]);
      return matches && named.length > 0 ? named.map((skill) => ({ name: skill.name, hash: skill.hash })) : undefined;
    } catch {
      return undefined;
    }
  }

  /** The skills a sealed card or routine holds in its words, in order; none when it holds none. */
  #skillsOf(record: string, sealed: Uint8Array): RoutineSkill[] {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(this.#host.keys.open(context(record), sealed)));
    const skills = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "skills") : undefined;
    return routineSkillsSchema.safeParse(skills).data ?? [];
  }

  /** The routine's allowances object in base64url, as `routines` carries it (client protocol, rule 796); none while keys can't open it. */
  #allowTextOf(kept: Kept): string | undefined {
    try {
      const bytes = this.#allowOf(kept.record, kept.sealed);
      return bytes === undefined ? undefined : encodeBase64url(bytes);
    } catch {
      return undefined;
    }
  }

  /**
   * An open card's frame: with its title, its allowances object and the skills it names when it carries them, which need a key of `core` to open;
   * undefined while none is held, so a card never goes out once without them and again with them (client protocol, rules 112 and 873).
   */
  #openFrame(card: Card): RoutineCardFrame | undefined {
    try {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(this.#host.keys.open(context(card.record), card.sealed)));
      const title = routineCardTitleSchema.safeParse(typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "title") : undefined).data;
      const allow = card.allowId === undefined ? undefined : this.#allowOf(card.record, card.sealed);
      const skills = card.skills === undefined ? undefined : this.#shownSkills(card.record, card.sealed, card.skills);
      if ((card.allowId !== undefined && allow === undefined) || (card.skills !== undefined && skills === undefined)) {
        return undefined;
      }
      return {
        ...cardFrame(card),
        ...this.#resignOf(card),
        ...(title === undefined ? {} : { title }),
        ...(allow === undefined ? {} : { allow: encodeBase64url(allow) }),
        ...(skills === undefined ? {} : { skills }),
      };
    } catch {
      return undefined;
    }
  }

  /**
   * Why a re-sign card asks (capability `routine_resign`): its signing ends within the lead time, has ended, or neither, which is a day's allowance spent.
   * Worked out from the routine as it stands, so it is not stored with the card.
   */
  #resignOf(card: Card): { readonly resign?: { readonly why: "ends" | "expired" | "budget"; readonly ends?: number } } {
    const kept = card.work === RESIGN_WORK && card.state === "open" && card.routine !== undefined ? this.#row(card.routine) : undefined;
    if (kept === undefined) {
      return {};
    }
    const now = this.#host.now();
    if (kept.exp <= now) {
      return { resign: { why: "expired", ends: kept.exp } };
    }
    return { resign: kept.exp - now <= RESIGN_BEFORE_MS ? { why: "ends", ends: kept.exp } : { why: "budget" } };
  }

  /**
   * A card that has left the open state, as a frame: with the skills it named when keys open them, so a connection that never took the open card
   * (one below `APPS_MINOR`) is not sent its outcome (client protocol, rule 841). Without keys the frame says what it always said.
   */
  #settledFrame(card: Card): RoutineCardFrame {
    const frame = cardFrame(card);
    if (card.skills === undefined || !this.#host.keys.unlocked) {
      return frame;
    }
    const skills = this.#shownSkills(card.record, card.sealed, card.skills);
    return skills === undefined ? frame : { ...frame, skills };
  }

  /** Whether the pinned chain's last head lists an epoch of one of its scopes newer than every one its newest intent names (rule 40). */
  #renewalNeeded(kept: Kept): boolean {
    const listed = this.#host.keys.listedEpochs();
    return kept.scopes.some(({ scope }) => {
      const named = Math.max(...kept.scopes.filter((epoch) => epoch.scope === scope).map((epoch) => epoch.epoch));
      return listed.some((epoch) => epoch.scope === scope && epoch.epoch > named);
    });
  }

  #view(kept: Kept): RoutineView {
    const words = this.#words(kept.record, kept.sealed);
    return {
      id: kept.routine,
      title: words.title,
      instructions: words.instructions,
      schedule: kept.schedule,
      scopes: scopeNames(kept.scopes),
      state: kept.state,
      ...(kept.state === "active" && kept.next !== undefined ? { next: kept.next } : {}),
      exp: kept.exp,
      ...(kept.allowId === undefined ? {} : { allow: this.#allowanceValues(kept) }),
    };
  }

  /** The routine's allowances as values, for `sylo schedule list` (commands spec, rule 158). */
  #allowanceValues(kept: Kept): RoutineAllowance[] {
    const bytes = this.#allowOf(kept.record, kept.sealed);
    const decoded = bytes === undefined ? undefined : this.#host.keys.decodeObject("allowances", bytes);
    const listed = decoded?.ok === true ? decoded.object.allow : undefined;
    return Array.isArray(listed) ? listed.flatMap((each) => routineAllowanceSchema.safeParse(each).data ?? []) : [];
  }

  /** The routine's words, when keys open them; none otherwise. */
  #wordsOfKept(kept: Kept): Words | undefined {
    try {
      return this.#words(kept.record, kept.sealed);
    } catch {
      return undefined;
    }
  }

  /** The allowances object a sealed card or routine holds, when it holds one. */
  #allowOf(record: string, sealed: Uint8Array): Uint8Array | undefined {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(this.#host.keys.open(context(record), sealed)));
    const allow = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "allow") : undefined;
    return typeof allow === "string" ? decodeBase64url(allow) : undefined;
  }

  #words(record: string, sealed: Uint8Array): Words {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(this.#host.keys.open(context(record), sealed)));
    const title = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "title") : undefined;
    const instructions = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "instructions") : undefined;
    if (typeof title !== "string" || typeof instructions !== "string") {
      throw new Error("a sealed routine lacks its words");
    }
    return { title, instructions };
  }

  /** The cancel records this Sylo keeps (crypto objects spec, rule 98), as the crypto core takes them. */
  #cancelled(): CancelRecord[] {
    return cancelRecords(this.#host.storage).flatMap((record): CancelRecord[] => {
      if (record.names === "intent") {
        const id = decodeBase64url(record.target);
        return id === undefined ? [] : [{ intent: id }];
      }
      return record.names === "routine" ? [{ routine: record.target }] : [{ task: record.target }];
    });
  }

  #isCancelled(names: "intent" | "routine" | "task", target: string): boolean {
    return this.#namedByCancels().has(cancelKey(names, target));
  }

  /** What the cancel records name, read once for a pass over the routines. */
  #namedByCancels(): Set<string> {
    return new Set(cancelRecords(this.#host.storage).map((record) => cancelKey(record.names, record.target)));
  }

  #found(kept: Kept | undefined): Kept {
    if (kept === undefined) {
      throw notFound();
    }
    return kept;
  }

  #row(routine: string): Kept | undefined {
    return this.#kept("routine = ?", routine)[0];
  }

  /** Every routine the desk keeps: what `routinesFor(...).list` and `titles` both read, so the two never disagree. */
  #every(): Kept[] {
    return this.#kept("1 = 1");
  }

  /** The routines that are the person's own: an app's schedule is the app's, shown on its page. */
  #own(): Kept[] {
    return this.#every().filter((kept) => this.#appIn(kept.record, kept.sealed) === undefined);
  }

  #kept(where: string, ...values: SqlStorageValue[]): Kept[] {
    return this.#sql
      .exec(`SELECT * FROM routines WHERE ${where} ORDER BY created_at, routine`, ...values)
      .toArray()
      .map(readKept);
  }

  #card(cardId: string): Card | undefined {
    return this.#cards("card_id = ?", cardId)[0];
  }

  #cards(where: string, ...values: SqlStorageValue[]): Card[] {
    return this.#sql
      .exec(`SELECT * FROM routine_cards WHERE ${where} ORDER BY id`, ...values)
      .toArray()
      .map(readCard);
  }
}

/** What your Sylo tells the person, once for each pause, when background work pauses because none of their devices was used (rule 118). */
export const INACTIVE_NOTICE =
  "I've paused your routines: none of your devices has been used for three days, so I can't run them on my own. They'll start again the next time you open the app.";

/** Whether the occurrence the alarm was set for came only after its window ended (a computer asleep or off through it): it is never caught up. */
function windowEnded(kept: Pick<Kept, "schedule" | "rootNbf" | "next">, now: number): boolean {
  if (kept.next === undefined) {
    return false;
  }
  const awaited = dueCheck({ schedule: asSchedule(kept.schedule), nbf: kept.rootNbf, since: 0, occurrence: kept.next, now });
  return !awaited.ok && awaited.code === "too_late";
}

/** Whether an occurrence comes too soon after the last one handed over; the very same one again is no later one, and is never next (`afterServed`). */
function comesTooSoon(kept: Pick<Kept, "lastDue">, due: number): boolean {
  const last = kept.lastDue;
  return last !== undefined && due > last && due - last < ROUTINE_MIN_GAP_MS;
}

/**
 * Where a routine's next occurrence is looked for from when it is resumed or changed at `now`: after the last one handed to the runs too, which
 * an alarm may have served at its time already. Its run may have ended already, so the runs couldn't tell a second from it.
 */
function afterServed(kept: Pick<Kept, "lastDue">, now: number): number {
  return kept.lastDue === undefined ? now : Math.max(now, kept.lastDue + 1);
}

/** The key a cancel record's name and target are looked up by. */
function cancelKey(names: string, target: string): string {
  return `${names}:${target}`;
}

/**
 * The first occurrence the routine would serve at or after `after` and the root's `nbf`, before its `exp`; none past it (key release spec, rules 9, 10
 * and 42). One within the routine's gap of the last handed over would only be skipped, so no alarm is set for it.
 */
function nextOccurrence(kept: Pick<Kept, "schedule" | "rootNbf" | "exp" | "lastDue">, after: number): number | undefined {
  const from = Math.max(after, kept.rootNbf, kept.lastDue === undefined ? 0 : kept.lastDue + ROUTINE_MIN_GAP_MS);
  const [next] = occurrences(asSchedule(kept.schedule), from, 1);
  return next !== undefined && next < kept.exp ? next : undefined;
}

function cardFrame(card: Card): RoutineCardFrame {
  return {
    type: "card",
    cardId: card.cardId,
    kind: "routine",
    state: card.state,
    ...(card.isChange && card.routine !== undefined ? { routine: card.routine } : {}),
    schedule: scheduleOf(card.schedule),
    scopes: [...card.scopes],
    expires: card.expires,
    ...(card.origin === "run" ? { runId: card.work } : {}),
    ...(card.thread === undefined ? {} : { thread: card.thread }),
    ...(card.look ? { look: true as const } : {}),
  };
}

/** Whether a device signed the allowances a card carried (client protocol, rule 795): null for a card that carried none. */
function allowStateOf(card: Card, signed: string | undefined): "kept" | "dropped" | null {
  if (card.allowId === undefined) {
    return null;
  }
  return signed === undefined ? "dropped" : "kept";
}

/**
 * The skills a draft carries: a change's own when it names any (an empty list drops them all), otherwise the ones the routine keeps (commands spec,
 * rule 185). Nothing for a draft with none.
 */
function skillsFor(given: readonly RoutineSkill[] | undefined, kept: readonly RoutineSkill[] | undefined): { readonly skills?: readonly RoutineSkill[] } {
  const skills = given ?? kept;
  return skills === undefined || skills.length === 0 ? {} : { skills };
}

/**
 * Whether an intent names exactly the card's skills in its `ext` (crypto objects spec, rule 227), in order, or both name none (client protocol, rule
 * 841). The member is read generically, as `allow` is: an array of 1 to 8 byte strings of 32 bytes, none repeated; any other shape is no match.
 */
function sameSkills(intent: TapeMap, card: readonly string[] | undefined): boolean {
  const ext = intent.ext;
  const named = typeof ext === "object" && ext !== null && !Array.isArray(ext) && !(ext instanceof Uint8Array) ? (ext as TapeMap).skills : undefined;
  if (named === undefined) {
    return card === undefined;
  }
  if (
    !Array.isArray(named) ||
    named.length < 1 ||
    named.length > MAX_ROUTINE_SKILLS ||
    !named.every((each) => each instanceof Uint8Array && each.length === 32)
  ) {
    return false;
  }
  const hashes = named.map((each) => hex(each as Uint8Array));
  return new Set(hashes).size === hashes.length && card !== undefined && card.length === hashes.length && card.every((hash, at) => hash === hashes[at]);
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The allowances object's id an intent names in its `ext` (crypto objects spec, rule 217), in base64url; undefined for none. */
function namedAllowances(intent: TapeMap): string | undefined {
  const ext = intent.ext;
  const allow = typeof ext === "object" && ext !== null && !Array.isArray(ext) && !(ext instanceof Uint8Array) ? (ext as TapeMap).allow : undefined;
  return allow instanceof Uint8Array ? encodeBase64url(allow) : undefined;
}

/** An allowance as the crypto core encodes it: the same members and values (crypto objects spec, rule 216). */
function allowanceTape(allowance: RoutineAllowance): TapeMap {
  return {
    command: allowance.command,
    kind: allowance.kind,
    connection: allowance.connection,
    perRun: allowance.perRun,
    perDay: allowance.perDay,
    ...(allowance.tool === undefined ? {} : { tool: allowance.tool }),
    ...(allowance.what === undefined ? {} : { what: allowance.what }),
    ...(allowance.to === undefined ? {} : { to: [...allowance.to] }),
    ...(allowance.fields === undefined ? {} : { fields: allowance.fields.map((field) => ({ name: field.name, value: field.value })) }),
  };
}

/** A schedule with exactly the members it has: `days` only when it doesn't run every day, `dates` only when it names days of the month. */
function scheduleOf(schedule: RoutineSchedule): { tz: string; at: number[]; days?: number[]; dates?: number[] } {
  return {
    tz: schedule.tz,
    at: [...schedule.at],
    ...(schedule.days === undefined ? {} : { days: [...schedule.days] }),
    ...(schedule.dates === undefined ? {} : { dates: [...schedule.dates] }),
  };
}

function asSchedule(schedule: RoutineSchedule): Schedule {
  return scheduleOf(schedule);
}

/** Whether an intent's signed `schedule` has exactly the card's members and values (rule 114). */
function sameSchedule(signed: TapeValue | undefined, card: RoutineSchedule): boolean {
  if (typeof signed !== "object" || signed === null || Array.isArray(signed) || signed instanceof Uint8Array) {
    return false;
  }
  return JSON.stringify(sortedMembers(signed as Readonly<Record<string, unknown>>)) === JSON.stringify(sortedMembers(scheduleOf(card)));
}

function sortedMembers(value: Readonly<Record<string, unknown>>): [string, unknown][] {
  return Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * Whether an intent names the card's scopes, each in one epoch or more, and nothing else but `logins` when the card names `profile` (rule 114).
 * `logins` is the lease a device adds so an "On its own" login serves the routine with every device away; it is no scope the card shows, and
 * `vault` is never one a routine names (the crypto objects spec, rule 68). This is the one place the edge reads that rule.
 */
function sameScopes(named: readonly ScopeEpoch[], card: readonly RoutineScope[]): boolean {
  const scopes = new Set<string>(named.map((epoch) => epoch.scope));
  const allowed = new Set<string>(card.includes("profile") ? [...card, "logins"] : card);
  return card.every((scope) => scopes.has(scope)) && [...scopes].every((scope) => allowed.has(scope));
}

/** `logins: true` when a routine's newest intent names `logins` (a device added it, rule 113): no scope the person sees, so it is not among its `scopes`. */
function leaseOf(kept: Kept): Pick<ListedRoutine, "logins"> {
  return kept.scopes.some((epoch) => epoch.scope === "logins") ? { logins: true } : {};
}

function scopeNames(epochs: readonly ScopeEpoch[]): RoutineScope[] {
  const named = new Set(epochs.map((epoch) => epoch.scope));
  return routineScopes.filter((scope) => named.has(scope));
}

function scopeEpochs(epochs: readonly ScopeEpoch[]): ScopeEpoch[] {
  return epochs.map(({ scope, epoch }) => ({ scope, epoch }));
}

function context(record: string): RecordContext {
  return { use: "record", scope: "core", kind: RECORD_KIND, id: record, version: 1 };
}

function notFound(): CommandError {
  return new CommandError({ code: "not_found", message: "No routine has that id.", hint: "sylo schedule list lists them." });
}

function readCard(row: Record<string, SqlStorageValue>): Card {
  return {
    id: Number(row.id),
    cardId: String(row.card_id),
    state: (["open", "signed", "declined", "expired", "closed"] as const).find((each) => each === row.state) ?? "closed",
    routine: row.routine === null ? undefined : String(row.routine),
    isChange: row.is_change === 1,
    schedule: parseSchedule(row.schedule),
    scopes: parseScopes(row.scopes),
    origin: row.origin === "run" ? "run" : "turn",
    work: String(row.work),
    thread: row.thread === null ? undefined : String(row.thread),
    expires: Number(row.expires),
    settledAt: row.settled_at === null ? undefined : Number(row.settled_at),
    inbox: row.inbox === "run" ? "run" : "turn",
    told: row.told === 1,
    record: String(row.record),
    sealed: blob(row.sealed),
    allowId: typeof row.allow_id === "string" ? row.allow_id : undefined,
    allowState: (["offered", "kept", "dropped"] as const).find((each) => each === row.allow_state),
    skills: parseHashes(row.skills),
    look: row.watch === 1,
    slot: slotOf(row.slot),
    paused: row.paused === 1,
  };
}

function readKept(row: Record<string, SqlStorageValue>): Kept {
  const needs = (["renewal", "deposit"] as const).find((each) => each === row.needs);
  return {
    routine: String(row.routine),
    root: blob(row.root),
    rootId: String(row.root_id),
    rootNbf: Number(row.root_nbf),
    exp: Number(row.exp),
    intent: blob(row.intent),
    intentId: String(row.intent_id),
    intentNbf: Number(row.intent_nbf),
    schedule: parseSchedule(row.schedule),
    scopes: parseEpochs(row.scopes),
    state: (["active", "paused", "stopping"] as const).find((each) => each === row.state) ?? "paused",
    next: row.next === null ? undefined : Number(row.next),
    needs,
    registered: row.registered === 1,
    record: String(row.record),
    sealed: blob(row.sealed),
    resignAt: typeof row.resign_at === "number" ? row.resign_at : undefined,
    lastDue: typeof row.last_due === "number" ? row.last_due : undefined,
    registerTries: typeof row.register_tries === "number" ? row.register_tries : 0,
    registerAt: typeof row.register_at === "number" ? row.register_at : undefined,
    registerRefused: typeof row.register_refused === "string" ? row.register_refused : undefined,
    allowId: typeof row.allow_id === "string" ? row.allow_id : undefined,
    skills: parseHashes(row.skills),
    look: row.watch === 1,
    slot: slotOf(row.slot),
  };
}

function slotOf(value: SqlStorageValue | undefined): DefaultSlot | undefined {
  return DEFAULT_SLOTS.find((each) => each === value);
}

/** The hashes a row's `skills` column holds, in order; undefined for none. */
function parseHashes(value: SqlStorageValue | undefined): string[] | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    // a column that isn't JSON reads as no skills, as a sealed value that doesn't open does, and the routines list still loads
    return undefined;
  }
  return Array.isArray(parsed) &&
    parsed.length > 0 &&
    parsed.length <= MAX_ROUTINE_SKILLS &&
    parsed.every((each) => typeof each === "string" && BODY_HASH.test(each))
    ? parsed
    : undefined;
}

function parseSchedule(value: SqlStorageValue | undefined): RoutineSchedule {
  const checked = checkSchedule(JSON.parse(String(value)));
  if (!checked.ok) {
    throw new Error("a kept schedule breaks its rules");
  }
  return checked.schedule;
}

function parseScopes(value: SqlStorageValue | undefined): RoutineScope[] {
  const parsed: unknown = JSON.parse(String(value));
  return Array.isArray(parsed) ? routineScopes.filter((scope) => parsed.includes(scope)) : [];
}

function parseEpochs(value: SqlStorageValue | undefined): ScopeEpoch[] {
  const parsed: unknown = JSON.parse(String(value));
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.flatMap((entry: unknown): ScopeEpoch[] => {
    const scope = typeof entry === "object" && entry !== null ? Reflect.get(entry, "scope") : undefined;
    const epoch = typeof entry === "object" && entry !== null ? Reflect.get(entry, "epoch") : undefined;
    return typeof scope === "string" && typeof epoch === "number" ? [{ scope, epoch }] : [];
  });
}

function blob(value: SqlStorageValue | undefined): Uint8Array {
  return value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array();
}

function buffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}
