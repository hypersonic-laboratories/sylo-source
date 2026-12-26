// The report sender against a stand-in backend that checks each request as the backend's rule 10 does (`decodeRequest`, the spec's own
// schemas), so what the app sends is what the spec takes.
import { decodeRequest } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { buildOf, evidenceThatFits, type FeedbackBuild, feedbackSender, issueBuild, screenshotProblem } from "./feedback.ts";

const ORIGIN = "https://api.example.com";
const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13);
const JPEG = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 16);
const BUILD: FeedbackBuild = { platform: "ios", version: "1.0.0", native: "6", os: "26.0", update: "0199b2c4-6f0e", commit: "d113a8dd" };

interface Sent {
  readonly url: string;
  readonly authorization: string | null;
  readonly body: unknown;
}

/** A backend that decodes each request as rule 10 does, keeps what it took, and answers as told. */
function standIn(answer: (sent: Sent) => Response = () => Response.json({ id: "r".repeat(22), at: 1 })) {
  const taken: Sent[] = [];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const target = url.slice(ORIGIN.length);
    const authorization = new Headers(init.headers).get("authorization");
    const decoded = decodeRequest({ credentials: "bearer", method: init.method ?? "GET", target, body: String(init.body) });
    if (!decoded.ok) {
      return Response.json({ error: decoded.code }, { status: 400 });
    }
    const sent = { url, authorization, body: decoded.body };
    taken.push(sent);
    return answer(sent);
  };
  return { taken, fetch };
}

function sender(fetch: (url: string, init: RequestInit) => Promise<Response>, build: FeedbackBuild = BUILD) {
  return feedbackSender({ origin: ORIGIN, backendToken: async () => "backend-token", build: () => build, fetch });
}

describe("a reply's report", () => {
  it("goes as the spec takes it, with the session's backend token and no proof, and answers its id", async () => {
    const backend = standIn();
    const sent = await sender(backend.fetch).reportReply({ reason: "harmful", reply: "Mix these two cleaners.", note: "  That's dangerous.  " });
    expect(sent).toEqual({ ok: true, id: "r".repeat(22), at: 1 });
    expect(backend.taken).toEqual([
      {
        url: `${ORIGIN}/v1/feedback`,
        authorization: "Bearer backend-token",
        body: { kind: "reply", reason: "harmful", reply: "Mix these two cleaners.", note: "That's dangerous." },
      },
    ]);
  });

  it("leaves out an empty note, and cuts a reply to what the backend takes, in code points, without U+0000", async () => {
    const backend = standIn();
    const long = `${"a".repeat(31_999)}\u{1f994}\u{1f994}`;
    await sender(backend.fetch).reportReply({ reason: "other", reply: `x\0${long}`, note: "   " });
    const body = backend.taken[0]?.body as { reply: string; note?: string };
    expect("note" in body).toBe(false);
    expect([...body.reply]).toHaveLength(32_000);
    expect(body.reply.startsWith("xa")).toBe(true);
  });

  it("sends nothing for a reply with no words", async () => {
    const backend = standIn();
    expect(await sender(backend.fetch).reportReply({ reason: "offensive", reply: "" })).toEqual({ ok: false, reason: "failed" });
    expect(backend.taken).toEqual([]);
  });
});

describe("an issue", () => {
  it("goes with what the app is, its category and its screenshot", async () => {
    const backend = standIn();
    await sender(backend.fetch).reportIssue({ text: "The chat went blank.", category: "today-things", screenshot: PNG });
    expect(backend.taken[0]?.body).toEqual({ kind: "issue", text: "The chat went blank.", build: BUILD, category: "today-things", screenshot: PNG });
  });

  it("leaves out a category and build readings the backend wouldn't take, rather than lose the report", async () => {
    const backend = standIn();
    const odd = { platform: "Windows", version: "1.0 é", os: "", update: "u".repeat(65), commit: "NOT-A-COMMIT", native: "7" };
    const sent = await sender(backend.fetch, odd).reportIssue({ text: "Words", category: "Not A Name" });
    expect(sent.ok).toBe(true);
    expect(backend.taken[0]?.body).toEqual({ kind: "issue", text: "Words", build: { platform: "web", version: "unknown", native: "7" } });
  });

  it("takes what the app is from the developer screen's reading of it", () => {
    const facts = { platform: "android", appVersion: "1.0.0", nativeBuild: "6", osVersion: "15", commit: "d113a8dd", update: { id: "up-1" } };
    expect(buildOf(facts as Parameters<typeof buildOf>[0])).toEqual({
      platform: "android",
      version: "1.0.0",
      native: "6",
      os: "15",
      update: "up-1",
      commit: "d113a8dd",
    });
    expect(issueBuild({ platform: "web", version: "1.0.0" })).toEqual({ platform: "web", version: "1.0.0" });
  });
});

