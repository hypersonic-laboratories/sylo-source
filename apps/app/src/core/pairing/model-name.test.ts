import { describe, expect, it } from "vitest";

import { friendlyModel, plainSystem, splitLabel, tidyLabel } from "./model-name.ts";

describe("a model by its name", () => {
  it("names Samsung's codes it knows and says the maker for the rest", () => {
    expect(friendlyModel("SM-F976U1")).toBe("Galaxy Z Fold8 Ultra");
    expect(friendlyModel("SM-F956B")).toBe("Galaxy Z Fold6");
    expect(friendlyModel("SM-X916B")).toBe("Samsung SM-X916B");
    expect(friendlyModel("Pixel 9")).toBe("Pixel 9");
    expect(friendlyModel("Macintosh")).toBe("Mac");
  });

  it("names the Galaxy Z Fold and Flip codes and the S and A families by their phone", () => {
    expect(friendlyModel("SM-F926B")).toBe("Galaxy Z Fold3");
    expect(friendlyModel("SM-F946U1")).toBe("Galaxy Z Fold5");
    expect(friendlyModel("SM-F900F")).toBe("Galaxy Fold");
    expect(friendlyModel("SM-F731B")).toBe("Galaxy Z Flip5");
    expect(friendlyModel("SM-S928U")).toBe("Galaxy S24 Ultra");
    expect(friendlyModel("SM-G991B")).toBe("Galaxy S21");
    expect(friendlyModel("SM-A546E")).toBe("Galaxy A54 5G");
  });

  it("says the maker for a code that is only a code, and raises the first letter of a maker's lowercase name", () => {
    expect(friendlyModel("XT2301-5", "motorola")).toBe("Motorola XT2301-5");
    expect(friendlyModel("CPH2451", "OPPO")).toBe("OPPO CPH2451");
    expect(friendlyModel("XT2301-5")).toBe("XT2301-5");
    expect(friendlyModel("motorola razr fold 2026", "motorola")).toBe("Motorola razr fold 2026");
    expect(friendlyModel("Pixel 9", "Google")).toBe("Pixel 9");
    expect(friendlyModel("iPhone 15 Pro", "Apple")).toBe("iPhone 15 Pro");
  });

  it("takes a system name only when it is one", () => {
    expect(plainSystem("Android")).toBe("Android");
    expect(plainSystem("iPadOS")).toBe("iPadOS");
    expect(plainSystem("samsung/q8quew/q8q:17/CP2A.260605.016/F976U1UEU3AZI")).toBeUndefined();
    expect(plainSystem("")).toBeUndefined();
  });
});

describe("a label written before the friendly names", () => {
  it("is read as a device writes it now, as far as its 64 code points reach", () => {
    expect(tidyLabel("SM-F976U1 on samsung/q8quew/q8q:17/CP2A.260605.016/F976U1UEU3A")).toBe("Galaxy Z Fold8 Ultra on Android 17");
    expect(tidyLabel("SM-X916B on Android 15")).toBe("Samsung SM-X916B on Android 15");
    expect(tidyLabel("Macintosh on macOS 10.15.7")).toBe("Sylo on Mac");
    expect(tidyLabel("motorola razr fold 2026 on Android 16")).toBe("Motorola razr fold 2026 on Android 16");
    expect(tidyLabel("Jack's MacBook Pro")).toBe("Jack's MacBook Pro");
    expect(tidyLabel("Pixel 9 on Android 17")).toBe("Pixel 9 on Android 17");
  });

  it("reads a browser as people say it, with no frozen version", () => {
    expect(tidyLabel("Chrome on macOS")).toBe("Chrome on Mac");
    expect(tidyLabel("Safari on iOS")).toBe("Safari on iPhone");
    expect(tidyLabel("Safari on iPadOS")).toBe("Safari on iPad");
    expect(tidyLabel("Firefox on macOS 10.15.7")).toBe("Firefox on Mac");
    expect(tidyLabel("Edge on Windows")).toBe("Edge on Windows");
    expect(tidyLabel("Chrome on Android")).toBe("Chrome on Android");
  });

  it("names the lab terminal for what it is, and leaves a typed name alone", () => {
    expect(tidyLabel("Debug Agent")).toBe("Debug terminal");
    expect(tidyLabel("motorola on the shelf")).toBe("motorola on the shelf");
    expect(tidyLabel("Macintosh")).toBe("Mac");
    expect(tidyLabel("My Chrome on macOS")).toBe("My Chrome on macOS");
    // a "/" after " on " is not a build fingerprint unless it has a fingerprint's shape
    expect(tidyLabel("Kitchen tablet on the 2/3 shelf")).toBe("Kitchen tablet on the 2/3 shelf");
    expect(tidyLabel("Gym phone on shelf 2/b/c:17/x")).toBe("Gym phone on shelf 2/b/c:17/x");
    expect(tidyLabel("Sylo on Mac")).toBe("Sylo on Mac");
  });

  it("splits what the device is from the system it runs, only for a system", () => {
    expect(splitLabel("Galaxy Z Fold8 Ultra on Android 17")).toEqual({ name: "Galaxy Z Fold8 Ultra", system: "Android 17" });
    expect(splitLabel("Lab (Bison)")).toEqual({ name: "Lab (Bison)" });
    expect(splitLabel("Cabin on the lake")).toEqual({ name: "Cabin on the lake" });
  });

  it("keeps a browser's label whole: it is one name, the system is part of it", () => {
    for (const label of [
      "Edge on Windows",
      "Chrome on Windows",
      "Firefox on Windows",
      "Edge on Linux",
      "Chrome on Linux",
      "Firefox on Linux",
      "Chrome on ChromeOS",
      "Chrome on Android",
      "Headless Chrome on Linux",
      "Safari on iPhone",
      "Chrome on Mac",
    ]) {
      expect(splitLabel(label), label).toEqual({ name: label });
    }
    // a name someone typed that only looks like one is still split by its system, as any other label is
    expect(splitLabel("My Chrome on Windows")).toEqual({ name: "My Chrome", system: "Windows" });
  });

  it("keeps the desktop app's name whole on every system: it is the app, not a device called Sylo", () => {
    for (const label of ["Sylo on Mac", "Sylo on Windows", "Sylo on Linux"]) {
      expect(splitLabel(label), label).toEqual({ name: label });
      expect(tidyLabel(label), label).toBe(label);
    }
  });
});
