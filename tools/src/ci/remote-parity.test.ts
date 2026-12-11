import { describe, expect, it } from "vitest";
import { type Api, parityGreen, parityProblems, parityRequired } from "./remote-parity.ts";

const api = (files: string[], statuses: { context: string; state: string }[]): Api => ({ prFiles: async () => files, statuses: async () => statuses });

describe("remote parity evidence", () => {
  it("names the paths of Remote's thread, its data path and the chat it shares", () => {
    expect(parityRequired(["apps/app/src/apps/code/Thread.tsx", "apps/edge/src/remote-stream.ts", "README.md", "apps/app/src/nav/tabs.tsx"])).toEqual([
      "apps/app/src/apps/code/Thread.tsx",
      "apps/edge/src/remote-stream.ts",
      "apps/app/src/nav/tabs.tsx",
    ]);
    expect(parityRequired(["apps/app/src/features/tasks/List.tsx", "apps/api/src/remote.ts"])).toEqual([]);
  });

  it("asks nothing of a change outside those paths", async () => {
    expect(await parityProblems(api(["apps/api/src/x.ts"], []), 1, "a".repeat(40))).toEqual([]);
  });

  it("fails a change inside them with no status, a failed one, or only another context's", async () => {
    const files = ["apps/app/src/apps/code/x.ts"];
    expect(await parityProblems(api(files, []), 1, "a".repeat(40))).toHaveLength(2);
    expect(await parityProblems(api(files, [{ context: "remote-parity", state: "failure" }]), 1, "a".repeat(40))).toHaveLength(2);
    expect(await parityProblems(api(files, [{ context: "preview", state: "success" }]), 1, "a".repeat(40))).toHaveLength(2);
  });

  it("passes a change inside them with a green status, and the newest status decides", async () => {
    const files = ["apps/edge/src/remote.ts"];
    expect(await parityProblems(api(files, [{ context: "remote-parity", state: "success" }]), 1, "a".repeat(40))).toEqual([]);
    expect(
      parityGreen([
        { context: "remote-parity", state: "failure" },
        { context: "remote-parity", state: "success" },
      ]),
    ).toBe(false);
  });
});
