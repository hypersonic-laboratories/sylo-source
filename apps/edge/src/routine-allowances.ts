// What a routine's run may do without asking (docs/specs/commands/v1.md, rules 155 to 157; crypto objects spec, rules 216 to 219). A
// consequential action a routine's run proposes is checked first against the allowances the person signed with the routine: the crypto core
// decides whether one covers it, given the uses counted here; a covered action has its use recorded durably, then its second step runs at
// once with no card. Anything else is proposed with its approval card as anywhere, and the run doesn't wait for it: its keys go when it ends,
// and the card's outcome reaches the conversation's next turn.
//
// Storage holds each use, content-free: the action object's id, the routine, its root intent's id, the allowance's index, the run and when.
// Uses older than a few days count toward no day, and go.

import { localMinutes } from "@sylo/call/dial-policy";
import { type ApprovedAction, holdsCard } from "@sylo/cli/approval";
import { CommandError } from "@sylo/cli/command";
import type { Outcome } from "@sylo/cli/command-line";
import type { Approvals, PendingApproval, PlacedAction, Proposal } from "@sylo/cli/context";
import { formatError } from "@sylo/cli/output";
import type { RoutineUses } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { allowanceKinds } from "@sylo/protocol/client/routine-allow";
import { approvedOf, asTape, CARRY_OUT_MS } from "./approvals.ts";
import { errorName, type Log, logEvent } from "./log.ts";
import type { HeadSource, SyloKeys } from "./sylo-keys.ts";
import { synced } from "./within.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS routine_allow_uses (
    action_id TEXT PRIMARY KEY,
    routine TEXT NOT NULL,
    intent_id TEXT NOT NULL,
    allowance INTEGER NOT NULL,
    run TEXT NOT NULL,
    at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS routine_allow_uses_by_allowance ON routine_allow_uses (intent_id, allowance, at);
