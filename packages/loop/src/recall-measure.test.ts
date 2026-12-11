import { describe, expect, it } from "vitest";
import { MESSAGE_PEOPLE, RECALL_MAX_NOTES, RECALL_MAX_TOKENS } from "./recall.ts";
import { formatMessagePeopleMeasures, formatRecallMeasures, largestRecall, messagePeopleMeasures, typicalRecall } from "./recall-measure.ts";

describe("what recall adds to a message", () => {
  it("is within its cap at its largest, and holds at least a few notes there", () => {
    const largest = largestRecall();
    expect(largest.tokens).toBeLessThanOrEqual(RECALL_MAX_TOKENS);
    expect(largest.tokens).toBeGreaterThan(RECALL_MAX_TOKENS / 2);
    expect(largest.notes).toBeLessThanOrEqual(RECALL_MAX_NOTES);
    expect(largest.notes).toBeGreaterThanOrEqual(2);
  });

  it("is small for a typical message, and reported beside the prefix", () => {
    const typical = typicalRecall();
    expect(typical).toMatchObject({ notes: 2 });
    expect(typical.tokens).toBeLessThan(150);
    expect(formatRecallMeasures(typical, largestRecall())[0]).toMatch(/^Recalling notes after a message/);
  });

  it("holds the people a message names to their own cap, and a name alone to a few dozen tokens", () => {
    const people = messagePeopleMeasures();
    expect(people.largest).toBeLessThanOrEqual(MESSAGE_PEOPLE.tokens);
    expect(people.largest).toBeGreaterThan(MESSAGE_PEOPLE.tokens / 2);
    expect(people.typical).toBeLessThan(60);
    expect(people.food - people.sensitive).toBeLessThanOrEqual(45);
    expect(formatMessagePeopleMeasures(people)[0]).toMatch(/^The people a message names/);
  });
});
