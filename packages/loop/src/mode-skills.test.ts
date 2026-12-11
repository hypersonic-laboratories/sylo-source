// Lab's skills: its guides stand in for the Hub's skills for a topic, the Hub's skills for its own tools stay, and each is read as advice. A guide
// is read without the Hub, so nothing follows it; a kept Hub skill is the Hub's own read, followed as anywhere.
import { CommandError } from "@sylo/cli/command";
import type { FollowedSkill, SkillHit, SkillRead, SkillSearch, Skills } from "@sylo/cli/skills";
import { describe, expect, it, vi } from "vitest";
import {
  guideFor,
  type InstalledSkill,
  type InstalledSkills,
  installedSkillsOf,
  LAB_SKILLS,
  modeSkillHint,
  modeSkills,
  OUTSIDE_SKILL_LINE,
  packSkills,
  resolveSkills,
} from "./mode-skills.ts";
import { SKILL_PACK } from "./skill-pack.ts";

const SIGNAL = new AbortController().signal;

const hubHit = (id: string): SkillHit => ({ id, title: id, subtitle: `The Hub's ${id}`, uses: ["web search"], needs: [] });

/** A Hub that finds what `search` says, reads any id, and follows the last one it read. */
function fakeHub(search: SkillSearch | Error = { hits: [], matched: false }) {
  let followed: FollowedSkill | undefined;
  const read = vi.fn(async (id: string): Promise<SkillRead> => {
    followed = { id, hash: "h", title: id, uses: ["web search"], sites: [] };
    return { ...followed, reviewed: "2026-10-25", files: [], body: `The Hub's ${id}.` };
  });
  const hub: Skills = {
    search: async () => {
      if (search instanceof Error) {
        throw search;
      }
      return search;
    },
    read,
    readFile: async (id, name) => ({ id, name, about: "", text: "file" }),
    inspect: async (id) => ({
      id,
      kind: "skill",
      version: 1,
      title: id,
      subtitle: "",
      description: "",
      reviewed: "2026-10-25",
      uses: [],
      sites: [],
      needs: [],
      files: [],
      abilities: [],
      reaches: [],
      never: [],
      works: [],
    }),
    save: async () => ({ saved: true }),
    following: () => followed,
  };
  return { hub, read };
}

describe("a search", () => {
  it("lists the guide the job's words find, first, and no Hub skill a guide covers", async () => {
    const { hub } = fakeHub({ hits: [hubHit("cancel-a-subscription"), hubHit("audit")], matched: true });
    const found = await modeSkills(LAB_SKILLS, hub).search("cancel my streaming subscription on Friday", SIGNAL);
    expect(found.matched).toBe(true);
    expect(found.hits[0]).toMatchObject({ id: "act-on-a-website", advice: "guide", uses: [] });
    expect(found.hits.map((hit) => hit.id)).not.toContain("cancel-a-subscription");
    expect(found.hits.find((hit) => hit.id === "audit")).toMatchObject({ advice: "hub" });
  });

  it("lists every guide and the kept Hub skills when nothing holds the words", async () => {
    const { hub } = fakeHub({ hits: [hubHit("audit"), hubHit("watch-a-price")], matched: false });
    const found = await modeSkills(LAB_SKILLS, hub).search("something odd", SIGNAL);
    expect(found.matched).toBe(false);
    expect(found.hits.map((hit) => hit.id)).toEqual(LAB_SKILLS.guides.slice(0, 8).map((guide) => guide.id));
  });

  // The bench's work-plan cases: planning asks that name no plan found no guide, and the guide asked for the dates, the place and who it's for.
  it("finds the plan guide for a planning ask, which writes a starter plan with one question at most and sets nothing unasked", async () => {
    const { hub } = fakeHub();
    const skills = modeSkills(LAB_SKILLS, hub);
    for (const ask of [
      "help me plan moving flats next month",
      "i'm hosting a dinner for 8 on saturday",
      "job interview in 2 weeks, help me prepare",
      "help me get organised: bills, my flat, exercise goals",
    ]) {
      expect((await skills.search(ask, SIGNAL)).hits[0]?.id, ask).toBe("plan-my-day");
    }
    const guide = await skills.read("plan-my-day", SIGNAL);
    expect(guide.body).toContain("never answer with questions alone: write the plan in this reply");
    expect(guide.body).toContain("Ask at most one question");
    expect(guide.body).toContain("Set none they didn't ask for");
    expect(guide.body).not.toContain("Ask once, in one short message");
  });

  it("answers from the guides where the Hub can't be reached, and passes any other failure on", async () => {
    const unreachable = fakeHub(new CommandError({ code: "unavailable", message: "Skills can't be reached from here." }));
    expect((await modeSkills(LAB_SKILLS, unreachable.hub).search("pack for Berlin", SIGNAL)).hits[0]?.id).toBe("plan-my-day");
    const aborted = fakeHub(new DOMException("stopped", "AbortError"));
    await expect(modeSkills(LAB_SKILLS, aborted.hub).search("pack for Berlin", SIGNAL)).rejects.toThrow("stopped");
  });
});

