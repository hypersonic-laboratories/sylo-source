// What a browser screen calls the page it shows when its chat row has no address: the run's, this device's, the page still's, in that order.
import { describe, expect, it, vi } from "vitest";

import { namedSite } from "./named-site";

vi.mock("expo-router", () => ({ router: {} }));
vi.mock("../../store", () => ({ useChat: () => undefined }));

const { closedRecord } = await import("../session");

describe("the site a browser screen names", () => {
  it("is the page's own address first, then the run's site, the one this device saw, and the host the page still was taken on", () => {
    expect(namedSite({ address: "a.example", task: "b.example", seen: "c.example", still: "d.example" })).toBe("a.example");
    expect(namedSite({ address: "", task: "b.example", seen: "c.example", still: "d.example" })).toBe("b.example");
    expect(namedSite({ task: undefined, seen: "c.example", still: "d.example" })).toBe("c.example");
    expect(namedSite({ still: "d.example" })).toBe("d.example");
  });

  it("is nothing when nobody says: a screen then says no site rather than a wrong one", () => {
    expect(namedSite({})).toBe("");
    expect(namedSite({ address: "", still: "" })).toBe("");
  });
});

describe("how a closed browser reads when no chat row holds its log", () => {
  it("is the card's own record for a stopped one, with the site or without a page", () => {
    expect(closedRecord("en.wikipedia.org", "stopped")).toBe("Stopped on en.wikipedia.org");
    expect(closedRecord("", "stopped")).toBe("Stopped before a page opened");
  });

  it("says where a finished one used the browser, and says only that it closed when no site is known", () => {
    expect(closedRecord("en.wikipedia.org", "done")).toBe("Used the browser on en.wikipedia.org");
    expect(closedRecord("", "done")).toBe("The browser has closed.");
  });
});
