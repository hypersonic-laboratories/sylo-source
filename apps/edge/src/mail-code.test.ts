// biome-ignore-all lint/security/noSecrets: made-up link tokens, to check they are taken whole and never guessed at.
// The emailed code's extractor in workerd: every mail_code case of the connectors spec, and what it never takes.
import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, it, test } from "vitest";
import connectors from "../../../docs/specs/connectors/v1.vectors.json?raw";
import { authenticatedFor, type LookedMessage, mailCode, mailCodeReceived, mailLinks, mailLinksCounted } from "./mail-code.ts";

const file = parseVectorFile(connectors, "connectors", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "emailed code (apps/edge)";
const cases = file.cases.filter((vector) => vector.operation === "mail_code");

function looked(value: VectorValue): LookedMessage {
  if (!(value instanceof VectorFields)) {
    throw new Error("a message is an object");
  }
  return { from: value.text("from"), received: value.integer("received"), subject: value.text("subject"), text: value.text("text") };
}

describe(`connectors ${file.version.major}.${file.version.minor}, mail_code`, () => {
  test.for(cases)("$id", (vector) => {
    const { inputs } = vector;
    const site = inputs.array("site").map((each) => (typeof each === "string" ? each : ""));
    const parts = inputs.names().includes("parts") ? inputs.integer("parts") : undefined;
    const result = mailCode({ site, submit: inputs.integer("submit"), parts, messages: inputs.array("messages").map(looked) });
    expect(result).toEqual("error" in vector ? { ok: false, error: vector.error } : { ok: true, code: vector.expected.text("code") });
  });

  test("claims exactly the cases it runs", () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(claimedCases(coverage, RUNNER, file)).toEqual(cases.map((vector) => vector.id));
  });
});

