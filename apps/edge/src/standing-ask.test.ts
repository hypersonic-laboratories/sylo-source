import { describe, expect, it } from "vitest";
import type { LabelModel } from "./note-labels.ts";
import { askClaimed, askClaimedAcross } from "./standing-ask.ts";

// The claim check's call (`askClaimed`) hands the several messages a turn took at once to the turn's own model, and a turn that took one sends the request it always did.

function recording() {
  const seen: string[] = [];
  const model: LabelModel = async (request) => {
    seen.push(request.user);
    return { text: '{"unbacked":true}', costUsd: 0, answered: true as const };
  };
  return { seen, model };
}

describe("askClaimed", () => {
  it("sends the asks and the first lines the person was told when the turn took several messages, and a yes is read as a yes", async () => {
    const { seen, model } = recording();
    const unbacked = await askClaimed(model, "Chrome is blocked; the rest I already answered.", [], undefined, undefined, {
      asked: ["What did I decide about Kyoto?", "Any flights to Lisbon?"],
      told: ["Both are going to work now."],
    });
    expect(unbacked).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("<asked>");
    expect(seen[0]).toContain("1. What did I decide about Kyoto?");
    expect(seen[0]).toContain("<told>");
  });

  it("sends neither for a turn that took one message", async () => {
    const { seen, model } = recording();
    await askClaimed(model, "Done.", [], undefined, undefined, { asked: ["only one"] });
    await askClaimed(model, "Done.", []);
    expect(seen).toHaveLength(2);
    for (const user of seen) {
      expect(user).not.toContain("<asked>");
      expect(user).not.toContain("<told>");
    }
  });
});

describe("askClaimedAcross", () => {
  const says = (text: string | undefined): { model: LabelModel; seen: { system: string; user: string }[] } => {
    const seen: { system: string; user: string }[] = [];
    const model: LabelModel = async (request) => {
      seen.push({ system: request.system, user: request.user });
      return text === undefined ? { costUsd: 0 } : { text, costUsd: 0, answered: true as const };
    };
    return { model, seen };
  };
  const Sibling = ["[Invite Lucas to team] Clicked Cancel downgrade (done)"];

  it("sends the other tasks' acts in one call and reads denied, unbacked or none from the answer", async () => {
    const denied = says('{"denied":true}');
    expect(await askClaimedAcross(denied.model, "I didn't cancel it.", [], Sibling)).toBe("denied");
    expect(denied.seen).toHaveLength(1);
    expect(denied.seen[0]?.user).toContain("<others>");
    expect(denied.seen[0]?.system).toContain('{"denied":true}');
    expect(await askClaimedAcross(says('{"unbacked":true}').model, "Done.", [], Sibling)).toBe("unbacked");
    expect(await askClaimedAcross(says('{"unbacked":false}').model, "Done.", [], Sibling)).toBe("none");
  });

  it("a call that fails or an answer that is odd is none: the reply stands", async () => {
    expect(await askClaimedAcross(says(undefined).model, "Done.", [], Sibling)).toBe("none");
    expect(await askClaimedAcross(says("denied, probably").model, "Done.", [], Sibling)).toBe("none");
  });
});
