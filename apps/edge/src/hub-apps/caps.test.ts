// What the tasks a Hub app started may make in a day (the apps spec, rule 18).
import { CommandError } from "@sylo/cli/command";
import type { BackgroundRuns, Pictures, SyloContext, Videos } from "@sylo/cli/context";
import { describe, expect, test } from "vitest";
import { ASKS_A_DAY, HubAppCaps, hubAppOf, IMAGES_A_DAY, TASKS_A_DAY, VIDEOS_A_DAY } from "./caps.ts";

const DAY = Date.UTC(2026, 10, 5, 12);
const SIGNAL = new AbortController().signal;

function world(limits = { tasks: 2, images: 2, videos: 1, asks: 2, journal: 2, todos: 2, facts: 1, kv: 3, files: 3 }) {
  let now = DAY;
  const made = { pictures: 0, videos: 0, asked: 0 };
  const pictures: Pictures = {
    make: async () => {
      made.pictures += 1;
      return { id: "p".repeat(22), width: 1, height: 1 };
    },
  };
  const videos: Videos = {
    make: async () => {
      made.videos += 1;
      return { id: `f${"v".repeat(21)}`, seconds: 5 };
    },
  };
  const runs = {
    ask: async () => {
      made.asked += 1;
    },
    start: async () => ({}),
    steer: async () => ({}),
    cancel: async () => ({}),
    peek: async () => [],
    step: async () => undefined,
  } as unknown as BackgroundRuns;
  const caps = new HubAppCaps(() => now, limits);
  return { caps, pictures, videos, runs, made, tomorrow: () => (now += 24 * 60 * 60 * 1000) };
}

const refusal = async (call: Promise<unknown>): Promise<CommandError> => {
  const error = await call.then(
    () => undefined,
    (each: unknown) => each,
  );
  expect(error).toBeInstanceOf(CommandError);
  return error as CommandError;
};

describe("the Hub app that started a task", () => {
  test("is read from the run's source, and only from a hub app's call", () => {
    expect(hubAppOf({ app: "a-recipes", by: "app", action: "plan" })).toBe("recipes");
    expect(hubAppOf({ app: "remote", by: "app" })).toBeUndefined();
    expect(hubAppOf({ app: "chat", by: "person" })).toBeUndefined();
    expect(hubAppOf(undefined)).toBeUndefined();
  });
});

describe("the context of a task, as the source of its run bounds it", () => {
  const contextOf = (parts: ReturnType<typeof world>): SyloContext =>
    ({ runs: parts.runs, pictures: parts.pictures, videos: parts.videos }) as unknown as SyloContext;

  test("counts the pictures, clips and questions of a task an app's call started, past its day refused, and nothing of any other task", async () => {
    const parts = world();
    const counted = parts.caps.within({ app: "a-recipes", by: "app", action: "plan" }, contextOf(parts));
    await counted.pictures?.make({ prompt: "a" }, SIGNAL);
    await counted.pictures?.make({ prompt: "b" }, SIGNAL);
    expect((await refusal(counted.pictures?.make({ prompt: "c" }, SIGNAL) ?? Promise.resolve())).error.code).toBe("limit_reached");
    await counted.videos?.make({ prompt: "a" }, SIGNAL);
    expect((await refusal(counted.videos?.make({ prompt: "b" }, SIGNAL) ?? Promise.resolve())).error.message).toBe("This app has used up its clips for today.");
    await counted.runs.ask("One?", SIGNAL);
    await counted.runs.ask("Two?", SIGNAL);
    expect((await refusal(counted.runs.ask("Three?", SIGNAL))).error.message).toBe("This app has used up its questions for today.");
    expect(parts.made).toEqual({ pictures: 2, videos: 1, asked: 2 });
    // The same app's second task shares its day; another app has a day of its own.
    const again = parts.caps.within({ app: "a-recipes", by: "app", action: "plan" }, contextOf(parts));
    expect((await refusal(again.pictures?.make({ prompt: "d" }, SIGNAL) ?? Promise.resolve())).error.code).toBe("limit_reached");
    await parts.caps.within({ app: "a-trips", by: "app", action: "plan" }, contextOf(parts)).pictures?.make({ prompt: "e" }, SIGNAL);
    // Work that no app's call started is the context itself, however much it makes.
    for (const source of [undefined, { app: "chat", by: "person" } as const, { app: "chat", by: "sylo" } as const, { app: "remote", by: "app" } as const]) {
      const own = contextOf(parts);
      expect(parts.caps.within(source, own)).toBe(own);
    }
  });
});

describe("the day of a Hub app's tasks", () => {
  test("lets each app make so many pictures, then refuses in plain words until the next UTC day, and counts apps apart", async () => {
    const { caps, pictures, made, tomorrow } = world();
    const one = caps.pictures("recipes", pictures);
    await one.make({ prompt: "a" }, SIGNAL);
    await one.make({ prompt: "b" }, SIGNAL);
    const stopped = await refusal(one.make({ prompt: "c" }, SIGNAL));
    expect(stopped.error.code).toBe("limit_reached");
    expect(stopped.error.message).toBe("This app has used up its pictures for today.");
    expect(made.pictures).toBe(2);
    await caps.pictures("trips", pictures).make({ prompt: "d" }, SIGNAL);
    expect(made.pictures).toBe(3);
    tomorrow();
    await one.make({ prompt: "e" }, SIGNAL);
    expect(made.pictures).toBe(4);
  });

  test("holds clips and questions to their own counts, and a task start to its own", async () => {
    const { caps, videos, runs, made } = world();
    const clips = caps.videos("recipes", videos);
    await clips.make({ prompt: "a" }, SIGNAL);
    expect((await refusal(clips.make({ prompt: "b" }, SIGNAL))).error.message).toBe("This app has used up its clips for today.");
    const asking = caps.runs("recipes", runs);
    await asking.ask("Which one?", SIGNAL);
    await asking.ask("And this?", SIGNAL);
    expect((await refusal(asking.ask("More?", SIGNAL))).error.message).toBe("This app has used up its questions for today.");
    expect(made).toEqual({ pictures: 0, videos: 1, asked: 2 });
    expect([caps.startTask("recipes"), caps.startTask("recipes"), caps.startTask("recipes"), caps.startTask("trips")]).toEqual([true, true, false, true]);
  });

  test("forgets every count when the person's data is erased", async () => {
    const { caps, pictures } = world({ tasks: 1, images: 1, videos: 1, asks: 1, journal: 1, todos: 1, facts: 1, kv: 1, files: 1 });
    await caps.pictures("recipes", pictures).make({ prompt: "a" }, SIGNAL);
    caps.forget();
    await caps.pictures("recipes", pictures).make({ prompt: "b" }, SIGNAL);
  });

  test("has caps a person's account can carry: a day of pictures is a few dollars at most, and a clip is rare", () => {
    expect([TASKS_A_DAY, IMAGES_A_DAY, VIDEOS_A_DAY, ASKS_A_DAY]).toEqual([20, 20, 3, 20]);
  });
});

describe("the day's counts of an app's AI calls, writes, saved items and files", () => {
  test("are never refused, and an AI day is never read as spent", () => {
    const caps = new HubAppCaps(() => DAY, { tasks: 1, images: 1, videos: 1, asks: 1, journal: 1, todos: 1, facts: 1, kv: 1, files: 1 });
    for (let each = 0; each < 5; each += 1) {
      expect([caps.takeAi("app", 1), caps.takeWrite("app", "journal"), caps.takeKv("app"), caps.takeFile("app")]).toEqual([true, true, true, true]);
    }
    expect(caps.aiSpent("app", 1)).toBe(false);
  });
});