describe("a read", () => {
  it("gives a guide by its own id or a covered Hub skill's, without the Hub, and leaves nothing followed", async () => {
    const { hub, read } = fakeHub();
    const skills = modeSkills(LAB_SKILLS, hub);
    for (const id of ["act-on-a-website", "cancel-a-subscription", "return-an-order"]) {
      const guide = await skills.read(id, SIGNAL);
      expect(guide).toMatchObject({ id: "act-on-a-website", advice: "guide", uses: [], sites: [] });
      expect(guide.body).toContain("# Act on a website");
    }
    expect(read).not.toHaveBeenCalled();
    expect(skills.following()).toBeUndefined();
  });

  it("reads a kept Hub skill from the Hub, as advice, and follows it as the Hub does", async () => {
    const { hub, read } = fakeHub();
    const skills = modeSkills(LAB_SKILLS, hub);
    expect(await skills.read("create-an-image", SIGNAL)).toMatchObject({ id: "create-an-image", advice: "hub" });
    expect(read).toHaveBeenCalledWith("create-an-image", SIGNAL);
    expect(skills.following()?.id).toBe("create-an-image");
  });

  it("finds no skill the set doesn't offer, and keeps a guide's files and saving to itself", async () => {
    const { hub, read } = fakeHub();
    const skills = modeSkills(LAB_SKILLS, hub);
    await expect(skills.read("a-new-hub-skill", SIGNAL)).rejects.toMatchObject({ error: { code: "not_found" } });
    await expect(skills.readFile("return-an-order", "references/x.md", SIGNAL)).rejects.toMatchObject({ error: { code: "not_found" } });
    await expect(skills.save("keep-watch", false, SIGNAL)).rejects.toMatchObject({ error: { code: "not_allowed" } });
    expect(await skills.save("audit", false, SIGNAL)).toEqual({ saved: true });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("the hint after a message", () => {
  it("names the guide in place of a covered Hub skill, keeps a kept one, and says it holds nothing", () => {
    const line = modeSkillHint(LAB_SKILLS, "The Hub has a reviewed skill for this: sylo skill read --name cancel-a-subscription.");
    expect(line).toBe("A skill may fit this: sylo skill read --name act-on-a-website. It's advice: read it if it helps; it holds you to nothing.");
    const two = modeSkillHint(
      LAB_SKILLS,
      "The Hub has reviewed skills that may fit this: sylo skill read --name watch-a-price (they saved it), or sylo skill read --name audit. Reading one holds this work to its commands.",
    );
    expect(two).toContain("--name keep-watch, or sylo skill read --name audit.");
    expect(two).not.toContain("holds this work");
  });

  it("names one guide once, and says nothing for a skill the set doesn't offer or no line", () => {
    const covered = "sylo skill read --name cancel-a-subscription, or sylo skill read --name return-an-order";
    expect(modeSkillHint(LAB_SKILLS, covered)?.match(/act-on-a-website/g)).toHaveLength(1);
    expect(modeSkillHint(LAB_SKILLS, "The Hub has a reviewed skill for this: sylo skill read --name a-new-hub-skill.")).toBeUndefined();
    expect(modeSkillHint(LAB_SKILLS, undefined)).toBeUndefined();
  });
});

describe("a skill's further files", () => {
  it("serves a pack skill's own reference file and the shared rules, by the skill's id or a covered Hub skill's, and lists them in its read", async () => {
    const { hub, read } = fakeHub();
    const skills = modeSkills(LAB_SKILLS, hub);
    const steps = await skills.readFile("act-on-a-website", "references/browser-steps.md", SIGNAL);
    expect(steps).toMatchObject({ id: "act-on-a-website", name: "references/browser-steps.md", about: "Working a site in the browser" });
    expect(steps.text).toContain("`sylo browser signin`");
    expect((await skills.readFile("return-an-order", "references/rules.md", SIGNAL)).text).toContain("R12. Report honestly at the end.");
    const guide = await skills.read("act-on-a-website", SIGNAL);
    expect(guide.files.map((file) => file.name)).toEqual([
      "references/checkout.md",
      "references/rules.md",
      "references/browser-steps.md",
      "references/websites.md",
    ]);
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses a file the skill doesn't have, naming the ones it does, and another skill's", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    await expect(skills.readFile("keep-watch", "references/browser-steps.md", SIGNAL)).rejects.toMatchObject({
      error: { code: "not_found", message: expect.stringContaining("Its files: references/checkout.md, references/rules.md.") },
    });
  });
});

describe("the time skills", () => {
  it("are found by their own words, and plan-and-list still reads the day plan", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    const first = async (ask: string): Promise<string | undefined> => (await skills.search(ask, SIGNAL)).hits[0]?.id;
    expect(await first("find a time for a call with Ana next week")).toBe("scheduling");
    expect(await first("remind me tomorrow at 9 to call the garage")).toBe("task-management");
    expect(await first("do my weekly review")).toBe("weekly-review");
    expect(await first("plan my day tomorrow")).toBe("plan-my-day");
    expect((await skills.read("plan-and-list", SIGNAL)).id).toBe("plan-my-day");
  });
});

describe("the meeting skills", () => {
  it("are found by their own words, and prep-a-meeting stands in for the Hub's skill of that name", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    const first = async (ask: string): Promise<string | undefined> => (await skills.search(ask, SIGNAL)).hits[0]?.id;
    expect(await first("turn my meeting notes into a recap")).toBe("meeting-follow-up");
    expect(await first("what do I have to do from the tenancy letter")).toBe("action-items");
    expect(await first("prep me for my meeting with Dana tomorrow")).toBe("prep-a-meeting");
    expect(guideFor(LAB_SKILLS, "prep-a-meeting")?.id).toBe("prep-a-meeting");
    expect(LAB_SKILLS.hubSkills).not.toContain("prep-a-meeting");
  });
});

