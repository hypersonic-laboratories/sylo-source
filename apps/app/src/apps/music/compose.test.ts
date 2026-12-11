import { lyricsPlan } from "@sylo/protocol/client/music-plan";
import { describe, expect, it } from "vitest";

import { type Draft, EMPTY_DRAFT, problem, requestOf } from "./compose";

const draft = (over: Partial<Draft>): Draft => ({ ...EMPTY_DRAFT, ...over });

describe("when Make is ready", () => {
  it("needs a style, or lyrics the plan can fit", () => {
    expect(problem(draft({})).ready).toBe(false);
    expect(problem(draft({ style: "upbeat synth-pop about a road trip" })).ready).toBe(true);
    expect(problem(draft({ words: "lyrics", lyrics: "[Verse]\nOne\nTwo\n\n[Chorus]\nThree\nFour" })).ready).toBe(true);
  });

  it("says the plan's own sentence when the lyrics cannot be sung in that length, and does not enable Make", () => {
    const lyrics = "just one line";
    const plan = lyricsPlan(lyrics, 150_000);
    const shown = problem(draft({ words: "lyrics", lyrics, length: 150 }));
    // a one-line lyric is a plan the desk would also refuse: the screen reads the same function
    expect(shown.ready).toBe(plan.ok);
    if (!plan.ok) expect(shown.line).toBe(plan.message);
    const stanzas = Array.from({ length: 11 }, (_, i) => `[Part ${i}]\nline`).join("\n\n");
    const crowded = problem(draft({ words: "lyrics", lyrics: stanzas, length: 30 }));
    expect(crowded.ready).toBe(false);
    expect(crowded.line).toBeTruthy();
  });
});

describe("the request", () => {
  it("is a prompt, with the instrumental switch only here", () => {
    expect(requestOf(draft({ style: " calm piano, rain ", instrumental: true, takes: 1, length: 60 }))).toEqual({
      length: 60,
      takes: 1,
      prompt: "calm piano, rain",
      instrumental: true,
    });
  });

  it("is lyrics with their style, and never both a prompt and lyrics", () => {
    const body = requestOf(draft({ words: "lyrics", lyrics: "[Verse]\na\nb", style: "folk", title: " Road " }));
    expect(body).toEqual({ length: 150, takes: 2, title: "Road", lyrics: "[Verse]\na\nb", style: "folk" });
    expect("prompt" in body).toBe(false);
  });
});
