import { describe, expect, it } from "vitest";
import { CacheHealth } from "./cache-trace.ts";
import { ModelConfig } from "./config.ts";
import type { Message } from "./contract.ts";
import { HEAD_PINS_KEPT, HeadPins, type HeldPin, headKey, MODEL_HEALTH_KEY, PIN_TTL_MS, pinOver, RUNS_HEAD_KEY, SeriesPins } from "./provider-pin.ts";
import { buildChatRequest } from "./request.ts";

function held() {
  let at = 1_000_000;
  let value: unknown;
  const writes: HeldPin[] = [];
  const pin = pinOver(
    {
      read: () => value,
      write: (next) => {
        writes.push(next);
        value = next;
      },
    },
    () => at,
  );
  return {
    pin,
    writes,
    wait: (ms: number) => {
      at += ms;
    },
  };
}

describe("an endpoint pin", () => {
  it("holds the endpoint that last served the series while its cache can be warm, and lets go after", () => {
    const { pin, wait } = held();
    expect(pin.get()).toBeUndefined();
    pin.set("near-ai");
    wait(PIN_TTL_MS - 1000);
    expect(pin.get()).toBe("near-ai");
    wait(2000);
    // Past the cache's life the pin buys nothing: OpenRouter chooses freely.
    expect(pin.get()).toBeUndefined();
    pin.set("together");
    expect(pin.get()).toBe("together");
  });

  it("is kept alive by a series that goes on, writing once a minute at most", () => {
    const { pin, writes, wait } = held();
    pin.set("near-ai");
    for (let step = 0; step < 5; step += 1) {
      wait(5000);
      pin.set("near-ai");
    }
    expect(writes).toHaveLength(1);
    wait(60_000);
    pin.set("near-ai");
    expect(writes).toHaveLength(2);
    wait(8 * 60_000);
    expect(pin.get()).toBe("near-ai");
  });

  it("ignores what an older version stored: a bare name has no time and so no cache to keep", () => {
    let value: unknown = "near-ai";
    const pin = pinOver(
      {
        read: () => value,
        write: (next) => {
          value = next;
        },
      },
      () => 5,
    );
    expect(pin.get()).toBeUndefined();
    pin.set("near-ai");
    expect(pin.get()).toBe("near-ai");
  });
});

describe("the endpoints of the instructions one-shot calls start with", () => {
  const now = () => {
    let at = 2_000_000;
    return {
      clock: () => at,
      wait: (ms: number) => {
        at += ms;
      },
    };
  };

  it("holds an endpoint per head for the series pin's time, and lets go after", () => {
    const time = now();
    const heads = new HeadPins(time.clock);
    heads.pin("a").set("near-ai");
    expect(heads.pin("a").get()).toBe("near-ai");
    expect(heads.pin("b").get()).toBeUndefined();
    time.wait(PIN_TTL_MS - 1000);
    expect(heads.pin("a").get()).toBe("near-ai");
    time.wait(PIN_TTL_MS);
    expect(heads.pin("a").get()).toBeUndefined();
  });

  it("keeps a bounded table: past 64 heads the one used longest ago is let go", () => {
    const heads = new HeadPins(() => 1);
    for (let at = 0; at < HEAD_PINS_KEPT; at += 1) {
      heads.pin(`head-${at}`).set("near-ai");
    }
    // head-0 is used again, so head-1 is now the oldest
    expect(heads.pin("head-0").get()).toBe("near-ai");
    heads.pin("one-more").set("near-ai");
    expect(heads.pin("head-1").get()).toBeUndefined();
    expect(heads.pin("head-0").get()).toBe("near-ai");
    expect(heads.pin("one-more").get()).toBe("near-ai");
  });

  it("does not share between the model, the purpose or the text of an instruction", () => {
    const keys = new Set([
      headKey("m", "background", "judge this"),
      headKey("m", "turn", "judge this"),
      headKey("n", "background", "judge this"),
      headKey("m", "background", "judge that"),
      headKey("m", "background", "judge this."),
    ]);
    expect(keys.size).toBe(5);
    expect(headKey("m", "background", "judge this")).toBe(headKey("m", "background", "judge this"));
  });
});

