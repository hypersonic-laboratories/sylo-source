// What a model's words lose before the person reads them: a `sylo` command it wrote as text instead of calling the tool. Nothing runs for it, and the
// person must never see one: your Sylo is someone they text, and a raw command reads as a machine talking. This is the one test of what was lost. The
// model layer cuts the words by it as they stream and asks the model again by it (`apps/edge/src/model/stream-fn.ts`), and the display filter here is a
// second line behind it, so a reply is asked again for exactly what its reader was spared and for nothing the person saw in full.
//
// A command is told by its structure, never by the word "sylo". A line of the reply is a lost command only when the whole of it, from `sylo` to the
// end of the line, reads as one complete command of the catalogue with valid arguments (`reads`, which is the command line's own reading up to the
// handler: namespace, action, flags and their kinds, the required ones), and it stands alone: at the start of a line (after a shell prompt, if any),
// or at the end of the reply after a sentence ("On it. sylo task start --title x"). Anything else is words, whatever it names: a product
// ("Sylo Vault keeps your passwords"), a list line, a command inside a sentence, in quotes of any script (`"..."`, `«...»`, `„...“`, `「...」`) or in code,
// and a line that is nearly a command but is not (a flag it does not have, a missing value). When in doubt the words stay and nothing is asked again.
// The catalogue is data: a new namespace or action is recognised with no change here.
//
// Words the person sees in full are never cut and never count as lost: a fenced code block stays as written, whatever is in it (an answer that shows a
// command keeps it), a command this run already ran (`Known.ran`: a reply that names what it just did is reporting, not asking), and a command a tool result
// holds (`Known.quotes`: a page, a file or a message the model reads back is content it quotes, never its own action, and whatever an injected page says stays
// words). What is lost is a command in the reply's own words that none of these excuse: it is cut, and so is everything after it, as at call markup, so the
// reply ends where its action was written. Text never runs: the only thing a lost command ever causes is that the model is asked once more to call the tool.

import { commandNames, commandReads, commandWords } from "@sylo/cli/catalog";
import type { ActionSpec } from "@sylo/cli/command";
import { commandOfCall } from "@sylo/cli/tool";

/**
 * What a command answers when this reply may not run commands (the words-only first call of a turn): the loop answers a call made in it with this, and
 * the model layer a command typed in it, so either way the model is told what to do and writes the words.
 */
export const COMMANDS_OFF =
  "error limit_reached: Commands are off for this reply: write the words only, and to show the person a command, put it in a code block. Run them in your next reply.";

/** What a reply lost: a `sylo` command typed as text, or its own call markup. Neither ran: the model is asked once more to make the call with the tool. */
export type LostAction = "typed" | "markup";

const LOST_ACTION_PREFIX = "lost_action:";
const AGAIN_SUFFIX = ":again";

/** The `rawStopReason` of a reply the model was asked again for and that came as a reply or a call: the call that came of it was a second model call. */
export const ASKED_AGAIN = "asked_again";

/**
 * The `rawStopReason` of a reply whose action was lost and that the model was asked again for (`asked`), or could not be: the words it carries have the
 * command cut out, so this is how the run that reads them knows. Content-free, as a failed reply's `problem:` kind is.
 */
export function lostActionStop(kind: LostAction, asked = false): string {
  return `${LOST_ACTION_PREFIX}${kind}${asked ? AGAIN_SUFFIX : ""}`;
}

/** What the `rawStopReason` of a reply says it lost, or undefined for any other. */
export function lostActionOf(rawStopReason: string | undefined): LostAction | undefined {
  const kind = rawStopReason?.startsWith(LOST_ACTION_PREFIX) === true ? rawStopReason.slice(LOST_ACTION_PREFIX.length).replace(AGAIN_SUFFIX, "") : undefined;
  return kind === "typed" || kind === "markup" ? kind : undefined;
}

/** Whether the reply with this `rawStopReason` was a second model call for its step: the run counts it as a step of its own, and its cost is in the reply's usage. */
export function askedAgain(rawStopReason: string | undefined): boolean {
  return rawStopReason === ASKED_AGAIN || (rawStopReason?.startsWith(LOST_ACTION_PREFIX) === true && rawStopReason.endsWith(AGAIN_SUFFIX));
}

/** The namespaces of the command catalogue, each with its actions (`commandNames`). */
export type CommandNames = ReadonlyMap<string, ReadonlySet<string>>;

/** What a command is told by: the catalogue's names, and whether one line is a whole command with valid arguments. */
export interface CommandBook {
  readonly names: CommandNames;
  /** `yes`: a whole command with valid arguments; `open`: only a quote is still unclosed, so lines after may close it; `no`. */
  readonly reads: (command: string) => "yes" | "open" | "no";
}

/**
 * The command catalogue as text is read by it. Cheap to build: it holds definitions only. `extra` are the actions the person's own command line adds
 * (`CommandLine.catalog.actions`: their Hub apps, each a namespace named for the app, typed as `sylo <app> <tool>`), so a command of an app they added is
 * a command and a line about one they did not add is words.
 */
export function commandBook(extra: readonly ActionSpec[] = []): CommandBook {
  return { names: commandNames(extra), reads: commandReads(extra) };
}

