// Where an app's usage is: one address per app, the id of its page in the Hub.
import { describe, expect, it } from "vitest";

import { appUsageHref } from "./app-usage-route";

describe("an app's usage", () => {
  it("is the Hub's usage page for the app's id", () => {
    expect(appUsageHref("meeting-notes")).toBe("/hub/usage?id=meeting-notes");
  });

  it("keeps an id that needs it safe in the address", () => {
    expect(appUsageHref("a b&c")).toBe("/hub/usage?id=a%20b%26c");
  });
});
