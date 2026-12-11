import { describe, expect, it } from "vitest";

import { topicIconParents } from "../../ui/topic-icons";
import { IDEA_ACTS } from "./acts";
import { PROPOSED_ICONS } from "./icons";
import { cardLines, draftFor, litPill, ORIGIN_WORDS, PILLS, phaseOf, pillsFor, shownFor } from "./model";
import { knownIdeas, startIdeas } from "./sample-data";
import type { Idea } from "./shape";
import { inAbout, sharperDraft, stateWords, WRITING } from "./words";

const NOW = Date.parse("2026-10-16T09:00:00Z");
// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const readFileSync = fs.readFileSync;
const known = knownIdeas(NOW);
const start = startIdeas(NOW);
const idea = (section: Idea["section"], id: string = section): Idea => ({ ...known[0], id, section });

describe("the pills", () => {
  it("are All and the six sections, in the design's order", () => {
    expect(PILLS.map((p) => p.label)).toEqual(["All", "Money", "Time", "Shopping", "People", "Health", "Projects"]);
  });

  it("show a section only while it has an idea, and All always", () => {
    expect(pillsFor([idea("money"), idea("people")]).map((p) => p.key)).toEqual(["all", "money", "people"]);
    expect(pillsFor([]).map((p) => p.key)).toEqual(["all"]);
  });

  it("swap the list to the section, and fall back to All when the section has nothing left", () => {
    const ideas = [idea("money", "a"), idea("time", "b"), idea("money", "c")];
    expect(shownFor(ideas, "money").map((i) => i.id)).toEqual(["a", "c"]);
    expect(shownFor(ideas, "all")).toHaveLength(3);
    expect(shownFor(ideas, "health")).toHaveLength(3);
    expect(litPill(ideas, "health")).toBe("all");
    expect(litPill(ideas, "time")).toBe("time");
  });
});

describe("Let's do it's words", () => {
  it("ask for the offer the way the person would, from the offer's own title", () => {
    const does = [{ name: "A draft reply", line: "" }];
    const say = (title: string) => draftFor({ title, does });
    expect(say("I can draft your reply to Kunwar tonight")).toBe("Can you draft my reply to Kunwar tonight?");
    expect(say("I'll put together gift ideas for Maria's birthday")).toBe("Can you put together gift ideas for Maria's birthday?");
    expect(say("I can plan your first evening in Lisbon.")).toBe("Can you plan my first evening in Lisbon?");
    // "you" is the person: the one who does it is "I", the one it is done to or for "me"
    expect(say("I can turn what you keep putting off into a plan")).toBe("Can you turn what I keep putting off into a plan?");
    expect(say("I can find something for you and yours")).toBe("Can you find something for me and mine?");
    expect(say("I can write down what you've told me")).toBe("Can you write down what I've told you?");
    expect(say("I can list what to have to hand before you call the dentist")).toBe("Can you list what to have to hand before I call the dentist?");
  });

  it("ask for each getting-started offer in words written for it", () => {
    const say = (title: string) => draftFor({ title, does: [] });
    expect(say("I can turn the thing you keep putting off into a plan")).toBe("There's something I keep putting off. Can you help me turn it into a plan?");
    expect(say("I can bring over what your other AI knows about you")).toBe("Can you bring over what my other AI knows about me?");
    expect(say("I can take one small errand off your hands")).toBe("Can you take a small errand off my hands?");
    expect(say("I can keep track of someone you want to remember")).toBe("There's someone I want to remember. Can you keep track of them for me?");
  });

  it("name what the idea brings when the title is not in that shape, and still read as a request", () => {
    expect(draftFor({ title: "Your reply to Kunwar", does: [{ name: "A draft reply", line: "" }] })).toBe(
      "Can you go ahead with this? I'd like a draft reply.",
    );
    expect(
      draftFor({
        does: [
          { name: "A draft reply", line: "" },
          { name: "The figures he asked for", line: "" },
        ],
      }),
    ).toBe("Can you go ahead with this? I'd like a draft reply and the figures he asked for.");
    expect(draftFor({ does: [] })).toBe("Can you go ahead with this?");
    // a name keeps its capital in the middle of a sentence, a common noun does not
    const title = "Follow-up for Kunwar after the budget email";
    expect(draftFor({ title, does: [{ name: "Kunwar's reply", line: "" }] })).toBe("Can you go ahead with this? I'd like Kunwar's reply.");
    expect(draftFor({ title, does: [{ name: "Cake options", line: "" }] })).toBe("Can you go ahead with this? I'd like cake options.");
    expect(draftFor({ does: [{ name: "PDF summary", line: "" }] })).toBe("Can you go ahead with this? I'd like PDF summary.");
  });
});

