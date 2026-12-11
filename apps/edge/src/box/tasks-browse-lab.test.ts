// Everyday jobs in lab, end to end in a person's Sylo in workerd with a scripted model and a fake browser box: a task is not locked into a browser or out of one
//. A task begun without a browser leases one when the job reaches a website and goes on with its other commands; a browser task
// files, lists and reminds as any task does; a task that never browses starts no box; the conversation itself still hands browsing to a task.
import { env } from "cloudflare:workers";
import type { SearchResult } from "@sylo/cli/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "../test-device.ts";
import type { BoxReach } from "./reach.ts";
import { endOf, openApp, route, ScenarioBox, say, shownAsBrowser, TEST_MS, task, taskId, turns, unknown, type Wire } from "./tasks-browse.fixture.ts";

const held = vi.hoisted(() => ({ reach: undefined as BoxReach | undefined, wire: { model: undefined } as Wire }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => held.wire.model, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => held.reach }));
vi.mock("../model/fill-judge.ts", () => ({ fillJudgeFromEnv: () => async () => false }));
vi.mock("../model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<SearchResult[]> =>
      Promise.resolve([{ title: "Lume, book a table", url: "https://lume.example.com/book", snippet: "Book a table at Lume." }]),
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  held.wire.model = undefined;
});

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
let counter = 0;

/** A person's Sylo in lab or in the default mode, with a current app open on it. */
async function opened(mode: "lab" | "default", label: string): Promise<Device> {
  const user = `tasks-browse-${label}-${++counter}`;
  return await openApp(await connect(user, mode === "lab" ? modes : env));
}

function boxed(): ScenarioBox {
  const box = new ScenarioBox();
  held.reach = { platform: box };
  return box;
}

const start = (title: string, brief: string, more = ""): string => `sylo task start --title "${title}" --brief "${brief}"${more}`;
const LUME = "https://lume.example.com/book";

describe("lab: a task begun without a browser", () => {
  it("1. dinner: searches, leases the browser on the booking site, then keeps a note of it", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const device = await opened("lab", "dinner");
    const job = task(
      [
        ['sylo web search --query "Lume restaurant book a table"'],
        [`sylo browser open --url "${LUME}"`],
        ['sylo note add --text "Dinner at Lume tonight at 8pm for two." --importance medium'],
      ],
      "Lume has a table for two at 8pm tonight, 45 euros a head; I noted it.",
    );
    route(held.wire, turns([[start("Dinner at Lume", "Find Lume's booking page and a table for two tonight at 8pm, and note it.")]]), {
      "Dinner at Lume": job,
    });
    say(device, "find a table for two at Lume tonight at 8 and remember it");
    const id = await taskId(device, "Dinner at Lume");
    expect(await endOf(device, id)).toBe("done");
    const results = job.results();
    expect(unknown(results)).toEqual([]);
    expect(results.some((result) => result.includes(`URL: ${LUME}`))).toBe(true);
    expect(results.at(-1)).not.toMatch(/error|refused|not offered/iu);
    expect(box.starts).toHaveLength(1);
    expect(box.ops()).toContain("open");
    expect(shownAsBrowser(device, id)).toBe(true);
  });

  it("2. a page web read can't take: the task opens it in its own browser and needs no browser task for it", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const device = await opened("lab", "own-browser");
    const job = task([[`sylo browser open --url "${LUME}"`], ["sylo browser observe"]], "Lume's page lists tables at 8pm for two.");
    route(held.wire, turns([[start("Tables at Lume", "Check Lume's booking page for a table tonight.")]]), { "Tables at Lume": job });
    say(device, "check if Lume has a table tonight");
    const id = await taskId(device, "Tables at Lume");
    expect(await endOf(device, id)).toBe("done");
    const results = job.results();
    // A lab task may start another task for a separate job (#5444); a page of its own job is its own browser's, leased at the first call.
    expect(unknown(results)).toEqual([]);
    expect(results.some((result) => result.includes(`URL: ${LUME}`))).toBe(true);
    expect(box.starts).toHaveLength(1);
    expect(shownAsBrowser(device, id)).toBe(true);
  });

  it("3. research only: a task that never browses starts no box and is never shown as a browser task", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const device = await opened("lab", "research");
    const job = task(
      [['sylo web search --query "best time to visit Lisbon"'], ['sylo doc write --title "Lisbon, when to go" --text "# When to go\\nMay and June."']],
      "May and June are the best months; the doc has the details.",
    );
    route(held.wire, turns([[start("Lisbon, when to go", "Find the best months to visit Lisbon and keep a doc.")]]), { "Lisbon, when to go": job });
    say(device, "when's the best time to visit Lisbon? keep a doc");
    const id = await taskId(device, "Lisbon, when to go");
    expect(await endOf(device, id)).toBe("done");
    expect(unknown(job.results())).toEqual([]);
    expect(box.starts).toHaveLength(0);
    expect(shownAsBrowser(device, id)).toBe(false);
  });

  it("4. renew a permit: browses the city's page, then puts the renewal on their to-do list and sets a reminder", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const device = await opened("lab", "permit");
    const job = task(
      [
        ['sylo web search --query "renew parking permit"'],
        ['sylo browser open --url "https://city.example.com/permits"'],
        ['sylo todo add --title "Renew the parking permit"'],
        ['sylo remind add --text "Renew the parking permit" --at 2026-12-10T09:00'],
      ],
      "The permit renews online; it's on your list and I'll remind you on the 10th at 9.",
    );
    route(held.wire, turns([[start("Parking permit", "Find how to renew their parking permit, add it to their list and remind them on the 10th at 9am.")]]), {
      "Parking permit": job,
    });
    say(device, "how do I renew my parking permit? put it on my list and remind me on the 10th at 9am");
    const id = await taskId(device, "Parking permit");
    expect(await endOf(device, id)).toBe("done");
    const results = job.results();
    expect(unknown(results)).toEqual([]);
    expect(results.some((result) => result.includes("URL: https://city.example.com/permits"))).toBe(true);
    expect(box.starts).toHaveLength(1);
    expect(shownAsBrowser(device, id)).toBe(true);
  });
});

