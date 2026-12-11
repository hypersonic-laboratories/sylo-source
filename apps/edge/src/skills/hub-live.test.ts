// The live Hub (the hub spec, rules 1 to 8) as a Sylo reads it: the head fetched at most every 5 minutes, checked exactly as the seed is (the real core, the seeds a test key signs),
// never below the floor a person's Sylo holds, an expired head kept, the seed when nothing better can be had, and no state of any person in the shared cache.
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { beforeEach, describe, expect, it } from "vitest";
import seeds from "../pod-bundles/pod-seeds.fixture.json" with { type: "json" };
import type { HubSource } from "../services/hub.ts";
import { type HubSeed, readHubSkills } from "./hub.ts";
import heads from "./hub-live.fixture.json" with { type: "json" };
import { forgetHubLive, HUB_LIVE_WINDOW_MS, type HubFloor, HubLive } from "./hub-live.ts";

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const seedOf = (name: keyof typeof seeds): HubSeed => seeds[name] as unknown as HubSeed;
/** A publication of a test Hub: the index and files of a fixture seed under a head with its own sequence number, signed by the same test key (`pnpm`-free: the fixture is made with `signHead` of apps/hub). */
const pub = (label: keyof typeof heads): HubSeed => ({ ...seedOf(heads[label].base as keyof typeof seeds), head: heads[label].head });
const ISSUED = seedOf("v1").issued;
const DAY = 86_400_000;
const bytesOf = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

/** A Hub host serving what `published` says, counting what is asked of it. */
function host(published: () => HubSeed | undefined) {
  const asked: string[] = [];
  const source: HubSource = {
    environment: "staging",
    get: async (path) => {
      asked.push(path);
      const seed = published();
      if (seed === undefined) {
        return undefined;
      }
      if (path === "head") {
        return bytesOf(seed.head);
      }
      if (path.startsWith("index/")) {
        return new TextEncoder().encode(seed.index.text);
      }
      const blob = seed.blobs[path.slice("blob/".length)];
      return blob === undefined ? undefined : bytesOf(blob);
    },
  };
  return { source, asked };
}

function person(options: { seed?: keyof typeof seeds | HubSeed; published: () => HubSeed | undefined; floor?: HubFloor; now: { at: number } }) {
  const served = host(options.published);
  const held = { floor: options.floor };
  const logs: Record<string, unknown>[] = [];
  const live = new HubLive({
    seed: typeof options.seed === "object" ? options.seed : seedOf(options.seed ?? "v1"),
    source: served.source,
    core: () => core,
    now: () => options.now.at,
    floor: () => held.floor,
    setFloor: (floor) => {
      held.floor = floor;
    },
    log: (_event, fields) => void logs.push(fields),
  });
  return { live, held, logs, ...served };
}

/** The sequence number a seed's head carries, as the core reads it. */
async function seqOf(seed: HubSeed): Promise<number> {
  const read = await readHubSkills(core, seed, ISSUED + DAY, "staging");
  if ("ok" in read) {
    throw new Error(read.code);
  }
  return read.head.seq;
}

