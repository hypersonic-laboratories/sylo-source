/**
 * The sign-in walk's screens (src/screens/(onboarding), the route files' real modules), as one table: `walkScreen` (./walk-screen) looks a route's screen up here.
 * The web fetches it as a chunk of its own the first time the walk is shown, so a signed-in first load carries none of it; phones read it with the app. Add a
 * screen here when you add a route to the walk's group (./walk.test.ts holds the two to each other).
 */
import type { ComponentType } from "react";

import w0 from "@/screens/(onboarding)/_layout";
import w1 from "@/screens/(onboarding)/arrival";
import w2 from "@/screens/(onboarding)/autonomy";
import w3 from "@/screens/(onboarding)/computer-words";
import w4 from "@/screens/(onboarding)/connect";
import w5 from "@/screens/(onboarding)/connect-sheet";
import w31 from "@/screens/(onboarding)/consent";
import w6 from "@/screens/(onboarding)/country";
import w7 from "@/screens/(onboarding)/egg";
import w8 from "@/screens/(onboarding)/guide";
import w9 from "@/screens/(onboarding)/guide-connect";
import w10 from "@/screens/(onboarding)/guide-import";
import w11 from "@/screens/(onboarding)/join";
import w12 from "@/screens/(onboarding)/keys";
import w13 from "@/screens/(onboarding)/kit";
import w14 from "@/screens/(onboarding)/name";
import w15 from "@/screens/(onboarding)/new-device";
import w16 from "@/screens/(onboarding)/phone";
import w17 from "@/screens/(onboarding)/phone-code";
import w18 from "@/screens/(onboarding)/recovery-words";
import w32 from "@/screens/(onboarding)/server";
import w19 from "@/screens/(onboarding)/sign-in";
import w20 from "@/screens/(onboarding)/verify";
import w21 from "@/screens/(onboarding)/where/allow";
import w22 from "@/screens/(onboarding)/where/approve";
import w23 from "@/screens/(onboarding)/where/chrome";
import w24 from "@/screens/(onboarding)/where/connected";
import w25 from "@/screens/(onboarding)/where/index";
import w26 from "@/screens/(onboarding)/where/keep-on";
import w27 from "@/screens/(onboarding)/where/moving";
import w28 from "@/screens/(onboarding)/where/setup";
import w29 from "@/screens/(onboarding)/where/waiting";
import w30 from "@/screens/(onboarding)/where/which";

/** Each walk route's screen by its key (its path under src/app, without the extension), as a function: a lookup reads only the screen it draws. */
export const WALK_SCREENS: Record<string, () => ComponentType> = {
  "(onboarding)/_layout": () => w0,
  "(onboarding)/arrival": () => w1,
  "(onboarding)/autonomy": () => w2,
  "(onboarding)/computer-words": () => w3,
  "(onboarding)/connect": () => w4,
  "(onboarding)/connect-sheet": () => w5,
  "(onboarding)/consent": () => w31,
  "(onboarding)/country": () => w6,
  "(onboarding)/egg": () => w7,
  "(onboarding)/guide": () => w8,
  "(onboarding)/guide-connect": () => w9,
  "(onboarding)/guide-import": () => w10,
  "(onboarding)/join": () => w11,
  "(onboarding)/keys": () => w12,
  "(onboarding)/kit": () => w13,
  "(onboarding)/name": () => w14,
  "(onboarding)/new-device": () => w15,
  "(onboarding)/phone": () => w16,
  "(onboarding)/phone-code": () => w17,
  "(onboarding)/recovery-words": () => w18,
  "(onboarding)/server": () => w32,
  "(onboarding)/sign-in": () => w19,
  "(onboarding)/verify": () => w20,
  "(onboarding)/where/allow": () => w21,
  "(onboarding)/where/approve": () => w22,
  "(onboarding)/where/chrome": () => w23,
  "(onboarding)/where/connected": () => w24,
  "(onboarding)/where/index": () => w25,
  "(onboarding)/where/keep-on": () => w26,
  "(onboarding)/where/moving": () => w27,
  "(onboarding)/where/setup": () => w28,
  "(onboarding)/where/waiting": () => w29,
  "(onboarding)/where/which": () => w30,
};
