import { afterEach, describe, expect, it, vi } from "vitest";

import { deadAppLink, type MessageLink, messageLinkOf, openMessageLink, setMessageLinkOpener } from "./message-link";

afterEach(() => setMessageLinkOpener(undefined));

describe("an address that names a message", () => {
  it("is read as its seq, and its side thread when it has one", () => {
    expect(messageLinkOf("sylo://message/41")).toEqual({ seq: 41 });
    expect(messageLinkOf("sylo://message/77?thread=side-1")).toEqual({ seq: 77, thread: "side-1" });
    expect(messageLinkOf("sylo://message/123456789")).toEqual({ seq: 123456789 });
  });

  it("is nothing else: no other scheme or path, no extra part, no seq that isn't a plain number", () => {
    for (const href of [
      "",
      "sylo://message/",
      "sylo://message/0",
      "sylo://message/007",
      "sylo://message/-4",
      "sylo://message/4.5",
      "sylo://message/1234567890",
      "sylo://message/41/",
      "sylo://message/41#x",
      "sylo://message/41?thread=",
      "sylo://message/41?thread=a b",
      "sylo://message/41?thread=a&x=1",
      `sylo://message/41?thread=${"a".repeat(65)}`,
      "sylo://message/41?quote=hello",
      "sylo://notes/41",
      "SYLO://message/41",
      " sylo://message/41",
      "https://example.com/sylo://message/41",
      "javascript:alert(1)",
    ]) {
      expect(messageLinkOf(href), href).toBeUndefined();
    }
  });
});

describe("opening one", () => {
  it("hands the message to Chat's opener, once", () => {
    const opened = vi.fn<(link: MessageLink) => void>();
    setMessageLinkOpener(opened);
    expect(openMessageLink("sylo://message/41?thread=side-1")).toBe(true);
    expect(opened).toHaveBeenCalledExactlyOnceWith({ seq: 41, thread: "side-1" });
  });

  it("is not a link while Chat has not said how, and never opens what is not an address of a message", () => {
    expect(openMessageLink("sylo://message/41")).toBe(false);
    const opened = vi.fn();
    setMessageLinkOpener(opened);
    expect(openMessageLink("https://example.com")).toBe(false);
    expect(openMessageLink("sylo://message/41?x=1")).toBe(false);
    expect(opened).not.toHaveBeenCalled();
  });
});

describe("an address of the app's own scheme", () => {
  it("is dead unless it is exactly a message's, so it is drawn as plain words", () => {
    expect(deadAppLink("sylo://message/41")).toBe(false);
    expect(deadAppLink("sylo://message/41?thread=side-1")).toBe(false);
    expect(deadAppLink("sylo://message/41?quote=x")).toBe(true);
    expect(deadAppLink("SYLO://notes/1")).toBe(true);
    expect(deadAppLink("sylo-dev://chat")).toBe(true);
    expect(deadAppLink("https://sylo.im")).toBe(false);
    expect(deadAppLink("tel:+15551234")).toBe(false);
  });
});
