// The `sylo` command line: a checked catalogue of namespaces and their handlers, and `execute`, which reads one command line and answers it with
// a help page, an error or the handler's limited result. Errors are checked in the spec's order: syntax, namespace, action, the manual rule, flags.

import type { ApprovedAction } from "./approval.ts";
import type { CommandGate } from "./autonomy.ts";
import { checkCatalog, type DefinitionErrorCode } from "./check.ts";
import {
  type ActionSpec,
  type CardKind,
  type Command,
  CommandError,
  type FlagValues,
  ManualRequired,
  type Namespace,
  type Offered,
  type Picture,
  RefusalWithText,
  type Route,
} from "./command.ts";
import type { PageNoted } from "./context.ts";
import { type ActionDefinition, type Catalog, isHidden } from "./definition.ts";
import { fenceOutside, withoutMarkers } from "./fence-outside.ts";
import { type CommandFailure, givesPrimary, manualHint, readFlags, typedName } from "./flags.ts";
import { actionHelp, help, helpIndex, refusal } from "./help.ts";
import type { WindowForm } from "./mac-window.ts";
import { cutError, FormatError, formatError, KEEP_CHARS, keptOutput, limitOutput, type ModelError } from "./output.ts";
import type { PageForm } from "./page-diff.ts";
import { MAX_COMMAND_LENGTH, quote as quoteWord, type SyntaxProblem, stoppedAt, tokenize } from "./parse.ts";
import type { ManualsRead } from "./run.ts";
import { listWords, suggest } from "./suggest.ts";
import { NAME } from "./text.ts";

/** A catalogue that breaks the spec: the command line refuses to start rather than show the model a page or schema that's wrong. */
export class CatalogError extends Error {
  readonly code: DefinitionErrorCode;
  readonly path: string;

  constructor(code: DefinitionErrorCode, path: string) {
    super(`the command catalogue breaks the spec at ${path}: ${code}`);
    this.name = "CatalogError";
    this.code = code;
    this.path = path;
  }
}

export interface ExecuteContext<C> {
  /** The manuals this run has read; one per run. */
  readonly manuals: ManualsRead;
  /** The host's services, handed to the handler. */
  readonly ctx: C;
  readonly signal: AbortSignal;
  /** The call's idempotency key, when the host gives one: the handler gets it as `call.key`. */
  readonly key?: string;
  /** Hears of a handler's unexpected failure, which the model sees only as `internal_error`; for the host's own error tracker. */
  readonly onInternalError?: (error: unknown, action: string) => void;
  /**
   * The person's autonomy level at the gate (commands spec, rules 72 to 75): asked about every action once its checks passed, before its
   * handler; what it refuses runs nothing. Absent, every action runs as at `proactive`.
   */
  readonly gate?: CommandGate;
}

export interface CarryOutContext<C> {
  readonly ctx: C;
  readonly signal: AbortSignal;
  /** The use's idempotency key in base64url (crypto objects spec, rule 79). */
  readonly idempotencyKey: string;
  readonly onInternalError?: (error: unknown, action: string) => void;
}

export interface Outcome {
  /** What the model sees: the result, a help page or an error. */
  readonly text: string;
  /** The error's code, or undefined when the command ran or printed help. */
  readonly error: string | undefined;
  /** `<namespace> <action>` when the command named an action, for content-free logs and counts. */
  readonly action: string | undefined;
  /**
   * The words a refused call typed, up to the one that failed, for a refusal that names no action (an unknown namespace, an unknown action) or
   * one that names a flag the action does not have (`unknown_flag`): `mial`, `mail sned`, `doc show --format`. Each word is a catalogue-shaped
   * name or `_`, at most `ATTEMPT_MAX` characters in all: never a flag's value or any quoted text. For logs and counts.
   */
  readonly attempted?: string;
  /**
   * Present when the action's handler was called, whether it answered or failed: absent when the command line refused the call before it
   * (syntax, an unknown name, the manual rule, a flag) or printed help. Content-free, for logs and counts.
   */
  readonly ran?: true;
  /** The call made an offer the reply will show, which is no work done. Set by the host that watched the offer desk, never from the answer's words. */
  readonly offered?: true;
  /** Present when the text carries a manual or an action list beside its error (rules 27 and 37): the call printed help too, though it was refused. */
  readonly manual?: true;
  /** The pictures the answer shows beside its text, such as a look at a page. The model reads them once; a record of the call keeps none. */
  readonly pictures?: readonly Picture[];
  /** Where the page the answer holds is, and the changes that may stand for its lines (the commands spec, rule 255), for the loop alone. */
  readonly page?: PageForm;
  /** The Mac window the answer shows (`mac-state`, rule 258), set by the command alone, for the loop's trim of earlier windows. */
  readonly window?: WindowForm;
  /** The pages the answer's command saw (a search's listing, a page read), for the loop alone: addresses and titles, kept with the result's details. */
  readonly pages?: readonly PageNoted[];
  /** The card the action's handler opened (`Call.cards`), which waits on the person's tap: set by that handler alone, never read from the answer's words. */
  readonly card?: CardKind;
  /**
   * Present when the call asked to be shown to the person on its card first (`Command.shownFirst`: mail send's --edit), read from its parsed flags
   * whatever it ended in: one the environment stopped before any card (no mailbox connected) asked for a card all the same. Content-free, for logs and counts.
   */
  readonly shownFirst?: true;
}

function pageOf(page: PageForm | undefined): { readonly page?: PageForm } {
  return page === undefined ? {} : { page };
}

function seenOf(pages: readonly PageNoted[]): { readonly pages?: readonly PageNoted[] } {
  return pages.length === 0 ? {} : { pages };
}

function windowOf(window: WindowForm | undefined): { readonly window?: WindowForm } {
  return window === undefined ? {} : { window };
}

function cardOf(card: CardKind | undefined): { readonly card?: CardKind } {
  return card === undefined ? {} : { card };
}

/** How an action's call ended, as the host that hears answers (`AnswersHeard`) is told: the text is what the model reads. */
export interface ActionAnswer {
  readonly namespace: string;
  readonly action: string;
  /** The flags the action read: the same object its gate was given. */
  readonly flags: FlagValues;
  /** Its handler was called (it answered or failed); false when the gate or the command line refused it first. */
  readonly ran: boolean;
  /** It ended in an error: a handler that was called and failed, or a refusal. Absent for a command that answered. */
  readonly failed?: true;
  readonly text: string;
  /** The answer shows pictures beside its text, which the text does not carry. */
  readonly pictures: boolean;
  /** Those pictures, as the model reads them, for a host that keeps a record of what the model read (the check of who asked is shown them too). */
  readonly shown?: readonly Picture[];
}

/** A context that wants to hear how each action ended, for a host's record of what the model read; the command line asks the context it is given. */
export interface AnswersHeard {
  readonly answered?: (answer: ActionAnswer) => void;
}

/** A result the command line asks to have kept whole: the action that made it and its text, before any limit. */
export interface WholeResult {
  readonly namespace: string;
  readonly action: string;
  /** The flags the action read: the same object its gate was given. */
  readonly flags: FlagValues;
  readonly text: string;
}

/**
 * A context that keeps results whole (an account's work folder): a result over `KEEP_CHARS` is handed to `keep`, which answers the id it is kept under, and
 * the model then reads the head of it and the way to read the rest (`keptOutput`). Absent, or answering undefined, the result is limited as it always was.
 * It never sees a paged action's result, a two-step action's, or an error.
 */
export interface KeepsWhole {
  readonly keep?: (whole: WholeResult) => Promise<string | undefined>;
}

/** Which action a handler is running, as the host that hears runs (`RunsHeard`) is told: never its flags. */
export interface ActionRun {
  readonly namespace: string;
  readonly action: string;
}

