// Apps installed from the Hub follow it (the hub spec, rule 29; client protocol rule 1087): a newer version that asks for nothing more replaces the installed one with its rows, keys and
// grants kept; one that asks for more waits for the person's OK and is never run before it; only an item installed from this entry is touched; a withdrawn or tampered file is not
// installed; and a Hub already looked at is not looked at again. The seeds are the ones the Hub's build makes and a test key signs (apps/hub/src/pod-seed.test.ts), read by the real
// core, and the desk is the real desk over a scrambling sealer.

import type { AppManifest } from "@sylo/bundle/manifest";
import { writeZip } from "@sylo/bundle/zip";
import { guardedFetch } from "@sylo/cli/guarded-fetch";
import type { PodStance } from "@sylo/cli/pod-bundles";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import type { BundlesFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { type HubSeed, readHubSkills } from "../skills/hub.ts";
import { PodDesk } from "./desk.ts";
import { type HubPods, permissionAdds, updateFromHub } from "./hub-update.ts";
import seeds from "./pod-seeds.fixture.json" with { type: "json" };
import { MapKv, ScramblingSealer } from "./test-rig.ts";

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const NOW = (seeds.v1 as unknown as HubSeed).issued + 86_400_000;
const signal = new AbortController().signal;
const ID = "pod-demo-k7q2m9x4p3";
const LINK = `https://app.sylo.im/hub/page?id=${ID}`;

type SeedName = Exclude<keyof typeof seeds, never>;

async function podsOf(name: SeedName, tamper?: (seed: HubSeed) => HubSeed): Promise<HubPods> {
  const seed = tamper === undefined ? (seeds[name] as unknown as HubSeed) : tamper(seeds[name] as unknown as HubSeed);
  const read = await readHubSkills(core, seed, NOW, "staging");
  if ("ok" in read) {
    throw new Error(read.code);
  }
  return { index: read.index, others: read.others };
}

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
        remove: async () => "kept",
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

const waitFor = <T>(read: () => T): Promise<T> =>
  vi.waitFor(() => {
    const got = read();
    expect(got).toBeTruthy();
    return got;
  });

const itemOf = (desk: PodDesk, id = "pod-demo") => (desk.syncFrame() as BundlesFrame).items.find((each) => each.id === id);
const updates = (world: ReturnType<typeof person>) => world.live.logs.filter((each) => each.event === "podb.update");

/** The person sends the Hub link, and the app is installed from the seed's files with nothing fetched. */
async function installedFromLink(world: ReturnType<typeof person>, name: SeedName = "v1"): Promise<PodDesk> {
  world.live.hub = await podsOf(name);
  const desk = world.activate();
  const done = await world.work(desk).install({ url: LINK }, { replace: false }, signal);
  expect(done.ok).toBe(true);
  expect(world.live.fetched).toEqual([]);
  expect(desk.grantFromDevice("pod-demo", 1, ["net"])).toBeDefined();
  expect(desk.secretFromDevice("pod-demo", "api", "sekret-key").refused).toBe(false);
  return desk;
}

describe("what an update asks for beyond the installed version", () => {
  const manifest = (app: Record<string, unknown>): AppManifest =>
    ({
      sylo: 1,
      kind: "app",
      id: "x",
      version: 1,
      title: "X",
      subtitle: "x",
      description: "x",
      by: "x",
      can: [],
      cannot: [],
      app: { view: "view/index.html", place: "sidebar", ...app },
    }) as unknown as AppManifest;
  const before = manifest({
    capabilities: [{ api: "net", why: "Read a page", origins: ["https://example.com"] }],
    secrets: [{ name: "api", label: "Page key", origins: ["https://example.com"] }],
    server: { entry: "server/index.js", functions: ["read"] },
  });
  const after = (change: Record<string, unknown>) => manifest({ ...(before.kind === "app" ? before.app : {}), ...change });

  it.each([
    [
      "a new capability",
      {
        capabilities: [
          { api: "net", why: "Read a page", origins: ["https://example.com"] },
          { api: "notify", why: "Tell you" },
        ],
      },
      [{ kind: "use", what: "notify" }],
    ],
    [
      "a new origin of a capability",
      { capabilities: [{ api: "net", why: "Read a page", origins: ["https://example.com", "https://other.example.org"] }] },
      [{ kind: "reach", what: "https://other.example.org" }],
    ],
    [
      "a new target for a key",
      { secrets: [{ name: "api", label: "Page key", origins: ["https://example.com", "https://other.example.org"] }] },
      [{ kind: "key", what: "Page key", to: "https://other.example.org" }],
    ],
    [
      "a new key",
      {
        secrets: [
          { name: "api", label: "Page key", origins: ["https://example.com"] },
          { name: "more", label: "More", origins: ["https://example.com"] },
        ],
      },
      [{ kind: "key", what: "More", to: "https://example.com" }],
    ],
    [
      "a key let into a request's body",
      { secrets: [{ name: "api", label: "Page key", origins: ["https://example.com"], body: true }] },
      [{ kind: "keyin", what: "Page key", to: "body" }],
    ],
    [
      "a new schedule",
      { server: { entry: "server/index.js", functions: ["read"], schedule: [{ run: "read", every: "6h" }] } },
      [{ kind: "run", what: "read", to: "every 6h" }],
    ],
    [
      "a new schedule on some days, which it names",
      { server: { entry: "server/index.js", functions: ["read"], schedule: [{ run: "read", at: ["08:00"], days: [1, 5] }] } },
      [{ kind: "run", what: "read", to: "at 08:00 on Mon, Fri" }],
    ],
  ])("is growth: %s", (_what, change, adds) => {
    expect(permissionAdds(before, after(change))).toEqual(adds);
  });

  it("is not growth when only words, code or what is taken away change", () => {
    expect(permissionAdds(before, after({ capabilities: [{ api: "net", why: "Other words", origins: ["https://example.com"] }] }))).toEqual([]);
    expect(permissionAdds(before, after({ capabilities: [], secrets: [] }))).toEqual([]);
    expect(permissionAdds(before, after({ tables: { rows: { fields: { text: { type: "text" } } } }, actions: { list: { says: "x", kind: "read" } } }))).toEqual(
      [],
    );
    expect(permissionAdds(before, before)).toEqual([]);
  });
});

describe("an app installed from a Hub link", () => {
  it("is installed from the signed index with nothing fetched, is from the Hub and is on no list", async () => {
    const world = person();
    const desk = await installedFromLink(world);
    expect(itemOf(desk)).toMatchObject({ id: "pod-demo", version: 1, source: "hub", label: "From the Hub" });
    expect(world.work(desk).list()[0]).toMatchObject({ id: "pod-demo", from: "hub" });
  });

  it("is not installed from a link to an entry the index does not carry, or when the build carries no Hub", async () => {
    const world = person();
    world.live.hub = await podsOf("v1");
    const desk = world.activate();
    await expect(world.work(desk).install({ url: "https://app.sylo.im/hub/page?id=nothing-here" }, { replace: false }, signal)).rejects.toMatchObject({
      error: { code: "not_found" },
    });
    world.live.hub = undefined;
    await expect(world.work(desk).install({ url: LINK }, { replace: false }, signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
    expect(world.live.fetched).toEqual([]);
  });
});

describe("a newer version that asks for nothing more", () => {
  it("replaces the installed one at the next activation, with the keys and grants kept, the old version to go back to and one log line", async () => {
    const world = person();
    await installedFromLink(world);
    world.live.hub = await podsOf("v2");
    const desk = world.activate();
    desk.announce();
    await waitFor(() => itemOf(desk)?.version === 2);
    expect(itemOf(desk)).toMatchObject({ version: 2 });
    expect(itemOf(desk)).not.toHaveProperty("update");
    expect(desk.grantsFrame().apps).toEqual([{ app: "pod-demo", version: 2, capabilities: ["net"] }]);
    expect(desk.secretsFrame("pod-demo").items).toEqual([expect.objectContaining({ name: "api", set: true })]);
    expect(world.live.wiped).toEqual([]);
    expect(updates(world)).toEqual([{ event: "podb.update", fields: expect.objectContaining({ app: "pod-demo", from: 1, to: 2, held: false }) }]);
    expect(world.live.noted).toEqual(["pod-demo hub.updated"]);
    expect(world.work(desk).list()[0]?.note).toMatch(/^Updated from version 1 on 2026-11-18, from the Hub\.$/u);
  });

  it("does not look at a Hub index it has looked at in full, and looks at another one", async () => {
    const world = person();
    await installedFromLink(world);
    const next = await podsOf("v2");
    // the index of the second version is already seen: nothing is looked at, though the app is behind it
    const seen = world.activate();
    await seen.registry.markHubSeen(next.index);
    world.live.hub = next;
    const second = world.activate();
    second.announce();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(itemOf(second)).toMatchObject({ version: 1 });
    expect(updates(world)).toEqual([]);
    // another index is looked at, and once it has been, it is marked seen
    world.live.hub = await podsOf("v7");
    const third = world.activate();
    third.announce();
    await waitFor(() => itemOf(third)?.version === 7);
    await waitFor(() => third.registry.hubSeen() === world.live.hub?.index);
  });
});

describe("a newer version that asks for more", () => {
  it("is stored and named by what it adds, the installed version keeps running, and only the person's OK installs it", async () => {
    const world = person();
    await installedFromLink(world);
    world.live.hub = await podsOf("v3");
    const desk = world.activate();
    desk.announce();
    await waitFor(() => itemOf(desk)?.update !== undefined);
    expect(itemOf(desk)).toMatchObject({
      version: 1,
      update: {
        version: 3,
        adds: [
          { kind: "reach", what: "https://api.example.org" },
          { kind: "key", what: "Page key", to: "https://api.example.org" },
        ],
      },
    });
    // the installed version runs on, naming only the origin the person was shown
    expect(desk.installedApp("pod-demo")?.manifest.app.capabilities[0]?.origins).toEqual(["https://example.com"]);
    expect(updates(world)).toEqual([{ event: "podb.update", fields: expect.objectContaining({ from: 1, to: 3, held: true, adds: 2 }) }]);
    expect(world.work(desk).list()[0]?.note).toMatch(/update to version 3 waits for their OK in the app/iu);
    // a grant that names the installed version installs nothing; one that names a version that does not wait neither
    expect(desk.waitsFor("pod-demo", 1)).toBe(false);
    expect(await desk.promote("pod-demo", 2)).toBe(false);
    expect(itemOf(desk)?.version).toBe(1);
    // the person's OK names the waiting version: it is installed, and the grant is kept for it
    expect(desk.waitsFor("pod-demo", 3)).toBe(true);
    expect(await desk.promote("pod-demo", 3)).toBe(true);
    expect(desk.installedApp("pod-demo")?.manifest.app.capabilities[0]?.origins).toEqual(["https://example.com", "https://api.example.org"]);
    expect(itemOf(desk)).toMatchObject({ version: 3 });
    expect(itemOf(desk)).not.toHaveProperty("update");
    // a set that names a capability the installed version does not is refused whole, and cut to what it names for the grant of an update
    // (net is not held in between: the version names an origin the person was not shown, so its grant is cut to nothing until they allow it)
    desk.grantFromDevice("pod-demo", 3, ["net", "notify"]);
    expect(desk.grantsFrame().apps).toEqual([]);
    desk.grantFromDevice("pod-demo", 3, ["net", "notify"], [], undefined, true);
    expect(desk.grantsFrame().apps).toEqual([{ app: "pod-demo", version: 3, capabilities: ["net"] }]);
    expect(desk.secretsFrame("pod-demo").items).toEqual([expect.objectContaining({ name: "api", set: true })]);
  });

  it("is never run without the OK: the installed manifest is the shown one, and a grant that names the newer version keeps nothing before it is installed", async () => {
    const world = person();
    await installedFromLink(world);
    world.live.hub = await podsOf("v3");
    const desk = world.activate();
    desk.announce();
    await waitFor(() => itemOf(desk)?.update !== undefined);
    desk.grantFromDevice("pod-demo", 3, ["net"]);
    expect(desk.grantsFrame().apps).toEqual([{ app: "pod-demo", version: 1, capabilities: ["net"] }]);
    expect(desk.installedApp("pod-demo")).toMatchObject({ version: 1 });
  });

  it("is replaced by a newer one that asks for more, and dropped by a newer one that asks for nothing beyond the installed version", async () => {
    const world = person();
    await installedFromLink(world);
    world.live.hub = await podsOf("v3");
    const waiting = world.activate();
    waiting.announce();
    await waitFor(() => itemOf(waiting)?.update !== undefined);
    world.live.hub = await podsOf("v5");
    const next = world.activate();
    next.announce();
    await waitFor(() => itemOf(next)?.update?.version === 5);
    expect(itemOf(next)?.update?.adds.map((add) => add.kind)).toEqual(["use", "run"]);
    // a version past both that asks for nothing beyond version 1 installs at once and takes the waiting one away
    world.live.hub = await podsOf("v7");
    const last = world.activate();
    last.announce();
    await waitFor(() => itemOf(last)?.version === 7);
    expect(itemOf(last)).not.toHaveProperty("update");
  });
});

describe("an app the Hub did not install", () => {
  it("is untouched by the Hub's updates, whatever its id", async () => {
    const world = person();
    world.live.hub = await podsOf("v1");
    world.live.files = await writeZip(world.live.hub.others.find((each) => each.id === ID)?.pod?.files ?? {}, { stored: true });
    const desk = world.activate();
    expect((await world.work(desk).install({ file: "att" }, { replace: false }, signal)).ok).toBe(true);
    expect(itemOf(desk)).toMatchObject({ version: 1, source: "file" });
    world.live.hub = await podsOf("v2");
    const next = world.activate();
    next.announce();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(itemOf(next)).toMatchObject({ version: 1, source: "file" });
    expect(updates(world)).toEqual([]);
  });

  it("is not changed by a withdrawn file or a file that does not hash to its name", async () => {
    const world = person();
    await installedFromLink(world);
    world.live.hub = await podsOf("withdrawn");
    const withdrawn = world.activate();
    withdrawn.announce();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(itemOf(withdrawn)).toMatchObject({ version: 1 });
    world.live.hub = await podsOf("v2", (seed) => {
      const hash = (JSON.parse(seed.index.text) as { entries: { pod: string }[] }).entries[0]?.pod as string;
      return { ...seed, blobs: { ...seed.blobs, [hash]: (seed.blobs[hash] as string).replace(/.{4}$/u, "AAAA") } };
    });
    const tampered = world.activate();
    tampered.announce();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(itemOf(tampered)).toMatchObject({ version: 1 });
    expect(updates(world)).toEqual([]);
  });
});

describe("going back", () => {
  it("swaps with the version the update replaced, keeps what it kept, and is not undone by the next pass", async () => {
    const world = person();
    await installedFromLink(world);
    world.live.hub = await podsOf("v2");
    const updated = world.activate();
    updated.announce();
    await waitFor(() => itemOf(updated)?.version === 2);
    const back = await world.work(updated).back("pod-demo");
    expect(back).toMatchObject({ id: "pod-demo", version: 1 });
    expect(itemOf(updated)).toMatchObject({ version: 1 });
    expect(updated.secretsFrame("pod-demo").items).toEqual([expect.objectContaining({ name: "api", set: true })]);
    expect(world.work(updated).list()[0]?.note).toMatch(/^Went back from version 2 on 2026-11-18\.$/u);
    // a pass over the same version of the Hub, from an index not looked at before, leaves version 1 alone: the person left version 2
    const again = await updateFromHub({
      registry: updated.registry,
      pods: async () => world.live.hub,
      installed: (id) => updated.installedApp(id)?.manifest,
      noted: () => undefined,
      log: () => undefined,
    });
    expect(again).toBe(true);
    expect(itemOf(updated)).toMatchObject({ version: 1 });
    const next = world.activate();
    next.announce();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(itemOf(next)).toMatchObject({ version: 1 });
    // going back again goes forward to the version left
    expect(await world.work(next).back("pod-demo")).toMatchObject({ version: 2 });
  });

  it("is refused for an app that was never updated", async () => {
    const world = person();
    const desk = await installedFromLink(world);
    await expect(world.work(desk).back("pod-demo")).rejects.toMatchObject({ error: { code: "not_found" } });
    expect(itemOf(desk)?.version).toBe(1);
  });
});
