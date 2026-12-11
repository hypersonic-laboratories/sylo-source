// biome-ignore-all lint/security/noSecrets: made-up link tokens, to check they are read whole.
// The one address of a message's `From` header, which the emailed code's look takes a site's mail by (connectors spec, rule 34), and where the look
// reads: every connection serving mail, the inbox and spam, never the trash (rule 35).
import { FakeGmail, type FakeMessage } from "@sylo/cli/fake-gmail";
import { FakeGraph } from "@sylo/cli/fake-graph";
import { fakeConnectors } from "@sylo/cli/testing";
import { describe, expect, it } from "vitest";
import { addressMatches, type LookedMessage, MailElsewhere, mailCode, mailLinksCounted } from "../mail-code.ts";
import { inboxMessages, newMailCount, senderOf } from "./inbox.ts";

describe("the sender of a message", () => {
  it("is the one address of the header, bare or after a display name", () => {
    expect(senderOf("no-reply@example.com")).toBe("no-reply@example.com");
    expect(senderOf("  Example <no-reply@accounts.example.com> ")).toBe("no-reply@accounts.example.com");
    expect(senderOf('"Example, Inc." <no-reply@example.com>')).toBe("no-reply@example.com");
    expect(senderOf("no-reply@example.com <no-reply@example.com>")).toBe("no-reply@example.com");
  });

  it("is none for no address, several, or a header it can't read as one", () => {
    for (const header of [
      "",
      "Example",
      "a@example.com, b@example.com",
      "A <a@example.com>, B <b@example.com>",
      "Example <>",
      "<a@example.com> <b@example.com>",
    ]) {
      expect(senderOf(header), header).toBeUndefined();
    }
  });
});

const SIGNED = "mx.google.com; dkim=pass header.d=example.com; dmarc=pass header.from=example.com";
const mailFrom = (id: string, labels: readonly string[] | undefined, date: number, text = "Your verification code is 482913."): FakeMessage => ({
  id,
  threadId: id,
  from: "Example <no-reply@example.com>",
  to: "me@example.com",
  subject: "Your Example code",
  date,
  text,
  authenticationResults: SIGNED,
  ...(labels === undefined ? {} : { labels }),
});