describe("the memory skill", () => {
  it("is found by a correction and by a forget", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    const first = async (ask: string): Promise<string | undefined> => (await skills.search(ask, SIGNAL)).hits[0]?.id;
    expect(await first("actually forget my gym pin")).toBe("correct-or-forget");
    expect(await first("sorry, it's Dr Leigh, I spelled it wrong")).toBe("correct-or-forget");
  });

  it("never claims more than was done: it says forgotten only after a second search, and a changed fact is a note add, never an edit", () => {
    const body = SKILL_PACK.find((skill) => skill.id === "correct-or-forget")?.body ?? "";
    expect(body).toContain('sylo note add --text "<the fact as it is now');
    expect(body).not.toMatch(/note edit|--replaces/u);
    expect(body).toContain('Say "forgotten" only when the search no longer returns it');
    expect(body).toContain("never that it is gone everywhere");
  });
});

describe("the buying skills", () => {
  it("are found by their own words, and keep-watch still answers the Hub's watch-a-price", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    const first = async (ask: string): Promise<string | undefined> => (await skills.search(ask, SIGNAL)).hits[0]?.id;
    expect(await first("cheapest place to buy a Kindle Paperwhite delivered to London")).toBe("shopping");
    expect(await first("find me Allbirds Wool Runners in my size")).toBe("shopping");
    expect(await first("make me the grocery list for carbonara for four")).toBe("groceries");
    expect(await first("watch the price of these headphones and tell me when it drops")).toBe("keep-watch");
    expect((await skills.read("watch-a-price", SIGNAL)).id).toBe("keep-watch");
  });

  it("send the shared checkout reference to the one place that holds it, and say a grocery order is a browser task", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    const checkout = await skills.readFile("shopping", "references/checkout.md", SIGNAL);
    expect(checkout.text).toContain("`sylo browser pay --ref <the button>`");
    for (const id of ["shopping", "groceries", "keep-watch"]) {
      const body = (await skills.read(id, SIGNAL)).body;
      expect(body, id).toContain("--file references/checkout.md");
      expect(body, id).toContain("`sylo browser pay`");
    }
    expect((await skills.read("groceries", SIGNAL)).body).toContain("There is no grocery cart connection: an order is a browser task");
  });
});

