import { describe, expect, it } from "vitest";

import { blocksToRows } from "./rows";
import type { Block } from "./wire";

const at = (n: number): { order: string; ts: string } => ({ order: `2026-01-01T00:00:0${n}Z#m${n}#0`, ts: `2026-01-01T00:00:0${n}Z` });
const said = (n: number, text: string, role: "assistant" | "user" = "assistant"): Block => ({ id: `b${n}`, ...at(n), kind: "text", role, text });
const tool = (n: number): Block => ({
  id: `b${n}`,
  ...at(n),
  role: "assistant",
  kind: "tool_use",
  tool: { id: `t${n}`, name: "Bash", input: { command: "ls" } },
});

describe("an assistant message with nothing to read", () => {
  it.each([
    ["a zero-width space", "​"],
    ["several invisible characters and spaces", " ​⁠﻿   "],
    ["a line break between invisible characters", "​\n‌"],
  ])("draws no bubble: %s", (_name, text) => {
    const rows = blocksToRows([said(1, text), tool(2)]);
    expect(rows.map((r) => r.kind)).toEqual(["steps"]);
  });

  it("keeps a reply that has words, invisible characters around them or inside", () => {
    const rows = blocksToRows([said(1, "​Done.​"), said(2, "Hi‍there")]);
    expect(rows.map((r) => r.kind)).toEqual(["assistant", "assistant"]);
  });

  it("leaves a person's own row alone", () => {
    const rows = blocksToRows([said(1, "​", "user")]);
    expect(rows.map((r) => r.kind)).toEqual(["user"]);
  });

  it("leaves one bubble when a blank block and a block with words are parts of one message", () => {
    const part = (i: number, text: string): Block => ({
      id: `p${i}`,
      order: `2026-01-01T00:00:01Z#same#${i}`,
      ts: "2026-01-01T00:00:01Z",
      kind: "text",
      role: "assistant",
      text,
    });
    const rows = blocksToRows([part(0, "\u200B"), part(1, "Done.")]);
    expect(rows.map((r) => (r.kind === "assistant" ? r.text : r.kind))).toEqual(["Done."]);
  });
});
