import { readChromeConfig } from "@sylo/protocol/box/chrome-config";
import { describe, expect, it } from "vitest";
import { chromeConfig } from "./chrome-config.ts";
import { admittedFrame } from "./chrome-grant.ts";

describe("the settings the edge sends a paired Chrome", () => {
  it("are all well formed, so none is dropped on the way in", () => {
    expect(readChromeConfig(chromeConfig())).toEqual(chromeConfig());
  });

  it("go with the admission, after the member an older extension reads", () => {
    const frame = admittedFrame(1234);
    expect(frame.startsWith('{"v":1,"type":"box_admitted","exp":1234')).toBe(true);
    expect(JSON.parse(frame)).toEqual({ v: 1, type: "box_admitted", exp: 1234, config: chromeConfig() });
  });

  it("carry no code and no address: only numbers, a colour and short lines", () => {
    const walk = (value: unknown): void => {
      if (typeof value === "object" && value !== null) {
        Object.values(value).forEach(walk);
      } else {
        expect(["number", "string"]).toContain(typeof value);
        if (typeof value === "string") {
          expect(value).not.toMatch(/https?:|<|\/\/|=>|\(\)/);
        }
      }
    };
    walk(chromeConfig());
  });
});
