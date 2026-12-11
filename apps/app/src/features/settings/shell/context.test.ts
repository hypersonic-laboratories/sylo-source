// Closing Settings on the phone: it goes back to what was under it, and with nothing under it (a link, a reload) straight to Chat,
// which every build has, never through a place the build left out. The router is stood in for.
import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({ canDismiss: false, calls: [] as string[] }));

vi.mock("expo-router", () => ({
  router: {
    canDismiss: () => nav.canDismiss,
    dismiss: () => nav.calls.push("dismiss"),
    replace: (href: string) => nav.calls.push(`replace ${href}`),
    push: (href: string) => nav.calls.push(`push ${href}`),
  },
}));
vi.mock("react-native", () => ({ Platform: { OS: "ios" }, useWindowDimensions: () => ({ width: 390, height: 844 }) }));
vi.mock("@/design", () => ({ layout: { breakpoints: { expanded: 840 } } }));

const { closeSettings, openPlace } = await import("./context");

beforeEach(() => {
  nav.calls = [];
});

describe("closing Settings", () => {
  it("dismisses the sheet when there's something under it", () => {
    nav.canDismiss = true;
    closeSettings();
    expect(nav.calls).toEqual(["dismiss"]);
  });

  it("opens Chat when Settings was opened on its own", () => {
    nav.canDismiss = false;
    closeSettings();
    expect(nav.calls).toEqual(["replace /chat"]);
  });
});

describe("opening a place outside Settings from one of its pages", () => {
  const leaveTo = (href: unknown) => {
    nav.calls.push(`leave ${String(href)}`);
  };

  it("lets the web's overlay go first: a push would open the place under it, with the overlay unchanged on top", () => {
    openPlace({ web: true, leaveTo }, "/mepedia/priya-nair");
    expect(nav.calls).toEqual(["leave /mepedia/priya-nair"]);
  });

  it("pushes over the phone's sheet, so Back returns to the page", () => {
    openPlace({ web: false, leaveTo }, "/mepedia/priya-nair");
    expect(nav.calls).toEqual(["push /mepedia/priya-nair"]);
  });
});
