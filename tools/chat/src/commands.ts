import type { AutonomyLevel } from "@sylo/protocol/client/frames";
import { typedLevel } from "./autonomy.ts";
import type { KeepingChange } from "./keeping.ts";

/** What a line the person typed asks for. */
export type Input =
  | { readonly kind: "nothing" }
  | { readonly kind: "send"; readonly text: string }
  | { readonly kind: "steer"; readonly text: string; readonly runId?: string }
  | { readonly kind: "stop"; readonly runId?: string }
  | { readonly kind: "card"; readonly choices: readonly number[]; readonly cardId?: string }
  /** The person's notes: the newest page, or with `more` the page below what is listed. */
  | { readonly kind: "notes"; readonly more: boolean }
  | { readonly kind: "note_add"; readonly text: string }
  | { readonly kind: "note_edit"; readonly note: number; readonly text: string }
  /** Without `topic`, the note's topic is taken away. */
  | { readonly kind: "note_topic"; readonly note: number; readonly topic?: string }
  | { readonly kind: "note_remove"; readonly notes: readonly number[] }
  | { readonly kind: "note_restore"; readonly note: number }
  /** The person's Mepedia pages: the most recently changed, or with `more` the ones after those listed. */
  | { readonly kind: "pages"; readonly more: boolean }
  /** One page's article, whole, by its id or its address. */
  | { readonly kind: "page"; readonly which: { readonly page: string } | { readonly address: string } }
  /** The person's setting for what their Sylo keeps: shown, or with `change` changed. */
  | { readonly kind: "keeping"; readonly change?: KeepingChange }
  /** The person's autonomy level: shown, or with `level` set. */
  | { readonly kind: "autonomy"; readonly level?: AutonomyLevel }
  /** Adds an addable app (Remote) to the person's apps, as a full device does. */
  | { readonly kind: "apps_add"; readonly app: string }
  /** Gives your Sylo a name and a look, as a device's Make it yours does (a new test account holds none). */
  | { readonly kind: "name"; readonly name: string; readonly character: string }
  /** The person's yes or no to a confirm card. */
  | { readonly kind: "confirm"; readonly cardId: string; readonly yes: boolean }
  | { readonly kind: "help" }
  | { readonly kind: "quit" }
  | { readonly kind: "usage"; readonly usage: string }
  | { readonly kind: "unknown"; readonly name: string };

export interface Known {
  readonly isRun: (id: string) => boolean;
  readonly isCard: (id: string) => boolean;
}

const CHOICE = /^[1-9][0-9]?$/;

/** Reads a typed line: a message, or a slash command. A run or card id is taken as one only when it names a run or card on screen. */
export function parseInput(line: string, known: Known): Input {
  const text = line.trim();
  if (text === "") {
    return { kind: "nothing" };
  }
  if (text.startsWith("//")) {
    return { kind: "send", text: text.slice(1) };
  }
  if (!text.startsWith("/")) {
    return { kind: "send", text };
  }
  const [name = "", ...words] = text.slice(1).split(/\s+/);
  const [first, ...rest] = words;
  switch (name.toLowerCase()) {
    case "help":
      return { kind: "help" };
    case "quit":
    case "exit":
      return { kind: "quit" };
    case "stop":
      return first === undefined ? { kind: "stop" } : { kind: "stop", runId: first };
    case "steer":
      return steer(text, first, rest, known);
    case "card":
      return card(first, rest, known);
    case "notes":
      return first === undefined || first === "more" ? { kind: "notes", more: first === "more" } : { kind: "usage", usage: NOTE_USAGE };
    case "note":
      return note(text, first, rest);
    case "keeping":
      return keeping(text, first, rest);
    case "pages":
      return first === undefined || (first === "more" && rest.length === 0) ? { kind: "pages", more: first === "more" } : { kind: "usage", usage: PAGE_USAGE };
    case "page":
      return page(first, rest);
    case "autonomy":
      return autonomy(first, rest);
    case "confirm":
      return confirmCard(first, rest);
    case "apps":
      return appsAdd(first, rest);
    case "name":
      return nameCommand(first, rest);
    default:
      return { kind: "unknown", name: `/${name}` };
  }
}

const AUTONOMY_USAGE = "/autonomy · /autonomy conservative|proactive|transcendence";
const CONFIRM_USAGE = "/confirm <card> yes|no";
/** `/name <name> [character]`. */
function nameCommand(name: string | undefined, rest: readonly string[]): Input {
  return name !== undefined && rest.length <= 1 ? { kind: "name", name, character: rest[0] ?? "hedgehog" } : { kind: "usage", usage: NAME_USAGE };
}

const NAME_USAGE = "/name <name> [character], for example /name Sy hedgehog";
const APPS_USAGE = "/apps add <app>, for example /apps add remote";
const APP_ID = /^[a-z][a-z0-9-]{0,23}$/;

/** `/apps add <app>`. */
function appsAdd(word: string | undefined, rest: readonly string[]): Input {
  const [app = ""] = rest;
  return word === "add" && rest.length === 1 && APP_ID.test(app) ? { kind: "apps_add", app } : { kind: "usage", usage: APPS_USAGE };
}

const CARD_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** `/autonomy [level]`: nothing shows the level; a level sets it. */
function autonomy(word: string | undefined, rest: readonly string[]): Input {
  if (word === undefined) {
    return { kind: "autonomy" };
  }
  const level = typedLevel(word);
  return level === undefined || rest.length > 0 ? { kind: "usage", usage: AUTONOMY_USAGE } : { kind: "autonomy", level };
}

