import { beforeEach, describe, expect, it } from "vitest";

import { BANNER, EMPTY_BANNERS } from "./banner-queue";
import { bannerDue, bindSeen, finishBanner, markBack, notifyTaskDone, resetBanners, setBannerFacts, showBanner, useBanner } from "./banner-store";

const NOW = 1_800_000_000_000;
const here = { foreground: true, pathname: "/chat", call: false, holds: [], onboarding: false };
const done = (runId: string, at = NOW) => ({ kind: "run_end", runId, title: `Title of ${runId}`, outcome: "done", at }) as const;

beforeEach(() => {
  setBannerFacts(here);
  useBanner.setState({ queue: EMPTY_BANNERS, showing: null, endedAt: 0, backAt: 0 });
});

describe("the banner's store", () => {
  it("shows a run that ended done, once, and then nothing", () => {
    notifyTaskDone(done("r1"), NOW);
    expect(bannerDue(useBanner.getState())).toBe(true);
    expect(showBanner(NOW)).toBe(true);
    expect(useBanner.getState().showing).toMatchObject({ label: "Done", title: "Title of r1", target: "/things/r1" });
    expect(showBanner(NOW)).toBe(false);
    finishBanner(NOW + 4000);
    expect(useBanner.getState()).toMatchObject({ showing: null, endedAt: NOW + 4000 });
    notifyTaskDone(done("r1"), NOW + 5000);
    expect(bannerDue(useBanner.getState())).toBe(false);
  });

  it("makes no banner from a failed or stopped run, nor from a sticker", () => {
    notifyTaskDone({ kind: "run_end", runId: "r1", title: "x", outcome: "failed", at: NOW }, NOW);
    notifyTaskDone({ kind: "run_end", runId: "r2", title: "x", outcome: "stopped", at: NOW }, NOW);
    notifyTaskDone({ kind: "stickers" }, NOW);
    expect(bannerDue(useBanner.getState())).toBe(false);
  });

  it("drops a completion heard on Tasks, on its own page, in a call, under a hold and during onboarding", () => {
    for (const facts of [
      { ...here, pathname: "/things" },
      { ...here, pathname: "/things/r1" },
      { ...here, call: true },
      { ...here, holds: ["slide"] },
      { ...here, onboarding: true },
    ]) {
      setBannerFacts(facts);
      notifyTaskDone(done("r1"), NOW);
      expect(bannerDue(useBanner.getState())).toBe(false);
      useBanner.setState({ queue: EMPTY_BANNERS });
    }
  });

  it("drops a queued banner that comes due where it must not show", () => {
    notifyTaskDone(done("r1"), NOW);
    setBannerFacts({ ...here, pathname: "/things" });
    expect(showBanner(NOW + 1000)).toBe(false);
    expect(useBanner.getState().showing).toBeNull();
    expect(bannerDue(useBanner.getState())).toBe(false);
    expect(useBanner.getState().queue.seen).toEqual(["r1"]);
  });

  it("drops a banner that waited more than 20 s", () => {
    notifyTaskDone(done("r1"), NOW);
    expect(showBanner(NOW + BANNER.dropAfterMs + 1)).toBe(false);
    expect(bannerDue(useBanner.getState())).toBe(false);
  });

  it("tells what came while the app was in the background, and in the moments after it came back, as one banner", () => {
    setBannerFacts({ ...here, foreground: false });
    notifyTaskDone(done("r1"), NOW);
    expect(useBanner.getState().queue.waiting).toEqual([]);
    setBannerFacts(here);
    expect(useBanner.getState().backAt).toBeGreaterThan(0);
    markBack(NOW + 1000);
    notifyTaskDone(done("r2"), NOW + 2000);
    notifyTaskDone(done("r3"), NOW + BANNER.awayGraceMs + 1000);
    expect(showBanner(NOW + 2500)).toBe(true);
    expect(useBanner.getState().showing).toMatchObject({ title: "2 tasks done while you were away", target: "/things" });
    finishBanner(NOW + 6500);
    // r3 came after the grace: a banner of its own
    expect(showBanner(NOW + 7500)).toBe(true);
    expect(useBanner.getState().showing).toMatchObject({ title: "Title of r3" });
  });

  it("collapses three at once into one that opens Tasks", () => {
    for (const id of ["a", "b", "c"]) notifyTaskDone(done(id), NOW);
    showBanner(NOW);
    expect(useBanner.getState().showing).toMatchObject({ title: "3 tasks done", target: "/things" });
  });

  it("lets go of everything on a sign-out", () => {
    notifyTaskDone(done("r1"), NOW);
    showBanner(NOW);
    notifyTaskDone(done("r2"), NOW);
    resetBanners();
    expect(useBanner.getState()).toMatchObject({ showing: null, queue: EMPTY_BANNERS });
  });

  it("keeps the ids already told on the device, and reads them back after a relaunch", () => {
    const kept = new Map<string, string>();
    const storage = { read: () => kept.get("seen") ?? null, write: (value: string) => kept.set("seen", value) };
    const off = bindSeen(storage);
    notifyTaskDone(done("r1"), NOW);
    showBanner(NOW);
    off();
    expect(kept.get("seen")).toBe(JSON.stringify(["r1"]));
    // a relaunch: the same run heard again (a sync's replay) is not told twice
    useBanner.setState({ queue: EMPTY_BANNERS, showing: null });
    bindSeen(storage);
    notifyTaskDone(done("r1"), NOW + 60_000);
    expect(bannerDue(useBanner.getState())).toBe(false);
    notifyTaskDone(done("r2"), NOW + 60_000);
    expect(bannerDue(useBanner.getState())).toBe(true);
  });
});
