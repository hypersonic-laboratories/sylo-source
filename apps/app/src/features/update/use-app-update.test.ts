// The window's one update store: one poller however many screens show the update, and one press of Restart that the banner, the Settings row and
// About all show, from the press until the window goes or the app says it came to nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { UpdateStatus } from "@/core/desktop/hands-commands";

const app = vi.hoisted(() => ({
  status: { state: "ready", version: "1.4.1" } as UpdateStatus | undefined,
  reads: 0,
  presses: 0,
  answer: { ok: true, waiting: true } as { ok: true; waiting: boolean } | { ok: false; code: "unavailable" },
}));

vi.mock("@/core/desktop/app", () => ({
  readAppUpdate: async () => {
    app.reads += 1;
    return app.status;
  },
  installAppUpdate: async () => {
    app.presses += 1;
    return app.answer;
  },
  openAppDownload: async () => ({ ok: true }),
}));
vi.mock("@/core/desktop/native-errors", () => ({ reportUpdateFailure: () => {} }));

type Store = typeof import("./use-app-update");

async function fresh(): Promise<Store> {
  vi.resetModules();
  return import("./use-app-update");
}

/** Lets the store's pending reads settle. */
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  app.status = { state: "ready", version: "1.4.1" };
  app.reads = 0;
  app.presses = 0;
  app.answer = { ok: true, waiting: true };
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the window's update store", () => {
  it("asks the app once for every screen showing the update", async () => {
    const store = await fresh();
    const banner = store.watchAppUpdate(() => {});
    const row = store.watchAppUpdate(() => {});
    await settle();
    expect(app.reads).toBe(1);
    expect(store.appUpdateView().status).toEqual({ state: "ready", version: "1.4.1" });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(app.reads, "one poller, not one per screen").toBe(2);
    banner();
    row();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(app.reads, "none once nothing shows it").toBe(2);
  });

  it("keeps a press under way on every screen while the app hasn't caught up, and a second press asks nothing", async () => {
    const store = await fresh();
    const stop = store.watchAppUpdate(() => {});
    await settle();
    await store.pressUpdate("restart");
    expect(store.appUpdateView().status, "the app still reads ready: shown as under way, no Restart").toEqual({ state: "restarting", version: "1.4.1" });
    await store.pressUpdate("restart");
    expect(app.presses).toBe(1);
    app.status = { state: "waiting", version: "1.4.1", on: "sylo" };
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.appUpdateView().status).toEqual({ state: "waiting", version: "1.4.1", on: "sylo" });
    app.status = { state: "restarting", version: "1.4.1" };
    await vi.advanceTimersByTimeAsync(60_000);
    expect(store.appUpdateView().status).toEqual({ state: "restarting", version: "1.4.1" });
    await store.pressUpdate("restart");
    expect(app.presses, "still one press").toBe(1);
    stop();
  });

  it("says a press found nothing to install, then shows nothing", async () => {
    const store = await fresh();
    const stop = store.watchAppUpdate(() => {});
    await settle();
    await store.pressUpdate("restart");
    app.status = { state: "current" };
    await vi.advanceTimersByTimeAsync(2_000);
    expect(store.appUpdateView()).toMatchObject({ status: { state: "current" }, nothing: true, failed: undefined });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.appUpdateView().nothing).toBe(false);
    stop();
  });

  it("gives Restart back, saying it couldn't, when the app refused the press or never took it", async () => {
    const store = await fresh();
    const stop = store.watchAppUpdate(() => {});
    await settle();
    app.answer = { ok: false, code: "unavailable" };
    await store.pressUpdate("restart");
    expect(store.appUpdateView()).toMatchObject({ status: { state: "ready", version: "1.4.1" }, failed: "restart", busy: undefined });

    app.answer = { ok: true, waiting: true };
    await store.pressUpdate("restart");
    expect(store.appUpdateView().status?.state).toBe("restarting");
    await vi.advanceTimersByTimeAsync(12_000);
    expect(store.appUpdateView(), "still ready long after the answer: lost on the way").toMatchObject({
      status: { state: "ready", version: "1.4.1" },
      failed: "restart",
    });
    expect(app.presses).toBe(2);
    stop();
  });
});
