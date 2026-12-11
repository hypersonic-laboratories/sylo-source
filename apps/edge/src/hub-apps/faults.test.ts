// The staging queue of storage faults for Hub apps (`faults.ts`): a refusal is answered before the store is touched, for the next N calls of one app and no other, and the wrappers
// leave a call alone when no fault is queued or there is no queue (production).
import { describe, expect, it } from "vitest";
import { refusalOf } from "../files/storage-refusal.ts";
import { AppFaults, faulted, faultedFiles, faultedKv, MAX_FAULT_APPS, MAX_FAULTS_PER_APP } from "./faults.ts";
import { type FilesApi, type KvApi, SyloError } from "./sandbox.ts";

const FULL = refusalOf("full");

describe("the queue", () => {
  it("faults.queue: refuses the next N calls of one app, in order, then stops, and no other app's", () => {
    const faults = new AppFaults();
    expect(faults.arm("alpha", FULL, 2)).toBe("armed");
    expect(faults.pending("alpha")).toBe(2);
    expect(faults.take("beta")).toBeUndefined();
    expect(faults.take("alpha")).toEqual(FULL);
    expect(faults.pending("alpha")).toBe(1);
    expect(faults.take("alpha")).toEqual(FULL);
    expect(faults.take("alpha")).toBeUndefined();
    expect(faults.pending("alpha")).toBe(0);
  });

  it("holds a fault for an app until it is replaced or cleared, and bounds the count and the apps", () => {
    const faults = new AppFaults();
    faults.arm("alpha", FULL, 5);
    faults.arm("alpha", refusalOf("not_found"), 1_000);
    expect(faults.pending("alpha")).toBe(MAX_FAULTS_PER_APP);
    expect(faults.take("alpha")).toEqual({ code: "not_found" });
    faults.clear("alpha");
    expect(faults.pending("alpha")).toBe(0);
    for (let n = 0; n < MAX_FAULT_APPS; n++) {
      expect(faults.arm(`app-${n}`, FULL, 1)).toBe("armed");
    }
    expect(faults.arm("one-too-many", FULL, 1)).toBe("full");
    // An app that already holds a queue can be rearmed when the table is full.
    expect(faults.arm("app-0", FULL, 3)).toBe("armed");
    faults.clear();
    expect(faults.pending("app-0")).toBe(0);
  });
});

describe("the wrappers", () => {
  const kv: KvApi = { get: async () => "stored", set: async () => undefined, delete: async () => undefined, list: async () => ["k"] };
  const files: FilesApi = {
    put: async () => "id",
    read: async () => ({ id: "id", name: "n", type: "text/plain", size: 1, at: 1, bytes: new Uint8Array(1) }),
    list: async () => [],
    remove: async () => undefined,
    given: async () => [],
  };

  it("faults.wrap: a queued fault is a SyloError of its refusal before the store is touched, and then calls go on as they were", async () => {
    const faults = new AppFaults();
    let touched = 0;
    const counted: KvApi = {
      ...kv,
      set: async () => {
        touched += 1;
      },
    };
    faults.arm("alpha", refusalOf("app_room"), 1);
    const wrapped = faultedKv(counted, faults, "alpha");
    const error = await wrapped.set("k", "v").catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(SyloError);
    expect(error).toMatchObject({ code: "drive_full", message: "drive_full", where: "app" });
    expect(touched).toBe(0);
    await wrapped.set("k", "v");
    expect(touched).toBe(1);
  });

  it("faults.wrap: every storage call of kv and files takes one fault, each with its own words", async () => {
    const faults = new AppFaults();
    faults.arm("alpha", refusalOf("too_large", { limit: 123 }), 9);
    const saved = faultedKv(kv, faults, "alpha");
    const kept = faultedFiles(files, faults, "alpha");
    const calls = [
      () => saved.get("k"),
      () => saved.set("k", "v"),
      () => saved.delete("k"),
      () => saved.list(),
      () => kept.put(new Uint8Array(1)),
      () => kept.read("id"),
      () => kept.list(),
      () => kept.remove("id"),
      () => kept.given(),
    ];
    for (const call of calls) {
      await expect(call()).rejects.toMatchObject({ code: "too_large", limit: 123 });
    }
    expect(faults.pending("alpha")).toBe(0);
    expect(await saved.get("k")).toBe("stored");
  });

  it("faults.production: with no queue, as in production, a call is made as it always was", async () => {
    expect(await faultedKv(kv, undefined, "alpha").get("k")).toBe("stored");
    expect(await faulted(undefined, "alpha", async () => 7)).toBe(7);
  });
});
