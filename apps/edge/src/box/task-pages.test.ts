// A task's kept page lives only while its run does: a put that lands after the run's end takes itself away again, and a wake takes away the page of every run
// that isn't live (one whose end the object never saw).
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { PlainStore } from "../plain-store.ts";
import { forgetTaskPage, keepTaskPage, keptTaskPage, sweepTaskPages, type TaskPageStore } from "./task-pages.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;

async function inStore(use: (store: TaskPageStore) => Promise<void>): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`task-pages-${crypto.randomUUID()}`)), async (_instance, state) => {
    await use(new PlainStore(state.storage, "local").checkpoints);
  });
}

describe("a task's kept page", () => {
  it("is kept for a live run, read back, and gone at its end", async () => {
    await inStore(async (store) => {
      await keepTaskPage(
        store,
        () => true,
        "r1",
        "https://example.com/a",
        () => undefined,
      );
      expect(await keptTaskPage(store, "r1")).toBe("https://example.com/a");
      await forgetTaskPage(store, "r1");
      expect(await keptTaskPage(store, "r1")).toBeUndefined();
    });
  });

  it("keeps nothing for a run that has ended, and takes itself away when the run ends while the put is under way", async () => {
    await inStore(async (store) => {
      await keepTaskPage(
        store,
        () => false,
        "r1",
        "https://example.com/a",
        () => undefined,
      );
      expect(store.keys("task-page:")).toEqual([]);
      // (live when the put starts; the run's end, and its delete, come before the put lands)
      let live = true;
      const racing: TaskPageStore = {
        ...store,
        keys: (prefix) => store.keys(prefix),
        get: (key) => store.get(key),
        delete: (key) => store.delete(key),
        put: async (key, value) => {
          live = false;
          await forgetTaskPage(store, "r2");
          await store.put(key, value);
        },
      };
      await keepTaskPage(
        racing,
        () => live,
        "r2",
        "https://example.com/b",
        () => undefined,
      );
      expect(await keptTaskPage(store, "r2")).toBeUndefined();
      expect(store.keys("task-page:")).toEqual([]);
    });
  });

  it("is swept at a wake for every run that isn't live, and only those, with nothing else in the store touched", async () => {
    await inStore(async (store) => {
      await keepTaskPage(
        store,
        () => true,
        "live",
        "https://example.com/live",
        () => undefined,
      );
      await keepTaskPage(
        store,
        () => true,
        "gone",
        "https://example.com/gone",
        () => undefined,
      );
      await store.put("task-words:gone", new Uint8Array([1]));
      expect(await sweepTaskPages(store, new Set(["live"]))).toBe(1);
      expect(store.keys("task-page:")).toEqual(["task-page:live"]);
      expect(await keptTaskPage(store, "live")).toBe("https://example.com/live");
      expect(await store.get("task-words:gone")).toEqual(new Uint8Array([1]));
    });
  });
});
