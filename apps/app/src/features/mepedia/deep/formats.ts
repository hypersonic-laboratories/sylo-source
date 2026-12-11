/**
 * What each service's export holds, reduced to what the person wrote. Pure: it takes parsed JSON (or a JSONL text) and says which service it is
 * from and what the person said in it, with the other side's words around each message (the opening of the reply it answers, the answer it got), so
 * nothing else about the file (the pictures, the tool calls, the thinking, the account) goes any further.
 *
 *   takeJson(value)         // ChatGPT's conversations, Claude's conversations, memories and design chats, Gemini's activity, a Hermes export
 *   takeJsonLines(text)     // a Hermes `sessions export` file: one session a line
 *
 * Which service a file is from is read from its shape, never from its name, so a Claude export picked under ChatGPT is still read as Claude's.
 * What was checked against real exports: ChatGPT (conversations-NNN.json, the `mapping` tree) and Claude (conversations.json, memories, design chats).
 * Gemini's Takeout activity and Hermes's session export are read from their documented shape and have fixtures, not a real export.
 */

export type Service = "chatgpt" | "claude" | "gemini" | "hermes" | "muse";

/** The most code points read of the reply a message answers, so a long reply is not held whole while an export is opened (./history keeps the first 200 of what is left after the secrets go). */
const REPLY_READ = 1000;

/**
 * The most code points read of the other side's answer to a message, so a long one is not held whole while an export is opened (./history keeps the first
 * 4,000 of what is left after the code and the secrets go).
 */
export const ANSWER_READ_POINTS = 8000;

/**
 * One thing the person wrote, and when (ms since 1970) when the export says; `reply` is the opening of what it answers (the other side's message before it),
 * and `answer` the other side's answer to it (the text it showed after it, up to the person's next message, its messages joined by a blank line), where the
 * service has them.
 */
export type Said = { readonly at?: number; readonly text: string; readonly reply?: string; readonly answer?: string };

/** How an export is read: `answers` reads the other side's answers too (for a Sylo that said `history_replies`); without it none is read or held. */
export type ReadOptions = { readonly answers?: boolean };

/** One conversation: what the person wrote in it, in order. */
export type Talk = { readonly at?: number; readonly said: readonly Said[] };

export type Taken = {
  readonly service: Service;
  readonly talks: readonly Talk[];
  /** Notes the service itself keeps about the person (Claude's memory): already facts, so they go first and whole. */
  readonly memory: readonly string[];
  /** Everything the person wrote that the export held, before any was left out, for the counts. */
  readonly messages: number;
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function time(v: unknown): number | undefined {
  if (typeof v === "number" && Number.isFinite(v) && v > 0) return v < 1e11 ? Math.round(v * 1000) : Math.round(v);
  if (typeof v === "string" && v !== "") {
    const t = Date.parse(v);
    return Number.isNaN(t) ? undefined : t;
  }
  return undefined;
}

/** The text of a content value that is a string, or an array of strings and `{text}` blocks. */
function textOf(v: unknown): string {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) {
    return v
      .map((part) => (typeof part === "string" ? part : isRecord(part) && typeof part.text === "string" ? part.text : ""))
      .filter((part) => part !== "")
      .join("\n");
  }
  return "";
}

