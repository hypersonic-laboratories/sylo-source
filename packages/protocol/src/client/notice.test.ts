import { describe, expect, it } from "vitest";
import {
  NOTICE_ITEM_CHARS,
  NOTICE_LINE_CHARS,
  NOTICE_MAX_AGE_MS,
  NOTICE_PAD_BYTES,
  NOTICE_PLAINTEXT_BYTES,
  type Notice,
  noticeContext,
  noticeGroup,
  noticeIsFresh,
  noticeLabel,
  noticePlaintext,
  noticeSchema,
  noticeText,
  REMOTE_SESSION_KEY,
} from "./notice.ts";

describe("noticeText", () => {
  it("says the words of a message without its markdown", () => {
    const markdown = "## Plan\n\n**Booked** the 8pm table at [Luca](https://example.com/luca) and `confirmed` it.\n\n- bring ID\n- _arrive_ early[^n3]";
    expect(noticeText(markdown, 240)).toBe("Plan Booked the 8pm table at Luca and confirmed it. bring ID arrive early");
  });

  it("drops a reply's quote, code blocks and tool noise", () => {
    expect(noticeText("> you asked about flights\n\nFound 4 options.", 240)).toBe("Found 4 options.");
    expect(noticeText("Done.\n```sh\nsylo mail send --id 4\n```\n---\nAll set", 240)).toBe("Done. All set");
    expect(noticeText("```json\n{}\n```", 240)).toBe("");
  });

  it("reads a laid-out block as its plain text", () => {
    const block = ["root = Stack([t])", 't = Text("Departs 06:40 from Stansted")'].join("\n");
    expect(noticeText(`Here you go\n\`\`\`sylo-ui\n${block}\n\`\`\`\nWant it?`, 240)).toBe("Here you go Departs 06:40 from Stansted Want it?");
  });

  it("cuts at a word with an ellipsis, past the limit only", () => {
    const long = `${"alpha beta gamma delta ".repeat(20)}end`;
    const cut = noticeText(long, 50);
    expect([...cut].length).toBeLessThanOrEqual(50);
    expect(cut.endsWith("…")).toBe(true);
    expect(cut).not.toMatch(/\s…$/);
    expect(noticeText("short", 50)).toBe("short");
    expect(noticeText("é".repeat(10), 10)).toBe("é".repeat(10));
  });
});

