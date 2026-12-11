// A file picked for a session goes to the computer at once (`remote_attach_stage`, change `remote_attach_stage`): the send that names it hands over what was not staged and
// nothing that was, and staging writes nothing to the computer's disk (the words' own call does, after its checks).
import { FILE_PART_BYTES } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";
import type { RemoteAttachments } from "./remote.ts";
import { CODE_ATTACH_WINDOW_OP, CODE_OPS, CODE_SESSION_ATTACH_OP } from "./remote-fake-host.ts";
import { FOLDER, HOST, rig, SESSION } from "./test-remote.ts";

const OTHER = "0a1b2c3d-0000-4000-8000-000000000002";
const make = (length: number, seed: number): Uint8Array => Uint8Array.from({ length }, (_, at) => (at * 13 + seed + (at >> 8)) & 255);
const one = make(FILE_PART_BYTES * 3 + 10, 1);
const two = make(5000, 2);
const kept: Record<string, Uint8Array> = { "pic-one": one, "pic-two": two };
const attachments = (): RemoteAttachments & { readonly read: string[] } => {
  const read: string[] = [];
  return {
    read,
    parts: async (id) => {
      read.push(id);
      const main = kept[id];
      return main === undefined ? undefined : { ref: { kind: "file", mime: "application/pdf", name: `${id}.pdf` }, main };
    },
  };
};
const sessions = [
  { session: SESSION, folder: FOLDER, first: "Tidy", state: "waiting" as const, minutes: 3 },
  { session: OTHER, folder: FOLDER, first: "Other", state: "waiting" as const, minutes: 3 },
];
type Rig = Awaited<ReturnType<typeof rig>>;
const stage = (r: Rig, attach: string, extra: Record<string, unknown> = {}, requestId = `rq-stage-${attach}`) =>
  r.ask({ type: "remote_attach_stage", requestId, hostId: HOST, session: SESSION, folder: FOLDER, attach, ...extra } as never);
const send = (r: Rig, ids: readonly string[], extra: Record<string, unknown> = {}) =>
  r.ask({ type: "remote_send", requestId: "rq-stage-send", hostId: HOST, session: SESSION, text: "Look.", attachments: [...ids], ...extra } as never);
const attachCalls = (r: Rig) => r.fake.calls.filter((call) => call.op === CODE_SESSION_ATTACH_OP);

