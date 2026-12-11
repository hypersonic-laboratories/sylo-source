import { describe, expect, test } from "vitest";

import { importCardShown } from "./context";

const card = (inner: string) => ["Next: bring over what the AI apps you use remember.", "```sylo-ui", inner, "```"].join("\n");

describe("an Import card in the conversation", () => {
  test("is found in a message of your Sylo's that holds one", () => {
    const items = [
      { kind: "user", text: "hi" },
      { kind: "assistant", text: card("root = Stack([Import()])") },
    ];
    expect(importCardShown(items)).toBe(true);
  });

  test("is not found in a block of other components, in words that only say it, or in your own message", () => {
    expect(importCardShown([{ kind: "assistant", text: card('root = Stack([Callout("Import your facts")])') }])).toBe(false);
    expect(importCardShown([{ kind: "assistant", text: "You can use the Import card in Mepedia." }])).toBe(false);
    expect(importCardShown([{ kind: "user", text: card("root = Stack([Import()])") }])).toBe(false);
    expect(importCardShown([])).toBe(false);
  });

  test("is looked for among the latest messages only", () => {
    const old = { kind: "assistant", text: card("root = Stack([Import()])") };
    const filler = Array.from({ length: 45 }, () => ({ kind: "user", text: "ok" }));
    expect(importCardShown([old, ...filler])).toBe(false);
  });
});