describe("where the emailed code's look reads", () => {
  const at = Date.UTC(2026, 10, 3, 12, 0);
  const A = { id: "c1", label: "a@example.org", level: "read", subject: "a@example.org" } as const;
  const B = { id: "c2", label: "b@example.org", level: "read", subject: "b@example.org" } as const;
  const asking = (gmail: FakeGmail, accounts = [A, B]) => fakeConnectors(accounts, gmail.answer);
  const never = (): AbortSignal => new AbortController().signal;

  it("reads only the inbox of the address the page said the code went to, masked or not (rule 739)", async () => {
    for (const shown of ["b@example.org", "B@Example.org", "b***@example.org", "b•••@e••••••.org"]) {
      const gmail = new FakeGmail();
      gmail.add(A.subject, mailFrom("a1", undefined, at + 1_000, "Your verification code is 111111."));
      gmail.add(B.subject, mailFrom("b1", undefined, at + 1_000));
      const connectors = asking(gmail);
      const found = await inboxMessages(connectors, at, new Set(), never(), shown);
      expect(
        found.map((message) => message.text),
        shown,
      ).toEqual(["Your verification code is 482913."]);
      expect(
        connectors.asked.map((each) => each.connection),
        shown,
      ).toEqual(["c2"]);
    }
  });

  it("reads nothing and says so when the address the code went to is none of the connections'", async () => {
    const gmail = new FakeGmail();
    gmail.add(A.subject, mailFrom("a1", undefined, at + 1_000));
    const connectors = asking(gmail);
    await expect(inboxMessages(connectors, at, new Set(), never(), "me@elsewhere.example")).rejects.toBeInstanceOf(MailElsewhere);
    expect(connectors.asked).toEqual([]);
  });

  it("asks every connection serving mail, so two mailboxes don't end the look in several_accounts, and finds the mail in the second", async () => {
    const gmail = new FakeGmail();
    gmail.add(B.subject, mailFrom("b1", undefined, at + 1_000));
    const connectors = asking(gmail);
    const found = await inboxMessages(connectors, at, new Set(), never());
    expect(found.map((message) => message.text)).toEqual(["Your verification code is 482913."]);
    expect(connectors.asked.map((each) => each.connection)).toEqual(["c1", "c2"]);
  });

  it("reads the inbox and spam, marks what came from spam with the provider's header, and never reads the trash", async () => {
    const gmail = new FakeGmail();
    gmail.add(A.subject, mailFrom("a1", ["INBOX"], at + 1_000), mailFrom("a2", ["SPAM"], at + 2_000), mailFrom("a3", ["TRASH"], at + 3_000));
    const found = await inboxMessages(asking(gmail, [A]), at, new Set(), never());
    // newest first, as Gmail lists
    expect(found.map((message) => message.spam)).toEqual([true, false]);
    expect(found.every((message) => message.authentication === SIGNED)).toBe(true);
    expect(found).toHaveLength(2);
  });

  it("reads each message once across asks, and skips a connection that can't be read as long as another can", async () => {
    const gmail = new FakeGmail();
    gmail.add(A.subject, mailFrom("a1", undefined, at + 1_000));
    gmail.add(B.subject, mailFrom("b1", undefined, at + 2_000));
    const read = new Set<string>();
    const connectors = asking(gmail);
    expect(await inboxMessages(connectors, at, read, never())).toHaveLength(2);
    expect(await inboxMessages(connectors, at, read, never())).toHaveLength(0);
    // The first connection's token is refused (the fake knows no mailbox for its subject's scopes): the second is still read.
    const broken = fakeConnectors([A, B], async (request) => (request.subject === A.subject ? { status: 500, json: {} } : gmail.answer(request)));
    expect((await inboxMessages(broken, at, new Set(), never())).map((message) => message.received)).toEqual([at + 2_000]);
  });

  it("throws only when no connection could be read, and when none serves mail", async () => {
    const down = fakeConnectors([A, B], async () => ({ status: 500, json: {} }));
    await expect(inboxMessages(down, at, new Set(), never())).rejects.toThrow();
    await expect(inboxMessages(fakeConnectors([], new FakeGmail().answer), at, new Set(), never())).rejects.toThrow();
  });
});