describe("a person's report", () => {
  // a made-up account id: b64u of 32 bytes
  const Account = `${"Q".repeat(42)}E`;

  it("goes as the spec takes it, kind person, with the account, target, reason and the trimmed note, and no evidence", async () => {
    const backend = standIn();
    const sent = await sender(backend.fetch).reportPerson({ account: Account, target: "person", reason: "harassment", note: "  Keeps writing.  " });
    expect(sent).toEqual({ ok: true, id: "r".repeat(22), at: 1 });
    expect(backend.taken).toEqual([
      {
        url: `${ORIGIN}/v1/feedback`,
        authorization: "Bearer backend-token",
        // the spec's schema reads the account as its bytes
        body: { kind: "person", target: "person", reason: "harassment", account: decodeBase64url(Account), note: "Keeps writing." },
      },
    ]);
    expect(Object.hasOwn(Object(backend.taken[0]?.body), "evidence")).toBe(false);
  });

  it("sends a card's items with the reporter's okay, both or neither, up to the most a report holds", async () => {
    const backend = standIn();
    const item = encodeBase64url(new Uint8Array(60_000).fill(7));
    await sender(backend.fetch).reportPerson({ account: Account, target: "request", reason: "spam", evidence: [item] });
    expect(backend.taken[0]?.body).toMatchObject({ target: "request", okay: true, evidence: [decodeBase64url(item)] });
    await sender(backend.fetch).reportPerson({ account: Account, target: "request", reason: "spam", evidence: [] });
    expect(backend.taken[1]?.body).toEqual({ kind: "person", target: "request", reason: "spam", account: decodeBase64url(Account) });
    // 17 of 60,000 bytes are within 1,048,576 and an eighteenth isn't; and never more than 21
    expect(evidenceThatFits(Array.from({ length: 21 }, () => item))).toHaveLength(17);
    expect(evidenceThatFits(Array.from({ length: 30 }, () => "aXRlbQ"))).toHaveLength(21);
    // more than fits is never cut down here, past what the reporter was shown
    const over = await sender(backend.fetch).reportPerson({
      account: Account,
      target: "request",
      reason: "spam",
      evidence: Array.from({ length: 18 }, () => item),
    });
    expect(over).toEqual({ ok: false, reason: "failed" });
    expect(backend.taken).toHaveLength(2);
  });

  it("sends a chat's messages with the reporter's okay, never beside a card's items, and nothing past what a report holds", async () => {
    const backend = standIn();
    const chat = { name: `d.${"A".repeat(43)}`, messages: [{ message: new Uint8Array([1, 2]), seq: 7 }], cards: [new Uint8Array([3])] };
    await sender(backend.fetch).reportPerson({ account: Account, target: "person", reason: "harassment", chat });
    expect(backend.taken[0]?.body).toEqual({
      kind: "person",
      target: "person",
      reason: "harassment",
      account: decodeBase64url(Account),
      // the spec's schema reads each message and card as its bytes
      chat: { name: chat.name, messages: [{ message: new Uint8Array([1, 2]), seq: 7 }], cards: [new Uint8Array([3])] },
      okay: true,
    });
    const item = encodeBase64url(new Uint8Array([9]));
    const refused = [
      { chat, evidence: [item] },
      { chat: { ...chat, messages: [] } },
      { chat: { ...chat, cards: [] } },
      { chat: { ...chat, messages: Array.from({ length: 22 }, () => chat.messages[0] as { message: Uint8Array; seq: number }) } },
      { chat: { ...chat, messages: [{ message: new Uint8Array(20_481), seq: 1 }] } },
      { chat: { ...chat, cards: [new Uint8Array(2049)] } },
    ];
    // refused here, before anything is asked: the backend would refuse them too, but nothing the person wasn't shown leaves the phone
    let asked = 0;
    const counted = (url: string, init: RequestInit) => {
      asked += 1;
      return backend.fetch(url, init);
    };
    for (const extra of refused) {
      expect(await sender(counted).reportPerson({ account: Account, target: "person", reason: "spam", ...extra }), JSON.stringify(Object.keys(extra))).toEqual({
        ok: false,
        reason: "failed",
      });
    }
    expect([asked, backend.taken.length]).toEqual([0, 1]);
  });

  it("leaves out an empty note", async () => {
    const backend = standIn();
    await sender(backend.fetch).reportPerson({ account: Account, target: "person", reason: "spam", note: "   " });
    expect(backend.taken[0]?.body).toEqual({ kind: "person", target: "person", reason: "spam", account: decodeBase64url(Account) });
  });

  it("sends nothing for an account id that isn't 32 bytes", async () => {
    const backend = standIn();
    expect(await sender(backend.fetch).reportPerson({ account: "Q".repeat(42), target: "person", reason: "other" })).toEqual({ ok: false, reason: "failed" });
    expect(await sender(backend.fetch).reportPerson({ account: `${"Q".repeat(42)}F`, target: "person", reason: "other" })).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(backend.taken).toEqual([]);
  });

  it("says the day's reports are used up on a 429", async () => {
    const backend = standIn(() => Response.json({ error: "rate_limited" }, { status: 429 }));
    expect(await sender(backend.fetch).reportPerson({ account: Account, target: "person", reason: "hate" })).toEqual({ ok: false, reason: "limited" });
  });
});