describe("the list's phase", () => {
  it("is empty when a ready or new list has nothing on it, and offline stays offline", () => {
    expect(phaseOf("ready", 0)).toBe("empty");
    expect(phaseOf("new", 0)).toBe("empty");
    expect(phaseOf("ready", 3)).toBe("ready");
    expect(phaseOf("offline", 0)).toBe("offline");
    expect(phaseOf("loading", 0)).toBe("loading");
  });

  it("has words for a list that cannot show ideas, and none for one that can", () => {
    expect(stateWords("empty")?.title).toBe("Nothing new today");
    expect(stateWords("offline")?.action).toBe("Try again");
    expect(stateWords("ready")).toBeNull();
    expect(stateWords("loading")).toBeNull();
  });

  it("does not say tomorrow when the next look for ideas is hours away, not a day", () => {
    const soon = stateWords("empty", "in about 10 minutes");
    expect(soon?.title).toBe("Nothing yet");
    expect(soon?.lede).toBe("I'll look for ideas again in about 10 minutes.");
    expect(stateWords("empty")?.lede).toMatch(/tomorrow/iu);
    // in the Sylo's own voice, as the cards are
    expect(`${soon?.lede} ${stateWords("empty")?.lede}`).not.toMatch(/Sylo/u);
  });

  it("says how long until the next look in minutes, then hours", () => {
    const now = 1_000_000_000_000;
    expect(inAbout(now + 10 * 60_000, now)).toBe("in about 10 minutes");
    expect(inAbout(now + 30_000, now)).toBe("in about 1 minute");
    expect(inAbout(now + 150 * 60_000, now)).toBe("in about 3 hours");
  });

  it("has a calm line for the wait while your Sylo writes ideas", () => {
    expect(WRITING.first).toBe("Thinking of ideas for you…");
    expect(WRITING.more).toBe("Thinking of more ideas for you…");
  });
});

describe("the sample ideas", () => {
  it("are what an idea must be: an offer in the first person, one to three deliverables, a real icon, a reason", () => {
    for (const i of [...known, ...start]) {
      expect(i.title.length, i.id).toBeLessThanOrEqual(80);
      expect(i.body.length, i.id).toBeLessThanOrEqual(280);
      expect(i.why.length, i.id).toBeLessThanOrEqual(280);
      expect(i.does.length, i.id).toBeGreaterThanOrEqual(1);
      expect(i.does.length, i.id).toBeLessThanOrEqual(3);
      expect(Object.keys(topicIconParents), i.id).toContain(i.icon);
      expect(ORIGIN_WORDS[i.origin].tag, i.id).not.toBe("");
      // every personal idea names what it rests on; a getting-started one rests on nothing yet
      expect(i.basis.length > 0, i.id).toBe(i.origin !== "start");
    }
    expect(new Set([...known, ...start].map((i) => i.id)).size).toBe(known.length + start.length);
  });

  it("give a new person four to six getting-started ideas, and a known one every section", () => {
    expect(start.length).toBeGreaterThanOrEqual(4);
    expect(start.length).toBeLessThanOrEqual(6);
    expect(start.every((i) => i.origin === "start")).toBe(true);
    expect(new Set(known.map((i) => i.section))).toEqual(new Set(PILLS.filter((p) => p.key !== "all").map((p) => p.key)));
  });

  it("never call Sylo an agent, assistant, bot or machine", () => {
    const words = [...known, ...start].flatMap((i) => [i.title, i.body, i.why, ...i.basis, ...i.does.flatMap((d) => [d.name, d.line])]).join(" ");
    expect(words).not.toMatch(/\b(agent|assistant|bot|machine)s?\b/i);
  });
});

