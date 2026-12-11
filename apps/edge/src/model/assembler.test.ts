// biome-ignore-all lint/security/noSecrets: tag and token literals, not secrets.
import { commandBook, TypedFilter } from "@sylo/loop/typed-command";
import { describe, expect, it } from "vitest";
import { type MarkupOutcome, ReplyAssembler } from "./assembler.ts";
import type { AssistantMessageEvent, Tool } from "./contract.ts";
import { MarkupWatch, markupStart } from "./native-markup.ts";

// A reply's words are shown as they stream, less what may yet become call markup or a typed command. The reading keeps what it found as the reply grows, so
// each delta costs what it adds; these check that it shows exactly what reading the whole text again on every delta showed, however the stream splits it.

const sylo: Tool = {
  name: "sylo",
  description: "Run a sylo command",
  parameters: { type: "object", properties: { command: { type: "string" } }, required: ["command"], additionalProperties: false },
};
const weather: Tool = {
  name: "weather",
  description: "Weather",
  parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
};
const TOOLS: readonly Tool[] = [sylo, weather];

// The reading as it was, every delta reading the whole text: kept here only as what the reading that keeps its place is held to.
const PREFIXES: readonly string[] = [
  "<|dsml",
  "<|tool▁",
  "<|tool_",
  "<|tool ",
  "<|python_tag",
  "<|channel|>",
  "<invoke ",
  "<function_call",
  "<tool_call",
  "<function=",
  "[tool_calls]",
];
const LONGEST_PREFIX = 40;
const JSON_KEYS = ["name", "tool_name", "tool", "function_name"] as const;
type Blocks = readonly (readonly [number, number])[];

function plain(text: string): string {
  return text.replace(/[\u200B-\u200D\u2060\uFEFF]/g, "").replaceAll("｜", "|");
}