describe("an Outlook mailbox, read by the same look", () => {
  const at = Date.UTC(2026, 10, 3, 12, 0);
  const G = { id: "c1", label: "a@example.org", level: "read", subject: "a@example.org" } as const;
  const O = { id: "c2", label: "o@example.org", level: "read", subject: "o@example.org", provider: "outlook" } as const;
  const owner = { subject: O.subject, address: O.label };
  // Exchange's own header names no server and starts at its first result.
  const Exchange =
    "spf=pass (sender IP is 192.0.2.1) smtp.mailfrom=example.com; dkim=pass (signature was verified) header.d=example.com;dmarc=pass action=none header.from=example.com;compauth=pass reason=100";
  const Failing =
    "spf=fail (sender IP is 192.0.2.9) smtp.mailfrom=example.com; dkim=none (message not signed) header.d=none;dmarc=fail action=none header.from=example.com";
  const outlookMail = (id: string, date: number, text: string, authenticationResults: string | readonly string[] = Exchange): FakeMessage => ({
    ...mailFrom(id, undefined, date, text),
    authenticationResults,
  });
  const both = (gmail: FakeGmail, graph: FakeGraph) => (request: Parameters<FakeGmail["answer"]>[0]) =>
    request.url.startsWith("https://graph.microsoft.com/") ? graph.answer(request) : gmail.answer(request);
  const never = (): AbortSignal => new AbortController().signal;
  const codeOf = (messages: readonly LookedMessage[]) => mailCode({ site: ["example.com"], submit: at, messages });

  it("finds the code of a person whose only mailbox is Outlook, in its Inbox", async () => {
    const graph = new FakeGraph();
    graph.addMail(owner, outlookMail("o1", at + 1_000, "Your verification code is 482913."));
    const found = await inboxMessages(fakeConnectors([O], graph.answer), at, new Set(), never());
    expect(found.map((message) => ({ text: message.text, spam: message.spam, provider: message.provider }))).toEqual([
      { text: "Your verification code is 482913.", spam: false, provider: "outlook" },
    ]);
    expect(codeOf(found)).toEqual({ ok: true, code: "482913" });
    expect(graph.requests).toEqual(["GET /mailFolders/{id}/messages", "GET /mailFolders/{id}/messages", "GET /messages/{id}"]);
  });

  it("takes a code from Junk Email when Exchange's own header passes for the site, and not when it fails", async () => {
    const passing = new FakeGraph();
    passing.addJunk(owner, outlookMail("o1", at + 1_000, "Your verification code is 482913."));
    const found = await inboxMessages(fakeConnectors([O], passing.answer), at, new Set(), never());
    expect(found.map((message) => [message.spam, message.authentication])).toEqual([[true, Exchange]]);
    expect(codeOf(found)).toEqual({ ok: true, code: "482913" });

    for (const header of [Failing, `mx.google.com; dmarc=pass header.from=example.com`, [Failing, Exchange]]) {
      const failing = new FakeGraph();
      failing.addJunk(owner, outlookMail("o1", at + 1_000, "Your verification code is 482913.", header));
      expect(codeOf(await inboxMessages(fakeConnectors([O], failing.answer), at, new Set(), never())), String(header)).toEqual({ ok: false, error: "no_mail" });
    }
  });

  it("gives the newest matching code of a person with Gmail and Outlook, from whichever mailbox holds it", async () => {
    for (const [gmailAt, outlookAt, code] of [
      [at + 1_000, at + 2_000, "222222"],
      [at + 3_000, at + 2_000, "111111"],
    ] as const) {
      const gmail = new FakeGmail();
      gmail.add(G.subject, mailFrom("a1", undefined, gmailAt, "Your verification code is 111111."));
      const graph = new FakeGraph();
      graph.addMail(owner, outlookMail("o1", outlookAt, "Your verification code is 222222."));
      const found = await inboxMessages(fakeConnectors([G, O], both(gmail, graph)), at, new Set(), never());
      expect(found.map((message) => message.received)).toEqual([Math.max(gmailAt, outlookAt), Math.min(gmailAt, outlookAt)]);
      expect(codeOf(found)).toEqual({ ok: true, code });
    }
  });

  it("reads one mailbox when the other fails, either way round", async () => {
    const gmail = new FakeGmail();
    gmail.add(G.subject, mailFrom("a1", undefined, at + 1_000, "Your verification code is 111111."));
    const graph = new FakeGraph();
    graph.addMail(owner, outlookMail("o1", at + 2_000, "Your verification code is 222222."));
    const graphDown = fakeConnectors([G, O], async (request) =>
      request.url.startsWith("https://graph.microsoft.com/") ? { status: 500, json: {} } : gmail.answer(request),
    );
    expect(codeOf(await inboxMessages(graphDown, at, new Set(), never()))).toEqual({ ok: true, code: "111111" });
    const gmailDown = fakeConnectors([G, O], async (request) =>
      request.url.startsWith("https://graph.microsoft.com/") ? graph.answer(request) : { status: 500, json: {} },
    );
    expect(codeOf(await inboxMessages(gmailDown, at, new Set(), never()))).toEqual({ ok: true, code: "222222" });
  });

  it("reads only the Outlook mailbox of the address the page said the code went to", async () => {
    const gmail = new FakeGmail();
    gmail.add(G.subject, mailFrom("a1", undefined, at + 1_000, "Your verification code is 111111."));
    const graph = new FakeGraph();
    graph.addMail(owner, outlookMail("o1", at + 2_000, "Your verification code is 222222."));
    const connectors = fakeConnectors([G, O], both(gmail, graph));
    expect(codeOf(await inboxMessages(connectors, at, new Set(), never(), "o***@example.org"))).toEqual({ ok: true, code: "222222" });
    expect(connectors.asked.map((each) => each.connection)).toEqual(["c2"]);
  });

  it("wide: carries the anchors of the HTML body beside the text made from it", async () => {
    const Button = "https://www.example.com/auth/magic/Zx81QkLm20abCdEf";
    const graph = new FakeGraph();
    graph.addMail(owner, { ...outlookMail("o1", at + 1_000, "Sign in to Example."), html: `<p>Sign in to Example.</p><a href="${Button}">Sign in</a>` });
    const [wide] = await inboxMessages(fakeConnectors([O], graph.answer), at, new Set(), never(), undefined, true);
    expect(wide?.anchors).toEqual([{ label: "Sign in", target: Button }]);
    expect(wide?.text).toContain("Sign in to Example.");
    const [narrow] = await inboxMessages(fakeConnectors([O], graph.answer), at, new Set(), never());
    expect(narrow !== undefined && "anchors" in narrow).toBe(false);
  });

  it("counts what came into the Inbox of every mailbox, Junk Email left out", async () => {
    const gmail = new FakeGmail();
    gmail.add(G.subject, mailFrom("a1", undefined, at + 1_000));
    const graph = new FakeGraph();
    graph.addMail(owner, outlookMail("o1", at + 1_000, "Hello"), outlookMail("o0", at - 60_000, "Older"));
    graph.addJunk(owner, outlookMail("o2", at + 1_000, "Junk"));
    expect(await newMailCount(fakeConnectors([G, O], both(gmail, graph)), at, never())).toBe(2);
  });
});

