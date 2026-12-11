import { SEED_SOURCE, SYLO_SUBJECT } from "@sylo/mepedia/seed";
import { describe, expect, it } from "vitest";

import type { NotedLine } from "./source";
import { starterIds } from "./starter";

const line = (id: string, more: Partial<NotedLine> = {}): NotedLine => ({ id, text: id, at: 1, by: "sylo", ...more });
const SETUP = { source: "src-setup", kind: "document", title: SEED_SOURCE.title };
const CHAT = { source: "src-chat", kind: "conversation", title: "Main chat" };

describe("the starter notes", () => {
  const lines = [
    line("started", { text: "You started your Sylo on Nov 13.", sources: [{ source: "src-setup" }] }),
    line("role", { text: "You are the person your Sylo works for.", sources: [{ source: "src-setup" }] }),
    line("named", { sources: [{ source: "src-setup" }], about: [SYLO_SUBJECT] }),
    line("fact", { sources: [{ source: "src-chat" }] }),
    line("bare"),
  ];

  it("are the setup source's notes that are not about the Sylo, and no fact the person's talk made", () => {
    expect([...starterIds(lines, [SETUP, CHAT])].sort()).toEqual(["role", "started"]);
  });

  it("are none while the setup source is not listed", () => {
    expect(starterIds(lines, [CHAT]).size).toBe(0);
  });
});