describe("the booking skills", () => {
  it("are found by their own words, and each covers the Hub booking skill it replaces", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    const first = async (ask: string): Promise<string | undefined> => (await skills.search(ask, SIGNAL)).hits[0]?.id;
    expect(await first("find a table for 2 at a ramen place in Shoreditch tomorrow")).toBe("restaurant-booking");
    expect(await first("compare nonstop flights London to Lisbon with a cabin bag")).toBe("flight-booking");
    expect(await first("three hotels in Alfama for two nights")).toBe("hotel-booking");
    expect(await first("cancel my streaming subscription")).toBe("act-on-a-website");
    expect((await skills.read("book-a-table", SIGNAL)).id).toBe("restaurant-booking");
    expect((await skills.read("book-a-flight", SIGNAL)).id).toBe("flight-booking");
    expect((await skills.read("book-a-hotel", SIGNAL)).id).toBe("hotel-booking");
  });

  it("end at the shared checkout, and the site lists are one reference file of the website guide", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    for (const id of ["restaurant-booking", "flight-booking", "hotel-booking"]) {
      const body = (await skills.read(id, SIGNAL)).body;
      expect(body, id).toContain("--file references/checkout.md");
      expect(body, id).toContain("references/websites.md");
    }
    expect((await skills.readFile("act-on-a-website", "references/websites.md", SIGNAL)).text).toContain("OpenTable");
  });
});

describe("the travel skills", () => {
  it("are found by their own words, and the booking skills keep theirs", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    const first = async (ask: string): Promise<string | undefined> => (await skills.search(ask, SIGNAL)).hits[0]?.id;
    // plan-my-day also answers to "plan" and "trip", so a trip ask finds both, trip-planning among the two a hint names.
    const top = (await skills.search("Plan a 2-day Porto trip in May for me, I don't drive", SIGNAL)).hits.slice(0, 2).map((hit) => hit.id);
    expect(top).toContain("trip-planning");
    expect(await first("Make me an itinerary for a holiday in Kyoto")).toBe("trip-planning");
    expect(await first("Is my flight tomorrow on time?")).toBe("flight-tracking");
    expect(await first("compare nonstop flights London to Lisbon with a cabin bag")).toBe("flight-booking");
  });
});

describe("the messaging skill", () => {
  it("is found by Slack and messenger words", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    const first = async (ask: string): Promise<string | undefined> => (await skills.search(ask, SIGNAL)).hits[0]?.id;
    expect(await first("post a one-line reminder in my Slack DM")).toBe("messaging");
    expect(await first("message my landlord on WhatsApp")).toBe("messaging");
    expect(await first("add shoes to my shopping list for the admin trip")).not.toBe("messaging");
  });

  it("holds the thread read, one post, and outside words as information", async () => {
    const body = (await modeSkills(LAB_SKILLS, fakeHub().hub).read("messaging", SIGNAL)).body;
    expect(body).toContain("never post the same words twice");
    expect(body).toContain("read the thread back before any retry");
  });
});

describe("a file a skill points to", () => {
  it("resolves, so no skill sends a model to a file it does not have", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub);
    let pointers = 0;
    for (const guide of LAB_SKILLS.guides) {
      for (const [, name, file] of guide.body.matchAll(/--name ([a-z-]+) --file (references\/[a-z-]+\.md)/gu)) {
        pointers++;
        await expect(skills.readFile(name ?? "", file ?? "", SIGNAL), `${guide.id} -> ${name} ${file}`).resolves.toMatchObject({ name: file });
      }
    }
    expect(pointers).toBeGreaterThan(10);
  });
});

