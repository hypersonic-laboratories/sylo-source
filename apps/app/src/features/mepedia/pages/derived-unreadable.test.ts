// An article a device can't read never takes the Mepedia tab down: its page is drawn from its notes alone and the failure is told once
// (./derived `unreadable`). What broke the tab on phones was the article reader calling a method their engine lacked (GlitchTip 10).

import { subjectKey } from "@sylo/protocol/client/keeping";
import { describe, expect, it } from "vitest";
import { derivedEntries } from "./derived";
import type { ArticleRead } from "./source";

const NOW = Date.UTC(2026, 9, 18, 12);
const NOTES = [{ id: "n1", text: "Ana is your vegetarian friend", at: NOW - 60_000, about: [{ name: "Ana", kind: "person" as const }] }];

function readOf(article: () => string): ArticleRead {
  const read = { store: "s1", page: "p1", address: "person/ana", title: "Ana", version: 1, by: "sylo" as const, at: NOW, pins: 0, conflicts: 0 };
  return Object.defineProperty(read, "article", { get: article, enumerable: true }) as unknown as ArticleRead;
}

describe("a page whose article can't be read", () => {
  it("is drawn from its notes, and the failure is told once however often the pages are worked out", () => {
    const broken = readOf(() => {
      throw new TypeError("undefined is not a function");
    });
    const told: unknown[] = [];
    const articles = { written: (key: string) => (key === subjectKey("Ana") ? broken : undefined), keyOf: () => undefined };
    const first = derivedEntries(NOTES, NOW, undefined, articles, (error) => told.push(error));
    const again = derivedEntries(NOTES, NOW, undefined, articles, (error) => told.push(error));
    const ana = first.find((page) => page.name === "Ana");
    expect(ana?.preview).toBe("Ana is your vegetarian friend");
    expect(ana).not.toHaveProperty("article");
    expect(again.find((page) => page.name === "Ana")?.preview).toBe("Ana is your vegetarian friend");
    expect(told).toHaveLength(1);
    expect(told[0]).toBeInstanceOf(TypeError);
  });

  it("leaves a page whose article reads as it was: drawn from the article", () => {
    const fine = readOf(() => "[fact diet]: <Vegetarian [^n1]>\n\nAna is your vegetarian friend.[^n1]");
    const told: unknown[] = [];
    const pages = derivedEntries(
      NOTES,
      NOW,
      undefined,
      { written: (key: string) => (key === subjectKey("Ana") ? fine : undefined), keyOf: () => undefined },
      (error) => told.push(error),
    );
    expect(pages.find((page) => page.name === "Ana")).toHaveProperty("article");
    expect(told).toEqual([]);
  });
});

describe("a page's id with your Sylo", () => {
  it("is on the page once your Sylo keeps one for it, and not before: its picture is kept under that id", () => {
    const articles = {
      written: () => undefined,
      keyOf: () => undefined,
      pageId: (key: string) => (key === subjectKey("Ana") ? "p1AAAAAAAAAAAAAAAAAAAA" : undefined),
    };
    const kept = derivedEntries(NOTES, NOW, undefined, articles);
    expect(kept.find((page) => page.name === "Ana")?.serverId).toBe("p1AAAAAAAAAAAAAAAAAAAA");
    expect(derivedEntries(NOTES, NOW, undefined, { ...articles, pageId: () => undefined }).find((page) => page.name === "Ana")).not.toHaveProperty("serverId");
  });
});