/**
 * A context that wants to hear when an action's handler starts and when it ends, however it ends: what the host knows to be in flight, for a command
 * a turn went on without. The command line asks the context it is given; `running` returns what to call at the handler's end.
 */
export interface RunsHeard {
  readonly running?: (run: ActionRun) => () => void;
}

function hearingRuns(ctx: unknown): ((run: ActionRun) => () => void) | undefined {
  const heard = typeof ctx === "object" && ctx !== null ? (ctx as RunsHeard).running : undefined;
  return typeof heard === "function" ? heard.bind(ctx) : undefined;
}

function keepingWhole(ctx: unknown): ((whole: WholeResult) => Promise<string | undefined>) | undefined {
  const keeps = typeof ctx === "object" && ctx !== null ? (ctx as KeepsWhole).keep : undefined;
  return typeof keeps === "function" ? keeps.bind(ctx) : undefined;
}

/** A context in a mode with no gates, which wants what an action hands the model from outside fenced (`fenceOutside`); the command line asks the context it is given. */
export interface FencesOutside {
  readonly fencesOutside?: (action: { readonly namespace: string; readonly action: string; readonly gate: string }) => boolean;
}

function fencingOutside(ctx: unknown): ((action: { readonly namespace: string; readonly action: string; readonly gate: string }) => boolean) | undefined {
  const fences = typeof ctx === "object" && ctx !== null ? (ctx as FencesOutside).fencesOutside : undefined;
  return typeof fences === "function" ? fences.bind(ctx) : undefined;
}

function hearingAnswers(ctx: unknown): ((answer: ActionAnswer) => void) | undefined {
  const heard = typeof ctx === "object" && ctx !== null ? (ctx as AnswersHeard).answered : undefined;
  return typeof heard === "function" ? heard.bind(ctx) : undefined;
}

interface Entry<C> {
  readonly definition: ActionDefinition;
  readonly command: Command<C>;
}

const NOT_SYLO: CommandFailure = { code: "invalid_syntax", message: "A command starts with sylo.", hint: "Write one command, such as sylo help." };
// A page is long and quotes its subject, so a model writes it in whichever quotes come to hand, and a line shell-like in its rules fails on the first
// `$` in double quotes (a price, "$10,000": a page about money is the one most likely to have one), on a backtick, or on a straight apostrophe in single
// ones, which closes the quote early so that the rest of the page fails as a stray `;`, `(` or `$`. Its text is mended here instead (`mendPageText`).
const WRITES_DOC = /^\s*sylo\s+doc\s+write\b/u;
// `--text` and the quote that opens its value, with everything before them.
const PAGE_TEXT_OPEN = /^(\s*sylo\s+doc\s+write\b(?:(?!--text)[\s\S])*--text(?:\s+|=))(['"])/u;
// What may follow the text's closing quote: more flags, each with a plain value or none.
const PAGE_FLAGS_AFTER = /^(?:\s+--[a-z][a-z-]*(?:(?:\s+|=)(?:"[^"\n]*"|'[^'\n]*'|[^\s'"]+))?)*\s*$/u;

/**
 * A page write whose text would not read, written the way the text was meant: the text, whichever quote it was in, is one single-quoted string,
 * where every character is itself, and each straight apostrophe in it is the curly ’ the page's house style asks for. The text ends at the first
 * closing quote that only flags follow, so the flags after it stay. undefined where the line has no text to mend, or where the text's quote is
 * never closed.
 */
