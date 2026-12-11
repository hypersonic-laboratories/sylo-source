// A start that names no browser, where the mode opens in their Chrome first (the commands spec, rule 268): the host's `placeFor` decides from facts, the run records
// the place, and a start that names one, a run the person's own turn did not start and the default mode are as they were.
import { browserCommandLine } from "@sylo/cli/catalog";
import type { SyloContext } from "@sylo/cli/context";
import { fakeContext, memoryNotes } from "@sylo/cli/testing";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, test } from "vitest";
import { Runs, type RunsHost } from "./runs.ts";
import { memoryStore, scriptedModel } from "./testing.ts";

const SIGNAL = new AbortController().signal;
const TASK = { title: "Phone cases on Temu", brief: "Find me a phone case on temu.", browser: true } as const;

function host(options: { readonly placeFor?: RunsHost<SyloContext>["placeFor"]; readonly onlyChrome?: boolean } = {}) {
  const store = memoryStore();
  const asked: { on: string | undefined }[] = [];
  const placed: { ownBrief: boolean; reachable: boolean }[] = [];
  let ids = 0;
  const model = scriptedModel([]);
  const runsHost: RunsHost<SyloContext> = {
    transcript: store.transcript,
    runs: store.runs,
    mail: store.mail,
    checkpoints: store.checkpoints,
    model: () => model.streamFn,
    tool: (access) => ({ commandLine: browserCommandLine(), ctx: { ...fakeContext({ now: 0, runs: access }).ctx, store: { notes: memoryNotes() } } }),
    browser: { launched: () => undefined, waiting: () => undefined, ended: () => undefined, released: () => undefined },
    send: () => undefined,
    serialize: (task) => task(),
    changed: () => undefined,
    requeued: () => undefined,
    now: () => 0,
    newId: () => `id${++ids}`,
    driveAt: () => undefined,
    chrome: async (on) => {
      asked.push({ on });
      return undefined;
    },
    ...(options.onlyChrome === true ? { onlyChrome: () => true } : {}),
    ...(options.placeFor === undefined
      ? {}
      : {
          placeFor: async (start) => {
            placed.push(start);
            return options.placeFor?.(start) ?? "cloud";
          },
        }),
  };
  return { runs: new Runs(runsHost, { browserSlots: 2 }), asked, placed };
}

const own = { source: () => LEGACY_SOURCE, ownersTurn: () => true, readOutside: () => false, carriesOutside: () => false } as const;

describe("a browser start that names no browser, in a mode that opens in their Chrome first", () => {
  test("opens in their Chrome when the host says so, and asks their Chrome the one question a named start asks", async () => {
    const sylo = host({ placeFor: async () => "chrome" });
    const view = await sylo.runs.conversation(own).start(TASK, SIGNAL, undefined);
    expect(view.browser).toBe("chrome");
    expect(sylo.placed).toEqual([{ ownBrief: true, reachable: true }]);
    expect(sylo.asked).toEqual([{ on: undefined }]);
  });

  test("opens in their own browser when the host says so", async () => {
    const sylo = host({ placeFor: async () => "cloud" });
    expect((await sylo.runs.conversation(own).start(TASK, SIGNAL, undefined)).browser).toBe("cloud");
    expect(sylo.asked).toEqual([]);
  });

  test("a start that names a place is not placed: --in cloud stays in your own browser", async () => {
    const sylo = host({ placeFor: async () => "chrome" });
    expect((await sylo.runs.conversation(own).start({ ...TASK, place: "cloud" }, SIGNAL, undefined)).browser).toBe("cloud");
    expect(sylo.placed).toEqual([]);
  });

  test("a run with no browser is not placed", async () => {
    const sylo = host({ placeFor: async () => "chrome" });
    await sylo.runs.conversation(own).start({ title: "Notes", brief: "Tidy my notes." }, SIGNAL, undefined);
    expect(sylo.placed).toEqual([]);
  });

  test("is told the start's own facts only: the page's reach, and whether the person's words are behind it", async () => {
    const sylo = host({ placeFor: async () => "cloud" });
    await sylo.runs.conversation({ ...own, ownersTurn: () => false }).start(TASK, SIGNAL, undefined);
    await sylo.runs.conversation(own).start({ title: "Local", brief: "Open a page.", open: { url: "http://192.0.2.1/" } }, SIGNAL, undefined);
    expect(sylo.placed).toEqual([
      { ownBrief: false, reachable: true },
      { ownBrief: true, reachable: false },
    ]);
  });
});

describe("the default mode", () => {
  test("never asks where: a start that names no browser opens in your own", async () => {
    const sylo = host();
    expect((await sylo.runs.conversation(own).start(TASK, SIGNAL, undefined)).browser).toBe("cloud");
    expect(sylo.asked).toEqual([]);
  });
});
