// Where a message's origin is decided: words that came over Slack (`via`) are never the person's own device speaking. The door keeps them from closing a choice card, answering
// a call or a task, or passing as a sign-in code, and nothing past the door asks about them. The live case of a card left open is in `slack-desk.test.ts`; these pin each
// check of the door to its place, so a removed check fails here.
import { describe, expect, it } from "vitest";
import syloSource from "./sylo.ts?raw";

const bodyOf = (opening: string): string => {
  const from = syloSource.indexOf(opening);
  expect(from, opening).toBeGreaterThan(-1);
  const next = syloSource.indexOf("\n  }\n", from);
  return syloSource.slice(from, next);
};

describe("the door of a person's message", () => {
  it("admitVia is the one entry that sets via, and it sends the message through #admit with no socket", () => {
    const entry = bodyOf("  async admitVia(");
    expect(entry).toContain("via,");
    expect(entry).toContain("return this.#admit(undefined, record);");
  });

  it("Slack's words answer no call and reach no task", () => {
    const answering = bodyOf("  async #answering(");
    expect(answering).toMatch(/if \(message\.via !== undefined\) \{\s*return \{ ask: undefined, toRun: undefined \};/u);
    expect(answering.indexOf("message.via")).toBeLessThan(answering.indexOf("askFor("));
    expect(answering.indexOf("message.via")).toBeLessThan(answering.indexOf("#runs.target("));
  });

  it("Slack's words are no sign-in code", () => {
    const judged = bodyOf("  #judgedCode(");
    expect(judged).toContain("message.via !== undefined ||");
    expect(judged.indexOf("message.via")).toBeLessThan(judged.indexOf("this.#signins.judge"));
  });

  it("Slack's words close no choice card, and carry no card id", () => {
    const admit = syloSource.slice(syloSource.indexOf("const overSlack = given.via !== undefined;"));
    expect(admit.slice(0, 6000)).toMatch(/if \(!overSlack\) \{\s*this\.#answeredInWords\(message\);/u);
    const answers = syloSource.slice(syloSource.indexOf("  async #cardAnswer("), syloSource.indexOf("  async #admitAttached("));
    expect(answers).not.toContain("via");
  });

  it("no gate of the work asks where words came from", () => {
    expect(syloSource).not.toContain("#runs.overSlack");
  });
});