describe("the wide look's read", () => {
  const at = Date.UTC(2026, 10, 3, 12, 0);
  const A = { id: "c1", label: "a@example.org", level: "read", subject: "a@example.org" } as const;
  const B = { id: "c2", label: "b@example.org", level: "read", subject: "b@example.org" } as const;
  const never = (): AbortSignal => new AbortController().signal;

  it("finds a code that is only in the second connection's spam", async () => {
    const gmail = new FakeGmail();
    gmail.add(A.subject, mailFrom("a1", ["INBOX"], at + 1_000, "Your weekly digest is here."));
    gmail.add(B.subject, mailFrom("b1", ["SPAM"], at + 2_000));
    const found = await inboxMessages(fakeConnectors([A, B], gmail.answer), at, new Set(), never(), undefined, true);
    expect(found.filter((message) => message.spam === true).map((message) => message.text)).toEqual(["Your verification code is 482913."]);
  });

  it("reads a message again on the next ask when its read failed, and keeps the messages read before it", async () => {
    const gmail = new FakeGmail();
    gmail.add(A.subject, mailFrom("a1", undefined, at + 1_000, "Your verification code is 111111."), mailFrom("a2", undefined, at + 2_000));
    const state: { failing: boolean } = { failing: true };
    const connectors = fakeConnectors([A], async (request) =>
      state.failing && request.url.includes("/messages/a1") ? { status: 500, json: {} } : gmail.answer(request),
    );
    const read = new Set<string>();
    const first = await inboxMessages(connectors, at, read, never(), undefined, true);
    expect(first.map((message) => message.text)).toEqual(["Your verification code is 482913."]);
    state.failing = false;
    const second = await inboxMessages(connectors, at, read, never(), undefined, true);
    expect(second.map((message) => message.text)).toEqual(["Your verification code is 111111."]);
    // the look as it was loses it for good: the failed read is marked read, and the ask throws
    const lost = new Set<string>();
    state.failing = true;
    await expect(inboxMessages(connectors, at, lost, never())).rejects.toThrow();
    state.failing = false;
    expect((await inboxMessages(connectors, at, lost, never())).map((message) => message.text)).toEqual([]);
  });

  it("throws when every message of every connection failed, as for any look", async () => {
    const gmail = new FakeGmail();
    gmail.add(A.subject, mailFrom("a1", undefined, at + 1_000));
    const down = fakeConnectors([A], async (request) => (request.url.includes("/messages/a1") ? { status: 500, json: {} } : gmail.answer(request)));
    await expect(inboxMessages(down, at, new Set(), never(), undefined, true)).rejects.toThrow();
  });
});