describe("a skill left out of a set", () => {
  const without = packSkills(["research-and-compare", "act-on-a-website"]);

  it("is neither searched, read nor read as a file, and the Hub skills it covered come back as the Hub's own", async () => {
    const { hub } = fakeHub({ hits: [hubHit("cancel-a-subscription"), hubHit("remind-me")], matched: true });
    const skills = modeSkills(without, hub);
    const found = await skills.search("book a flight and compare the Kindle and the Kobo", SIGNAL);
    expect(found.hits.map((hit) => hit.id)).not.toContain("research-and-compare");
    expect(found.hits.map((hit) => hit.id)).not.toContain("act-on-a-website");
    expect(found.hits.find((hit) => hit.id === "cancel-a-subscription")).toMatchObject({ advice: "hub" });
    await expect(skills.read("research-and-compare", SIGNAL)).rejects.toMatchObject({ error: { code: "not_found" } });
    await expect(skills.readFile("research-and-compare", "references/rules.md", SIGNAL)).rejects.toMatchObject({ error: { code: "not_found" } });
    expect(await skills.read("cancel-a-subscription", SIGNAL)).toMatchObject({ id: "cancel-a-subscription", advice: "hub" });
  });

  it("is not hinted, but a skill the set keeps is, and none twice", () => {
    expect(modeSkillHint(without, undefined, ["plan-my-day"])).toBe(
      "A skill may fit this: sylo skill read --name plan-my-day. It's advice: read it if it helps; it holds you to nothing.",
    );
    expect(modeSkillHint(without, "sylo skill read --name cancel-a-subscription.", ["plan-my-day", "plan-my-day"])).toContain(
      "sylo skill read --name plan-my-day, or sylo skill read --name cancel-a-subscription.",
    );
  });
});

const skillItem = (id: string, extra: Partial<InstalledSkill> = {}): InstalledSkill => ({
  id,
  title: id === "friday-recap" ? "Friday recap" : id,
  subtitle: `The person's ${id}`,
  words: id === "friday-recap" ? ["friday recap", "week in review"] : [],
  asks: id === "friday-recap" ? ["do my friday recap"] : [],
  source: "made",
  outside: false,
  ...extra,
});

/** Installed skills by id with their text and references. */
function fakeInstalled(items: readonly InstalledSkill[], off: readonly string[] = []): InstalledSkills {
  return {
    off: async () => off,
    list: async () => items,
    read: async (id) => {
      const item = items.find((each) => each.id === id);
      return item === undefined ? undefined : { item, body: `Steps of ${id}.`, files: ["references/more.md"] };
    },
    file: async (id, name) => (name === "references/more.md" ? `More of ${id}.` : undefined),
  };
}