/**
 * What the transcript the model is shown says about a command in its reply, so a reply that names one is words and not a lost call. Both answers read the
 * transcript and never the model: `ran` is a call that has a result in it, `quotes` is content a tool result holds (a page, a file, a search, a quoted
 * message). A reply that has a command in either way is reporting what it did or quoting what it read, never asking for something: it is shown as written
 * and never asked again, and what an injected page says is therefore never taken for the model's own action.
 */
export interface Known {
  /** Whether a call in the transcript with a result ran this command, compared word for word as the command line reads it, not by spelling. */
  readonly ran: (command: string) => boolean;
  /** Whether `text` stands in a tool result of the transcript, whatever its quotes and spacing. */
  readonly quotes: (text: string) => boolean;
  /** Whether the opening of `text` (its first `ECHO` characters, or all of it when it is shorter) stands in a tool result: text that goes on past what it quotes. */
  readonly echoes: (text: string) => boolean;
}

/** A transcript that says nothing: the command line's own, before anything ran or was read. */
export const NOTHING_KNOWN: Known = Object.freeze({ ran: () => false, quotes: () => false, echoes: () => false });

// A joiner between two names: spaces, or one of `. _ - : /`. A line break is none.
const JOINER = /^(?:[ \t]+|[._:/-])/;
// What ends a name: any character that is not a letter or a digit (a hyphen may be inside a name, a Hub app's `meeting-notes`, or join it to an action).
const NAME_CHARACTER = /[A-Za-z0-9]/;
// An action as written: letters, digits and the hyphen (`brief-set`), or the underscore a model puts in its place.
const ACTION = /^[A-Za-z][A-Za-z0-9_-]*/;
const FLAG = /^[ \t]+--?[a-z]/;
const FLAG_BEGUN = /^[ \t]+--?$/;
// Where a command may start on a line outside code: at its start, after a shell prompt, or after a sentence's stop. A command after a stop must run to the end of the reply.
const AT_START = /^([ \t]*)((?:\$[ \t]+)?)(\/?)(?=sylo(?![A-Za-z0-9]))/i;
const AFTER_STOP = /[.!?][ \t]*(?=sylo(?![A-Za-z0-9]))/gi;
// A line still being written that ends on what may yet become the start of a command: a prompt, a slash, or `sylo` part written; and the same after a stop.
const BEGINNING = /^([ \t]*)(?:\$[ \t]*)?\/?(?:s(?:y(?:l)?)?)?$/i;
const BEGINNING_AFTER_STOP = /[.!?][ \t]*(s(?:y(?:l)?)?)$/i;
const FENCE_BEGUN = /^[ \t]*`{1,2}$/;
const FENCE_LINE = /^```[\w-]*$/;
const FENCE_CLOSE = /^```$/;
// A clean open line takes an addition without another pass only while checking the addition stays cheaper than reading the line again.
const EXTENDED_ADDITION = 256;

/** What a line says of whether it is, or is becoming, a command: `no` it is not; `maybe` it may become one as it is written; `yes` its head names an action. */
type Reading = "no" | "maybe" | "yes";

interface Head {
  readonly reading: Reading;
  /** The command with its head written the way the command line reads it: `sylo`, namespace and action lowercase, joined by one space. Present for `yes`. */
  readonly canonical?: string;
  /** Whether more text can no longer change the reading: the head's decisive word is whole, so a growing line holds the rest of it as is. */
  readonly settled?: boolean;
}

/** Whether `word` could still become the name of one of `names`. */
function startsAny(word: string, names: Iterable<string>): boolean {
  return [...names].some((each) => each.startsWith(word));
}

/**
 * The head of a line that is `bare` (a namespace with one action takes its value without the action's name, `sylo weather Lisbon`): read as a command, with that
 * head. Settled, because what decides it is the start of the rest of the line, which appending never changes.
 */
function bareHead(namespace: string, after: string): Head {
  return { reading: "yes", canonical: `sylo ${namespace}${after}`, settled: true };
}

/** What follows `sylo`, a namespace the catalogue has and what comes after it: a flag, an action's name, or words. */
function readAfterNamespace(namespace: string, actions: ReadonlySet<string>, after: string, open: boolean): Head {
  if (after === "") {
    return { reading: open ? "maybe" : "yes", canonical: `sylo ${namespace}` };
  }
  const onward = after.match(JOINER);
  if (onward === null) {
    return { reading: "no" };
  }
  if (FLAG.test(after)) {
    return bareHead(namespace, after);
  }
  if (open && FLAG_BEGUN.test(after)) {
    return { reading: "maybe" };
  }
  return readActionWord(namespace, actions, after, after.slice(onward[0].length), open);
}

/** The word `beyond` (what follows the joiner after `sylo namespace`, whose text from the joiner on is `after`): an action's name, one being written, or neither. */
function readActionWord(namespace: string, actions: ReadonlySet<string>, after: string, beyond: string, open: boolean): Head {
  const bare = actions.size === 1;
  const token = beyond.match(ACTION);
  if (token === null) {
    if (beyond === "" && open) {
      return { reading: "maybe" };
    }
    return bare ? bareHead(namespace, after) : { reading: "no" };
  }
  const action = token[0].toLowerCase().replaceAll("_", "-");
  const tokenEnd = beyond.slice(token[0].length);
  if (actions.has(action)) {
    // a word still being written could grow into another one, so only a whole word settles the reading
    return { reading: "yes", canonical: `sylo ${namespace} ${action}${tokenEnd}`, settled: tokenEnd !== "" };
  }
  // a word still being written that starts an action
  if (tokenEnd === "" && open && startsAny(action, actions)) {
    return { reading: "maybe" };
  }
  return bare ? bareHead(namespace, after) : { reading: "no" };
}

/**
 * Reads the line from its `sylo` on. `open`: the line is still being written, so what may yet become a command is `maybe` and a word that is part
 * written is not yet wrong. The head is `sylo`, a namespace the catalogue has and an action of it or a flag; whether the rest is a command is for `reads`.
 * A word after the namespace that is no action of it, and no flag, settles it `no` the moment it is whole: "Sylo Vault keeps" is words.
 */
function readHead(from: string, open: boolean, names: CommandNames): Head {
  const rest = from.slice(4);
  const joined = rest.match(JOINER);
  if (joined === null) {
    return { reading: rest === "" && open ? "maybe" : "no" };
  }
  const named = rest.slice(joined[0].length);
  const namespace = namespaceAt(named, names);
  if (namespace === undefined) {
    // a line still being written that is part of a namespace's name
    const lower = named.toLowerCase();
    return { reading: open && (lower === "" || startsAny(lower, names.keys())) ? "maybe" : "no" };
  }
  const actions = names.get(namespace);
  return actions === undefined ? { reading: "no" } : readAfterNamespace(namespace, actions, named.slice(namespace.length), open);
}

/** The longest namespace the catalogue has that `text` starts with, whole (a letter or digit right after it makes it another word), in the catalogue's spelling. */
function namespaceAt(text: string, names: CommandNames): string | undefined {
  const lower = text.toLowerCase();
  const found = [...names.keys()].filter((name) => lower.startsWith(name) && !NAME_CHARACTER.test(text.charAt(name.length)));
  return found.sort((first, second) => second.length - first.length)[0];
}

/**
 * `command` as the command line reads it: its head the catalogue's way (`sylo/note add`, `sylo note_add`), then its words once the quotes are read, so
 * `--text pwned` and `--text "pwned"` are one command, and whitespace is none. Text that is no line is compared by its collapsed spelling.
 */
export function commandKey(command: string, book: CommandBook = commandBook()): string {
  const text = command
    .trim()
    .replace(/^\$[ \t]+/, "")
    .replace(/^\//, "");
  // a call that leaves the program's name off (`note add --text x`) is the call with it, as the command line takes it (`CommandLine.spelled`): the same key either way
  const written = /^sylo(?![A-Za-z0-9])/i.test(text) || namespaceAt(text, book.names) === undefined ? text : `sylo ${text}`;
  const found = written.match(/^sylo(?![A-Za-z0-9])/i);
  const head = found === null ? { reading: "no" as const } : readHead(`sylo${written.slice(4)}`, false, book.names);
  const spelled = (head.canonical ?? written).trim();
  const words = commandWords(spelled);
  return words === undefined ? spelled.replace(/\s+/g, " ") : JSON.stringify(words);
}

/** What one message of a transcript holds that tells what ran: the calls an assistant message made, and which call a result answers. */
interface TranscriptTurn {
  readonly role: string;
  readonly content?: unknown;
  readonly toolCallId?: string;
}

/** How much of the opening of a text `Known.echoes` compares: past the opening of any markup, into what it says. */
const ECHO = 48;

const NAMED_ENTITIES: Readonly<Record<string, string>> = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'", nbsp: " " };
const JSON_ESCAPES: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t", b: "", f: "" };

/** One layer of the escapes a page or a model wraps text in: JSON string escapes (`\"`, `\n`, `"`) and HTML entities (`&quot;`, `&#34;`, `&#x22;`). */
function unescapedOnce(text: string): string {
  const code = (value: number): string => (value > 0 && value <= 0x10ffff && !(value >= 0xd800 && value <= 0xdfff) ? String.fromCodePoint(value) : "");
  return text
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\(["'\\/nrtbf])/g, (_, mark: string) => JSON_ESCAPES[mark] ?? mark)
    .replace(/&#x([0-9a-f]{1,6});|&#(\d{1,7});|&([a-z]{2,6});/gi, (whole, hex?: string, decimal?: string, named?: string) => {
      if (hex !== undefined) {
        return code(Number.parseInt(hex, 16));
      }
      return decimal !== undefined ? code(Number.parseInt(decimal, 10)) : (NAMED_ENTITIES[(named ?? "").toLowerCase()] ?? whole);
    });
}

/** `text` with every layer of those escapes read, so a page that escapes its text one way and a model that quotes it another are the same text. */
function unescaped(text: string): string {
  let current = text;
  for (let layer = 0; layer < 4; layer += 1) {
    const next = unescapedOnce(current);
    if (next === current) {
      break;
    }
    current = next;
  }
  return current;
}

// What a provider leaves in a reply that is no part of its words, and the marks a model quotes content in, in any script: straight, curly and angle quotes, corner brackets.
const MARKS = /[\u200B-\u200D\u2060\uFEFF"'`\\\u2018-\u201F\u00AB\u00BB\u2039\u203A\u300C-\u300F\u00B4\u02BC\s]/g;
const MARK_RUNS = /[\s"'`\\\u2018-\u201F\u00AB\u00BB\u2039\u203A\u300C-\u300F\u00B4\u02BC]+/;

/**
 * `text` as two copies of it compare equal, whoever wrote either: its escapes read (JSON and HTML), its compatibility forms and case folded (a model edits the
 * case and the marks of what it quotes), its quotes and backslashes out (a model quotes content in its own marks), its whitespace out (it spaces JSON as it
 * likes), a provider's zero-width characters gone. The page and the reply share this one form: provenance is never judged on a text that one side had decoded
 * and the other had not.
 */
function squashed(text: string): string {
  return unescaped(text).normalize("NFKC").toLowerCase().replace(MARKS, "");
}

/** The words of a command as written anywhere (a page's JSON, a reply's quotes): case, marks and the `--flag=value` spelling folded, so two spellings of a command share their words. */
function looseWords(text: string): readonly string[] {
  return unescaped(text)
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, "")
    .split(MARK_RUNS)
    .flatMap((word) => {
      const equals = word.startsWith("--") ? word.indexOf("=") : -1;
      return equals > 2 ? [word.slice(0, equals), word.slice(equals + 1)] : [word];
    })
    .filter((word) => word !== "");
}

/** The longest command a page is read for: the words that follow its `sylo` on the line, as far as a command goes. */
const COMMAND_WORDS = 40;

/** Every `sylo` command line a text holds, as the words it is made of. */
function commandsIn(text: string): readonly ReadonlySet<string>[] {
  return [...unescaped(text).matchAll(/(?<![A-Za-z0-9])sylo(?![A-Za-z0-9])[^\n]*/gi)].map((line) => new Set(looseWords(line[0]).slice(0, COMMAND_WORDS)));
}

/** The text of one tool result's content: its text parts, or the string it is. */
function resultText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  const parts = Array.isArray(content) ? (content as readonly unknown[]) : [];
  return parts
    .map((part) =>
      typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text" ? String((part as { text?: unknown }).text ?? "") : "",
    )
    .join("\n");
}

/**
 * What the transcript the model is shown tells about the words it writes (`Known`): every `sylo` call in it that has a result, from the first message on and not
 * only since the person's last (a command run in an earlier turn is as run as one run now: "what exact command did you use?" names it), and the content of every
 * tool result. A call with a result went to the handler, whatever it answered, so a reply that names it, or writes it again, never lost its action. The run,
 * not the model, knows what ran and what it only read. The results are read when a reply first holds a command or markup to ask about, and never otherwise.
 */
export function transcriptKnown(messages: readonly TranscriptTurn[], book: CommandBook = commandBook()): Known {
  const answered = new Set(messages.flatMap((message) => (message.role === "toolResult" && message.toolCallId !== undefined ? [message.toolCallId] : [])));
  const ran = new Set<string>();
  for (const message of messages) {
    for (const block of message.role === "assistant" && Array.isArray(message.content) ? (message.content as readonly unknown[]) : []) {
      const command = answeredCommand(block, answered);
      if (command !== undefined) {
        ran.add(commandKey(command, book));
      }
    }
  }
  const raw = messages.filter((message) => message.role === "toolResult").map((message) => resultText(message.content));
  let seen: string | undefined;
  let commands: readonly ReadonlySet<string>[] | undefined;
  // the results run together with nothing between them: a page that comes in two results is one page, and a quote may cross from one to the other
  const results = (): string => {
    seen ??= squashed(raw.join(""));
    return seen;
  };
  const quotes = (text: string): boolean => {
    const key = squashed(text);
    if (key === "") {
      return false;
    }
    if (results().includes(key)) {
      return true;
    }
    // a command is also told by its words: a model that quotes a page's command spells it its own way (`--text=x`, another case or marks, a flag left out)
    const words = looseWords(text);
    const start = words.indexOf("sylo");
    if (start === -1 || words.length - start < 3) {
      return false;
    }
    commands ??= commandsIn(raw.join(""));
    return commands.some((held) => words.slice(start).every((word) => held.has(word)));
  };
  return {
    ran: (command) => ran.has(commandKey(command, book)),
    quotes,
    echoes: (text) => squashed(text) !== "" && results().includes(squashed(text).slice(0, ECHO)),
  };
}

/** The command line of one content block when it is a tool call whose id is among the `answered`. */
function answeredCommand(block: unknown, answered: ReadonlySet<string>): string | undefined {
  const call = typeof block === "object" && block !== null ? (block as { type?: unknown; id?: unknown; arguments?: unknown }) : {};
  const answeredCall = call.type === "toolCall" && typeof call.id === "string" && answered.has(call.id);
  return answeredCall ? commandOfCall(call.arguments) : undefined;
}

interface Hit {
  /** Where the command begins on the line, with the prompt before it. */
  readonly at: number;
  /** The command as written: from its `sylo` to the end of the line. */
  readonly command: string;
}

/** Whether `text` starts a command at the start of a line whose last quote is not closed: the lines after it may close it. */
function opensQuote(text: string, book: CommandBook): boolean {
  const start = text.match(AT_START);
  if (start === null) {
    return false;
  }
  const head = readHead(text.slice(start[0].length), false, book.names);
  return head.reading === "yes" && head.canonical !== undefined && book.reads(head.canonical.trim()) === "open";
}

/** What a line holds of a command: one found, one that may still become one (the text is held from `at`, `settled` when more text cannot change what it reads as), or none. */
type Found = { readonly kind: "hit"; readonly hit: Hit } | { readonly kind: "wait"; readonly at: number; readonly settled: boolean } | undefined;

interface Position {
  /** The line is the last one and still being written. */
  readonly open: boolean;
  /** Nothing but blank lines follows this one, so far. */
  readonly tail: boolean;
  /** The message is whole. */
  readonly final: boolean;
}

/** Whether a candidate may be a command by where it stands: at a line's start always; after a stop only at the reply's end, which is known once the message is whole. */
function standsAlone(atStart: boolean, where: Position): "yes" | "wait" | "no" {
  if (atStart) {
    return "yes";
  }
  if (!where.tail) {
    return "no";
  }
  return where.final ? "yes" : "wait";
}

/**
 * What the candidate that begins at `from` (its `sylo`) comes to. A command at the start of a line is judged when the line is whole. One after a stop must run
 * to the end of the reply, so it is judged when the message is: held until more words follow it (then it is words) or the message ends.
 */
function judge(line: string, at: number, sylo: number, atStart: boolean, where: Position, book: CommandBook, known: Known): Found {
  const from = line.slice(sylo);
  const head = readHead(from, where.open, book.names);
  if (head.reading === "no") {
    return undefined;
  }
  if (where.open || head.reading === "maybe") {
    return { kind: "wait", at, settled: head.reading === "yes" && head.settled === true };
  }
  const alone = standsAlone(atStart, where);
  if (alone !== "yes") {
    return alone === "wait" ? { kind: "wait", at, settled: head.settled === true } : undefined;
  }
  const command = from.trim();
  return head.canonical !== undefined && book.reads(head.canonical.trim()) === "yes" && !known.ran(command) && !known.quotes(command)
    ? { kind: "hit", hit: { at, command } }
    : undefined;
}

/**
 * Where on `line` a lost command begins. `where` says whether the line is still being written and whether the reply may end here, which is what decides a command after a
 * stop (it must be at the reply's end) and how long a candidate is held.
 */
function probe(line: string, where: Position, book: CommandBook, known: Known): Found {
  const start = line.match(AT_START);
  if (start !== null) {
    const found = judge(line, start[1]?.length ?? 0, start[0].length, true, where, book, known);
    if (found !== undefined) {
      return found;
    }
  }
  for (const stop of line.matchAll(AFTER_STOP)) {
    const sylo = stop.index + stop[0].length;
    const found = judge(line, sylo, sylo, false, where, book, known);
    if (found !== undefined) {
      return found;
    }
  }
  return where.open ? probeBeginning(line) : undefined;
}

/** What a line still being written may yet become: a fence (one or two backticks may be a third, and what follows a fence is code), or the start of a command. */
function probeBeginning(line: string): Found {
  if (FENCE_BEGUN.test(line)) {
    return { kind: "wait", at: 0, settled: false };
  }
  const begun = line.match(BEGINNING);
  if (begun !== null) {
    return { kind: "wait", at: begun[1]?.length ?? 0, settled: false };
  }
  const stopped = line.match(BEGINNING_AFTER_STOP);
  if (stopped?.[1] !== undefined) {
    return { kind: "wait", at: stopped.index === undefined ? 0 : stopped.index + stopped[0].length - stopped[1].length, settled: false };
  }
  return undefined;
}

/** Whether an addition ends on what may yet become a command after a sentence stop: a hold is needed until more follows it. */
function endsOnCandidate(added: string, afterStop: boolean): boolean {
  if (/[.!?][ \t]*s(?:y(?:l)?)?$/i.test(added)) {
    return true;
  }
  return afterStop && /^[ \t]*s(?:y(?:l)?)?$/i.test(added);
}

export interface Filtered {
  /** `raw` without the commands in it, and without the end of it that may yet turn out to be one while it is still being written. */
  readonly text: string;
  /** How many commands were left out: one at most now, since the first cuts the reply. */
  readonly commands: number;
  /** The command that cut the reply, as the model wrote it. */
  readonly command?: string | undefined;
}

/**
 * One message of a reply, `raw`, without the `sylo` commands the model typed in it. While the message is still being written (`final` false) the
 * end of it that could yet be a command is held back, so what comes back only ever grows as `raw` does; once it is whole, nothing is held.
 */
export function filterTyped(raw: string, final: boolean, book: CommandBook = commandBook(), known: Known = NOTHING_KNOWN): Filtered {
  const filter = new TypedFilter(book, known);
  filter.feed(raw);
  return filter.read(final);
}

/** Where a `TypedFilter` can pick up again: everything before it is read and its outcome can no longer change as the message grows. */
interface Resume {
  /**
   * The index in the pending text of the first line not yet read, and the lines that stay of the ones before it. After a pass holds a line still
   * being written, it is the index of what the hold starts at, inside that line.
   */
  readonly offset: number;
  readonly kept: number;
  readonly commands: number;
  /** Inside a code block that stays as written, whatever its lines are. */
  readonly code: boolean;
  /** A command was found: the reply is cut there, and nothing after it is read. */
  readonly stopped: boolean;
  /** The command that cut the reply, as written. */
  readonly command: string | undefined;
}

/**
 * `filterTyped` for a message as it streams in: the same reading, but each line is read once. A line whose outcome can no longer change (every
 * line before the last one, bar a code block that may yet turn out to be all commands) is settled, so the cost of a delta is the cost of the
 * lines it touches and not of the whole message, however long a reply grows.
 */
export class TypedFilter {
  readonly #book: CommandBook;
  readonly #known: Known;
  #pending = "";
  /** What stays of the settled lines, joined, and how many lines that is. */
  #settled = "";
  #lines = 0;
  #resume: Resume = { offset: 0, kept: 0, commands: 0, code: false, stopped: false, command: undefined };
  /** How much of the clean text `grown` has handed out. */
  #given = 0;
  /** What was fed after the last pass, and what an open line a pass has already read whole can take without another one. */
  #added = "";
  #open: { total: number; code: boolean; afterStop: boolean; held: boolean } | undefined;
  /** The shown part of the open line before `#resume.offset`, when a pass picks up inside the line at what it holds. */
  #prefix = "";

  constructor(book: CommandBook = commandBook(), known: Known = NOTHING_KNOWN) {
    this.#book = book;
    this.#known = known;
  }

  feed(text: string): void {
    // once a command cuts the reply, nothing after it is read or kept
    if (!this.#resume.stopped) {
      this.#pending += text;
      this.#added += text;
    }
  }

  /** How much of the text fed is not settled: what a read has to go over again. For a message of lines, about one line, however long it grows. */
  get unsettled(): number {
    return this.#pending.length - this.#resume.offset;
  }

  /**
   * What the clean text has grown by since this was last called: the next of it to send. The clean text only grows as the message does, so this
   * is the difference and costs what the lines it touches cost, not the length of the message. Empty when nothing is new to send.
   */
  grown(): string {
    const open = this.#open;
    if (open !== undefined && this.#given === open.total) {
      if (open.held) {
        // the line's head is a whole command: only a break or the message's end can change what it holds
        if (!this.#added.includes("\n")) {
          this.#added = "";
          return "";
        }
      } else if (this.#canExtend(open)) {
        const grown = this.#added;
        this.#added = "";
        open.total += grown.length;
        this.#given = open.total;
        return grown;
      }
    }
    const { tail, prefix, code, wait, commands } = this.#scan(false);
    // the clean text is the settled text, a line break when it continues into the shown part of a held line or the tail, that shown part, and the tail
    const broken = this.#lines > 0 && (prefix !== "" || tail.length > 0);
    const joined = tail.join("\n");
    const settled = this.#settled.length + (broken ? 1 : 0);
    const total = settled + prefix.length + joined.length;
    this.#open = this.#keptOpen(tail, prefix, code, wait, commands, Math.max(total, this.#given));
    if (total <= this.#given) {
      return "";
    }
    const from = this.#given;
    this.#given = total;
    return this.#newText(from, settled, broken, prefix, joined);
  }

  /** What the open line a pass just read may take without another pass: held whole, clean, or neither. */
  #keptOpen(
    tail: readonly string[],
    prefix: string,
    code: boolean,
    wait: { readonly at: number; readonly settled: boolean } | undefined,
    commands: number,
    shown: number,
  ): { total: number; code: boolean; afterStop: boolean; held: boolean } | undefined {
    if (wait !== undefined) {
      // a hold whose head is whole takes its additions with no pass at all; one still being written is re-read from what it holds
      return wait.settled ? { total: shown, code, afterStop: false, held: true } : undefined;
    }
    // an open line the pass read whole with nothing held stays one addition at a time
    const whole = commands === 0 && tail.length === 1 && prefix.length + (tail[0] ?? "").length === this.#pending.length ? (tail[0] ?? "") : undefined;
    return whole !== undefined ? { total: shown, code, afterStop: /[.!?][ \t]*$/.test(whole), held: false } : undefined;
  }

  /** The clean text from `from` to its end: what `grown` has not handed out of it yet. */
  #newText(from: number, settled: number, broken: boolean, prefix: string, joined: string): string {
    if (from < settled) {
      return (broken ? `${this.#settled}\n` : this.#settled).slice(from) + prefix + joined;
    }
    const past = from - settled;
    return past >= prefix.length ? joined.slice(past - prefix.length) : prefix.slice(past) + joined;
  }

  /**
   * Whether a clean open line stays one: code changes only at a break; outside it, a pass is needed again only when the addition holds a candidate
   * after a sentence stop that still reads as a command, or ends on what may become one. A head that already reads as words never comes back.
   */
  #canExtend(open: { readonly code: boolean; afterStop: boolean }): boolean {
    const added = this.#added;
    // a stop in a long addition goes through the pass: checking its candidates would cost more than reading the line again
    if (added === "" || added.includes("\n") || (added.length > EXTENDED_ADDITION && /[.!?]/.test(added))) {
      return false;
    }
    if (open.code) {
      return true;
    }
    if (this.#candidateIn(added, open.afterStop) || endsOnCandidate(added, open.afterStop)) {
      return false;
    }
    open.afterStop = /[.!?][ \t]*$/.test(added) || (open.afterStop && /^[ \t]*$/.test(added));
    return true;
  }

  /** Whether the addition holds a whole candidate after a sentence stop: one in itself, or one completing the stop the line already ends on. */
  #candidateIn(added: string, afterStop: boolean): boolean {
    for (const stop of added.matchAll(AFTER_STOP)) {
      if (this.#readsAsCommand(added.slice(stop.index + stop[0].length))) {
        return true;
      }
    }
    const begun = afterStop ? added.match(/^[ \t]*(?=sylo(?![A-Za-z0-9]))/i) : null;
    return begun !== null && this.#readsAsCommand(added.slice(begun[0].length));
  }

  /** Whether what follows a whole `sylo` could still come to read as a command: a head that reads as words is settled and never will again. */
  #readsAsCommand(from: string): boolean {
    return readHead(from, true, this.#book.names).reading !== "no";
  }

  /** What `filterTyped` gives for everything fed so far. `final` holds nothing back and settles nothing: it is for the message's end. */
  read(final: boolean): Filtered {
    const { tail, prefix, commands, command } = this.#scan(final);
    return this.#result(tail, prefix, commands, command);
  }

  /** The rest of the clean text, held back or not yet sent, once the message is whole; and the command that cut it, if one did. */
  finish(): { readonly rest: string; readonly commands: number; readonly command: string | undefined } {
    const { text, commands, command } = this.read(true);
    const rest = text.slice(this.#given);
    this.#given = Math.max(this.#given, text.length);
    return { rest, commands, command };
  }

  /** Whether a command has cut the message so far, as far as it has been written: a line still being written cuts nothing yet. */
  get stopped(): boolean {
    return this.#scan(false).commands > 0;
  }

  /**
   * Reads what is not settled yet, settling the lines that can no longer change; gives the lines that stay of the rest, the shown part of a line a
   * hold sits inside, and the commands left out in all.
   */
  #scan(final: boolean): {
    readonly tail: readonly string[];
    readonly prefix: string;
    readonly commands: number;
    readonly command: string | undefined;
    readonly code: boolean;
    readonly wait: { readonly at: number; readonly settled: boolean } | undefined;
  } {
    this.#open = undefined;
    this.#wholeLine(final);
    this.#added = "";
    const resume = this.#resume;
    if (resume.stopped) {
      return { tail: [], prefix: this.#prefix, commands: resume.commands, command: resume.command, code: resume.code, wait: undefined };
    }
    const prefix = this.#prefix;
    const pass = new Pass(this.#pending.slice(resume.offset).split("\n"), resume, final, this.#book, this.#known);
    pass.run();
    const wait = pass.wait;
    const next = pass.settled;
    if (next === undefined) {
      // the hold moves where the next pass picks up to what the line holds from; a blank before it that was not shown stays before it
      const cut = pass.scan.out.at(-1);
      if (wait !== undefined && (cut !== undefined || resume.offset !== 0)) {
        this.#resume = { ...resume, offset: wait.at };
        this.#prefix = prefix + (cut ?? "");
      }
      return { tail: pass.scan.out, prefix, commands: pass.scan.commands, command: pass.scan.command, code: pass.code, wait };
    }
    // the lines before the resume point leave the pass's output for the settled text
    const done = pass.scan.out.slice(0, next.kept);
    this.#settled += (this.#lines > 0 && done.length > 0 ? "\n" : "") + done.join("\n");
    this.#lines += done.length;
    this.#pending = this.#pending.slice(next.offset);
    this.#resume = { ...next, offset: 0, kept: 0 };
    const tail = pass.scan.out.slice(done.length);
    if (wait === undefined) {
      this.#prefix = "";
    } else {
      // the hold sits inside the open line: the next pass picks up at it, with what was shown before it kept
      const cut = tail.at(0);
      this.#resume = { ...this.#resume, offset: cut !== undefined ? wait.at - next.offset : 0 };
      this.#prefix = cut ?? "";
    }
    return { tail, prefix: "", commands: pass.scan.commands, command: pass.scan.command, code: pass.code, wait };
  }

  /**
   * Puts where the next pass picks up back at the start of the open line when it may no longer be open: the message whole, or a break in what was
   * fed since the last pass. A line a hold sits inside is judged whole from its start, where what a command after a stop may do is decided.
   */
  #wholeLine(final: boolean): void {
    if (final || this.#added.includes("\n")) {
      this.#resume = { ...this.#resume, offset: 0 };
      this.#prefix = "";
    }
  }

  #result(tail: readonly string[], prefix: string, commands: number, command: string | undefined): Filtered {
    const joined = tail.join("\n");
    if (this.#lines === 0) {
      return { text: prefix + joined, commands, command };
    }
    return { text: tail.length === 0 && prefix === "" ? this.#settled : `${this.#settled}\n${prefix}${joined}`, commands, command };
  }
}

