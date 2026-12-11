// Share on an item's page: the link it carries opens that item's own page, a desktop browser copies that link (not the words alone), and a touch device
// that has a share sheet uses it.
import { STAGING_APP_ORIGIN } from "@sylo/protocol/deployments";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { HubEntry } from "./catalogue";
import { hubLink } from "./share-link";

const written: string[] = [];
const platform = { OS: "web" };
const nativeShare = vi.fn();

vi.mock("react-native", () => ({ Platform: platform, Share: { share: nativeShare, dismissedAction: "dismissedAction" } }));
vi.mock("@/core/platform/device-clipboard", () => ({
  writeDeviceClipboard: async (text: string) => {
    written.push(text);
    return true;
  },
}));
vi.mock("@/core/config/build-settings", () => ({ buildSettings: () => ({ env: "staging" }) }));

const entry = { id: "book-a-hotel", title: "Book a hotel", subtitle: "Finds a room that fits" } as unknown as HubEntry;

function browser(options: { touch: boolean; share?: ReturnType<typeof vi.fn> }) {
  vi.stubGlobal("matchMedia", () => ({ matches: options.touch }));
  vi.stubGlobal("navigator", options.share ? { share: options.share } : {});
}

beforeEach(() => {
  written.length = 0;
  platform.OS = "web";
  nativeShare.mockReset();
  vi.unstubAllGlobals();
});

describe("the link to an item", () => {
  test("opens the item's page on the web app", () => {
    expect(hubLink("book-a-hotel", STAGING_APP_ORIGIN)).toBe(`${STAGING_APP_ORIGIN}/hub/page?id=book-a-hotel`);
    expect(hubLink("coach", "http://localhost:8463/")).toBe("http://localhost:8463/hub/page?id=coach");
  });

  test("keeps an id with odd characters whole", () => {
    expect(hubLink("a b&c", "https://x.test")).toBe("https://x.test/hub/page?id=a%20b%26c");
  });

  test("has no link where there is no web app to open it", () => {
    expect(hubLink("coach", undefined)).toBeUndefined();
  });
});

describe("Share", () => {
  test("on a desktop browser copies the link to the item, not the words", async () => {
    browser({ touch: false });
    const { shareEntry } = await import("./share");
    expect(await shareEntry(entry, STAGING_APP_ORIGIN)).toBe("copied");
    expect(written).toEqual([`${STAGING_APP_ORIGIN}/hub/page?id=book-a-hotel`]);
  });

  test("on a desktop browser that has a share sheet still copies: a desktop sheet is a poor way to share a link", async () => {
    const share = vi.fn();
    browser({ touch: false, share });
    const { shareEntry } = await import("./share");
    expect(await shareEntry(entry, STAGING_APP_ORIGIN)).toBe("copied");
    expect(share).not.toHaveBeenCalled();
  });

  test("on a touch device with a share sheet uses it, with the link", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    browser({ touch: true, share });
    const { shareEntry } = await import("./share");
    expect(await shareEntry(entry, STAGING_APP_ORIGIN)).toBe("shared");
    expect(share).toHaveBeenCalledWith({
      title: "Book a hotel",
      text: "Book a hotel. Finds a room that fits",
      url: `${STAGING_APP_ORIGIN}/hub/page?id=book-a-hotel`,
    });
    expect(written).toEqual([]);
  });

  test("a closed sheet is dismissed, not copied", async () => {
    const share = vi.fn().mockRejectedValue(new DOMException("closed", "AbortError"));
    browser({ touch: true, share });
    const { shareEntry } = await import("./share");
    expect(await shareEntry(entry, STAGING_APP_ORIGIN)).toBe("dismissed");
    expect(written).toEqual([]);
  });

  test("with no web app to link to, it copies the words", async () => {
    browser({ touch: false });
    const { shareEntry } = await import("./share");
    expect(await shareEntry(entry, undefined)).toBe("copied");
    expect(written).toEqual(["Book a hotel. Finds a room that fits"]);
  });
});
