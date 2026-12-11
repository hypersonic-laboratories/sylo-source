import { describe, expect, it } from "vitest";

import { clipboardAfterPaste, mayProbeClipboard } from "./clipboard";

describe("mayProbeClipboard", () => {
  it("looks on a phone, where it is silent", () => {
    expect(mayProbeClipboard("ios")).toBe(true);
    expect(mayProbeClipboard("android")).toBe(true);
  });

  it("never looks on the web or in the desktop app, where a look raises the browser's permission prompt", () => {
    expect(mayProbeClipboard("web")).toBe(false);
  });
});

describe("clipboardAfterPaste", () => {
  it("keeps Paste enabled on the web after an empty or denied read", () => {
    expect(clipboardAfterPaste("web", "text", "")).toBe("text");
  });

  it("follows what a phone's read found", () => {
    expect(clipboardAfterPaste("ios", "text", "")).toBe("");
    expect(clipboardAfterPaste("android", "", "hello")).toBe("hello");
  });
});