describe("how a report ends", () => {
  it("says the day's reports are used up, no answer came, or it failed", async () => {
    const limited = standIn(() => Response.json({ error: "rate_limited" }, { status: 429 }));
    expect(await sender(limited.fetch).reportReply({ reason: "other", reply: "r" })).toEqual({ ok: false, reason: "limited" });
    const down = standIn(() => Response.json({ error: "unavailable" }, { status: 503 }));
    expect(await sender(down.fetch).reportReply({ reason: "other", reply: "r" })).toEqual({ ok: false, reason: "failed" });
    const odd = standIn(() => Response.json({ id: 7 }));
    expect(await sender(odd.fetch).reportReply({ reason: "other", reply: "r" })).toEqual({ ok: false, reason: "failed" });
    const offline = () => Promise.reject(new TypeError("fetch failed"));
    expect(await sender(offline).reportIssue({ text: "t" })).toEqual({ ok: false, reason: "network" });
  });

  it("says it failed, sending nothing, when the session's token can't be had", async () => {
    const backend = standIn();
    const signedOut = feedbackSender({ origin: ORIGIN, backendToken: () => Promise.reject(new Error("signed_out")), build: () => BUILD, fetch: backend.fetch });
    expect(await signedOut.reportReply({ reason: "other", reply: "r" })).toEqual({ ok: false, reason: "failed" });
    expect(backend.taken).toEqual([]);
  });
});

describe("a screenshot", () => {
  it("goes when it's a PNG or a JPEG within the backend's size", () => {
    expect(screenshotProblem(PNG)).toBeUndefined();
    expect(screenshotProblem(JPEG)).toBeUndefined();
    const most = new Uint8Array(4_194_304);
    most.set(JPEG);
    expect(screenshotProblem(most)).toBeUndefined();
  });

  it("is refused when it's anything else, or larger", () => {
    expect(screenshotProblem(new TextEncoder().encode("GIF89a"))).toBe("not_image");
    expect(screenshotProblem(new Uint8Array())).toBe("not_image");
    expect(screenshotProblem(decodeBase64url("iVBORw0K") ?? new Uint8Array())).toBe("not_image");
    const larger = new Uint8Array(4_194_305);
    larger.set(PNG);
    expect(screenshotProblem(larger)).toBe("too_big");
  });
});
