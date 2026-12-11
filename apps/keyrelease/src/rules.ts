// What the per-person object decides at a redemption and a stamp, apart from the state it reads (docs/specs/key-release/v1.md, rules 14 to
// 22, 30 to 33, 53 and 54): the order of a redemption's checks and their codes, and the inactivity rule. The object gives each step's result
// as it gets there, so a later step's work (a fetch from the backend, an opened deposit) never runs once an earlier one refused.

/** How long after the newest stamp of a listed device a routine still runs (rule 22, provisional): 72 hours. */
export const INACTIVE_AFTER_MS = 259_200_000;
/** The most releases one occurrence takes: the first, and three new activations' (rule 15, provisional). */
export const RELEASES_PER_OCCURRENCE = 4;

/** A device's last-seen stamp: its id and when it was last in use (rule 21). */
export interface Stamp {
  readonly device: Uint8Array;
  readonly seen: number;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/** Rule 22: whether a device the chain's last head lists has a stamp seen after `now - 72 hours`. A device it no longer lists counts for nothing. */
export function active(stamps: readonly Stamp[], listed: readonly Uint8Array[], now: number): boolean {
  return stamps.some((stamp) => stamp.seen > now - INACTIVE_AFTER_MS && listed.some((device) => sameBytes(device, stamp.device)));
}

/** A scope's epoch, as an intent names one and a chain lists one. */
interface ScopeEpoch {
  readonly scope: string;
  readonly epoch: number;
}

/**
 * Rule 81: whether a redemption left out an epoch the intent names for being older than its scope's rotation epoch, at a chain that holds
 * the rotation. `floors` are the chain's rotation epochs, `named` the epochs the intent names and `releasable` those the redemption gives.
 * An epoch the last head dropped is left out too, and is not one of these.
 */
export function leftForRotation(floors: readonly ScopeEpoch[], named: readonly ScopeEpoch[], releasable: readonly ScopeEpoch[]): boolean {
  return named.some((scope) => {
    const floor = floors.find((each) => each.scope === scope.scope);
    return floor !== undefined && scope.epoch < floor.epoch && !releasable.some((given) => given.scope === scope.scope && given.epoch === scope.epoch);
  });
}

/** A step's result: `ok`, or the crypto objects spec's code it refused with. */
export type StepResult = "ok" | (string & {});

/** A root's kind: a routine's, a task's or a web intent's (rules 18 and 53). */
export type RootKind = "routine" | "task" | "web";

/**
 * What each step of rule 30 found, asked for in its order and only once every step before it passed. `kind` is the root's, known once the
 * intent verified; `due` and `active` are read only for a routine, the proof's check only for a web intent; the budget's facts only when no
 * kept receipt answers (rule 33).
 */
export interface RedeemSteps {
  /** Step 1: the activation key object (crypto objects rule 48). */
  readonly activation: () => StepResult;
  /** Step 2: the newest chain the backend serves, against the pin: `unavailable` when the backend couldn't be had. */
  readonly chain: () => Promise<StepResult>;
  /** Step 3: the intent, and a renewal's parent, in the background role. */
  readonly intent: () => Promise<StepResult>;
  readonly kind: () => RootKind;
  /** The occurrence the request asks for, or null. */
  readonly occurrence: number | null;
  /** Step 4: the due check (rule 12) of a routine's occurrence. */
  readonly due: () => StepResult;
  /** Whether the request carries a companion proof (rule 54). */
  readonly proofSent: boolean;
  /** Step 4: a web intent's companion proof, checked without a challenge (crypto objects spec, rule 118). */
  readonly proof: () => StepResult;
  /** Step 5: the inactivity rule (rule 22). */
  readonly active: () => boolean;
  /** Whether a receipt is kept for this root and occurrence (a task or a web intent: this activation) whose `aud` is this activation (rule 33). */
  readonly kept: () => boolean;
  /** Whether the occurrence was served before. */
  readonly known: () => boolean;
  /** The root's served occurrences; for a task or a web intent, its releases made. */
  readonly served: () => number;
  /** The root's `releases`. */
  readonly releases: () => number;
  /** The releases made for this occurrence. */
  readonly made: () => number;
  /** Steps 7 and 8: the deposit fetched and redeemed: `none`, `unavailable`, or the redemption's code. */
  readonly deposit: () => Promise<StepResult | "none" | "unavailable">;
  /** Step 9: how many scope epochs the redemption gave. */
  readonly left: () => number;
  /**
   * Step 9, from version 1.12: whether at least one epoch the deposit held was left out for being older than its scope's rotation epoch
   * (rule 81). Read only when none is left; a caller that leaves it out says none was.
   */
  readonly rotated?: () => boolean;
  /** Whether they include every one the kept receipt names. */
  readonly covered: () => boolean;
}

export type RedeemCode =
  | "invalid_request"
  | "activation_refused"
  | "chain_refused"
  | "home_account"
  | "intent_refused"
  | "invalid_schedule"
  | "not_an_occurrence"
  | "not_due"
  | "too_late"
  | "inactive"
  | "budget_exhausted"
  | "no_deposit"
  | "deposit_refused"
  | "nothing_released"
  | "rotated_epoch"
  | "companion_refused"
  | "unavailable";

export type RedeemDecision =
  | { readonly ok: true; readonly outcome: "release" | "retry" }
  | { readonly ok: false; readonly code: RedeemCode; readonly detail?: string };

const DUE_CODES = ["invalid_schedule", "not_an_occurrence", "not_due", "too_late"] as const;

function refuse(code: RedeemCode, detail?: string): RedeemDecision {
  return detail === undefined ? { ok: false, code } : { ok: false, code, detail };
}

// Step 4: a routine's occurrence, which must be asked for and due, and no proof; a task takes neither; a web intent takes no occurrence, and a
// proof that verifies (rule 54).
function occurrenceRefusal(steps: RedeemSteps): RedeemDecision | undefined {
  switch (steps.kind()) {
    case "task":
      return steps.occurrence === null && !steps.proofSent ? undefined : refuse("invalid_request");
    case "web": {
      if (steps.occurrence !== null || !steps.proofSent) {
        return refuse("invalid_request");
      }
      const proof = steps.proof();
      return proof === "ok" ? undefined : refuse("companion_refused", proof);
    }
    case "routine":
      return routineRefusal(steps);
  }
}

// Step 4 for a routine: its occurrence asked for and due, in the text's order, then no proof.
function routineRefusal(steps: RedeemSteps): RedeemDecision | undefined {
  if (steps.occurrence === null) {
    return refuse("invalid_request");
  }
  const due = steps.due();
  if (due !== "ok") {
    return refuse(DUE_CODES.find((code) => code === due) ?? "invalid_schedule");
  }
  return steps.proofSent ? refuse("invalid_request") : undefined;
}

// Step 6: a routine's served occurrences against `releases`, and one occurrence's releases against four; a task's or a web intent's releases
// against its own.
function budgetSpent(steps: RedeemSteps): boolean {
  if (steps.kind() !== "routine") {
    return steps.served() >= steps.releases();
  }
  return steps.known() ? steps.made() >= RELEASES_PER_OCCURRENCE : steps.served() >= steps.releases();
}

// Steps 1 to 3: the activation key object, the chain, the intent.
async function credentialsRefusal(steps: RedeemSteps): Promise<RedeemDecision | undefined> {
  const activation = steps.activation();
  if (activation !== "ok") {
    return refuse("activation_refused", activation);
  }
  const chain = await steps.chain();
  // A chain that verified and names a home: the Sylo lives on a computer, whose keeper releases (rule 61), so nothing is released here.
  if (chain === "home") {
    return refuse("home_account");
  }
  if (chain !== "ok") {
    return chain === "unavailable" ? refuse("unavailable") : refuse("chain_refused", chain);
  }
  const intent = await steps.intent();
  return intent === "ok" ? undefined : refuse("intent_refused", intent);
}

// Steps 7 to 9: the deposit fetched and redeemed, and what the redemption gave.
async function depositRefusal(steps: RedeemSteps): Promise<RedeemDecision | undefined> {
  const deposit = await steps.deposit();
  if (deposit === "none") {
    return refuse("no_deposit");
  }
  if (deposit === "unavailable") {
    return refuse("unavailable");
  }
  if (deposit !== "ok") {
    return refuse("deposit_refused", deposit);
  }
  if (steps.left() > 0) {
    return undefined;
  }
  return steps.rotated?.() === true ? refuse("rotated_epoch") : refuse("nothing_released");
}

/** Rule 30's order and rule 33's choice, over what each step finds: the first refusal that applies, or whether a kept receipt answers. */
export async function redeemCheck(steps: RedeemSteps): Promise<RedeemDecision> {
  const refused = await credentialsRefusal(steps);
  if (refused !== undefined) {
    return refused;
  }
  const occurrence = occurrenceRefusal(steps);
  if (occurrence !== undefined) {
    return occurrence;
  }
  if (steps.kind() === "routine" && !steps.active()) {
    return refuse("inactive");
  }
  const kept = steps.kept();
  if (!kept && budgetSpent(steps)) {
    return refuse("budget_exhausted");
  }
  return (await depositRefusal(steps)) ?? { ok: true, outcome: kept && steps.covered() ? "retry" : "release" };
}
