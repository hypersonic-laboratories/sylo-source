import { describe, expect, it } from "vitest";
import { launchPlace } from "./launch-place.ts";

// `useSegments()`: [] on the entry route, then the route files' own names with the group, as the nav log reads them
describe("where a launch opened (the launch screen's hold ends when it is not the chat)", () => {
  it("is pending on the entry route that redirects, and until the tabs say which one is focused", () => {
    expect(launchPlace([], true)).toBe("pending");
    expect(launchPlace(["index"], true)).toBe("pending");
    expect(launchPlace(["(app)"], true)).toBe("pending");
  });

  it("is pending until the root's routes are rendered, whatever the segments say (iOS knows a link's route at the first render, with the session still being read)", () => {
    for (const segments of [[], ["(app)", "chat"], ["(app)", "hub", "page"], ["(onboarding)", "welcome"]]) {
      expect(launchPlace(segments, false)).toBe("pending");
    }
  });

  it("is the chat when the chat tab is the focused screen, whatever is in it", () => {
    expect(launchPlace(["(app)", "chat"], true)).toBe("chat");
    expect(launchPlace(["(app)", "chat", "[id]"], true)).toBe("chat");
  });

  it("is elsewhere for every other tab or app a link can open (Hub, Feed, Drive, Remote, Things, Mepedia)", () => {
    for (const tab of ["hub", "feed", "drive", "remote", "things", "mepedia", "ideas", "today"]) {
      expect(launchPlace(["(app)", tab], true)).toBe("elsewhere");
    }
    expect(launchPlace(["(app)", "hub", "page"], true)).toBe("elsewhere");
  });

  it("is elsewhere for a route over or beside the app (a settings sheet, a pairing link, onboarding)", () => {
    expect(launchPlace(["(app)", "settings"], true)).toBe("elsewhere");
    expect(launchPlace(["settings"], true)).toBe("elsewhere");
    expect(launchPlace(["(onboarding)", "welcome"], true)).toBe("elsewhere");
  });
});
