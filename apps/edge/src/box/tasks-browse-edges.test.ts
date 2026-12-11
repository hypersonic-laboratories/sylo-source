// The edges of tasks that browse whichever kind they began as, end to end in workerd with a scripted model and a fake browser box:
// a task whose first browser command finds every place taken waits for one (its lease, `Runs.#lease`), then opens its page and finishes the rest of its job.
import { abortAllDurableObjects } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SearchResult } from "@sylo/cli/context";
import { readingModel } from "@sylo/loop/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "../test-device.ts";
import type { BoxReach } from "./reach.ts";
import {
  endOf,
  framesOf,
  openApp,
  route,
  ScenarioBox,
  say,
  shownAsBrowser,
  type Task,
  TEST_MS,
  task,
  taskId,
  turns,
  type Wire,
} from "./tasks-browse.fixture.ts";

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

afterEach(async () => {
  // A held task left mid-step would answer the next test's turns: every object is let go, whether or not the test passed.
  await abortAllDurableObjects();
  vi.restoreAllMocks();
  held.wire.model = undefined;
});

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
let counter = 0;

/** A person's Sylo, with a current app open on it. */
async function opened(label: string): Promise<Device> {
  const user = `tasks-browse-${label}-${++counter}`;
  return await openApp(await connect(user, modes));
}

function boxed(): ScenarioBox {
  const box = new ScenarioBox();
  held.reach = { platform: box };
  return box;
}

const start = (title: string, brief: string, more = ""): string => `sylo task start --title "${title}" --brief "${brief}"${more}`;
const LUME = "https://lume.example.com/book";

/** Each holding task's own site: a second start on a site a task already works on to that task (one task per site). */
const siteOf = (name: string): string => `https://${name.toLowerCase()}.example.com/`;

/** A browser task that opens its page and then holds its place, mid-step, until `release`: then it ends. */
function releasable(name: string): { readonly task: Task; readonly release: () => void } {
  let release = (): void => undefined;
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  const model = readingModel((_results, call) =>
    call === 1 ? { commands: [`sylo browser open --url "${siteOf(name)}"`] } : { text: ["Done with the page."], hold: until },
  );
  return { task: { model, results: () => [] }, release };
}

describe("while every place of the browser is taken", () => {
  it("10. a task's first browser command waits for a place, then opens its page and finishes the rest of its job", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const device = await opened("busy");
    const holding = releasable("One");
    const job = task(
      [[`sylo browser open --url "${LUME}"`], ['sylo todo add --title "Dinner at Lume, 8pm"']],
      "Lume is booked for 8pm, and it's on your list.",
    );
    route(held.wire, turns([[start("Holding One", "Keep the page open, One.", ` --browser --url "${siteOf("One")}"`)], [start("Lume later", "Book Lume.")]]), {
      "Holding One": holding.task,
      "Lume later": job,
    });
    say(device, `keep ${siteOf("One")} open`);
    const holder = await taskId(device, "Holding One");
    // This box speaks no windows, so it takes one task at once (rule 82): the holder has the browser's one place.
    await vi.waitFor(() => expect(box.ops()).toContain("open"), { timeout: 20_000 });
    say(device, "book lume");
    const id = await taskId(device, "Lume later");
    // Its lease waits, shown as waiting for the browser, and nothing has run in a browser for it yet.
    await vi.waitFor(
      () => expect(framesOf(device).some((frame) => frame.type === "run_update" && frame.runId === id && frame.state === "waiting")).toBe(true),
      { timeout: 20_000 },
    );
    expect(job.results()).toEqual([]);
    holding.release();
    expect(await endOf(device, holder)).toBe("done");
    expect(await endOf(device, id)).toBe("done");
    const [page, todo] = job.results();
    expect(page).toContain(`URL: ${LUME}`);
    expect(todo).not.toContain("unknown_namespace");
    expect(shownAsBrowser(device, id)).toBe(true);
  });
});
