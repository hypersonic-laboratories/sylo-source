// The Library file an attachment was kept as (client protocol, rule 1010): the optional `file` of an attachment's reference, the minor that brought it, and
// what a connection below it is sent.
import { describe, expect, it } from "vitest";
import { ATTACH_FILE_MINOR, type AttachmentRef, attachmentRefSchema } from "./attachments.ts";
import { decodeServerFrame, encodeServerFrame } from "./codec.ts";
import { PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import { SESSION_MINOR } from "./session.ts";

const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
const ref = (over: Partial<AttachmentRef> = {}): AttachmentRef => ({ id: "att-1", kind: "file", name: "logo.svg", mime: "text/plain", size: 603, ...over });

const person = (attachments: AttachmentRef[]): ServerFrame => ({
  type: "message",
  seq: 5,
  at: 1789000000000,
  from: "person",
  text: "use this",
  clientMessageId: "m-1",
  attachments,
});

describe("an attachment's reference", () => {
  it("is 1.164, the minor the apps and your Sylo speak", () => {
    expect(ATTACH_FILE_MINOR).toBe(164);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(ATTACH_FILE_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(ATTACH_FILE_MINOR);
  });

  it("may name the Library file it was kept as, and only by a file's id", () => {
    expect(attachmentRefSchema.safeParse(ref({ file: FILE })).success).toBe(true);
    expect(attachmentRefSchema.safeParse(ref()).success).toBe(true);
    for (const file of ["", "att-1", "f", `${FILE}x`, "gAAAAAAAAAAAAAAAAAAAAA"]) {
      expect(attachmentRefSchema.safeParse({ ...ref(), file }).success, file).toBe(false);
    }
  });

  it("goes in a person's message and comes back whole to a connection of the minor", () => {
    const frame = person([
      ref({ file: FILE }),
      ref({ id: "att-2", kind: "image", name: "beach.png", mime: "image/webp", w: 40, h: 30, file: "fBBBBBBBBBBBBBBBBBBBBB" }),
    ]);
    const text = encodeServerFrame(frame, ATTACH_FILE_MINOR);
    expect(decodeServerFrame(text)).toEqual({ ok: true, frame });
  });

  it("is left out for a connection below the minor, in a message and in a page of them, and the rest of the reference is as it was", () => {
    const frame = person([ref({ file: FILE }), ref({ id: "att-2" })]);
    const older = JSON.parse(encodeServerFrame(frame, ATTACH_FILE_MINOR - 1));
    expect(older.attachments).toEqual([ref(), ref({ id: "att-2" })]);
    const page: ServerFrame = {
      type: "messages_page",
      requestId: "q-1",
      messages: [
        {
          seq: 5,
          at: 1789000000000,
          from: "person",
          text: "use this",
          clientMessageId: "m-1",
          attachments: [ref({ file: FILE })],
        },
      ],
      found: true,
      moreBefore: false,
      moreAfter: false,
    } as unknown as ServerFrame;
    const olderPage = encodeServerFrame(page, ATTACH_FILE_MINOR - 1);
    expect(olderPage).not.toContain(FILE);
    expect(encodeServerFrame(page, ATTACH_FILE_MINOR)).toContain(FILE);
  });
});
