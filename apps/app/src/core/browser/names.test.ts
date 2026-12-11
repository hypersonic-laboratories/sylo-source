import { describe, expect, it } from "vitest";

import { browserName, placeNamed, placeOfTask } from "./names.ts";

describe("where a screen says a browser task runs (client protocol, rule 766)", () => {
  it("reads a task's place from its run, a host only as the fallback for a server that names nothing else, and never the cloud from no host", () => {
    expect(placeOfTask({})).toBeUndefined();
    expect(placeOfTask({ hostId: "grant-1" })).toBe("chrome");
    expect(placeOfTask({ place: "cloud" })).toBe("cloud");
    expect(placeOfTask({ place: "cloud", hostId: undefined })).toBe("cloud");
    expect(placeOfTask({ place: "chrome" })).toBe("chrome");
  });

  it("names Sylo's own browser only for the cloud, the person's own Chrome by its computer, and 'the browser' while the place is not known", () => {
    expect(placeNamed("cloud", "Dex")).toBe("Dex’s Browser");
    expect(placeNamed("chrome", "Dex", "Mac")).toBe("Chrome on Mac");
    expect(placeNamed("chrome", "Dex")).toBe("your Chrome");
    expect(placeNamed("chrome", "Dex", "  ")).toBe("your Chrome");
    expect(placeNamed(undefined, "Dex", "Mac")).toBe("the browser");
  });

  it("capitalises it where it leads a line or a title", () => {
    expect(placeNamed("cloud", "Dex", undefined, true)).toBe("Dex’s Browser");
    expect(placeNamed("chrome", "Dex", undefined, true)).toBe("Your Chrome");
    expect(placeNamed("chrome", "Dex", "Mac", true)).toBe("Chrome on Mac");
    expect(placeNamed(undefined, "Dex", undefined, true)).toBe("The browser");
  });

  it("never names Sylo's own browser for a place that is not the cloud's", () => {
    for (const place of ["chrome", undefined] as const) {
      for (const lead of [false, true]) {
        expect(placeNamed(place, "Dex", "Mac", lead)).not.toContain(browserName("Dex"));
      }
    }
  });
});
