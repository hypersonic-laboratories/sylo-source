import { beforeEach, describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => ({ calls: [] as { text: string; about: unknown }[] }));
vi.mock("@/features/things/handoff", () => ({
  openInChat: (text: string, about: unknown) => void opened.calls.push({ text, about }),
}));

import { readReferenceQuote, referenceQuote } from "@/features/chat/reference";
import { splitReply, withReply } from "@/features/chat/reply";

import { auditThis, canEdit, editThis, itemLabel } from "./ask";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const readFileSync = fs.readFileSync;

beforeEach(() => {
  opened.calls.length = 0;
});

type Call = { text: string; about: Record<string, unknown> };
const last = (): Call => opened.calls[opened.calls.length - 1] as unknown as Call;
/** The command names the person must never read in their composer or their sent message. */
const COMMAND_TEXT = /\bsylo\b|\(sylo|--name|skill inspect|chat ask|doc write/iu;

describe("Audit", () => {
  const remind = { id: "remind-me", kind: "skill", title: "Remind me" } as const;

  it("puts plain words in the composer, with the item over it as what the message is about", () => {
    auditThis(remind);
    expect(opened.calls).toHaveLength(1);
    expect(last().text).toBe("Audit Remind me for me");
    expect(last().about).toEqual({ kind: "hub", label: "Remind me", key: "skill: remind-me" });
  });

  it("shows the person no command, and sends nothing but their words and the item: the instructions are the loop's, never carried in the message", () => {
    for (const item of [remind, { id: "coach", kind: "soul", title: "Coach" }, { id: "remote", kind: "app", title: "Remote" }] as const) {
      auditThis(item);
      expect(last().text).not.toMatch(COMMAND_TEXT);
      expect(last().text).not.toContain("\n");
      expect(Object.keys(last().about).sort()).toEqual(["key", "kind", "label"]);
      expect(last().about.label).not.toMatch(COMMAND_TEXT);
    }
  });

  it("names the item by its title alone, whatever its kind: the kind and the id are the Hub's, not the person's words", () => {
    for (const item of [
      { id: "remote", kind: "app", title: "Remote" },
      { id: "book-a-table", kind: "skill", title: "Book a table" },
      { id: "coach", kind: "soul", title: "Coach" },
    ] as const) {
      expect(itemLabel(item)).toBe(item.title);
      expect(itemLabel(item)).not.toMatch(/\((?:skill|soul|app):/u);
    }
  });
});

/** The line an edge from before the loop read Hub items by their names finds the item through: the name, then the kind and the id in brackets, all on one line. */
const OLD_EDGE_LINE = /^About this hub item: .+ \((?:skill|soul|app): ([a-z0-9][a-z0-9-]{0,63})\)$/u;

describe("what goes on the wire, so an edge of any version finds the item and every screen draws only its name", () => {
  const wireOf = (tap: () => void) => {
    tap();
    const { text, about } = last() as unknown as { text: string; about: { kind: "hub"; label: string; key: string } };
    return withReply(text, referenceQuote(about));
  };

  it("is the reference line with the item's key after its name, and the person's plain words, for Audit and for Edit", () => {
    const book = { id: "book-a-table", kind: "skill", title: "Book a table" } as const;
    expect(wireOf(() => auditThis(book))).toBe("> About this hub item: Book a table (skill: book-a-table)\n\nAudit Book a table for me");
    expect(wireOf(() => editThis(book))).toBe("> About this hub item: Book a table (skill: book-a-table)\n\nMake my own copy of Book a table");
  });

  it("is a line an edge from before the name lookup reads as it did, for every kind of item", () => {
    for (const item of [
      { id: "coach", kind: "soul", title: "Coach" },
      { id: "book-a-table", kind: "skill", title: "Book a table" },
      { id: "meeting-notes", kind: "app", title: "Meeting notes", isolate: {} },
    ] as const) {
      for (const tap of [() => auditThis(item), () => editThis(item)]) {
        const sent = splitReply(wireOf(tap));
        expect(sent.quote).toMatch(OLD_EDGE_LINE);
        expect(OLD_EDGE_LINE.exec(sent.quote ?? "")?.[1]).toBe(item.id);
        expect(sent.quote).not.toContain("\n");
        expect(`${sent.quote}\n${sent.body}`).not.toMatch(COMMAND_TEXT);
      }
    }
  });

  it("is drawn as the name alone: the sent bubble's reference, whatever the key", () => {
    for (const item of [
      { id: "coach", kind: "soul", title: "Coach" },
      { id: "book-a-table", kind: "skill", title: "Book a table" },
    ] as const) {
      const sent = splitReply(wireOf(() => auditThis(item)));
      expect(readReferenceQuote(sent.quote ?? "")).toEqual({ kind: "hub", label: item.title });
    }
  });
});

describe("Edit", () => {
  const remind = { id: "remind-me", kind: "skill", title: "Remind me" } as const;

  it("asks for the person's own copy in plain words, with the item over the composer and nothing sent", () => {
    editThis(remind);
    expect(opened.calls).toHaveLength(1);
    expect(last().text).toBe("Make my own copy of Remind me");
    expect(last().text).not.toMatch(COMMAND_TEXT);
    expect(last().about).toEqual({ kind: "hub", label: "Remind me", key: "skill: remind-me" });
  });

  it("is offered where the Hub holds the source: a skill, a soul and an app that runs from a Hub bundle, and never for an app built into Sylo", () => {
    expect(canEdit({ id: "remind-me", kind: "skill", title: "Remind me" })).toBe(true);
    expect(canEdit({ id: "coach", kind: "soul", title: "Coach" })).toBe(true);
    expect(canEdit({ id: "remote", kind: "app", title: "Remote" })).toBe(false);
    expect(canEdit({ id: "meeting-notes", kind: "app", title: "Meeting notes", isolate: {} })).toBe(true);
  });

  it("asks for a copy of an app that runs from a Hub bundle", () => {
    editThis({ id: "meeting-notes", kind: "app", title: "Meeting notes", isolate: {} });
    expect(last().text).toBe("Make my own copy of Meeting notes");
    expect(last().about.label).toBe("Meeting notes");
  });

  it("asks nothing at all for an app built into Sylo, so no route from the page can send a request to copy one", () => {
    editThis({ id: "remote", kind: "app", title: "Remote" });
    expect(opened.calls).toEqual([]);
  });

  it("names a soul by its title alone too", () => {
    editThis({ id: "coach", kind: "soul", title: "Coach" });
    expect(last().text).toBe("Make my own copy of Coach");
    expect(last().about.label).toBe("Coach");
  });

  it("is drawn on the page only behind that one answer", () => {
    const sections = readFileSync(new URL("./detail-sections.tsx", import.meta.url), "utf8");
    expect(sections).toMatch(/if \(!canEdit\(entry\)\) return null;\s*return \(\s*<Button\s+label=\{HUB_LINES\.editCopy\}/u);
  });

  it("is a button of the audited card, which asks your Sylo to audit this one", () => {
    const parts = readFileSync(new URL("./parts.tsx", import.meta.url), "utf8");
    expect(parts).toMatch(/label=\{HUB_LINES\.auditThis\}[^>]*onPress=\{\(\) => auditThis\(entry\)\}/u);
  });

  it("keeps the words plain: no agent, assistant or bot, no em dash", () => {
    editThis(remind);
    auditThis(remind);
    for (const call of opened.calls as unknown as Call[]) {
      for (const words of [call.text, String(call.about.label)]) {
        expect(words).not.toMatch(/\b(agent|assistant|bot)\b/i);
        expect(words).not.toContain("\u2014");
      }
    }
  });
});
