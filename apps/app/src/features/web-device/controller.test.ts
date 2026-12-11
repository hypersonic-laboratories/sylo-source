import { STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";

import { KeyPageController } from "./controller.ts";
import { FakeKeyPage, type Step } from "./fake-key-page.ts";
import { KeyFrameClient } from "./key-frame.ts";

const ORIGIN = STAGING_KEY_PAGE;
const NOW = 1_700_000_000_000;
const MONTH = 30 * 24 * 60 * 60 * 1000;

async function setup(
  state: "empty" | "locked" | "unlocked",
  script: Record<string, Step> = {},
  platform = { platformAuthenticator: true, prf: true as boolean | undefined },
) {
  const page = new FakeKeyPage({ origin: ORIGIN, state, script });
  const client = new KeyFrameClient({ origin: ORIGIN, hub: page.hub });
  client.attach(page.window);
  const controller = new KeyPageController({ client, platform: async () => platform, label: () => "Chrome on macOS", now: () => NOW });
  controller.setCompanion(NOW + MONTH);
  await controller.start();
  return { page, controller };
}

describe("the key page controller", () => {
  it("offers the set-up on an empty key page and shows the panel for the whole join", async () => {
    const { page, controller } = await setup("empty", { join: "hold" });
    expect(controller.getView()).toEqual({ state: "empty", offer: true, panel: undefined, problem: undefined, outdated: false });
    const joined = controller.join();
    expect(controller.getView().panel).toBe("join");
    expect(page.received.at(-1)).toMatchObject({ op: "join", label: "Chrome on macOS" });
    page.push("joining");
    expect(controller.getView()).toMatchObject({ state: "joining", offer: true, panel: "join" });
    page.settle("join", { state: "locked", device: "AAAA" });
    await joined;
    expect(controller.getView()).toEqual({ state: "locked", offer: false, panel: undefined, problem: undefined, outdated: false });
  });

  it("says why a join did not happen, in the words of the design, and offers again", async () => {
    const cases: [string, string | undefined][] = [
      ["no_prf", "This computer can't keep your logins. Sylo still works here as before."],
      ["unsupported", "This computer can't keep your logins. Sylo still works here as before."],
      ["declined", "Not approved on your phone."],
      ["expired", "The code ran out. Try again."],
      ["refused", "Your phone couldn't add this computer. You may have four already: remove one in Devices on your phone."],
      ["unsigned", "Not available on this computer yet."],
      ["offline", "No connection. Try again."],
      ["cancelled", undefined],
    ];
    for (const [code, words] of cases) {
      const { controller } = await setup("empty", { join: { code: code as never } });
      await controller.join();
      expect(controller.getView().problem, code).toBe(words);
      expect(controller.getView().panel, code).toBeUndefined();
      expect(controller.getView().offer, code).toBe(true);
    }
  });

  // not_offered_without_prf, end to end
  it("offers nothing where this computer cannot make a device, and a join asked anyway sends nothing", async () => {
    for (const platform of [
      { platformAuthenticator: false, prf: true },
      { platformAuthenticator: true, prf: false },
    ]) {
      const { page, controller } = await setup("empty", {}, platform);
      expect(controller.getView().offer).toBe(false);
      await controller.join();
      expect(page.received.filter((request) => request.op === "join")).toEqual([]);
    }
    const shared = await setup("empty");
    shared.controller.setCompanion(NOW + 60 * 60 * 1000);
    expect(shared.controller.getView().offer).toBe(false);
  });

  it("unlocks a locked computer under the panel and reports the unlocked state", async () => {
    const { page, controller } = await setup("locked", { unlock: "hold" });
    const unlocking = controller.unlock();
    expect(controller.getView().panel).toBe("unlock");
    page.settle("unlock", { state: "unlocked" });
    await unlocking;
    expect(controller.getView()).toMatchObject({ state: "unlocked", panel: undefined, problem: undefined });
    await controller.lock();
    expect(controller.getView().state).toBe("unlocked");
    page.push("locked");
    expect(controller.getView().state).toBe("locked");
  });

  it("closes the panel at once on Cancel and tells the key page", async () => {
    const { page, controller } = await setup("locked", { unlock: "hold" });
    void controller.unlock();
    await controller.cancel();
    expect(controller.getView().panel).toBeUndefined();
    expect(page.received.at(-1)?.op).toBe("cancel");
  });

  it("says nothing when the person closed an unlock, and a plain line when it failed", async () => {
    const closed = await setup("locked", { unlock: { code: "cancelled" } });
    await closed.controller.unlock();
    expect(closed.controller.getView().problem).toBeUndefined();
    const failed = await setup("locked", { unlock: { code: "wrong_passkey" } });
    await failed.controller.unlock();
    expect(failed.controller.getView().problem).toBe("Couldn't unlock this computer. Try again.");
  });

  // signin_while_locked_runs_unlock_then_signin_with_the_panel_up
  it("signs in on an unlocked key page under the panel, naming only the run, and closes the panel when the page ends it", async () => {
    const { page, controller } = await setup("unlocked", { signin: "hold" });
    const signing = controller.signin("run-1");
    expect(controller.getView().panel).toBe("signin");
    expect(page.received.at(-1)).toEqual({ v: 1, id: expect.any(String), op: "signin", run: "run-1" });
    page.settle("signin", { state: "unlocked" });
    await signing;
    expect(controller.getView()).toMatchObject({ state: "unlocked", panel: undefined, problem: undefined, outdated: false });
  });

  it("unlocks a locked key page first and then signs in, with the panel up throughout", async () => {
    const { page, controller } = await setup("locked", { unlock: "hold", signin: "hold" });
    const signing = controller.signin("run-1");
    expect(controller.getView().panel).toBe("signin");
    expect(page.received.map((request) => request.op)).toEqual(["status", "unlock"]);
    page.settle("unlock", { state: "unlocked" });
    await Promise.resolve();
    await Promise.resolve();
    // between the two the panel stays up, and the sign-in op is already asked
    expect(controller.getView()).toMatchObject({ state: "unlocked", panel: "signin" });
    expect(page.received.map((request) => request.op)).toEqual(["status", "unlock", "signin"]);
    page.settle("signin", { state: "unlocked" });
    await signing;
    expect(controller.getView().panel).toBeUndefined();
  });

  it("stops at a failed unlock without asking for the sign-in, and says so as an unlock does", async () => {
    const { page, controller } = await setup("locked", { unlock: { code: "wrong_passkey" } });
    await controller.signin("run-1");
    expect(page.received.some((request) => request.op === "signin")).toBe(false);
    expect(controller.getView()).toMatchObject({ panel: undefined, problem: "Couldn't unlock this computer. Try again." });
    const closed = await setup("locked", { unlock: { code: "cancelled" } });
    await closed.controller.signin("run-1");
    expect(closed.page.received.some((request) => request.op === "signin")).toBe(false);
    expect(closed.controller.getView().problem).toBeUndefined();
  });

  // old_key_page_bad_request_gives_the_update_words
  it("remembers an older key page that does not know the op (bad_request), and nothing else it answers", async () => {
    const old = await setup("unlocked", { signin: { code: "bad_request" } });
    await old.controller.signin("run-1");
    expect(old.controller.getView()).toMatchObject({ panel: undefined, outdated: true });
    for (const code of ["none", "level", "cancelled", "locked", "unreachable"] as const) {
      const { controller } = await setup("unlocked", { signin: { code } });
      await controller.signin("run-1");
      expect(controller.getView(), code).toMatchObject({ panel: undefined, outdated: false });
    }
  });

  it("asks nothing of a key page that is not set up, while another sheet is up, or for a run that is not a run id", async () => {
    const empty = await setup("empty");
    await empty.controller.signin("run-1");
    expect(empty.page.received.some((request) => request.op === "signin")).toBe(false);
    const { page, controller } = await setup("unlocked", { signin: "hold" });
    void controller.signin("run-1");
    await controller.signin("run-2");
    expect(page.received.filter((request) => request.op === "signin")).toHaveLength(1);
    const bad = await setup("unlocked");
    await bad.controller.signin("run 1; <x>");
    expect(bad.page.received.some((request) => request.op === "signin")).toBe(false);
    expect(bad.controller.getView().outdated).toBe(false);
  });

  it("ends a pending sign-in on Cancel and tells the key page", async () => {
    const { page, controller } = await setup("unlocked", { signin: "hold" });
    void controller.signin("run-1");
    await controller.cancel();
    expect(controller.getView().panel).toBeUndefined();
    expect(page.received.at(-1)?.op).toBe("cancel");
  });

  it("passes the person's input on only while unlocked", async () => {
    const locked = await setup("locked");
    locked.controller.touch();
    expect(locked.page.received.some((request) => request.op === "touch")).toBe(false);
    const open = await setup("unlocked");
    open.controller.touch();
    expect(open.page.received.some((request) => request.op === "touch")).toBe(true);
  });
});