function codeBlocks(text: string): Blocks {
  const blocks: [number, number][] = [];
  let open: number | undefined;
  let at = 0;
  for (const line of text.split("\n")) {
    if (/^[ \t]{0,3}(?:```|~~~)/.test(line)) {
      if (open === undefined) {
        open = at;
      } else {
        blocks.push([open, at + line.length]);
        open = undefined;
      }
    }
    at += line.length + 1;
  }
  if (open !== undefined) {
    blocks.push([open, text.length + 1]);
  }
  return blocks;
}

function inBlock(blocks: Blocks, at: number): boolean {
  return blocks.some(([start, end]) => at >= start && at < end);
}

function jsonOpenings(names: readonly string[]): readonly string[] {
  const openings = names.flatMap((name) =>
    JSON_KEYS.flatMap((key) => [
      `{"${key}":"${name}`,
      `{"type":"function","${key}":"${name}`,
      `{"function":{"${key}":"${name}`,
      `{"type":"function","function":{"${key}":"${name}`,
    ]),
  );
  return [
    "action:",
    ...openings,
    ...openings.map((each) => `[${each}`),
    ...openings.flatMap((each) => [`action:\`\`\`json${each}`, `action:\`\`\`json[${each}`]),
  ];
}

function tagHold(text: string, blocks: Blocks, names: readonly string[]): number {
  const angle = Math.max(text.lastIndexOf("<"), text.lastIndexOf("["));
  if (angle === -1 || inBlock(blocks, angle)) {
    return 0;
  }
  const tail = plain(text.slice(angle)).toLowerCase();
  const tags = [...PREFIXES, ...names.map((name) => `<${name}`)];
  const near = tail.length <= LONGEST_PREFIX && text.length - angle <= LONGEST_PREFIX * 2;
  return near && tags.some((each) => each.startsWith(tail) || tail.startsWith(each)) ? text.length - angle : 0;
}

function jsonHold(text: string, blocks: Blocks, names: readonly string[]): number {
  const options = jsonOpenings(names);
  const lower = text.toLowerCase();
  let most = 0;
  for (let at = Math.max(0, text.length - 200); at < text.length && most < text.length - at; at += 1) {
    const char = text.charAt(at);
    if ((char === "{" || char === "[" || lower.startsWith("action:", at)) && !inBlock(blocks, at)) {
      const tail = text.slice(at).replace(/\s+/g, "").toLowerCase();
      most = options.some((each) => each.startsWith(tail)) ? text.length - at : most;
    }
  }
  return most;
}

function actionHold(text: string, blocks: Blocks, floor: number): number {
  const lower = text.toLowerCase();
  for (let size = 6; size >= 1 && size > floor; size -= 1) {
    const before = text.charAt(text.length - size - 1);
    const at = text.length - size;
    if (text.length >= size && (before === "" || /\s/.test(before)) && "action:".startsWith(lower.slice(-size))) {
      return inBlock(blocks, at) ? 0 : size;
    }
  }
  return 0;
}

/** What the reading as it was held back of the end of `text`. */
function heldBefore(text: string, tools: readonly Tool[]): number {
  const blocks = codeBlocks(text);
  const names = tools.map((tool) => tool.name.toLowerCase());
  const most = Math.max(tagHold(text, blocks, names), jsonHold(text, blocks, names));
  return Math.max(most, actionHold(text, blocks, most));
}

/** The words the reading as it was sent for a reply that streamed as `pieces` with nothing carried and nothing quoted: each delta, and the commands it cut. */
function shownBefore(pieces: readonly string[], tools: readonly Tool[]): { readonly deltas: readonly string[]; readonly typed: number } {
  const words = new TypedFilter(commandBook());
  const deltas: string[] = [];
  let raw = "";
  let taken = 0;
  let clean = "";
  let shown = 0;
  let cut = -1;
  let typed = 0;
  const release = (whole: boolean): void => {
    if (cut === -1) {
      cut = markupStart(raw, tools);
    }
    let end = raw.length;
    if (cut !== -1) {
      end = cut;
    } else if (!whole) {
      end -= heldBefore(raw, tools);
    }
    end = Math.max(taken, end);
    words.feed(raw.slice(taken, end));
    taken = end;
    if (whole) {
      const done = words.finish();
      clean += done.rest;
      typed = done.commands;
    } else {
      clean += words.grown();
    }
    const held = !whole || cut !== -1 || typed > 0;
    const safe = Math.max(shown, held ? clean.replace(/\s+$/, "").length : clean.length);
    let chunk = clean.slice(shown, safe);
    if (deltas.length === 0) {
      chunk = chunk.replace(/^\s+/, "");
    }
    shown = safe;
    if (chunk !== "") {
      deltas.push(chunk);
    }
  };
  for (const piece of pieces) {
    raw += piece;
    release(false);
  }
  release(true);
  return { deltas, typed };
}

interface Read {
  readonly deltas: readonly string[];
  readonly types: readonly string[];
  readonly text: string;
  readonly markup: MarkupOutcome | undefined;
  readonly typed: number;
}

/** The reply as the assembler reads it when its words stream as `pieces`. */
function read(pieces: readonly string[], tools: readonly Tool[] = TOOLS): Read {
  const events: AssistantMessageEvent[] = [];
  const reply = new ReplyAssembler("example/model", { push: (event) => void events.push(event), end: () => undefined }, { tools, calls: true });
  for (const piece of pieces) {
    reply.apply({ choices: [{ index: 0, delta: { content: piece } }] });
  }
  reply.apply({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
  reply.finish();
  return {
    deltas: events.flatMap((event) => (event.type === "text_delta" ? [event.delta] : [])),
    types: events.map((event) => event.type),
    text: reply.output.content.map((block) => (block.type === "text" ? block.text : "")).join(""),
    markup: reply.markup,
    typed: reply.typed,
  };
}

/** What reading the whole of `text` gives: where markup starts, or what of its end is held back and its last 200 characters while none has. */
function readWhole(text: string): { readonly start: number; readonly held?: number; readonly end?: string } {
  const start = markupStart(text, TOOLS);
  return start === -1 ? { start, held: heldBefore(text, TOOLS), end: text.slice(-200) } : { start };
}

/** The same, delta by delta, from a `MarkupWatch` the words are added to as they stream; asked no more once markup starts, as the assembler asks. */
function watched(pieces: readonly string[]): ReturnType<typeof readWhole>[] {
  const watch = new MarkupWatch(TOOLS);
  const seen: ReturnType<typeof readWhole>[] = [];
  let found = -1;
  for (const piece of pieces) {
    watch.add(piece);
    found = found === -1 ? watch.start() : found;
    seen.push(found === -1 ? { start: found, held: watch.holdBack(), end: watch.slice(Math.max(0, watch.length - 200), watch.length) } : { start: found });
  }
  return seen;
}

/** `text` cut into pieces of 1 to `most` characters, the same pieces for the same seed. */
function split(text: string, seed: number, most: number): string[] {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const pieces: string[] = [];
  for (let at = 0; at < text.length; ) {
    const size = 1 + Math.floor(next() * most);
    pieces.push(text.slice(at, at + size));
    at += size;
  }
  return pieces;
}

const BAR = "｜";
const ZW = "\u200B";
const PROSE = "lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(40);
const KOREAN = "네, 알겠습니다. 내일 아침 여덟 시에 다시 알려 드릴게요. ".repeat(40);
const CHINESE = "好的我明白了明天早上八点提醒你".repeat(150);
const LINKS = "See [the notes](https://example.com/notes) and [the list](https://example.com/list), {x} too. ".repeat(30);

/** Replies whose words are the same however they stream, and (`split: true`) those a split changes: markup the tail did not hold showed before it was seen. */
const REPLIES: readonly { readonly text: string; readonly split?: true }[] = [
  { text: "Sure, I can help with that.\n\nHere is the plan:  \n\n- one\n- two   \n\n" },
  {
    text: 'Here is how a call looks:\n```xml\n<tool_call>\n{"name": "sylo", "arguments": {"command": "sylo time now"}}\n</tool_call>\n```\nThat is the format.',
  },
  { text: 'Checking now.\n<tool_call>\n{"name": "sylo", "arguments": {"command": "sylo time now"}}\n</tool_call>' },
  {
    text: `I'll open it.\n\n<${ZW}${BAR}DSML${BAR}function_calls>\n<${ZW}${BAR}DSML${BAR}invoke name="sylo">\n<${ZW}${BAR}DSML${BAR}parameter name="command" string="true">sylo time now</${ZW}${BAR}DSML${BAR}parameter>\n</${ZW}${BAR}DSML${BAR}invoke>`,
  },
  { text: 'Let me look. {"name": "sylo", "parameters": {"command": "sylo time now"}}' },
  { text: 'Action: ```json\n[{"tool_name": "sylo", "parameters": {"command": "sylo time now"}}]\n```' },
  { text: "On it.\nsylo remind add --text tea --at 08:00\nI will remind you." },
  { text: "Run `sylo remind add --text tea` or:\n\n```bash\nsylo remind add --text tea --at 08:00\n```\n\nThat is all." },
  { text: "네, 알겠습니다. 내일 아침 8시에 알려 드릴게요.\n\n好的，我明白了。明天见！\n\nこんにちは。" },
  { text: "Great news 🎉🎉 see you soon 👋🏽 bring snacks 🍕!   \n" },
  { text: "Use a < b, c > d, an array [1, 2], a set {x, y} and <b>bold</b>, never <tool box>." },
  { text: '[TOOL_CALLS] [{"name": "sylo", "arguments": {"command": "sylo time now"}}]' },
  { text: '<|channel|>commentary to=functions.sylo <|constrain|>json<|message|>{"command":"sylo time now"}<|call|>' },
  { text: 'Adding it now.\n<sylo command="sylo note add --text milk"/>' },
  { text: `${PROSE}\n\nNow <tool_call>{"name": "sylo"}</tool_call>` },
  { text: `${PROSE}\`\`\`\ncode <tool_call> stays\n\`\`\`\n${PROSE}<invoke name="sylo">x</invoke>` },
  { text: 'Look:\n```xml\n<invoke name="sylo">' },
  { text: "Here:\n~~~\n<sylo call>x</sylo>\n~~~\nand after it <sylo call>y</sylo>" },
  { text: "  \n\n  Leading space and\ttabs\t\r\nwith CRLF\r\n\r\nlines.  " },
  { text: "   \n\n\t  " },
  { text: 'An object {"name": "Ana", "age": 3} is no call, and {"id": "x"} neither.' },
  { text: '{"id": "1", "name": "sylo", "arguments": {"command": "sylo time now"}}', split: true },
  { text: "Hello there <" },
  { text: "İstanbul'da hava bugün güzel. Şimdi çıkıyorum." },
  { text: "sylo time now" },
  { text: "Fine. sylo time now" },
  { text: `${KOREAN}\n<tool_call>{"name": "sylo", "arguments": {"command": "sylo time now"}}</tool_call>` },
  { text: 'Templates like {name} and {date} and {{x}} are words. {"type": "function", "function": {"name": "sylo", "arguments": "{}"}}' },
  { text: 'Done!\n\n<function=sylo>{"command": "sylo time now"}</function>' },
  { text: "Before\n```\ninside <tool_call>\n```\nafter <tool_call>x</tool_call>" },
  { text: "Hello Action: we did it. Action:" },
  { text: `${PROSE.slice(0, 900)} [weather] <weather city="Oslo"/>` },
  { text: `Sure {${" ".repeat(5_000)}"name": "sylo", "arguments": {"command": "sylo time now"}}`, split: true },
  { text: `${CHINESE}<tool_call>{"name": "sylo"}</tool_call>` },
  { text: `${LINKS}\n\n<|python_tag|>{"name": "sylo", "parameters": {"command": "sylo time now"}}` },
  { text: "Split fence:\n``" + "`js\n<tool_call>x</tool_call>\n   ```\nafter\n    ```\nfour spaces is no fence <tool_call>y</tool_call>" },
  { text: "Tabs:\n\t```\n<tool_call>x</tool_call>\n```\r\nthen ~~~\n~~~\n<tool_call>z</tool_call>\n~~~\nend" },
  { text: 'Code:\n```<tool_call>{"name": "sylo"}</tool_call>\n```\nafter <tool_call>{"name": "sylo"}</tool_call>' },
  { text: '```{"name": "sylo", "arguments": {"command": "sylo time now"}}\n```\nAction:' },
];

// The readings held to read the whole text on every delta, so a long reply is slow to check by design.
const CHECK_MS = 60_000;

describe("a reply's words as they stream", () => {
  it("are shown as the reading of the whole text on every delta showed them, however the stream splits them, and as the whole reply read at once", {
    timeout: CHECK_MS,
  }, () => {
    for (const [index, { text, split: varies }] of REPLIES.entries()) {
      const once = read([text]);
      const splits = [split(text, index + 1, 4), split(text, index + 101, 9), split(text, index + 1001, 23)];
      // a character at a time too, where the reading that is held to is quick enough to read that way
      for (const pieces of text.length > 2_000 ? splits : [[...text], ...splits]) {
        const streamed = read(pieces);
        const before = shownBefore(pieces, TOOLS);
        expect(streamed.deltas, `reply ${index}`).toEqual(before.deltas);
        expect(streamed.typed, `reply ${index}`).toBe(before.typed);
        expect(streamed.text, `reply ${index}`).toBe(before.deltas.join(""));
        if (varies !== true) {
          expect({ text: streamed.text, markup: streamed.markup, typed: streamed.typed }, `reply ${index}`).toEqual({
            text: once.text,
            markup: once.markup,
            typed: once.typed,
          });
        }
      }
    }
  });

  it("are read, delta by delta, as reading the whole text each time read them: where markup starts and what of the end is held back", {
    timeout: CHECK_MS,
  }, () => {
    for (const [index, { text }] of REPLIES.entries()) {
      const splits = [split(text, index + 7, 4), split(text, index + 107, 9), split(text, index + 1007, 23)];
      for (const pieces of text.length > 2_000 ? splits : [[...text], ...splits]) {
        expect(watched(pieces), `reply ${index}`).toEqual(pieces.map((_, at) => readWhole(pieces.slice(0, at + 1).join(""))));
      }
    }
  });

  it("costs a long reply time in proportion to its length, not its square", () => {
    const word = "lorem ipsum dolor sit amet, consectetur adipiscing elit. ";
    const reply = new ReplyAssembler("example/model", { push: () => undefined, end: () => undefined }, { tools: TOOLS, calls: true });
    const startedAt = performance.now();
    let made = 0;
    for (let delta = 0; made < 80_000; delta += 1) {
      const piece = delta % 40 === 39 ? "\n\n" : word.slice((delta * 5) % 50, ((delta * 5) % 50) + 4);
      reply.apply({ choices: [{ index: 0, delta: { content: piece } }] });
      made += piece.length;
    }
    reply.apply({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
    reply.finish();
    // 80k characters in 4-character deltas took 2 to 5 s when every delta read the whole text again; reading what each adds takes tens of ms, so a slow
    // runner passes too.
    expect(performance.now() - startedAt).toBeLessThan(600);
    expect(reply.output.content).toHaveLength(1);
  });

  it.for(["a", " "])("does not rescan one unbroken line through four-character deltas of %j", (character) => {
    const deltas: string[] = [];
    const reply = new ReplyAssembler(
      "example/model",
      { push: (event) => (event.type === "text_delta" ? deltas.push(event.delta) : undefined), end: () => undefined },
      { tools: TOOLS, calls: true },
    );
    const slice = String.prototype.slice;
    let sliced = 0;
    String.prototype.slice = function (...args: Parameters<string["slice"]>): string {
      sliced += this.length;
      return slice.apply(this, args);
    };
    const text = `<${character.repeat(80_000)}`;
    try {
      for (let at = 0; at < text.length; at += 4) {
        reply.apply({ choices: [{ index: 0, delta: { content: slice.call(text, at, at + 4) } }] });
      }
      reply.apply({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      reply.finish();
    } finally {
      String.prototype.slice = slice;
    }
    expect(deltas.join("")).toBe(text);
    // The streaming command filter used to slice its whole pending line on every delta, reading billions of characters here.
    expect(sliced).toBeLessThan(10_000_000);
  });

  it("does not rescan one line of sentence stops through four-character deltas", () => {
    const deltas: string[] = [];
    const reply = new ReplyAssembler(
      "example/model",
      { push: (event) => (event.type === "text_delta" ? deltas.push(event.delta) : undefined), end: () => undefined },
      { tools: TOOLS, calls: true },
    );
    const slice = String.prototype.slice;
    let sliced = 0;
    String.prototype.slice = function (...args: Parameters<string["slice"]>): string {
      sliced += this.length;
      return slice.apply(this, args);
    };
    const text = `<${"No. ".repeat(20_000)}`;
    try {
      for (let at = 0; at < text.length; at += 4) {
        reply.apply({ choices: [{ index: 0, delta: { content: slice.call(text, at, at + 4) } }] });
      }
      reply.apply({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      reply.finish();
    } finally {
      String.prototype.slice = slice;
    }
    expect(deltas.join("")).toBe(text);
    // A sentence stop in every delta used to force a whole-line rescan of the command filter, reading billions of characters here; the rest of this count
    // is the assembler's own bounded per-delta work.
    expect(sliced).toBeLessThan(20_000_000);
  });
});