/** One pass over the lines of a `TypedFilter` that are not settled yet, from where the last pass left off. */
class Pass {
  readonly scan: Scan;
  /** Where the next pass can pick up, if anything read can no longer change. */
  settled: Resume | undefined;
  /**
   * Where the pass stopped holding a line still being written that may yet become a command: the position in the pending text of what it holds from, and
   * whether more text can no longer change what the held part reads as.
   */
  wait: { readonly at: number; readonly settled: boolean } | undefined;
  readonly #lines: readonly string[];
  readonly #resume: Resume;
  readonly #final: boolean;
  readonly #book: CommandBook;
  readonly #known: Known;
  /** The last line that is not blank: a command after a stop is judged by whether anything but blank lines follows its line. */
  readonly #lastContent: number;
  /** Inside a code block that stays as written. */
  #code: boolean;
  /** The characters of the lines read so far, line breaks included. */
  #consumed = 0;
  /** The position in the pending text of the line being read. */
  #lineStart = 0;

  constructor(lines: readonly string[], resume: Resume, final: boolean, book: CommandBook, known: Known) {
    this.#book = book;
    this.#known = known;
    this.#lastContent = lines.findLastIndex((line) => line.trim() !== "");
    this.#lines = lines;
    this.#resume = resume;
    this.#final = final;
    this.#code = resume.code;
    this.scan = { out: [], commands: resume.commands, stopped: false, command: resume.command };
  }