describe("what the sparse card's button puts in the composer", () => {
  it("is the person's own words, not Sylo asking them", () => {
    expect(sharperDraft()).toBe("I've got a project I'd like help with.");
    expect(sharperDraft()).not.toMatch(/^Tell me/u);
  });
});

describe("where an idea came from", () => {
  it("is said the way the person would say it, with no word for where it is kept", () => {
    expect(ORIGIN_WORDS.notes.tag).toBe("From what you've told me");
    expect(ORIGIN_WORDS.chat.tag).toBe("You said");
    expect(ORIGIN_WORDS.tasks.tag).toBe("On your list");
    for (const each of Object.values(ORIGIN_WORDS)) {
      expect(`${each.tag} ${each.spoken}`).not.toMatch(/notes|chat/iu);
    }
  });
});

describe("the icons ideas ask for", () => {
  it("are sixteen, each with a stand-in that exists today", () => {
    expect(PROPOSED_ICONS).toHaveLength(16);
    expect(new Set(PROPOSED_ICONS.map((p) => p.key)).size).toBe(16);
    for (const p of PROPOSED_ICONS) expect(Object.keys(topicIconParents), p.key).toContain(p.standIn);
    // none of them is one the set already has
    for (const p of PROPOSED_ICONS) expect(Object.keys(topicIconParents), p.key).not.toContain(p.key);
  });
});

describe("a card's lines", () => {
  it("are two and four, until the text is large, then the card grows to hold its words", () => {
    expect(cardLines(1)).toEqual({ title: 2, body: 4 });
    expect(cardLines(1.2)).toEqual({ title: 2, body: 4 });
    expect(cardLines(1.3).body).toBeGreaterThan(4);
    expect(cardLines(3.1).title).toBeGreaterThan(2);
  });
});

describe("the thumb up comes before the thumb down", () => {
  const at = (name: string) => IDEA_ACTS.findIndex((a) => a.name === name);
  const order = (file: string, first: string, second: string) => {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    return [source.indexOf(first), source.indexOf(second)] as const;
  };

  it("in the one list of acts the row and its menu offer", () => {
    expect(at("letsdo")).toBeLessThan(at("like"));
    expect(at("like")).toBeLessThan(at("dismiss"));
    expect(IDEA_ACTS.find((a) => a.name === "like")?.label).toBe("More like this");
    expect(IDEA_ACTS.find((a) => a.name === "dismiss")?.label).toBe("Not interested");
  });

  it("in the sheet's foot, where the two are round buttons", () => {
    const [up, down] = order("./IdeaSheet.tsx", "label={t`More like this`}", "label={t`Not interested`}");
    expect(up).toBeGreaterThan(0);
    expect(down).toBeGreaterThan(up);
  });

  it("in the menu, which is built from the one list", () => {
    const source = readFileSync(new URL("./IdeaMenu.tsx", import.meta.url), "utf8");
    expect(source).toContain("IDEA_ACTS.map");
  });
});

// A tap on a row opens the idea's sheet; Let's do it is the sheet's button (and the menu's first row), never the row's tap. The screens are
// React Native, which these node tests do not render, so the wiring is held to the source: the tap opens the sheet and the sheet's button is what acts.
describe("a tap on a row opens the idea's sheet", () => {
  const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

  it("sends the row's press to the sheet, not to Let's do it", () => {
    const card = source("./IdeaCard.tsx");
    expect(card).toContain("onPress={() => onOpen(idea)}");
    expect(card).not.toContain('onAct(idea, "letsdo")');
    expect(source("./IdeasScreen.tsx")).toMatch(/onOpen=\{openIdea\}/u);
    expect(source("./IdeasScreen.tsx")).toMatch(/router\.push\(\{ pathname: "\/idea"/u);
  });

  it("has Let's do it, a thumb up and a thumb down in the sheet's foot", () => {
    const sheet = source("./IdeaSheet.tsx");
    expect(sheet).toContain("label={t`More like this`}");
    expect(sheet).toContain("label={t`Not interested`}");
    expect(sheet).toContain('testID="idea-do"');
    expect(sheet).toContain("letsDoIt(shown, source)");
  });

  it("shows no header over a group and no 'You get' line on a row", () => {
    expect(source("./IdeasScreen.tsx")).not.toContain("SectionHeader");
    expect(source("./IdeaCard.tsx")).not.toContain("You get");
  });
});
