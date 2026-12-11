// A consequential action in two steps (docs/specs/commands/v1.md, rules 37 to 43): called, its handler proposes the action and sends nothing;
// once a device's approval of it passes, its second step carries out the approved object, decoded, and nothing else.
import type { ActionSpec, Call, DefinedCommand, FlagValues, FlagValuesOf } from "./command.ts";
import type { Approvals, PlacedAction } from "./context.ts";
import { allowedText, approvalText, placedText, preapprovedText, transcendedText } from "./output.ts";

/** The kinds of action object (crypto objects spec, rules 76, 162, 213 and 225). */
export const actionKinds = ["send", "event", "purchase", "delete", "share", "call", "app", "code"] as const;
export type ActionKind = (typeof actionKinds)[number];

/** A member's value in an action object: what the crypto core's canonical CBOR holds, bytes included. */
export type ActionValue = string | number | boolean | Uint8Array | readonly ActionValue[] | { readonly [name: string]: ActionValue };
export type ActionMembers = { readonly [name: string]: ActionValue };

/**
 * What a handler proposes: the action object's kind and that kind's members, built only from its flags and what it read to check them, and
 * the connection it acts through. The command line completes the object: `account`, `run`, `idem` and `connection` (rule 38).
 */
export interface ProposedAction {
  readonly kind: ActionKind;
  readonly members: ActionMembers;
  readonly connection: string;
  /**
   * Set when the person asked for the action to be written for them to edit (`sylo mail send --edit`): it opens its approval card whatever a
   * pre-approval or a routine's allowance would cover, and is not a member of the action object.
   */
  readonly card?: true;
  /**
   * Set when the action waits for the person although its kind need not (the reference action `sylo test send`, which tries approvals end to end): it
   * opens its card like a payment, unless a pre-approval or a routine's allowance covers it. Not a member of the action object.
   */
  readonly waits?: true;
  /**
   * Set when the action reaches other people although its kind need not (a calendar event that invites guests, an app tool that posts where
   * others read it): it then opens its card like a send. Not a member of the action object.
   */
  readonly toOthers?: true;
  /**
   * The people an action reaches when its object names none of them (a cancelled event's guests, whom the provider tells), read from the provider by the
   * item's id, never from flags. The desk holds them to the same rule as a message's recipients (rule 72). Not a member of the action object.
   */
  readonly reaches?: readonly string[];
  /**
   * An `app` action runs with no card only when its tool says outright that it reaches no one else (`reaches: "self"`): any `app` action that
   * does not carry this opens its card, so a tool that never declared where it reaches is held. Not a member of the action object.
   */
  readonly onlyYou?: true;
  /**
   * The people on the conversation a reply answers (a mail's thread), read from the provider by the id of the message answered, as lower-case plain addresses:
   * work limited by an outside read may still reply to them, since a mail client's Reply All would. Not a member of the action object, never from flags and never
   * from a message's text.
   */
  readonly thread?: readonly string[];
  /**
   * Whom Reply All would fill in for the message a reply answers, from the provider's headers on that message (never its text): the sender, or where it asked
   * answers to go, in `to`, and everyone else on its To and Cc in `cc`, not the person themselves. The desk prefills a reply's edit card with them. Not a member
   * of the action object and never from flags.
   */
  readonly replyAll?: { readonly to: readonly string[]; readonly cc: readonly string[] };
  /**
   * Set on a purchase that repeats one that ended at this time (epoch milliseconds): the person asked for another, or a routine's next day. The card says so on every device
   * (the client protocol, rule 1001). Not a member of the action object, and nothing signed: a hint to show, never read back as the amount or the shop.
   */
  readonly repeat?: number;
}

/**
 * How each kind of action behaves, in one table that holds every kind: adding a kind to `actionKinds` is a type error here until it is classified,
 * so a kind added later can never run with no thought (it would otherwise run at once and count as reaching no one).
 * `card`: it waits for the person whatever else is said. `reach`: `always` reaches other people, `guests` only when its members list guests or notify
 * them, `tool` unless its tool said outright that it reaches only the person, `marked` only when the proposal is marked as reaching people, `never`
 * reaches no one. A mark (`toOthers`) makes any of them reach people except a payment and a call, which are held to their own rules.
 */
