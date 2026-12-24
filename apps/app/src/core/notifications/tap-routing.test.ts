// A notification tap routed once the app can take it: the tap that launched the app from closed (read before the session or the routes are
// up) waits for them and opens its place once; a tap heard twice (the launch's own, read and told) opens it once; a tap while the person is
// still in onboarding opens nothing.
import { describe, expect, it } from "vitest";
import { tappedPlace } from "./notifications-core.ts";
import { TapRouting, tapReadiness } from "./tap-routing.ts";

function routing() {
  const opened: (string | undefined)[] = [];
  return { taps: new TapRouting((kind) => opened.push(kind)), opened };
}

/** A router that opens a link's target once, as the app's does through held-link's routeNotice. */
function linking() {
  const opened: (string | undefined)[] = [];
  const targets: string[] = [];
  const taken = new Set<string>();
  const taps = new TapRouting((_kind, link) => {
    if (link !== undefined && !taken.has(link)) {
      taken.add(link);
      targets.push(link);
    }
    opened.push(link);
  });
  return { taps, opened, targets };
}

describe("a notification tap", () => {
  it("of a device asking to join opens the page that approves one, once the app can, the one that launched it included (rule 156)", () => {
    const places: string[] = [];
    const taps = new TapRouting((kind) => places.push(tappedPlace(kind)));
    taps.heard({ id: "j1", kind: "join" });
    expect(places).toEqual([]);
    taps.setReadiness("open");
    taps.heard({ id: "j1", kind: "join" });
    expect(places).toEqual(["approve"]);
  });

  it("of another person's item opens the main chat, as a kind this app doesn't know does", () => {
    expect([tappedPlace("people"), tappedPlace("ask"), tappedPlace(undefined)]).toEqual(["conversation", "conversation", "conversation"]);
  });

  it("present at launch is routed once after ready", () => {
    const { taps, opened } = routing();
    taps.heard({ id: "n1", kind: "login" });
    expect(opened).toEqual([]);
    taps.setReadiness("waiting");
    expect(opened).toEqual([]);
    taps.setReadiness("open");
    expect(opened).toEqual(["login"]);
    taps.setReadiness("waiting");
    taps.setReadiness("open");
    expect(opened).toEqual(["login"]);
  });

  it("heard twice, by its launch read and its listener or by a new core, opens once", () => {
    const { taps, opened } = routing();
    taps.heard({ id: "n1", kind: undefined });
    taps.setReadiness("open");
    taps.heard({ id: "n1", kind: undefined });
    expect(opened).toEqual([undefined]);
    taps.heard({ id: "n2", kind: "device" });
    expect(opened).toEqual([undefined, "device"]);
  });

  it("while the app is ready opens at once", () => {
    const { taps, opened } = routing();
    taps.setReadiness("open");
    taps.heard({ id: undefined, kind: "message" });
    expect(opened).toEqual(["message"]);
  });

  it("opens nothing while the person is still in onboarding, and isn't kept for later", () => {
    const { taps, opened } = routing();
    taps.heard({ id: "n1", kind: "login" });
    taps.setReadiness("closed");
    taps.heard({ id: "n2", kind: "login" });
    taps.setReadiness("open");
    expect(opened).toEqual([]);
  });

  it("held is the newest of the taps before ready", () => {
    const { taps, opened } = routing();
    taps.heard({ id: "n1", kind: "message" });
    taps.heard({ id: "n2", kind: "login" });
    taps.setReadiness("open");
    expect(opened).toEqual(["login"]);
  });
});

describe("the app's readiness for a tap", () => {
  it("waits while the session loads or the routes aren't up yet, or the first route isn't chosen", () => {
    expect(tapReadiness({ sessionLoading: true, routesUp: false, at: "/", onboardingOver: false })).toBe("waiting");
    expect(tapReadiness({ sessionLoading: false, routesUp: false, at: "/", onboardingOver: true })).toBe("waiting");
    expect(tapReadiness({ sessionLoading: false, routesUp: true, at: "/", onboardingOver: true })).toBe("waiting");
  });

  it("is open once the routes are up past the entry and onboarding is over; closed while it isn't", () => {
    expect(tapReadiness({ sessionLoading: false, routesUp: true, at: "/chat", onboardingOver: true })).toBe("open");
    expect(tapReadiness({ sessionLoading: false, routesUp: true, at: "/arrival", onboardingOver: false })).toBe("closed");
  });
});

describe("a notification link tap", () => {
  const Card = "sylo-dev://notice?k=card&t=side-x&c=ask-1";

  it("heard before the app can take it is held, and opened once when it can", () => {
    const { taps, opened } = linking();
    taps.heard({ id: undefined, kind: undefined, link: Card });
    expect(opened).toEqual([]);
    taps.setReadiness("open");
    expect(opened).toEqual([Card]);
    taps.setReadiness("waiting");
    taps.setReadiness("open");
    expect(opened).toEqual([Card]);
  });

  it("told by both channels opens its target once", () => {
    const { taps, targets } = linking();
    taps.setReadiness("open");
    taps.heard({ id: undefined, kind: undefined, link: Card });
    taps.heard({ id: undefined, kind: undefined, link: Card });
    expect(targets).toEqual([Card]);
  });

  it("while the person is in onboarding opens nothing", () => {
    const { taps, opened } = linking();
    taps.heard({ id: undefined, kind: undefined, link: Card });
    taps.setReadiness("closed");
    taps.setReadiness("open");
    expect(opened).toEqual([]);
  });
});
