import { describe, expect, it } from "vitest";
import { createResumePlace } from "./resume-place.ts";

describe("where a root mounted again goes back to", () => {
  it("is nowhere on the first mount, whatever was kept", () => {
    const place = createResumePlace();
    place.mounted();
    place.keep(["(app)", "code", "[id]"], "/code/run1");
    expect(place.again()).toBeNull();
  });

  it("is the last place under the tabs when the root mounts a second time", () => {
    const place = createResumePlace();
    place.mounted();
    place.keep(["(app)", "chat"], "/chat");
    place.keep(["(app)", "code", "[id]"], "/code/run1");
    place.mounted();
    expect(place.again()).toBe("/code/run1");
    // and stays so for that mount, however often the entry route draws
    expect(place.again()).toBe("/code/run1");
  });

  it("keeps the tab under a screen over the app, not the screen", () => {
    const place = createResumePlace();
    place.mounted();
    place.keep(["(app)", "code", "[id]"], "/code/run1");
    place.keep(["settings", "index"], "/settings");
    place.keep(["(onboarding)", "sign-in"], "/sign-in");
    place.mounted();
    expect(place.again()).toBe("/code/run1");
  });

  it("does not keep the tabs before one is focused, or the entry route", () => {
    const place = createResumePlace();
    place.mounted();
    place.keep([], "/");
    place.keep(["(app)"], "/");
    place.mounted();
    expect(place.again()).toBeNull();
  });

  it("forgets the place when the person leaves the app", () => {
    const place = createResumePlace();
    place.mounted();
    place.keep(["(app)", "code", "[id]"], "/code/run1");
    place.forget();
    place.mounted();
    expect(place.again()).toBeNull();
  });
});
