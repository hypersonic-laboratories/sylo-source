// What the person sees while a turn works (the client protocol, rules 57 to 60): a command line your Sylo runs, as a step in plain words,
// or nothing when the command is only for itself (its help, the time, its tasks, which report through their own frames).
import { syloCommandLine } from "@sylo/cli/catalog";
import type { CommandLine } from "@sylo/cli/command-line";
import type { ActionDefinition } from "@sylo/cli/definition";
import { tokenize } from "@sylo/cli/parse";
import type { Observation } from "@sylo/protocol/box/observation";
import { type ComputerWord, forComputer, PICTURE_STEP_LABELS } from "@sylo/protocol/client/frames";
import { MAX_RUN_HISTORY_STEPS } from "@sylo/protocol/client/journal";
import { plainTitle } from "@sylo/protocol/client/plain-title";
import { classify } from "@sylo/protocol/host/ops";
import { appOfCall } from "./hosts.ts";
import type { RunStep } from "./store.ts";

export type StepKind = "search" | "read" | "memory" | "device" | "other";

export interface StepWords {
  readonly kind: StepKind;
  readonly label: string;
  /** The site a `read` step opened: a host name. */
  readonly site?: string;
  /** The app a `device` step works in on the person's Mac, as the client protocol names it. */
  readonly app?: string;
  /** A task's step only: one more plain line under the label (client protocol, rule 849). Never set for a turn's step. */
  readonly detail?: string;
  /** A task's step only: what the step was given (rule 849), kept with it; the answer comes when the step ends. Never set for a turn's step. */
  readonly call?: string;
}

/**
 * Hears of a command as it starts; what it returns hears whether it went through. `generic` is what the command line's own catalogue says of the
 * action it runs (`genericStep`), for a task to show a step for a command that has no words of its own here. `app` is the step of a Hub app's tool
 * (`hubAppStep`): the person added that app, so a turn shows its run as it shows a page it reads.
 */
export type CommandWatch = (command: string, generic: StepWords | undefined, app: StepWords | undefined, keepsCall: boolean) => StepEnd | undefined;

/** How a command's step ends: whether it went through and, for a step that keeps it, the answer it got (client protocol, rule 849). */
export type StepEnd = (ok: boolean, answer?: string, code?: string) => void;

/** The longest `call` and `result` of a step, in code points (the client protocol's `MAX_STEP_CALL` and `MAX_STEP_RESULT`). */
export const MAX_CALL = 160;
export const MAX_RESULT = 300;

/**
 * `text` as the one line a step's `call` or `result` is: its white space and control characters laid flat, at most `max` code points, closed with
 * "…" when cut; undefined when nothing is left. Never half a character.
 */
export function keptLine(text: string | undefined, max: number): string | undefined {
  // eslint-disable-next-line no-control-regex
  const flat =
    text === undefined
      ? undefined
      : plainAddresses(text)
          .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
          .trim();
  if (flat === undefined || flat === "") {
    return undefined;
  }
  const characters = Array.from(flat);
  return characters.length <= max
    ? flat
    : `${characters
        .slice(0, max - 1)
        .join("")
        .trimEnd()}…`;
}

/**
 * The namespaces whose steps keep a `call` and `result` (client protocol, rule 849): those whose command lines and answers are plain work the person
 * asked for. Any other namespace keeps neither, so a namespace nobody has decided on keeps nothing. Left out on purpose: `mac` and `vault` (what is typed
 * and read there is the person's own, and the spec says no step of either carries a call), `browser` (a browser step has its own call), and `remote`
 * and `details`, whose answers can hold keys, environment values, passport and identity numbers, `people`, whose lines and answers hold what the person and a
 * contact wrote to each other, and `journal`, whose answers are the person's own
 * journal: a kept copy would sit in the run's record outside the journal's own withdrawal (erasing a conversation takes the journal's words and not a step's), and may hold
 * a masked detail or a sensitive word; the step's label still says what was read. A Hub app the person added keeps them.
 */
const KEEPS_CALL: ReadonlySet<string> = new Set([
  "about",
  "calc",
  "calendar",
  "call",
  "chat",
  // Your Sylo's coder works there: what a program printed and a file read go through the one masker (`withoutTokens`) before they are an answer, so a step keeps the scrubbed text.
  "computer",
  "doc",
  "feed",
  "files",
  "image",
  "ledger",
  "mail",
  "memory",
  "note",
  "page",
  "remind",
  "schedule",
  "skill",
  "task",
  "time",
  "todo",
  "ui",
  "video",
  "weather",
  "web",
]);