describe("a person's series pins", () => {
  function person() {
    const store = new Map<string, unknown>();
    let at = 5_000_000;
    const pins = new SeriesPins({ get: (key) => store.get(key), put: (key, value) => void store.set(key, value) }, () => at);
    return {
      pins,
      store,
      wait: (ms: number) => {
        at += ms;
      },
    };
  }

  /** Marks `slug` poor in the person's shared health, the way calls on a prompt that did not change and read none of it would, noted by the conversation's watch. */
  function markPoor(pins: SeriesPins, slug: string, now: number) {
    const config = new ModelConfig({ model: "deepseek/deepseek-v4.1-flash", baseUrl: "https://openrouter.example.com/api/v1", apiKey: "test-key" });
    const system: Message = { role: "system", content: `Core.\n\nCommands.\n\n${"The person's settings, most of the request. ".repeat(20)}`, timestamp: 0 };
    for (const count of [1, 2, 3]) {
      const messages: Message[] = [system, ...Array.from({ length: count }, (_, place): Message => ({ role: "user", content: `m${place}`, timestamp: 0 }))];
      pins.chat().watch?.note(buildChatRequest(config, { messages }, {}), { prompt: 3000, cached: 0 }, "Host", now + count * 5000, slug);
    }
  }

  it("seeds a task with no endpoint of its own from the one that last served any of the person's tasks, within the lease", () => {
    const { pins, wait } = person();
    expect(pins.run("a").get()).toBeUndefined();
    pins.run("a").set("wafer");
    expect(pins.run("b").get()).toBe("wafer");
    wait(PIN_TTL_MS - 1000);
    expect(pins.run("b").get()).toBe("wafer");
    wait(2000);
    // Past the cache's life the seed buys nothing, and a task is routed freely again.
    expect(pins.run("b").get()).toBeUndefined();
  });

  it("reports which tasks are asking the seed", () => {
    const { pins } = person();
    pins.run("a").set("wafer");
    expect(pins.run("b").seeded?.()).toBe(true);
    pins.run("b").set("wafer");
    expect(pins.run("b").seeded?.()).toBe(false);
    expect(pins.run("a").seeded?.()).toBe(false);
  });

  it("keeps a task that has an endpoint of its own on it, whatever another task was served by since", () => {
    const { pins } = person();
    pins.run("a").set("wafer");
    pins.run("b").set("deepinfra");
    pins.run("c").set("relace");
    expect(pins.run("a").get()).toBe("wafer");
    expect(pins.run("b").get()).toBe("deepinfra");
    // run c's set never changed what a or b hold, and a task started now is seeded from the latest
    expect(pins.run("d").get()).toBe("relace");
    pins.run("b").set("deepinfra");
    expect(pins.run("c").get()).toBe("relace");
  });

  it("does not seed or move the conversation: its prompt shares no head with the tasks'", () => {
    const { pins } = person();
    pins.run("a").set("wafer");
    expect(pins.chat().get()).toBeUndefined();
    expect(pins.chat().seeded?.() ?? false).toBe(false);
    pins.chat().set("deepinfra");
    expect(pins.run("b").get()).toBe("wafer");
    pins.run("a").set("relace");
    expect(pins.chat().get()).toBe("deepinfra");
  });

  it("does not seed a task from an endpoint the person's health marks poor", () => {
    const { pins, store } = person();
    pins.run("a").set("particle-ai");
    expect(pins.run("b").get()).toBe("particle-ai");
    markPoor(pins, "particle-ai", 5_000_000);
    const now = 5_000_000 + 15_000;
    expect(new CacheHealth({ read: () => store.get(MODEL_HEALTH_KEY), write: () => undefined }).poorEndpoints(now)).toEqual(["particle-ai"]);
    // The conversation's watch struck it; a task is not seeded from it, and its own watch speaks for the same table.
    expect(pins.run("b").get()).toBeUndefined();
    expect(pins.run("b").watch?.poorEndpoints(now)).toEqual(["particle-ai"]);
  });

  it("lets a stalled endpoint go from the task and from the seed of the tasks after it", () => {
    const { pins } = person();
    pins.run("a").set("wafer");
    const b = pins.run("b");
    expect(b.get()).toBe("wafer");
    b.leave?.("wafer");
    expect(b.get()).toBeUndefined();
    expect(pins.run("c").get()).toBeUndefined();
    // a task that holds another endpoint keeps it
    pins.run("d").set("deepinfra");
    pins.run("d").leave?.("wafer");
    expect(pins.run("d").get()).toBe("deepinfra");
  });

  it("forgets a task's own endpoint when it ends, and keeps the head the next task starts from", () => {
    const { pins, store } = person();
    pins.run("a").set("wafer");
    pins.run("b").set("deepinfra");
    pins.forget("b");
    expect(store.get("model.pins")).toEqual([["a", expect.objectContaining({ slug: "wafer" })]]);
    expect(pins.run("b").get()).toBe("deepinfra");
    expect(heldSlug(store.get(RUNS_HEAD_KEY))).toBe("deepinfra");
  });

  it("shares nothing with another person's pins: no seed, no health", () => {
    const mine = person();
    const yours = person();
    mine.pins.run("a").set("wafer");
    markPoor(mine.pins, "wafer", 5_000_000);
    expect(yours.pins.run("b").get()).toBeUndefined();
    expect(mine.pins.chat().watch?.poorEndpoints(5_100_000)).toEqual(["wafer"]);
    expect(yours.pins.chat().watch?.poorEndpoints(5_100_000)).toEqual([]);
    expect(yours.store.has(RUNS_HEAD_KEY)).toBe(false);
  });

  it("keeps the endpoints and times and nothing else", () => {
    const { pins, store } = person();
    pins.run("a").set("wafer");
    pins.chat().set("deepinfra");
    for (const value of store.values()) {
      expect(JSON.stringify(value)).toMatch(/^(\[\[|\{|\[\])/u);
    }
    expect(heldSlug(store.get(RUNS_HEAD_KEY))).toBe("wafer");
  });
});

function heldSlug(value: unknown): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, "slug") : undefined;
}