function chatgpt(list: readonly Record<string, unknown>[], asked: boolean): Taken {
  const talks: Talk[] = [];
  let messages = 0;
  for (const talk of list) {
    const mapping = talk.mapping;
    if (!isRecord(mapping)) continue;
    // the branch the conversation ended on: from its last message up through each parent, so an edited or regenerated message counts once
    const path: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let at = typeof talk.current_node === "string" ? talk.current_node : undefined;
    while (at !== undefined && !seen.has(at)) {
      seen.add(at);
      const node = mapping[at];
      if (!isRecord(node)) break;
      path.push(node);
      at = typeof node.parent === "string" ? node.parent : undefined;
    }
    if (path.length === 0) path.push(...Object.values(mapping).filter(isRecord));
    path.reverse();
    const said: Said[] = [];
    const answers = new Answers(said, asked);
    // the last words of the other side since the person last spoke: what their next message follows
    let reply: string | undefined;
    for (const node of path) {
      const message = node.message;
      if (!isRecord(message) || !isRecord(message.author)) continue;
      const content = message.content;
      if (!isRecord(content)) continue;
      const metadata = message.metadata;
      if (message.author.role === "assistant") {
        if (content.content_type === "text") reply = opening(textOf(content.parts)) ?? reply;
        // what it showed the person: text to all, not a call to a tool, its thinking or a message it hid
        const shown =
          content.content_type === "text" &&
          (message.recipient === undefined || message.recipient === "all") &&
          !(isRecord(metadata) && metadata.is_visually_hidden_from_conversation === true);
        if (shown) answers.heard(textOf(content.parts));
        continue;
      }
      if (message.author.role !== "user") continue;
      // anything from the person's side ends the answer before it, kept or not: custom instructions mid-chat are not the other side's
      answers.end();
      // text and text with pictures only: custom instructions, uploaded files and tool input are not things the person said
      if (content.content_type !== "text" && content.content_type !== "multimodal_text") continue;
      if (isRecord(metadata) && metadata.is_user_system_message === true) continue;
      const text = textOf(content.parts);
      if (text.trim() === "") continue;
      said.push({ ...stamp(time(message.create_time)), text, ...withReply(reply) });
      answers.begin();
      reply = undefined;
    }
    answers.end();
    messages += said.length;
    talks.push({ ...stamp(time(talk.create_time)), said });
  }
  return { service: "chatgpt", talks, memory: [], messages };
}

function stamp(at: number | undefined): { at?: number } {
  return at === undefined ? {} : { at };
}

/** The opening of a reply, as it was written (the secrets are taken out of it with the person's own words); undefined when it holds nothing. */
function opening(text: string): string | undefined {
  if (text.trim() === "") return undefined;
  return Array.from(text.slice(0, REPLY_READ * 2))
    .slice(0, REPLY_READ)
    .join("");
}

function withReply(reply: string | undefined): { reply?: string } {
  return reply === undefined ? {} : { reply };
}

/** The text of content blocks the other side showed: strings and `text` blocks, never its thinking, its tool calls or their results. */
function shownText(v: unknown): string {
  if (!Array.isArray(v)) return textOf(v);
  return v
    .map((part) =>
      typeof part === "string" ? part : isRecord(part) && (part.type === undefined || part.type === "text") && typeof part.text === "string" ? part.text : "",
    )
    .filter((part) => part !== "")
    .join("\n");
}

/**
 * The other side's answers as one conversation is read: what it shows after a message of the person's that was kept, until the person speaks again, put on
 * that message as its `answer`. At most `ANSWER_READ_POINTS` of it are read.
 */
class Answers {
  readonly #said: Said[];
  readonly #on: boolean;
  #parts: string[] | undefined;
  #left = 0;

  /** `on`: answers were asked for; without it nothing is read or held. */
  constructor(said: Said[], on: boolean) {
    this.#said = said;
    this.#on = on;
  }

