// A withdrawal stops a pod app (the hub spec, rule 28; the client protocol, rule 1087): once the head a Sylo reads names the zip an installed Hub app came from, the app has no
// server call, run, view call or key, and is deleted with its keys and grants; a newer unwithdrawn version within the grants replaces it first, with its data kept; a head that has run out
// still withdraws and installs nothing. The seeds are the ones a test key signs, read by the real core, and the desk is the real desk over a scrambling sealer.

import { guardedFetch } from "@sylo/cli/guarded-fetch";
import type { PodStance } from "@sylo/cli/pod-bundles";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { BundlesFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { type HubSeed, readHubSkills, withdrawnEntries } from "../skills/hub.ts";
import { PodDesk } from "./desk.ts";
import type { HubPods } from "./hub-update.ts";
import seeds from "./pod-seeds.fixture.json" with { type: "json" };
import { MapKv, ScramblingSealer } from "./test-rig.ts";

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const NOW = (seeds.v1 as unknown as HubSeed).issued + 86_400_000;
const signal = new AbortController().signal;
const ID = "pod-demo-k7q2m9x4p3";
const LINK = `https://app.sylo.im/hub/page?id=${ID}`;

/** The Hub's pod apps as a head names them, with `zips` the hashes its withdrawals name and `gone` whether the entry is left out of the index for it. */
async function podsOf(name: keyof typeof seeds, options: { zips?: readonly string[]; gone?: boolean; fresh?: boolean } = {}): Promise<HubPods> {
  const read = await readHubSkills(core, seeds[name] as unknown as HubSeed, NOW, "staging");
  if ("ok" in read) {
    throw new Error(read.code);
  }
  const hashes = new Set([...read.withdrawnHashes, ...(options.zips ?? [])]);
  const entries = withdrawnEntries(read);
  return {
    index: read.index,
    others: options.gone === true ? [] : read.others,
    fresh: options.fresh ?? true,
    withdrawn: { hashes, entries: options.gone === true ? new Set([...entries, "pod-demo-k7q2m9x4p3"]) : entries },
  };
}

const zipOf = async (name: keyof typeof seeds): Promise<string> => {
  const pods = await podsOf(name);
  return pods.others.find((each) => each.pod !== undefined)?.pod?.hash as string;
};

/** One person's store across activations: a new desk over the same storage is a Durable Object waking again. */
function person() {
  const kv = new MapKv();
  const sealer = new ScramblingSealer();
  const live = {
    logs: [] as { readonly event: string; readonly fields: Record<string, unknown> }[],
    fetched: [] as string[],
    apps: [] as string[],
    wiped: [] as string[],
    noted: [] as string[],
    hub: undefined as HubPods | undefined,
    removed: "kept" as "kept" | "unreadable",
    files: undefined as Uint8Array | undefined,
  };
  const activate = (): PodDesk =>
    new PodDesk({
      kv,
      sealer,
      now: () => Date.UTC(2026, 10, 18, 12),
      failed: (error) => {
        throw error;
      },
      log: (event, fields) => void live.logs.push({ event, fields }),
      offered: () => true,
      apps: {
        add: async (app) => {
          live.apps.push(app);
          return "kept";
        },
        remove: async () => live.removed,
        seat: () => undefined,
      },
      soul: { current: () => null, apply: async () => true },
      wipeApp: async (app) => void live.wiped.push(app),
      broadcast: () => undefined,
      fetch: guardedFetch({
        fetch: async (url) => {
          live.fetched.push(url);
          return { status: 404, headers: { get: () => null }, body: null };
        },
        timeout: () => AbortSignal.any([]),
        limits: { maxBytes: 4 * 1024 * 1024, timeoutMs: 20_000, maxRedirects: 5 },
      }),
      attachment: async () => (live.files === undefined ? undefined : { ref: { name: "pod-demo.sylo" }, main: live.files }),
      hub: async () => live.hub,
      noted: (app, method) => void live.noted.push(`${app} ${method}`),
    });
  const work = (desk: PodDesk, stance: PodStance = "own") => desk.forWork({ stance: () => stance });
  return { kv, live, activate, work };
}

const itemOf = (desk: PodDesk, id = "pod-demo") => (desk.syncFrame() as BundlesFrame).items.find((each) => each.id === id);

async function installed(world: ReturnType<typeof person>): Promise<PodDesk> {
  world.live.hub = await podsOf("v1");
  const desk = world.activate();
  expect((await world.work(desk).install({ url: LINK }, { replace: false }, signal)).ok).toBe(true);
  expect(desk.grantFromDevice("pod-demo", 1, ["net"])).toBeDefined();
  expect(desk.secretFromDevice("pod-demo", "api", "sekret-key").refused).toBe(false);
  return desk;
}

describe("a head that withdraws the zip an installed Hub app came from", () => {
  it("stops it from the moment it is read and deletes it with its keys, grants and data", async () => {
    const world = person();
    const desk = await installed(world);
    expect(desk.installedApp("pod-demo")).toBeDefined();
    const zip = await zipOf("v1");
    world.live.hub = await podsOf("v1", { zips: [zip], gone: true });
    await desk.refreshHub();
    expect(desk.installedApp("pod-demo")).toBeUndefined();
    expect(itemOf(desk)).toBeUndefined();
    expect(world.live.wiped).toEqual(["a-pod-demo"]);
    expect(desk.secretsFrame("pod-demo").items).toEqual([]);
    expect(desk.grantsFrame().apps).toEqual([]);
  });

  it("runs nothing once it is read, even while its removal cannot be done yet, and is deleted when it can", async () => {
    const world = person();
    const desk = await installed(world);
    world.live.hub = await podsOf("v1", { zips: [await zipOf("v1")], gone: true });
    world.live.removed = "unreadable";
    await expect(desk.refreshHub()).rejects.toThrow();
    expect(itemOf(desk)).toBeDefined();
    // the registry's runnable check: no server code, no manifest, no screen scripts
    expect(desk.installedApp("pod-demo")).toBeUndefined();
    expect(desk.serverCode("pod-demo")).toBeUndefined();
    expect(desk.viewScripts("pod-demo")).toBeUndefined();
    world.live.removed = "kept";
    await desk.refreshHub();
    expect(itemOf(desk)).toBeUndefined();
  });

  it("still runs nothing after the object wakes while the Hub can't be read, until a newer head no longer withdraws it", async () => {
    const world = person();
    await installed(world);
    world.live.hub = await podsOf("v1", { zips: [await zipOf("v1")] });
    world.live.removed = "unreadable";
    await expect(world.activate().refreshHub()).rejects.toThrow();
    world.live.hub = undefined;
    const woken = world.activate();
    await woken.refreshHub();
    expect(itemOf(woken)).toBeDefined();
    expect(woken.installedApp("pod-demo")).toBeUndefined();
    expect(woken.serverCode("pod-demo")).toBeUndefined();
    // What is kept in the clear is the head's public list whole: the withdrawn zip, and nothing that names the person's app.
    const kept = JSON.stringify(world.kv.get("podb.hub.withdrawn"));
    expect(kept).toContain(await zipOf("v1"));
    expect(kept).not.toContain('"pod-demo"');
    // A newer head that withdraws only another version's zip lets it run again, in this object and in the next.
    world.live.hub = await podsOf("withdrawn");
    await woken.refreshHub();
    expect(woken.installedApp("pod-demo")).toBeDefined();
    expect(world.activate().installedApp("pod-demo")).toBeDefined();
  });

  it("is replaced first by a newer version that asks for nothing more, and its keys and data stay", async () => {
    const world = person();
    const desk = await installed(world);
    world.live.hub = await podsOf("v2", { zips: [await zipOf("v1")] });
    await desk.refreshHub();
    expect(itemOf(desk)).toMatchObject({ version: 2 });
    expect(desk.installedApp("pod-demo")).toBeDefined();
    expect(desk.secretsFrame("pod-demo").items).toEqual([expect.objectContaining({ name: "api", set: true })]);
    expect(world.live.wiped).toEqual([]);
  });

  it("is read from a head that has run out, which installs and updates nothing", async () => {
    const world = person();
    const desk = await installed(world);
    world.live.hub = await podsOf("v2", { zips: [await zipOf("v1")], fresh: false });
    await desk.refreshHub();
    expect(itemOf(desk)).toBeUndefined();
    expect(world.live.wiped).toEqual(["a-pod-demo"]);
  });

  it("leaves an app of another version alone when only a later version's zip is withdrawn", async () => {
    const world = person();
    const desk = await installed(world);
    world.live.hub = await podsOf("withdrawn");
    await desk.refreshHub();
    expect(itemOf(desk)).toMatchObject({ version: 1 });
    expect(desk.installedApp("pod-demo")).toBeDefined();
  });
});