describe("the address a page says a code went to", () => {
  it("is a connection's address exactly, case aside, or with each masked run standing for one or more characters", () => {
    expect(addressMatches("me@jackk.example", "ME@jackk.example")).toBe(true);
    expect(addressMatches("m***@jackk.example", "me@jackk.example")).toBe(true);
    expect(addressMatches("m•••@j••••.example", "me@jackk.example")).toBe(true);
    expect(addressMatches("m…@jackk.example", "mary@jackk.example")).toBe(true);
  });

  it("is no other address: another account, another domain, a mask that covers nothing, or text that is no address", () => {
    expect(addressMatches("me@jackk.example", "jack@gmail.example")).toBe(false);
    expect(addressMatches("m***@jackk.example", "me@jackk.example.evil")).toBe(false);
    expect(addressMatches("m.*@jackk.example", "mx@jackk.example")).toBe(false);
    expect(addressMatches("your email", "me@jackk.example")).toBe(false);
    expect(addressMatches("me@jackk.example", "Work account")).toBe(false);
  });
});

describe("lab: the anchors only the HTML part holds", () => {
  const at = Date.UTC(2026, 10, 3, 12, 0);
  const A = { id: "c1", label: "a@example.org", level: "read", subject: "a@example.org" } as const;
  const never = (): AbortSignal => new AbortController().signal;
  const Button = "https://www.example.com/auth/magic/Zx81QkLm20abCdEf";
  const sample = (): FakeGmail => {
    const gmail = new FakeGmail();
    gmail.add(A.subject, {
      ...mailFrom("a1", undefined, at + 1_000, "Sign in to Example. This link works once."),
      html: `<p>Sign in to Example</p><a href="${Button}">Sign in to <b>Example</b></a><a href="https://www.example.com/privacy">Privacy</a><a href="http://www.example.com/plain">Plain</a>`,
    });
    return gmail;
  };

  it("G3f: are carried beside the text of the message as the scanner gave them, never in it, and the message is no other than it was", async () => {
    const [message] = await inboxMessages(fakeConnectors([A], sample().answer), at, new Set(), never(), undefined, true);
    expect(message?.text).toBe("Sign in to Example. This link works once.");
    expect(message?.anchors).toEqual([
      { label: "Sign in to Example", target: Button },
      { label: "Privacy", target: "https://www.example.com/privacy" },
    ]);
    expect(message?.htmlOnly).toBeUndefined();
  });

  it("G3f: carry an anchor whose target the text already holds, raw: whether it adds a line is the look's to decide, after the sender filter", async () => {
    const gmail = new FakeGmail();
    gmail.add(A.subject, { ...mailFrom("a1", undefined, at + 1_000, `Sign in: ${Button}`), html: `<a href="${Button}">Sign in</a>` });
    const [message] = await inboxMessages(fakeConnectors([A], gmail.answer), at, new Set(), never(), undefined, true);
    expect(message?.anchors).toEqual([{ label: "Sign in", target: Button }]);
  });

  it("G3f: default mode is the message as it was on main, field for field, with no `anchors` or `htmlOnly` key", async () => {
    const [message] = await inboxMessages(fakeConnectors([A], sample().answer), at, new Set(), never());
    expect(message).toStrictEqual({
      from: "no-reply@example.com",
      received: at + 1_000,
      id: "c1:a1",
      subject: "Your Example code",
      text: "Sign in to Example. This link works once.",
      spam: false,
      authentication: SIGNED,
      provider: "gmail",
    });
  });

  it("carry no key for a message with no anchor, in the lab too, or that has no HTML part", async () => {
    const gmail = new FakeGmail();
    gmail.add(
      A.subject,
      { ...mailFrom("a1", undefined, at + 1_000, "Your code is 482913."), html: "<p>Your code is 482913.</p>" },
      mailFrom("a2", undefined, at + 2_000),
    );
    const found = await inboxMessages(fakeConnectors([A], gmail.answer), at, new Set(), never(), undefined, true);
    expect(found.map((message) => "anchors" in message || "htmlOnly" in message)).toEqual([false, false]);
  });

  it("G3c: leave the emailed code the code: the text holds one, and an HTML-only anchor with a digit run in its target is not a second", async () => {
    const gmail = new FakeGmail();
    gmail.add(A.subject, {
      ...mailFrom("a1", undefined, at + 1_000, "Your verification code is 482913."),
      html: '<p>Your verification code is 482913.</p><a href="https://www.example.com/t/12345678">Sign in</a>',
    });
    const messages = await inboxMessages(fakeConnectors([A], gmail.answer), at, new Set(), never(), undefined, true);
    expect(messages[0]?.anchors).toEqual([{ label: "Sign in", target: "https://www.example.com/t/12345678" }]);
    const message = { ...messages[0], from: "no-reply@example.com", authentication: SIGNED };
    expect(mailCode({ site: ["example.com"], submit: at, messages: [message as LookedMessage] })).toEqual({ ok: true, code: "482913" });
  });
});

