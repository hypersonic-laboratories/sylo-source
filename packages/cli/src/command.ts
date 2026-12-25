// How a namespace's lane writes its actions: a definition (the spec's data) and a handler that gets the flags typed from that definition.
import type { ApprovedAction, CarryOutCall } from "./approval.ts";
import type { PageNoted } from "./context.ts";
import type { ActionDefinition, FlagDefinition, NamespaceDefinition } from "./definition.ts";
import type { WindowForm } from "./mac-window.ts";
import type { ModelError } from "./output.ts";
import type { PageForm } from "./page-diff.ts";
import type { ManualsRead } from "./run.ts";

type DeepReadonly<T> = T extends readonly (infer E)[] ? readonly DeepReadonly<E>[] : T extends object ? { readonly [K in keyof T]: DeepReadonly<T[K]> } : T;

/** An action definition as written in code: the spec's data, with readonly arrays so the literal types of its flags survive. */
export type ActionSpec = DeepReadonly<ActionDefinition>;
export type FlagSpec = DeepReadonly<FlagDefinition>;
export type NamespaceSpec = DeepReadonly<NamespaceDefinition>;

/** A flag's value as a handler gets it: a repeatable flag is a list (empty when absent), a switch is a boolean. */
export type FlagValue = string | number | boolean | readonly string[] | readonly number[];
export type FlagValues = { readonly [name: string]: FlagValue | undefined };

type ScalarOf<F> = F extends { readonly type: "integer" } ? number : F extends { readonly values: readonly (infer V)[] } ? V : string;

/** A flag that is required or has a default always has a value; any other single flag may be absent. */
export type FlagValueOf<F> = F extends { readonly type: "boolean" }
  ? boolean
  : F extends { readonly maxItems: number }
    ? readonly ScalarOf<F>[]
    : F extends { readonly required: true } | { readonly default: string | number }
      ? ScalarOf<F>
      : ScalarOf<F> | undefined;

type FlagsOf<D> = D extends { readonly flags: readonly (infer F)[] } ? F : never;

/** The flags a handler gets for definition `D`, `{ query: string; limit: number; site: readonly string[] }` and so on. */
export type FlagValuesOf<D> = { readonly [F in FlagsOf<D> as F extends { readonly name: infer N extends string } ? N : never]: FlagValueOf<F> };

/** A picture a command shows the model beside its text: a JPEG (a page), or a still WebP (a file's, rule 257), as base64. The model reads it in the same step as the text. */
export interface Picture {
  readonly mimeType: "image/jpeg" | "image/webp";
  readonly data: string;
}

/**
 * The kind of card a handler opened for the person to tap, which its answer's pending line names (the commands spec, rules 39 and 47): an approval, or
 * a routine to sign. Nothing of the call has happened yet.
 */
export type CardKind = "approval" | "routine";

/** What a command line offers: its actions, `<namespace> <action>`, and the Hub apps the person added, by their titles. */
export interface Offered {
  readonly actions: ReadonlySet<string>;
  readonly hubApps: readonly string[];
  /** The namespaces left out of the line as coming soon (phone calls while they are tested): said as coming, never as offered. */
  readonly soon?: ReadonlySet<string>;
}

