// What an install pinned to a person's server hides (core/server/pinned.ts and its readers): each reader as an install with no pin has it,
// byte for byte, and as a pinned install has it.
import { PRODUCTION_APP_HOST, PRODUCTION_LINK_HOST, STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { afterEach, describe, expect, it } from "vitest";
import type { PlanSurface, SurfaceInput } from "../billing/plan-surface.ts";
import { planSurface } from "../billing/plan-surface.ts";
import { linkHostFor } from "../pairing/backend.ts";
import { pairingCodeIn, webHostFor } from "../pairing/link.ts";
import { isPinned, pinnedEdge, pinnedState, setPinned, subscribePinned } from "./pinned.ts";

afterEach(() => setPinned("no"));

const CODE_LINK = `https://${PRODUCTION_LINK_HOST}/p#`;

describe("whether the install is pinned", () => {
  it("is no until the store says otherwise, unknown counts as pinned, and only a read pin names an edge", () => {
    expect(pinnedState()).toBe("no");
    expect(isPinned()).toBe(false);
    setPinned("unknown");
    expect(isPinned()).toBe(true);
    expect(pinnedEdge()).toBeUndefined();
    setPinned("yes", "https://sylo.example.com");
    expect(pinnedEdge()).toBe("https://sylo.example.com");
    setPinned("no", "https://sylo.example.com");
    expect(pinnedEdge()).toBeUndefined();
  });
});

describe("a change of the pin", () => {
  it("is told to each screen that listens, once for each change and never for the same state, until it stops listening", () => {
    const heard: string[] = [];
    const stop = subscribePinned(() => heard.push(pinnedState()));
    setPinned("unknown");
    setPinned("yes", "https://sylo.example.com");
    setPinned("yes", "https://sylo.example.com");
    setPinned("yes", "https://other.example.com");
    setPinned("no");
    stop();
    setPinned("yes", "https://sylo.example.com");
    expect(heard).toEqual(["unknown", "yes", "yes", "no"]);
  });
});

describe("pairing links, QR codes and invite links", () => {
  it("name our link and web hosts on an install with no pin, as before", () => {
    expect(linkHostFor("production")).toBe(PRODUCTION_LINK_HOST);
    expect(linkHostFor("staging")).toBe(STAGING_LINK_HOST);
    expect(webHostFor("production")).toBe(PRODUCTION_APP_HOST);
  });

  it("are none on a pinned install, or one whose pin isn't read yet: the code alone, and every link read as no link", () => {
    for (const state of ["yes", "unknown"] as const) {
      setPinned(state, "https://sylo.example.com");
      expect(linkHostFor("production")).toBeUndefined();
      expect(webHostFor("production")).toBeUndefined();
      expect(pairingCodeIn(`${CODE_LINK}ABCDE-FGHJK`, "production")).toBeUndefined();
    }
  });
});

describe("Plan & Sparks", () => {
  const input = (os: SurfaceInput["os"]): SurfaceInput => ({
    os,
    store: { build: false, webLink: false },
    billing: { kind: "closed" },
    unread: false,
    tier: "max",
    apple: { kind: "unavailable" } as unknown as SurfaceInput["apple"],
  });

  it("lists no plan, card or sample on a pinned install, on every platform", () => {
    for (const os of ["ios", "android", "web"] as const) {
      const surface: PlanSurface = planSurface({ ...input(os), pinned: true });
      expect(surface.cards).toBeUndefined();
      expect(surface.yourPlan).toBeUndefined();
    }
  });

  it("shows the typed sample on the web of an install with no pin, as before", () => {
    expect(planSurface(input("web")).cards?.from).toBe("sample");
  });
});
