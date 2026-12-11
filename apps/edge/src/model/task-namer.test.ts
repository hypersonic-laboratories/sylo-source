import { describe, expect, test, vi } from "vitest";
import type { ModelEnv } from "./config.ts";
import { taskNamerFromEnv } from "./task-namer.ts";

const ASK = { words: ["Ok"], title: "Ok", brief: "Ok", kind: "work" as const, chat: [] };

describe("the task namer", () => {
  test("is none where the background model isn't configured, so a start keeps its own name or the fallback", () => {
    expect(
      taskNamerFromEnv(
        {} as ModelEnv,
        undefined,
        () => undefined,
        () => true,
      ),
    ).toBeUndefined();
  });

  test("makes no call for a person on their own model", async () => {
    const env = {
      MODEL_BASE_URL: "https://models.test/v1",
      OPENROUTER_API_KEY: "k",
      MODEL_ID: "m",
      BACKGROUND_MODEL_ID: "m",
      BACKGROUND_FALLBACK_MODEL_ID: "m2",
    } as ModelEnv;
    const fetched = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in a test"));
    try {
      let own = true;
      const name = taskNamerFromEnv(
        env,
        undefined,
        () => undefined,
        () => !own,
      );
      await expect(name?.(ASK, new AbortController().signal)).resolves.toBeUndefined();
      expect(fetched).not.toHaveBeenCalled();
      own = false;
      // A model that cannot be reached is tried for the call's whole budget: the test's signal ends the wait.
      await name?.(ASK, AbortSignal.timeout(300)).catch(() => undefined);
      expect(fetched).toHaveBeenCalled();
    } finally {
      fetched.mockRestore();
    }
  });

  test("asks the model to think: with thinking off it wrote a short English ask's brief in French", async () => {
    const env = { MODEL_BASE_URL: "https://models.test/v1", OPENROUTER_API_KEY: "k", MODEL_ID: "m", BACKGROUND_MODEL_ID: "m" } as ModelEnv;
    const fetched = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network in a test"));
    try {
      const name = taskNamerFromEnv(
        env,
        undefined,
        () => undefined,
        () => true,
      );
      await name?.(ASK, AbortSignal.timeout(300)).catch(() => undefined);
      const body = JSON.parse(String(fetched.mock.calls[0]?.[1]?.body)) as { reasoning?: { effort?: string } };
      expect(body.reasoning?.effort).toBe("low");
    } finally {
      fetched.mockRestore();
    }
  });
});
