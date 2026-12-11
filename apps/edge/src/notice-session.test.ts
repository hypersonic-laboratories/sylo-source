// Which devices read a coding session's key in a notice (notice-session.ts): the key is sealed in only when every device the head lists says so.
import { describe, expect, it } from "vitest";
import { SessionNoticeDevices } from "./notice-session.ts";

function devices() {
  const kept = new Map<string, unknown>();
  return new SessionNoticeDevices({ get: <T>(key: string) => kept.get(key) as T | undefined, put: (key, value) => void kept.set(key, value) }, "k");
}

describe("the devices that read a session's key in a notice", () => {
  it("is false with no device listed, and for a device never heard from", () => {
    const seen = devices();
    expect(seen.allRead([])).toBe(false);
    expect(seen.allRead(["a"])).toBe(false);
  });

  it("is true only when every listed device said it does, so one older device keeps today's notice for all", () => {
    const seen = devices();
    seen.saw("a", true);
    expect(seen.allRead(["a"])).toBe(true);
    expect(seen.allRead(["a", "b"])).toBe(false);
    seen.saw("b", true);
    expect(seen.allRead(["a", "b"])).toBe(true);
  });

  it("takes a device's latest word, and ignores a device the head no longer lists", () => {
    const seen = devices();
    seen.saw("a", true);
    seen.saw("gone", true);
    expect(seen.allRead(["a"])).toBe(true);
    seen.saw("a", false);
    expect(seen.allRead(["a"])).toBe(false);
  });
});