describe("G3e: a stranger's mail is read by no pattern before the look has decided it is the site's", () => {
  const at = Date.UTC(2026, 10, 3, 12, 0);
  const A = { id: "c1", label: "a@example.org", level: "read", subject: "a@example.org" } as const;
  const never = (): AbortSignal => new AbortController().signal;
  const dots = ".".repeat(80_000);
  const hostile = (): FakeGmail => {
    const gmail = new FakeGmail();
    const stranger = (id: string, text: string, html?: string): FakeMessage => ({
      id,
      threadId: id,
      from: "Someone <someone@mail.example.net>",
      to: "me@example.com",
      subject: "Hello",
      date: at + 1_000,
      text,
      ...(html === undefined ? {} : { html }),
    });
    const targets = Array.from({ length: 40 }, (_, each) => `<a href="https://site.example/${each}${"b".repeat(100_000)}">x</a>`).join("");
    gmail.add(
      A.subject,
      stranger("a1", `https://e.com/${dots}a`),
      stranger("a2", `https://e.com/a${",.;:!?')".repeat(10_000)}`),
      stranger("a3", `https://e.com/${"a.".repeat(40_000)}`),
      stranger("a4", "Hello", `<a href="https://site.example/${dots}a">${"a".repeat(1_000_000)}`),
      stranger("a5", "Hello", targets),
    );
    return gmail;
  };

  for (const wide of [false, true]) {
    it(`${wide ? "lab" : "default"}: the look of the inbox, the code look and the link look finish well under a second and take nothing of it`, async () => {
      const gmail = hostile();
      const started = performance.now();
      const messages = await inboxMessages(fakeConnectors([A], gmail.answer), at, new Set(), never(), undefined, wide);
      const code = mailCode({ site: ["example.com"], submit: at, messages });
      const links = mailLinksCounted({ site: ["example.com"], submit: at, messages, ...(wide ? { lab: true } : {}) });
      expect(performance.now() - started).toBeLessThan(1_000);
      expect(messages).toHaveLength(5);
      expect(code).toEqual({ ok: false, error: "no_mail" });
      expect(links.result).toEqual({ ok: false, error: "no_mail" });
    });
  }
});
