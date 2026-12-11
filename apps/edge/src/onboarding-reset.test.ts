// Starting the guided start over, for a dev or staging user (`POST /dev/onboarding-reset`): what it clears and what it leaves, and that
// production does not have it, in the route and in the object.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { GUIDE_PAGES } from "@sylo/mepedia/seed-guide";
import { ONBOARDING_MINOR } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import worker, { type EdgeEnv } from "./main.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const USERS = ["ona", "pim", "quin", "rae", "sol"] as const;
type User = (typeof USERS)[number];
const tokenOf = (userId: User): string => `${userId}-onboarding-reset-token`.padEnd(36, "0");
const DEV_TOKENS = JSON.stringify(Object.fromEntries(USERS.map((userId) => [tokenOf(userId), userId])));

function edgeEnv(overrides: Partial<EdgeEnv> = {}): EdgeEnv {
  return { ...env, DEV_TOKENS, ...overrides };
}

function resetRequest(authorization?: string, method = "POST"): Request {
  return new Request("https://edge.example.com/dev/onboarding-reset", { method, ...(authorization === undefined ? {} : { headers: { authorization } }) });
}

const texts = (device: Device): string[] => device.arrivals.flatMap(({ frame }) => (frame.type === "message" && frame.from === "sylo" ? [frame.text] : []));

/** A user who was greeted at minor 24, wrote a message and kept a note: so they have a conversation and notes to keep. */
async function greeted(userId: User): Promise<Device> {
  const device = await connect(userId);
  await device.open(0, ONBOARDING_MINOR);
  device.send({ type: "profile", name: "Maple", character: "hedgehog" });
  await device.until((frame) => frame.type === "profile");
  device.send({ type: "greet", opId: "greet-1" });
  await device.until((frame) => frame.type === "message" && frame.text.includes("Connect"));
  device.send({ type: "note_add", opId: "n-1", text: "Allergic to penicillin" });
  await device.until((frame) => frame.type === "note_result" && frame.opId === "n-1");
  return device;
}

function kept(userId: User, key: string): Promise<unknown> {
  return runInDurableObject(syloStub(env, userId), (_instance, state) => state.storage.kv.get(key));
}

describe("starting the guided start over", () => {
  it("says the opening again in the conversation as it stands, tells every device, and clears nothing but the two markers", async () => {
    const device = await greeted("ona");
    const before = texts(device);
    expect(before).toHaveLength(3);
    const response = await worker.fetch(resetRequest(`Bearer ${tokenOf("ona")}`), edgeEnv());
    expect(response.status).toBe(204);
    await vi.waitFor(() => expect(texts(device)).toHaveLength(6));
    expect(texts(device).slice(3)).toEqual(before);
    const markers = device.arrivals.flatMap(({ frame }) => (frame.type === "onboarding" ? [frame] : []));
    expect(markers.at(-1)).toEqual({ type: "onboarding", email: "asked", import: "open" });
    // The conversation, the note and the profile stay, and the notes the seed of the first two pages kept with them.
    const notes = await runInDurableObject(syloStub(env, "ona"), (_instance, state) =>
      new PlainStore(state.storage, "local").notes.list({ limit: 100, offset: 0 }),
    );
    expect(notes.map((note) => note.text)).toContain("Allergic to penicillin");
    // The person's note and the seed's five, and the notes of the guide page (what Sylo is) every Mepedia starts with.
    expect(notes).toHaveLength(6 + GUIDE_PAGES.reduce((count, guide) => count + Object.keys(guide.notes).length, 0));
    const synced = await (await connect("ona")).open(0, ONBOARDING_MINOR);
    expect(synced.filter((frame) => frame.type === "message")).toHaveLength(6);
    expect(synced.find((frame) => frame.type === "profile")).toMatchObject({ name: "Maple" });
    // The greeting is as for a person never asked one for, and the start is under a second set of ids.
    expect(await kept("ona", "greeting")).toBeUndefined();
    // (the marker also keeps the place step the start now has, after these four)
    expect(((await kept("ona", "onboarding")) as unknown[]).slice(0, 4)).toEqual(["asked", "open", [], 2]);
    // It can be done again.
    expect((await worker.fetch(resetRequest(`Bearer ${tokenOf("ona")}`), edgeEnv())).status).toBe(204);
    await vi.waitFor(() => expect(texts(device)).toHaveLength(9));
  });

  it("works for a person who never asked for it, and answers a skip afterwards", async () => {
    const device = await connect("pim");
    await device.open(0, ONBOARDING_MINOR);
    device.send({ type: "profile", name: "Maple", character: "hedgehog" });
    await device.until((frame) => frame.type === "profile");
    expect((await worker.fetch(resetRequest(`Bearer ${tokenOf("pim")}`), edgeEnv())).status).toBe(204);
    await device.until((frame) => frame.type === "message" && frame.text.includes("Connect"));
    device.send({ type: "onboarding_answer", opId: "skip-1", step: "email", answer: "skip" });
    expect((await device.until((frame) => frame.type === "onboarding_result")).frame).toEqual({ type: "onboarding_result", opId: "skip-1", outcome: "done" });
  });

  it("takes only a POST with a good dev token", async () => {
    await greeted("quin");
    const token = tokenOf("quin");
    for (const authorization of [undefined, "", "Bearer", `Bearer ${token.slice(0, -1)}`, `bearer ${token}`, `Basic ${token}`]) {
      const response = await worker.fetch(resetRequest(authorization), edgeEnv());
      expect(response.status).toBe(401);
    }
    const got = await worker.fetch(resetRequest(`Bearer ${token}`, "GET"), edgeEnv());
    expect(got.status).toBe(405);
    expect(got.headers.get("allow")).toBe("POST");
    expect(await kept("quin", "onboarding")).toEqual(["asked", "open", [], 1]);
  });

  it("doesn't exist in production, or anywhere it can't tell where it runs, even with dev tokens bound: nothing is cleared", async () => {
    const device = await greeted("rae");
    const { SYLO_ENV: _known, ...unmarked } = edgeEnv();
    for (const deployment of [edgeEnv({ SYLO_ENV: "production" }), edgeEnv({ SYLO_ENV: "Production" }), edgeEnv({ SYLO_ENV: "development" }), unmarked]) {
      const response = await worker.fetch(resetRequest(`Bearer ${tokenOf("rae")}`), deployment);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("Not found\n");
    }
    expect(texts(device)).toHaveLength(3);
    expect(await kept("rae", "onboarding")).toEqual(["asked", "open", [], 1]);
    expect(await kept("rae", "greeting")).toEqual(["settled", 0]);
  });

  it("is refused by the object itself in production, and for a name that isn't its own, so the refusal doesn't rest on the route", async () => {
    await greeted("sol");
    const stub = syloStub(env, "sol");
    expect(await stub.restartOnboardingForDev("rae")).toBe("refused");
    // The object reads where it runs from its own environment: a production one refuses its own name too.
    const production = await runInDurableObject(stub, async (instance) => {
      const mutable = instance as unknown as { env: { SYLO_ENV?: string } };
      const was = mutable.env.SYLO_ENV;
      mutable.env = { ...mutable.env, SYLO_ENV: "production" };
      try {
        return await instance.restartOnboardingForDev("sol");
      } finally {
        mutable.env = { ...mutable.env, ...(was === undefined ? {} : { SYLO_ENV: was }) };
      }
    });
    expect(production).toBe("refused");
    expect(await kept("sol", "onboarding")).toEqual(["asked", "open", [], 1]);
    expect(await kept("sol", "greeting")).toEqual(["settled", 0]);
  });
});