export function mendPageText(command: string): string | undefined {
  const open = command.match(PAGE_TEXT_OPEN);
  const head = open?.[1];
  const quote = open?.[2];
  if (head === undefined || quote === undefined) {
    return undefined;
  }
  const rest = command.slice(head.length + 1);
  let close = rest.length;
  for (let at = rest.indexOf(quote); at !== -1; at = rest.indexOf(quote, at + 1)) {
    // The first closing quote that only flags follow ends the text: a quote inside it is followed by more words, and `\"` is no closing quote.
    if (!(quote === '"' && rest.charAt(at - 1) === "\\") && PAGE_FLAGS_AFTER.test(rest.slice(at + 1))) {
      close = at;
      break;
    }
  }
  // A quote never closed is a page cut off, or one whose quote was forgotten: writing it (or appending it to a page that stands) would keep a
  // truncated page, so the line is refused as it came and the page is written again whole.
  if (close === rest.length) {
    return undefined;
  }
  const body = quote === '"' ? rest.slice(0, close).replace(/\\(["\\$`])/gu, "$1") : rest.slice(0, close);
  const after = rest.slice(close + 1);
  return `${head}'${body.replaceAll("'", "’")}'${after}`;
}

/** The page write `command` is meant to be, when it is one that needs mending and mending changes it. */
function mendedPage(command: string): string | undefined {
  const mended = WRITES_DOC.test(command) ? mendPageText(command) : undefined;
  return mended === command ? undefined : mended;
}

const DOC_QUOTE = {
  message: "The page text didn't read: a quote in it closed early, or a $ or backtick was taken for code.",
  hint: "Put all the text in single quotes, every apostrophe written as ’ (Blind’s). Write it again.",
} as const;

/**
 * The answer to a page write that does not read: the way to write a page's text when the line stops inside it (the value of `--text`, or a word
 * after it with no other flag between, as text left unquoted runs on), else what stopped it where it did, as for any line. A title with a `&` or a
 * `(` told to quote the text was written again with the text changed, and failed the same way until the third time said so.
 */
function pageSyntax(command: string, problem: SyntaxProblem): { readonly message: string; readonly hint: string } {
  return WRITES_DOC.test(command) && stopsInPageText(command) ? DOC_QUOTE : SYNTAX[problem];
}

function stopsInPageText(command: string): boolean {
  const stopped = stoppedAt(command);
  // A stop right after a closing quote, whatever stopped the line there, comes after text that was whole: what follows it is a second command, as on any line.
  if (stopped === undefined || closesBefore(command, stopped.at)) {
    return false;
  }
  // The flag the word the line stops in belongs to: that word, when it is a flag, else the last flag before it.
  const flag = stopped.word?.startsWith("--") === true ? stopped.word : stopped.before.findLast((word) => word.startsWith("--"));
  return flag === "--text" || flag?.startsWith("--text=") === true;
}

/**
 * Whether a quote closes just before `at`, spaces and tabs aside. The line is outside quotes there, so the quote closes one, unless a backslash before it may
 * make it a plain character: then it is not taken for a closing one, and the answer is as it was.
 */
function closesBefore(command: string, at: number): boolean {
  const before = command.slice(0, at).replace(/[ \t]+$/u, "");
  return (before.endsWith("'") || before.endsWith('"')) && before.at(-2) !== "\\";
}

const INTERNAL: ModelError = { code: "internal_error", message: "The command failed unexpectedly." };
const ONE_COMMAND = "Run one command per call.";

const SYNTAX: Readonly<Record<SyntaxProblem, { readonly message: string; readonly hint: string }>> = {
  too_long: { message: `The command is longer than ${MAX_COMMAND_LENGTH} characters.`, hint: "Shorten the longest values." },
  malformed: { message: "The command isn't well-formed text.", hint: "Write it again as plain text." },
  control_character: {
    message: "The command holds a control character where none is allowed.",
    hint: "Outside quotes only spaces and tabs separate words; inside quotes any character but NUL is allowed.",
  },
  line_break: { message: "A line break outside quotes starts a second command.", hint: `${ONE_COMMAND} Put text with line breaks in quotes.` },
  unclosed_quote: { message: "A quote isn't closed.", hint: "Close every quote you open; put text with an apostrophe in double quotes." },
  trailing_escape: { message: "The command ends with a backslash.", hint: "Put text with a backslash in single quotes." },
  pipe: { message: "Pipes (|) aren't supported.", hint: `${ONE_COMMAND} Narrow its output with the action's own flags.` },
  and_or: { message: "Chaining commands with && or || isn't supported.", hint: ONE_COMMAND },
  separator: { message: "Command separators (;) aren't supported.", hint: ONE_COMMAND },
  background: { message: "Background jobs (&) aren't supported.", hint: "Put a value with & in quotes, such as a web address." },
  redirect: { message: "Redirects (< and >) aren't supported.", hint: "Put a value with < or > in quotes." },
  subshell: { message: "Parentheses outside quotes aren't supported.", hint: "Put a value with ( or ) in quotes." },
  substitution: { message: "Command substitution ($( )) isn't supported.", hint: `${ONE_COMMAND} Pass each value directly.` },
  backtick: { message: "Backticks (`) outside single quotes aren't supported.", hint: "Put text with a backtick in single quotes." },
  variable: { message: "Variables ($) aren't supported.", hint: "Put text with $ in single quotes, such as '$20'." },
  glob: { message: "Wildcards (*, ? and [) outside quotes aren't supported.", hint: "Put a value with *, ? or [ in quotes, such as a web address." },
  braces: { message: "Braces ({ and }) outside quotes aren't supported.", hint: "Put a value with braces in quotes." },
  tilde: { message: "A tilde (~) outside quotes isn't supported.", hint: "Put a value with ~ in quotes." },
  comment: { message: "A word starting with # outside quotes would be a comment.", hint: "Put a value starting with # in quotes." },
};

/** Holds only catalogue data and handlers, nothing about a person: one instance can serve every Durable Object in an isolate. */
export class CommandLine<C> {
  /** The checked catalogue: the source of every help page and flag schema. */
  readonly catalog: Catalog;
  readonly #actions: ReadonlyMap<string, Entry<C>>;
  readonly #namespaces: ReadonlyMap<string, readonly string[]>;
  /** The namespaces whose actions run here; every one when absent. */
  readonly #held: ReadonlySet<string> | undefined;
  /** A consequential action runs only once its manual has been read (rule 27); false where a loop mode lifts that (`withoutManualGate`). */
  readonly manualsFirst: boolean;
  /** What this line knows of the Hub's tool apps: the ones the person added (in the order they were added: the prompt's index gives them one bounded line, `hubAppsLine`), their titles, and the ones the Hub lists that they do not have. */
  readonly #hub: HubFacts;
  /** The namespaces left out as coming soon, each with what a line naming one answers in place of `unknown_namespace`. */
  readonly #soon: ReadonlyMap<string, CommandFailure>;
  /** `offered()`, made once: a line never changes. */
  #offered: Offered | undefined;

  private constructor(
    catalog: Catalog,
    actions: ReadonlyMap<string, Entry<C>>,
    held?: ReadonlySet<string>,
    manualsFirst = true,
    hub: HubFacts = NO_HUB,
    soon: ReadonlyMap<string, CommandFailure> = NO_SOON,
  ) {
    this.catalog = catalog;
    this.#hub = hub;
    this.#soon = soon;
    this.#actions = actions;
    this.#held = held;
    this.manualsFirst = manualsFirst;
    this.#namespaces = new Map(
      catalog.namespaces.map((namespace) => [
        namespace.name,
        catalog.actions.filter((action) => action.namespace === namespace.name).map((action) => action.action),
      ]),
    );
  }

  /**
   * Checks the catalogue the namespaces make (every rule of the commands spec, and that each example reads cleanly against its own action),
   * and throws `CatalogError` at the first problem.
   */
  static build<T>(namespaces: readonly Namespace<T>[], options: { readonly soon?: ReadonlyMap<string, CommandFailure> } = {}): CommandLine<T> {
    const commands = namespaces.flatMap((namespace) => namespace.commands);
    const checked = checkCatalog({
      namespaces: namespaces.map((namespace) => namespace.definition),
      actions: commands.map((command) => command.definition),
    });
    if (!checked.ok) {
      throw new CatalogError(checked.error.code, checked.error.path);
    }
    const actions = new Map<string, Entry<T>>();
    let index = 0;
    for (const namespace of namespaces) {
      for (const command of namespace.commands) {
        const definition = checked.value.actions[index];
        if (definition === undefined || definition.namespace !== namespace.definition.name) {
          throw new CatalogError("undefined_namespace", `$.actions[${index}].namespace`);
        }
        checkExamples(definition, index);
        actions.set(`${definition.namespace} ${definition.action}`, { definition, command });
        index++;
      }
    }
    return new CommandLine(
      checked.value,
      actions,
      undefined,
      true,
      {
        added: namespaces.filter((namespace) => namespace.hub === true).map((namespace) => namespace.definition.name),
        titles: new Map(
          namespaces.flatMap((namespace) =>
            namespace.hub === true && namespace.hubTitle !== undefined ? [[namespace.definition.name, namespace.hubTitle] as const] : [],
          ),
        ),
        away: new Map(),
        elsewhere: namespaces.filter((namespace) => namespace.namedElsewhere === true).map((namespace) => namespace.definition.name),
      },
      new Map([...(options.soon ?? [])].filter(([name]) => !namespaces.some((namespace) => namespace.definition.name === name))),
    );
  }

  /**
   * This command line held to `namespaces`, for a run that may do only what they do: the same catalogue, index and help pages, and every
   * other namespace's action refused with `not_allowed` before its handler is reached, whatever its flags. Held to none, it keeps the same
   * catalogue and index for the prompt, and refuses every line, a help page's included.
   */
  heldTo(namespaces: readonly string[]): CommandLine<C> {
    const held = namespaces.filter((name) => this.#namespaces.has(name) && this.#held?.has(name) !== false);
    return new CommandLine(this.catalog, this.#actions, new Set(held), this.manualsFirst, this.#hub, this.#soon);
  }

  /**
   * This command line with only `namespaces` in it, for a run that is to know of no others: its catalogue, index and help pages list only them,
   * and a line naming any other is an unknown namespace. A held line stays held; narrowed to none, it refuses every line, as held to none does.
   */
  narrowedTo(namespaces: readonly string[]): CommandLine<C> {
    const kept = new Set(namespaces.filter((name) => this.#namespaces.has(name)));
    const catalog: Catalog = {
      namespaces: this.catalog.namespaces.filter((namespace) => kept.has(namespace.name)),
      actions: this.catalog.actions.filter((action) => kept.has(action.namespace)),
    };
    const actions = new Map([...this.#actions].filter(([, entry]) => kept.has(entry.definition.namespace)));
    if (kept.size === 0) {
      return new CommandLine(catalog, actions, new Set(), this.manualsFirst, this.#hub, this.#soon);
    }
    const held = this.#held === undefined ? undefined : new Set([...this.#held].filter((name) => kept.has(name)));
    return new CommandLine(catalog, actions, held, this.manualsFirst, this.#hub, this.#soon);
  }

  /**
   * The same command line with its consequential actions run without their manual read first, for a loop mode that lifts the rule. Everything
   * underneath still holds: a wrong flag is refused with its manual, and the gate's cards and approvals run as for every action.
   */
  withoutManualGate(): CommandLine<C> {
    return new CommandLine(this.catalog, this.#actions, this.#held, false, this.#hub, this.#soon);
  }

  /**
   * `command` with the action it spells by a synonym (rule 31) written as the action it means, and a namespace's one action called by its flags or a bare
   * value it takes alone with the action's name written before them (`sylo time --zone x` is `sylo time now --zone x`, `sylo web tables` is `sylo web search tables`):
   * what a step the person is shown, and the loop's check of whether a line runs an action, read. What runs is the line as written, which reads the same. A
   * line that is none of these, or names no namespace here, comes back as it was.
   */
  canonical(command: string): string {
    return this.#canonical(this.spelled(command));
  }

  /**
   * `command` with its program written: a line that begins with a namespace of this catalogue, or with `help`, is `sylo` and that line (`note add --text "x"` is
   * `sylo note add --text "x"`). The tool is called `sylo` and takes one command, so a call that leaves its own name off is still a call of it, and refusing it for the
   * spelling only made the person's request fail. It changes how a call is spelled and never whether text runs: a line that begins with any other word is left as
   * it was, and is refused as it always was.
   */
  spelled(command: string): string {
    const trimmed = command.trimStart();
    const [head = ""] = trimmed.split(/\s/u, 1);
    return head !== "sylo" && (head === "help" || this.#namespaces.has(head)) ? `sylo ${trimmed}` : command;
  }

  #canonical(command: string): string {
    const words = [...command.matchAll(/\S+/g)];
    const [program, namespaceWord, actionWord] = words;
    const namespace = namespaceWord?.[0] ?? "";
    const actions = this.#namespaces.get(namespace);
    if (program?.[0] !== "sylo" || actionWord === undefined || actions === undefined) {
      return command;
    }
    // The one action called without its name, by its flags (`sylo image --prompt "a cat"`) or by a bare value for its flag (`sylo image "a cat"`), is the line that
    // names it, so the loop's checks of an action read it as one. Which it is comes from the words as the command line reads them (`execute`, `readLine`). A bare
    // word the action cannot take is left as written: it may be an action guessed (`sylo time later`), and the line runs nothing.
    const strict = tokenize(command);
    const read = strict.ok ? strict : tokenize(command, true);
    const after = read.ok && read.words[0] === "sylo" && read.words[1] === namespace ? read.words.slice(2) : [];
    const short = after.length === 0 ? undefined : resolveAction(namespace, after[0], actions);
    if (short?.bare === true && short.action !== undefined && (after[0]?.startsWith("-") === true || this.#takes(namespace, short.action, after))) {
      return `${command.slice(0, actionWord.index)}${short.action} ${command.slice(actionWord.index)}`;
    }
    const guessed = short?.bare === true ? this.#guessedLine(command, namespace, short.action, actionWord, after) : undefined;
    if (guessed !== undefined) {
      return guessed;
    }
    const spoken = actionWord[0];
    const { action, bare } = resolveAction(namespace, spoken, actions);
    if (bare || action === undefined || action === spoken || !actions.includes(action)) {
      return command;
    }
    return `${command.slice(0, actionWord.index)}${action}${command.slice(actionWord.index + spoken.length)}`;
  }

  /**
   * The line written with the read action it runs when its first word is an action guessed in a one-action namespace (`sylo weather now --place x`, see
   * `#guessed`): it runs that action without the word, so the line names it in the word's place. Undefined for any other line.
   */
  #guessedLine(command: string, namespace: string, action: string | undefined, typed: RegExpExecArray, words: readonly string[]): string | undefined {
    const definition = action === undefined ? undefined : this.#actions.get(`${namespace} ${action}`)?.definition;
    const [word = "", ...rest] = words;
    if (definition === undefined || !this.#runsGuessed(definition, word) || !guessedAction(definition, word, rest)) {
      return undefined;
    }
    // The word as typed is replaced where it is one plain word; a quoted one is the line written again from its words, so it always names what runs.
    return typed[0] === word
      ? `${command.slice(0, typed.index)}${definition.action}${command.slice(typed.index + typed[0].length)}`
      : ["sylo", namespace, definition.action, ...rest].map(quoteWord).join(" ");
  }

  /**
   * Whether an action guessed in front of `definition` runs it without the word (`#guessed`): one of the catalogue's own reads, never a Hub app's tool, and
   * the word one name (`now`, `zone`), never words with a space or anything a name can't hold.
   */
  #runsGuessed(definition: ActionDefinition, word: string): boolean {
    return definition.gate === "read" && !this.#hub.added.includes(definition.namespace) && NAME.test(word);
  }

  /** Whether `<namespace> <action>` reads `words` as its flags, as the command line reads them before it runs the action. */
  #takes(namespace: string, action: string, words: readonly string[]): boolean {
    const entry = this.#actions.get(`${namespace} ${action}`);
    return entry !== undefined && readFlags(entry.definition, words).ok;
  }

  /**
   * How long the call `canonical` runs when nothing it does waits on the person (`Command.holdMs`), for a host that holds a run on it; undefined for a line that
   * names no such action, asks for its manual, or whose flags its definition refuses.
   */
  holdOf(canonical: string): number | undefined {
    const tokens = tokenize(canonical);
    const [program, namespace, action, ...rest] = tokens.ok ? tokens.words : [];
    const entry = program === "sylo" ? this.#actions.get(`${namespace} ${action}`) : undefined;
    if (entry?.command.holdMs === undefined || rest.includes("--help")) {
      return undefined;
    }
    const flags = readFlags(entry.definition, rest);
    return flags.ok ? entry.command.holdMs(flags.values) : undefined;
  }

  /** The manual of one command of this catalogue, as `sylo help <namespace> <action>` prints it; undefined for a command it does not have. */
  manualOf(namespace: string, action: string): string | undefined {
    const found = help(this.catalog, [namespace, action]);
    return found.ok ? found.text : undefined;
  }

  /**
   * What this line offers the person: every action of its catalogue and the titles of the Hub apps they added. What a handler is told (`Call.offered`), so
   * `sylo about show` says what your Sylo can do from the line the person has, never from a list written beside it.
   */
  offered(): Offered {
    this.#offered ??= {
      actions: new Set(this.catalog.actions.map((action) => `${action.namespace} ${action.action}`)),
      // a narrowed line keeps the Hub facts it was built with: only the apps still in its catalogue are offered
      hubApps: this.#hub.added.filter((name) => this.#namespaces.has(name)).map((name) => this.#hub.titles.get(name) ?? name),
      ...(this.#soon.size > 0 ? { soon: new Set(this.#soon.keys()) } : {}),
    };
    return this.#offered;
  }

  /** The title of the Hub app a namespace is, as the Hub lists it; undefined for any namespace that is not one the person added. */
  hubAppTitle(namespace: string): string | undefined {
    return this.#hub.titles.get(namespace);
  }

  /** Whether `<namespace> <action>` is an action of one of the person's apps that our own code knows only reads (`Command.onlyReads`); false for every command of the catalogue's own. */
  appReads(namespace: string, action: string): boolean {
    return this.#actions.get(`${namespace} ${action}`)?.command.onlyReads === true;
  }

  /** This command line itself. One that follows the person's apps (the edge's `followingRegistry`) answers the line as it stands now, for a check and a run that must be of the same one. */
  standing(): CommandLine<C> {
    return this;
  }

  /**
   * This command line told which Hub tool apps the Hub lists that the person does not have running (removed, never added, or asking for more than they added
   * it with): a line naming one answers that it is not added, in the Hub app's own words, instead of that no namespace has the name. Whatever the history
   * says of the app, the answer to the command is the app's state now.
   */
  withHubAway(away: readonly HubAway[]): CommandLine<C> {
    const known = new Map(away.filter((each) => !this.#namespaces.has(each.id)).map((each) => [each.id, each] as const));
    return new CommandLine(this.catalog, this.#actions, this.#held, this.manualsFirst, { ...this.#hub, away: known }, this.#soon);
  }

  /** The index the prompt carries: `sylo help` with the person's Hub apps in one bounded line, so adding apps never grows the prompt past it. */
  index(): string {
    return helpIndex(this.catalog, this.manualsFirst, this.#hub.added, this.#hub.elsewhere);
  }

  /** Answers one command line. It rejects only when `context.signal` aborts while a handler runs. */
  async execute(written: string, context: ExecuteContext<C>): Promise<Outcome> {
    const command = this.spelled(written);
    // Held to nothing, a line has nothing to reach, not even a help page: every line is the one refusal, so such a run spends nothing on
    // the manuals either.
    if (this.#held?.size === 0) {
      return failed(this.#notHeld());
    }
    const line = readLine(command);
    // A page is long and its text is the model's to quote well; a line that fails on it is written again with the text mended (`mendPageText`).
    const mended = !line.ok || line.reopened ? mendedPage(command) : undefined;
    if (mended !== undefined) {
      return this.execute(mended, context);
    }
    if (!line.ok) {
      return failed({ code: "invalid_syntax", ...pageSyntax(command, line.problem) });
    }
    const [first, ...words] = line.words;
    if (line.reopened && !this.#readsOnly(first, words)) {
      return failed({ code: "invalid_syntax", ...pageSyntax(command, "unclosed_quote") });
    }
    if (first !== "sylo") {
      return failed(NOT_SYLO);
    }
    if (words[0] === "help") {
      return this.#help(words.slice(1), context.manuals);
    }
    return this.#route(words, context);
  }

  /** Whether a line is an action that only reads, the one kind a quote left open at its end is closed for. */
  #readsOnly(first: string | undefined, words: readonly string[]): boolean {
    const actions = this.#namespaces.get(words[0] ?? "");
    const { action } = resolveAction(words[0] ?? "", words[1], actions ?? []);
    return first === "sylo" && action !== undefined && this.#actions.get(`${words[0]} ${action}`)?.definition.gate === "read";
  }

  /** The refusal of a namespace that is not in the catalogue: the truth about a Hub app the person does not have, else the near names. */
  #unknownNamespace(word: string, names: Iterable<string>): CommandFailure {
    const soon = this.#soon.get(word);
    if (soon !== undefined) {
      return soon;
    }
    const away = this.#hub.away.get(word);
    return away === undefined ? unknownNamespace(word, names) : hubAppAway(away);
  }

  async #route(words: readonly string[], context: ExecuteContext<C>): Promise<Outcome> {
    const [namespace = "", spoken, ...rest] = words;
    if (words.length === 0 || (namespace === "--help" && words.length === 1)) {
      return answered(helpIndex(this.catalog, this.manualsFirst));
    }
    const actions = this.#namespaces.get(namespace);
    if (actions === undefined) {
      return failed(this.#unknownNamespace(namespace, [...this.#namespaces.keys(), "help"]), undefined, attemptedHead(namespace));
    }
    // `sylo weather help` is `sylo help weather`, in a namespace with no action of that name.
    if (spoken === "help" && !actions.includes("help")) {
      return this.#help([namespace, ...rest], context.manuals);
    }
    const { action, bare } = resolveAction(namespace, spoken, actions);
    const flagWords = bare && spoken !== undefined ? [spoken, ...rest] : rest;
    if (action === undefined || (action === "--help" && flagWords.length === 0)) {
      return this.#help([namespace], context.manuals);
    }
    const entry = this.#actions.get(`${namespace} ${action}`);
    if (entry === undefined) {
      return this.#withList(failed(unknownAction(namespace, action, actions), undefined, attemptedHead(namespace, action)), namespace, context.manuals);
    }
    if (bare && spoken !== undefined && guessedAction(entry.definition, spoken, rest)) {
      return this.#guessed(entry, spoken, rest, actions, context);
    }
    return this.#action(entry, flagWords, context);
  }

  /**
   * A word where the one action's name belongs, with the flag it would be the value of given too: an action guessed, never a value. One of the catalogue's
   * own reads runs without it when it is one word shaped as an action's name; anything else is refused with its usage, so no write runs with a word of the
   * line dropped, words in quotes are never dropped, and a Hub app is never called for a tool it does not list.
   */
  #guessed(entry: Entry<C>, word: string, rest: readonly string[], actions: readonly string[], context: ExecuteContext<C>): Promise<Outcome> | Outcome {
    const { definition } = entry;
    if (this.#runsGuessed(definition, word)) {
      return this.#action(entry, rest, context);
    }
    return failed(
      { ...unknownAction(definition.namespace, word, actions), hint: manualHint(definition) },
      undefined,
      attemptedHead(definition.namespace, word),
    );
  }

  /**
   * A refusal of a call to `definition` beside the action's manual, the first time this run is refused one for it: the model's next call is the
   * one that works, not a lookup first. The manual joins the run's set, as a refusal that carries it does (rule 26), and says the usage the
   * refusal's own hint would, so that hint is left out.
   */
  #refused(error: CommandFailure, definition: ActionDefinition, manuals: ManualsRead, attempted?: string): Outcome {
    const name = `${definition.namespace} ${definition.action}`;
    if (manuals.has(definition.namespace, definition.action)) {
      return failed(error, name, attempted);
    }
    manuals.add(definition.namespace, definition.action);
    const { hint, ...rest } = error;
    const bare: ModelError = hint === manualHint(definition) ? rest : error;
    return {
      text: `${formatError(bare)}\n\n${actionHelp(definition)}`,
      error: error.code,
      action: name,
      manual: true,
      ...(attempted === undefined ? {} : { attempted }),
    };
  }

  /** The same for an action that isn't one: the namespace's actions with their usage, once per run and namespace. */
  #withList(refused: Outcome, namespace: string, manuals: ManualsRead): Outcome {
    const page = manuals.hasList(namespace) ? undefined : help(this.catalog, [namespace]);
    if (page === undefined || !page.ok) {
      return refused;
    }
    manuals.addList(namespace);
    return { ...refused, text: `${refused.text}\n\n${page.text}`, manual: true };
  }

  async #action(entry: Entry<C>, words: readonly string[], context: ExecuteContext<C>): Promise<Outcome> {
    const { definition } = entry;
    const { namespace, action } = definition;
    const name = `${namespace} ${action}`;
    if (words.includes("--help")) {
      context.manuals.add(namespace, action);
      return answered(actionHelp(definition), name);
    }
    if (this.manualsFirst && definition.gate === "consequential" && !context.manuals.has(namespace, action)) {
      context.manuals.add(namespace, action);
      return { text: refusal(definition), error: "help_required", action: name };
    }
    const flags = readFlags(definition, words);
    if (!flags.ok) {
      return this.#refused(
        flags.error,
        definition,
        context.manuals,
        flags.error.code === "unknown_flag" ? attemptedHead(namespace, action, ...unknownFlagOf(flags.error)) : undefined,
      );
    }
    return this.#run(entry, flags.values, flags.offset, context);
  }

  /**
   * Where a call goes instead (`Command.route`), when the action says so and the target is in this command line: the target's entry, its flags read by its own
   * definition (so its limits apply) and the mend for its answer. None otherwise: a target this line does not hold, or words its flags refuse, leave the action to run itself.
   */
  async #routed(
    entry: Entry<C>,
    values: FlagValues,
    offset: number,
    context: ExecuteContext<C>,
  ): Promise<{ readonly entry: Entry<C>; readonly values: FlagValues; readonly rewrite: ((text: string) => string) | undefined } | undefined> {
    if (entry.command.route === undefined) {
      return undefined;
    }
    let route: Route | undefined;
    try {
      route = await entry.command.route(values, context.ctx, offset);
    } catch {
      context.signal.throwIfAborted();
      return undefined;
    }
    const target = route === undefined ? undefined : this.#actions.get(route.action);
    if (route === undefined || target === undefined || this.#held?.has(target.definition.namespace) === false) {
      return undefined;
    }
    const read = readFlags(target.definition, route.words);
    return read.ok ? { entry: target, values: read.values, rewrite: route.rewrite } : undefined;
  }

  async #run(entry: Entry<C>, values: FlagValues, offset: number, context: ExecuteContext<C>, followed = false): Promise<Outcome> {
    // Before the gate, so a routed call is gated, approved and refused as the action it is carried out as, under that action's name (a route is never followed twice).
    // An action with no route awaits nothing here: a call stopped right after it starts must reach its gate's abort listener as before.
    const routed = followed || entry.command.route === undefined ? undefined : await this.#routed(entry, values, offset, context);
    if (routed !== undefined) {
      const answer = await this.#run(routed.entry, routed.values, 0, context, true);
      return routed.rewrite === undefined ? answer : { ...answer, text: routed.rewrite(answer.text) };
    }
    const ended = hearingRuns(context.ctx)?.({ namespace: entry.definition.namespace, action: entry.definition.action });
    let outcome: Outcome;
    try {
      outcome = await this.#runAction(entry, values, offset, context);
    } finally {
      ended?.();
    }
    if (entry.command.shownFirst?.(values) === true) {
      outcome = { ...outcome, shownFirst: true };
    }
    // Once an action's call ended, whatever it ended in, the host that asks to hear it is told what the model reads.
    hearingAnswers(context.ctx)?.({
      namespace: entry.definition.namespace,
      action: entry.definition.action,
      flags: values,
      ran: outcome.ran === true,
      ...(outcome.error === undefined ? {} : { failed: true as const }),
      text: outcome.text,
      pictures: (outcome.pictures?.length ?? 0) > 0,
      ...(outcome.pictures === undefined || outcome.pictures.length === 0 ? {} : { shown: outcome.pictures }),
    });
    // After the host heard the plain text (its record of what the model read is of the words as they are), what came from outside reaches the model fenced.
    const { definition } = entry;
    if (
      outcome.ran === true &&
      outcome.error === undefined &&
      fencingOutside(context.ctx)?.({ namespace: definition.namespace, action: definition.action, gate: definition.gate }) === true
    ) {
      // The changes a page's form carries stand in the fence for its lines (`toldText`), so they are changed as the lines are.
      const page = outcome.page?.told === undefined ? outcome.page : { ...outcome.page, told: outcome.page.told.map(withoutMarkers) };
      return { ...outcome, text: fenceOutside(outcome.text, `${definition.namespace} ${definition.action}`), ...pageOf(page) };
    }
    return outcome;
  }

  async #runAction(entry: Entry<C>, values: FlagValues, offset: number, context: ExecuteContext<C>): Promise<Outcome> {
    const { definition, command } = entry;
    const name = `${definition.namespace} ${definition.action}`;
    // After every check of the command line itself, so its errors keep their order, and before anything of the action runs.
    if (this.#held?.has(definition.namespace) === false) {
      return failed(this.#notHeld(), name);
    }
    // Last, so every refusal of the command line's own comes first and a confirm card shows only flags the action takes (rule 73).
    if (context.gate !== undefined) {
      const asked: Promise<ModelError | undefined> = context.gate(
        { namespace: definition.namespace, action: definition.action, gate: definition.gate, flags: shownValues(definition, values) },
        context.signal,
      );
      const answer = await asked;
      if (answer !== undefined) {
        return failed(answer, name);
      }
    }
    context.signal.throwIfAborted();
    let text: string;
    const pictures: Picture[] = [];
    const pages: PageForm[] = [];
    const windows: WindowForm[] = [];
    const sources: PageNoted[] = [];
    const cards: CardKind[] = [];
    try {
      const key = context.key === undefined ? {} : { key: context.key };
      text = await command.run(values, {
        ctx: context.ctx,
        signal: context.signal,
        manuals: context.manuals,
        manualOf: (n, a) => this.manualOf(n, a),
        offered: this.offered(),
        pictures,
        pages,
        windows,
        sources,
        cards,
        failed: (error) => context.onInternalError?.(error, name),
        ...key,
      });
    } catch (error) {
      if (context.signal.aborted) {
        throw error;
      }
      if (error instanceof ManualRequired) {
        return { text: error.text, error: "help_required", action: name, ran: true };
      }
      if (error instanceof RefusalWithText) {
        return {
          text: limitOutput(`${formatError(cutError(error.error))}\n${error.text}`, definition.output, 0),
          error: error.error.code,
          action: name,
          ran: true,
          ...windowOf(windows.at(-1)),
        };
      }
      return { ...handlerFailure(error, name, context), ran: true };
    }
    // A two-step action's call answers with our own pending line, which no output limit cuts.
    return {
      ...answered(command.carryOut === undefined ? await this.#limited(text, definition, values, offset, context) : text, name),
      ran: true,
      ...(pictures.length === 0 ? {} : { pictures }),
      ...pageOf(pages.at(-1)),
      ...windowOf(windows.at(-1)),
      ...seenOf(sources),
      ...cardOf(cards.at(-1)),
    };
  }

  /**
   * A result as the model reads it: kept whole first where the context keeps (a result over `KEEP_CHARS` of an action that doesn't page), then limited.
   * Keeping is best-effort: a store that fails leaves the result limited as it always was.
   */
  async #limited(text: string, definition: ActionDefinition, values: FlagValues, offset: number, context: ExecuteContext<C>): Promise<string> {
    const keep = keepingWhole(context.ctx);
    if (keep !== undefined && definition.output.paged !== true && text.length > KEEP_CHARS) {
      let id: string | undefined;
      try {
        id = await keep({ namespace: definition.namespace, action: definition.action, flags: values, text });
      } catch {
        context.signal.throwIfAborted();
        id = undefined;
      }
      if (id !== undefined) {
        return keptOutput(text, definition.output, id);
      }
    }
    return limitOutput(text, definition.output, offset);
  }

  /**
   * Carries out an action a device approved (commands spec, rule 40): the second step of `<namespace> <action>`, given the object as decoded
   * and the use's idempotency key. Its result is limited as the action's are, and a failure is an error the model reads. It rejects only when
   * `context.signal` aborts, which the caller takes as `interrupted`.
   */
  async carryOut(name: string, action: ApprovedAction, context: CarryOutContext<C>): Promise<Outcome> {
    const entry = this.#actions.get(name);
    const carryOut = entry?.command.carryOut;
    if (entry === undefined || carryOut === undefined || this.#held?.has(entry.definition.namespace) === false) {
      context.onInternalError?.(new Error("no second step for an approved action"), name);
      return { text: formatError(INTERNAL), error: INTERNAL.code, action: name };
    }
    let text: string;
    try {
      text = await carryOut.call(entry.command, action, { ctx: context.ctx, signal: context.signal, idempotencyKey: context.idempotencyKey });
    } catch (error) {
      if (context.signal.aborted) {
        throw error;
      }
      if (error instanceof RefusalWithText) {
        return {
          text: limitOutput(`${formatError(cutError(error.error))}\n${error.text}`, entry.definition.output, 0),
          error: error.error.code,
          action: name,
          ran: true,
        };
      }
      return { ...handlerFailure(error, name, context), ran: true };
    }
    return { ...answered(limitOutput(text, entry.definition.output, 0), name), ran: true };
  }

  #notHeld(): ModelError {
    const names = [...(this.#held ?? [])].map((name) => `sylo ${name}`);
    return {
      code: "not_allowed",
      message: names.length === 0 ? "No command runs here." : `Only ${listWords(names, "and")} runs here.`,
      hint: "Leave the rest for a turn that can run it.",
    };
  }

  #help(words: readonly string[], manuals: ManualsRead): Outcome {
    const result = help(this.catalog, words, this.manualsFirst);
    const [namespace = "", action = ""] = words;
    if (result.ok) {
      if (words.length === 2) {
        manuals.add(namespace, action);
        return answered(result.text, `${namespace} ${action}`);
      }
      if (words.length === 1) {
        manuals.addList(namespace);
      }
      return answered(result.text);
    }
    switch (result.code) {
      case "unexpected_argument":
        return failed({
          code: "unexpected_argument",
          message: "sylo help takes at most a namespace and an action.",
          hint: "sylo help <namespace> <action> prints an action's manual.",
        });
      case "unknown_namespace":
        return failed(this.#unknownNamespace(namespace, this.#namespaces.keys()), undefined, attemptedHead("help", namespace));
      case "unknown_action":
        return failed(unknownAction(namespace, action, this.#namespaces.get(namespace) ?? []), undefined, attemptedHead("help", namespace, action));
    }
  }
}

// Each example must read as its own action with valid flags; the spec's own check stops at its first three words.
function checkExamples(definition: ActionDefinition, index: number): void {
  for (const [example, { command }] of definition.examples.entries()) {
    const tokens = tokenize(command);
    const words = tokens.ok ? tokens.words : [];
    const isOwn = words[0] === "sylo" && words[1] === definition.namespace && words[2] === definition.action;
    if (!isOwn || words.includes("--help") || !readFlags(definition, words.slice(3), { strict: true }).ok) {
      throw new CatalogError("invalid_example", `$.actions[${index}].examples[${example}].command`);
    }
  }
}

/** A Hub tool app the person does not have running, as the Hub lists it. */
export interface HubAway {
  readonly id: string;
  readonly title: string;
  /** They removed it, never added it, or it asks for more than they added it with. */
  readonly why: "removed" | "never" | "held";
}

interface HubFacts {
  readonly added: readonly string[];
  readonly titles: ReadonlyMap<string, string>;
  readonly away: ReadonlyMap<string, HubAway>;
  /** The namespaces the prompt names in a part of its own (`Namespace.namedElsewhere`): the prompt's index gives them no line. */
  readonly elsewhere: readonly string[];
}

const NO_HUB: HubFacts = { added: [], titles: new Map(), away: new Map(), elsewhere: [] };

const NO_SOON: ReadonlyMap<string, CommandFailure> = new Map();

/** What a line naming a Hub app the person does not have says: the app is not added, and where they add it. The words are the title as the Hub lists it and ours. */
function hubAppAway(away: HubAway): CommandFailure {
  const title = [...away.title].slice(0, 40).join("");
  if (away.why === "held") {
    return {
      code: "unknown_namespace",
      message: `${title} is paused: a newer version asks for more than they added it with.`,
      hint: "They update it from its page in the Hub.",
    };
  }
  if (away.why === "removed") {
    return {
      code: "unknown_namespace",
      message: `${title} isn't added: they removed it, so it can't run.`,
      hint: "Tell them that in a line and that they add it again from its page in the Hub, then do the work here yourself.",
    };
  }
  return { code: "unknown_namespace", message: `${title} isn't added.`, hint: "They add it from its page in the Hub." };
}

function unknownNamespace(word: string, names: Iterable<string>): CommandFailure {
  const name = typedName(word, 24);
  const close = suggest(word, names);
  return {
    code: "unknown_namespace",
    message: name === undefined ? "No namespace has that name." : `No namespace is named ${name}.`,
    hint: close.length > 0 ? `Did you mean ${listWords(close, "or")}? sylo help lists the namespaces.` : "sylo help lists the namespaces.",
  };
}

type Line = { readonly ok: true; readonly words: readonly string[]; readonly reopened: boolean } | { readonly ok: false; readonly problem: SyntaxProblem };

/**
 * The command line's words. A quote left open at the end of the line (a model's output cut one character short) is closed there and marked
 * `reopened`, which only an action that reads may be run on.
 */
function readLine(command: string): Line {
  const strict = tokenize(command);
  if (strict.ok) {
    return { ok: true, words: strict.words, reopened: false };
  }
  const closed = strict.problem === "unclosed_quote" ? tokenize(command, true) : strict;
  return closed.ok ? { ok: true, words: closed.words, reopened: true } : closed;
}

/**
 * Words a model uses for an action that has another name in a namespace, each read as that action when the namespace has it and not the word
 * itself. Only where the two mean the same, and never to an action that does more than the word says: `schedule` has no `stop`, which is
 * `cancel` or `pause`, and nothing here reads as a send, a cancel of someone else's or a payment.
 */
const ACTION_SYNONYMS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  task: {
    stop: "cancel",
    add: "start",
    create: "start",
    new: "start",
    status: "peek",
    get: "peek",
    check: "peek",
    list: "peek",
    progress: "peek",
    view: "peek",
    update: "steer",
  },
  calendar: {
    events: "list",
    agenda: "list",
    search: "list",
    find: "list",
    today: "list",
    get: "read",
    show: "read",
    view: "read",
    create: "add",
    new: "add",
    insert: "add",
    update: "change",
    edit: "change",
    move: "change",
    reschedule: "change",
  },
  mail: {
    find: "search",
    list: "search",
    query: "search",
    get: "read",
    show: "read",
    open: "read",
    compose: "draft",
    create: "draft",
    write: "draft",
    new: "draft",
  },
  note: { save: "add", create: "add", new: "add", remember: "add", find: "search", query: "search", delete: "remove", update: "edit" },
  schedule: { add: "create", new: "create", delete: "cancel", remove: "cancel", edit: "update", change: "update", show: "list", view: "list" },
  web: { fetch: "read", open: "read", get: "read", find: "search", query: "search" },
  app: { call: "run", exec: "run", execute: "run", use: "run", list: "search", find: "search", tools: "search", docs: "help", manual: "help", show: "help" },
  feed: { show: "list", get: "list", read: "list", add: "post", create: "post", remove: "delete" },
  details: { get: "list", show: "list", save: "add", create: "add", delete: "remove" },
  doc: { get: "read", open: "read", create: "write", save: "write", search: "list" },
  files: { search: "list", find: "list", get: "read", open: "read" },
  page: { show: "read", get: "read", search: "list" },
};

/** The words a model uses for an action of `namespace` that has another name there (`ACTION_SYNONYMS`): read as that action, so as good as its names. */
export function actionSynonyms(namespace: string): readonly string[] {
  return Object.keys(ACTION_SYNONYMS[namespace] ?? {});
}

/** The action a namespace of several takes its flags for without its name, as a namespace of one does: `time now`, which `time set` came beside. */
const BARE_ACTIONS: Readonly<Record<string, string>> = { time: "now" };

/** The one action a namespace's flags go to when no action is named: its only one, or the one `BARE_ACTIONS` names; none for any other. */
function bareAction(namespace: string, actions: readonly string[]): string | undefined {
  const named = BARE_ACTIONS[namespace];
  if (actions.length === 1) {
    return actions[0];
  }
  return named !== undefined && actions.includes(named) ? named : undefined;
}

/**
 * The action a word names: the word itself, or the action its synonym means when the namespace has no action of the word's name. A namespace
 * with one action takes its flags without the action's name, `sylo time --zone Europe/Lisbon`, which is `bare`: the word is a flag.
 */
function resolveAction(
  namespace: string,
  word: string | undefined,
  actions: readonly string[],
): { readonly action: string | undefined; readonly bare: boolean } {
  const lone = bareAction(namespace, actions);
  if (word !== undefined && word !== "--help" && word.startsWith("-") && lone !== undefined) {
    return { action: lone, bare: true };
  }
  // The same for a bare word that is no action's name nor close to it: `sylo weather Lisbon`, whose word is the place (a flag's value, `flags.ts`).
  if (
    word !== undefined &&
    word !== "help" &&
    !word.startsWith("-") &&
    lone !== undefined &&
    !actions.includes(word) &&
    ACTION_SYNONYMS[namespace]?.[word] === undefined &&
    suggest(word, actions).length === 0
  ) {
    return { action: lone, bare: true };
  }
  const meant = word === undefined ? undefined : ACTION_SYNONYMS[namespace]?.[word];
  return { action: word !== undefined && !actions.includes(word) && meant !== undefined && actions.includes(meant) ? meant : word, bare: false };
}

/** Whether a bare `word` read as the one action's main flag is an action guessed instead: the words after it give that flag too (`givesPrimary`). */
function guessedAction(definition: ActionDefinition, word: string, rest: readonly string[]): boolean {
  return !word.startsWith("-") && givesPrimary(definition, rest);
}

/** Where finding by words is for the journal: it has no search of its own, and saying only its actions leads a model to say it can't search it. */
const JOURNAL_SEARCH = 'Finding by words is sylo note search --query "..." --in journal (or --in chats for earlier messages).';

/**
 * Words for an action a namespace doesn't have because another namespace's command does it, each with where to go: a synonym reads only as an
 * action of its own namespace, so the refusal says it.
 */
const ELSEWHERE: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  journal: { search: JOURNAL_SEARCH, find: JOURNAL_SEARCH, query: JOURNAL_SEARCH },
};

function unknownAction(namespace: string, word: string, actions: readonly string[]): CommandFailure {
  const name = typedName(word, 24);
  const close = suggest(word, actions);
  const list = `sylo help ${namespace} lists its actions.`;
  const nearest = close.length > 0 ? `Did you mean ${listWords(close, "or")}? ${list}` : list;
  const words = Object.hasOwn(ELSEWHERE, namespace) ? ELSEWHERE[namespace] : undefined;
  const elsewhere = words !== undefined && Object.hasOwn(words, word) ? words[word] : undefined;
  return {
    code: "unknown_action",
    message: name === undefined ? `sylo ${namespace} has no action of that name.` : `sylo ${namespace} has no action named ${name}.`,
    hint: elsewhere === undefined ? nearest : `${elsewhere} ${list}`,
  };
}

function handlerFailure(error: unknown, name: string, context: Pick<ExecuteContext<unknown>, "onInternalError"> & { readonly manuals?: ManualsRead }): Outcome {
  if (error instanceof CommandError) {
    for (const card of error.owes) {
      context.manuals?.owe(card);
    }
    try {
      return { text: formatError(error.error), error: error.error.code, action: name };
    } catch (format) {
      if (!(format instanceof FormatError)) {
        throw format;
      }
    }
    try {
      // Only too long: the model still reads the code and the start of the words, and the host hears of the handler's slip.
      const text = formatError(cutError(error.error));
      context.onInternalError?.(error, name);
      return { text, error: error.error.code, action: name };
    } catch (format) {
      // A handler wrote an error the format refuses whatever its length (a line break, a bad code): it isn't shown, so the model sees only that something failed.
      if (!(format instanceof FormatError)) {
        throw format;
      }
    }
  }
  context.onInternalError?.(error, name);
  return { text: formatError(INTERNAL), error: INTERNAL.code, action: name };
}

function failed(error: ModelError, action?: string, attempted?: string): Outcome {
  return { text: formatError(error), error: error.code, action, ...(attempted === undefined ? {} : { attempted }) };
}

/** The most characters of `Outcome.attempted`, and of each word in it. */
export const ATTEMPT_MAX = 48;
const ATTEMPT_WORD_MAX = 32;

/**
 * What a refused call typed, for the log (`Outcome.attempted`): the words up to the one that failed, each kept only when it has the shape of a
 * catalogue name or a flag's (`mail`, `--format`) and is short, and else written `_` (a diagnostics code has no other mark for it), so nothing the model quoted, no flag's value and no path or
 * address reaches a log. Cut at `ATTEMPT_MAX`.
 */
export function attemptedHead(...words: readonly string[]): string {
  const shaped = (word: string): boolean => word.length <= ATTEMPT_WORD_MAX && NAME.test(word);
  const kept = words.map((word) => {
    if (word.startsWith("--")) {
      return shaped(word.slice(2)) ? word : "--_";
    }
    return shaped(word) ? word : "_";
  });
  return kept.join(" ").slice(0, ATTEMPT_MAX);
}

/** The flag an `unknown_flag` refusal names, as it says it in its message (`has no flag --format.`, or `has no such flag.` for a name that is no flag's shape): none for a bare word. */
function unknownFlagOf(error: CommandFailure): [string] | [] {
  const lead = "has no flag ";
  const at = error.message.lastIndexOf(lead);
  if (at >= 0 && error.message.endsWith(".")) {
    return [error.message.slice(at + lead.length, -1)];
  }
  return error.message.endsWith("has no such flag.") ? ["--_"] : [];
}

function answered(text: string, action?: string): Outcome {
  return { text, error: undefined, action };
}

/** What a line of text is as a command: a whole one, one whose last quote is not closed yet (it goes on in the lines after), or none. */
export type CommandReading = "yes" | "open" | "no";

/**
 * Whether `command`, text that may span lines inside a quote, is a whole command of the catalogue the definitions make, read as `execute` reads it up to its
 * handler and without running anything: it names a namespace and an action (or `sylo help` and what it takes), every flag is one the action has with a value
 * of its kind, every required one is there, and every value is given with its flag (a bare word is no value here: prose after a command would be read as one).
 * A line that says less, or more, or says it in a way a command line refuses, is no command; and whether the person's gate or manual rule would let it run is
 * no part of it. `open`: the only thing wrong is a quote not closed, so more text may close it. It is what text that may be a command a model typed instead
 * of calling is told by.
 */
export function readsAsCommand(definitions: readonly ActionSpec[], command: string): CommandReading {
  const line = tokenize(command);
  if (!line.ok) {
    return line.problem === "unclosed_quote" ? "open" : "no";
  }
  const [first, ...words] = line.words;
  if (first !== "sylo") {
    return "no";
  }
  const namespaces = new Map<string, string[]>();
  for (const definition of definitions) {
    namespaces.set(definition.namespace, [...(namespaces.get(definition.namespace) ?? []), definition.action]);
  }
  return words[0] === "help" ? readsAsHelp(namespaces, words.slice(1)) : readsAsAction(definitions, namespaces, words);
}

/** `sylo help`, then at most a namespace and one of its actions. */
function readsAsHelp(namespaces: ReadonlyMap<string, readonly string[]>, words: readonly string[]): CommandReading {
  const [namespace, action, ...rest] = words;
  const known = namespace === undefined || (namespaces.has(namespace) && (action === undefined || (namespaces.get(namespace) ?? []).includes(action)));
  return rest.length === 0 && known ? "yes" : "no";
}

/** A namespace, an action (or the flags of a namespace's only action) and flags that read against the action's definition. */
function readsAsAction(definitions: readonly ActionSpec[], namespaces: ReadonlyMap<string, readonly string[]>, words: readonly string[]): CommandReading {
  const [namespace = "", spoken, ...rest] = words;
  const actions = namespaces.get(namespace);
  if (actions === undefined) {
    return "no";
  }
  const { action, bare } = resolveAction(namespace, spoken, actions);
  if (bare || action === undefined || action === "--help" || rest.includes("--help")) {
    return "no";
  }
  const reads = definitions.filter((each) => each.namespace === namespace && each.action === action);
  return reads.some((definition) => readFlags(definition as ActionDefinition, rest, { strict: true }).ok) ? "yes" : "no";
}

/** The flags a confirm card is given: the values the action read, without the hidden ones (the action still runs with them). */
function shownValues(definition: ActionDefinition, values: FlagValues): FlagValues {
  const hidden = new Set((definition.flags ?? []).filter(isHidden).map((flag) => flag.name));
  return hidden.size === 0 ? values : Object.fromEntries(Object.entries(values).filter(([name]) => !hidden.has(name)));
}
