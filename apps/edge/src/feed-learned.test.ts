// What a turn's end costs the feed: `learned` plans the day's edition again only for today's plan, so it tells the plan's day before it reads
// anything of the person (the memory read lists every note, eighty messages, the pages and the posts), and once a check found nothing worth a
// new plan it reads again only when the notes, pages or to-dos moved.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { FeedDesk, type FeedHost } from "./feed.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import type { ToolModel } from "./turn-host.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined, toolModel: () => undefined }));

const NOW = Date.UTC(2026, 9, 1, 7, 0);

/** A feed desk whose memory reads are counted by `said`, which the memory read asks for once each time. */
async function withDesk(
  use: (desk: FeedDesk, rig: { readonly reads: () => number; stamp: string; readonly kv: DurableObjectStorage["kv"] }) => Promise<void>,
): Promise<void> {
  await runInDurableObject(syloStub(env, `feed-learned-${crypto.randomUUID()}`), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    let reads = 0;
    const rig = { reads: () => reads, stamp: "notes:1", kv: state.storage.kv };
    const host: Partial<FeedHost> = {
      storage: state.storage,
      feed: store.feed,
      notes: store.notes,
      pages: store.pages,
      serialize: (task) => task(),
      changed: () => undefined,
      model: () =>
        (async () => {
          throw new Error("no call expected");
        }) as unknown as ToolModel,
      search: () => {
        throw new Error("no search expected");
      },
      ready: () => true,
      wakeAt: () => undefined,
      failed: (error) => {
        throw error;
      },
      now: () => NOW,
      zone: () => "UTC",
      busy: () => false,
      ownName: () => [],
      said: async () => {
        reads += 1;
        return [];
      },
      lately: async () => [],
      memoryStamp: async () => rig.stamp,
    };
    await use(new FeedDesk(host as FeedHost), rig);
  });
}

describe("learned, at a turn's end", () => {
  it("reads nothing of the person's memory when the plan it would redo is from another day", async () => {
    await withDesk(async (desk, { reads, kv }) => {
      // Yesterday's edition was planned knowing nothing of the person, and never replanned.
      kv.put("feed.plan", { day: "2026-09-30", interests: 0, taste: 0, lately: 0, said: 0 });
      await desk.learned();
      await desk.learned();
      await desk.learned();
      expect(reads()).toBe(0);
    });
  });

  it("reads once for today's plan while nothing moved, and again once the notes did", async () => {
    await withDesk(async (desk, rig) => {
      rig.kv.put("feed.plan", { day: "2026-10-01", interests: 0, taste: 0, lately: 0, said: 0 });
      await desk.learned();
      expect(rig.reads()).toBe(1);
      await desk.learned();
      await desk.learned();
      expect(rig.reads()).toBe(1);
      rig.stamp = "notes:2";
      await desk.learned();
      expect(rig.reads()).toBe(2);
    });
  });
});