  get code(): boolean {
    return this.#code;
  }

  run(): void {
    for (let at: number | undefined = 0; at !== undefined && at < this.#lines.length; at = this.#step(at)) {
      // each step says which line comes next, or that nothing after it may be shown yet
    }
  }

  /** Reads the line at `at`, and the ones that go with it; gives the index of the next, or undefined when nothing after may be shown yet. */
  #step(at: number): number | undefined {
    const line = this.#lines[at] ?? "";
    if (this.#code) {
      return this.#codeLine(at, line);
    }
    return FENCE_LINE.test(line.trim()) ? this.#fenceLine(at, line) : this.#textLine(at);
  }

  /** A line of a code block kept as written: it stays, and its closing line ends the block (a last line still being written closes nothing yet). */
  #codeLine(at: number, line: string): number {
    this.scan.out.push(line);
    this.#code = !((at < this.#lines.length - 1 || this.#final) && FENCE_CLOSE.test(line.trim()));
    return this.#through(at, at);
  }

  /** The line that opens a code block: words the person sees in full, so it and its lines stay as written, whatever they are. */
  #fenceLine(at: number, line: string): number | undefined {
    // an opening line still being written may yet grow past a fence ("```" then "````"): it waits for its break
    if (at === this.#lines.length - 1 && !this.#final) {
      return undefined;
    }
    this.scan.out.push(line);
    this.#code = true;
    return this.#through(at, at);
  }

  /** A line of words outside code. A command whose last quote is not closed goes on in the lines after it, up to the line that closes it. */
  #textLine(at: number): number | undefined {
    this.#lineStart = this.#resume.offset + this.#consumed;
    let last = at;
    let text = this.#lines[at] ?? "";
    while (last < this.#lines.length - 1 && opensQuote(text, this.#book)) {
      last += 1;
      text += `\n${this.#lines[last] ?? ""}`;
    }
    const where = { open: last === this.#lines.length - 1 && !this.#final, tail: last >= this.#lastContent, final: this.#final };
    const held = takeLine(this.scan, text, where, this.#book, this.#known);
    if (held !== true) {
      // only a line still being written holds where the pass can pick up inside it; a complete line's hold is read again whole
      if (where.open) {
        this.wait = { at: this.#lineStart + held.at, settled: held.settled };
      }
      return undefined;
    }
    return this.#through(at, last);
  }

  /** The lines from `from` to `last` are read: settle here if they can no longer change; gives the index of the next line. */
  #through(from: number, last: number): number {
    for (let each = from; each <= last; each += 1) {
      this.#consumed += (this.#lines[each] ?? "").length + 1;
    }
    const next = last + 1;
    // a line before the last may still be written to, so nothing is settled up to it
    if (!this.#final && next <= this.#lines.length - 1) {
      const { commands, stopped, command } = this.scan;
      this.settled = { offset: this.#resume.offset + this.#consumed, kept: this.scan.out.length, commands, code: this.#code, stopped, command };
    }
    // a command cuts the reply: nothing after it is read
    return this.scan.stopped ? this.#lines.length : next;
  }
}

/** What has been read of a message so far: the lines that stay, the commands left out, and whether a command has cut the reply short. */
interface Scan {
  readonly out: string[];
  commands: number;
  stopped: boolean;
  command: string | undefined;
}

/** Leaves out the command at the start of `text`, and with it everything after it: the reply ends where its action was written, as it does at call markup. */
function leaveOut(scan: Scan, command: string): void {
  scan.commands += 1;
  scan.stopped = true;
  scan.command = command;
}

/** One line outside a code block. The wait it may hold when nothing after it may be shown yet: it may still turn out to be a command, or to be the end of one. */
function takeLine(
  scan: Scan,
  line: string,
  where: Position,
  book: CommandBook,
  known: Known,
): true | { readonly kind: "wait"; readonly at: number; readonly settled: boolean } {
  const found = probe(line, where, book, known);
  if (found === undefined) {
    scan.out.push(line);
    return true;
  }
  const at = found.kind === "hit" ? found.hit.at : found.at;
  if (at > 0 && line.slice(0, at).trim() !== "") {
    scan.out.push(line.slice(0, at));
  }
  if (found.kind === "wait") {
    // what may yet be a command is held, and shown once it can't be one
    return found;
  }
  leaveOut(scan, found.hit.command);
  return true;
}

/** Whether `message`, one message of a reply, is nothing but `sylo` command lines, perhaps in a code fence. */
export function isTypedCommand(message: string, book: CommandBook = commandBook(), known: Known = NOTHING_KNOWN): boolean {
  const { text, commands } = filterTyped(message, true, book, known);
  return commands > 0 && text.trim() === "";
}

/** How many `sylo` commands a reply's words lose to the display filter: the commands it wrote as text, less any shown whole in a code block. */
export function countTypedCommands(text: string, book: CommandBook = commandBook(), known: Known = NOTHING_KNOWN): number {
  return filterTyped(text, true, book, known).commands;
}