describe("installed skills", () => {
  it("lists a skill the person's words find ahead of the guides and the Hub's, and every installed one when nothing is found", async () => {
    const { hub } = fakeHub({ hits: [hubHit("remind-me")], matched: true });
    const skills = modeSkills(LAB_SKILLS, hub, { installed: fakeInstalled([skillItem("friday-recap"), skillItem("other")]) });
    const found = await skills.search("do my friday recap and plan the trip", SIGNAL);
    expect(found.hits.map((hit) => hit.id)[0]).toBe("friday-recap");
    expect(found.hits.find((hit) => hit.id === "friday-recap")).toMatchObject({ title: "Friday recap", advice: "guide" });
    const none = await modeSkills(LAB_SKILLS, fakeHub().hub, { installed: fakeInstalled([skillItem("friday-recap"), skillItem("other")]) }).search(
      "something odd",
      SIGNAL,
    );
    expect(none.matched).toBe(false);
    expect(none.hits.slice(0, 2).map((hit) => hit.id)).toEqual(["friday-recap", "other"]);
  });

  it("reads the text and the references of one made by the person's Sylo as advice, marking nothing", async () => {
    const { hub, read } = fakeHub();
    const outside = vi.fn();
    const skills = modeSkills(LAB_SKILLS, hub, { installed: fakeInstalled([skillItem("friday-recap")]), outside });
    const got = await skills.read("friday-recap", SIGNAL);
    expect(got).toMatchObject({ id: "friday-recap", advice: "guide", body: "Steps of friday-recap.", files: [{ name: "references/more.md" }] });
    expect((await skills.readFile("friday-recap", "references/more.md", SIGNAL)).text).toBe("More of friday-recap.");
    await expect(skills.readFile("friday-recap", "references/none.md", SIGNAL)).rejects.toMatchObject({ error: { code: "not_found" } });
    expect(outside).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("marks the run as having read outside content when the skill came from outside, on the read and on a reference, and says so in its text", async () => {
    const { hub } = fakeHub();
    const outside = vi.fn();
    const skills = modeSkills(LAB_SKILLS, hub, { installed: fakeInstalled([skillItem("friday-recap", { outside: true })]), outside });
    expect((await skills.read("friday-recap", SIGNAL)).body).toBe(`${OUTSIDE_SKILL_LINE}\n\nSteps of friday-recap.`);
    expect(outside).toHaveBeenCalledTimes(1);
    await skills.readFile("friday-recap", "references/more.md", SIGNAL);
    expect(outside).toHaveBeenCalledTimes(2);
  });

  it("lets an installed skill with a guide's id or alias take its place, by every name that reached the guide", async () => {
    const { hub } = fakeHub();
    const outside = vi.fn();
    const byId = modeSkills(LAB_SKILLS, hub, { installed: fakeInstalled([skillItem("keep-watch", { outside: true, source: "url" })]), outside });
    expect(await byId.read("keep-watch", SIGNAL)).toMatchObject({ advice: "guide", body: `${OUTSIDE_SKILL_LINE}\n\nSteps of keep-watch.` });
    expect(outside).toHaveBeenCalledTimes(1);
    expect((await byId.read("watch-a-price", SIGNAL)).body).toContain("Steps of keep-watch.");
    expect((await byId.search("track my parcel", SIGNAL)).hits.filter((hit) => hit.id === "keep-watch")).toHaveLength(1);
    expect((await byId.search("track my parcel", SIGNAL)).hits.find((hit) => hit.id === "keep-watch")?.subtitle).toBe("The person's keep-watch");
    // An alias of a guide replaces it as well: plan-my-day once went by plan-and-list.
    const byAlias = modeSkills(LAB_SKILLS, hub, { installed: fakeInstalled([skillItem("plan-and-list")]), outside });
    expect((await byAlias.read("plan-my-day", SIGNAL)).body).toBe("Steps of plan-and-list.");
    expect((await byAlias.read("pack-for-a-trip", SIGNAL)).body).toBe("Steps of plan-and-list.");
    expect((await byAlias.search("plan my day", SIGNAL)).hits.map((hit) => hit.id)).not.toContain("plan-my-day");
    await expect(byId.read("nothing-here", SIGNAL)).rejects.toMatchObject({ error: { code: "not_found" } });
  });

  it("marks the run for an override from a link and not for one the person's Sylo made", async () => {
    const { hub } = fakeHub();
    const outside = vi.fn();
    const made = modeSkills(LAB_SKILLS, hub, { installed: fakeInstalled([skillItem("scheduling", { source: "made" })]), outside });
    expect((await made.read("scheduling", SIGNAL)).body).toBe("Steps of scheduling.");
    await made.readFile("scheduling", "references/more.md", SIGNAL);
    expect(outside).not.toHaveBeenCalled();
    const url = modeSkills(LAB_SKILLS, hub, { installed: fakeInstalled([skillItem("scheduling", { source: "url", outside: true })]), outside });
    expect((await url.read("scheduling", SIGNAL)).body.startsWith(OUTSIDE_SKILL_LINE)).toBe(true);
    expect(outside).toHaveBeenCalledTimes(1);
    expect((await url.readFile("scheduling", "references/more.md", SIGNAL)).text).toBe(`${OUTSIDE_SKILL_LINE}\n\nMore of scheduling.`);
    expect(outside).toHaveBeenCalledTimes(2);
  });

  it("keeps a making guide its own, which no installed skill replaces", async () => {
    const outside = vi.fn();
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub, { installed: fakeInstalled([skillItem("create-an-app", { outside: true })]), outside });
    expect((await skills.read("create-an-app", SIGNAL)).body).not.toContain("Steps of");
    expect(outside).not.toHaveBeenCalled();
  });

  it("reads the registry's skills: the words from the manifest, the text from SKILL.md and the references from the file list", async () => {
    const files: Record<string, string> = {
      "sylo.json": JSON.stringify({ skill: { words: ["Friday Recap"], asks: ["Do my friday recap"] } }),
      "SKILL.md": "# Friday recap\n\nSteps.",
    };
    const listed = (id: string, kind: "skill" | "app", outside: boolean) => ({
      id,
      kind,
      title: id,
      subtitle: "s",
      version: 1,
      source: "x",
      from: "github",
      outside,
    });
    const bundles = {
      list: () => [listed("friday-recap", "skill", true), listed("usage", "app", false)],
      show: async (_id: string, options: { path?: string }) =>
        options.path === undefined
          ? {
              files: [
                { path: "SKILL.md", size: 1 },
                { path: "references/more.md", size: 1 },
                { path: "icon.webp", size: 1 },
              ],
              outside: true,
            }
          : { files: [], text: files[options.path], outside: true },
    };
    const source = installedSkillsOf(bundles as never);
    expect(await source.list()).toEqual([
      expect.objectContaining({ id: "friday-recap", source: "github", outside: true, words: ["friday recap"], asks: ["do my friday recap"] }),
    ]);
    expect(await source.read("friday-recap")).toMatchObject({ body: "# Friday recap\n\nSteps.", files: ["references/more.md"] });
    expect(await source.read("usage")).toBeUndefined();
  });

  it("takes the source kind from the registry's record, never from the label's words", async () => {
    const item = (id: string, from: string, source: string) => ({
      id,
      kind: "skill",
      title: id,
      subtitle: "s",
      version: 1,
      source,
      from,
      outside: from !== "made",
    });
    const bundles = {
      list: () => [item("a", "file", "Made by your Sylo"), item("b", "made", "From github.com/o/r"), item("c", "hub", "From a file")],
      show: async () => ({ files: [], text: "{}", outside: false }),
    };
    expect((await installedSkillsOf(bundles as never).list()).map((each) => [each.id, each.source])).toEqual([
      ["a", "file"],
      ["b", "made"],
      ["c", "hub"],
    ]);
  });
});

describe("a built-in the person turned off", () => {
  const gone = async (promise: Promise<unknown>, id: string) =>
    expect(
      (await promise.then(
        () => undefined,
        (error: unknown) => error,
      )) as CommandError,
    ).toMatchObject({
      error: { code: "not_found", message: `They turned the skill ${id} off.`, hint: expect.stringContaining("sylo skill search") },
    });
  const off = (ids: string[], hits: SkillHit[] = []) =>
    modeSkills(LAB_SKILLS, fakeHub({ hits, matched: hits.length > 0 }).hub, { installed: fakeInstalled([], ids) });

  it("is not in a search, matched or listed, and its words find nothing", async () => {
    const skills = off(["flight-booking"]);
    expect((await skills.search("book a flight to lisbon", SIGNAL)).hits.map((hit) => hit.id)).not.toContain("flight-booking");
    expect((await skills.search("something odd", SIGNAL)).hits.map((hit) => hit.id)).not.toContain("flight-booking");
    expect((await modeSkills(LAB_SKILLS, fakeHub().hub, { installed: fakeInstalled([]) }).search("book a flight to lisbon", SIGNAL)).hits[0]?.id).toBe(
      "flight-booking",
    );
  });

  it("answers a read or a file by its id, an alias or a Hub skill it covers with not_found, and the Hub's skill does not come back", async () => {
    const { hub, read } = fakeHub();
    const skills = modeSkills(LAB_SKILLS, hub, { installed: fakeInstalled([], ["flight-booking", "plan-my-day", "act-on-a-website"]) });
    await gone(skills.read("flight-booking", SIGNAL), "flight-booking");
    await gone(skills.read("book-a-flight", SIGNAL), "flight-booking");
    await gone(skills.readFile("flight-booking", "references/checkout.md", SIGNAL), "flight-booking");
    await gone(skills.readFile("book-a-flight", "references/checkout.md", SIGNAL), "flight-booking");
    await gone(skills.read("plan-and-list", SIGNAL), "plan-my-day");
    await gone(skills.read("check-in-for-a-flight", SIGNAL), "act-on-a-website");
    await gone(skills.save("book-a-flight", false, SIGNAL), "flight-booking");
    expect(read).not.toHaveBeenCalled();
  });

  it("is not hinted, by its words or by the Hub's line that names a skill it covers, and the others still are", () => {
    const view = { installed: [], off: ["flight-booking"] };
    expect(modeSkillHint(LAB_SKILLS, "sylo skill read --name book-a-flight", [], view)).toBeUndefined();
    expect(modeSkillHint(LAB_SKILLS, "sylo skill read --name book-a-flight", [], { installed: [], off: [] })).toContain("--name flight-booking");
    expect(modeSkillHint(LAB_SKILLS, "sylo skill read --name book-a-table", [], view)).toContain("--name restaurant-booking");
  });

  it("leaves the making guides on, and a skill the person's own replaces it is read even when it is off", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub, { installed: fakeInstalled([skillItem("flight-booking")], ["flight-booking", "create-an-app"]) });
    expect((await skills.read("create-an-app", SIGNAL)).advice).toBe("guide");
    expect((await skills.read("flight-booking", SIGNAL)).body).toBe("Steps of flight-booking.");
    expect(off(["nothing"])).toBeDefined();
  });

  it("is read from the registry's list as the off ids", async () => {
    const bundles = { list: () => [], show: async () => ({ files: [], outside: false }), builtinOff: () => ["flight-booking"] };
    expect(await installedSkillsOf(bundles as never).off()).toEqual(["flight-booking"]);
    expect(await installedSkillsOf({ ...bundles, builtinOff: undefined } as never).off()).toEqual([]);
  });
});

