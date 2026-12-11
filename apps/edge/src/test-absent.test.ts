import { describe, expect, it } from "vitest";
import { holds } from "./test-absent.ts";

describe("holds", () => {
  it("finds a short number of its own, and not inside a longer run of digits like a millisecond timestamp", () => {
    expect(holds('{"cvc":987}', "987")).toBe(true);
    expect(holds("cvc 987.", "987")).toBe(true);
    expect(holds('{"at":1793775709874}', "987")).toBe(false);
    expect(holds('{"at":1793775709874}', "4444")).toBe(false);
  });

  it("finds anything else as it is", () => {
    expect(holds("exp 08/31 ok", "08/31")).toBe(true);
    expect(holds("card 5555555555554444", "5555555555554444")).toBe(true);
    expect(holds("pk_test_example", "pk_test")).toBe(true);
    expect(holds("nothing", "pk_test")).toBe(false);
  });
});
