// What a run that hasn't ended carries beside its title, as the stores keep it and read it back (client protocol, rules 277 to 281 and 297).
import { UNREADABLE_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import { detailColumn, detailMembers, readDetail, readDetailColumn } from "./run-detail.ts";

const STEPS = [{ stepId: "s1", state: "running", label: "Bringing them in", at: 1000 }] as const;

describe("a run's detail", () => {
  it("keeps where a run came from and reads a source it can't read as the conversation's by your Sylo, never the person's, so one bad member never blanks a run (client protocol, rule 1029)", () => {
    const source = { app: "remote", by: "app", computer: "c-mac", session: "s-12" } as const;
    const detail = { brief: "Fix the build", source } as const;
    expect(readDetail(detailMembers(detail))).toEqual(detail);
    expect(readDetailColumn(detailColumn(detail))).toEqual(detail);
    // A member a newer version wrote, a source that breaks a rule, and something that is no source at all.
    for (const stored of [
      { app: "chat", by: "person", future: 1 },
      { app: "chat", by: "app" },
      { app: "a-notes", by: "app", computer: "c-mac" },
      "remote",
      7,
      null,
      [],
    ]) {
      expect(readDetail({ brief: "Fix the build", source: stored })).toEqual({ brief: "Fix the build", source: UNREADABLE_SOURCE });
    }
    // A run kept before sources has none, which a reader takes for the person's.
    expect(readDetail({ brief: "Fix the build" })).toEqual({ brief: "Fix the build" });
  });

  it("keeps that a run's start was clean, and reads anything but a plain yes as not known", () => {
    expect(readDetail(detailMembers({ brief: "Fix the build", cleanStart: true }))).toEqual({ brief: "Fix the build", cleanStart: true });
    for (const stored of ["true", 1, false, null, {}]) {
      expect(readDetail({ brief: "Fix the build", cleanStart: stored })).toEqual({ brief: "Fix the build" });
    }
  });

  it("is read back as it was written, in a sealed record and in the plain store's column, including the kind of a run the host moves", () => {
    const detail = { progress: 40, brief: "Bring in the memories", steps: STEPS, external: "import" } as const;
    expect(readDetail(detailMembers(detail))).toEqual(detail);
    expect(readDetailColumn(detailColumn(detail))).toEqual(detail);
  });

  it("keeps a done task's account with its line, and reads one that is not well formed as absent, so a damaged record still opens (rule 874)", () => {
    const detail = { summary: "The 07:10 is direct.", debrief: "The 09:45 stops in Madrid, and the fare holds until Friday." } as const;
    expect(readDetail(detailMembers(detail))).toEqual(detail);
    expect(readDetailColumn(detailColumn(detail))).toEqual(detail);
    for (const bad of ["two\nlines", "x".repeat(401), "", " padded ", 7, null]) {
      expect(readDetail({ summary: "The 07:10 is direct.", debrief: bad }), JSON.stringify(bad)).toEqual({ summary: "The 07:10 is direct." });
    }
  });

  it("keeps the whole words of a step of words that reached the run, and none on any other step (client protocol, rules 790 and 849)", () => {
    const steps = [
      { stepId: "m1", state: "done", label: "Window seat…", at: 1000, kind: "told", words: "Window seat if there is one" },
      { stepId: "s2", state: "done", label: "Searched", at: 2000, kind: "other", words: "Searched the web for flights" },
    ] as const;
    const read = readDetail(detailMembers({ steps }));
    expect(read.steps?.[0]).toMatchObject({ words: "Window seat if there is one" });
    expect(read.steps?.[1]).not.toHaveProperty("words");
  });

  it("keeps what a step was given and what came back, and none on words that reached the run (client protocol, rule 849)", () => {
    const steps = [
      {
        stepId: "s1",
        state: "done",
        label: "I’m searching the web",
        at: 1000,
        kind: "search",
        call: 'sylo web search --query "flights"',
        result: "Kayak: OAK to LIS",
      },
      { stepId: "m2", state: "done", label: "Only weekdays", at: 2000, kind: "steer", call: "Only weekdays", result: "x" },
      { stepId: "s3", state: "done", label: "Clicked “Search”", at: 3000, kind: "other", call: "", result: 7 },
    ] as const;
    const read = readDetail(readDetailColumn(detailColumn({ steps: steps as never })) as never);
    expect(read.steps?.[0]).toMatchObject({ call: 'sylo web search --query "flights"', result: "Kayak: OAK to LIS" });
    expect(read.steps?.[1]).not.toHaveProperty("call");
    expect(read.steps?.[1]).not.toHaveProperty("result");
    expect(read.steps?.[2]).not.toHaveProperty("call");
    expect(read.steps?.[2]).not.toHaveProperty("result");
  });

  it("keeps the whole message a task wrote, paragraphs and all, on a `wrote` step and none of a call (client protocol, rule 849)", () => {
    const report = "Two direct flights.\n\nThe 07:10 is the cheaper.";
    const steps = [{ stepId: "w1", state: "done", label: "Two direct flights.", at: 1000, kind: "wrote", words: report, call: "x", result: "y" }] as const;
    const read = readDetail(readDetailColumn(detailColumn({ steps: steps as never })) as never);
    expect(read.steps?.[0]).toMatchObject({ kind: "wrote", words: report });
    expect(read.steps?.[0]).not.toHaveProperty("call");
    expect(read.steps?.[0]).not.toHaveProperty("result");
  });

  it("keeps the emoji a task was started with and reads one that is not well formed as absent (client protocol, rule 692)", () => {
    const detail = { emoji: "\u{1F50E}", brief: "Find the best flights" } as const;
    expect(readDetail(detailMembers(detail))).toEqual(detail);
    expect(readDetailColumn(detailColumn(detail))).toEqual(detail);
    expect(readDetail({ emoji: "two words" })).toEqual({});
    expect(readDetail({ emoji: 7 })).toEqual({});
  });

  it("keeps that an ended run browsed and the sites it reached, and reads a malformed site or flag as absent", () => {
    const detail = { browsed: true, sites: ["lume.example.com", "menu.example.org"] } as const;
    expect(readDetail(detailMembers(detail))).toEqual(detail);
    expect(readDetailColumn(detailColumn(detail))).toEqual(detail);
    expect(readDetail({ browsed: "yes", sites: ["lume.example.com", 4, "not a host", "https://x.test/"] })).toEqual({ sites: ["lume.example.com"] });
    expect(readDetail({ browsed: false, sites: "lume.example.com" })).toEqual({});
  });

  it("keeps when a task that waited got the browser, and reads a time that is not one as absent", () => {
    const detail = { browsed: true, browserAt: 1_700_000_000_000 } as const;
    expect(readDetail(detailMembers(detail))).toEqual(detail);
    expect(readDetailColumn(detailColumn(detail))).toEqual(detail);
    expect(readDetail({ browserAt: "soon" })).toEqual({});
    expect(readDetail({ browserAt: -5 })).toEqual({});
  });

  it("keeps a helper's summary, Sparks, the helper it works for and its own helpers, and the kind, site and second line of its steps", () => {
    const detail = {
      steps: [
        { stepId: "s1", state: "done", label: "Reading example.com", at: 1000, kind: "read", site: "example.com" },
        { stepId: "s2", state: "done", label: "Looking through your facts", at: 2000, kind: "memory" },
        { stepId: "s3", state: "done", label: "Reading fares", at: 3000 },
        { stepId: "s4", state: "done", label: "Open a page in the browser", at: 4000, kind: "other", detail: "example.com/fares" },
      ],
      summary: "Two direct flights.",
      sparks: 4200,
      parentRunId: "run0",
      helpers: ["run2", "run3"],
    } as const;
    expect(readDetail(detailMembers(detail))).toEqual(detail);
    expect(readDetailColumn(detailColumn(detail))).toEqual(detail);
  });

  it("keeps the steps that are the words which reached a run, steer and told, and reads another kind as absent (client protocol, rule 790)", () => {
    const detail = {
      steps: [
        { stepId: "s1", state: "done", label: "Only after 10am", at: 1000, kind: "steer" },
        { stepId: "s2", state: "done", label: "They want window seats", at: 2000, kind: "told" },
      ],
    } as const;
    expect(readDetail(detailMembers(detail))).toEqual(detail);
    expect(readDetailColumn(detailColumn(detail))).toEqual(detail);
    expect(readDetail({ steps: [{ stepId: "s1", state: "done", label: "Hello", at: 1, kind: "whisper" }] })).toEqual({
      steps: [{ stepId: "s1", state: "done", label: "Hello", at: 1 }],
    });
  });

  it("keeps what an ended task took, six counts, in a sealed record and in the plain column, and reads anything else as absent (client protocol, rule 322)", () => {
    const record = { calls: 52, steps: 65, input: 120_000, cached: 1_900_000, output: 31_000, sparks: 38_000_000 } as const;
    expect(readDetail(detailMembers({ record }))).toEqual({ record });
    expect(readDetailColumn(detailColumn({ record }))).toEqual({ record });
    for (const stored of [
      { ...record, calls: 0 },
      { ...record, output: -1 },
      { ...record, input: 1.5 },
      { ...record, brief: "words" },
      { calls: 3 },
      "52",
      7,
      null,
      [],
    ]) {
      expect(readDetail({ record: stored }), JSON.stringify(stored)).toEqual({});
    }
  });

  it("names each helper once, whatever a stored record holds", () => {
    expect(readDetail({ helpers: ["r1", "r2", "r1", "r2", "r3"] })).toMatchObject({ helpers: ["r1", "r2", "r3"] });
  });

  it("reads a damaged helper member as absent, and holds the latest 50 steps and 8 helpers", () => {
    expect(
      readDetail({
        summary: "",
        sparks: -1,
        parentRunId: 3,
        helpers: "x",
        steps: [{ stepId: "s1", state: "done", label: "a", at: 1, kind: "walk", site: "not a host" }],
      }),
    ).toEqual({
      steps: [{ stepId: "s1", state: "done", label: "a", at: 1 }],
    });
    const many = Array.from({ length: 450 }, (_, index) => ({ stepId: `s${index + 1}`, state: "done", label: "a", at: index }));
    expect(readDetail({ steps: many, helpers: Array.from({ length: 12 }, (_, index) => `r${index}`) })).toMatchObject({
      steps: many.slice(50),
      helpers: Array.from({ length: 8 }, (_, index) => `r${index}`),
    });
  });

  it("keeps the page a page job owns, in a sealed record and in the plain store's column, and reads anything that is not an artifact id as absent (client protocol, rule 172)", () => {
    const detail = { brief: "Write the plan", turn: "t1", page: "PPPPPPPPPPPPPPPPPPPPPP" } as const;
    expect(readDetail(detailMembers(detail))).toEqual(detail);
    expect(readDetailColumn(detailColumn(detail))).toEqual(detail);
    for (const stored of ["", "short", "PPPPPPPPPPPPPPPPPPPPP!", 7, null, []]) {
      expect(readDetail({ brief: "Write the plan", page: stored })).toEqual({ brief: "Write the plan" });
    }
  });

  it("is nothing for a run without any, and reads what isn't well-formed as absent", () => {
    expect(detailColumn({})).toBeNull();
    expect(readDetail({ progress: 140, brief: "", steps: "x", external: "task" })).toEqual({});
    expect(readDetail({ external: "import" })).toEqual({ external: "import" });
    expect(readDetailColumn("not json")).toEqual({});
    expect(readDetailColumn(undefined)).toEqual({});
  });
});

describe("what a task kept for the person at its end", () => {
  const kept = { next: ["Book the 9:40 flight"], notes: ["The fare leaves out a bag"], blockers: ["The site asked for a login"] } as const;

  it("is read back as it was written, in a sealed record and in the plain store's column", () => {
    const detail = { brief: "Find flights", ...kept };
    expect(readDetail(detailMembers(detail))).toEqual(detail);
    expect(readDetailColumn(detailColumn(detail))).toEqual(detail);
    expect(detailMembers({ brief: "Find flights" })).not.toHaveProperty("next");
  });

  it("reads only well-formed lists, through the one function that makes them, so a damaged record still opens", () => {
    expect(readDetail({ next: "Book it", notes: [1, 2], blockers: [] })).toEqual({});
    expect(readDetail({ next: ["  Book \n it ", "book it", "", "x".repeat(301)], notes: ["a", "b", "c", "d", "e", "f"] })).toEqual({
      next: ["Book it"],
      notes: ["a", "b", "c", "d", "e"],
    });
    // what would not validate is not written either
    expect(detailMembers({ next: ["", "ok", "ok"] })).toEqual({ next: ["ok"] });
  });
});