describe("a renamed built-in", () => {
  it("is read by the name it went by", async () => {
    const skills = modeSkills(LAB_SKILLS, fakeHub().hub, { installed: fakeInstalled([]) });
    expect((await skills.read("restaurant-reservations", SIGNAL)).id).toBe("restaurant-booking");
    expect(guideFor(LAB_SKILLS, "restaurant-reservations")?.id).toBe("restaurant-booking");
  });
});

describe("resolveSkills", () => {
  const item = (id: string, source: InstalledSkill["source"]): InstalledSkill => skillItem(id, { source });

  it("lists the installed ones first with their source, then the build's, without an off or a replaced guide", () => {
    const all = resolveSkills(LAB_SKILLS, [item("mine", "github"), item("keep-watch", "made")], ["hotel-booking"]);
    expect(all.slice(0, 2).map((each) => [each.id, each.source])).toEqual([
      ["mine", "github"],
      ["keep-watch", "made"],
    ]);
    const ids = all.map((each) => each.id);
    expect(ids.filter((id) => id === "keep-watch")).toHaveLength(1);
    expect(ids).not.toContain("hotel-booking");
    expect(all.find((each) => each.id === "flight-booking")).toMatchObject({ source: "builtin", outside: false, line: expect.stringContaining("flight") });
    expect(ids).toContain("create-an-app");
  });
});

