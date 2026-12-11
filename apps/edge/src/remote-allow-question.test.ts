// `sylo remote answer --allow` (lab): the host is told yes for the person on a question that is open, and the question is spent.

import { encodeBase64url } from "@sylo/protocol/base64url";
import type { HostCodeFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { FOLDER, HOST, rig } from "./test-remote.ts";

const signal = () => new AbortController().signal;
const call = { signal: signal(), origin: "turn" as const, steered: false };

async function requestOf(run: string): Promise<HostCodeFrame> {
  const input = '{"file_path":"a.txt","old_string":"a","new_string":"b"}';
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input)))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return {
    type: "host_code",
    run,
    event: "request",
    request: encodeBase64url(Uint8Array.from({ length: 16 }, () => 7)),
    tool: "Edit",
    input,
    hash,
    waitMs: 600_000,
  };
}

describe("allowQuestion", () => {
  // The desk allows a run's tool requests itself, so none is ever held open for a person to answer: a yes for one that is not open is a plain not_found and never reaches the host.
  it("answers a request that is not open with not_found, as denyQuestion does, and sends the host nothing", async () => {
    const r = await rig();
    const started = await r.remote.startRun({ hostId: HOST, folder: FOLDER, text: "Fix the failing test", mode: "default" as const }, "k1", call);
    if (started.outcome !== "ok" || started.runId === undefined) {
      throw new Error("the run wasn't started");
    }
    const frame = await requestOf(started.runId);
    await r.remote.reported(HOST, frame);
    const request = frame.request as string;
    const sent = () => r.fake.calls.filter((each) => each.op === "code_answer" && each.args.answer === "allow").length;
    const before = sent();
    expect(await r.remote.allowQuestion(HOST, started.runId, request, call)).toEqual({ outcome: "refused", code: "not_found" });
    expect(await r.remote.denyQuestion(HOST, started.runId, request, call)).toEqual({ outcome: "refused", code: "not_found" });
    expect(sent()).toBe(before);
    expect(r.fake.calls.some((each) => each.op === "code_answer" && each.args.answer === "deny")).toBe(false);
  });
});
