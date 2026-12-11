import { describe, expect, it } from "vitest";

import { StagedAtPick } from "./stageAtPick";

const A = { host: "h1", session: "s1" };
const B = { host: "h1", session: "s2" };

function rig() {
  const calls: string[] = [];
  const staged = new StagedAtPick({
    stage: (at, attach) => calls.push(`stage ${at.session} ${attach}`),
    drop: (at, attach) => calls.push(`drop ${at.session} ${attach}`),
  });
  return { calls, staged };
}

describe("files staged at the pick", () => {
  it("stages a chip once when it is ready, and drops it when the chip is removed", () => {
    const { calls, staged } = rig();
    staged.sync(["a1"], A);
    staged.sync(["a1"], A);
    staged.sync(["a1", "a2"], A);
    staged.sync(["a2"], A);
    expect(calls).toEqual(["stage s1 a1", "stage s1 a2", "drop s1 a1"]);
  });

  it("leaves the chips of a send alone: they leave the composer with it, and its parts are the send's", () => {
    const { calls, staged } = rig();
    staged.sync(["a1", "a2"], A);
    staged.spend(["a1", "a2"]);
    staged.sync([], A);
    expect(calls).toEqual(["stage s1 a1", "stage s1 a2"]);
    // sent once: a chip picked again under the same id is a new staging
    staged.sync(["a1"], A);
    expect(calls.at(-1)).toBe("stage s1 a1");
  });

  it("moves a chip that is left for another session, and lets go of what is left when the composer goes", () => {
    const { calls, staged } = rig();
    staged.sync(["a1"], A);
    staged.sync(["a1"], B);
    expect(calls).toEqual(["stage s1 a1", "drop s1 a1", "stage s2 a1"]);
    staged.release();
    expect(calls.at(-1)).toBe("drop s2 a1");
  });

  it("stages nothing where there is no session to stage into", () => {
    const { calls, staged } = rig();
    staged.sync(["a1"], undefined);
    expect(calls).toEqual([]);
  });

  it("stages a picture of a send that came up after the tap, for the session the send names, once, and never drops it", () => {
    const { calls, staged } = rig();
    staged.sync(["a1"], A);
    staged.spend(["a1"]);
    // a1 was up at the tap and is staged; a2 comes up later, and is staged for the session the send names (A) even though the composer is on B now
    staged.late(A, "a1");
    staged.sync([], B);
    staged.late(A, "a2");
    staged.late(A, "a2");
    staged.release();
    expect(calls).toEqual(["stage s1 a1", "stage s1 a2"]);
  });
});
