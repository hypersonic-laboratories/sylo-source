import { describe, expect, it } from "vitest";
import type { Mode } from "./composer-rules";
import { circleOf, LIFT_MS, LIFT_PT, liftLeft, liftSpan, RETURN_MS, SWAP_SCALE, slotLook } from "./slot-look";

const MODES: readonly Mode[] = ["idle", "send", "stop"];

describe("slotLook at rest", () => {
  it("draws the mic and the circle side by side in every mode: the mic is never hidden", () => {
    for (const mode of MODES) {
      expect(slotLook(mode, false, false), mode).toMatchObject({ mic: 1, micAside: 1 });
    }
  });

  it("never moves the mic or the circle between modes, so the field does not change its width when words appear or a turn starts", () => {
    const at = (mode: Mode) => {
      const { mic, micAside } = slotLook(mode, false, false);
      return { mic, micAside };
    };
    expect(at("send")).toEqual(at("idle"));
    expect(at("stop")).toEqual(at("idle"));
  });

  it("draws the quiet arrow at rest, the arrow in the chat's colour with something to send, and stop while a turn runs", () => {
    expect(slotLook("idle", false, false).arrow).toEqual({ opacity: 1, lift: 0, scale: 1 });
    expect(slotLook("idle", false, false).stop.opacity).toBe(0);
    expect(slotLook("send", false, false).arrow).toEqual({ opacity: 1, lift: 0, scale: 1 });
    expect(slotLook("stop", false, false).stop).toEqual({ opacity: 1, scale: 1 });
    expect(slotLook("stop", false, false).arrow.opacity).toBe(0);
  });

  it("gives the circle the whole row only where a take cannot be written down (no mic, no slot held for it)", () => {
    for (const mode of MODES) {
      expect(slotLook(mode, false, false, false), mode).toMatchObject({ mic: 0, micAside: 0 });
    }
  });

  it("never draws the arrow and the stop square together, nor nothing at all", () => {
    for (const mode of MODES) {
      const look = slotLook(mode, false, false);
      expect(look.arrow.opacity + look.stop.opacity, mode).toBe(1);
    }
  });
});

describe("circleOf: what the circle beside the mic says", () => {
  it("is Send, dimmed and not pressable, with nothing to send, and says what to do", () => {
    expect(circleOf("idle", "Sylo")).toEqual({ label: "Send", disabled: true, hint: "Type a message first" });
  });

  it("is Send and pressable with something to send", () => {
    expect(circleOf("send", "Sylo")).toEqual({ label: "Send", disabled: false, hint: undefined });
  });

  it("is Stop, named for who is working, while a turn can be stopped", () => {
    expect(circleOf("stop", "Sylo")).toEqual({ label: "Stop Sylo", disabled: false, hint: undefined });
  });
});

describe("slotLook after a send lifted the arrow", () => {
  it("sends the arrow up and out", () => {
    expect(slotLook("send", true, false).arrow).toEqual({ opacity: 0, lift: -LIFT_PT, scale: SWAP_SCALE });
  });

  it("keeps the arrow drawn, in place, under Reduce Motion: a held send does not blank the circle", () => {
    expect(slotLook("send", true, true).arrow).toEqual({ opacity: 1, lift: 0, scale: 1 });
  });

  it("comes home when the lift is over, in any mode: the arrow is drawn whenever send is", () => {
    // the bug: the lift ended only when the mode changed, so a send that left the words in the field kept the arrow away for good
    expect(slotLook("send", false, false).arrow.opacity).toBe(1);
    expect(slotLook("send", true, false).arrow.opacity).toBe(0);
  });
});

describe("liftLeft", () => {
  it("ends a lift under send as soon as the arrow has left, so a send that keeps its words (held, refused) brings the arrow back", () => {
    expect(liftLeft("send", 0)).toBe(LIFT_MS);
    expect(liftLeft("send", LIFT_MS)).toBe(0);
    expect(liftLeft("send", 5000)).toBe(0);
  });

  it("holds the arrow out for the return window while the slot is quiet or stop may still take it", () => {
    expect(liftSpan("idle")).toBe(RETURN_MS);
    expect(liftSpan("stop")).toBe(RETURN_MS);
    expect(liftLeft("idle", 100)).toBe(RETURN_MS - 100);
  });

  it("never waits a negative time", () => {
    for (const mode of MODES) expect(liftLeft(mode, 99999), mode).toBe(0);
  });

  it("shortens a wait already running when new words turn the quiet slot into send", () => {
    // 250 ms after the press the quiet slot would wait 350 ms more; words arrive: send only needs what is left of the lift (none)
    expect(liftLeft("idle", 250)).toBe(350);
    expect(liftLeft("send", 250)).toBe(0);
  });
});