type Reach = "always" | "guests" | "tool" | "marked" | "never";
const KINDS: Readonly<Record<ActionKind, { readonly card: boolean; readonly reach: Reach }>> = Object.freeze({
  send: { card: false, reach: "always" },
  event: { card: false, reach: "guests" },
  purchase: { card: true, reach: "never" },
  delete: { card: false, reach: "marked" },
  share: { card: false, reach: "always" },
  call: { card: true, reach: "never" },
  app: { card: false, reach: "tool" },
  code: { card: false, reach: "marked" },
});

/** What the table says of a kind; a kind it does not hold (a build newer than this table, a value from outside the types) fails closed: it reaches people and waits for no one. */
function traitsOf(kind: ActionKind): { readonly card: boolean; readonly reach: Reach } {
  return Object.hasOwn(KINDS, kind) ? KINDS[kind] : { card: false, reach: "always" };
}

/** Whether `kind` is in the table: the test that every kind of `actionKinds` is classified. */
export function classified(kind: ActionKind): boolean {
  return Object.hasOwn(KINDS, kind);
}

/** Whether an event's members list guests or notify them: such an event is a message to other people, whatever else the proposal says. */
function invitesGuests(members: ActionMembers | undefined): boolean {
  return members !== undefined && ((Array.isArray(members.attendees) && members.attendees.length > 0) || members.notify === true);
}

/**
 * Whether an action opens an approval card (docs/specs/commands/v1.md, rule 37): only a payment, a phone call (its envelope decides, rule 119),
 * and an action the person asked to see written out first (`card`, `sylo mail send --edit`) wait for the person. Everything else, a send to
 * other people included, runs now through the same second step an approved action takes: the person's rule is that Sylo asks about money and
 * Vault items alone.
 */
export function holdsCard(proposal: { readonly kind: ActionKind; readonly card?: true; readonly waits?: true }): boolean {
  return proposal.card === true || proposal.waits === true || traitsOf(proposal.kind).card;
}

/**
 * Whether an action that runs with no card reaches other people (a message, a share, a calendar event with guests, an app tool that posts where
 * others read it). It is carried out all the same; this only decides that the day's journal records it, that the model is told to say what it
 * did, since no card told the person, and that it counts toward the day's most and, after an outside read, goes only to people the person knows.
 */
export function reachesOthers(proposal: {
  readonly kind: ActionKind;
  readonly members?: ActionMembers;
  readonly toOthers?: true;
  readonly onlyYou?: true;
}): boolean {
  const { reach } = traitsOf(proposal.kind);
  if (reach === "never") {
    return false;
  }
  if (proposal.toOthers === true || reach === "always") {
    return true;
  }
  if (reach === "tool") {
    return proposal.onlyYou !== true;
  }
  return reach === "guests" && invitesGuests(proposal.members);
}

/** The action object a device approved, decoded: what the second step builds its request from, and nothing else (rule 40). */
export interface ApprovedAction {
  readonly kind: ActionKind;
  /** The kind's members, as the object holds them. */
  readonly members: ActionMembers;
  readonly connection: string;
  /** The turn or run that asked. */
  readonly run: string;
}

/** What the second step gets besides the approved object. */
export interface CarryOutCall<C> {
  readonly ctx: C;
  readonly signal: AbortSignal;
  /** The use's idempotency key (crypto objects spec, rule 79) in base64url: a provider that takes one gets it, so its retries stay one use. */
  readonly idempotencyKey: string;
}