describe("the live Hub", () => {
  beforeEach(() => forgetHubLive());

  it("reads a head newer than the seed's, fetching its index and files, and keeps it as the person's floor", async () => {
    const now = { at: ISSUED + DAY };
    const world = person({ published: () => pub("v3s3"), now });
    const material = await world.live.material();
    expect(material?.head).toBe(pub("v3s3").head);
    expect(material?.seq).toBe(await seqOf(pub("v3s3")));
    expect(world.asked[0]).toBe("head");
    expect(world.asked.some((path) => path.startsWith("index/"))).toBe(true);
    expect(world.held.floor?.seq).toBe(await seqOf(pub("v3s3")));
    // What it reads is what a first launch reads of that head: the same version of the app.
    const read = material === undefined ? undefined : await readHubSkills(core, material, now.at, "staging");
    expect(read !== undefined && !("ok" in read) && read.others.map((each) => each.version)).toEqual([3]);
  });

  it("looks again no sooner than 5 minutes after the last look, and then does", async () => {
    const now = { at: ISSUED + DAY };
    let published = pub("v3s3");
    const world = person({ published: () => published, now });
    await world.live.material();
    const headCount = () => world.asked.filter((path) => path === "head").length;
    expect(headCount()).toBe(1);
    now.at += HUB_LIVE_WINDOW_MS - 1000;
    published = pub("v4s4");
    expect((await world.live.material())?.head).toBe(pub("v3s3").head);
    expect(headCount()).toBe(1);
    now.at += 2000;
    expect((await world.live.material())?.head).toBe(pub("v4s4").head);
    expect(headCount()).toBe(2);
  });

  it("refuses a head signed wrongly or another's, and a head below the seed's, and reads the seed", async () => {
    const now = { at: ISSUED + DAY };
    const bad = bytesOf(pub("v3s3").head);
    bad[bad.length - 1] = (bad[bad.length - 1] ?? 0) ^ 1;
    const forged = { ...pub("v3s3"), head: btoa(String.fromCharCode(...bad)) };
    const forgedWorld = person({ seed: "v1", published: () => forged, now });
    expect((await forgedWorld.live.material())?.head).toBe(seedOf("v1").head);
    expect(forgedWorld.logs.some((fields) => fields.ok === false)).toBe(true);
    // A head lower than the build's own is a rollback, not news.
    forgetHubLive();
    const lower = person({ seed: pub("v5s5"), published: () => pub("v3s3"), now });
    expect((await lower.live.material())?.head).toBe(pub("v5s5").head);
    expect(lower.logs).toEqual([{ ok: false, reason: "rolled_back" }]);
  });

  it("never goes below the head this person's Sylo has seen, even from a fresh isolate that holds a lower one", async () => {
    const now = { at: ISSUED + DAY };
    const first = person({ published: () => pub("v5s5"), now });
    expect((await first.live.material())?.head).toBe(pub("v5s5").head);
    const floor = first.held.floor;
    expect(floor).toBeDefined();
    forgetHubLive();
    // A new isolate whose host now serves an older head: the floor refuses it, and nothing is read rather than an older Hub.
    const again = person({ published: () => pub("v3s3"), ...(floor === undefined ? {} : { floor }), now });
    expect(await again.live.material()).toBeUndefined();
    expect(again.held.floor).toEqual(floor);
    // Another person of the same isolate, with no floor, reads the cache the first look made.
    const other = person({ published: () => pub("v3s3"), now });
    expect((await other.live.material())?.head).toBe(pub("v3s3").head);
  });

  it("tells another head of the floor's own sequence number by its bytes", async () => {
    const now = { at: ISSUED + DAY };
    const world = person({ published: () => pub("v3s3"), now });
    const material = await world.live.material();
    expect(material).toBeDefined();
    forgetHubLive();
    const floor = { ...(world.held.floor as HubFloor), head: btoa("another head of the same number") };
    const again = person({ published: () => pub("v3s3"), floor, now });
    expect(await again.live.material()).toBeUndefined();
  });

  it("keeps an expired head and what it withdrew (rule 8), and the freshness is the caller's to read", async () => {
    const now = { at: ISSUED + 200 * DAY };
    const world = person({ seed: "v1", published: () => pub("wd7"), now });
    const material = await world.live.material();
    expect(material?.head).toBe(pub("wd7").head);
    const read = material === undefined ? undefined : await readHubSkills(core, material, now.at, "staging");
    expect(read !== undefined && !("ok" in read) && read.head.expires < now.at).toBe(true);
    expect(read !== undefined && !("ok" in read) && read.withdrawn.length).toBe(1);
  });

  it("keeps what it holds when the host cannot be reached, and reads the seed when it holds nothing", async () => {
    const now = { at: ISSUED + DAY };
    let published: HubSeed | undefined = pub("v3s3");
    const world = person({ published: () => published, now });
    expect((await world.live.material())?.head).toBe(pub("v3s3").head);
    published = undefined;
    now.at += HUB_LIVE_WINDOW_MS + 1;
    expect((await world.live.material())?.head).toBe(pub("v3s3").head);
    forgetHubLive();
    const cold = person({ published: () => undefined, now });
    expect((await cold.live.material())?.head).toBe(seedOf("v1").head);
    expect(cold.held.floor?.seq).toBe(await seqOf(seedOf("v1")));
  });

  // Breaks if a read past the 5 minutes waits on the look again: the turn's first request is built only once the read returns.
  it("reads what it holds at once once the 5 minutes are up, and looks for a newer head behind the read: a Hub that answers in 2 s holds up no read", async () => {
    const now = { at: ISSUED + DAY };
    let published = pub("v3s3");
    let slow = false as boolean;
    let headAnswered = false as boolean;
    const served = host(() => published);
    const source: HubSource = {
      environment: "staging",
      get: async (path, maxBytes, why) => {
        if (slow && path === "head") {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          headAnswered = true;
        }
        return served.source.get(path, maxBytes, why);
      },
    };
    const looks: Promise<unknown>[] = [];
    const floor: { at: HubFloor | undefined } = { at: undefined };
    const live = new HubLive({
      seed: seedOf("v1"),
      source,
      core: () => core,
      now: () => now.at,
      floor: () => floor.at,
      setFloor: (next) => {
        floor.at = next;
      },
      log: () => undefined,
      later: (work) => void looks.push(work),
    });
    expect((await live.material())?.head).toBe(pub("v3s3").head);
    now.at += HUB_LIVE_WINDOW_MS + 1000;
    published = pub("v4s4");
    slow = true;
    const read = await live.material();
    expect(headAnswered).toBe(false);
    expect(read?.head).toBe(pub("v3s3").head);
    // The look the read started finishes on its own, and the next read has what it found.
    expect(looks).toHaveLength(1);
    await Promise.all(looks);
    expect(headAnswered).toBe(true);
    expect((await live.material())?.head).toBe(pub("v4s4").head);
    expect(served.asked.filter((path) => path === "head")).toHaveLength(2);
  });

  it("fetches a file two reads ask for at once only once", async () => {
    const now = { at: ISSUED + DAY };
    const missing = Object.keys(pub("v3s3").blobs).filter((each) => seedOf("v1").blobs[each] === undefined);
    expect(missing.length).toBeGreaterThan(0);
    const hash = missing[0] as string;
    let files = false as boolean;
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const served = host(() => pub("v3s3"));
    const source: HubSource = {
      environment: "staging",
      get: async (path, maxBytes, why) => {
        if (path.startsWith("blob/")) {
          if (!files) {
            return undefined;
          }
          // Both reads are under way before the first fetch answers.
          await answered;
        }
        return served.source.get(path, maxBytes, why);
      },
    };
    const live = new HubLive({
      seed: seedOf("v1"),
      source,
      core: () => core,
      now: () => now.at,
      floor: () => undefined,
      setFloor: () => undefined,
      log: () => undefined,
    });
    // The look's prefetch could not have the files, so a read asks for them.
    const material = await live.material();
    files = true;
    const reads = Promise.all([material?.blob(hash), material?.blob(hash)]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    answer();
    const [first, second] = await reads;
    expect(first).toBeDefined();
    expect(second).toBe(first);
    expect(served.asked.filter((path) => path === `blob/${hash}`)).toHaveLength(1);
  });

  it("holds nothing of any person in the shared cache: one person's floor does not move another's", async () => {
    const now = { at: ISSUED + DAY };
    const a = person({ published: () => pub("v5s5"), now });
    const b = person({ published: () => pub("v5s5"), now });
    await a.live.material();
    expect(a.held.floor).toBeDefined();
    expect(b.held.floor).toBeUndefined();
    await b.live.material();
    // One fetch of the head served both: the cache is the isolate's, the floor each person's own.
    expect(a.asked.filter((path) => path === "head")).toHaveLength(1);
    expect(b.asked).toHaveLength(0);
    expect(b.held.floor).toEqual(a.held.floor);
  });
});