/** `/confirm <card> yes|no`: the person's answer to a confirm card. */
function confirmCard(cardId: string | undefined, rest: readonly string[]): Input {
  const [answer, ...more] = rest;
  if (cardId === undefined || !CARD_ID.test(cardId) || (answer !== "yes" && answer !== "no") || more.length > 0) {
    return { kind: "usage", usage: CONFIRM_USAGE };
  }
  return { kind: "confirm", cardId, yes: answer === "yes" };
}

const KEEPING_USAGE = "/keeping · /keeping remember on|off · /keeping say on|off · /keeping leave <topic> · /keeping allow <topic>";
const SWITCH: Readonly<Record<string, boolean>> = { on: true, off: false };

/** `/keeping [what ...]`: nothing shows the setting; a switch takes on or off; a topic is whatever follows, as the person spaced it. */
function keeping(text: string, what: string | undefined, rest: readonly string[]): Input {
  const usage: Input = { kind: "usage", usage: KEEPING_USAGE };
  if (what === undefined) {
    return { kind: "keeping" };
  }
  const value = rest.length === 1 ? SWITCH[rest[0] ?? ""] : undefined;
  const topic = text.replace(/^\/\S+\s+\S+\s*/, "");
  switch (what) {
    case "remember":
      return value === undefined ? usage : { kind: "keeping", change: { remember: value } };
    case "say":
      return value === undefined ? usage : { kind: "keeping", change: { say: value } };
    case "leave":
      return topic === "" ? usage : { kind: "keeping", change: { leave: topic } };
    case "allow":
      return topic === "" ? usage : { kind: "keeping", change: { allow: topic } };
    default:
      return usage;
  }
}

const PAGE_USAGE = "/pages [more] · /page <id or kind/name>";
// A page's id (the client protocol, rule 186), or its address: a kind, a slash, and a slug.
const PAGE_ID = /^[A-Za-z0-9_-]{22}$/;
const PAGE_ADDRESS = /^[a-z]+\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `/page <id or address>`: an address has a slash in it; an id never does. */
function page(first: string | undefined, rest: readonly string[]): Input {
  if (first === undefined || rest.length > 0) {
    return { kind: "usage", usage: PAGE_USAGE };
  }
  if (PAGE_ADDRESS.test(first)) {
    return { kind: "page", which: { address: first } };
  }
  return PAGE_ID.test(first) ? { kind: "page", which: { page: first } } : { kind: "usage", usage: PAGE_USAGE };
}

const NOTE_USAGE = "/notes [more] · /note add <text> · /note edit <id> <text> · /note topic <id> [topic] · /note remove <id> [id ...] · /note restore <id>";
const NOTE_ID = /^[1-9][0-9]{0,14}$/;

/** `/note <action> ...`: the words of an added or corrected note keep the person's own spacing. */
function note(text: string, action: string | undefined, rest: readonly string[]): Input {
  const afterAction = text.replace(/^\/\S+\s+\S+\s*/, "");
  const [first = ""] = rest;
  const id = NOTE_ID.test(first) ? Number(first) : undefined;
  const afterId = afterAction.slice(first.length).trim();
  const usage: Input = { kind: "usage", usage: NOTE_USAGE };
  switch (action) {
    case "add":
      return afterAction === "" ? usage : { kind: "note_add", text: afterAction };
    case "remove":
      return rest.length > 0 && rest.every((word) => NOTE_ID.test(word)) ? { kind: "note_remove", notes: rest.map(Number) } : usage;
    case "edit":
    case "topic":
    case "restore":
      return id === undefined ? usage : (noteById(action, id, afterId) ?? usage);
    default:
      return usage;
  }
}

/** The actions that name one note: its new words, its topic (none takes the topic away), or its put-back, which takes nothing more. */
function noteById(action: "edit" | "topic" | "restore", id: number, words: string): Input | undefined {
  if (action === "topic") {
    return words === "" ? { kind: "note_topic", note: id } : { kind: "note_topic", note: id, topic: words };
  }
  if (action === "edit") {
    return words === "" ? undefined : { kind: "note_edit", note: id, text: words };
  }
  return words === "" ? { kind: "note_restore", note: id } : undefined;
}

function steer(text: string, first: string | undefined, rest: readonly string[], known: Known): Input {
  // Keeps the person's own spacing: the text is whatever follows the command, or the run id when one leads.
  const afterCommand = text.replace(/^\/\S+\s*/, "");
  if (first !== undefined && known.isRun(first) && rest.length > 0) {
    return { kind: "steer", text: afterCommand.slice(first.length).trim(), runId: first };
  }
  return afterCommand === "" ? { kind: "usage", usage: "/steer [run] <text>" } : { kind: "steer", text: afterCommand };
}

function card(first: string | undefined, rest: readonly string[], known: Known): Input {
  const cardId = first !== undefined && known.isCard(first) ? first : undefined;
  const numbers = cardId === undefined ? [first, ...rest].filter((word) => word !== undefined) : rest;
  if (numbers.length === 0 || !numbers.every((word) => CHOICE.test(word))) {
    return { kind: "usage", usage: "/card [card] <number> [number ...]" };
  }
  const choices = numbers.map(Number);
  return cardId === undefined ? { kind: "card", choices } : { kind: "card", choices, cardId };
}