export interface ConsequentialSteps<F, C> {
  /** Builds the action from the flags; sends nothing and changes nothing outside your Sylo. A failure is a `CommandError`, as any handler's. */
  propose(flags: F, call: Call<C>): Promise<ProposedAction>;
  /**
   * Carries the approved action out, once: the request it sends is built from `action` alone. A request that may have gone out before it failed
   * (a lost answer, a provider that takes no idempotency key) fails `interrupted`, never sent again.
   */
  carryOut(action: ApprovedAction, call: CarryOutCall<C>): Promise<string>;
  /**
   * What the command still owes once its call is answered, outside the action object: `placed` when the action was carried out in this call, false when its card
   * opened. Never part of what is approved or sent (rule 40); its line, when it gives one, follows the call's result.
   */
  followUp?(flags: F, call: Call<C>, placed: boolean): Promise<string | undefined>;
  /** Whether the call asked to be shown on its card first (`Command.shownFirst`), from its flags alone; absent when no call of the action asks so. */
  shownFirst?(flags: F): boolean;
}

/** A call's result with the follow-up's line after it, when there is one. */
function followed(result: string, line: string | undefined): string {
  return line === undefined || line === "" ? result : `${result}\n${line}`;
}

/** What the model reads before the pending line when the desk opened a card for a send the person did not ask to be sent (the commands spec, rule 72). */
export const NOT_SENT_LINE =
  "Not sent yet: the person has not asked for this to be sent, so it is on a card in the chat for them to check, edit and send. Tell them it is ready on the card; nothing went out.";

/** What the model reads when the desk left addresses off a reply's card: they are not on it, and the person may add them with a tap. */
export function leftOffLine(left: readonly string[]): string {
  return `Left off the card: ${left.join(", ")}. A reply goes to the people on its thread, so ${left.length === 1 ? "this address, which only the email's text names, is" : "these addresses, which only the email's text names, are"} not on it; the card offers ${left.length === 1 ? "it" : "them"} to the person to add.`;
}

/** The line the model reads of an action carried out with no card, by what let it go out. */
function placedLine(under: PlacedAction["under"]): (command: string, result: string) => string {
  if (under === "routine") {
    return allowedText;
  }
  if (under === "transcendence") {
    return transcendedText;
  }
  return under === "preapproval" ? preapprovedText : placedText;
}

/**
 * A consequential action whose call opens an approval card: the call's result is the pending line (rule 39), and its second step runs only
 * once a device approves the card, through `CommandLine.carryOut`. A call the person's Transcendence envelope covers is carried out at once
 * instead, with no card (rule 119), and the call's result is the `placed` line with the second step's; so is an action a routine's allowance
 * covers in that routine's run, with the `allowed` line (rule 155). `C`, the host's services, comes from the steps' own parameter types.
 */
export function defineConsequential<const D extends ActionSpec & { readonly gate: "consequential" }, C extends { readonly approvals: Approvals }>(
  definition: D,
  steps: ConsequentialSteps<FlagValuesOf<D>, C>,
): DefinedCommand<D, C> {
  return {
    definition,
    // The command line checked the flags against `definition` before calling, which is what makes the narrower type true.
    run: async (flags, call) => {
      const proposed = await steps.propose(flags as FlagValuesOf<D>, call);
      const pending = await call.ctx.approvals.propose({ namespace: definition.namespace, action: definition.action, ...proposed }, call.signal);
      const command = `${definition.namespace} ${definition.action}`;
      const flagValues = flags as FlagValuesOf<D>;
      if ("placed" in pending) {
        // An action that reaches no one else and pays nothing needed no approval: its result reads as any command's.
        const result = pending.under === "direct" ? pending.result : placedLine(pending.under)(command, pending.result);
        return followed(result, await steps.followUp?.(flagValues, call, true));
      }
      const left = pending.leftOff === undefined || pending.leftOff.length === 0 ? "" : `${leftOffLine(pending.leftOff)}\n`;
      call.cards?.push("approval");
      const line = `${pending.notSent === true ? `${NOT_SENT_LINE}\n` : ""}${left}${approvalText("pending")}`;
      return followed(line, await steps.followUp?.(flagValues, call, false));
    },
    carryOut: (action, call) => steps.carryOut(action, call),
    ...(steps.shownFirst === undefined ? {} : { shownFirst: (flags: FlagValues) => steps.shownFirst?.(flags as FlagValuesOf<D>) === true }),
  };
}
