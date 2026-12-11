// The `workspace` scope's keys as the box's home asks for them (the client protocol, rule 102): the open request goes in the sync only to a
// connection of the minor that added the scope, as an older one's codec would refuse it and fail the whole sync; the other scopes to all.
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { type IntentRequestFrame, WORKSPACE_MINOR } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { type AskedScope, ScopeKeys } from "./profile-keys.ts";

function keys<Scope extends AskedScope>(scope: Scope): { readonly keys: ScopeKeys<Scope>; readonly sent: IntentRequestFrame[] } {
  const sent: IntentRequestFrame[] = [];
  const made = new ScopeKeys<Scope>(scope, {
    liveFor: () => undefined,
    register: async () => true,
    broadcast: (frame) => void sent.push(frame),
    newId: () => "request-1",
    log: () => undefined,
    // The wait for a device's answer ends at once: the request stays open, as it does when none answers.
    wait: async () => undefined,
    now: () => 0,
  });
  return { keys: made, sent };
}

describe("the scopes' open requests in a sync", () => {
  it("names workspace only to a connection of WORKSPACE_MINOR or more, which encodes it", async () => {
    const { keys: workspace, sent } = keys("workspace");
    expect(await workspace.intent()).toBeUndefined();
    expect(sent).toEqual([{ type: "intent_request", requestId: "request-1", state: "open", scope: "workspace", reason: "use" }]);
    expect(workspace.syncFrames(WORKSPACE_MINOR - 1)).toEqual([]);
    const synced = workspace.syncFrames(WORKSPACE_MINOR);
    expect(synced).toEqual(sent);
    expect(() => synced.map((frame) => encodeServerFrame(frame, WORKSPACE_MINOR))).not.toThrow();
    expect(() => sent.map((frame) => encodeServerFrame(frame, WORKSPACE_MINOR - 1))).toThrow();
  });

  it("names files and profile to every connection that takes requests", async () => {
    for (const scope of ["files", "profile"] as const) {
      const { keys: asked } = keys(scope);
      await asked.intent();
      expect(asked.syncFrames(3)).toHaveLength(1);
      expect(asked.syncFrames()).toHaveLength(1);
    }
  });
});
