// Pictures and files into a Remote session (client protocol rule 844, capability `remote_attach`; device-host change `host-attachments`): the desk reads each
// kept attachment from the person's own store, checks the computer's limits before anything is sent, hands each over in parts with `code_attach`, and only then
// gives the words with `code_send`. Run against the scripted code host, which puts the parts together and keeps what it was handed.
import { remoteSendFrameSchema } from "@sylo/protocol/client/frames";
import { ATTACHED_ALONE } from "@sylo/protocol/client/remote-said";
import { ATTACH_KIND_BYTES, deviceHostOps, FILE_PART_BYTES, MAX_ATTACH_MESSAGE_BYTES } from "@sylo/protocol/host/ops";
import { describe, expect, it } from "vitest";
import type { RemoteAttachments } from "./remote.ts";
import { CODE_ATTACH_EIGHT_OP, CODE_OPS, CODE_SESSION_ATTACH_OP } from "./remote-fake-host.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { FOLDER, HOST, rig, SESSION, start } from "./test-remote.ts";

const PDF = "application/pdf";
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

interface Kept {
  readonly kind: "image" | "file";
  readonly mime: string;
  readonly name: string;
  readonly main: Uint8Array;
  readonly words?: string;
}

/** Bytes that tell their own place, so a part cut or ordered wrong shows. */
const bytesOf = (length: number, seed: number): Uint8Array => Uint8Array.from({ length }, (_, at) => (at * 31 + seed + (at >> 8)) & 255);

/** The person's own store as the desk reads it: what is kept by id, and the ids read, in order. */
function store(held: Record<string, Kept>, options: { readonly locked?: boolean } = {}): RemoteAttachments & { readonly read: string[] } {
  const read: string[] = [];
  return {
    read,
    parts: async (id) => {
      read.push(id);
      if (options.locked === true) {
        throw new SealedStoreLocked();
      }
      const found = held[id];
      return found === undefined
        ? undefined
        : { ref: { kind: found.kind, mime: found.mime, name: found.name }, main: found.main, ...(found.words === undefined ? {} : { words: found.words }) };
    },
  };
}

const picture = bytesOf(40_000, 1);
const pdf = bytesOf(30_000, 2);
const original = bytesOf(5000, 3);
// A multi-byte text longer than two parts, so a character can fall across a part's edge.
const words = `${"Chapter one: the quick brown fox. Naive cafe, deja vu, éèê, 日本語, 😀\n".repeat(300)}end`;
const kept: Record<string, Kept> = {
  "pic-Ab_1x": { kind: "image", mime: "image/webp", name: "secret-shot.png", main: picture },
  "pdf_report-2": { kind: "file", mime: PDF, name: "Q3 report (final).pdf", main: pdf },
  "doc-notes-3": { kind: "file", mime: DOCX, name: "meeting notes.docx", main: original, words },
};
const IDS = ["pic-Ab_1x", "pdf_report-2", "doc-notes-3"];

const attachCalls = (r: Awaited<ReturnType<typeof rig>>) => r.fake.calls.filter((call) => call.op === "code_attach");
const sentTo = (r: Awaited<ReturnType<typeof rig>>, run: string, attachments: readonly string[], extra: Record<string, unknown> = {}) =>
  r.ask({ type: "remote_send", requestId: "rq-attach-1", hostId: HOST, run, text: "Look at these.", attachments: [...attachments], ...extra } as never);

