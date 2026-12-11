// The pairing's name for a computer turned into its device id: from the approval held in memory, else exactly one device of this device's own
// verified list that carries that name, added after the computer was set up and by this device; none or two, and nothing is guessed.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { approvedComputer, forgetApproved, JOINED_CLOCK_SLACK_MS, joinedDevice, type ListedComputer, rememberApproved } from "./joined.ts";

const id = (byte: number) => encodeBase64url(new Uint8Array(32).fill(byte));
const ME = id(1);
const MAC = id(2);
const OLD_MAC = id(3);
const SET_UP_AT = Date.UTC(2026, 10, 1, 12, 0, 0);
const NAME = "MacBook Air on macOS 27";

const listed = (more: ListedComputer[]): ListedComputer[] => [{ id: ME, label: "iPhone 17 on iOS 27", isThis: true }, ...more];

afterEach(() => forgetApproved());

describe("which device the computer the person approved is", () => {
  it("is the device the approval named, held in memory beside its name", () => {
    rememberApproved({ label: NAME, device: MAC });
    expect(approvedComputer()).toEqual({ label: NAME, device: MAC });
    const joined = joinedDevice({ computer: NAME, approved: approvedComputer(), listed: [], me: undefined, since: SET_UP_AT });
    expect(joined).toEqual({ ok: true, device: new Uint8Array(32).fill(2) });
    // another name is not that approval: the list decides, and it lists nothing
    expect(joinedDevice({ computer: "Mac mini on macOS 27", approved: approvedComputer(), listed: [], me: ME, since: SET_UP_AT })).toEqual({
      ok: false,
      code: "none",
    });
    forgetApproved();
    expect(approvedComputer()).toBeUndefined();
  });

  it("after a relaunch, is the one listed device with that name, added after the setup and by this device", () => {
    const list = listed([
      { id: MAC, label: NAME, added: SET_UP_AT + 60_000, addedBy: ME, isThis: false },
      // the same name, but approved long before this setup: another computer
      { id: OLD_MAC, label: NAME, added: SET_UP_AT - 30 * 86_400_000, addedBy: ME, isThis: false },
    ]);
    expect(joinedDevice({ computer: NAME, approved: undefined, listed: list, me: ME, since: SET_UP_AT })).toEqual({
      ok: true,
      device: new Uint8Array(32).fill(2),
    });
  });

  it("is never the name alone: none answers, or two do, and nothing is guessed", () => {
    // two devices with the name, both after the setup: ambiguous
    const two = listed([
      { id: MAC, label: NAME, added: SET_UP_AT + 1, addedBy: ME, isThis: false },
      { id: OLD_MAC, label: NAME, added: SET_UP_AT + 2, addedBy: ME, isThis: false },
    ]);
    expect(joinedDevice({ computer: NAME, approved: undefined, listed: two, me: ME, since: SET_UP_AT })).toEqual({ ok: false, code: "ambiguous" });
    // a device another device approved, one with no record, one with no approval time, this device itself: none of them
    const none = [
      { id: ME, label: NAME, added: SET_UP_AT + 1, isThis: true },
      { id: MAC, label: NAME, added: SET_UP_AT + 1, addedBy: OLD_MAC, isThis: false },
      { id: OLD_MAC, added: SET_UP_AT + 1, addedBy: ME, isThis: false },
      { id: id(4), label: NAME, addedBy: ME, isThis: false },
    ];
    expect(joinedDevice({ computer: NAME, approved: undefined, listed: none, me: ME, since: SET_UP_AT })).toEqual({ ok: false, code: "none" });
    expect(joinedDevice({ computer: NAME, approved: undefined, listed: [], me: ME, since: null })).toEqual({ ok: false, code: "none" });
  });

  it("reads the name as a person reads it, and allows the backend's clock its slack", () => {
    const list = listed([{ id: MAC, label: "MacBook Air on macOS 27", added: SET_UP_AT - JOINED_CLOCK_SLACK_MS + 1, addedBy: ME, isThis: false }]);
    expect(joinedDevice({ computer: "  MacBook Air on macOS 27 ", approved: undefined, listed: list, me: ME, since: SET_UP_AT }).ok).toBe(true);
    const early = listed([{ id: MAC, label: NAME, added: SET_UP_AT - JOINED_CLOCK_SLACK_MS - 1, addedBy: ME, isThis: false }]);
    expect(joinedDevice({ computer: NAME, approved: undefined, listed: early, me: ME, since: SET_UP_AT })).toEqual({ ok: false, code: "none" });
    // no setup time kept: any time, still exactly one
    expect(joinedDevice({ computer: NAME, approved: undefined, listed: early, me: ME, since: null }).ok).toBe(true);
  });
});
