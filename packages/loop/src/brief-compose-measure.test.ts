import { describe, expect, it } from "vitest";
import { formatComposeMeasures, largestComposeCall, typicalComposeCall } from "./brief-compose-measure.ts";

describe("the brief call's size", () => {
  it("is reported by part, and its data grows with the facts it is shown", () => {
    const [typical, largest] = [typicalComposeCall(), largestComposeCall()];
    expect(largest.data).toBeGreaterThan(typical.data);
    expect(typical.sent).toBe(typical.template + typical.instruction + typical.data);
    expect(formatComposeMeasures(typical, largest)[0]).toMatch(/^Writing the brief from the notes/);
  });
});