describe("a send that carries pictures and files", () => {
  it("hands a picture, a PDF and a file's words to the host in order, in parts, byte for byte, then the words with the ids", async () => {
    const attachments = store(kept);
    const r = await rig({ attachments });
    const run = await start(r);
    const before = r.fake.calls.length;
    expect(await sentTo(r, run, IDS)).toEqual({ type: "remote_result", requestId: "rq-attach-1", outcome: "ok" });
    const ops = r.fake.calls.slice(before).map((call) => call.op);
    expect(ops.at(-1)).toBe("code_send");
    expect(ops.slice(0, -1).every((op) => op === "code_attach")).toBe(true);
    const expected = [
      { attach: IDS[0], kind: "image", name: "secret-shot.png", bytes: picture },
      { attach: IDS[1], kind: "pdf", name: "Q3 report (final).pdf", bytes: pdf },
      { attach: IDS[2], kind: "text", name: "meeting notes.docx", bytes: new TextEncoder().encode(words) },
    ];
    // the calls: each attachment's parts in order, one attachment after another, every part but the last whole
    let at = 0;
    for (const each of expected) {
      const parts = Math.ceil(each.bytes.length / FILE_PART_BYTES);
      for (let part = 1; part <= parts; part++) {
        const call = attachCalls(r)[at++];
        expect(call?.args).toMatchObject({
          run,
          folder: "~/Developer/app",
          attach: each.attach,
          kind: each.kind,
          name: each.name,
          part,
          parts,
          total: each.bytes.length,
        });
        expect(String(call?.args.data).length).toBeLessThanOrEqual(19_000);
      }
    }
    expect(attachCalls(r)).toHaveLength(at);
    // what the host put together is what the store held; the picture and the PDF as kept, the file as its words
    const sent = r.fake.sentWith;
    expect(sent).toHaveLength(1);
    expect(sent[0]?.text).toBe("Look at these.");
    expect(sent[0]?.attached.map((each) => each.attach)).toEqual(IDS);
    sent[0]?.attached.forEach((got, index) => {
      expect(got.kind).toBe(expected[index]?.kind);
      expect(got.bytes).toEqual(expected[index]?.bytes);
    });
    expect(r.fake.calls.at(-1)?.args).toMatchObject({ run, folder: "~/Developer/app", text: "Look at these.", attached: IDS.join(",") });
    expect(r.fake.held.size).toBe(0);
    // the desk reads the store and nothing else: no claim, so the attachments stay unsent in the main chat
    expect(Object.keys(attachments).sort()).toEqual(["parts", "read"]);
  });

  it("gives the same request's words and files once when it comes again while the first is still out: the second waits for the first's answer", async () => {
    const attachments = store(kept);
    const r = await rig({ attachments });
    const run = await start(r);
    const before = r.fake.calls.length;
    // a Retry after a lost answer, or a second socket: the same request id while the hand-over runs (the parts carry no key of their own)
    const [first, second] = await Promise.all([sentTo(r, run, IDS), sentTo(r, run, IDS)]);
    expect(first).toEqual({ type: "remote_result", requestId: "rq-attach-1", outcome: "ok" });
    expect(second).toEqual(first);
    // (a send reads each id twice: once to size it up, once to hand it over)
    expect(attachments.read).toEqual([...IDS, ...IDS]);
    expect(r.fake.sentWith).toHaveLength(1);
    expect(r.fake.calls.slice(before).filter((call) => call.op === "code_send")).toHaveLength(1);
    // nothing is kept once it settled: the same request later is the host's to answer by the call's key (device-host spec, rule 4), and is not joined to anything
    const later = attachments.read.length;
    await sentTo(r, run, IDS);
    expect(attachments.read.length).toBeGreaterThan(later);
  });

  it("applies the mode and model rules and the run's revive as to any send", async () => {
    const r = await rig({ attachments: store(kept), script: [{ end: 0 }] });
    const run = await start(r);
    await r.told(await r.fake.tick());
    const before = r.fake.calls.length;
    // switching to the mode that asks nothing is refused before anything is read or sent
    expect(await sentTo(r, run, IDS, { mode: "bypassPermissions" })).toMatchObject({ outcome: "refused", code: "not_allowed", detail: "mode" });
    expect(r.fake.calls).toHaveLength(before);
    // an ended run that has the words works again
    expect(await sentTo(r, run, [IDS[0] as string], { mode: "acceptEdits" })).toMatchObject({ outcome: "ok" });
    expect(r.fake.calls.at(-1)?.args).toMatchObject({ mode: "acceptEdits", attached: IDS[0] });
    expect((await r.ask({ type: "remote_list", requestId: "rq-list" })) as { sessions: { run: string; state: string }[] }).toMatchObject({
      sessions: [{ run, state: "working" }],
    });
  });

  it("refuses an attachment that is gone as not_found, and makes no call to the host", async () => {
    const r = await rig({ attachments: store(kept) });
    const run = await start(r);
    const before = r.fake.calls.length;
    expect(await sentTo(r, run, [IDS[0] as string, "gone-1"])).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(r.fake.calls).toHaveLength(before);
  });

  it("refuses what is over the computer's limits as too_large before sending anything", async () => {
    const big: Record<string, Kept> = {
      pic: { kind: "image", mime: "image/webp", name: "p", main: new Uint8Array(ATTACH_KIND_BYTES.image + 1) },
      pdfA: { kind: "file", mime: PDF, name: "a.pdf", main: new Uint8Array(ATTACH_KIND_BYTES.pdf + 1) },
      txt: { kind: "file", mime: "text/plain", name: "t.txt", main: new Uint8Array(10), words: "x".repeat(ATTACH_KIND_BYTES.text + 1) },
      // two PDFs of 4 MiB are 8 MiB together; one byte more is over the message
      pdf4a: { kind: "file", mime: PDF, name: "b.pdf", main: new Uint8Array(ATTACH_KIND_BYTES.pdf) },
      pdf4b: { kind: "file", mime: PDF, name: "c.pdf", main: new Uint8Array(ATTACH_KIND_BYTES.pdf) },
      one: { kind: "image", mime: "image/webp", name: "o", main: new Uint8Array(1) },
    };
    const r = await rig({ attachments: store(big) });
    const run = await start(r);
    const before = r.fake.calls.length;
    for (const ids of [["pic"], ["pdfA"], ["txt"], ["pdf4a", "pdf4b", "one"]]) {
      expect(MAX_ATTACH_MESSAGE_BYTES).toBe(2 * ATTACH_KIND_BYTES.pdf);
      expect(await sentTo(r, run, ids), ids.join()).toMatchObject({ outcome: "refused", code: "too_large" });
    }
    expect(r.fake.calls).toHaveLength(before);
  });

  it("takes a picture of exactly the limit", async () => {
    const edge: Record<string, Kept> = { pic: { kind: "image", mime: "image/webp", name: "p", main: bytesOf(ATTACH_KIND_BYTES.image, 9) } };
    const r = await rig({ attachments: store(edge) });
    const run = await start(r);
    expect(await sentTo(r, run, ["pic"])).toMatchObject({ outcome: "ok" });
    expect(r.fake.sentWith[0]?.attached[0]?.total).toBe(ATTACH_KIND_BYTES.image);
    // the host's minute of calls is what the parts used; a read straight after still gets through
    expect(await r.ask({ type: "remote_read", requestId: "rq-after", hostId: HOST, run })).toMatchObject({ type: "remote_lines" });
  });

  it("refuses a file with no words as unsupported, unreadable", async () => {
    const r = await rig({ attachments: store({ bare: { kind: "file", mime: DOCX, name: "scan.docx", main: original } }) });
    const run = await start(r);
    const before = r.fake.calls.length;
    expect(await sentTo(r, run, ["bare"])).toMatchObject({ outcome: "refused", code: "unsupported", detail: "unreadable" });
    expect(r.fake.calls).toHaveLength(before);
  });

  it("refuses a host that does not list code_attach, and a desk with no store, as unsupported", async () => {
    const without = await rig({ attachments: store(kept), ops: CODE_OPS.filter((op) => op !== "code_attach") });
    const run = await start(without);
    const before = without.fake.calls.length;
    expect(await sentTo(without, run, IDS)).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(without.fake.calls).toHaveLength(before);
    const bare = await rig();
    const other = await start(bare);
    expect(await sentTo(bare, other, IDS)).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(bare.fake.calls.filter((call) => call.op !== "code_run")).toHaveLength(0);
  });

  it("stops at the host's first refusal, returns its code and detail, and sends no words", async () => {
    const r = await rig({ attachments: store(kept), refuseAttach: { attach: IDS[1] as string, part: 3, code: "invalid_args", detail: "type" } });
    const run = await start(r);
    expect(await sentTo(r, run, IDS)).toEqual({ type: "remote_result", requestId: "rq-attach-1", outcome: "refused", code: "invalid_args", detail: "type" });
    expect(r.fake.calls.some((call) => call.op === "code_send")).toBe(false);
    const parts = attachCalls(r).map((call) => `${call.args.attach}:${call.args.part}`);
    // the first attachment whole, the second to its third part, the third never started
    expect(parts.at(-1)).toBe(`${IDS[1]}:3`);
    expect(parts.some((each) => each.startsWith(IDS[2] as string))).toBe(false);
    expect(r.fake.said).toHaveLength(0);
  });

  it("asks a device to sign in again when the sealed store is locked, and calls the host not at all", async () => {
    const r = await rig({ attachments: store(kept, { locked: true }) });
    const run = await start(r);
    const before = r.fake.calls.length;
    expect(await sentTo(r, run, IDS)).toMatchObject({ outcome: "refused", code: "no_keys" });
    expect(r.rekeys.count).toBe(1);
    expect(r.fake.calls).toHaveLength(before);
  });

  it("logs counts only: no id, name, byte or word of an attachment", async () => {
    const logged: [string, unknown][] = [];
    const r = await rig({ attachments: store(kept), logged });
    const run = await start(r);
    await sentTo(r, run, IDS);
    await sentTo(r, run, [IDS[0] as string, "gone-1"]);
    const lines = logged.filter(([event]) => event === "remote.attach");
    expect(lines).toEqual([
      ["remote.attach", { result: "ok", count: 3, bytes: picture.length + pdf.length + new TextEncoder().encode(words).length }],
      ["remote.attach", { result: "not_found", count: 2 }],
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/pic-Ab|pdf_report|doc-notes|secret-shot|Q3 report|meeting notes|Chapter one|gone-1/);
  });

  it("never reads the store for a run this object did not start", async () => {
    const attachments = store(kept);
    const r = await rig({ attachments });
    expect(await sentTo(r, "r0000000000000fff", IDS)).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(attachments.read).toEqual([]);
  });
});

const one = { session: SESSION, folder: FOLDER, first: "Tidy the docs", state: "waiting" as const, minutes: 3 };
const person = { sessions: [one] };
const sessionCalls = (r: Awaited<ReturnType<typeof rig>>) => r.fake.calls.filter((call) => call.op === CODE_SESSION_ATTACH_OP);
const sentToSession = (r: Awaited<ReturnType<typeof rig>>, attachments: readonly string[]) =>
  r.ask({ type: "remote_send", requestId: "rq-attach-2", hostId: HOST, session: SESSION, text: "Look at these.", attachments: [...attachments] } as never);

describe("a send to a session the person started that carries pictures and files", () => {
  it("hands each over under the session with code_session_attach, then gives the person's own words with the ids to code_session_type", async () => {
    const r = await rig({ ...person, attachments: store(kept) });
    const before = r.fake.calls.length;
    expect(await sentToSession(r, IDS)).toEqual({ type: "remote_result", requestId: "rq-attach-2", outcome: "ok" });
    // the desk looks the session up first, and then hands each part over and gives the words
    const ops = r.fake.calls
      .slice(before)
      .map((call) => call.op)
      .filter((op) => op !== "code_sessions");
    expect(ops.at(-1)).toBe("code_session_type");
    expect(ops.slice(0, -1).every((op) => op === CODE_SESSION_ATTACH_OP)).toBe(true);
    expect(attachCalls(r)).toHaveLength(0);
    expect(sessionCalls(r)[0]?.args).toMatchObject({ session: SESSION, folder: FOLDER, attach: IDS[0], kind: "image", name: "secret-shot.png", part: 1 });
    expect(sessionCalls(r).every((call) => call.args.key === undefined && call.args.run === undefined)).toBe(true);
    expect(r.fake.calls.at(-1)?.args).toMatchObject({ session: SESSION, text: "Look at these.", attached: IDS.join(",") });
    const sent = r.fake.sessionSentWith;
    expect(sent).toHaveLength(1);
    expect(sent[0]?.attached.map((each) => each.bytes)).toEqual([picture, pdf, new TextEncoder().encode(words)]);
    expect(r.fake.held.size).toBe(0);
  });

  it("gives the words to code_session_send, with the same ids, when the computer lists no code_session_type", async () => {
    const r = await rig({ ...person, attachments: store(kept), ops: [...CODE_OPS.filter((op) => op !== "code_session_type"), CODE_SESSION_ATTACH_OP] });
    const before = r.fake.calls.length;
    expect(await sentToSession(r, IDS)).toEqual({ type: "remote_result", requestId: "rq-attach-2", outcome: "ok" });
    const ops = r.fake.calls
      .slice(before)
      .map((call) => call.op)
      .filter((op) => op !== "code_sessions");
    expect(ops.at(-1)).toBe("code_session_send");
    expect(r.fake.calls.at(-1)?.args).toMatchObject({ session: SESSION, text: "Look at these.", attached: IDS.join(",") });
    expect(r.fake.sessionSentWith).toHaveLength(1);
  });

  it("refuses unsupported with no call at all when the computer does not list code_session_attach", async () => {
    const attachments = store(kept);
    const r = await rig({ ...person, attachments, ops: CODE_OPS });
    const before = r.fake.calls.length;
    expect(await sentToSession(r, IDS)).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(r.fake.calls).toHaveLength(before);
    expect(attachments.read).toEqual([]);
    expect(r.fake.sessionSentWith).toHaveLength(0);
  });

  it("refuses a session the computer will not let it write to, and sends no words", async () => {
    const r = await rig({ sessions: [{ ...one, readable: false }], attachments: store(kept) });
    expect(await sentToSession(r, IDS)).toMatchObject({ outcome: "refused", code: "not_found" });
    expect(r.fake.calls.some((call) => call.op === "code_session_send" || call.op === "code_session_type")).toBe(false);
    expect(r.fake.sessionSentWith).toHaveLength(0);
  });

  it("carries a session that ended on as a run, with the attachments held under the start's key", async () => {
    const r = await rig({ sessions: [{ ...one, state: "ended" as const }], attachments: store(kept) });
    expect(await sentToSession(r, [IDS[0] as string])).toMatchObject({ outcome: "ok" });
    const held = sessionCalls(r);
    expect(held.length).toBeGreaterThan(0);
    expect(held.every((call) => typeof call.args.key === "string" && call.args.session === undefined)).toBe(true);
    // An ended session is carried on as itself (`code_session_resume`), naming it `session`; the files go with it, held under the same key.
    const run = r.fake.calls.find((call) => call.op === "code_session_resume");
    expect(run?.args).toMatchObject({ session: SESSION, attached: IDS[0], key: held[0]?.args.key });
    expect(r.fake.calls.some((call) => call.op === "code_run")).toBe(false);
    expect(r.fake.sessionSentWith[0]?.key).toBe(held[0]?.args.key);
  });
});

describe("the first message of a new session that carries pictures and files", () => {
  const begin = (r: Awaited<ReturnType<typeof rig>>, attachments: readonly string[]) =>
    r.ask({ type: "remote_start", requestId: "rq-start-a", hostId: HOST, folder: FOLDER, text: "Look at these.", attachments: [...attachments] } as never);

  it("holds them under the start's key, then starts with code_run naming them", async () => {
    const r = await rig({ attachments: store(kept) });
    expect(await begin(r, IDS)).toMatchObject({ outcome: "ok", runId: expect.stringMatching(/^r[0-9a-f]{16}$/) });
    const held = sessionCalls(r);
    const key = held[0]?.args.key;
    expect(typeof key).toBe("string");
    expect(held.every((call) => call.args.key === key && call.args.folder === FOLDER)).toBe(true);
    expect(r.fake.calls.at(-1)).toMatchObject({ op: "code_run", args: { folder: FOLDER, key, attached: IDS.join(",") } });
    expect(r.fake.sessionSentWith[0]?.attached.map((each) => each.bytes)).toEqual([picture, pdf, new TextEncoder().encode(words)]);
  });

  it("starts nothing when the computer does not list code_session_attach", async () => {
    const r = await rig({ attachments: store(kept), ops: CODE_OPS });
    expect(await begin(r, IDS)).toMatchObject({ outcome: "refused", code: "unsupported" });
    expect(r.fake.calls.some((call) => call.op === "code_run" || call.op === CODE_SESSION_ATTACH_OP)).toBe(false);
  });

  it("refuses not_allowed, with no read and no call, a start that a command carries files in", async () => {
    const held = store(kept);
    const r = await rig({ attachments: held });
    const command = { signal: new AbortController().signal, origin: "turn", steered: false } as const;
    // The command's type has no attachments; a later path that set them anyway must not place them as the person's own.
    const carried = { hostId: HOST, folder: FOLDER, text: "Look at these.", mode: "default", attachments: [IDS[0]] } as never;
    expect(await r.remote.startRun(carried, "k-files", command)).toMatchObject({ outcome: "refused", code: "not_allowed" });
    expect(held.read).toEqual([]);
    expect(r.fake.calls.some((call) => call.op === "code_run" || call.op === CODE_SESSION_ATTACH_OP)).toBe(false);
  });
});

describe("the frame that carries them", () => {
  const base = { type: "remote_send", requestId: "rq-1", hostId: "mac-1", text: "Look." } as const;
  it("takes 1 to 8 attachments to a run or a session, each once (more than 4 only from a connection that said attach_eight, which the codec holds)", () => {
    const run = "r0000000000000001";
    const session = "0a1b2c3d-0000-4000-8000-000000000001";
    expect(remoteSendFrameSchema.safeParse({ ...base, run, attachments: ["a"] }).success).toBe(true);
    expect(remoteSendFrameSchema.safeParse({ ...base, run, attachments: ["a", "b", "c", "d"] }).success).toBe(true);
    expect(remoteSendFrameSchema.safeParse({ ...base, run, attachments: ["a", "b", "c", "d", "e", "f", "g", "h"] }).success).toBe(true);
    expect(remoteSendFrameSchema.safeParse({ ...base, session, attachments: ["a"] }).success).toBe(true);
    for (const attachments of [[], ["a", "b", "c", "d", "e", "f", "g", "h", "i"], ["a", "a"], ["bad id"], ["x".repeat(65)]]) {
      expect(remoteSendFrameSchema.safeParse({ ...base, run, attachments }).success, JSON.stringify(attachments)).toBe(false);
      expect(remoteSendFrameSchema.safeParse({ ...base, session, attachments }).success, JSON.stringify(attachments)).toBe(false);
    }
  });
});

describe("a send of pictures and files with no words (capability remote_attach_alone)", () => {
  const alone = (r: Awaited<ReturnType<typeof rig>>, target: Record<string, string>, attachments: readonly string[]) =>
    r.ask({ type: "remote_send", requestId: "rq-alone-1", hostId: HOST, ...target, text: "", attachments: [...attachments] } as never);

  it("gives the computer the one line of lead in the place of the words, for a run", async () => {
    const r = await rig({ attachments: store(kept) });
    const run = await start(r);
    expect(await alone(r, { run }, IDS)).toEqual({ type: "remote_result", requestId: "rq-alone-1", outcome: "ok" });
    expect(r.fake.calls.at(-1)).toMatchObject({ op: "code_send", args: { run, text: ATTACHED_ALONE, attached: IDS.join(",") } });
    expect(r.fake.sentWith[0]?.text).toBe(ATTACHED_ALONE);
    expect(r.fake.sentWith[0]?.attached.map((each) => each.attach)).toEqual(IDS);
  });

  it("gives it to a session of the person's own the same way", async () => {
    const r = await rig({ ...person, attachments: store(kept) });
    expect(await alone(r, { session: SESSION }, IDS)).toMatchObject({ outcome: "ok" });
    expect(r.fake.calls.at(-1)).toMatchObject({ op: "code_session_type", args: { session: SESSION, text: ATTACHED_ALONE, attached: IDS.join(",") } });
    expect(r.fake.sessionSentWith[0]?.text).toBe(ATTACHED_ALONE);
  });

  it("gives it to the run that carries an ended session on", async () => {
    const r = await rig({ sessions: [{ ...one, state: "ended" as const }], attachments: store(kept) });
    expect(await alone(r, { session: SESSION }, [IDS[0] as string])).toMatchObject({ outcome: "ok" });
    expect(r.fake.calls.find((call) => call.op === "code_session_resume")?.args).toMatchObject({ session: SESSION, text: ATTACHED_ALONE, attached: IDS[0] });
  });

  it("changes nothing for words: they go as they were written, with or without the pictures", async () => {
    const r = await rig({ ...person, attachments: store(kept) });
    expect(await sentToSession(r, IDS)).toMatchObject({ outcome: "ok" });
    expect(r.fake.sessionSentWith[0]?.text).toBe("Look at these.");
    expect(r.fake.sessionSentWith[0]?.text).not.toContain(ATTACHED_ALONE);
  });

  it("is a frame the schema takes only with attachments", () => {
    const frame = { type: "remote_send", requestId: "rq-alone-1", hostId: HOST, session: SESSION, text: "" };
    expect(remoteSendFrameSchema.safeParse(frame).success).toBe(false);
    expect(remoteSendFrameSchema.safeParse({ ...frame, attachments: ["pic-Ab_1x"] }).success).toBe(true);
  });
});

// Eight to a message (device-host change `host-attach-eight`; client protocol capability `attach_eight`): the desk hands more than 4 only to a computer that lists
// `code_attach_eight`, and refuses before any call to one that does not.
describe("more than four pictures and files in one message", () => {
  const many: Record<string, Kept> = Object.fromEntries(
    Array.from({ length: 9 }, (_, at) => [
      `pic-${at + 1}`,
      { kind: "image", mime: "image/webp", name: `shot-${at + 1}.png`, main: bytesOf(300, at + 1) } as Kept,
    ]),
  );
  const ids = (count: number): string[] => Array.from({ length: count }, (_, at) => `pic-${at + 1}`);
  // A computer of before the change: every op of the table but the one that says it takes eight.
  const OldOps = deviceHostOps.filter((op) => op !== CODE_ATTACH_EIGHT_OP);

  it("hands eight to a run of a computer that lists code_attach_eight, and the words name all eight", async () => {
    const r = await rig({ attachments: store(many) });
    const run = await start(r);
    expect(await sentTo(r, run, ids(8))).toEqual({ type: "remote_result", requestId: "rq-attach-1", outcome: "ok" });
    expect(r.fake.sentWith[0]?.attached.map((each) => each.attach)).toEqual(ids(8));
    expect(r.fake.calls.at(-1)?.args).toMatchObject({ run, attached: ids(8).join(",") });
  });

  it("hands eight to a session of the person's own, and with the first words of a new one", async () => {
    const r = await rig({ ...person, attachments: store(many) });
    expect(await sentToSession(r, ids(8))).toMatchObject({ outcome: "ok" });
    expect(r.fake.sessionSentWith[0]?.attached.map((each) => each.attach)).toEqual(ids(8));
    const started = await r.ask({
      type: "remote_start",
      requestId: "rq-start-8",
      hostId: HOST,
      folder: "~/Developer/app",
      text: "Look.",
      attachments: ids(8),
    } as never);
    expect(started).toMatchObject({ outcome: "ok" });
    expect(r.fake.sessionSentWith.at(-1)?.attached.map((each) => each.attach)).toEqual(ids(8));
  });

  it("refuses more than 4 to a computer that does not list code_attach_eight, as unsupported, attach_count, and makes no call to it or to the store", async () => {
    const held = store(many);
    const r = await rig({ ...person, attachments: held, ops: OldOps });
    const run = await start(r);
    const before = r.fake.calls.length;
    for (const count of [5, 6, 8]) {
      expect(await sentTo(r, run, ids(count)), `${count} to a run`).toMatchObject({ outcome: "refused", code: "unsupported", detail: "attach_count" });
      expect(await sentToSession(r, ids(count)), `${count} to a session`).toMatchObject({ outcome: "refused", code: "unsupported", detail: "attach_count" });
      expect(
        await r.ask({
          type: "remote_start",
          requestId: `rq-start-${count}`,
          hostId: HOST,
          folder: "~/Developer/app",
          text: "Look.",
          attachments: ids(count),
        } as never),
        `${count} to a start`,
      ).toMatchObject({ outcome: "refused", code: "unsupported", detail: "attach_count" });
    }
    expect(r.fake.calls).toHaveLength(before);
    expect(held.read).toEqual([]);
  });

  it("still takes 4 to a computer that does not list it", async () => {
    const r = await rig({ attachments: store(many), ops: OldOps });
    const run = await start(r);
    expect(await sentTo(r, run, ids(4))).toMatchObject({ outcome: "ok" });
    expect(r.fake.sentWith[0]?.attached).toHaveLength(4);
  });

  it("the eight still weigh 8 MiB together, and over it is too_large before anything is sent", async () => {
    const heavy: Record<string, Kept> = Object.fromEntries(
      Array.from({ length: 5 }, (_, at) => [
        `pdf-${at + 1}`,
        { kind: "file", mime: PDF, name: `r${at + 1}.pdf`, main: new Uint8Array(ATTACH_KIND_BYTES.pdf / 2 + 1) } as Kept,
      ]),
    );
    const r = await rig({ attachments: store(heavy) });
    const run = await start(r);
    const before = r.fake.calls.length;
    expect(await sentTo(r, run, Object.keys(heavy))).toMatchObject({ outcome: "refused", code: "too_large" });
    expect(r.fake.calls).toHaveLength(before);
  });
});

describe("a send by id to a computer that speaks first, carrying pictures and files", () => {
  const FirstOps = [...CODE_OPS, CODE_SESSION_ATTACH_OP, "code_session_first", "code_session_runs"];
  it("hands each over under the session, then gives the words with the ids, whether or not the session was listed", async () => {
    const r = await rig({ ...person, ops: FirstOps, speaks: ["code_session_first"], attachments: store(kept) });
    const answer = await r.ask({
      type: "remote_send",
      requestId: "rq-attach-first",
      hostId: HOST,
      session: SESSION,
      text: "Look at these.",
      attachments: [...IDS],
    } as never);
    expect(answer).toEqual({ type: "remote_result", requestId: "rq-attach-first", outcome: "ok" });
    expect(sessionCalls(r).length).toBeGreaterThanOrEqual(3);
    expect(r.fake.sessionSentWith[0]?.attached.map((each) => each.bytes)).toEqual([picture, pdf, new TextEncoder().encode(words)]);
  });
});
