// The parts of one attachment go to a computer that lists `code_attach_window` up to 8 at a time, and the words only after every part was answered `done`
// (device-host change `host-attach-window`). A computer without it, or a connection that runs one line, gets one part at a time as before.
import { FILE_PART_BYTES } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";
import type { RemoteAttachments } from "./remote.ts";
import { CODE_OPS, CODE_SESSION_ATTACH_OP } from "./remote-fake-host.ts";
import { FOLDER, HOST, rig, SESSION } from "./test-remote.ts";

const PARTS = 20;
const bytes = Uint8Array.from({ length: PARTS * FILE_PART_BYTES }, (_, at) => (at * 7 + (at >> 8)) & 255);
const attachments: RemoteAttachments = {
  parts: async (id) => (id === "pic-1" ? { ref: { kind: "file", mime: "application/pdf", name: "big.pdf" }, main: bytes } : undefined),
};
const one = { session: SESSION, folder: FOLDER, first: "Tidy", state: "waiting" as const, minutes: 3 };
const slow =
  (ms: number, op = CODE_SESSION_ATTACH_OP) =>
  (call: { op: string }) =>
    call.op === op ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : undefined;
const send = (r: Awaited<ReturnType<typeof rig>>) =>
  r.ask({ type: "remote_send", requestId: "rq-window-1", hostId: HOST, session: SESSION, text: "Look.", attachments: ["pic-1"] } as never);
const WITHOUT = [...CODE_OPS, CODE_SESSION_ATTACH_OP];

describe("the parts of an attachment, in a window", () => {
  it("sends 20 parts that the host answers after 100 ms each in well under the 2 s one at a time takes, and the words after the last part", async () => {
    const r = await rig({ sessions: [one], attachments, lines: true, hold: slow(100) });
    const began = performance.now();
    expect(await send(r)).toMatchObject({ type: "remote_result", outcome: "ok" });
    expect(performance.now() - began).toBeLessThan(600);
    expect(r.fake.attachPeak).toBeGreaterThan(1);
    expect(r.fake.attachPeak).toBeLessThanOrEqual(8);
    const ops = r.fake.calls.map((call) => call.op).filter((op) => op !== "code_sessions");
    expect(ops.filter((op) => op === CODE_SESSION_ATTACH_OP)).toHaveLength(PARTS);
    expect(ops.at(-1)).toBe("code_session_type");
    expect(ops.slice(0, -1).every((op) => op === CODE_SESSION_ATTACH_OP)).toBe(true);
    expect(r.fake.sessionSentWith[0]?.attached[0]?.bytes).toEqual(bytes);
  });

  it("keeps one part out at a time on a computer that does not list code_attach_window", async () => {
    const r = await rig({ sessions: [one], attachments, lines: true, ops: WITHOUT, hold: slow(1) });
    expect(await send(r)).toMatchObject({ outcome: "ok" });
    expect(r.fake.attachPeak).toBe(1);
  });

  it("keeps one part out at a time on a connection that runs one line, whatever the computer lists", async () => {
    const r = await rig({ sessions: [one], attachments, hold: slow(1) });
    expect(await send(r)).toMatchObject({ outcome: "ok" });
    expect(r.fake.attachPeak).toBe(1);
  });

  it("stops at the first refusal: no part past the window goes out and no words are sent", async () => {
    // part 3 is refused at once while the others of the first 8 are still held by the host
    const hold = (call: { op: string; args: Record<string, unknown> }) =>
      call.op === CODE_SESSION_ATTACH_OP ? new Promise<void>((resolve) => setTimeout(resolve, call.args.part === 3 ? 5 : 80)) : undefined;
    const r = await rig({ sessions: [one], attachments, lines: true, hold, refuseAttach: { part: 3, code: "not_allowed", detail: "moved" } });
    expect(await send(r)).toMatchObject({ type: "remote_result", outcome: "refused", code: "not_allowed", detail: "moved" });
    const attach = r.fake.calls.filter((call) => call.op === CODE_SESSION_ATTACH_OP);
    expect(attach.length).toBeLessThanOrEqual(8);
    expect(attach.length).toBeGreaterThanOrEqual(3);
    expect(r.fake.calls.some((call) => call.op === "code_session_type" || call.op === "code_session_send")).toBe(false);
  });
});