/** What a handler gets besides its flags: the host's services, supplied per call, and the signal that aborts the run. */
export interface Call<C> {
  readonly ctx: C;
  readonly signal: AbortSignal;
  /**
   * The call's idempotency key, when the host runs it durably: the same each time a resumed run repeats the call, which the host already runs
   * at most once. A consequential handler passes it on to whatever it reaches outside, so that side acts once too.
   */
  readonly key?: string;
  /** The manuals this run has read, for a handler that keeps a manual rule of its own (rule 148: an app's tool). */
  readonly manuals?: ManualsRead;
  /**
   * The help page of a command of this build's catalogue, as `sylo help <namespace> <action>` prints it, or undefined for a command it does not have.
   * Made from definitions alone, so it holds nothing about the person or from outside; `sylo skill read` puts the pages of the commands a skill uses
   * after the skill's body.
   */
  readonly manualOf?: (namespace: string, action: string) => string | undefined;
  /**
   * What the command line this call runs on offers the person: its actions as `<namespace> <action>`, and the titles of the Hub apps they added. Made from
   * the line alone (the build, their linked Mac, the apps they added), never from words: `sylo about show` says what your Sylo can do from it.
   */
  readonly offered?: Offered;
  /** Where a handler puts the pictures its answer shows: they reach the model beside the text, once, and are not kept with the call's record. */
  readonly pictures?: Picture[];
  /** Where a handler puts what rides beside a page it answers with, for the loop (the commands spec, rule 255): not shown, and not kept with the call's record. */
  readonly pages?: PageForm[];
  /** Where a handler puts the form of a Mac window it answers with (`mac-state`, rule 258), for the loop: not shown, and not kept with the call's record. */
  readonly windows?: WindowForm[];
  /** Where a web search, a page read and the browser's reading put the pages they saw (address and title): they ride on the result's details, for the sources named under a reply. */
  readonly sources?: PageNoted[];
  /**
   * Where the handler that opened a card marks it, for the loop: the call waits on the person's tap, whatever lines its answer has before the pending one. Only
   * the handler that made the card marks it, so no words of an answer, the model's or from outside, ever pass for a card.
   */
  readonly cards?: CardKind[];
  /**
   * Tells the host's error tracker of an error of ours that the handler answers in its own words (a step of `sylo mac do` after others were done): the call still
   * answers. Absent where nothing tracks errors.
   */
  readonly failed?: (error: unknown) => void;
}

/**
 * Runs an action. The flags have passed every check of its definition; the text it returns is limited to the action's output limits before the
 * model sees it. A failure the model should see is a thrown `CommandError`; anything else becomes `internal_error`.
 */
export type Handler<F, C> = (flags: F, call: Call<C>) => Promise<string>;

export interface Command<C> {
  readonly definition: ActionSpec;
  // A method, so a handler typed for its own flags fits: method parameters compare both ways. The command line calls it only with flags it has
  // checked against `definition`, which is what makes the narrower type true.
  run(flags: FlagValues, call: Call<C>): Promise<string>;
  /**
   * A consequential action's second step, which `defineConsequential` gives: `run` then only proposes, and its result is the pending line. A write that asks first
   * in some work alone has one too (`sylo people tell`, rule 280).
   */
  carryOut?(action: ApprovedAction, call: CarryOutCall<C>): Promise<string>;
  /**
   * Where a call of this action goes instead, when what it names is something another action reaches (a coding session behind a task's id, `sylo task steer`): the
   * command line re-enters the target as that action, so the target's gate, approval, words rules, taint and refusals all apply and this action's own handler never
   * runs. Undefined: this action runs itself. Read once; a route is never followed twice.
   */
  route?(flags: FlagValues, ctx: C, offset: number): Promise<Route | undefined>;
  /**
   * The longest this call runs, in ms, when nothing it does waits on the person: what a run the person waits on may hold for it before it tells them it is still
   * going (`sylo mac` with `mac-state`, which looks after it acts). Undefined: the host's own hold for such a command.
   */
  holdMs?(flags: FlagValues): number;
  /**
   * Whether this call asked to be shown to the person on its card first, as `mail send --edit` does, read from its flags alone and never from any text:
   * content-free, for the command line's outcome (`Outcome.shownFirst`) and the logs. Undefined: no call of this action asks so.
   */
  shownFirst?(flags: FlagValues): boolean;
  /**
   * An action of one of the person's apps that only reads as a fact of our own code, never on the app's word: what it runs is ours, or the host gives the app nothing to
   * keep, change or send anything with (`CommandLine.appReads`). Absent for an app's action whose `read` is only what its manifest says, whatever its `gate`.
   */
  readonly onlyReads?: true;
}

