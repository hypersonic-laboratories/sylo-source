import { describe, expect, it } from "vitest";

import { appOf, briefApps } from "./brief-marks";

const account = (provider: string, providerName: string, lapsed = false) => ({ provider, providerName, lapsed });

describe("which app a brief item came from", () => {
  it("names the one mail app and the one calendar connected", () => {
    const apps = briefApps([account("gmail", "Gmail"), account("google-calendar", "Google Calendar"), account("notion", "Notion")]);
    expect(appOf("email", apps)).toEqual({ provider: "gmail", name: "Gmail" });
    expect(appOf("tracking", apps)).toEqual({ provider: "gmail", name: "Gmail" });
    expect(appOf("calendar", apps)).toEqual({ provider: "google-calendar", name: "Google Calendar" });
  });

  it("counts Outlook as both, and two accounts of one app as one app", () => {
    const apps = briefApps([account("outlook", "Outlook"), account("outlook", "Outlook")]);
    expect(appOf("email", apps)?.provider).toBe("outlook");
    expect(appOf("calendar", apps)?.provider).toBe("outlook");
  });

  it("never guesses between two mail apps, and leaves out one that lapsed", () => {
    expect(appOf("email", briefApps([account("gmail", "Gmail"), account("outlook", "Outlook")]))).toBeUndefined();
    expect(appOf("email", briefApps([account("gmail", "Gmail", true), account("outlook", "Outlook")]))?.provider).toBe("outlook");
    expect(appOf("calendar", briefApps([]))).toBeUndefined();
  });
});
