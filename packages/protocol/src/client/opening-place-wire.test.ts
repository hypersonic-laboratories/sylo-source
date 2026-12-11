// The guided start's place step on the wire (client protocol, capability `opening_place`; change `opening_place`): the marker's place member, the step of an answer, the
// PlaceAsk card, and what a connection that did not say the capability is sent.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame } from "./codec.ts";
import { onboardingFrameSchema, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { uiTextFor, validateUiBlock } from "./ui.ts";

const SPEAKS = { minor: PROTOCOL_MINOR, caps: new Set(["opening_place"]) };
const SILENT = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
/** What a connection reads of a frame the server sends it. */
function roundTrip(frame: ServerFrame, speech: { readonly minor: number; readonly caps: ReadonlySet<string> }): unknown {
  const read = decodeServerFrame(encodeServerFrame(frame, speech));
  return read.ok ? read.frame : read;
}
const marker: ServerFrame = { type: "onboarding", email: "checked", import: "skipped", place: "asked" };

describe("the onboarding marker's place", () => {
  it("is sent to a connection that said opening_place, and left off for one that did not", () => {
    expect(roundTrip(marker, SPEAKS)).toEqual(marker);
    expect(roundTrip(marker, SILENT)).toEqual({ type: "onboarding", email: "checked", import: "skipped" });
    expect(roundTrip({ type: "onboarding", email: "open", import: "open" }, SILENT)).toEqual({
      type: "onboarding",
      email: "open",
      import: "open",
    });
  });

  it("knows four states and no other", () => {
    for (const place of ["open", "asked", "set", "skipped"]) {
      expect(onboardingFrameSchema.safeParse({ type: "onboarding", email: "open", import: "open", place }).success).toBe(true);
    }
    expect(onboardingFrameSchema.safeParse({ type: "onboarding", email: "open", import: "open", place: "later" }).success).toBe(false);
  });
});

describe("the place step of an answer", () => {
  it("skips the place step like the other two", () => {
    const frame = { type: "onboarding_answer", opId: "op-1", step: "place", answer: "skip" } as const;
    const read = decodeClientFrame(encodeClientFrame(frame));
    expect(read.ok && read.frame).toEqual(frame);
  });
});

describe("the PlaceAsk card", () => {
  const body = "root = Stack([c])\nc = PlaceAsk()";
  const written = `Where are you based?\n\n\`\`\`sylo-ui\n${body}\n\`\`\``;

  it("is a block of its own, read as written by a connection that said the capability", () => {
    expect(validateUiBlock(body).kind).toBe("ui");
    expect(uiTextFor(written, SPEAKS)).toBe(written);
  });

  it("reads as plain words for a connection that did not, so the card is never a raw block", () => {
    const plain = uiTextFor(written, SILENT);
    expect(plain).not.toContain("PlaceAsk");
    expect(plain).not.toContain("sylo-ui");
    expect(plain).toContain("where you're based");
  });
});