describe("the emailed code", () => {
  const Submit = 1_791_300_000_000;
  const code = (from: string, text = "Your verification code is 482913."): LookedMessage => ({ from, received: Submit + 5_000, subject: "Sign in", text });

  it("takes no sender whose domain isn't a host", () => {
    for (const from of ["no-reply@", "no-reply", "no-reply@example.com.", "no-reply@192.0.2.1", "no-reply@-example.com", "no-reply@exa_mple.com"]) {
      expect(mailCode({ site: ["example.com"], submit: Submit, messages: [code(from)] })).toEqual({ ok: false, error: "no_mail" });
    }
  });

  it("reads the sender's domain in any case, and only after the last @", () => {
    expect(mailCode({ site: ["example.com"], submit: Submit, messages: [code("No-Reply@Mail.EXAMPLE.com")] })).toEqual({ ok: true, code: "482913" });
    expect(mailCode({ site: ["example.com"], submit: Submit, messages: [code('"a@example.com"@example.net')] })).toEqual({ ok: false, error: "no_mail" });
  });

  it("takes a code in groups joined by any space or dash, without them", () => {
    for (const joiner of ["\u2009", "\u202f", "\u2013", "\u2212"]) {
      const message = code("no-reply@example.com", `Your verification code is 482${joiner}913.`);
      expect(mailCode({ site: ["example.com"], submit: Submit, messages: [message] })).toEqual({ ok: true, code: "482913" });
    }
  });

  it("takes a letter run, as written", () => {
    expect(mailCode({ site: ["example.com"], submit: Submit, messages: [code("no-reply@example.com", "Your one-time code: A1B2C3")] })).toEqual({
      ok: true,
      code: "A1B2C3",
    });
  });

  it("is no_mail with no messages at all", () => {
    expect(mailCode({ site: ["example.com"], submit: Submit, messages: [] })).toEqual({ ok: false, error: "no_mail" });
  });

  describe("mail found in spam", () => {
    const ours =
      "mx.google.com; dkim=pass header.i=@mail.example.com header.s=s1; spf=pass smtp.mailfrom=example.com; dmarc=pass (p=NONE) header.from=example.com";
    const spam = (from: string, authentication?: string): LookedMessage => ({ ...code(from), spam: true, authentication });

    it("is taken when the provider's own header shows the site's mail passing", () => {
      expect(mailCode({ site: ["example.com"], submit: Submit, messages: [spam("no-reply@example.com", ours)] })).toEqual({ ok: true, code: "482913" });
      expect(authenticatedFor("mx.google.com; dkim=pass header.d=example.com", ["example.com"])).toBe(true);
      expect(authenticatedFor("mx.google.com; dkim=pass header.d=mail.example.com", ["example.com"])).toBe(true);
      expect(authenticatedFor("mx.google.com; dmarc=pass header.from=example.com", ["example.com"])).toBe(true);
    });

    it("is not taken with no header, a failing one, a pass for another domain, or a header another server wrote", () => {
      const sites = ["example.com"];
      expect(mailCode({ site: sites, submit: Submit, messages: [spam("no-reply@example.com")] })).toEqual({ ok: false, error: "no_mail" });
      for (const header of [
        "mx.google.com; dkim=fail header.d=example.com; dmarc=fail header.from=example.com",
        "mx.google.com; dkim=pass header.d=example.net; spf=pass smtp.mailfrom=example.net",
        "mx.google.com; dkim=pass header.d=notexample.com",
        "mail.attacker.test; dmarc=pass header.from=example.com",
        "dmarc=pass",
        "",
        // a result copied into a comment or a quoted value is no result: a sender's own address is repeated in the spf piece
        'mx.google.com; spf=pass (google.com: domain of "x dmarc=pass header.from=example.com"@attacker.test designates 1.2.3.4) smtp.mailfrom=bounce@attacker.test; dmarc=fail header.from=example.com',
        'mx.google.com; spf=pass smtp.mailfrom="x;dmarc=pass header.from=example.com"@attacker.test; dmarc=fail header.from=example.com',
        "mx.google.com; spf=pass smtp.mailfrom=a@b.test (dmarc=pass header.from=example.com); dmarc=fail header.from=example.com",
        "mx.google.com; dmarc=pass header.from=attacker.test; dkim=pass header.i=@attacker.test",
        // an unclosed comment or quote, or a pass with no domain named
        "mx.google.com; dmarc=pass (header.from=example.com",
        'mx.google.com; spf=pass smtp.mailfrom="example.com; dmarc=pass header.from=example.com',
        "mx.google.com; dmarc=pass",
        "mx.google.com; dkim=pass",
      ]) {
        expect(authenticatedFor(header, sites), header).toBe(false);
        expect(mailCode({ site: sites, submit: Submit, messages: [spam("no-reply@example.com", header)] }), header).toEqual({ ok: false, error: "no_mail" });
      }
    });

    it("reads Exchange's own header for mail from an Outlook mailbox: no server named, the first result opens it", () => {
      const sites = ["example.com"];
      const exchange =
        "spf=pass (sender IP is 192.0.2.1) smtp.mailfrom=example.com; dkim=pass (signature was verified) header.d=example.com;dmarc=pass action=none header.from=example.com;compauth=pass reason=100";
      const outlook = (authentication: string): LookedMessage => ({ ...spam("no-reply@example.com", authentication), provider: "outlook" });
      expect(authenticatedFor(exchange, sites, "outlook")).toBe(true);
      expect(
        authenticatedFor("dkim=pass (signature was verified) header.d=mail.example.com;dmarc=none action=none header.from=example.com", sites, "outlook"),
      ).toBe(true);
      expect(mailCode({ site: sites, submit: Submit, messages: [outlook(exchange)] })).toEqual({ ok: true, code: "482913" });
      for (const header of [
        "spf=fail smtp.mailfrom=example.com; dkim=none (message not signed) header.d=none;dmarc=fail action=none header.from=example.com",
        "spf=pass smtp.mailfrom=example.net; dkim=pass header.d=example.net;dmarc=pass action=none header.from=example.net",
        // a header that names a server is not Exchange's, whoever it names
        "mx.google.com; dmarc=pass header.from=example.com",
        "outlook.example.net; dmarc=pass header.from=example.com",
        "spf=pass (dmarc=pass header.from=example.com) smtp.mailfrom=attacker.test; dmarc=fail action=none header.from=example.com",
        "",
      ]) {
        expect(authenticatedFor(header, sites, "outlook"), header).toBe(false);
        expect(mailCode({ site: sites, submit: Submit, messages: [outlook(header)] }), header).toEqual({ ok: false, error: "no_mail" });
      }
      // Exchange's form vouches for nothing on Gmail's mail, where a line with no server is a sender's, nor for a provider with no form of its own
      expect(authenticatedFor(exchange, sites)).toBe(false);
      expect(mailCode({ site: sites, submit: Submit, messages: [spam("no-reply@example.com", exchange)] })).toEqual({ ok: false, error: "no_mail" });
      expect(authenticatedFor(exchange, sites, "example-mail")).toBe(false);
    });

    it("keeps the sender rule: a spoofed look-alike domain in spam is not taken whatever its header says", () => {
      expect(mailCode({ site: ["example.com"], submit: Submit, messages: [spam("no-reply@example.net", ours)] })).toEqual({ ok: false, error: "no_mail" });
    });

    it("asks nothing more of mail in the inbox", () => {
      expect(mailCode({ site: ["example.com"], submit: Submit, messages: [{ ...code("no-reply@example.com"), spam: false }] })).toEqual({
        ok: true,
        code: "482913",
      });
    });
  });
});