/** Whether a step of the parsed action in `namespace` keeps its command line and answer. Decided from the namespace the command line parsed, never from the text the model wrote. */
export function keepsCall(namespace: string, hubApp: boolean): boolean {
  return hubApp || KEEPS_CALL.has(namespace);
}

/** The most text (words, call and result, in UTF-16 units) that the steps of one run's stored record hold: about 700 KB at the worst, well under a Durable Object row. */
export const MAX_RECORD_TEXT = 240_000;

/**
 * A run's steps as its record keeps them: the newest `MAX_RUN_HISTORY_STEPS`, and while their text is more than `MAX_RECORD_TEXT`, the oldest message the task
 * wrote (`wrote`, up to 4000 characters each) goes first. Every other step is short, so what is left is always within the budget.
 */
export function recordedSteps(steps: readonly RunStep[]): RunStep[] {
  const kept = steps.slice(-MAX_RUN_HISTORY_STEPS);
  const size = (step: RunStep): number => (step.words?.length ?? 0) + (step.call?.length ?? 0) + (step.result?.length ?? 0);
  let spent = kept.reduce((sum, step) => sum + size(step), 0);
  if (spent <= MAX_RECORD_TEXT) {
    return kept;
  }
  const dropped = new Set<RunStep>();
  for (const step of kept) {
    if (spent <= MAX_RECORD_TEXT) {
      break;
    }
    if (step.kind === "wrote") {
      dropped.add(step);
      spent -= size(step);
    }
  }
  return kept.filter((step) => !dropped.has(step));
}

/** Any `scheme://` address, so one that is not http or https is left out whole as well. */
const ANY_ADDRESS = /\b[a-z][a-z0-9+.-]*:\/\/\S+/giu;

/** The longest run of letters, digits and `_-~=.` that a path segment may be before it reads as a bearer token. */
const TOKEN_SEGMENT = /^(?=.*\d)[A-Za-z0-9_~=.-]{20,}$/u;

