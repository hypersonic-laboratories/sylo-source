import { describe, expect, it } from "vitest";

import { FILL_STATUS_KEY, type FillSource, fillStatusOf } from "./fill-status";

const chat = (autonomy: FillSource["autonomy"]): FillSource => ({ autonomy });
const ops = new Map();
const set = { state: "set", level: "transcendence", acts: "transcendence", ops } as const;

describe("what the page says about the level", () => {
  it("names the level the server acts at, not the one chosen, and only once the app has been told it", () => {
    for (const acts of ["conservative", "proactive", "transcendence"] as const) {
      expect(fillStatusOf(chat({ state: "set", level: "transcendence", acts, ops })).acts).toBe(acts);
    }
    // chosen Transcendence, but the server still acts at Proactive (no envelope in force): the page says proactive
    expect(fillStatusOf(chat({ state: "set", level: "transcendence", acts: "proactive", ops })).acts).toBe("proactive");
    for (const state of ["offline", "unsupported", "waiting", "unavailable"] as const) {
      expect(fillStatusOf(chat({ state, acts: "conservative", ops })).acts).toBe("unheard");
    }
  });

  it("says unheard while there is no chat, and carries nothing else: no word of any switch", () => {
    expect(fillStatusOf(undefined)).toEqual({ acts: "unheard" });
    expect(Object.keys(fillStatusOf(chat({ ...set, version: 3, store: "secret" })))).toEqual(["acts"]);
  });

  it("is read when asked, so a level that changes afterwards reads as it is then", () => {
    let held: FillSource["autonomy"] = set;
    const live = {
      get autonomy() {
        return held;
      },
    };
    expect(fillStatusOf(live).acts).toBe("transcendence");
    held = { state: "set", level: "proactive", acts: "proactive", ops };
    expect(fillStatusOf(live).acts).toBe("proactive");
    held = { state: "offline", acts: "conservative", ops };
    expect(fillStatusOf(live).acts).toBe("unheard");
  });

  it("is kept under the name the runner asks for", () => {
    expect(FILL_STATUS_KEY).toBe("__syloFillStatus");
  });
});
