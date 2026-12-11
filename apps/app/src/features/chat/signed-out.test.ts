import { describe, expect, it } from "vitest";
import type { ChatSnapshot } from "@/core/chat/store";
import { isSignedOut, SIGN_IN_AGAIN, SIGNED_OUT_LEDE, SIGNED_OUT_NOT_SENT, SIGNED_OUT_STRIP, SIGNED_OUT_TITLE } from "./signed-out";

type Facts = Pick<ChatSnapshot, "isOpen" | "status">;

const closed = (status: ChatSnapshot["status"]): Facts => ({ isOpen: false, status });

describe("isSignedOut", () => {
  it("is true only when the connection is closed because the device is signed out", () => {
    expect(isSignedOut(closed({ kind: "no_credentials", reason: "signed_out" }))).toBe(true);
    for (const reason of ["no_account", "sign_in_again", "no_screen_lock", "no_secure_hardware", "no_keys"] as const) {
      expect(isSignedOut(closed({ kind: "no_credentials", reason }))).toBe(false);
    }
    expect(isSignedOut(closed({ kind: "retrying", attempt: 3, delayMs: 0, wasOpened: false }))).toBe(false);
    expect(isSignedOut(closed({ kind: "stopped" }))).toBe(false);
  });

  it("is false while the connection is open, whatever status it last had", () => {
    expect(isSignedOut({ isOpen: true, status: { kind: "no_credentials", reason: "signed_out" } })).toBe(false);
  });
});

describe("the words", () => {
  it("say it plainly, offer the way back in, and never name the being a bot, agent or assistant", () => {
    const all = [SIGNED_OUT_TITLE(), SIGNED_OUT_LEDE(), SIGN_IN_AGAIN(), SIGNED_OUT_STRIP(), SIGNED_OUT_NOT_SENT()].join(" ");
    expect(all).toMatch(/signed out/i);
    expect(SIGNED_OUT_NOT_SENT()).toMatch(/^Not sent/);
    expect(all).toMatch(/sign in again/i);
    expect(all).not.toMatch(/\b(agent|assistant|bot)\b/i);
  });
});