/** An address as `hostAndPath` reads it, with a path segment that looks like a token (a sign-in, reset or share code) left out. */
function plainAddress(address: string): string {
  const trimmed = address.replace(/[.,;:!?'")\]>}]+$/u, "");
  const rest = address.slice(trimmed.length);
  const shown = hostAndPath(trimmed);
  if (shown === undefined) {
    return `a page${rest}`;
  }
  const [host = "", ...path] = shown.split("/");
  return `${[host, ...path.map((part) => (TOKEN_SEGMENT.test(part) ? "…" : part))].join("/")}${rest}`;
}

/** `text` with each http or https address cut to its host and path: no query, fragment, sign-in or token-like path segment. */
function plainAddresses(text: string): string {
  return text.replace(ANY_ADDRESS, plainAddress);
}

/** `words` with the command line it ran from (client protocol, rule 849); the caller decides from the parsed namespace (`keepsCall`) whether the step may keep it. */
export function withCall(words: StepWords, command: string): StepWords {
  const call = keptLine(command, MAX_CALL);
  return call === undefined ? words : { ...words, call };
}

/**
 * Whose step it is, which only picks the room a label has. A turn's step pill reads as a line under the chat ("Searching the web") and holds 120
 * characters; a task's step is the same line in a timeline, with no subject, and holds 80 (the client protocol, rule 635).
 */
export type StepVoice = "turn" | "task";

const MAX_QUOTED = 80;
// A turn's step label holds 120 characters and a helper's 80 (the client protocol); a host may run to 253, and the frame carries it whole in `site`.
const MAX_TURN_LABEL = 120;
const MAX_HELPER_LABEL = 80;
const HOST_NAME = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

/**
 * The step a command is. A command that is none, and spells its action by a synonym (the commands spec, rule 31), is the step of the action it
 * means, so `sylo note delete` is the step `sylo note remove` is. The catalogue is built only for such a line, never for a step that reads.
 * A task's step is said as a turn's is, only shorter (rule 635). `computer` is the word for the person's computers, read only for a `sylo mac` step.
 */
export function stepFor(command: string, voice: StepVoice = "turn", computer?: () => ComputerWord): StepWords | undefined {
  return wordsFor(command, voice === "turn" ? MAX_TURN_LABEL : MAX_HELPER_LABEL, computer);
}

/** The step a tool of the Hub app `title` is: "Using Meeting notes", never what it was given or what it answered. */
export function hubAppStep(title: string): StepWords {
  return { kind: "other", label: fitLabel(`Using ${plainTitle(title) || title}`, MAX_HELPER_LABEL) };
}

function wordsFor(command: string, max: number, computer: (() => ComputerWord) | undefined): StepWords | undefined {
  const step = stepOf(command, max, computer);
  if (step !== undefined || !command.startsWith("sylo ")) {
    return step;
  }
  const meant = catalogue().canonical(command);
  return meant === command ? undefined : stepOf(meant, max, computer);
}

let built: CommandLine<unknown> | undefined;
/** The command line whose catalogue spells a synonym as the action it means: built once, on the first line that needs it. */
function catalogue(): CommandLine<unknown> {
  built ??= syloCommandLine({ testActions: false }) as CommandLine<unknown>;
  return built;
}

const NOTION_WRITES: ReadonlyMap<string, string> = new Map([
  ["notion.add-page", "Adding a page in Notion"],
  ["notion.add-row", "Adding a row in Notion"],
  ["notion.append", "Adding to a Notion page"],
  ["notion.update-page", "Changing a Notion page"],
  ["notion.comment", "Commenting in Notion"],
]);

function stepOf(command: string, max: number, computer: (() => ComputerWord) | undefined): StepWords | undefined {
  const siteRoom = max - "Reading ".length;
  const tokens = tokenize(command);
  if (!tokens.ok) {
    return undefined;
  }
  const [program, namespace, action, ...rest] = tokens.words;
  if (program !== "sylo") {
    return undefined;
  }
  const flags = flagsOf(rest);
  if (namespace === "mac") {
    return macStep(action, rest, flags, computer?.() ?? "Mac");
  }
  if (namespace === "skill") {
    return skillStep(action, rest, flags, max);
  }
  switch (`${namespace} ${action}`) {
    case "web search": {
      const query = oneLine(flags.get("query"));
      return { kind: "search", label: query === undefined ? "Searching the web" : quoting("Searching the web for “", query, "”", max) };
    }
    case "web read": {
      const site = hostOf(flags.get("url"));
      return site === undefined ? { kind: "read", label: "Reading a page" } : { kind: "read", label: `Reading ${clippedHost(site, siteRoom)}`, site };
    }
    case "note add":
      return { kind: "memory", label: "Noting that down" };
    case "note list":
    case "note search":
    case "note subjects":
      return { kind: "memory", label: "Looking through your facts" };
    // One label for both, and for a call that finds the note changed and changes nothing: what was done is for the change itself to say.
    case "note edit":
    case "note remove":
      return { kind: "memory", label: "Updating your facts" };
    case "page list":
    case "page read":
      return { kind: "memory", label: "Looking through Mepedia" };
    case "page write":
    case "page correct":
    case "page forget":
      return { kind: "memory", label: "Updating Mepedia" };
    // What a session's lines say is the program's, never a step's: the step names only what was looked at.
    case "remote list":
    case "remote status":
      return { kind: "other", label: "Checking your coding sessions" };
    case "remote read":
      return { kind: "other", label: "Reading a coding session" };
    // A change to the person's Notion runs with no card, so it is shown as a step, said from the tool's own name and never from what the model typed.
    case "app draft": {
      const label = NOTION_WRITES.get(flags.get("tool") ?? "");
      return label === undefined ? undefined : { kind: "other", label };
    }
    case "image make":
      return pictureStep(flags.get("shape"));
    case "weather forecast": {
      const place = oneLine(flags.get("place"));
      return { kind: "other", label: place === undefined ? "Checking the weather" : quoting("Checking the weather in ", place, "", max) };
    }
    default:
      return undefined;
  }
}

/** A picture takes a while: its step names the shape it is drawn in (rule 58's labels), never its words, so a client can hold the picture's place in that shape. */
function pictureStep(shape: string | undefined): StepWords {
  return { kind: "other", label: shape === "wide" || shape === "tall" ? PICTURE_STEP_LABELS[shape] : PICTURE_STEP_LABELS.square };
}

const MAC_LABELS: ReadonlyMap<string, string> = new Map([
  ["click", "Clicking in an app on your Mac"],
  ["type", "Typing in an app on your Mac"],
  ["key", "Pressing keys on your Mac"],
  ["scroll", "Scrolling in an app on your Mac"],
  ["open", "Opening something on your Mac"],
  ["menu", "Choosing a menu item on your Mac"],
  ["notes_search", "Looking through Notes on your Mac"],
  ["notes_read", "Reading a note on your Mac"],
  ["notes_add", "Adding a note on your Mac"],
  ["notes_append", "Adding to a note on your Mac"],
  ["notes_delete", "Deleting a note on your Mac"],
  ["calendar_list", "Checking your calendar on your Mac"],
  ["calendar_add", "Adding an event on your Mac"],
  ["calendar_change", "Changing an event on your Mac"],
  ["calendar_delete", "Deleting an event on your Mac"],
  ["app_launch", "Opening an app on your Mac"],
  ["software_check", "Checking what is installed on your Mac"],
  ["software_install", "Installing software on your Mac"],
  ["software_install_file", "Installing from a file on your Mac"],
  ["files_list", "Looking in a folder on your Mac"],
  ["files_find", "Searching your files on your Mac"],
  ["files_read", "Reading a file on your Mac"],
  ["files_read_bytes", "Bringing a file from your Mac into Files"],
  ["files_write", "Writing a file on your Mac"],
  ["files_move", "Moving a file on your Mac"],
  ["files_folder", "Making a folder on your Mac"],
  ["files_trash", "Moving a file to the Trash on your Mac"],
  ["code_exec", "Running code on your Mac"],
  ["obsidian_vaults", "Looking at your Obsidian vaults on your Mac"],
  ["obsidian_search", "Searching your Obsidian notes on your Mac"],
  ["obsidian_read", "Reading an Obsidian note on your Mac"],
  ["obsidian_write", "Writing an Obsidian note on your Mac"],
  ["mail_search", "Searching your mail on your Mac"],
  ["mail_read", "Reading an email on your Mac"],
  ["mail_draft", "Drafting an email on your Mac"],
  ["mail_send", "Sending an email in Mail on your Mac"],
  ["messages_chats", "Looking at your chats on your Mac"],
  ["messages_read", "Reading a chat on your Mac"],
  ["messages_open", "Opening a chat on your Mac"],
  ["messages_send", "Sending a message in Messages on your Mac"],
  ["contacts_find", "Looking someone up in Contacts on your Mac"],
  ["contacts_export", "Saving your contacts as a file on your Mac"],
  ["whatsapp_open", "Opening a chat in WhatsApp on your Mac"],
  ["whatsapp_send", "Sending a message in WhatsApp on your Mac"],
]);

const APP_NAMES: ReadonlyMap<string, string> = new Map([
  ["notes", "Notes"],
  ["calendar", "Calendar"],
  ["mail", "Mail"],
  ["messages", "Messages"],
  ["whatsapp", "WhatsApp"],
  ["contacts", "Contacts"],
  ["safari", "Safari"],
  ["chrome", "Chrome"],
]);

// A name the person would know an app by, never a bundle id such as com.example.app.
const APP_NAME = /^[\p{L}\p{N}][\p{L}\p{N} &+'-]{0,39}$/u;

/**
 * A `sylo mac` action that calls the person's Mac, as a step: an action is named as its op is, with hyphens. What your Sylo answers by
 * itself (which Macs are online, choosing one, waiting for one) is no step, and neither is an action's manual.
 */
function macStep(action: string | undefined, words: readonly string[], flags: ReadonlyMap<string, string>, computer: ComputerWord): StepWords | undefined {
  // `files-share` reads the file's bytes with the Mac's one op for them (commands rule 218), so it is a step of that op.
  const op = action === "files-share" ? "files_read_bytes" : (action?.replaceAll("-", "_") ?? "");
  if (op === "status" || classify(op) === undefined || words.includes("--help")) {
    return undefined;
  }
  const app = appOfCall(op, Object.fromEntries(flags));
  // The app's name is the model's or the person's word, never ours, so only the closing "on your Mac" is said for their computer.
  const label =
    op === "look"
      ? `Looking at ${shownApp(app, flags.get("app"))} ${forComputer("on your Mac", computer)}`
      : forComputer(MAC_LABELS.get(op) ?? "Working on your Mac", computer);
  return { kind: "device", label, ...(app === undefined ? {} : { app }) };
}

function shownApp(app: string | undefined, typed: string | undefined): string {
  const known = APP_NAMES.get(app ?? "");
  if (known !== undefined) {
    return known;
  }
  const name = oneLine(typed);
  return name !== undefined && APP_NAME.test(name) ? name : "an app";
}

/** `--name value` and `--name=value`, the first of each name. */
function flagsOf(words: readonly string[]): ReadonlyMap<string, string> {
  const flags = new Map<string, string>();
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word === undefined || !word.startsWith("--")) {
      continue;
    }
    const equals = word.indexOf("=");
    const name = equals === -1 ? word.slice(2) : word.slice(2, equals);
    const value = equals === -1 ? words[i + 1] : word.slice(equals + 1);
    if (value !== undefined && !flags.has(name)) {
      flags.set(name, value);
    }
  }
  return flags;
}

/** A skill looked for or read: the step names what was asked, or the skill by its id as a person says it ("Book a flight"), never the body. */
function skillStep(action: string | undefined, rest: readonly string[], flags: ReadonlyMap<string, string>, max: number): StepWords | undefined {
  if (action === "search") {
    const query = oneLine(flags.get("query"));
    return { kind: "memory", label: query === undefined ? "Looking for a skill" : quoting("Looking for a skill for “", query, "”", max) };
  }
  if (action === "read") {
    const id = flags.get("name") ?? rest.find((word) => !word.startsWith("--"));
    return { kind: "read", label: id === undefined || flags.get("file") !== undefined ? "Reading a skill" : `Reading the skill ${skillWords(id)}` };
  }
  if (action === "inspect") {
    const id = flags.get("name") ?? rest.find((word) => !word.startsWith("--"));
    return { kind: "read", label: id === undefined ? "Looking at a Hub item" : `Looking at ${skillWords(id)}` };
  }
  return undefined;
}

/** A skill's id as a person reads it: `book-a-flight` as "Book a flight". */
function skillWords(id: string): string {
  const words = id.replaceAll("-", " ").trim();
  return clipped(`${words.charAt(0).toUpperCase()}${words.slice(1)}`);
}

function oneLine(value: string | undefined): string | undefined {
  const line = value?.replace(/\s+/g, " ").trim();
  return line === undefined || line === "" ? undefined : line;
}

/**
 * A label that names what it works on: `before`, the object, `after`, whole inside `max` characters. The object gives way, cut with an ellipsis inside its
 * quotes, so the label is never cut after its preposition by `fitLabel` ("Searching the web for…" with no object: a long first word of it does not fit
 * the room left, and `fitLabel` cuts back to the last space).
 */
function quoting(before: string, object: string, after: string, max: number): string {
  const room = Math.min(MAX_QUOTED, max - Array.from(before + after).length);
  const characters = Array.from(object);
  if (characters.length <= room) {
    return `${before}${object}${after}`;
  }
  // cut where a word ends, as `fitLabel` does; inside a word only when the room holds no space (a long address)
  const fits = characters.slice(0, Math.max(1, room - 1));
  const cutAt = characters[fits.length] === " " ? fits.length : fits.lastIndexOf(" ");
  const kept = (cutAt > 0 ? fits.slice(0, cutAt) : fits).join("").replace(/[\s,;:–—-]+$/u, "");
  return `${before}${kept}…${after}`;
}

/** At most `MAX_QUOTED` characters as the person counts them, never half of one. */
function clipped(text: string): string {
  const characters = Array.from(text);
  return characters.length <= MAX_QUOTED ? text : `${characters.slice(0, MAX_QUOTED - 1).join("")}…`;
}

/**
 * At most `max` characters as the person counts them, cut where a word ends and closed with "…" (which counts in the `max`), never half a
 * character or a half word. A first word that alone is too long is cut inside it, so a long address still says something.
 */
export function fitLabel(raw: string, max: number): string {
  // a label is the words alone (no emoji, Markdown mark or stray symbol), as every screen draws one; text with no word in it stays as written
  const text = plainTitle(raw) || raw;
  const characters = Array.from(text);
  if (characters.length <= max) {
    return text;
  }
  const room = characters.slice(0, max - 1);
  // the cut keeps whole words: back to the last space, or the whole room when the next character is one
  const cutAt = characters[max - 1] === " " ? room.length : room.lastIndexOf(" ");
  const kept = (cutAt > 0 ? room.slice(0, cutAt) : room).join("").replace(/[\s,;:–—-]+$/u, "");
  return `${kept}…`;
}

/** A host too long for the label, cut from the left so the part a person recognizes stays. Hosts are ASCII here, so length counts characters. */
function clippedHost(host: string, room: number): string {
  return host.length <= room ? host : `…${host.slice(host.length - (room - 1))}`;
}

function hostOf(url: string | undefined): string | undefined {
  if (url === undefined) {
    return undefined;
  }
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
  return host.length <= 253 && HOST_NAME.test(host) ? host : undefined;
}

/** Namespaces whose commands are never a task's step: they only serve the run itself or report through frames of their own (its tasks, its page of blocks, the clock, its help), or open the Vault, which answers on a card; and `mac`, whose steps are all the words above (what is left of it answers by itself). */
const OWN_NAMESPACES: ReadonlySet<string> = new Set(["task", "ui", "time", "about", "vault", "mac", "hands", "test", "probe", "canary", "pingpong"]);
/** Lookups of what an app can do: like a manual, not a step of work. */
const LOOKUP_ACTIONS: ReadonlySet<string> = new Set(["app search", "app help"]);

/** Whether a command makes no step of the task's: it only serves the run itself, asks for help or looks up what an app can do. */
function makesNoStep(namespace: string, action: string): boolean {
  return namespace === "help" || OWN_NAMESPACES.has(namespace) || LOOKUP_ACTIONS.has(`${namespace} ${action}`);
}

/** The longest second line a step carries (the client protocol's `MAX_STEP_DETAIL`). */
const MAX_DETAIL = 120;
/** A value this short without a space is an id, a ref or a key name: not something to say to the person. */
const SHORT_TOKEN = /^\S{1,8}$/u;

/** Who a step's words are for. The default voice is the catalogue's own (third person); `you` speaks to the person, as a mode that says so shows its task's steps. */
export type GenericVoice = "you";

/** Words that follow a subject and end in "s" without being a verb of it. */
const NOT_VERBS: ReadonlySet<string> = new Set([
  "always",
  "sometimes",
  "perhaps",
  "this",
  "his",
  "its",
  "as",
  "us",
  "yes",
  "thus",
  "besides",
  "less",
  "unless",
  "across",
]);
/** The few verbs whose "he" form is not the plain one with an "s". */
const PLAIN_VERB: Readonly<Record<string, string>> = { is: "are", has: "have", does: "do", was: "were", goes: "go" };

/** A verb in the form a third person takes ("asks", "organizes", "has") as "you" takes it ("ask", "organize", "have"). */
function forYou(verb: string): string {
  const word = verb.toLowerCase();
  const plain = PLAIN_VERB[word];
  if (plain !== undefined) {
    return plain;
  }
  if (NOT_VERBS.has(word) || !word.endsWith("s") || word.endsWith("ss") || word.length < 3) {
    return verb;
  }
  if (word.endsWith("ies")) {
    return `${verb.slice(0, -3)}y`;
  }
  return /(?:ch|sh|x|zz)es$/u.test(word) ? verb.slice(0, -2) : verb.slice(0, -1);
}

/** `to` in the case of the first letter of `found`. */
function likeCase(found: string, to: string): string {
  return found.charAt(0) === found.charAt(0).toUpperCase() ? `${to.charAt(0).toUpperCase()}${to.slice(1)}` : to;
}

/** A catalogue summary is written to the model: its own "you" is the model, who is Sylo to the person. */
const MODEL_TO_SYLO: readonly (readonly [RegExp, string])[] = [
  [/\byourself\b/giu, "Sylo"],
  [/\byour\b/giu, "Sylo's"],
  [/\byou\b/giu, "Sylo"],
];

/** The words of a catalogue summary about the person, in the order they are put right: the longer phrase before the word it holds. */
const TO_YOU: readonly (readonly [RegExp, string])[] = [
  [/\bthe person's\b/giu, "your"],
  [/\bthe person\b/giu, "you"],
  [/\bthemselves\b/giu, "yourself"],
  [/\btheirs\b/giu, "yours"],
  [/\btheir\b/giu, "your"],
  [/\bthem\b/giu, "you"],
  [/\bthey're\b/giu, "you're"],
  [/\bthey've\b/giu, "you've"],
  [/\bthey\b/giu, "you"],
];

/**
 * A clause the catalogue wrote about the person ("List their own details", "Start Claude Code in a folder on one of their computers") as it speaks to them
 * ("List your own details"). The catalogue is written to the model, so its own "you" becomes Sylo first ("the documents you wrote" is "the documents Sylo wrote"),
 * and a verb after the person as its subject takes "you"'s form ("the person asks" is "you ask"). The case of a word's first letter is kept.
 */
export function toThem(clause: string): string {
  let spoken = clause;
  for (const [model, sylo] of MODEL_TO_SYLO) {
    spoken = spoken.replace(model, sylo);
  }
  // "your Sylo" (the person's) is Sylo already, and Sylo takes the third person's verb ("the page you are on" is "the page Sylo is on")
  spoken = spoken
    .replace(/\bSylo's Sylo\b/gu, "Sylo")
    .replace(/\bSylo (are|have|do|were)\b/gu, (_found, verb: string) => `Sylo ${{ are: "is", have: "has", do: "does", were: "was" }[verb] ?? verb}`);
  spoken = spoken.replace(/\b(the person|they)\s+([A-Za-z]+)\b/giu, (found, _subject: string, verb: string) => `${likeCase(found, "you")} ${forYou(verb)}`);
  for (const [about, to] of TO_YOU) {
    spoken = spoken.replace(about, (found) => likeCase(found, to));
  }
  return spoken;
}

/** The first clause of a catalogue summary, with no stop at its end: what a step says of the action. */
function firstClause(summary: string): string | undefined {
  const clause = summary.split(/[:;,]| by |\. /u)[0]?.replace(/[\s.]+$/u, "");
  return clause === undefined || clause === "" ? undefined : clause;
}

/**
 * The words for a command the hand-made ones above don't know, from what its own action's definition says: the first clause of its summary as
 * the task's step ("Open a page in the browser"), and, under it, the first of its arguments that is something to read. The catalogue is the source, so a new action is a step with no change here; nothing of a page or an answer is ever in it, only
 * the words the command was given. Undefined for a command that is only for the run itself.
 *
 * With `voice` `you` the step speaks to the person: the action's own `says`, written for them, when it has one, else the clause through `toThem`. Without it the words are
 * the catalogue's, as they have always been.
 */
export function genericStep(
  action: Pick<ActionDefinition, "namespace" | "action" | "summary" | "flags"> & Partial<Pick<ActionDefinition, "says">>,
  command: string,
  voice?: GenericVoice,
): StepWords | undefined {
  if (makesNoStep(action.namespace, action.action)) {
    return undefined;
  }
  const said = firstClause(action.summary);
  const clause = voice === "you" ? (firstClause(action.says ?? "") ?? (said === undefined ? undefined : toThem(said))) : said;
  if (clause === undefined) {
    return undefined;
  }
  const label = fitLabel(`${clause.charAt(0).toUpperCase()}${clause.slice(1)}`, MAX_HELPER_LABEL);
  const tokens = tokenize(command);
  const given = flagsOf(tokens.ok ? tokens.words.slice(3) : []);
  // What the person and a contact wrote to each other is on its card alone, never in a task's log.
  const detail = action.namespace === "people" ? undefined : firstReadable(action, given);
  return { kind: "other", label, ...(detail === undefined ? {} : { detail }) };
}

/** The first flag, in the order its definition lists them, whose given value reads as plain words or an address (a page's, without its query). */
function firstReadable(action: Pick<ActionDefinition, "flags">, given: ReadonlyMap<string, string>): string | undefined {
  for (const flag of action.flags ?? []) {
    if (flag.type !== "string") {
      continue;
    }
    const line = oneLine(given.get(flag.name));
    if (line === undefined) {
      continue;
    }
    const address = hostAndPath(line);
    const text = address ?? line;
    if (address === undefined && SHORT_TOKEN.test(line)) {
      continue;
    }
    return fitLabel(text, MAX_DETAIL);
  }
  return undefined;
}

/** An http or https address as the person reads it: the host and the path, with no query, no fragment and no sign-in in it. */
function hostAndPath(value: string): string | undefined {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return undefined;
  }
  const path = url.pathname === "/" ? "" : url.pathname;
  return `${url.hostname.replace(/^www\./u, "")}${path}`;
}

/** What a browser task did at one call, as a step: `look` for a look at a page (which repeats of one page fold into one), `opened` for an action line that says a page was opened. */
export interface BrowserDid extends StepWords {
  readonly look: boolean;
  readonly opened: boolean;
  /** What the page showed after the call: its title and headings (rule 849). */
  readonly result?: string;
}

const MAX_ELEMENT = 40;
/** A ref the box's action line names an element by (browser box spec, rule 32), and a tab it names. */
const REF_WORD = /\be\d+\b/gu;
const TAB_WORD = /\bt\d+\b/gu;
const COUNT_WORD = /\s*\b\d+ characters?\b/gu;
const POINT_WORD = /\b\d+,\d+\b/gu;
const ADDRESS_WORD = /https?:\/\/\S+/gu;

/**
 * The step a call of a browser task was, from what the box answered and the elements the task had seen (`known`, newest reading of each ref). The title is the box's own action line (its first
 * sentence) with each element it names by ref said by that element's name on the page it was on, so no op has words of its own here, and nothing
 * the task typed is ever in it: the line holds no text (only how many characters), the count is left out, and a field is called by its label. The
 * second line is the page the answer shows, as an address without query. A look (an observation with no action line) is a step of its own words.
 */
export function browserStep(observation: Observation, known: readonly KnownElement[], options: { readonly signedIn?: boolean } = {}): BrowserDid {
  const signedIn = options.signedIn === true;
  // A run that opened a sign-in says the site alone (a path such as /<handle>/ is the account's) and drops the page's own words (its title and headings).
  const page = signedIn ? hostOf(observation.url) : hostAndPath(observation.url);
  const detail = page === undefined ? {} : { detail: fitLabel(page, MAX_DETAIL) };
  const result = signedIn ? undefined : pageResult(observation);
  const line = observation.action;
  if (line === undefined) {
    return { kind: "other", label: "Looked at the page", ...detail, ...(result === undefined ? {} : { result }), look: true, opened: false };
  }
  const named = (ref: string): string => {
    const node = known.find((each) => each.ref === ref);
    return node === undefined ? "an element" : elementWords(node, signedIn);
  };
  // the box's account of the call, as the person may read it: elements by their names, addresses without a query, nothing typed, no count or point
  const said = (text: string): string =>
    text
      .replace(ADDRESS_WORD, (address) => {
        const bare = address.replace(/[.,;]+$/u, "");
        return (signedIn ? hostOf(bare) : hostAndPath(bare)) ?? "a page";
      })
      .replace(COUNT_WORD, "")
      .replace(POINT_WORD, "a point")
      .replace(REF_WORD, named)
      .replace(/\btab t\d+\b/u, "tab")
      .replace(TAB_WORD, "a tab");
  // a signed-in run hides every quoted text of the whole line before the sentence is cut: a ". " or ": " inside a quote must not leave half of it
  const whole = signedIn ? withoutQuoted(line) : line;
  const sentence = (whole.split(/\.\s/u)[0] ?? whole).split(/:\s/u)[0]?.replace(/[\s.]+$/u, "") ?? whole;
  const call = keptLine(said(whole), MAX_CALL);
  return {
    kind: "other",
    label: fitLabel(said(sentence), MAX_HELPER_LABEL),
    ...detail,
    ...(call === undefined ? {} : { call }),
    ...(result === undefined ? {} : { result }),
    look: false,
    opened: /^Opened\b/u.test(sentence),
  };
}

/** The most headings a step's `result` says of the page, after its title. */
const MAX_HEADINGS = 6;

/** What a page showed, as a step's `result`: its own title, then its first headings (the site's words, kept as text, never as instructions). */
function pageResult(observation: Observation): string | undefined {
  const headings = observation.nodes.filter((node) => node.role === "heading" && oneLine(node.name) !== undefined).slice(0, MAX_HEADINGS);
  const parts = [oneLine(observation.title), ...headings.map((node) => oneLine(node.name))].filter((part): part is string => part !== undefined);
  return keptLine(parts.join(" · "), MAX_RESULT);
}

/** An element the task has seen: its ref, its role word, its name if it has one, and its states (an `expanded` or `collapsed` one opens a popup). */
export interface KnownElement {
  readonly ref?: string | undefined;
  readonly role: string;
  readonly name?: string | undefined;
  readonly states?: readonly string[] | undefined;
}

/**
 * The words of a sign-in that a name made only of them may be quoted in (lower case): a control's own words, never a person's name, a handle, a
 * workspace or a page's heading. A list of names cannot be kept; a closed set can.
 */
const CONTROL_WORDS: ReadonlySet<string> = new Set([
  ...["sign", "log", "in", "out", "up", "continue", "next", "back", "submit", "verify", "menu", "account", "profile", "settings", "home", "close"],
  ...["accept", "reject", "allow", "all", "cookies", "ok", "yes", "no", "not", "now", "get", "send", "link", "code", "email", "password"],
  ...["without", "with", "me", "my", "your", "the", "a", "user", "dropdown", "open", "more", "options", "help", "dashboard", "save", "done"],
  ...["skip", "later", "cancel", "reload", "refresh", "search"],
]);

/** Whether `text` is made only of control words: every word, lower case with its punctuation trimmed, is in the set, and there is one at least. */
function isControlText(text: string): boolean {
  const words = text
    .toLowerCase()
    .split(/\s+/u)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter((word) => word !== "");
  return words.length > 0 && words.every((word) => CONTROL_WORDS.has(word));
}

/** A JSON string in the box's action line (rule 32: a selected option, the text a wait looks for), or a quote left open, which runs to the end of the line. */
const QUOTED_WORDS = /"(?:[^"\\]|\\.)*"|"[\s\S]*$/gu;
function quotedWords(quoted: string): string {
  let text: unknown;
  try {
    text = JSON.parse(quoted);
  } catch {
    return "a text";
  }
  return typeof text === "string" && isControlText(text) ? quoted : "a text";
}

/** `line` with each JSON string in it kept only when it is control words; a quote left open (never one in a box's line) is "a text" to the end. */
function withoutQuoted(line: string): string {
  return line.replace(QUOTED_WORDS, quotedWords);
}

/**
 * An element as a person says it: its name in quotes, or its role when it has none. In a run that opened a sign-in the name is quoted only when it is made
 * of control words; any other name (an account's display name, a handle) is said by the role, "a button", and "a menu button" for one that opens a popup.
 */
function elementWords(node: KnownElement, signedIn: boolean): string {
  const name = oneLine(node.name);
  if (name === undefined) {
    return `the ${node.role}`;
  }
  if (!signedIn || isControlText(name)) {
    return `“${fitLabel(name, MAX_ELEMENT)}”`;
  }
  const popup = node.states?.some((state) => state === "expanded" || state === "collapsed") === true;
  return popup && POPUP_ROLES.has(node.role) ? "a menu button" : `a ${node.role}`;
}

/** The roles a person presses to open a menu. */
const POPUP_ROLES: ReadonlySet<string> = new Set(["button", "link", "tab"]);