describe("the emailed code, among more than one message from the site", () => {
  const Submit = 1_791_300_000_000;
  const Ours = "mx.google.com; dkim=pass header.i=@example.com; dmarc=pass (p=REJECT) header.from=example.com";
  const Forged = "mx.google.com; spf=pass smtp.mailfrom=attacker.test; dmarc=fail (p=NONE) header.from=example.com";
  const mail = (digits: string, seconds: number, authentication?: string): LookedMessage => ({
    from: "no-reply@example.com",
    received: Submit + seconds * 1_000,
    subject: "Sign in",
    text: `Your verification code is ${digits}.`,
    authentication,
  });
  const taken = (...messages: LookedMessage[]) => mailCode({ site: ["example.com"], submit: Submit, messages });

  it("takes the one the provider vouches for over a later one that only says it is from the site", () => {
    for (const later of [Forged, undefined]) {
      expect(taken(mail("482913", 5, Ours), mail("111111", 20, later))).toEqual({ ok: true, code: "482913" });
      expect(taken(mail("111111", 20, later), mail("482913", 5, Ours))).toEqual({ ok: true, code: "482913" });
    }
  });

  it("takes the newest of those it vouches for, and of the rest when it vouches for none that holds a code", () => {
    expect(taken(mail("482913", 5, Ours), mail("736450", 20, Ours))).toEqual({ ok: true, code: "736450" });
    expect(taken(mail("482913", 5), mail("736450", 20))).toEqual({ ok: true, code: "736450" });
    const welcome: LookedMessage = { ...mail("", 30, Ours), subject: "Welcome", text: "Glad you are here." };
    expect(taken(mail("482913", 5), mail("736450", 20), welcome)).toEqual({ ok: true, code: "736450" });
  });

  it("spends only what came up to the one it took, so the later one is there for a look soon after", () => {
    const look = { site: ["example.com"], submit: Submit, messages: [mail("482913", 5, Ours), mail("736450", 20)] };
    const spent = mailCodeReceived(look, "482913") ?? Number.NaN;
    expect(spent).toBe(Submit + 5_000);
    expect(mailCode({ ...look, messages: look.messages.filter((message) => message.received > spent) })).toEqual({ ok: true, code: "736450" });
  });
});