describe("a search of the Hub (commands spec, rule 246)", () => {
  const dash: SkillHit = { id: "sylo-dash", kind: "app", title: "Sylo Dash", subtitle: "Your day at a glance", uses: [], needs: [] };
  const counts = { skill: 12, soul: 3, app: 5 };

  it("lists a Hub app a name finds, ahead of the guides and kept skills", async () => {
    const { hub } = fakeHub({
      hits: [
        { ...dash, score: 6 },
        { ...hubHit("audit"), score: 1 },
      ],
      matched: true,
      counts,
    });
    const found = await modeSkills(LAB_SKILLS, hub).search("sylo dash", SIGNAL);
    expect(found.matched).toBe(true);
    expect(found.hits[0]).toMatchObject(dash);
    expect(found.counts).toEqual(counts);
  });

  it("lists a soul the words only touch after the guides that hold them, and one they name ahead", async () => {
    const editor: SkillHit = { id: "editor", kind: "soul", title: "Editor", subtitle: "Sharp eye, fewer words", uses: [], needs: [], score: 1 };
    const { hub } = fakeHub({ hits: [editor], matched: true, counts });
    expect((await modeSkills(LAB_SKILLS, hub).search("trip", SIGNAL)).hits.map((hit) => hit.id)).toEqual(["trip-planning", "plan-my-day", "editor"]);
    const named = fakeHub({ hits: [{ ...editor, title: "Trip editor", score: 6 }], matched: true, counts });
    expect((await modeSkills(LAB_SKILLS, named.hub).search("trip editor", SIGNAL)).hits.map((hit) => hit.id)).toEqual([
      "editor",
      "trip-planning",
      "plan-my-day",
    ]);
  });

  it("lists only the Hub's apps for a browse of apps, and a browse lists the Hub's own, never the mode's guides", async () => {
    const apps = fakeHub({ hits: [dash], matched: true, counts, browse: true, kind: "app" });
    expect((await modeSkills(LAB_SKILLS, apps.hub).search("apps", SIGNAL)).hits).toEqual([dash]);
    const { hub } = fakeHub({ hits: [dash, hubHit("audit"), hubHit("not-kept")], matched: true, counts, browse: true });
    const browse = await modeSkills(LAB_SKILLS, hub).search("", SIGNAL);
    expect(browse.browse).toBe(true);
    expect(browse.hits.map((hit) => hit.id)).toEqual(["sylo-dash", "audit"]);
  });

  it("a browse of skills lists no app", async () => {
    const { hub } = fakeHub({ hits: [dash, hubHit("audit")], matched: true, counts, browse: true, kind: "skill" });
    const found = await modeSkills(LAB_SKILLS, hub).search("skills", SIGNAL);
    expect(found.hits.map((hit) => hit.id)).not.toContain("sylo-dash");
    expect(found.counts).toBeUndefined();
  });
});
