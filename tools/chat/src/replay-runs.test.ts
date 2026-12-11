import type { ChatEvent, ChatSession, Step } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import { EndedRunReads } from "./replay-runs.ts";

const wrote = (runId: string): ChatEvent => ({ kind: "message", message: { from: "sylo", runId, seq: 1 } }) as unknown as ChatEvent;
const answered = (opId: string): ChatEvent => ({ kind: "run_detail", opId, detail: { steps: [] } }) as unknown as ChatEvent;

describe("a replay reads what each ended run did", () => {
  it("asks once per run that wrote, and is settled only when every answer is in", () => {
    const asked: { opId: string; runId: string }[] = [];
    const session = {
      takesJournal: true,
      readRunDetail: (opId: string, runId: string) => {
        asked.push({ opId, runId });
        return { opId } as unknown as Step;
      },
    } as unknown as ChatSession;
    const reads = new EndedRunReads();
    reads.heard([wrote("run-1"), wrote("run-2")]);
    expect(reads.settled(session, () => undefined)).toBe(false);
    expect(reads.settled(session, () => undefined)).toBe(false);
    expect(asked.map((each) => each.runId)).toEqual(["run-1", "run-2"]);
    reads.heard([answered(asked[0]?.opId ?? "")]);
    expect(reads.settled(session, () => undefined)).toBe(false);
    reads.heard([answered(asked[1]?.opId ?? "")]);
    expect(reads.settled(session, () => undefined)).toBe(true);
  });

  it("asks nothing of a connection that keeps no journal", () => {
    const session = { takesJournal: false } as unknown as ChatSession;
    const reads = new EndedRunReads();
    reads.heard([wrote("run-1")]);
    expect(reads.settled(session, () => undefined)).toBe(true);
  });
});
