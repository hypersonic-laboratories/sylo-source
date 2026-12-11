// Rule 591's push for a sign-in request, as one table: what the window's end weighs, and what it decides (change `signin-site-asks-once`: a `level` hold at
// Transcendence is asked of the phones, so the task does not wait unseen).
import { describe, expect, it } from "vitest";
import { signinPush } from "./signin-push.ts";

const base = { open: true, texted: false, actsFirst: false, level: false, front: false };

describe("whether a sign-in request is pushed to the person's phones", () => {
  it("below Transcendence: an open request with no one in front, whatever a device said", () => {
    expect(signinPush(base)).toEqual({ sent: true, why: "asked" });
    expect(signinPush({ ...base, level: true })).toEqual({ sent: true, why: "asked" });
    expect(signinPush({ ...base, front: true })).toEqual({ sent: false, why: "in_front" });
    expect(signinPush({ ...base, open: false })).toMatchObject({ sent: false });
  });

  it("at Transcendence acting first: nothing, unless a device said level or a texted code waits on the person", () => {
    expect(signinPush({ ...base, actsFirst: true })).toEqual({ sent: false, why: "acts_first" });
    expect(signinPush({ ...base, actsFirst: true, level: true })).toEqual({ sent: true, why: "level" });
    expect(signinPush({ ...base, actsFirst: true, texted: true })).toEqual({ sent: true, why: "texted" });
    // still never while the person is in front of a device, where the card is drawn, nor for a request that is over
    expect(signinPush({ ...base, actsFirst: true, level: true, front: true })).toEqual({ sent: false, why: "in_front" });
    expect(signinPush({ ...base, actsFirst: true, level: true, open: false })).toMatchObject({ sent: false });
  });

  it("lab: a request no device could answer is pushed at Transcendence too, unless a device is in front", () => {
    expect(signinPush({ ...base, actsFirst: true, unanswered: true })).toEqual({ sent: true, why: "no_device" });
    expect(signinPush({ ...base, unanswered: true })).toEqual({ sent: true, why: "no_device" });
    expect(signinPush({ ...base, actsFirst: true, unanswered: true, front: true })).toEqual({ sent: false, why: "in_front" });
    expect(signinPush({ ...base, actsFirst: true, unanswered: true, open: false })).toMatchObject({ sent: false });
  });
});
