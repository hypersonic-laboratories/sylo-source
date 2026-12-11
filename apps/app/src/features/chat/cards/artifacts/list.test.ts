import { describe, expect, test } from "vitest";

import type { ChatItem } from "@/features/chat/store";
import type { DocumentArtifact } from "@/mock/cards/types";

import { documentsIn } from "./list";

const doc = (id: string, version?: number): DocumentArtifact => ({ id, kind: "document", title: id, format: "Markdown", pages: 1, excerpt: "", version });
const turn = (id: string, docs: [DocumentArtifact, number][]) =>
  ({ kind: "assistant", id, artifacts: docs.map(([artifact, at]) => ({ artifact, at })) }) as unknown as ChatItem;

describe("documentsIn", () => {
  test("the one nearest the end first, one per id", () => {
    const items = [turn("t1", [[doc("a"), 10]]), { kind: "user", id: "u", text: "x", at: 15 } as ChatItem, turn("t2", [[doc("b"), 20]])];
    expect(documentsIn(items).map((e) => [e.turn, e.doc.id])).toEqual([
      ["t2", "b"],
      ["t1", "a"],
    ]);
  });

  test("a document written again is the same card, at its newest version", () => {
    const items = [turn("t1", [[doc("a", 1), 10]]), turn("t2", [[doc("a", 3), 30]]), turn("t3", [[doc("a", 2), 40]])];
    const [only, ...rest] = documentsIn(items);
    expect(rest).toEqual([]);
    expect(only.doc.version).toBe(3);
    expect(only.turn).toBe("t2");
  });

  test("other cards are not documents", () => {
    const invite = { id: "i", kind: "invite", title: "x", when: "", guests: [], calendar: "" };
    const items = [{ kind: "assistant", id: "t", artifacts: [{ artifact: invite, at: 1 }] } as unknown as ChatItem];
    expect(documentsIn(items)).toEqual([]);
  });
});
