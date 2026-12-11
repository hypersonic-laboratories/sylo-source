// The new-device page apart from its look: the three steps follow the pairing, and the offer of the recovery words is promoted after a minute
// of nobody answering, stays promoted, and never takes the person to the words by itself.
import { describe, expect, it } from "vitest";

import type { JoinStep } from "../../../core/pairing/joiner";
import { NEW_DEVICE, newDeviceSteps, PROMOTE_MS, rowLabel, WordsOffer } from "./new-device";

/** A clock whose timers run only when the test moves it on. */
function fakeClock() {
  let at = 0;
  const timers = new Map<number, { at: number; run: () => void }>();
  let next = 0;
  return {
    clock: {
      setTimeout: (run: () => void, ms: number) => {
        next += 1;
        timers.set(next, { at: at + ms, run });
        return next;
      },
      clearTimeout: (timer: unknown) => {
        timers.delete(timer as number);
      },
    },
    advance(ms: number) {
      at += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.at <= at) {
          timers.delete(id);
          timer.run();
        }
      }
    },
    pending: () => timers.size,
  };
}

describe("the steps", () => {
  it("signing in is done, the other device is waited for while the code shows, and nothing is connected yet", () => {
    for (const step of ["idle", "starting", "showing", "typing"] as const) {
      expect(newDeviceSteps(step, "phone").map((row) => [row.key, row.state])).toEqual([
        ["signed-in", "done"],
        ["approve", "now"],
        ["connected", "next"],
      ]);
    }
    const [signedIn, approve] = newDeviceSteps("showing", "phone");
    expect(signedIn?.title).toBe("Signed in on this phone");
    expect(approve?.line).toContain("Settings, Devices, Add a device");
  });

  it("says the other devices were told only once a push service took the join notice for one; otherwise the way there by hand", () => {
    expect(newDeviceSteps("showing", "phone", "sent")[1]?.line).toBe("We let your other devices know. Enter this code on one of them.");
    expect(newDeviceSteps("showing", "phone", "none")[1]?.line).toContain("Settings, Devices, Add a device");
    expect(newDeviceSteps("showing", "phone")[1]?.line).toContain("Settings, Devices, Add a device");
  });

  it("follows the pairing to the end: approving there, connecting, connected", () => {
    const states = (step: JoinStep) => newDeviceSteps(step, "Mac").map((row) => row.state);
    expect(states("waiting")).toEqual(["done", "now", "next"]);
    expect(states("joining")).toEqual(["done", "done", "now"]);
    expect(states("joined")).toEqual(["done", "done", "done"]);
    expect(states("ended")).toEqual(["done", "stopped", "next"]);
    expect(newDeviceSteps("joined", "Mac")[0]?.title).toBe("Signed in on this Mac");
  });

  it("reads each row's state to a screen reader", () => {
    const [signedIn, approve, connected] = newDeviceSteps("showing", "phone");
    expect(signedIn && rowLabel(signedIn)).toBe("Signed in on this phone, done");
    expect(approve && rowLabel(approve)).toMatch(/^Waiting for your other device, in progress\. Open Sylo there/);
    expect(connected && rowLabel(connected)).toBe("Connected, not yet");
  });

  it("names the device it's on", () => {
    expect(NEW_DEVICE.title("phone")).toBe("This phone is new here.");
    expect(NEW_DEVICE.title("PC")).toBe("This PC is new here.");
  });
});

describe("the offer of the recovery words", () => {
  it("is quiet for the first minute, promoted after it, and never goes to the words by itself", () => {
    const t = fakeClock();
    let went = 0;
    let heard = 0;
    const offer = new WordsOffer(() => {
      went += 1;
    }, t.clock);
    offer.subscribe(() => {
      heard += 1;
    });
    offer.start();
    t.advance(PROMOTE_MS - 1);
    expect(offer.shows("showing")).toBe("quiet");
    t.advance(1);
    expect(offer.shows("showing")).toBe("promoted");
    expect(heard).toBe(1);
    // an hour on the page, codes renewing all the while: still here, still only offered
    for (let minute = 0; minute < 60; minute += 1) {
      t.advance(60_000);
      expect(offer.shows(minute % 2 === 0 ? "starting" : "showing")).toBe("promoted");
    }
    expect(went).toBe(0);
    expect(t.pending()).toBe(0);
    offer.choose();
    expect(went).toBe(1);
  });

  it("is quiet while the other device has the code, and promoted again if that pairing ends", () => {
    const t = fakeClock();
    const offer = new WordsOffer(() => {}, t.clock);
    offer.start();
    t.advance(PROMOTE_MS);
    for (const step of ["finding", "waiting", "joining", "joined"] as const) expect(offer.shows(step)).toBe("quiet");
    expect(offer.shows("ended")).toBe("promoted");
  });

  it("starts its minute once, and a page that goes away leaves no timer", () => {
    const t = fakeClock();
    const offer = new WordsOffer(() => {}, t.clock);
    offer.start();
    offer.start();
    expect(t.pending()).toBe(1);
    offer.stop();
    expect(t.pending()).toBe(0);
    t.advance(PROMOTE_MS * 2);
    expect(offer.isPromoted()).toBe(false);
  });
});
