// The dev states of the Journal's calm lines: each spoils the sample the way its name says, and a name that means nothing leaves it alone.
import { describe, expect, it } from "vitest";

import { devJournal } from "./dev";
import { JournalRefusal, type JournalSource } from "./types";

const sample: JournalSource = {
  list: async (before) => ({ days: [{ day: before ?? "2026-10-16", count: 0, notable: 0 }], more: before === undefined }),
  day: async () => ({ entries: [], more: false }),
  run: async (runId) => ({ runId, title: "A run", steps: [], startedAt: 1 }),
  live: () => () => {},
};
const why = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    return error instanceof JournalRefusal ? error.why : "other";
  }
  return "none";
};

describe("the Journal's dev states", () => {
  it("refuses the first page for a reason, or comes up empty", async () => {
    expect(await why(devJournal(sample, "locked").list())).toBe("locked");
    expect(await why(devJournal(sample, "unsupported").list())).toBe("unsupported");
    expect(await devJournal(sample, "empty").list()).toEqual({ days: [], more: false });
  });

  it("refuses a day's entries, the next page or a run, and only those", async () => {
    const day = devJournal(sample, "day-busy");
    expect(await why(day.day("2026-10-15"))).toBe("busy");
    expect(await why(day.list())).toBe("none");
    const more = devJournal(sample, "more-offline");
    expect(await why(more.list())).toBe("none");
    expect(await why(more.list("2026-10-10"))).toBe("offline");
    expect(await why(devJournal(sample, "run-unknown").run("r1"))).toBe("unknown");
  });

  it("puts words that look like links into the summaries and the entries, and leaves the rest", async () => {
    const page = await devJournal(
      {
        ...sample,
        list: async () => ({
          days: [
            {
              day: "2026-10-16",
              count: 1,
              notable: 1,
              summary: "Today I did a thing.",
              summaryAt: 1,
              entries: [{ id: "j1", at: 1, day: "2026-10-16", kind: "task.finished", p: { title: "Trip" } }],
            },
          ],
          more: false,
        }),
      },
      "plain",
    ).list();
    expect(page.days[0]?.summary).toContain("https://example.com/a?b=1");
    expect(page.days[0]?.entries?.[0]?.p?.title).toContain("415 555 0100");
  });

  it("leaves the sample alone for no state or one it does not know", () => {
    expect(devJournal(sample, undefined)).toBe(sample);
    expect(devJournal(sample, "sideways")).toBe(sample);
  });
});
