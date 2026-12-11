// Pictures, clips, documents and Files in tasks that browse whichever kind they began as, end to end in a sealed account's Sylo in workerd: the
// picture and clip engines answer with recorded results, and the box is a fake. A browser task makes what any task makes, which its line never had; a task begun
// without a browser makes them after it took one up, and the reply that tells the task's result carries the cards.
import { abortAllDurableObjects } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { SearchResult } from "@sylo/cli/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, type Device } from "../test-device.ts";
import type { BoxReach } from "./reach.ts";
import { type Answerer, cardsOf, missing, runJob, ScenarioBox, type Step, sealedWorld, shownAsBrowser, TEST_MS, type Wire } from "./tasks-browse.fixture.ts";

const held = vi.hoisted(() => ({ reach: undefined as BoxReach | undefined, wire: { model: undefined } as Wire, pictures: 0, clips: 0 }));
vi.mock("../turn-host.ts", () => ({ turnModel: () => held.wire.model, labelModel: () => undefined }));
vi.mock("./reach.ts", () => ({ reachBox: () => held.reach }));
vi.mock("../model/fill-judge.ts", () => ({ fillJudgeFromEnv: () => async () => false }));
vi.mock("../model/web-search.ts", () => ({
  searchFromEnv: () => ({
    search: (): Promise<SearchResult[]> => Promise.resolve([{ title: "Lume, book a table", url: "https://lume.example.com/book", snippet: "Book." }]),
  }),
}));
vi.mock("../images.ts", async (original) => {
  const real = await original<typeof import("../images.ts")>();
  return { ...real, imagesFromEnv: () => real.fakeImages() };
});
// A recorded answer in the shape the picture engine gives: a PNG of 1024 by 1024 as far as the fake image engine reads one.
vi.mock("../model/picture-make.ts", async (original) => {
  const real = await original<typeof import("../model/picture-make.ts")>();
  const bytes = new Uint8Array(64);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, 1024);
  new DataView(bytes.buffer).setUint32(20, 1024);
  const png = btoa(String.fromCharCode(...bytes));
  return {
    ...real,
    pictureMakerFromEnv: (
      _env: unknown,
      _send: unknown,
      spend?: Parameters<typeof real.pictureMakerFromEnv>[2],
      guard?: Parameters<typeof real.pictureMakerFromEnv>[3],
    ) =>
      real.pictureMakerFromEnv(
        { MODEL_BASE_URL: "https://openrouter.test/api/v1", OPENROUTER_API_KEY: "test-key" },
        async () => {
          held.pictures += 1;
          return Response.json({
            choices: [{ message: { role: "assistant", content: "", images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${png}` } }] } }],
            usage: { cost: 0.0336 },
          });
        },
        spend,
        guard,
      ),
  };
});
// A recorded clip: a small mp4, booked on the guard it is handed as the real maker books a paid clip.
vi.mock("../model/video-make.ts", async (original) => {
  const real = await original<typeof import("../model/video-make.ts")>();
  const mp4 = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3]);
  return {
    ...real,
    videoMakerFromEnv: (_env: unknown, _send: unknown, _spend?: unknown, guard?: { record(usd: number, calls?: number): void }) => ({
      make: async () => {
        held.clips += 1;
        guard?.record(0.4, 1);
        return { bytes: mp4, costUsd: 0.4, seconds: 5 };
      },
    }),
  };
});

// Work a test left going (a turn a note to the main chat started) must not take the next test's script.
afterEach(async () => {
  await abortAllDurableObjects();
  vi.restoreAllMocks();
  held.wire.model = undefined;
  held.pictures = 0;
  held.clips = 0;
});

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };

/** Connects to the account's Sylo in lab, or in the default mode. */
const into =
  (mode: "lab" | "default") =>
  (name: string): Promise<Device> => {
    return connect(name, mode === "lab" ? modes : env);
  };

/** Puts `answer` in front of the global fetch for this test: what it does not answer goes on. */
function intercept(answer: Answerer): void {
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    return (await answer(request, typeof init?.body === "string" ? init.body : undefined)) ?? real(input, init);
  });
}

function boxed(): ScenarioBox {
  const box = new ScenarioBox();
  held.reach = { platform: box };
  return box;
}

const LUME = "https://lume.example.com/book";

describe("lab: a browser task makes what any task makes", () => {
  it("16. a picture of the dish it found on the menu page", { timeout: TEST_MS }, async () => {
    boxed();
    const world = await sealedWorld(into("lab"), intercept);
    const done = await runJob(world.device, held.wire, {
      title: "Lume's dish",
      brief: "On Lume's menu page, find the signature dish and make a picture of it.",
      url: LUME,
      steps: [[`sylo browser open --url "${LUME}"`], ['sylo image make --prompt "a plate of grilled octopus, Lume style"']],
      reply: "The signature dish is grilled octopus; here's a picture of it.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(done.results[1]).not.toMatch(/^error /u);
    expect(held.pictures).toBe(1);
  });

  it("17. a short clip after the page", { timeout: TEST_MS }, async () => {
    boxed();
    const world = await sealedWorld(into("lab"), intercept);
    const done = await runJob(world.device, held.wire, {
      title: "Lume clip",
      brief: "Look at Lume's page and make a five second clip of its terrace at sunset.",
      url: LUME,
      steps: [[`sylo browser open --url "${LUME}"`], ['sylo video make --prompt "a restaurant terrace at sunset"']],
      reply: "Here's a clip of the terrace at sunset.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(done.results[1]).not.toMatch(/^error /u);
    expect(held.clips).toBe(1);
  });

  it("18. a document of the page it read, kept in their Files", { timeout: TEST_MS }, async () => {
    boxed();
    const world = await sealedWorld(into("lab"), intercept);
    // "Made #<22 characters>, ...": the document's id, which the next step keeps in their Files.
    const steps: Step[] = [
      [`sylo browser open --url "${LUME}"`],
      ['sylo doc write --title "Lume menu" --text "# Lume\nTables at 8pm, 45 euros a head."'],
      (results) => [`sylo files save --doc ${(results[1] ?? "").split("#")[1]?.slice(0, 22) ?? ""} --path Notes`],
    ];
    const done = await runJob(world.device, held.wire, {
      title: "Lume menu doc",
      brief: "Read Lume's page, write it up as a doc and keep it in my Files.",
      url: LUME,
      steps,
      reply: "The doc Lume menu has the prices.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(done.results[1]).toMatch(/Made #/u);
    expect(done.results[2]).not.toMatch(/^error /u);
    expect(cardsOf(world.device)).toContainEqual(expect.objectContaining({ kind: "document", title: "Lume menu" }));
  });
});

describe("lab: a task begun without a browser makes them after it took one up", () => {
  it("19. a picture once it has the page", { timeout: TEST_MS }, async () => {
    const box = boxed();
    const world = await sealedWorld(into("lab"), intercept);
    const done = await runJob(world.device, held.wire, {
      title: "Poster for dinner",
      brief: "Find Lume's booking page, then make a poster of a dinner invitation.",
      steps: [['sylo web search --query "Lume book"'], [`sylo browser open --url "${LUME}"`], ['sylo image make --prompt "a dinner invitation poster"']],
      reply: "Lume takes bookings at 8; here's the invitation poster.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(held.pictures).toBe(1);
    expect(box.starts).toHaveLength(1);
    expect(shownAsBrowser(world.device, done.runId)).toBe(true);
  });

  it("20. a document card on the reply that tells it", { timeout: TEST_MS }, async () => {
    boxed();
    const world = await sealedWorld(into("lab"), intercept);
    const done = await runJob(world.device, held.wire, {
      title: "Dinner plan",
      brief: "Check Lume's page and write a dinner plan doc.",
      steps: [[`sylo browser open --url "${LUME}"`], ['sylo doc write --title "Dinner plan" --text "# Plan\nLume at 8pm."']],
      reply: "The doc Dinner plan has it.",
    });
    expect(done.outcome).toBe("done");
    expect(missing(done.results)).toEqual([]);
    expect(cardsOf(world.device)).toContainEqual(expect.objectContaining({ kind: "document", title: "Dinner plan" }));
  });
});
