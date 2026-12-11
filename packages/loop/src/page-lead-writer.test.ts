// biome-ignore-all lint/style/noNestedTernary: scripted answers by request
import { describe, expect, it } from "vitest";
import { SUPPORT_INSTRUCTION } from "./article-grounding.ts";
import type { ArticleInput } from "./page-articles.ts";
import { CONSISTENCY_INSTRUCTION } from "./page-consistency.ts";
import { DESCRIBE_INSTRUCTION, leadFault } from "./page-lead.ts";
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
const SYLO_LINK = "[[concept/your-sylo|{sylo}]]";
const outline: Outline = { pronouns: { "{user}": "he" }, definition: "", lead_points: ["work"], sections: [], omit: [] };

const owner = (notes: ArticleInput["notes"], extra: Partial<ArticleInput> = {}): ArticleInput => ({
  subject: "you",
  title: "{user}",
  notes,
  related: [{ address: "concept/your-sylo", name: "{sylo}" }],
  names: { person: "{user}", sylo: "Maxi" },
  roleNote: 1,
  ...extra,
});
const role = { id: 1, version: 1, text: "{user} is the main user of {sylo}.", importance: 0.9 };
const develops = { id: 2, version: 1, text: "{user} is a software entrepreneur who develops the Sylo application.", importance: 0.9 };
const dinner = { id: 3, version: 1, text: "{user} needs to be in NYC for a dinner.", importance: 0.3 };
const taste = { id: 4, version: 1, text: "{user} likes wine bars and Korean barbecue.", importance: 0.4 };
const firstLine = (article: string | undefined): string => (article ?? "").split("\n").find((line) => line.trim() !== "" && !line.startsWith("[fact")) ?? "";

