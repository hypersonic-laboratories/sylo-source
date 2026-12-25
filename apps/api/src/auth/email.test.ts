import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "../log.ts";
import { signInEmail } from "../mail/templates.ts";
import { cloudflareSender, sendingUrl } from "./email.ts";

describe("sending through Cloudflare Email Sending", () => {
  const account = "f".repeat(32);

  /** The REST API as its docs describe it, answering each try with what `answers` gives in turn (the last one repeats). */
  function sender(...answers: (() => Promise<Response>)[]) {
    const sent: { url: string; init: RequestInit }[] = [];
    const logged: { event: LogEvent; fields: LogFields }[] = [];
    const log = { event: (event: LogEvent, fields: LogFields = {}) => logged.push({ event, fields }) };
    const config = { token: "cf_test_token", accountId: account, from: "Sylo <sign-in@mail.example.com>" };
    const send = cloudflareSender(config, log, async (url, init) => {
      sent.push({ url: String(url), init: init ?? {} });
      const answer = answers[Math.min(sent.length, answers.length) - 1];
      if (answer === undefined) {
        throw new Error("no answer");
      }
      return answer();
    });
    return { send, sent, logged };
  }

  const json = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const ok = (result: { delivered?: string[]; queued?: string[]; permanent_bounces?: string[] }) =>
    json(200, { success: true, errors: [], messages: [], result: { delivered: [], permanent_bounces: [], queued: [], ...result } });
  const failed = (status: number, code: number) =>
    json(status, { success: false, errors: [{ code, message: `email.sending.error (person@example.com)` }], messages: [], result: null });

  const message = { to: "person@example.com", ...signInEmail("123456") };

  it("posts one message to the account's endpoint with the token, the from address and the inline mark, and logs only the status, code and outcome", async () => {
    const { send, sent, logged } = sender(ok({ delivered: ["person@example.com"] }));
    expect(await send.send(message)).toBe("sent");
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe(`https://api.cloudflare.com/client/v4/accounts/${account}/email/sending/send`);
    expect(sent[0]?.url).toBe(sendingUrl(account));
    expect(sent[0]?.init.method).toBe("POST");
    expect(sent[0]?.init.headers).toEqual({ authorization: "Bearer cf_test_token", "content-type": "application/json" });
    expect(JSON.parse(String(sent[0]?.init.body))).toEqual({
      from: "Sylo <sign-in@mail.example.com>",
      to: "person@example.com",
      subject: message.subject,
      text: message.text,
      html: message.html,
      attachments: [{ content: expect.any(String), filename: "sylo.png", type: "image/png", disposition: "inline", content_id: "sylo-mark" }],
    });
    expect(logged).toEqual([{ event: "email.sent", fields: { status: 200, code: undefined, outcome: "sent", ms: expect.any(Number) } }]);
  });

  it("sends once more without the inline mark when the API refuses the request, never after a bounce, and logs that it did", async () => {
    const refusedOnce = sender(failed(400, 10001), ok({ delivered: ["person@example.com"] }));
    expect(await refusedOnce.send.send(message)).toBe("sent");
    expect(refusedOnce.sent).toHaveLength(2);
    expect(JSON.parse(String(refusedOnce.sent[0]?.init.body)).attachments).toHaveLength(1);
    expect(JSON.parse(String(refusedOnce.sent[1]?.init.body))).not.toHaveProperty("attachments");
    expect(refusedOnce.logged.map((line) => line.fields.bare)).toEqual([undefined, true]);
    const bounced = sender(ok({ permanent_bounces: ["person@example.com"] }));
    expect(await bounced.send.send(message)).toBe("refused");
    expect(bounced.sent).toHaveLength(1);
  });

  it("passes a stoppable email's List-Unsubscribe headers on, and refuses a subject or header that isn't one line", async () => {
    const { send, sent } = sender(ok({ delivered: ["person@example.com"] }));
    const headers = { "List-Unsubscribe": "<https://api.example.com/mail/stop?k=abc>", "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } as const;
    expect(await send.send({ ...message, headers })).toBe("sent");
    expect(JSON.parse(String(sent[0]?.init.body)).headers).toEqual(headers);
    await expect(send.send({ ...message, subject: "Hi\r\nBcc: someone@example.com" })).rejects.toThrow(RangeError);
    await expect(send.send({ ...message, headers: { ...headers, "List-Unsubscribe": "<https://x.example>\nBcc: a@b.example" } })).rejects.toThrow(RangeError);
    expect(sent).toHaveLength(1);
  });

  it("counts a queued message as sent, and a permanent bounce as refused", async () => {
    expect(await sender(ok({ queued: ["person@example.com"] })).send.send(message)).toBe("sent");
    expect(await sender(ok({ permanent_bounces: ["person@example.com"] })).send.send(message)).toBe("refused");
  });

  it("sends one message to several addresses as the list the API takes, sent unless every one bounced, and logs how many did, never which", async () => {
    const team = { ...message, to: ["ana@example.com", "ben@example.com"] };
    const some = sender(ok({ delivered: ["ana@example.com"], permanent_bounces: ["ben@example.com"] }));
    expect(await some.send.send(team)).toBe("sent");
    expect(some.sent).toHaveLength(1);
    expect(JSON.parse(String(some.sent[0]?.init.body)).to).toEqual(["ana@example.com", "ben@example.com"]);
    expect(some.logged).toEqual([{ event: "email.sent", fields: { status: 200, code: undefined, outcome: "sent", bounced: 1, ms: expect.any(Number) } }]);
    const every = sender(ok({ permanent_bounces: ["ana@example.com", "ben@example.com"] }));
    expect(await every.send.send(team)).toBe("refused");
    expect(every.logged[0]?.fields).toMatchObject({ outcome: "refused", bounced: 2 });
    expect(await sender(ok({ queued: ["ana@example.com", "ben@example.com"] })).send.send(team)).toBe("sent");
    const logs = JSON.stringify([...some.logged, ...every.logged]);
    expect(logs).not.toContain("ana@example.com");
    expect(logs).not.toContain("ben@example.com");
  });

  it.for([
    [400, 10001],
    [400, 10200],
    [400, 10201],
    [400, 10202],
    [401, 10101],
    [401, 10103],
    [403, 10102],
    [403, 10105],
    [403, 10203],
    [404, 10000],
    [500, 10003],
  ] as const)("refuses for good on %i %i, trying once (a 400 with the mark tries once more without it: below)", async ([status, code]) => {
    const refused = sender(failed(status, code));
    const { attachments: _mark, ...plain } = message;
    expect(await refused.send.send(plain)).toBe("refused");
    expect(refused.sent).toHaveLength(1);
    if (status !== 400) {
      const marked = sender(failed(status, code));
      expect(await marked.send.send(message)).toBe("refused");
      expect(marked.sent).toHaveLength(1);
    }
  });

  it.for([
    [429, 10004],
    [500, 10002],
    [503, 10100],
  ] as const)("calls %i %i unknown, and tries once more", async ([status, code]) => {
    const unsettled = sender(failed(status, code));
    expect(await unsettled.send.send(message)).toBe("unknown");
    expect(unsettled.sent).toHaveLength(2);
  });

  it("calls a timeout, a dropped connection and a 5xx with no answer it can read unknown, and logs no address or code", async () => {
    const away = sender(async () => {
      throw new TypeError("fetch failed: person@example.com");
    });
    expect(await away.send.send(message)).toBe("unknown");
    const blank = sender(async () => new Response("<html>bad gateway</html>", { status: 502 }));
    expect(await blank.send.send(message)).toBe("unknown");
    const unreadable4xx = sender(async () => new Response("nope", { status: 400 }));
    expect(await unreadable4xx.send.send(message)).toBe("refused");
    const logs = JSON.stringify([...away.logged, ...blank.logged, ...sender(failed(400, 10202)).logged]);
    expect(logs).not.toContain("person@example.com");
    expect(logs).not.toContain("123456");
  });

  it("tries once more after an unknown end, and takes what the second try says", async () => {
    const timeout = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    expect(await sender(timeout, ok({ delivered: ["person@example.com"] })).send.send(message)).toBe("sent");
    expect(await sender(timeout, failed(400, 10202)).send.send(message)).toBe("refused");
    const lost = sender(timeout, timeout);
    expect(await lost.send.send(message)).toBe("unknown");
    expect(lost.sent).toHaveLength(2);
  });

  it("never tries a message marked `once` again after an unknown end, and tells the API nothing of the mark", async () => {
    const once = { ...message, once: true } as const;
    const timeout = async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    };
    for (const second of [ok({ delivered: ["person@example.com"] }), failed(400, 10202)]) {
      const lost = sender(timeout, second);
      expect(await lost.send.send(once)).toBe("unknown");
      expect(lost.sent).toHaveLength(1);
    }
    const limited = sender(failed(429, 10004), ok({ delivered: ["person@example.com"] }));
    expect([await limited.send.send(once), limited.sent.length]).toEqual(["unknown", 1]);
    // A request the API refused outright sent nothing, so it still goes without the mark, once.
    const bare = sender(failed(400, 10001), timeout, ok({ delivered: ["person@example.com"] }));
    expect([await bare.send.send(once), bare.sent.length]).toEqual(["unknown", 2]);
    expect(Object.keys(JSON.parse(String(bare.sent[0]?.init.body)))).not.toContain("once");
  });
});