describe("the messages that could hold the emailed sign-in link", () => {
  const Submit = 1_791_300_000_000;
  const Auth = "mx.google.com; dkim=pass header.i=@example.com header.d=example.com; dmarc=pass (p=REJECT) header.from=example.com";
  const mail = (text: string, more: Partial<LookedMessage> = {}): LookedMessage => ({
    from: "no-reply@example.com",
    received: Submit + 5_000,
    subject: "Your sign in link",
    text,
    authentication: Auth,
    ...more,
  });
  const look = (...messages: LookedMessage[]) => mailLinks({ site: ["example.com"], submit: Submit, messages });
  const Link = "https://www.example.com/auth/magic/Zx81QkLm20abCdEf";
  const linksOf = (result: ReturnType<typeof look>): string[] => (result.ok ? result.messages.flatMap((each) => each.candidates.map((link) => link.link)) : []);

  it("keeps a message with a link that is https and on the site, each link once, as written, with its number and the words beside it", () => {
    const result = look(mail(`Click to sign in: ${Link}.`));
    expect(result).toMatchObject({ ok: true, messages: [{ candidates: [{ n: 1, link: Link, label: "Click to sign in" }] }] });
    expect(linksOf(look(mail(`${Link} or ${Link}`)))).toEqual([Link]);
    const two = look(mail(`Sign in: ${Link}\nNot you? https://www.example.com/report/9`));
    expect(two).toMatchObject({
      ok: true,
      messages: [
        {
          candidates: [
            { n: 1, label: "Sign in" },
            { n: 2, label: "Not you?" },
          ],
        },
      ],
    });
  });

  it("decides nothing among messages: every message that qualifies is given, for the look to take none of when there is more than one", () => {
    const older = mail("Sign in: https://www.example.com/login/older0Token12345", { received: Submit + 2_000 });
    expect(look(older, mail(`Sign in: ${Link}`))).toMatchObject({ ok: true, messages: [{ received: Submit + 2_000 }, { received: Submit + 5_000 }] });
  });

  it("takes no link that resets, recovers, approves, confirms, allows, invites, accepts, deletes, cancels, activates or unsubscribes, in its address or in the words beside it", () => {
    for (const rest of [
      "/password/reset/Zx81QkLm20abCdEf",
      "/auth/recover/Zx81QkLm20abCdEf",
      "/authorize?next=Zx81QkLm20abCdEf",
      "/activate/Zx81QkLm20abCdEf",
      "/unsubscribe/login",
      "/devices/approve/1",
      "/s/confirm/1",
      "/s/allow/1",
      "/team/invite/1",
      "/s/accept/1",
      "/s/delete/1",
      "/s/cancel/1",
    ]) {
      expect(look(mail(`Open https://www.example.com${rest}`)), rest).toEqual({ ok: false, error: "no_code" });
    }
    for (const words of ["Approve this sign-in", "Allow this device", "Join the team, accept the invite", "Delete my account", "Cancel"]) {
      expect(look(mail(`${words}: https://www.example.com/s/1`)), words).toEqual({ ok: false, error: "no_code" });
    }
  });

  it('takes a link beside "confirm" unless the words beside it also name an account change: an email change, a deletion or a payment', () => {
    expect(linksOf(look(mail("Confirm it is you: https://www.example.com/s/1")))).toEqual(["https://www.example.com/s/1"]);
    expect(linksOf(look(mail("Confirm your email to sign in: https://www.example.com/s/1")))).toEqual(["https://www.example.com/s/1"]);
    for (const words of [
      "Confirm your new email change",
      "Confirm your new email address",
      "Confirm deletion of your account",
      "Please confirm the payment",
      "Confirm the charge to your card",
      "Confirm your order",
      // a zero-width space inside the word does not hide it, and a refused word after the 80th character is still read
      "Con\u200Bfirm the pay\u200Bment",
      `Confirm it is you ${"and so on ".repeat(12)}but this is a payment`,
    ]) {
      expect(look(mail(`${words}: https://www.example.com/s/1`)), words).toEqual({ ok: false, error: "no_code" });
    }
    expect(look(mail("Re\u200Bset your password: https://www.example.com/s/1"))).toEqual({ ok: false, error: "no_code" });
    // the link's own address keeps "confirm" as a refused word
    expect(look(mail("Confirm it is you: https://www.example.com/s/confirm/1"))).toEqual({ ok: false, error: "no_code" });
  });

  it("takes no link that carries an OAuth callback's code or state, no link that is not https, and no more than 8 links in a message", () => {
    expect(look(mail("Sign in: https://www.example.com/cb?code=1234"))).toEqual({ ok: false, error: "no_code" });
    expect(look(mail("Sign in: https://www.example.com/cb?next=%2Fhome&state=abc"))).toEqual({ ok: false, error: "no_code" });
    expect(look(mail("Sign in: http://www.example.com/s/login/1"))).toEqual({ ok: false, error: "no_code" });
    const nine = Array.from({ length: 9 }, (_, each) => `Link ${each}: https://www.example.com/s/${each}`).join("\n");
    expect(look(mail(nine))).toEqual({ ok: false, error: "no_code" });
  });

  it("takes no link whose fragment carries a callback's code, state or token either, with or without a path before it", () => {
    for (const fragment of ["#code=1234", "#state=abc", "#access_token=eyJ", "#id_token=eyJ", "#/done?code=1234", "#/done?state=abc&x=1"]) {
      expect(look(mail(`Sign in: https://www.example.com/cb${fragment}`)), fragment).toEqual({ ok: false, error: "no_code" });
    }
    expect(linksOf(look(mail("Sign in: https://www.example.com/cb#welcome")))).toEqual(["https://www.example.com/cb#welcome"]);
  });

  it("takes no link on another host: an email service's tracking host included, even beside the site's own", () => {
    expect(look(mail("Sign in: https://click.mailer-esp.net/auth/magic/Zx81QkLm20abCdEf"))).toEqual({ ok: false, error: "no_code" });
    expect(linksOf(look(mail(`Sign in: ${Link} https://track.mailer-esp.net/auth/magic/Zx81QkLm20abCdEf`)))).toEqual([Link]);
    expect(look(mail("Sign in: https://www.example.com@evil.example.net/auth/magic/Zx81QkLm20abCdEf"))).toEqual({ ok: false, error: "no_code" });
    expect(look(mail("Sign in: https://example.com.evil.net/auth/magic/Zx81QkLm20abCdEf"))).toEqual({ ok: false, error: "no_code" });
  });

  it("takes mail only from the site and only when the provider vouches for it, in spam or not", () => {
    expect(look(mail(`Sign in: ${Link}`, { from: "no-reply@evil.net" }))).toEqual({ ok: false, error: "no_mail" });
    expect(look(mail(`Sign in: ${Link}`, { authentication: undefined }))).toEqual({ ok: false, error: "no_mail" });
    expect(look(mail(`Sign in: ${Link}`, { authentication: "evil.net; dmarc=pass" }))).toEqual({ ok: false, error: "no_mail" });
    expect(linksOf(look(mail(`Sign in: ${Link}`, { spam: true })))).toEqual([Link]);
  });

  it("takes mail only from the submit's window, and none that came by the mail a link was last opened from", () => {
    expect(look(mail(`Sign in: ${Link}`, { received: Submit - 60_000 }))).toEqual({ ok: false, error: "no_mail" });
    expect(look(mail(`Sign in: ${Link}`, { received: Submit + 11 * 60_000 }))).toEqual({ ok: false, error: "no_mail" });
    // a sign-in email cannot have stood in the inbox before the task's own acting call by more than the two clocks apart
    expect(look(mail(`Sign in: ${Link}`, { received: Submit - 10_000 }))).toEqual({ ok: false, error: "no_mail" });
    expect(linksOf(look(mail(`Sign in: ${Link}`, { received: Submit - 4_000 })))).toEqual([Link]);
    const after = Submit + 5_001;
    expect(mailLinks({ site: ["example.com"], submit: Submit, after, messages: [mail(`Sign in: ${Link}`)] })).toEqual({ ok: false, error: "no_mail" });
  });

  it("counts what each check did to the links of the mail from the site, one link at the first check that refused it, and says nothing of the links themselves", () => {
    const count = (...messages: LookedMessage[]) => mailLinksCounted({ site: ["example.com"], submit: Submit, messages }).counts;
    expect(count(mail(`Sign in: ${Link}`))).toEqual({ links: 1, off_site: 0, refused_word: 0, callback: 0, over_cap: 0, html_only: 0 });
    expect(
      count(
        mail(
          [
            `Sign in: ${Link}`,
            "Track: https://click.mailer-esp.net/a/1",
            "Insecure: http://www.example.com/s/2",
            "Reset it: https://www.example.com/password/reset/1",
            "Allow this device: https://www.example.com/s/3",
            "Callback: https://www.example.com/cb?code=1234",
          ].join("\n"),
        ),
      ),
    ).toEqual({ links: 6, off_site: 2, refused_word: 2, callback: 1, over_cap: 0, html_only: 0 });
    const nine = Array.from({ length: 9 }, (_, each) => `Link ${each}: https://www.example.com/s/${each}`).join("\n");
    expect(count(mail(nine))).toEqual({ links: 9, off_site: 0, refused_word: 0, callback: 0, over_cap: 1, html_only: 0 });
    // mail that is not the site's, or not vouched for, is not looked at, so it counts nothing
    expect(count(mail(`Sign in: ${Link}`, { from: "no-reply@evil.net" }))).toEqual({
      links: 0,
      off_site: 0,
      refused_word: 0,
      callback: 0,
      over_cap: 0,
      html_only: 0,
    });
    // the result is the one `mailLinks` gives
    expect(mailLinksCounted({ site: ["example.com"], submit: Submit, messages: [mail(`Sign in: ${Link}`)] }).result).toEqual(look(mail(`Sign in: ${Link}`)));
  });

  it("gives a message to be read with every link a number or removed, and every code and long token hidden: no address, token or code in it", () => {
    const result = look(
      mail(
        `Hi,\nSign in to Example: ${Link}\nOr paste this: Zx81QkLm20abCdEfGh into the page.\nYour code is 482913.\nNot you? https://www.example.com/report/9`,
        {
          subject: `Sign in ${Link}`,
        },
      ),
    );
    const message = result.ok ? result.messages[0] : undefined;
    expect(message?.text).toContain("Sign in to Example: [link 1]");
    expect(message?.text).toContain("[link 2]");
    expect(message?.subject).toBe("Sign in [link 1]");
    const read = `${message?.subject}\n${message?.text}`;
    for (const hidden of ["https", "example.com", "Zx81QkLm20abCdEf", "482913"]) {
      expect(read, hidden).not.toContain(hidden);
    }
  });

  it("hides an address, a short mixed-case token, a long number and a link with no scheme from the message a model reads", () => {
    const result = look(
      mail(
        [
          `Sign in to Example: ${Link}`,
          "Questions? Write to help.desk@example.com or ana.k+news@mail.example.org.",
          "Your reference is Qq77Ww88 and your account is 12345678901234.",
          "Or go to www.example.com/login?t=Kp5Jh7 or example.com/s/42 instead.",
        ].join("\n"),
        { subject: "Welcome ana.k@mail.example.org" },
      ),
    );
    const message = result.ok ? result.messages[0] : undefined;
    const read = `${message?.subject}\n${message?.text}`;
    for (const hidden of ["help.desk", "ana.k", "@", "Qq77Ww88", "12345678901234", "www.example.com", "Kp5Jh7", "example.com/s/42"]) {
      expect(read, hidden).not.toContain(hidden);
    }
    expect(read).toContain("Sign in to Example: [link 1]");
    expect(read).toContain("Your reference is [hidden]");
  });

  it("hides a token of letters alone, a long run of any kind, a mixed-case run, and a host followed by a query or a fragment", () => {
    const tokens = ["kqpzrtxwvbnmalsd", "AbCdEfGhIjKl", "example.com?t=aBcDeFgHiJkLmNoP", "example.org#sessionpart"];
    const result = look(mail([`Sign in to Example: ${Link}`, ...tokens.map((token) => `Note ${token} end`)].join("\n")));
    const message = result.ok ? result.messages[0] : undefined;
    const read = `${message?.subject}\n${message?.text}`;
    for (const hidden of tokens.flatMap((token) => [token, token.split(/[?#=]/).at(-1) ?? token])) {
      expect(read, hidden).not.toContain(hidden);
    }
    // ordinary words stay
    const words = look(mail(`Sign in to Example: ${Link}\nWelcome back, this is the usual notification of your account.`));
    expect(words.ok ? words.messages[0]?.text : "").toContain("Welcome back, this is the usual notification of your account.");
  });

  it("names a message by the provider's id when it has one, and by its time, sender and subject when it has not", () => {
    const keys = (...messages: LookedMessage[]): string[] => {
      const result = look(...messages);
      return result.ok ? result.messages.map((each) => each.key) : [];
    };
    const first = mail(`Sign in: ${Link}`);
    expect(keys({ ...first, id: ":m1" }, { ...first, id: ":m2" })).toEqual([":m1", ":m2"]);
    expect(keys(first)).toEqual([`${first.received}:${first.from}:${first.subject}`]);
  });
});

describe("a sign-in mail whose button target only the HTML part holds, and the footers around it", () => {
  const Submit = 1_791_300_000_000;
  const Auth = "mx.google.com; dkim=pass header.i=@example.com header.d=example.com; dmarc=pass (p=REJECT) header.from=example.com";
  const Button = "https://www.example.com/auth/magic/Zx81QkLm20abCdEf";
  // The message as the connector gives it: the plain text version has the words, the button's target is in the HTML part.
  const substack = (
    anchors: readonly { label: string; target: string }[],
    text = "Sign in to Example\n\nThis link works once and expires in 10 minutes.",
  ): LookedMessage => {
    return { from: "no-reply@example.com", received: Submit + 5_000, subject: "Sign in to Example", text, anchors, authentication: Auth };
  };
  // The look reads the anchors, lets "confirm" pass and leaves footers out of the count.
  const counted = (message: LookedMessage) => mailLinksCounted({ site: ["example.com"], submit: Submit, messages: [message] });
  const candidatesOf = (message: LookedMessage) => {
    const { result } = counted(message);
    return result.ok ? result.messages.flatMap((each) => each.candidates) : [];
  };

  it("G3a: yields one candidate, and counts one link that was in the HTML part only", () => {
    const message = substack([{ label: "Sign in to Example", target: Button }]);
    expect(candidatesOf(message)).toMatchObject([{ n: 1, link: Button, label: "Sign in to Example" }]);
    expect(counted(message).counts).toEqual({ links: 1, off_site: 0, refused_word: 0, callback: 0, over_cap: 0, html_only: 1 });
    // the same mail with no anchor read from its HTML part has no link: what the record named `mail_none` with `links=0`
    const bare = substack([]);
    expect(counted(bare)).toEqual({
      result: { ok: false, error: "no_code" },
      counts: { links: 0, off_site: 0, refused_word: 0, callback: 0, over_cap: 0, html_only: 0 },
    });
  });

  it("G3c: the emailed code is still the code with an HTML-only anchor holding a digit run, and the anchors never enter the text the code look reads", () => {
    const text = "Your verification code is 482913.";
    const message = substack([{ label: "Sign in", target: "https://www.example.com/t/12345678" }], text);
    expect(message.text).toBe(text);
    expect(message.anchors).toEqual([{ label: "Sign in", target: "https://www.example.com/t/12345678" }]);
    expect(mailCode({ site: ["example.com"], submit: Submit, messages: [message] })).toEqual({ ok: true, code: "482913" });
    // a mail whose text holds no code never has one made of an anchor's digits
    const bare = substack([{ label: "Sign in", target: "https://www.example.com/t/12345678" }], "Open the app to continue.");
    expect(mailCode({ site: ["example.com"], submit: Submit, messages: [bare] })).toEqual({ ok: false, error: "no_code" });
    // the look for a link still has the anchor
    expect(candidatesOf(message)).toMatchObject([{ link: "https://www.example.com/t/12345678" }]);
  });

  it("is refused for a refused word past the 80th character of an anchor's words, and one split by a zero-width space", () => {
    const long = `Sign in ${"to your account today ".repeat(5)}and reset password`;
    expect(candidatesOf(substack([{ label: long, target: "https://www.example.com/s/1" }]))).toEqual([]);
    expect(candidatesOf(substack([{ label: "Re\u200Bset password", target: "https://www.example.com/s/1" }]))).toEqual([]);
    expect(candidatesOf(substack([{ label: "Confirm your new email address", target: "https://www.example.com/s/1" }]))).toEqual([]);
  });

  it("G-dedupe: an anchor equal to a link of the text adds no line and gives one candidate with the text's words; an anchor of which a longer text link is only the start is another link", () => {
    const text = "Sign in to Example\nGo: https://www.example.com/s/1";
    const same = substack([{ label: "Anything else", target: "https://www.example.com/s/1" }], text);
    expect(candidatesOf(same)).toMatchObject([{ link: "https://www.example.com/s/1", label: "Go" }]);
    expect(counted(same).counts.html_only).toBe(0);
    const longer = substack([{ label: "Sign in", target: "https://www.example.com/s/1" }], "Sign in to Example\nGo: https://www.example.com/s/12");
    expect(candidatesOf(longer).map((each) => each.link)).toEqual(["https://www.example.com/s/12", "https://www.example.com/s/1"]);
    expect(counted(longer).counts).toMatchObject({ links: 2, html_only: 1 });
  });

  it("G-label: the words beside an anchor are its own, not those of a text link it is the start of, and a refused word is read in them", () => {
    const text = "Sign in to Example\nGo: https://www.example.com/s/ABC1234";
    const message = substack([{ label: "Reset your password", target: "https://www.example.com/s/ABC123" }], text);
    expect(counted(message).counts).toMatchObject({ refused_word: 1 });
    expect(candidatesOf(message).map((each) => each.link)).toEqual(["https://www.example.com/s/ABC1234"]);
    // a word glued to an address is still read, and the address is not
    expect(candidatesOf(substack([{ label: "Reset:https://evil.example.net/x", target: "https://www.example.com/s/1" }]))).toEqual([]);
    expect(candidatesOf(substack([{ label: "Sign in:www.evil.example.net", target: "https://www.example.com/s/1" }]))).toMatchObject([{ label: "Sign in" }]);
    for (const words of ["Confirm account closure", "Confirm deactivation", "Confirm disconnect Google", "Confirm revoke access"]) {
      expect(candidatesOf(substack([{ label: words, target: "https://www.example.com/s/1" }])), words).toEqual([]);
    }
    expect(candidatesOf(substack([{ label: "Confirm it is you", target: "https://www.example.com/s/1" }]))).toHaveLength(1);
    expect(counted(substack([], "Confirm account closure: https://www.example.com/s/1")).counts).toMatchObject({ refused_word: 1 });
  });

  it("G3a: yields one candidate for 9 footer links and one sign-in link, where 9 other links still drop the message, and keeps what it counts", () => {
    const footers = Array.from({ length: 9 }, (_, each) => ({
      label: each % 2 === 0 ? "Privacy policy" : "Download on the App Store",
      target: `https://www.example.com/f/${each}`,
    }));
    const message = substack([{ label: "Sign in to Example", target: Button }, ...footers]);
    expect(candidatesOf(message)).toMatchObject([{ n: 1, link: Button }]);
    expect(counted(message).counts).toEqual({ links: 10, off_site: 0, refused_word: 0, callback: 0, over_cap: 0, html_only: 1 });
    const others = Array.from({ length: 9 }, (_, each) => ({ label: `Story ${each}`, target: `https://www.example.com/p/${each}` }));
    expect(candidatesOf(substack([{ label: "Sign in to Example", target: Button }, ...others]))).toEqual([]);
    expect(counted(substack([{ label: "Sign in to Example", target: Button }, ...others])).counts).toMatchObject({ links: 10, over_cap: 1 });
    // a message of 8 links or fewer is as before, footers included
    expect(candidatesOf(substack([{ label: "Sign in to Example", target: Button }, footers[0] as (typeof footers)[number]]))).toHaveLength(2);
  });

  it("G3b: is still refused for an anchor off the site, with a callback member, or with a refused phrase beside it, and the judge reads no address or token", () => {
    expect(candidatesOf(substack([{ label: "Sign in", target: "https://click.mailer-esp.net/auth/magic/Zx81QkLm20abCdEf" }]))).toEqual([]);
    expect(candidatesOf(substack([{ label: "Sign in", target: "https://www.example.com@evil.example.net/s/1" }]))).toEqual([]);
    expect(candidatesOf(substack([{ label: "Sign in", target: "https://www.example.com/cb?code=1234&next=%2F" }]))).toEqual([]);
    expect(candidatesOf(substack([{ label: "Sign in", target: "https://www.example.com/cb#access_token=eyJ" }]))).toEqual([]);
    expect(candidatesOf(substack([{ label: "Reset password", target: "https://www.example.com/s/1" }]))).toEqual([]);
    expect(candidatesOf(substack([{ label: "Confirm email change", target: "https://www.example.com/s/1" }]))).toEqual([]);
    expect(counted(substack([{ label: "Reset password", target: "https://www.example.com/s/1" }])).counts).toMatchObject({ refused_word: 1 });
    const { result } = counted(
      substack([
        { label: "Sign in to Example", target: Button },
        { label: "https://evil.example.net/x me@example.org", target: "https://www.example.com/s/2" },
      ]),
    );
    expect(result.ok).toBe(true);
    // what the judge is given of a message: its redacted subject and text, and the numbered words beside each link, never the link
    const judged = JSON.stringify(
      result.ok
        ? result.messages.map((each) => ({ subject: each.subject, text: each.text, links: each.candidates.map((link) => ({ n: link.n, label: link.label })) }))
        : [],
    );
    expect(judged).not.toContain("Zx81QkLm20abCdEf");
    expect(judged).not.toContain("evil.example.net");
    expect(judged).not.toContain("me@example.org");
    expect(result.ok ? result.messages[0]?.text : "").toContain("[link 1]");
  });
});

describe("a link on a shared host", () => {
  const Submit = 1_791_300_000_000;
  const Auth = "mx.google.com; dkim=pass header.i=@substack.com header.d=substack.com; dmarc=pass (p=REJECT) header.from=substack.com";
  const Apex = "https://substack.com/account/login/Zx81QkLm20abCdEf";
  const Tenant = "https://someone.substack.com/account/login/Zx81QkLm20abCdEf";
  const Www = "https://www.substack.com/account/login/Zx81QkLm20abCdEf";
  const mail = (...links: string[]): LookedMessage => ({
    from: "no-reply@substack.com",
    received: Submit + 5_000,
    subject: "Sign in to Substack",
    text: links.map((link) => `Sign in: ${link}`).join("\n"),
    authentication: Auth,
  });
  const count = (message: LookedMessage) => mailLinksCounted({ site: ["substack.com"], submit: Submit, messages: [message] }).counts;

  it("takes the shared host's own address and its www, and counts a tenant's host off site", () => {
    expect(count(mail(Apex))).toMatchObject({ links: 1, off_site: 0 });
    expect(count(mail(Www))).toMatchObject({ links: 1, off_site: 0 });
    expect(count(mail(Tenant))).toMatchObject({ links: 1, off_site: 1 });
    expect(count(mail(Tenant, Apex))).toMatchObject({ links: 2, off_site: 1 });
  });

  it("reads every other site as it did: its subdomains are on it", () => {
    const other = mailLinksCounted({
      site: ["example.com"],
      submit: Submit,
      messages: [
        {
          ...mail("https://login.example.com/a/Zx81QkLm20abCdEf"),
          from: "no-reply@example.com",
          authentication: "mx.google.com; dmarc=pass header.from=example.com",
        },
      ],
    });
    expect(other.counts).toMatchObject({ links: 1, off_site: 0 });
  });
});
