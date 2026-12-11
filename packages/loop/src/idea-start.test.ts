// The getting-started ideas, written by code.
import { ideaSchema, START_TITLES } from "@sylo/protocol/client/ideas";
import { describe, expect, it } from "vitest";
import { coveredStarts, START_MAX, startCandidates } from "./idea-start.ts";

const ALL = ["start-email-brief", "start-news-brief", "start-deals", "start-import", "start-deep-dive"];

describe("startCandidates", () => {
  it("offers all five to a person with no ideas of their own, two from three, none from six", () => {
    expect(startCandidates(0, new Set())).toHaveLength(START_MAX);
    expect(startCandidates(2, new Set())).toHaveLength(START_MAX);
    expect(startCandidates(3, new Set())).toHaveLength(2);
    expect(startCandidates(5, new Set())).toHaveLength(2);
    expect(startCandidates(6, new Set())).toHaveLength(0);
    expect(startCandidates(0, new Set()).map((each) => each.storyKey)).toEqual(ALL);
  });

  it("never offers one again that was made, and rests on nothing of the person", () => {
    const made = new Set(["start-email-brief", "start-import"]);
    expect(startCandidates(0, made).map((each) => each.storyKey)).toEqual(["start-news-brief", "start-deals", "start-deep-dive"]);
    for (const each of startCandidates(0, new Set())) {
      expect(each.basis).toEqual([{ kind: "start", line: "Getting started" }]);
      // An offer in the first person, as the person's own ideas are (the email one asks to connect first), and never a claim that the Sylo does not know them.
      expect(each.title).toMatch(/^(?:I can |Connect your email and I'll )/u);
      expect(`${each.body} ${each.why}`).not.toMatch(/don['’]t know you/iu);
      expect(each.icon).not.toBe("family");
    }
  });

  it("leaves out the import once one was done or skipped", () => {
    const keys = (said: string[], imported = false) => startCandidates(0, new Set(), said, imported).map((each) => each.storyKey);
    expect(keys([])).toContain("start-import");
    expect(keys([], true)).not.toContain("start-import");
    expect([...coveredStarts(["something unrelated"])]).toEqual([]);
    expect([...coveredStarts(["I keep a price watch on the bike"], true)].sort()).toEqual(["start-deals", "start-import"]);
  });

  it("offers the morning brief of the inbox only to a person whose email is not connected", () => {
    const keys = (mail: boolean) => startCandidates(0, new Set(), [], false, mail).map((each) => each.storyKey);
    expect(keys(false)).toContain("start-email-brief");
    expect(keys(true)).not.toContain("start-email-brief");
    expect([...coveredStarts([], false, true)]).toEqual(["start-email-brief"]);
  });

  it("leaves out a starter whose need the person's own words already name", () => {
    const keys = (said: string[]) => startCandidates(0, new Set(), said).map((each) => each.storyKey);
    expect(keys([])).toEqual(ALL);
    for (const line of [
      "Waiting for it to drop below $400",
      "Set a price alert for the camera",
      "Watching the price of flights to Lisbon",
      "Looking for deals on a camera",
    ]) {
      expect(keys([line]), line).not.toContain("start-deals");
    }
    for (const line of ["Wants a daily news briefing", "Read the morning news digest", "Brief me every morning on the markets"]) {
      expect(keys([line]), line).not.toContain("start-news-brief");
    }
    // Words that only look alike do not count.
    expect(keys(["Put the offer in writing", "Flying out on the 3rd", "It was a good price", "Water the plants every Monday"])).toEqual(ALL);
  });

  it("offers one idea a thing only your Sylo does, each ending in what the person gets", () => {
    for (const each of startCandidates(0, new Set())) {
      expect(each.does).toHaveLength(1);
      expect(each.does[0]?.name, each.storyKey).toMatch(/^(?:A|An|Your) /u);
    }
    expect(startCandidates(0, new Set()).map((each) => each.does[0]?.name)).toEqual([
      "A morning brief",
      "A daily news briefing",
      "An alert for each deal",
      "A page of you, to read and fix",
      "A visual page",
    ]);
  });

  it("makes records the schema keeps", () => {
    for (const each of startCandidates(0, new Set())) {
      const parsed = ideaSchema.safeParse({
        v: 1,
        id: "0".repeat(26),
        section: each.section,
        icon: each.icon,
        title: each.title,
        body: each.body,
        why: each.why,
        does: each.does,
        basis: each.basis,
        topic: each.topic,
        storyKey: each.storyKey,
        round: { id: "r-1", localDate: "2026-10-16" },
        createdAt: "2026-10-16T08:00:00.000Z",
        expiresAt: "2026-10-30T08:00:00.000Z",
        state: "open",
      });
      expect(parsed.success, each.storyKey).toBe(true);
    }
  });

  it("names what a starter does in the person's words, never by where it is kept", () => {
    const names = startCandidates(0, new Set()).flatMap((each) => each.does.map((one) => one.name));
    expect(names).toContain("A page of you, to read and fix");
    for (const name of names) {
      expect(name, name).not.toMatch(/\b(?:notes?|facts?|memory|database|storage)\b/iu);
    }
  });
});

describe("the starters' titles the app matches", () => {
  it("are the protocol's, so the app's tap on the email one and its written requests cannot drift from what is written here", () => {
    expect(startCandidates(0, new Set()).map((each) => each.title)).toEqual(Object.values(START_TITLES));
  });
});
