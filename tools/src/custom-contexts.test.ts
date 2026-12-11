// Every place the Durable Object builds the commands' context for work that may call a custom connector hands it the port: a context built without it answers
// that custom connectors are not available, which a live call showed on the approved second step of an act.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("the contexts that carry the custom connectors' port", () => {
  const source = readFileSync(new URL("../../apps/edge/src/sylo.ts", import.meta.url), "utf8");

  it("are the turn and the task (one builder) and the approved second step", () => {
    for (const anchor of ["#contextFor(i: RunIdentity, p: RunParts): SyloContext {", "doContext({\n        notesPages: undefined,"]) {
      const at = source.indexOf(anchor);
      expect(at, anchor).toBeGreaterThan(-1);
      expect(source.slice(at, at + 3000)).toContain("...this.#customPart()");
    }
    // the approved step marks its work as having read outside words, so a custom act's answer reaches the model instead of "Done."
    const second = source.slice(source.indexOf("doContext({\n        notesPages: undefined,"));
    expect(second.slice(0, 3000)).toContain("outsideRead: () => this.#outside.mark(work.work)");
    expect(source.split("...this.#customPart()").length - 1).toBeGreaterThanOrEqual(2);
  });
});
