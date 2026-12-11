// "Let Sylo enhance this" on the wire (client protocol rule 1116), in workerd: an ask is answered once, by its `ask`, to the asking connection alone; a
// connection that did not say `look_recipe` is refused the frame; a connection's seventh ask in a minute is told `busy` before anything is spent on it.
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { LOOK_ASKS_PER_MINUTE } from "@sylo/protocol/client/look-recipe";
import { describe, expect, it } from "vitest";
import { connect } from "./test-device.ts";

const band = { mean: 310, lo: 20, hi: 840, color: "#7A5A6E" };
const ask = (id: string): ClientFrame => ({
  type: "look_recipe_ask",
  ask: id,
  brief: {
    v: 1,
    shape: "phone",
    size: { width: 1290, height: 2580 },
    measured: { whole: band, top: band, middle: band, bottom: band, busy: 31, colors: ["#E08A4A"] },
    ranges: { blur: [4, 44], dark: [585, 940], light: null, grain: [0, 140], dither: [0, 1000], tint: [0, 350] },
    now: { blur: 4, dark: 585, light: null, grain: 0, dither: 0, tint: null, focal: { x: 500, y: 500 } },
    highlight: "#2A70B8",
  },
  // a JPEG's first bytes: enough to be a picture's bytes on the wire (no model looks at it here)
  picture: { mime: "image/jpeg", data: "_9j_4AAQSkZJRgABAQ" },
});
const result = (id: string) => (frame: ServerFrame) => frame.type === "look_recipe_result" && frame.ask === id;

describe("look_recipe_ask", () => {
  it("is answered once by its ask, to the asking connection alone, with a recipe or one fixed code", async () => {
    const asker = await connect("look recipe one");
    const other = await connect("look recipe one");
    await asker.open(0, CAPS_MINOR, "test/1.0", ["look_recipe"]);
    await other.open(0, CAPS_MINOR, "test/1.0", ["look_recipe"]);
    asker.send(ask("first1"));
    const { frame } = await asker.until(result("first1"));
    // this test's Sylo has no model that looks at pictures: the ask ends in a code, never a throw and never silence
    expect(frame).toMatchObject({ type: "look_recipe_result", ask: "first1", ok: false });
    expect(["unavailable", "failed", "no_keys"]).toContain((frame as { code?: string }).code);
    expect((await other.drain()).some((sent) => sent.type === "look_recipe_result")).toBe(false);
  });

  it("is refused on a connection that did not say the capability, which is sent no result", async () => {
    const device = await connect("look recipe no cap");
    await device.open(0, CAPS_MINOR, "test/1.0", ["tapped"]);
    device.send(ask("nocap1"));
    const sent = await device.answered();
    expect(sent.some((frame) => frame.type === "look_recipe_result")).toBe(false);
    expect(sent.some((frame) => frame.type === "error" && frame.code === "unknown_frame")).toBe(true);
  });

  it("tells a connection busy past its minute, before anything is spent", async () => {
    const device = await connect("look recipe busy");
    await device.open(0, CAPS_MINOR, "test/1.0", ["look_recipe"]);
    for (let n = 0; n <= LOOK_ASKS_PER_MINUTE; n += 1) {
      device.send(ask(`many${n}`));
    }
    const { frame } = await device.until(result(`many${LOOK_ASKS_PER_MINUTE}`));
    expect(frame).toEqual({ type: "look_recipe_result", ask: `many${LOOK_ASKS_PER_MINUTE}`, ok: false, code: "busy" });
  });
});
