import {
  IDEA_BASIS_LINE_MAX,
  IDEA_BODY_MAX,
  IDEA_DELIVERABLE_LINE_MAX,
  IDEA_DELIVERABLE_NAME_MAX,
  IDEA_DELIVERABLES_MAX,
  IDEA_TITLE_MAX,
  IDEA_WHY_MAX,
  ideaSections,
} from "@sylo/protocol/client/ideas";
import { describe, expect, it } from "vitest";

import { PILLS } from "./model";
import type { Idea } from "./shape";
import {
  allStarters,
  isStarterId,
  listWithStarters,
  needsLine,
  STARTER_LEAD,
  STARTERS_END_AT,
  STARTERS_FEW,
  STARTERS_FEW_AT,
  starterAsk,
  starterIdea,
  starterNeeds,
  startersFor,
} from "./starters";

/** The fewest ideas the starter set may hold. */
const STARTERS_MIN = 37;

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readdirSync(path: URL): string[]; readFileSync(path: URL, encoding: "utf8"): string };

const HUB_SKILLS = new URL("../../../../hub/content/skills/", import.meta.url);
const CLI_NAMESPACES = new URL("../../../../../packages/cli/src/namespaces/", import.meta.url);

describe("the starter set", () => {
  it("holds at least 37 ideas", () => {
    expect(allStarters().length).toBeGreaterThanOrEqual(STARTERS_MIN);
  });

  it("tells a starter's id by its literal prefix, so no idea of your Sylo's is taken for one", () => {
    expect(allStarters().every((x) => x.id.startsWith("starter-"))).toBe(true);
    expect(isStarterId("starter-trivia")).toBe(true);
    for (const id of ["idea-1", "start", "starts-here", "starter", "start-email", "Starter-trivia", "x-starter-trivia", ""])
      expect(isStarterId(id), id).toBe(false);
  });

  it("leads with a strong mix: six starters, one from each section, each needing nothing", () => {
    expect(STARTER_LEAD.length).toBe(6);
    const lead = STARTER_LEAD.map((id) => allStarters().find((s) => s.id === id));
    expect(lead.every((s) => s !== undefined && s.needs === "nothing")).toBe(true);
    expect(new Set(lead.map((s) => s?.section)).size).toBe(6);
  });

  it("has a unique id on every idea, and gives every section of the Ideas tab some", () => {
    expect(new Set(allStarters().map((s) => s.id)).size).toBe(allStarters().length);
    expect(allStarters().every((s) => isStarterId(s.id))).toBe(true);
    for (const section of ideaSections) expect(allStarters().filter((s) => s.section === section).length, section).toBeGreaterThanOrEqual(4);
    expect(new Set(PILLS.map((p) => p.key))).toEqual(new Set(["all", ...ideaSections]));
  });

  it("fits what a card and the protocol's own limits hold", () => {
    for (const s of allStarters()) {
      expect(s.title.length, s.id).toBeLessThanOrEqual(IDEA_TITLE_MAX);
      // two lines of an offer and four of its body at a phone's width (measured on a 390 pt render: 142 characters fit)
      expect(s.title.length, s.id).toBeLessThanOrEqual(70);
      expect(s.body.length, s.id).toBeLessThanOrEqual(IDEA_BODY_MAX);
      expect(s.body.length, s.id).toBeLessThanOrEqual(142);
      expect(s.why.length, s.id).toBeLessThanOrEqual(IDEA_WHY_MAX);
      expect(needsLine(s.needs).length, s.id).toBeLessThanOrEqual(IDEA_BASIS_LINE_MAX);
      expect(s.does.length, s.id).toBeGreaterThanOrEqual(1);
      expect(s.does.length, s.id).toBeLessThanOrEqual(IDEA_DELIVERABLES_MAX);
      for (const d of s.does) {
        expect(d.name.length, s.id).toBeLessThanOrEqual(IDEA_DELIVERABLE_NAME_MAX);
        expect(d.line.length, s.id).toBeLessThanOrEqual(IDEA_DELIVERABLE_LINE_MAX);
      }
    }
  });

  it("speaks as your Sylo does: no agent, assistant or bot, no dashes in a sentence, first person offers", () => {
    for (const s of allStarters()) {
      const words = [s.title, s.body, s.why, s.ask, ...s.does.flatMap((d) => [d.name, d.line])].join("\n");
      expect(words, s.id).not.toMatch(/\b(agents?|assistants?|bots?|machines?)\b/iu);
      expect(words, s.id).not.toMatch(/[–—]|--| - /u);
      expect(words, s.id).not.toMatch(/\bAI\b/u);
      expect(s.title, s.id).toMatch(/\b(I|I'll|I can|me|my|you)\b/u);
    }
  });

  it("promises no more than the tools do: a reminder only tells, a routine is signed once, a photo finds close matches", () => {
    const text = (id: string) => {
      const s = allStarters().find((each) => each.id === id);
      return [s?.title, s?.body, s?.why, ...(s?.does ?? []).flatMap((d) => [d.name, d.line])].join("\n");
    };
    expect(text("starter-start-habit")).not.toMatch(/each week|ask how|asks how/iu);
    expect(text("starter-watch-page")).toMatch(/You approve it once/u);
    expect(text("starter-watch-page")).not.toMatch(/set times|sign it/u);
    expect(text("starter-weather-morning")).toMatch(/You approve the routine once/u);
    expect(text("starter-photo-find")).not.toMatch(/find (it|the same one)/iu);
    expect(text("starter-photo-find")).toMatch(/close matches/u);
  });

  it("uses no word a brand-new person does not know yet (Mepedia, Library, Hub, Composio)", () => {
    for (const s of allStarters()) {
      const words = [s.title, s.body, s.why, s.ask, ...s.does.flatMap((d) => [d.name, d.line])].join("\n");
      expect(words, s.id).not.toMatch(/\b(Mepedia|Library|Hub|Composio|Soul)\b/u);
    }
  });

  it("asks for what its sheet promises: a reminder or nudge is in the draft of every starter that says it sets one up", () => {
    for (const s of allStarters().filter((each) => [each.title, ...each.does.flatMap((d) => [d.name, d.line])].some((text) => /remind|nudge/iu.test(text)))) {
      expect(s.ask, s.id).toMatch(/remind|nudge/iu);
    }
    expect(allStarters().find((s) => s.id === "starter-workouts")?.ask).toMatch(/remind me on my workout days/u);
  });

  it("works with nothing connected, but for the few that say what they connect first, in their title", () => {
    const connect = allStarters().filter((s) => s.needs !== "nothing");
    expect(connect.length).toBeGreaterThanOrEqual(1);
    expect(connect.length).toBeLessThanOrEqual(5);
    for (const s of connect) {
      expect(s.title, s.id).toMatch(/^Connect your (email|calendar) and /u);
      expect(needsLine(s.needs), s.id).toMatch(/Connect your (email|calendar) first/u);
    }
    for (const s of allStarters().filter((each) => each.needs === "nothing")) {
      expect(
        s.uses.filter((use) => /^(mail|calendar) /u.test(use)),
        s.id,
      ).toEqual([]);
      expect(s.title, s.id).not.toMatch(/^Connect/u);
    }
    // and all but three of that many work with nothing connected
    expect(allStarters().filter((s) => s.needs === "nothing").length).toBeGreaterThanOrEqual(STARTERS_MIN - 3);
  });

  it("asks for what it offers in words the person could say, ending where their own go", () => {
    for (const s of allStarters()) {
      expect(s.ask.trim(), s.id).not.toBe("");
      expect(s.ask, s.id).toMatch(/^(Can you|Here's|I'll|I need|There's|Let me)\b/u);
      expect(starterAsk(s.id)).toBe(s.ask);
    }
    expect(starterAsk("idea-1")).toBeUndefined();
    expect(starterNeeds("starter-find-renewals")).toBe("email");
    expect(starterNeeds("starter-calendar-week")).toBe("calendar");
    expect(starterNeeds("starter-trivia")).toBe("nothing");
    expect(starterNeeds("idea-1")).toBeUndefined();
  });

  it("runs on commands and Hub skills that exist today", () => {
    const skills = new Set(fs.readdirSync(HUB_SKILLS));
    for (const s of allStarters()) {
      for (const use of s.uses) {
        const [namespace, action] = use.split(" ");
        const source = fs.readFileSync(new URL(`${namespace}.ts`, CLI_NAMESPACES), "utf8");
        expect(source, `${s.id}: ${use}`).toContain(`action: "${action}"`);
      }
      if (s.skill !== undefined) {
        expect(skills.has(s.skill), `${s.id}: skill ${s.skill}`).toBe(true);
        const entry = JSON.parse(fs.readFileSync(new URL(`${s.skill}/entry.json`, HUB_SKILLS), "utf8")) as { needs: string[] };
        // a skill that needs the browser, a mailbox or a computer is no starter for a person with nothing connected
        if (s.needs === "nothing") expect(entry.needs, `${s.id}: skill ${s.skill}`).toEqual([]);
      }
    }
  });
});

describe("starterIdea", () => {
  it("is a getting-started idea that says what it needs under why it was suggested", () => {
    const first = allStarters()[0];
    if (first === undefined) throw new Error("no starters");
    const idea = starterIdea(first, 5);
    expect(idea.origin).toBe("start");
    expect(idea.at).toBe(5);
    expect(idea.basis).toEqual([needsLine("nothing")]);
    const email = allStarters().find((s) => s.needs === "email");
    expect(email && starterIdea(email, 0).basis[0]).toMatch(/Connect your email first/u);
  });
});

describe("startersFor", () => {
  it("gives a person with few ideas of their own every starter, five from three, and none from six", () => {
    expect(startersFor(0, []).length).toBe(allStarters().length);
    expect(startersFor(2, []).length).toBe(allStarters().length);
    // the numbers themselves, not the constants: the edge keeps the same rule (packages/loop idea-start)
    expect([STARTERS_FEW_AT, STARTERS_END_AT, STARTERS_FEW]).toEqual([3, 6, 5]);
    expect(startersFor(3, []).length).toBe(5);
    expect(startersFor(5, []).length).toBe(5);
    expect(startersFor(6, [])).toEqual([]);
    expect(startersFor(40, [])).toEqual([]);
  });

  it("leaves out the ones taken up or turned down", () => {
    const [a, b] = allStarters();
    const left = startersFor(0, [a?.id ?? "", b?.id ?? ""]);
    expect(left.length).toBe(allStarters().length - 2);
    expect(left.some((s) => s.id === a?.id || s.id === b?.id)).toBe(false);
    expect(startersFor(3, [a?.id ?? ""]).length).toBe(5);
  });

  it("takes the short set from across the sections, not from the first pill", () => {
    const sections = startersFor(4, []).map((s) => s.section);
    expect(new Set(sections).size).toBe(5);
    expect(sections.filter((s) => s === "money").length).toBe(1);
  });
});

describe("listWithStarters", () => {
  const own = (n: number): Idea[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `idea-${i}`,
      section: "time" as const,
      icon: "work" as const,
      title: `I can do ${i}`,
      body: "Body",
      origin: "email" as const,
      at: 1,
      why: "Because",
      basis: ["From your email"],
      does: [{ name: "A thing", line: "Done" }],
    }));
  const none = { gone: [], liked: [], read: true, canOffer: () => true };

  it("turns an empty list into the new person's: every starter, and the note that ideas sharpen", () => {
    const { phase, ideas } = listWithStarters("empty", [], none);
    expect(phase).toBe("new");
    expect(ideas.length).toBe(allStarters().length);
    expect(ideas.every((i) => i.origin === "start")).toBe(true);
  });

  it("puts the starters under the ideas your Sylo wrote, and stops them once the person's own take over", () => {
    expect(
      listWithStarters("ready", own(2), none)
        .ideas.slice(0, 2)
        .map((i) => i.id),
    ).toEqual(["idea-0", "idea-1"]);
    expect(listWithStarters("ready", own(2), none).phase).toBe("ready");
    expect(listWithStarters("ready", own(2), none).ideas.length).toBe(2 + allStarters().length);
    expect(listWithStarters("ready", own(4), none).ideas.length).toBe(4 + 5);
    expect(listWithStarters("ready", own(7), none).ideas.length).toBe(7);
  });

  it("does not count the getting-started ideas your Sylo writes as the person's own", () => {
    const edge: Idea[] = own(5).map((i) => ({ ...i, origin: "start" as const }));
    const { phase, ideas } = listWithStarters("new", edge, none);
    expect(phase).toBe("new");
    expect(ideas.length).toBe(5 + allStarters().length);
  });

  it("shows none while loading, offline or refused: a list not read is not a list to put starters under", () => {
    for (const phase of ["loading", "offline"] as const) expect(listWithStarters(phase, [], none)).toEqual({ phase, ideas: [] });
  });

  it("shows none for a list only kept from an earlier launch, which may be offline: the list itself has to be read", () => {
    const kept = { ...none, read: false };
    expect(listWithStarters("ready", own(2), kept)).toEqual({ phase: "ready", ideas: own(2) });
    expect(listWithStarters("empty", [], kept)).toEqual({ phase: "empty", ideas: [] });
  });

  it("leaves out the starters whose connection the person has, or cannot make yet, and brings them back when it is gone", () => {
    const all = (canOffer: (n: "nothing" | "email" | "calendar") => boolean) => listWithStarters("empty", [], { ...none, canOffer }).ideas;
    const connectFirst = allStarters()
      .filter((x) => x.needs !== "nothing")
      .map((x) => x.id);
    expect(connectFirst.length).toBe(3);
    expect(all(() => true).length).toBe(allStarters().length);
    const noEmail = all((n) => n !== "email");
    expect(noEmail.map((i) => i.id)).not.toContain("starter-find-renewals");
    expect(noEmail.map((i) => i.id)).not.toContain("starter-draft-replies");
    expect(noEmail.map((i) => i.id)).toContain("starter-calendar-week");
    expect(all((n) => n === "nothing").length).toBe(allStarters().length - 3);
    expect(all((n) => n === "nothing").every((i) => !connectFirst.includes(i.id))).toBe(true);
  });

  it("puts the lead starters first for a person with nothing of their own, then what your Sylo wrote to begin, then the rest", () => {
    const edge: Idea[] = own(4).map((i) => ({ ...i, origin: "start" as const }));
    const { ideas } = listWithStarters("new", edge, none);
    const ids = ideas.map((i) => i.id);
    expect(ids.slice(0, STARTER_LEAD.length)).toEqual([...STARTER_LEAD]);
    expect(ids.slice(STARTER_LEAD.length, STARTER_LEAD.length + 4)).toEqual(edge.map((i) => i.id));
    expect(ids.slice(STARTER_LEAD.length + 4).some((id) => STARTER_LEAD.includes(id))).toBe(false);
    expect(ids.length).toBe(4 + allStarters().length);
    // a lead starter that was sent away is not put back
    const gone = listWithStarters("new", [], { ...none, gone: [STARTER_LEAD[0] ?? ""] }).ideas.map((i) => i.id);
    expect(gone[0]).toBe(STARTER_LEAD[1]);
    expect(gone).not.toContain(STARTER_LEAD[0]);
  });

  it("leaves the order alone once the person has ideas of their own: theirs first, the starters under", () => {
    const { ideas } = listWithStarters("ready", own(2), none);
    expect(ideas.slice(0, 2).map((i) => i.id)).toEqual(["idea-0", "idea-1"]);
    expect(ideas[2]?.id).toBe(allStarters()[0]?.id);
  });

  it("lights a thumb up and leaves out what was sent away", () => {
    const [a, b] = allStarters();
    const { ideas } = listWithStarters("empty", [], { gone: [a?.id ?? ""], liked: [b?.id ?? ""], read: true, canOffer: () => true });
    expect(ideas.some((i) => i.id === a?.id)).toBe(false);
    expect(ideas.find((i) => i.id === b?.id)?.rating).toBe("up");
    expect(ideas.length).toBe(allStarters().length - 1);
  });
});