describe("notice", () => {
  it("groups the main chat together and a side chat by its id", () => {
    expect(noticeGroup({})).toBe("main");
    expect(noticeGroup({ thread: "side-1" })).toBe("side-1");
  });

  it("seals under the conversation scope with a fixed kind", () => {
    expect(noticeContext("abc", "conversation")).toEqual({ use: "record", scope: "conversation", kind: "notice", id: "abc", version: 1 });
    expect(noticeContext("abc", "core")).toEqual({ use: "record", scope: "core", kind: "notice", id: "abc", version: 1 });
  });

  it("accepts a burst of messages and refuses extras", () => {
    const item = { seq: 4, text: "Booked for 8." };
    const good = { v: 1, kind: "message", agent: "Max", at: 1_790_000_000_000, items: [item] };
    expect(noticeSchema.safeParse(good).success).toBe(true);
    expect(noticeSchema.safeParse({ ...good, items: [] }).success).toBe(false);
    expect(noticeSchema.safeParse({ ...good, items: Array.from({ length: 6 }, () => item) }).success).toBe(false);
    expect(noticeSchema.safeParse({ ...good, extra: 1 }).success).toBe(false);
    expect(noticeSchema.safeParse({ ...good, items: [{ seq: 1, text: "x".repeat(NOTICE_ITEM_CHARS + 1) }] }).success).toBe(false);
    expect(noticeSchema.safeParse({ v: 1, kind: "task", agent: "Max", at: 0, text: "Booked the table" }).success).toBe(true);
    // The time it was sealed is part of it: a notice without one doesn't parse.
    expect(noticeSchema.safeParse({ v: 1, kind: "task", agent: "Max", text: "Booked the table" }).success).toBe(false);
  });

  it("drops control and direction-changing characters, and keeps a joiner", () => {
    const [override, isolate, bell, joiner] = ["\u202e", "\u2066", "\u0007", "\u200d"];
    const family = ["\u{1F468}", joiner, "\u{1F469}"].join("");
    expect(noticeText(`pay ${override}evil${isolate} now${bell} ${family}`, 100)).toBe(`pay evil now ${family}`);
  });

  it("keeps a message's lines, a list's items each on its own line with a bullet, when asked; one line otherwise", () => {
    const markdown = "Here you go:\n\n- **Book** a flight\n- Cancel the _old_ plan\n\n1. First\n2. Second";
    expect(noticeText(markdown, 200, true)).toBe("Here you go:\n\u2022 Book a flight\n\u2022 Cancel the old plan\n1. First\n2. Second");
    expect(noticeText(markdown, 200)).toBe("Here you go: Book a flight Cancel the old plan First Second");
  });

  it("cuts a message of lines at a line or a word, with an ellipsis", () => {
    const cut = noticeText("alpha beta gamma\ndelta epsilon zeta\neta theta iota", 30, true);
    expect([...cut].length).toBeLessThanOrEqual(30);
    expect(cut.endsWith("\u2026")).toBe(true);
    expect(cut.startsWith("alpha beta gamma\ndelta")).toBe(true);
  });

  it("pads a notice's bytes with spaces to a 256-byte bucket, which still parses, and refuses one past the most", () => {
    const short: Notice = { v: 1, kind: "task", agent: "Max", at: 1, text: "Booked" };
    const text = noticePlaintext(short) ?? "";
    expect(new TextEncoder().encode(text).length).toBe(NOTICE_PAD_BYTES);
    expect(noticeSchema.parse(JSON.parse(text))).toEqual(short);
    const longer: Notice = { ...short, text: "x".repeat(NOTICE_LINE_CHARS) };
    expect(new TextEncoder().encode(noticePlaintext(longer)).length).toBe(NOTICE_PAD_BYTES);
    const items = Array.from({ length: 5 }, (_, at) => ({ seq: at + 1, text: "\u{1F31F}".repeat(NOTICE_ITEM_CHARS) }));
    expect(noticePlaintext({ v: 1, kind: "message", agent: "Max", at: 1, items })).toBeUndefined();
    const fits = noticePlaintext({ v: 1, kind: "message", agent: "Max", at: 1, items: items.slice(0, 1) });
    const bytes = new TextEncoder().encode(fits).length;
    expect(bytes % NOTICE_PAD_BYTES).toBe(0);
    expect(bytes).toBeGreaterThan(NOTICE_PAD_BYTES);
    expect(bytes).toBeLessThanOrEqual(NOTICE_PLAINTEXT_BYTES);
  });

  it("is fresh within 75 minutes of the phone's clock, either way, and not after", () => {
    const now = 1_790_000_000_000;
    expect(noticeIsFresh({ at: now - NOTICE_MAX_AGE_MS }, now)).toBe(true);
    expect(noticeIsFresh({ at: now + NOTICE_MAX_AGE_MS }, now)).toBe(true);
    expect(noticeIsFresh({ at: now - NOTICE_MAX_AGE_MS - 1 }, now)).toBe(false);
    expect(noticeIsFresh({ at: now + NOTICE_MAX_AGE_MS + 1 }, now)).toBe(false);
  });
});

describe("noticeLabel", () => {
  it("is a notice's text as the words alone: no emoji, Markdown mark or stray symbol, where a notification or a row draws a model's label", () => {
    expect(noticeLabel("🖱️ **MX Master 3S prices** - got both shops 🔔", 200)).toBe("MX Master 3S prices - got both shops");
    expect(noticeText("🖱️ **MX Master 3S prices**", 200)).toContain("MX Master 3S prices");
  });
});

describe("a card notice's ask", () => {
  const card = { v: 1, kind: "card", agent: "Max", at: 1, text: "Needs your OK: sending an email to Ann" } as const;

  it("names the ask that waits, by the id a card, a request or a hand-over has, and may be absent", () => {
    expect(noticeSchema.safeParse(card).success).toBe(true);
    expect(noticeSchema.safeParse({ ...card, thread: "side-1", ask: "AAAAAAAAAAAAAAAAAAAAAA" }).success).toBe(true);
    for (const ask of ["", "a b", "../x", "x".repeat(65), 7]) {
      expect(noticeSchema.safeParse({ ...card, ask }).success, String(ask)).toBe(false);
    }
  });

  it("is a member of a card notice alone", () => {
    expect(noticeSchema.safeParse({ v: 1, kind: "task", agent: "Max", at: 1, text: "Finished", ask: "c1" }).success).toBe(false);
    expect(noticeSchema.safeParse({ v: 1, kind: "message", agent: "Max", at: 1, items: [{ seq: 1, text: "Hi" }], ask: "c1" }).success).toBe(false);
  });
});