describe("the lead of the person's own page", () => {
  it("composes the lead again, from the same slots, when the support judge cuts the identity out of the first sentence", () => {
    const input = owner([role, develops]);
    const checked = checkWritten(
      `{user} is a software entrepreneur who develops the Sylo application, and the main user of ${SYLO_LINK}.[^n1][^n2]`,
      input,
      outline,
      NOW,
      { verifyAll: true },
    );
    const softened = applySupport(checked, input, new Map([["s1", { fix: "soften" as const, text: "develops the Sylo application and related software." }]]));
    const lead = firstLine(softened.article);
    expect(lead).toBe("{user} is the main user of [[concept/your-sylo|{sylo}]].[^n1]");
    expect(leadFault(lead.replace(/\[\^n\d+\]/gu, ""), input)).toBeUndefined();
  });

  it("opens with the seed's sentence, linked to the Sylo's page, when no description passed", () => {
    const input = owner([role, develops, dinner]);
    const checked = checkWritten("{user} is a person who develops the Sylo application.[^n2]", input, outline, NOW);
    expect(firstLine(checked.article)).toMatch(/^\{user\} is the main user of \[\[concept\/your-sylo\|\{sylo\}\]\]\.\[\^n1\]$/u);
  });

  it("keeps a plan and a taste out of the lead and puts them under Personal life, in order", () => {
    const input = owner([role, develops, dinner, taste]);
    const lead = `{user} is a software entrepreneur who develops the Sylo application, and the main user of ${SYLO_LINK}.[^n1][^n2]\n\n## Career\n\n{user} needs to be in NYC for a dinner.[^n3] {user} likes wine bars and Korean barbecue.[^n4]`;
    const checked = checkWritten(lead, input, outline, NOW);
    const [head, ...rest] = (checked.article ?? "").split("\n\n");
    expect(head).not.toContain("dinner");
    expect(head).not.toContain("wine bars");
    const body = rest.join("\n\n");
    expect(body).toContain("## Personal life");
    expect(body.indexOf("dinner")).toBeLessThan(body.indexOf("wine bars"));
    expect(checked.repairs.ownMoved).toBe(2);
  });

  it("refuses a page whose lead is only a kind word, for any other subject", () => {
    const place: ArticleInput = {
      subject: { name: "Oakland", kind: "place" },
      title: "Oakland",
      notes: [{ id: 1, version: 1, text: "Jack lives in Oakland.", importance: 0.9 }],
      related: [],
    };
    const checked = checkWritten("Oakland is a place.[^n1]", place, { ...outline, definition: "Oakland is a place." }, NOW);
    expect(checked.article).toBeUndefined();
    expect(checked.why).toBe("no_lead");
  });

  it("never writes a softened body sentence that is no sentence", () => {
    const input = owner([role, develops, dinner]);
    const checked = checkWritten(
      `{user} is a software entrepreneur who develops the Sylo application, and the main user of ${SYLO_LINK}.[^n1][^n2]\n\n## Personal life\n\n{user} needs to be in NYC for a dinner.[^n3]`,
      input,
      outline,
      NOW,
      { verifyAll: true },
    );
    const after = applySupport(checked, input, new Map([["s2", { fix: "soften" as const, text: "needs to be in nyc for a dinner." }]]));
    expect(after.article).not.toContain("needs to be in nyc");
    expect(after.repairs.leadDropped).toBe(1);
  });

  it("writes a body sentence that says 'The person' or 'The subject' with the name, and says the Sylo's user when no name is held", () => {
    const hospital = { id: 5, version: 1, text: "{user} is Canadian and works at a children's hospital in Toronto.", importance: 0.9 };
    const body = (text: string): string => `{user} is a nurse.[^n5]\n\n## Career\n\n${text}[^n5]`;
    const named = checkWritten(body("The person works at a children's hospital. The subject moved to Toronto."), owner([role, hospital]), outline, NOW);
    expect(named.article).not.toMatch(/the (?:person|subject)/iu);
    expect(named.article).toContain("{user} works at a children's hospital");
    const unnamed = owner([role, hospital], { names: { person: "Maxi's main user", sylo: "Maxi" }, title: "Maxi's main user" });
    const mended = checkWritten(`Maxi's main user is a nurse.[^n5]\n\n## Career\n\nThe person works in Toronto.[^n5]`, unnamed, outline, NOW);
    expect(mended.article).not.toMatch(/the person/iu);
    expect(mended.article).toContain("Maxi's main user works in Toronto");
    expect(firstLine(mended.article)).toBe("The main user of [[concept/your-sylo|Maxi]].[^n1]");
  });

  it("with no name held, the lead still says the description and links the Sylo, says nothing twice, and never says 'the person'", () => {
    const hospital = { id: 5, version: 1, text: "{user} is a Nigerian-born architect in Berlin.", importance: 0.9 };
    const unnamed = owner([role, hospital], {
      names: { person: "Maxi's main user", sylo: "Maxi" },
      title: "Maxi's main user",
      ownLead: { description: "a Nigerian-born architect in Berlin", refs: [5] },
    });
    const checked = checkWritten(
      `Maxi's main user is a Nigerian-born architect in Berlin.[^n5]\n\n## Career\n\nThe person works in Berlin.[^n5] The person works in Berlin.[^n5]`,
      unnamed,
      outline,
      NOW,
    );
    expect(checked.article).toBeDefined();
    expect(firstLine(checked.article)).toMatch(/^The main user of \[\[concept\/your-sylo\|Maxi\]\] is [^,]+\./u);
    expect(checked.article).not.toMatch(/the person/iu);
    expect((checked.article ?? "").match(/works in Berlin/gu)).toHaveLength(1);
  });

  it("puts hobbies and a partner under Personal life, never Career", () => {
    const hobbies = { id: 6, version: 1, text: "{user} goes climbing and plays chess on weekends.", importance: 0.5 };
    const partner = { id: 7, version: 1, text: "{user}'s partner is Sam.", importance: 0.5 };
    const input = owner([role, develops, hobbies, partner]);
    const checked = checkWritten(
      `{user} is a software entrepreneur who develops the Sylo application, and the main user of ${SYLO_LINK}.[^n1][^n2]\n\n## Career\n\n{user} spends free time on climbing and chess.[^n6] {user} lives with Sam.[^n7]`,
      input,
      outline,
      NOW,
    );
    const career = (checked.article ?? "").split(/^## /mu).find((part) => part.startsWith("Career")) ?? "";
    expect(career).not.toMatch(/climbing|Sam/u);
    expect(checked.article).toMatch(/## Personal life[\s\S]*climbing/u);
  });

  it("drops a body sentence that has 'the person' anywhere but as its subject, rather than writing the name into it", () => {
    const hospital = { id: 5, version: 1, text: "{user} is Canadian and works at a children's hospital in Toronto.", importance: 0.9 };
    const text = `{user} is a nurse.[^n5]\n\n## Personal life\n\n{user} is the person Maxi works for.[^n1] The person likes tea.[^n5]`;
    const checked = checkWritten(text, owner([role, hospital]), outline, NOW);
    expect(checked.article).not.toContain("is {user} Maxi");
    expect(checked.article).not.toMatch(/the person Maxi/iu);
  });
});

describe("the lead of a page with real facts is composed from a description the model proposes and code checks", () => {
  const jack = (notes: ArticleInput["notes"]): ArticleInput => owner(notes, { names: { person: "Jack Kim", sylo: "Maxi" }, title: "Jack Kim" });
  const facts = [
    { id: 1, version: 1, text: "Jack Kim is the main user of Maxi.", importance: 0.9 },
    { id: 2, version: 1, text: "Jack Kim is a Canadian citizen and a game developer.", importance: 0.9 },
    { id: 3, version: 1, text: "Jack Kim is the founder and chief executive officer of Hollowmere Laboratories.", importance: 0.9 },
    { id: 4, version: 1, text: "Jack Kim needs to be in NYC for a dinner.", importance: 0.3 },
  ];
  const good = "a Canadian game developer and the founder and chief executive officer of Hollowmere Laboratories";
  /** A model that drafts a lead that says only a kind, and answers the describe call with `description`. */
  const model = (description: string | undefined, asked: string[] = []): WriterCall => {
    const draft = "Jack Kim is a person who plays games.[^n2]\n\n## Career\n\nJack Kim founded Hollowmere Laboratories.[^n3]";
    const units = (system: string, user: string): string | undefined =>
      system.startsWith(SECTION_INSTRUCTION)
        ? user.includes('"title":"Personal life"')
          ? "Jack Kim needs to be in NYC for a dinner.[^n4]"
          : "Jack Kim is a Canadian citizen and a game developer.[^n2] Jack Kim founded Hollowmere Laboratories.[^n3]"
        : undefined;
    const stages: [string, string | undefined][] = [
      [EDITOR_INSTRUCTION, JSON.stringify({ pronouns: {}, definition: "", lead_points: ["work"], sections: [], omit: [] })],
      [BOX_INSTRUCTION, ""],
      [REVISE_INSTRUCTION, `FAULTS\n- none\nARTICLE\n${draft}`],
      [DRAFT_INSTRUCTION, draft],
      [SUPPORT_INSTRUCTION, '{"verdicts":[]}'],
      [CONSISTENCY_INSTRUCTION, '{"clashes":[]}'],
      [DESCRIBE_INSTRUCTION, description === undefined ? undefined : JSON.stringify({ description, refs: ["n2", "n3"] })],
    ];
    return async (ask) => {
      asked.push(ask.system);
      const text = units(ask.system, ask.user) ?? stages.find(([instruction]) => ask.system.startsWith(instruction))?.[1];
      return { text, costUsd: 0.01, answered: text !== undefined };
    };
  };

  it("asks the model once for the description, and writes it in one sentence with the Sylo clause last", async () => {
    const asked: string[] = [];
    const written = await writePage(jack(facts), model(good, asked), NOW);
    expect(asked.filter((system) => system.startsWith(DESCRIBE_INSTRUCTION))).toHaveLength(1);
    expect(firstLine(written.article)).toBe(`Jack Kim is ${good}, and the main user of [[concept/your-sylo|Maxi]].[^n1][^n2][^n3]`);
    expect(written.repairs.ownDescribed).toBe(1);
  });

  it("keeps the seed's sentence when the description is a kind or a clause, and never repairs it with a second call", async () => {
    const asked: string[] = [];
    const written = await writePage(jack(facts), model("a person who plays games", asked), NOW);
    expect(firstLine(written.article)).toBe("Jack Kim is the main user of [[concept/your-sylo|Maxi]].[^n1]");
    expect(asked.filter((system) => system.startsWith(DESCRIBE_INSTRUCTION))).toHaveLength(1);
  });

  it("refuses a description that states what no note does", async () => {
    const written = await writePage(jack(facts), model(good.replace("Canadian", "Peruvian")), NOW);
    expect(firstLine(written.article)).not.toContain("Peruvian");
  });

  it("makes no describe call for a person with nothing beyond the starter note: the owner sentence is the lead", async () => {
    const asked: string[] = [];
    const written = await writePage(jack([facts[0] as (typeof facts)[0]]), model(undefined, asked), NOW);
    expect(asked.some((system) => system.startsWith(DESCRIBE_INSTRUCTION))).toBe(false);
    if (written.article !== undefined) {
      expect(firstLine(written.article)).toMatch(/^Jack Kim is the main user of /u);
    }
  });

  it("on an unnamed owner's page, only an identical sentence goes: a paraphrase is never removed for resembling another", () => {
    const notes = [
      role,
      { id: 5, version: 1, text: "{user} is a Nigerian-born architect in Berlin who designs public libraries.", importance: 0.9 },
      { id: 6, version: 1, text: "{user} has a partner, Jonas.", importance: 0.5 },
    ];
    const unnamed = owner(notes, { names: { person: "Maxi's main user", sylo: "Maxi" }, title: "Maxi's main user" });
    const checked = checkWritten(
      [
        "Maxi's main user is a Nigerian-born architect in Berlin.[^n5]",
        "",
        "## Career",
        "",
        "The architect designs public libraries.[^n5] Maxi's main user designs public libraries.[^n5] The architect designs public libraries.[^n5]",
        "",
        "## Personal life",
        "",
        "Maxi's main user has a partner, Jonas.[^n6] The partner is Jonas.[^n6]",
      ].join("\n"),
      unnamed,
      outline,
      NOW,
    );
    const article = checked.article ?? "";
    expect(article.match(/public libraries/gu)).toHaveLength(2);
    expect(article.match(/Jonas/gu)).toHaveLength(2);
  });

  it("keeps two sentences that differ once the names are out", () => {
    const notes = [
      role,
      { id: 5, version: 1, text: "{user} has a partner, Jonas.", importance: 0.5 },
      { id: 6, version: 1, text: "{user} has a sister, Jonas.", importance: 0.5 },
    ];
    const checked = checkWritten(
      "{user} is an architect in Berlin.[^n1]\n\n## Personal life\n\n{user} has a partner, Jonas.[^n5] {user} has a sister, Jonas.[^n6]",
      owner(notes),
      outline,
      NOW,
    );
    expect(checked.article ?? "").toMatch(/partner[\s\S]*sister/u);
  });
});
