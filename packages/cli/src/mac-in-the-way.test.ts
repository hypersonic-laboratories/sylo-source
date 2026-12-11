import { OP_WORDS } from "@sylo/protocol/work-ledger";
import { describe, expect, test } from "vitest";
import { inTheWay, OBSCURED_MESSAGE, PERSON_ACTIVE_MESSAGE } from "./mac-in-the-way.ts";

describe("the words that say the person's own use of their Mac is in the way", () => {
  test("are the words the Mac's refusals carry", () => {
    expect(OP_WORDS.person_active.message).toBe(PERSON_ACTIVE_MESSAGE);
    expect(OP_WORDS.obscured.message).toBe(OBSCURED_MESSAGE);
  });

  test("are told from any other refusal", () => {
    expect(inTheWay(`Error: ${PERSON_ACTIVE_MESSAGE}`)).toBe(true);
    expect(inTheWay("Their Mac is paused: the person stopped everything there.")).toBe(false);
  });
});
