import { describe, expect, it } from "vitest";
import { gateView, type InAppUpdate, nativeUpdateNeed, updatePageUrl } from "./native-build-gate.ts";

const dev = "im.sylo.app.dev";

describe("nativeUpdateNeed", () => {
  it("asks Sylo Dev below the minimum build for an update", () => {
    expect(nativeUpdateNeed({ applicationId: dev, nativeBuildVersion: "3", minBuild: "4" })).toEqual({ have: 3, need: 4 });
  });

  it("lets a build at or above the minimum through", () => {
    expect(nativeUpdateNeed({ applicationId: dev, nativeBuildVersion: "4", minBuild: "4" })).toBeNull();
    expect(nativeUpdateNeed({ applicationId: dev, nativeBuildVersion: "9", minBuild: "4" })).toBeNull();
  });

  it("treats a build that cannot say its number as build 0", () => {
    expect(nativeUpdateNeed({ applicationId: dev, nativeBuildVersion: null, minBuild: "2" })).toEqual({ have: 0, need: 2 });
  });

  it("never gates a build with no stated minimum, nor any app but Sylo Dev", () => {
    expect(nativeUpdateNeed({ applicationId: dev, nativeBuildVersion: "1", minBuild: undefined })).toBeNull();
    expect(nativeUpdateNeed({ applicationId: dev, nativeBuildVersion: "1", minBuild: "soon" })).toBeNull();
    expect(nativeUpdateNeed({ applicationId: "im.sylo.app", nativeBuildVersion: "1", minBuild: "99" })).toBeNull();
    expect(nativeUpdateNeed({ applicationId: null, nativeBuildVersion: "1", minBuild: "99" })).toBeNull();
  });
});

describe("updatePageUrl", () => {
  it("points at the update page on the host that served the bundle", () => {
    expect(updatePageUrl("https://m.test/index.bundle")).toBe("https://m.test/update");
  });

  it("has no page for a local or unknown bundle host", () => {
    expect(updatePageUrl("http://192.168.1.4:19082/index.bundle")).toBeNull();
    expect(updatePageUrl("file:///data/app/index.android.bundle")).toBeNull();
    expect(updatePageUrl(null)).toBeNull();
  });
});

describe("gateView, the Update Sylo Dev screen", () => {
  const need = { have: 13, need: 15 };
  const update = (patch: Partial<InAppUpdate>): InAppUpdate => ({
    enabled: true,
    phase: "available",
    published: 15,
    progress: 0,
    error: undefined,
    checkError: undefined,
    ...patch,
  });

  it("installs in the app when this build can: Update, with the page only as a second way", () => {
    expect(gateView(need, update({}), true)).toEqual({
      status: "Build 15 is ready.",
      action: { kind: "update", label: "Update Sylo Dev" },
      page: true,
      busy: false,
    });
  });

  it("walks the same steps as the strip", () => {
    expect(gateView(need, update({ phase: "downloading", progress: 0.4 }), true)).toMatchObject({ status: "Downloading the update · 40%", busy: true });
    expect(gateView(need, update({ phase: "verifying" }), true)).toMatchObject({ busy: true });
    expect(gateView(need, update({ phase: "permission" }), true).action).toEqual({ kind: "openPermission", label: "Open Settings" });
    expect(gateView(need, update({ phase: "ready" }), true).action).toEqual({ kind: "install", label: "Install" });
    expect(gateView(need, update({ phase: "installing" }), true)).toMatchObject({ status: "Installing the update…", busy: true });
    expect(gateView(need, update({ phase: "error", error: "The connection dropped." }), true)).toMatchObject({
      status: "The connection dropped.",
      action: { kind: "update", label: "Try again" },
    });
  });

  it("waits, and asks again, while the build this needs has not been made yet", () => {
    const view = gateView(need, update({ phase: "available", published: 14 }), true);
    expect(view.status).toContain("being made");
    expect(view.status).toContain("build 14");
    expect(view.action).toEqual({ kind: "check", label: "Check again" });
    expect(gateView(need, update({ phase: "current", published: 13 }), false).action?.kind).toBe("check");
  });

  it("says a failed check and offers another, or the page", () => {
    expect(gateView(need, update({ phase: "idle", published: undefined, checkError: "Couldn't check: no signal." }), true)).toMatchObject({
      status: "Couldn't check: no signal.",
      action: { kind: "check", label: "Try again" },
      page: true,
    });
  });

  it("sends a build that cannot install itself to the update page, as before", () => {
    expect(gateView(need, update({ enabled: false, phase: "idle" }), true)).toEqual({
      status: "Open the update page, install the newest file, then open Sylo Dev again.",
      action: { kind: "openPage", label: "Open the update page" },
      page: false,
      busy: false,
    });
    expect(gateView(need, update({ enabled: false, phase: "idle" }), false).action).toBeUndefined();
  });
});
