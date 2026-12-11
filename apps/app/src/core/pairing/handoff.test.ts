import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { afterEach, describe, expect, it } from "vitest";
import { handOffCode, takeHandedCode, typeHandedCode } from "./handoff.ts";
import { scanned } from "./link.ts";

const CODE = "K7MPQ9WX4J";

/** A pairing core's typing side, recording what it was told in order. */
function core(): { readonly calls: string[]; type(): void; setTyped(text: string): void; submit(): void } {
  const calls: string[] = [];
  return { calls, type: () => calls.push("type"), setTyped: (text) => calls.push(`typed ${text}`), submit: () => calls.push("submit") };
}

afterEach(() => {
  takeHandedCode();
});

describe("a code handed to a pairing screen that's open", () => {
  it("goes in as the side that types it: typed whole, then submitted, as a person typing it would", () => {
    handOffCode(CODE);
    const taking = core();
    expect(typeHandedCode(taking)).toBe(true);
    expect(taking.calls).toEqual(["type", `typed ${CODE}`, "submit"]);
  });

  it("is taken once: a second look finds nothing, and tells the core nothing", () => {
    handOffCode(CODE);
    typeHandedCode(core());
    const again = core();
    expect(typeHandedCode(again)).toBe(false);
    expect(again.calls).toEqual([]);
  });

  it("is what the scanner hands over for this build's link, and nothing for a stray QR", () => {
    const taking = core();
    expect(scanned("https://example.com/p#K7MPQ9WX4J", "staging")).toBe(false);
    expect(typeHandedCode(taking)).toBe(false);
    expect(scanned(`https://${STAGING_LINK_HOST}/p#${CODE}`, "staging")).toBe(true);
    expect(typeHandedCode(taking)).toBe(true);
    expect(taking.calls).toEqual(["type", `typed ${CODE}`, "submit"]);
  });
});

describe("a code the extension's host handed over", () => {
  const chromeCore = () => ({ ...core(), requireChrome() {} });

  it("is marked as the extension's and taken with its mark: the core is held to a Chrome's offer before the code goes in", () => {
    const calls: string[] = [];
    const taking = {
      type: () => calls.push("type"),
      setTyped: (text: string) => calls.push(`typed ${text}`),
      submit: () => calls.push("submit"),
      requireChrome: () => calls.push("chrome only"),
    };
    handOffCode(CODE, { fromExtension: true });
    expect(typeHandedCode(taking)).toBe(true);
    expect(calls).toEqual(["type", "chrome only", `typed ${CODE}`, "submit"]);
    // the mark went with the code: the next one, handed from a scan, is not held to a Chrome
    calls.length = 0;
    handOffCode(CODE);
    expect(typeHandedCode(taking)).toBe(true);
    expect(calls).toEqual(["type", `typed ${CODE}`, "submit"]);
  });

  it("goes to no core that cannot hold it to a Chrome's offer, and is gone either way", () => {
    handOffCode(CODE, { fromExtension: true });
    const taking = core();
    expect(typeHandedCode(taking)).toBe(false);
    expect(taking.calls).toEqual([]);
    expect(typeHandedCode(chromeCore())).toBe(false);
  });
});
