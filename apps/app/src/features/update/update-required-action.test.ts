// The update-required screen's one button, by where the build runs (./update-required-action.ts).
import { STAGING_DOWNLOAD_PAGE, STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { updateRequiredAction, updateRequiredActionWords } from "./update-required-action.ts";

const PAGE = STAGING_DOWNLOAD_PAGE;

describe("updateRequiredAction", () => {
  it("sends a phone to its store through the link host, which knows which store", () => {
    expect(updateRequiredAction("ios", false, PAGE)).toEqual({ kind: "store", url: `https://${STAGING_LINK_HOST}/p`, store: "app_store" });
    expect(updateRequiredAction("android", false, PAGE)).toEqual({ kind: "store", url: `https://${STAGING_LINK_HOST}/p`, store: "google_play" });
  });

  it("opens the download page in the desktop app, and reloads a browser tab onto the newest deploy", () => {
    expect(updateRequiredAction("web", true, PAGE)).toEqual({ kind: "download", url: PAGE });
    expect(updateRequiredAction("web", false, PAGE)).toEqual({ kind: "reload" });
    expect(updateRequiredAction("web", false, undefined)).toEqual({ kind: "reload" });
  });

  it("offers no button where there is nowhere safe to send the person", () => {
    expect(updateRequiredAction("ios", false, undefined)).toBeUndefined();
    expect(updateRequiredAction("android", false, `http://${STAGING_LINK_HOST}/download`)).toBeUndefined();
    expect(updateRequiredAction("web", true, "not a url")).toBeUndefined();
    expect(updateRequiredAction("windows", false, PAGE)).toBeUndefined();
  });
});

describe("updateRequiredActionWords", () => {
  it("names the store, the download or the reload, with what a screen reader says it does", () => {
    expect(updateRequiredActionWords({ kind: "store", url: PAGE, store: "app_store" }).label).toBe("Open the App Store");
    expect(updateRequiredActionWords({ kind: "store", url: PAGE, store: "google_play" }).label).toBe("Open Google Play");
    expect(updateRequiredActionWords({ kind: "download", url: PAGE })).toEqual({
      label: "Get the new version",
      hint: "Opens the download page in your browser",
    });
    expect(updateRequiredActionWords({ kind: "reload" })).toEqual({ label: "Reload", hint: "Loads the newest version of Sylo" });
  });
});