/** A call of one action carried out as another's (`Command.route`): the target as `<namespace> <action>`, the words its flags are read from, and the text mended after. */
export interface Route {
  readonly action: string;
  readonly words: readonly string[];
  /** Mends the target's answer so it speaks of the action the model called (its own id, its own read-on line). */
  readonly rewrite?: (text: string) => string;
}

/** A command that keeps its definition's literal type, so `FlagValuesOf<typeof command.definition>` names its handler's flags. */
export interface DefinedCommand<D extends ActionSpec, C> extends Command<C> {
  readonly definition: D;
}

export interface Namespace<C> {
  readonly definition: NamespaceSpec;
  readonly commands: readonly Command<C>[];
  /** A Hub tool app the person added: the prompt's index names it in the one bounded line all such apps share (`hubAppsLine`), not a line of its own. */
  readonly hub?: true;
  /** The app's title as the Hub lists it, as data: what a step says it is using (`CommandLine.hubAppTitle`), never read back out of the summary's words. */
  readonly hubTitle?: string;
  /**
   * The prompt names it in a part of its own (core memory's names `sylo memory`), so the index the prompt carries gives it no line of its own and the prefix
   * pays nothing for it. `sylo help` still lists it.
   */
  readonly namedElsewhere?: true;
}

/** `C`, the host's services, comes from the type the handler gives its second parameter: `async (flags, call: Call<Services>) => ...`. */
export function defineCommand<const D extends ActionSpec, C = unknown>(definition: D, handler: Handler<FlagValuesOf<D>, C>): DefinedCommand<D, C> {
  return { definition, run: handler };
}

/** A command whose call may be carried out as another action's (`Command.route`). */
export function defineRouted<const D extends ActionSpec, C = unknown>(
  definition: D,
  handler: Handler<FlagValuesOf<D>, C>,
  route: (flags: FlagValuesOf<D>, ctx: C, offset: number) => Promise<Route | undefined>,
): DefinedCommand<D, C> {
  return { definition, run: handler, route: route as NonNullable<Command<C>["route"]> };
}

export function defineNamespace<C>(definition: NamespaceSpec, commands: readonly Command<C>[]): Namespace<C> {
  return { definition, commands };
}

/**
 * A handler's refusal of a call whose manual this run hasn't read (rule 148): `text` is the `help_required` error and the manual after it,
 * which the command line gives as it is, as it gives rule 27's.
 */
export class ManualRequired extends Error {
  readonly text: string;

  constructor(text: string) {
    super("command refused: help_required");
    this.name = "ManualRequired";
    this.text = text;
  }
}

/**
 * A failure a handler reports to the model, such as `not_found` or `not_connected`. Its message and hint follow the error rules: our own words,
 * catalogue names and numbers, never a value the model typed, an outside response, the person's data or a credential.
 */
export class CommandError extends Error {
  readonly error: ModelError;
  /**
   * The Connect cards the refusal owes the person (client protocol, rule 291), by the names the cards take: the run keeps them, so the reply that answers
   * them ends with each card, written by the loop and never left to the model. Catalogue names only, never a word of the person's.
   */
  readonly owes: readonly string[];

  constructor(error: ModelError, options?: ErrorOptions & { readonly owes?: readonly string[] }) {
    super(`command failed: ${error.code}`, options);
    this.name = "CommandError";
    this.error = error;
    this.owes = options?.owes ?? [];
  }
}

/**
 * A refusal that also shows something after its error, such as the window as it is now when a press was refused for an older look's number: still a refusal to
 * the host (nothing was done), its error first and `text` after it, which is our own words and content the command marked and fenced as it marks any read.
 */
export class RefusalWithText extends CommandError {
  readonly text: string;

  constructor(error: ModelError, text: string, options?: ErrorOptions) {
    super(error, options);
    this.name = "RefusalWithText";
    this.text = text;
  }
}