`;

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const ROUTINE_ALLOW_TABLES = ["routine_allow_uses"] as const;

/** Uses older than this count toward no day in any zone, and go. */
const USES_KEPT_MS = 3 * 24 * 60 * 60_000;
/** How often the uses are counted again when another use came in between the count and the record; then the card settles it (rule 156). */
const RECOUNTS = 3;
const IDEM_BYTES = 16;

/** What a run gets of the action it said ran once before: never carried out twice (rule 156). */
const CARRIED_OUT_ALREADY = Object.freeze({
  code: "interrupted",
  message: "This action was carried out already, so it wasn't again.",
  hint: "Check whether it went through before proposing it again.",
});

export type AllowanceKeys = Pick<SyloKeys, "account" | "encodeAction" | "decodeObject" | "useKey" | "coversRoutineAction">;

export interface AllowanceHost {
  /** Where events go: Workers Logs, and your Sylo's record (client protocol, rule 166). Workers Logs alone when absent. */
  readonly log?: Log;
  readonly storage: DurableObjectStorage;
  readonly keys: AllowanceKeys;
  /** Where newer heads of the account's chain come from, for a root intent naming a head the pin hasn't reached. */
  readonly heads: HeadSource;
  now(): number;
}

/** The routine a run serves, as its allowances are checked: its root intent, its zone and its allowances object, if its root names one. */
export interface AllowedRoutine {
  readonly routine: string;
  readonly root: Uint8Array;
  readonly rootId: string;
  /** The schedule's zone, where a day starts at midnight (crypto objects spec, rule 216). */
  readonly tz: string;
  readonly allowances: Uint8Array | undefined;
}

/** Carries out an action's second step in the routine's run, with the use's idempotency key; an outcome, never a rejection but on abort. */
export type CarryOut = (command: string, action: ApprovedAction, key: string, signal: AbortSignal) => Promise<Outcome>;

/** What `record` made of a use: recorded, the action carried out already, or another use came in since the count. */
type Recorded = "recorded" | "twice" | "moved";

export class RoutineAllowances {
  readonly #host: AllowanceHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;

  constructor(host: AllowanceHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
  }

  /**
   * The approvals a routine's run reaches (`ctx.approvals`): an action one of the routine's allowances covers is carried out at once by
   * `carryOut`, its use recorded first; any other goes to `cards`, the usual approval card, which the run doesn't wait for.
   */
  approvalsFor(run: string, routine: () => AllowedRoutine | undefined, cards: Approvals, carryOut: CarryOut): Approvals {
    return {
      propose: async (proposal, signal) => {
        // An action that reaches no one else and pays nothing needs no allowance (commands spec, rule 37).
        if (!holdsCard(proposal)) {
          return cards.propose(proposal, signal);
        }
        const allowed = routine();
        const placed = allowed === undefined ? undefined : await this.#underAllowance(run, allowed, proposal, carryOut, signal);
        return placed ?? (await cards.propose(proposal, signal));
      },
    };
  }

  /** A routine forgotten, for a cancel, or the account purged: its uses go with it. */
  forget(routine?: string): void {
    if (routine === undefined) {
      this.#sql.exec("DELETE FROM routine_allow_uses");
    } else {
      this.#sql.exec("DELETE FROM routine_allow_uses WHERE routine = ?", routine);
    }
  }

  /**
   * Rule 155's check, before any card: the action placed with no card when an allowance covers it, or undefined when it opens its card after
   * all. A refusal of the core's, or a count that keeps moving, is a card too: the safe side.
   */
  async #underAllowance(
    run: string,
    routine: AllowedRoutine,
    proposal: Proposal,
    carryOut: CarryOut,
    signal: AbortSignal,
  ): Promise<PendingApproval | PlacedAction | undefined> {
    const kind = allowanceKinds.find((each) => each === proposal.kind);
    // An action the person asked to see on a card (`sylo mail send --edit`) is never placed, whatever an allowance covers.
    if (routine.allowances === undefined || kind === undefined || proposal.card === true) {
      return undefined;
    }
    const host = this.#host;
    const encoded = host.keys.encodeAction({
      ...asTape(proposal.members),
      kind,
      account: host.keys.account,
      run,
      idem: crypto.getRandomValues(new Uint8Array(IDEM_BYTES)),
      connection: proposal.connection,
    });
    const decoded = host.keys.decodeObject("allowances", routine.allowances);
    const listed = decoded.ok ? decoded.object.allow : undefined;
    if (!encoded.ok || !Array.isArray(listed)) {
      // The card's own path refuses an object the core won't encode, as it would anywhere.
      return undefined;
    }
    const command = `${proposal.namespace} ${proposal.action}`;
    const covered = await this.#covered(run, routine, { command, bytes: encoded.bytes, id: encodeBase64url(encoded.id) }, listed.length);
    if (covered === undefined) {
      return undefined;
    }
    this.#log("routine.allowed", { kind, allowance: covered });
    return { placed: true, under: "routine", result: await this.#carry(command, encoded.bytes, carryOut, signal) };
  }

  /**
   * Whether an allowance covers the action, and its use recorded and on disk when one does: the allowance's index, or undefined for a card.
   * Counted again when another use came in between the count and the record (rule 156).
   */
  async #covered(
    run: string,
    routine: AllowedRoutine,
    action: { readonly command: string; readonly bytes: Uint8Array; readonly id: string },
    allowances: number,
  ): Promise<number | undefined> {
    const host = this.#host;
    for (let count = 0; count < RECOUNTS; count++) {
      const since = this.#dayStart(routine.tz);
      const used = Array.from({ length: allowances }, (_, index): RoutineUses => this.#used(routine.rootId, index, run, since));
      const covered = await host.keys.coversRoutineAction(
        // A routine's run is work the person started, never outside content's (crypto objects spec, rule 218).
        {
          intent: routine.root,
          ...(routine.allowances === undefined ? {} : { allowances: routine.allowances }),
          action: action.bytes,
          command: action.command,
          used,
          started: "person",
        },
        host.heads,
      );
      if (!covered.ok) {
        this.#log("routine.allow_card", { why: covered.code });
        return undefined;
      }
      if (!covered.covers) {
        this.#log("routine.allow_card", { why: covered.why });
        return undefined;
      }
      const recorded = this.#record(routine, covered.allowance, run, action.id, used[covered.allowance] ?? { run: 0, day: 0 }, since);
      if (recorded === "twice") {
        throw new CommandError(CARRIED_OUT_ALREADY);
      }
      if (recorded === "recorded") {
        // The use is on disk before the second step can send anything (rule 156).
        await synced(host.storage);
        return covered.allowance;
      }
    }
    this.#log("routine.allow_card", { why: "moved" });
    return undefined;
  }

  /** The second step from the object it checked, with use 1's key (crypto objects spec, rule 219); what the run reads of it. */
  async #carry(command: string, bytes: Uint8Array, carryOut: CarryOut, signal: AbortSignal): Promise<string> {
    const approved = approvedOf(this.#host.keys, bytes);
    const key = encodeBase64url(this.#host.keys.useKey(approved.idem, 1));
    try {
      const outcome = await carryOut(command, approved.action, key, AbortSignal.any([signal, AbortSignal.timeout(CARRY_OUT_MS)]));
      return outcome.text;
    } catch (error) {
      this.#log("routine.allowed_cut", { error: errorName(error) });
      return formatError({
        code: "interrupted",
        message: "A restart or a lost answer cut this off, so it may or may not have taken effect.",
        hint: "Check whether it did before proposing it again.",
      });
    }
  }

  /** The uses under allowance `index` of root `rootId`: in run `run`, and since `since`, the start of the routine's day. */
  #used(rootId: string, index: number, run: string, since: number): RoutineUses {
    const row = this.#sql
      .exec(
        "SELECT sum(CASE WHEN run = ? THEN 1 ELSE 0 END) AS run, sum(CASE WHEN at >= ? THEN 1 ELSE 0 END) AS day FROM routine_allow_uses WHERE intent_id = ? AND allowance = ?",
        run,
        since,
        rootId,
        index,
      )
      .one();
    return { run: Number(row.run ?? 0), day: Number(row.day ?? 0) };
  }

  /**
   * Records a use in one step, before the action goes out, when the uses under its allowance are still `used`: so two actions at once can't
   * both take the last one (rule 156). An action whose id has a use already is `twice`, never carried out again.
   */
  #record(routine: AllowedRoutine, index: number, run: string, actionId: string, used: RoutineUses, since: number): Recorded {
    const now = this.#host.now();
    return this.#host.storage.transactionSync((): Recorded => {
      if (this.#sql.exec("SELECT 1 FROM routine_allow_uses WHERE action_id = ?", actionId).toArray().length > 0) {
        return "twice";
      }
      const counted = this.#used(routine.rootId, index, run, since);
      if (counted.run !== used.run || counted.day !== used.day) {
        return "moved";
      }
      this.#sql.exec(
        "INSERT INTO routine_allow_uses (action_id, routine, intent_id, allowance, run, at) VALUES (?, ?, ?, ?, ?, ?)",
        actionId,
        routine.routine,
        routine.rootId,
        index,
        run,
        now,
      );
      this.#sql.exec("DELETE FROM routine_allow_uses WHERE at < ?", now - USES_KEPT_MS);
      return "recorded";
    });
  }

  /** The start of the routine's day at now: midnight in its schedule's zone, to the minute; UTC's for a zone the runtime doesn't know. */
  #dayStart(zone: string): number {
    const now = this.#host.now();
    let minutes: number;
    try {
      minutes = localMinutes(zone, now);
    } catch {
      minutes = localMinutes("UTC", now);
    }
    return now - (now % 60_000) - minutes * 60_000;
  }
}
