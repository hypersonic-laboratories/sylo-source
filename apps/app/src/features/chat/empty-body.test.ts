import { describe, expect, test } from "vitest";

import { emptyBody } from "./empty-body";

const base = { signedOut: false, side: false, read: false, synced: true, emptyDrawn: true };

describe("what an empty chat draws", () => {
  test("a side chat whose newest page was not read draws bones, whatever else is going on: busy, offline, before its sync, before its read", () => {
    expect(emptyBody({ ...base, side: true, read: false })).toBe("bones");
    expect(emptyBody({ ...base, side: true, read: false, synced: false })).toBe("bones");
  });

  test("a side chat draws nothing only once its newest page was read or cannot be asked for", () => {
    expect(emptyBody({ ...base, side: true, read: true })).toBe("blank");
    expect(emptyBody({ ...base, side: true, read: true, synced: false })).toBe("blank");
  });

  test("the main chat draws its first-run page only once it has synced, drew no row and its newest page was read", () => {
    expect(emptyBody({ ...base, read: true })).toBe("first-run");
    expect(emptyBody({ ...base, read: false })).toBe("bones");
    expect(emptyBody({ ...base, read: true, synced: false })).toBe("bones");
    expect(emptyBody({ ...base, read: true, emptyDrawn: false })).toBe("bones");
  });

  test("the main chat stays blank instead of its first-run page while the greeting is on its way, and draws bones as ever before it has read", () => {
    expect(emptyBody({ ...base, read: true, greeting: true })).toBe("blank");
    expect(emptyBody({ ...base, read: false, greeting: true })).toBe("bones");
    expect(emptyBody({ ...base, read: true, greeting: false })).toBe("first-run");
    expect(emptyBody({ ...base, side: true, read: true, greeting: true })).toBe("blank");
    expect(emptyBody({ ...base, signedOut: true, greeting: true })).toBe("signed-out");
  });

  test("signed out says so, in any chat", () => {
    expect(emptyBody({ ...base, signedOut: true, side: true, read: true })).toBe("signed-out");
    expect(emptyBody({ ...base, signedOut: true })).toBe("signed-out");
  });
});
