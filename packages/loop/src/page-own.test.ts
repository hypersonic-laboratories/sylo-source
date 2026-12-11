// biome-ignore-all lint/style/noNestedTernary: scripted answers by request
import { describe, expect, it } from "vitest";
import { SUPPORT_INSTRUCTION } from "./article-grounding.ts";
import type { ArticleInput } from "./page-articles.ts";
import { CONSISTENCY_INSTRUCTION } from "./page-consistency.ts";
import { DESCRIBE_INSTRUCTION } from "./page-lead.ts";
import {
  applySupport,
  BOX_INSTRUCTION,
  checkWritten,
  DRAFT_INSTRUCTION,
  EDITOR_INSTRUCTION,
  type Outline,
  REVISE_INSTRUCTION,
  SECTION_INSTRUCTION,
  type WriterCall,
  writePage,
} from "./page-writer.ts";

const NOW = Date.parse("2026-11-27T12:00:00Z");
const outline: Outline = { pronouns: {}, definition: "", lead_points: ["work"], sections: [], omit: [] };
const note = (id: number, text: string, importance = 0.9): ArticleInput["notes"][number] => ({ id, version: 1, text, importance });
const alex: ArticleInput = {
  subject: "you",
  title: "Alex Rivera",
  notes: [
    note(1, "Alex Rivera is the main user of Maxi."),
    note(2, "Alex Rivera is a Canadian-born pediatric nurse at a children's hospital in Toronto."),
    note(3, "Alex Rivera lives with a partner, Sam."),
    note(4, "Alex Rivera enjoys baking sourdough."),
    note(5, "Alex Rivera studied nursing in Montreal."),
  ],
  related: [{ address: "concept/your-sylo", name: "Maxi" }],
  names: { person: "Alex Rivera", sylo: "Maxi" },
  roleNote: 1,
};
const LEAD = "Alex Rivera is a Canadian-born pediatric nurse at a children's hospital in Toronto, and the main user of [[concept/your-sylo|Maxi]].[^n1][^n2]";
const draft = [
  "Alex Rivera is the main user of Maxi, a Canadian-born nurse.[^n1][^n2]",
  "## Career",
  "Alex Rivera studied nursing in Montreal.[^n5] Alex Rivera lives with a partner, Sam.[^n3] Alex Rivera enjoys baking sourdough.[^n4]",
].join("\n\n");

const sectionOf = (article: string | undefined, title: string): string => (article ?? "").split(/^## /mu).find((part) => part.startsWith(`${title}\n`)) ?? "";
const model = (description: string): WriterCall => {
  const stages: [string, string][] = [
    [EDITOR_INSTRUCTION, JSON.stringify(outline)],
    [BOX_INSTRUCTION, ""],
    [REVISE_INSTRUCTION, `FAULTS\n- none\nARTICLE\n${draft}`],
    [DRAFT_INSTRUCTION, draft],
    [SUPPORT_INSTRUCTION, '{"verdicts":[]}'],
    [CONSISTENCY_INSTRUCTION, '{"clashes":[]}'],
    [DESCRIBE_INSTRUCTION, JSON.stringify({ description, refs: ["n2"] })],
  ];
  return async (ask) => {
    const unit = ask.system.startsWith(SECTION_INSTRUCTION)
      ? ask.user.includes('"title":"Personal life"')
        ? "Alex Rivera lives with a partner, Sam.[^n3] Alex Rivera enjoys baking sourdough.[^n4]"
        : "Alex Rivera studied nursing in Montreal.[^n5]"
      : undefined;
    const text = unit ?? stages.find(([instruction]) => ask.system.startsWith(instruction))?.[1];
    return { text, costUsd: 0.01, answered: text !== undefined };
  };
};

describe("the person's own page is composed, not repaired", () => {
  it("writes a one-sentence lead and puts the partner and the sourdough under Personal life, not Career", async () => {
    const written = await writePage(alex, model("a Canadian-born pediatric nurse at a children's hospital in Toronto"), NOW);
    const article = written.article ?? "";
    expect(article.split("\n\n")[0]).toBe(LEAD);
    expect(sectionOf(article, "Personal life")).toContain("Sam");
    expect(sectionOf(article, "Personal life")).toContain("sourdough");
    expect(sectionOf(article, "Career")).not.toContain("Sam");
    expect(sectionOf(article, "Career")).not.toContain("sourdough");
    expect(sectionOf(article, "Career")).toContain("studied nursing in Montreal");
    expect(article).not.toMatch(/the (?:person|subject)/iu);
  });

  it("keeps the composed lead when the support and consistency passes rewrite the first sentence into a fragment", () => {
    const checked = checkWritten(draft, alex, outline, NOW, { verifyAll: true });
    for (const text of ["and the main user of Maxi.", "works at a children's hospital."]) {
      const after = applySupport(checked, alex, new Map([["s1", { fix: "soften" as const, text }]]));
      expect((after.article ?? "").split("\n\n")[0]).toBe("Alex Rivera is the main user of [[concept/your-sylo|Maxi]].[^n1]");
    }
    const dropped = applySupport(checked, alex, new Map([["s1", { fix: "drop" as const }]]));
    expect(dropped.article).toBeDefined();
    expect((dropped.article ?? "").split("\n\n")[0]).toContain("is the main user of [[concept/your-sylo|Maxi]]");
  });
});