describe("an app's notice (sylo.notify)", () => {
  const app = { v: 1, kind: "app", agent: "Max", at: 1, app: "price-watch", from: "Price Watch", title: "Price dropped", body: "Now 41.50" } as const;

  it("is the app's id, its name, a title and an optional body, and nothing else: no thread, ask, link, sender, icon or sound", () => {
    expect(noticeSchema.safeParse(app).success).toBe(true);
    const { body: _body, ...bare } = app;
    expect(noticeSchema.safeParse(bare).success).toBe(true);
    for (const extra of [
      { thread: "side-1" },
      { ask: "c1" },
      { link: "https://example.com" },
      { open: "chat" },
      { sender: "Vault" },
      { icon: "x" },
      { sound: "x" },
    ]) {
      expect(noticeSchema.safeParse({ ...app, ...extra }).success, JSON.stringify(extra)).toBe(false);
    }
  });

  it("bounds the words and the id: 40 code points of name and title, 160 of body, and an id of the Hub's shape", () => {
    expect(noticeSchema.safeParse({ ...app, title: "🌟".repeat(40), from: "🌟".repeat(40), body: "🌟".repeat(160) }).success).toBe(true);
    expect(noticeSchema.safeParse({ ...app, title: "x".repeat(41) }).success).toBe(false);
    expect(noticeSchema.safeParse({ ...app, from: "x".repeat(41) }).success).toBe(false);
    expect(noticeSchema.safeParse({ ...app, body: "x".repeat(161) }).success).toBe(false);
    expect(noticeSchema.safeParse({ ...app, title: "" }).success).toBe(false);
    for (const id of ["", "Price", "-x", "a b", "../x", "x".repeat(25)]) {
      expect(noticeSchema.safeParse({ ...app, app: id }).success, id).toBe(false);
    }
  });

  it("fits the padded bytes at its largest, groups with the main chat, and is not a notice of an older reader", () => {
    const largest: Notice = { ...app, title: "🌟".repeat(40), from: "🌟".repeat(40), body: "🌟".repeat(160) };
    const bytes = new TextEncoder().encode(noticePlaintext(largest)).length;
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(NOTICE_PLAINTEXT_BYTES);
    expect(noticeGroup(largest)).toBe("main");
  });
});

describe("a card notice's session (capability notice_session)", () => {
  const card = { v: 1, kind: "card", agent: "Max", at: 1, ask: "code1a1a1a1a", text: "A coding session is waiting for you." } as const;
  const session = "00000000-0000-4000-8000-00000000000a";
  const run = `r${"0".repeat(15)}a`;

  it("names the coding session by the key Remote opens it with: a computer's session or a run of the Sylo's", () => {
    expect(noticeSchema.safeParse({ ...card, session }).success).toBe(true);
    expect(noticeSchema.safeParse({ ...card, session: run }).success).toBe(true);
    expect(REMOTE_SESSION_KEY.test(session)).toBe(true);
  });

  it("is never a key of another shape, so a link built from it is never guessed", () => {
    for (const other of ["", "../x", "a b", "r0123", run.toUpperCase(), `${session}0`, session.toUpperCase(), "x".repeat(65), 7]) {
      expect(noticeSchema.safeParse({ ...card, session: other }).success, String(other)).toBe(false);
    }
  });

  it("is a member of a card notice alone", () => {
    expect(noticeSchema.safeParse({ v: 1, kind: "task", agent: "Max", at: 1, text: "Finished", session }).success).toBe(false);
    expect(noticeSchema.safeParse({ v: 1, kind: "message", agent: "Max", at: 1, items: [{ seq: 1, text: "Hi" }], session }).success).toBe(false);
  });
});
