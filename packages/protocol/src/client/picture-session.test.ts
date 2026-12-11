// The clients' session and the pictures of Mepedia pages (client protocol, rules 618 to 632): the hello speaks the minor that added them, a put, an ask and
// a removal are sent only on an open connection of a full device that takes them, and what the server tells (the list in the sync, a held picture with
// its version, a removal, a refusal) comes out as events.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { type ClientFrame, PICTURES_MINOR, type ServerFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 20, 12, 0, 0);
const DATA = "_9j_4AAQSkZJRgABAQ";

const session = () => new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

function opened(minor: number, companion?: true): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1", ...(companion === undefined ? {} : { companion }) });
  chat.connected();
  feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
  return chat;
}

describe("the pictures of the pages in the session", () => {
  it("says the minor that added them in its hello, so a server of that minor speaks them", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(PICTURES_MINOR);
    const chat = session();
    expect(sent(chat.connected())[0]).toMatchObject({ type: "hello", minor: SESSION_MINOR });
  });

  it("sends a put and a removal on a connection of minor 50, and tells what comes back", () => {
    const chat = opened(PICTURES_MINOR);
    expect(chat.takesPictures).toBe(true);
    expect(sent(chat.putPicture("you", DATA))).toEqual([{ type: "picture_put", key: "you", data: DATA }]);
    expect(sent(chat.removePicture("sylo"))).toEqual([{ type: "picture_remove", key: "sylo" }]);
    expect(feed(chat, { type: "picture", key: "you", data: DATA, version: 7 }).events).toEqual([
      { kind: "picture", key: "you", outcome: "held", data: DATA, version: 7 },
    ]);
    expect(feed(chat, { type: "picture", key: "you" }).events).toEqual([{ kind: "picture", key: "you", outcome: "removed" }]);
    expect(feed(chat, { type: "picture", key: "sylo", code: "full" }).events).toEqual([{ kind: "picture", key: "sylo", outcome: "refused", code: "full" }]);
  });

  it("names a page your Sylo has not written yet by its subject, and hears which subject was refused", () => {
    const chat = opened(PICTURES_MINOR);
    const subject = { name: "Maya", kind: "person" } as const;
    expect(sent(chat.putPicture("maya", DATA, subject))).toEqual([{ type: "picture_put", subject, data: DATA }]);
    expect(feed(chat, { type: "picture", subject, code: "no_page" }).events).toEqual([{ kind: "picture", subject, outcome: "refused", code: "no_page" }]);
  });

  it("is told which pictures there are and at which version, and asks for those it lacks, once each and at most eight", () => {
    const chat = opened(PICTURES_MINOR);
    const held = [
      { key: "you", version: 3 },
      { key: "sylo", version: 5 },
    ];
    expect(feed(chat, { type: "pictures", held }).events).toEqual([{ kind: "pictures", held }]);
    expect(sent(chat.getPictures(["you", "sylo", "you"]))).toEqual([{ type: "picture_get", keys: ["you", "sylo"] }]);
    const many = Array.from({ length: 12 }, (_, each) => `${String(each).padStart(22, "A")}`);
    expect(sent(chat.getPictures(many))[0]).toMatchObject({ type: "picture_get", keys: many.slice(0, 8) });
    expect(chat.getPictures([]).frames).toEqual([]);
    expect(feed(chat, { type: "picture", key: "sylo" }).events).toEqual([{ kind: "picture", key: "sylo", outcome: "removed" }]);
    expect(feed(chat, { type: "picture", key: "sylo", code: "no_page" }).events).toEqual([
      { kind: "picture", key: "sylo", outcome: "refused", code: "no_page" },
    ]);
  });

  it("sends nothing from a browser under a grant: only a full device keeps, asks for and takes away pictures", () => {
    const browser = opened(PICTURES_MINOR, true);
    expect(browser.takesPictures).toBe(false);
    expect(browser.putPicture("you", DATA).frames).toEqual([]);
    expect(browser.getPictures(["you"]).frames).toEqual([]);
    expect(browser.removePicture("you").frames).toEqual([]);
  });

  it("sends nothing on a connection of minor 49 and says so, and nothing before it is open", () => {
    const older = opened(PICTURES_MINOR - 1);
    expect(older.takesPictures).toBe(false);
    const put = older.putPicture("you", DATA);
    expect(put.frames).toEqual([]);
    expect(put.events).toEqual([{ kind: "picture", key: "you", outcome: "refused", code: "unsupported" }]);
    const closed = session();
    const early = closed.putPicture("you", DATA);
    expect(early.frames).toEqual([]);
    expect(early.events).toEqual([{ kind: "picture", key: "you", outcome: "refused", code: "offline" }]);
    expect(closed.removePicture("you").events).toEqual([{ kind: "picture", key: "you", outcome: "refused", code: "offline" }]);
  });
});
