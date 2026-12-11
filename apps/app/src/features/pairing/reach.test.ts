import { describe, expect, it } from "vitest";
import { addsDevices, cameraStays, pairingOpening, scansCodes } from "./reach";

const live = { isDesktop: false, isSample: false };

describe("where pairing's entries show", () => {
  it("offers Devices and Add a device on a phone and in the desktop app, never in a browser", () => {
    expect(addsDevices({ ...live, platform: "ios" })).toBe(true);
    expect(addsDevices({ ...live, platform: "android" })).toBe(true);
    expect(addsDevices({ ...live, platform: "web", isDesktop: true })).toBe(true);
    expect(addsDevices({ ...live, platform: "web" })).toBe(false);
  });

  it("offers the scanner on a phone alone: the desktop app and a browser type codes", () => {
    expect(scansCodes({ ...live, platform: "ios" })).toBe(true);
    expect(scansCodes({ ...live, platform: "android" })).toBe(true);
    expect(scansCodes({ ...live, platform: "web", isDesktop: true })).toBe(false);
    expect(scansCodes({ ...live, platform: "web" })).toBe(false);
  });

  it("shows both in the sample-data build's browser, to look at the screens", () => {
    expect(addsDevices({ platform: "web", isDesktop: false, isSample: true })).toBe(true);
    expect(scansCodes({ platform: "web", isDesktop: false, isSample: true })).toBe(true);
  });
});

describe("how Add a device and Use another device begin, with no choice first", () => {
  it("opens the camera at once on a phone, and shows the device's own code at once on the desktop app and the web", () => {
    expect(pairingOpening({ ...live, platform: "ios" }, false)).toBe("scan");
    expect(pairingOpening({ ...live, platform: "android" }, false)).toBe("scan");
    expect(pairingOpening({ ...live, platform: "web", isDesktop: true }, false)).toBe("show");
    expect(pairingOpening({ ...live, platform: "web" }, false)).toBe("show");
  });

  it("says a device asked first when opened from a join notice, on any platform, and waits for the person", () => {
    expect(pairingOpening({ ...live, platform: "android" }, true)).toBe("ask");
    expect(pairingOpening({ ...live, platform: "web", isDesktop: true }, true)).toBe("ask");
  });

  it("keeps the camera up only while the person is still choosing how to pair", () => {
    for (const step of ["idle", "showing", "typing", "ended"]) {
      expect(cameraStays(step)).toBe(true);
    }
    for (const step of ["finding", "waiting", "asking", "approving", "adding", "added", "joining", "joined"]) {
      expect(cameraStays(step)).toBe(false);
    }
  });
});