describe("staging a picked file", () => {
  it("hands it over as it is picked, writes nothing else, and the send hands over nothing for it", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true });
    expect(await stage(r, "pic-one")).toEqual({ type: "remote_result", requestId: "rq-stage-pic-one", outcome: "ok" });
    const staged = attachCalls(r).length;
    expect(staged).toBe(4);
    expect(r.fake.held.has(`session:${SESSION}\u0000pic-one`)).toBe(true);
    // nothing but parts went: no words, no session write
    expect(r.fake.calls.every((call) => call.op === CODE_SESSION_ATTACH_OP)).toBe(true);
    expect(r.fake.sessionSentWith).toHaveLength(0);
    expect(await send(r, ["pic-one"])).toMatchObject({ outcome: "ok" });
    expect(attachCalls(r)).toHaveLength(staged);
    expect(r.fake.sessionSentWith[0]?.attached.map((each) => each.bytes)).toEqual([one]);
    expect(r.fake.calls.at(-1)).toMatchObject({ op: "code_session_type", args: { attached: "pic-one" } });
  });

  it("hands over at the send the ids that were not staged, and only those", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true });
    await stage(r, "pic-one");
    const staged = attachCalls(r).length;
    expect(await send(r, ["pic-one", "pic-two"])).toMatchObject({ outcome: "ok" });
    const after = attachCalls(r).slice(staged);
    expect(after.map((call) => call.args.attach)).toEqual(["pic-two"]);
    expect(r.fake.sessionSentWith[0]?.attached.map((each) => each.bytes)).toEqual([one, two]);
  });

  it("hands over everything at a send with nothing staged, as before", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true });
    expect(await send(r, ["pic-one", "pic-two"])).toMatchObject({ outcome: "ok" });
    expect(new Set(attachCalls(r).map((call) => call.args.attach))).toEqual(new Set(["pic-one", "pic-two"]));
  });

  it("waits for a stage still out and hands over nothing twice", async () => {
    const hold = (call: { op: string }) => (call.op === CODE_SESSION_ATTACH_OP ? new Promise<void>((resolve) => setTimeout(resolve, 30)) : undefined);
    const r = await rig({ sessions, attachments: attachments(), lines: true, hold });
    const staging = stage(r, "pic-one");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const [sent] = await Promise.all([send(r, ["pic-one"]), staging]);
    expect(sent).toMatchObject({ outcome: "ok" });
    expect(attachCalls(r)).toHaveLength(4);
    expect(r.fake.sessionSentWith[0]?.attached[0]?.bytes).toEqual(one);
  });

  it("hands over again at the send what was staged for another session, another folder, or too long ago", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true });
    await stage(r, "pic-two", { session: OTHER });
    const first = attachCalls(r).length;
    expect(await send(r, ["pic-two"])).toMatchObject({ outcome: "ok" });
    expect(attachCalls(r).length).toBe(first + 1);
    // staged, then the host's own ten minutes pass: handed over again
    const later = await rig({ sessions, attachments: attachments(), lines: true });
    await stage(later, "pic-two");
    later.now += 10 * 60_000;
    const before = attachCalls(later).length;
    expect(await send(later, ["pic-two"])).toMatchObject({ outcome: "ok" });
    expect(attachCalls(later).length).toBe(before + 1);
  });

  it("is spent by the send: a second send of the same id hands it over again", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true });
    await stage(r, "pic-two");
    await send(r, ["pic-two"]);
    const before = attachCalls(r).length;
    await r.ask({ type: "remote_send", requestId: "rq-stage-send-2", hostId: HOST, session: SESSION, text: "Again.", attachments: ["pic-two"] } as never);
    expect(attachCalls(r).length).toBe(before + 1);
  });

  it("drops a removed chip at the computer and hands it over at a later send", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true });
    await stage(r, "pic-two");
    expect(await stage(r, "pic-two", { drop: true }, "rq-drop")).toMatchObject({ outcome: "ok" });
    expect(r.fake.dropped).toEqual(["pic-two"]);
    expect(attachCalls(r).at(-1)?.args).toMatchObject({ attach: "pic-two", drop: true });
    expect(r.fake.held.size).toBe(0);
    const before = attachCalls(r).length;
    await send(r, ["pic-two"]);
    expect(attachCalls(r).length).toBe(before + 1);
  });

  it("answers a gone attachment not_found with no call, and a computer without code_attach_window unsupported before anything is read", async () => {
    const r = await rig({ sessions, attachments: attachments(), lines: true });
    expect(await stage(r, "gone-id")).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(r.fake.calls).toHaveLength(0);
    const held = attachments();
    const old = await rig({ sessions, attachments: held, ops: [...CODE_OPS, CODE_SESSION_ATTACH_OP] });
    expect(await stage(old, "pic-two")).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(held.read).toEqual([]);
    expect(old.fake.calls).toHaveLength(0);
  });

  it("leaves a refused stage to the send: the host's refusal is the answer, the send hands the file over itself", async () => {
    const r = await rig({
      sessions,
      attachments: attachments(),
      lines: true,
      refuseAttach: { part: 1, attach: "pic-two", code: "not_allowed", detail: "moved" },
    });
    expect(await stage(r, "pic-two")).toMatchObject({ outcome: "refused", code: "not_allowed", detail: "moved" });
    const before = attachCalls(r).length;
    expect(await send(r, ["pic-two"])).toMatchObject({ outcome: "refused", code: "not_allowed" });
    expect(attachCalls(r).length).toBe(before + 1);
  });
});

describe("a session's files with the device's own folder", () => {
  it("uses it as it is: no listing of the computer's sessions ahead of the files, on a computer that speaks first", async () => {
    const First = [...CODE_OPS, CODE_SESSION_ATTACH_OP, CODE_ATTACH_WINDOW_OP, "code_session_first", "code_session_runs"];
    const r = await rig({ sessions, attachments: attachments(), lines: true, ops: First, first: {}, speaks: ["code_session_first"] });
    expect(await send(r, ["pic-two"], { folder: FOLDER })).toMatchObject({ outcome: "ok" });
    expect(r.fake.calls.some((call) => call.op === "code_sessions")).toBe(false);
    expect(attachCalls(r)[0]?.args).toMatchObject({ session: SESSION, folder: FOLDER });
  });

  it("lists the computer once when the device states none and the session was not heard, as before", async () => {
    const First = [...CODE_OPS, CODE_SESSION_ATTACH_OP, CODE_ATTACH_WINDOW_OP, "code_session_first", "code_session_runs"];
    const r = await rig({ sessions, attachments: attachments(), lines: true, ops: First, first: {}, speaks: ["code_session_first"] });
    expect(await send(r, ["pic-two"])).toMatchObject({ outcome: "ok" });
    expect(r.fake.calls.some((call) => call.op === "code_sessions")).toBe(true);
  });
});