  /** A message of the person's was just kept: what the other side shows next is its answer. */
  begin(): void {
    if (!this.#on) return;
    this.#parts = [];
    this.#left = ANSWER_READ_POINTS;
  }

  heard(text: string): void {
    if (this.#parts === undefined || this.#left <= 0 || text.trim() === "") return;
    const part = Array.from(text.slice(0, this.#left * 2)).slice(0, this.#left);
    this.#parts.push(part.join(""));
    this.#left -= part.length;
  }

  /** The person spoke again (kept or not), or the conversation ended: the answer goes on the message it follows. */
  end(): void {
    const parts = this.#parts;
    this.#parts = undefined;
    const last = this.#said.at(-1);
    if (parts === undefined || parts.length === 0 || last === undefined) return;
    this.#said[this.#said.length - 1] = { ...last, answer: parts.join("\n\n") };
  }
}

function claude(list: readonly Record<string, unknown>[], asked: boolean): Taken {
  const talks: Talk[] = [];
  let messages = 0;
  for (const talk of list) {
    const all = talk.chat_messages;
    if (!Array.isArray(all)) continue;
    const said: Said[] = [];
    const answers = new Answers(said, asked);
    let reply: string | undefined;
    for (const message of all) {
      if (!isRecord(message)) continue;
      // `text` is the whole message; an export without it keeps the same words in its content blocks
      const text = typeof message.text === "string" && message.text !== "" ? message.text : textOf(message.content);
      if (message.sender === "assistant") {
        reply = opening(text) ?? reply;
        // what it showed: its text blocks where the export has them (not its thinking or its tools), else the whole message
        const shown = shownText(message.content);
        answers.heard(shown.trim() !== "" ? shown : text);
        continue;
      }
      if (message.sender !== "human") continue;
      answers.end();
      if (text.trim() === "") continue;
      said.push({ ...stamp(time(message.created_at)), text, ...withReply(reply) });
      answers.begin();
      reply = undefined;
    }
    answers.end();
    messages += said.length;
    talks.push({ ...stamp(time(talk.created_at)), said });
  }
  return { service: "claude", talks, memory: [], messages };
}

function claudeMemory(value: Record<string, unknown>): Taken {
  const memory: string[] = [];
  if (typeof value.conversations_memory === "string") memory.push(value.conversations_memory);
  if (isRecord(value.project_memories)) {
    for (const each of Object.values(value.project_memories)) if (typeof each === "string") memory.push(each);
  }
  if (Array.isArray(value.memory_files)) {
    for (const file of value.memory_files) {
      if (isRecord(file) && typeof file.content === "string")
        memory.push(typeof file.path === "string" ? `=== ${file.path} ===\n${file.content}` : file.content);
    }
  }
  return { service: "claude", talks: [], memory: memory.filter((each) => each.trim() !== ""), messages: 0 };
}

/** A Claude design chat: one conversation in a file, each message holding its own wrapper (`content.content` is the words). */
function claudeDesign(value: Record<string, unknown>, asked: boolean): Taken {
  const said: Said[] = [];
  const answers = new Answers(said, asked);
  let reply: string | undefined;
  for (const message of value.messages as unknown[]) {
    if (!isRecord(message)) continue;
    const inner = message.content;
    const text = typeof inner === "string" ? inner : isRecord(inner) ? textOf(inner.content) : "";
    if (message.role === "assistant") {
      reply = opening(text) ?? reply;
      answers.heard(typeof inner === "string" ? inner : isRecord(inner) ? shownText(inner.content) : "");
      continue;
    }
    if (message.role !== "user") continue;
    answers.end();
    if (text.trim() === "") continue;
    said.push({ ...stamp(time(message.created_at ?? (isRecord(inner) ? inner.timestamp : undefined))), text, ...withReply(reply) });
    answers.begin();
    reply = undefined;
  }
  answers.end();
  return { service: "claude", talks: [{ ...stamp(time(value.created_at)), said }], memory: [], messages: said.length };
}

const PROMPTED = /^(?:Prompted|Asked)\s+/u;

/** HTML's own marks for the few characters a response escapes. */
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** The text of a response the activity keeps as HTML: blocks and breaks as new lines, the tags gone, the escaped characters as they read. */
function htmlText(html: string): string {
  return html
    .replace(/<br\s*\/?>|<\/(?:p|div|li|h[1-6]|tr|pre|blockquote)>/giu, "\n")
    .replace(/<[^>]*>/gu, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (whole, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    })
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

/** Gemini's response to an activity entry, where the entry holds it (`safeHtmlItem`, as HTML), read up to `ANSWER_READ_POINTS`. */
function geminiAnswer(item: Record<string, unknown>): { answer?: string } {
  if (!Array.isArray(item.safeHtmlItem)) return {};
  const said: Said[] = [{ text: "" }];
  const answers = new Answers(said, true);
  answers.begin();
  for (const part of item.safeHtmlItem) if (isRecord(part) && typeof part.html === "string") answers.heard(htmlText(part.html));
  answers.end();
  const answer = said[0]?.answer;
  return answer === undefined ? {} : { answer };
}

/** Gemini's Takeout activity: each entry is one thing the person asked, its title "Prompted <what they wrote>", with the response where it keeps one. */
function gemini(list: readonly Record<string, unknown>[], asked: boolean): Taken {
  const said: Said[] = [];
  for (const item of list) {
    if (typeof item.title !== "string" || !PROMPTED.test(item.title)) continue;
    const text = item.title.replace(PROMPTED, "");
    if (text.trim() === "") continue;
    said.push({ ...stamp(time(item.time)), text, ...(asked ? geminiAnswer(item) : {}) });
  }
  // the activity has no conversations to tell apart, so what was asked is one run
  return { service: "gemini", talks: [{ said }], memory: [], messages: said.length };
}

/** A Hermes session: a `messages` list of `{role, content}`, and a start time under one of a few names. */
function hermesSession(value: Record<string, unknown>, asked: boolean): Talk & { count: number } {
  const said: Said[] = [];
  const all = value.messages;
  if (Array.isArray(all)) {
    const answers = new Answers(said, asked);
    let reply: string | undefined;
    for (const message of all) {
      if (!isRecord(message)) continue;
      const text = textOf(message.content);
      if (message.role === "assistant") {
        reply = opening(text) ?? reply;
        answers.heard(shownText(message.content));
        continue;
      }
      if (message.role !== "user") continue;
      answers.end();
      if (text.trim() === "") continue;
      said.push({ ...stamp(time(message.timestamp ?? message.created_at ?? message.time)), text, ...withReply(reply) });
      answers.begin();
      reply = undefined;
    }
    answers.end();
  }
  return { ...stamp(time(value.started_at ?? value.created_at ?? value.start_time)), said, count: said.length };
}

function hermes(list: readonly Record<string, unknown>[], asked: boolean): Taken {
  const sessions = list.map((each) => hermesSession(each, asked));
  return {
    service: "hermes",
    talks: sessions.map(({ at, said }) => ({ ...stamp(at), said })),
    memory: [],
    messages: sessions.reduce((n, each) => n + each.count, 0),
  };
}

/** What the parsed JSON of one file holds, or undefined when it is none of the exports this reads. */
export function takeJson(value: unknown, options: ReadOptions = {}): Taken | undefined {
  const asked = options.answers === true;
  if (Array.isArray(value)) {
    const list = value.filter(isRecord);
    if (list.length === 0) return undefined;
    const first = list[0];
    if (first === undefined) return undefined;
    if ("mapping" in first) return chatgpt(list, asked);
    if ("chat_messages" in first) return claude(list, asked);
    if (list.some((each) => typeof each.title === "string" && PROMPTED.test(each.title))) return gemini(list, asked);
    if (list.some((each) => Array.isArray(each.messages))) return hermes(list, asked);
    return undefined;
  }
  if (!isRecord(value)) return undefined;
  if ("conversations_memory" in value || "memory_files" in value || "project_memories" in value) return claudeMemory(value);
  if (Array.isArray(value.messages) && isRecord(value.messages[0]) && "role" in value.messages[0] && "uuid" in value) return claudeDesign(value, asked);
  if (Array.isArray(value.messages)) return hermes([value], asked);
  if (Array.isArray(value.conversations)) return takeJson(value.conversations, options);
  return undefined;
}

/** A Hermes export file: one session a line. Lines that are not sessions are left out; undefined when none was. */
export function takeJsonLines(text: string, options: ReadOptions = {}): Taken | undefined {
  const sessions: Record<string, unknown>[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed[0] !== "{") continue;
    try {
      const value: unknown = JSON.parse(trimmed);
      if (isRecord(value) && Array.isArray(value.messages)) sessions.push(value);
    } catch {
      // a line cut short or not JSON is not a session
    }
  }
  return sessions.length === 0 ? undefined : hermes(sessions, options.answers === true);
}
