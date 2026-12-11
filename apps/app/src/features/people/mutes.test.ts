// The mute list: content-free (account ids and times), its check, its bounds, and gone at sign-out.
import { beforeEach, describe, expect, it } from "vitest";
import { forgetMutes, isMuted, MAX_MUTES, useMutes } from "./mutes";

// made-up account ids: b64u of 32 bytes
const A = `${"Q".repeat(42)}E`;
const B = `${"g".repeat(42)}A`;

beforeEach(() => forgetMutes());

describe("mutes", () => {
  it("mutes and unmutes an account, and the check follows", () => {
    expect(isMuted(A)).toBe(false);
    expect(useMutes.getState().mute(A, 5)).toBe(true);
    expect(isMuted(A)).toBe(true);
    expect(isMuted(B)).toBe(false);
    useMutes.getState().unmute(A);
    expect(isMuted(A)).toBe(false);
  });

  it("keeps the first time of a second mute, and holds nothing but ids and times", () => {
    useMutes.getState().mute(A, 5);
    useMutes.getState().mute(A, 9);
    expect(useMutes.getState().muted).toEqual({ [A]: 5 });
  });

  it("refuses an id that isn't an account's, and a list at its bound", () => {
    expect(useMutes.getState().mute("not-an-account")).toBe(false);
    expect(useMutes.getState().mute(`${"Q".repeat(42)}F`)).toBe(false);
    const full = Object.fromEntries(Array.from({ length: MAX_MUTES }, (_, i) => [`${i}`, 1]));
    useMutes.setState({ muted: full });
    expect(useMutes.getState().mute(A)).toBe(false);
  });

  it("are all forgotten at sign-out", () => {
    useMutes.getState().mute(A);
    useMutes.getState().mute(B);
    forgetMutes();
    expect(useMutes.getState().muted).toEqual({});
  });

  it("never answers a name an object already has as muted", () => {
    expect(isMuted("constructor")).toBe(false);
    expect(isMuted("__proto__")).toBe(false);
  });
});