describe("lab: a browser task from its start", () => {
  it("5. compares prices on a shop, works the sum, and files what they chose as a note", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const device = await opened("lab", "shop");
    const job = task(
      [
        [`sylo browser open --url "${LUME}"`],
        ['sylo calc eval --expr "45 * 2"'],
        ['sylo note add --text "Booked dinner at Lume, 90 euros for two." --importance low'],
      ],
      "Two at Lume is 90 euros; noted.",
    );
    route(held.wire, turns([[start("Price at Lume", "On Lume's site, work out what dinner for two costs and note it.", ` --browser --url "${LUME}"`)]]), {
      "Price at Lume": job,
    });
    say(device, "on lume.example.com, what does dinner for two cost? note it");
    const id = await taskId(device, "Price at Lume");
    expect(await endOf(device, id)).toBe("done");
    const results = job.results();
    expect(unknown(results)).toEqual([]);
    expect(results.at(-1)).not.toMatch(/unknown_action|not_found|error/iu);
    expect(box.starts).toHaveLength(1);
    expect(shownAsBrowser(device, id)).toBe(true);
  });

  it("6. after a booking page, adds the visit to their list and a reminder the day before", { timeout: TEST_MS }, async () => {
    boxed();
    const device = await opened("lab", "booking");
    const job = task(
      [
        [`sylo browser open --url "${LUME}"`],
        ['sylo todo add --title "Dinner at Lume, Friday 8pm"'],
        ['sylo remind add --text "Dinner at Lume tomorrow at 8" --at 2026-12-03T18:00'],
      ],
      "Lume has Friday at 8; it's on your list with a reminder Thursday at 6pm.",
    );
    route(
      held.wire,
      turns([[start("Lume on Friday", "Check Lume for Friday at 8pm, add it to their list, remind them the day before.", ` --browser --url "${LUME}"`)]]),
      {
        "Lume on Friday": job,
      },
    );
    say(device, "check lume.example.com for friday at 8, put it on my list and remind me the day before");
    const id = await taskId(device, "Lume on Friday");
    expect(await endOf(device, id)).toBe("done");
    const results = job.results();
    expect(unknown(results)).toEqual([]);
    expect(results.slice(1).join("\n")).not.toMatch(/unknown_action/iu);
  });
});

describe("lab: the conversation", () => {
  it("7. still has no browser of its own: a turn's browser command is unknown, and the task it starts does the browsing", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const device = await opened("lab", "turn");
    const job = task([[`sylo browser open --url "${LUME}"`]], "Lume's page is open: tables at 8pm.");
    const conversation = turns([[`sylo browser open --url "${LUME}"`, start("Open Lume", "Open Lume's booking page.")]]);
    route(held.wire, conversation, { "Open Lume": job });
    say(device, "open lume.example.com");
    const id = await taskId(device, "Open Lume");
    expect(await endOf(device, id)).toBe("done");
    expect(unknown(conversation.results())).toHaveLength(1);
    expect(unknown(job.results())).toEqual([]);
    expect(box.starts).toHaveLength(1);
  });
});
