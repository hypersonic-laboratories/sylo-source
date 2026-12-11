import { STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";

import { KeyPageController } from "./controller.ts";
import { FakeKeyPage, type Step } from "./fake-key-page.ts";
import { KeyFrameClient } from "./key-frame.ts";
import { lockedKeyPage } from "./locked-keys.ts";

const ORIGIN = STAGING_KEY_PAGE;
const HELD = { lock: "AAAAAAAAAAAAAAAAAAAAAA", kid: "AAAAAAAAAAAAAAAAAAAAAA", ls: "AAAA" };

async function setup(state: "locked" | "unlocked", script: Record<string, Step> = {}) {
  const page = new FakeKeyPage({ origin: ORIGIN, state, script });
  const client = new KeyFrameClient({ origin: ORIGIN, hub: page.hub });
  client.attach(page.window);
  const controller = new KeyPageController({ client, platform: async () => ({ platformAuthenticator: true, prf: true }), label: () => "Chrome on macOS" });
  await controller.start();
  return { page, controller, keys: lockedKeyPage({ client, controller }) };
}

describe("Locked's ceremonies on the key page", () => {
  it("raise the panel while the page's sheet is pending, for the opening, a statement and a keep", async () => {
    const { page, controller, keys } = await setup("unlocked", { locked_open: "hold", locked_sign: "hold", locked_keep: "hold" });
    const opening = keys.lockedOpen();
    expect(controller.getView().panel).toBe("locked");
    page.settle("locked_open", { state: "unlocked", held: HELD });
    await opening;
    expect(controller.getView().panel).toBeUndefined();
    const signing = keys.lockedSign({ kind: "put", lock: HELD.lock, kid: HELD.kid, items: [], nbf: 0, exp: 1 });
    expect(controller.getView().panel).toBe("locked");
    page.settle("locked_sign", { state: "unlocked", statement: "AAAA" });
    await signing;
    const keeping = keys.lockedKeep(HELD);
    expect(controller.getView().panel).toBe("locked");
    page.settle("locked_keep", { state: "unlocked" });
    await keeping;
    expect(controller.getView().panel).toBeUndefined();
  });

  it("keep the panel up until the last of two ceremonies at once ends", async () => {
    const { page, controller, keys } = await setup("unlocked", { locked_sign: "hold", locked_keep: "hold" });
    const signing = keys.lockedSign({ kind: "put", lock: HELD.lock, kid: HELD.kid, items: [], nbf: 0, exp: 1 });
    const keeping = keys.lockedKeep(HELD);
    page.settle("locked_sign", { state: "unlocked", statement: "AAAA" });
    await signing;
    expect(controller.getView().panel).toBe("locked");
    page.settle("locked_keep", { state: "unlocked" });
    await keeping;
    expect(controller.getView().panel).toBeUndefined();
  });

  it("unlock a locked key page first inside the same ceremony, with the panel up throughout, and open after it", async () => {
    const { page, controller, keys } = await setup("locked", { unlock: "hold", locked_open: "hold" });
    const opening = keys.lockedOpen();
    expect(controller.getView().panel).toBe("locked");
    expect(page.received.map((request) => request.op)).toEqual(["status", "unlock"]);
    page.settle("unlock", { state: "unlocked" });
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.getView()).toMatchObject({ state: "unlocked", panel: "locked" });
    expect(page.received.map((request) => request.op)).toEqual(["status", "unlock", "locked_open"]);
    page.settle("locked_open", { state: "unlocked", held: HELD });
    expect(await opening).toMatchObject({ ok: true });
    expect(controller.getView().panel).toBeUndefined();
  });

  it("stop at a failed unlock without asking for the opening, and give its code", async () => {
    const { page, keys } = await setup("locked", { unlock: { code: "cancelled" } });
    expect(await keys.lockedOpen()).toMatchObject({ ok: false, code: "cancelled" });
    expect(page.received.some((request) => request.op === "locked_open")).toBe(false);
  });
});
