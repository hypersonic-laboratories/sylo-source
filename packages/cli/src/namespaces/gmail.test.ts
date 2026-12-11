// How a Gmail message's MIME parts become the text `sylo mail read` shows (RFC 2046): every text part of a mixed message in order, one version of
// an alternative. The requests themselves are tested through the fake Gmail in mail.test.ts.
import { describe, expect, test } from "vitest";
import { gmailEmptyHint, gmailQuery, messageText, type Part, receivedChecked, senderChecked } from "./gmail.ts";
import { base64url } from "./mime.ts";

function text(type: string, words: string): Part {
  return {
    mimeType: type,
    filename: "",
    headers: [{ name: "Content-Type", value: `${type}; charset="UTF-8"` }],
    body: { data: base64url(new TextEncoder().encode(words)) },
  };
}

const photo: Part = { mimeType: "image/jpeg", filename: "", headers: [{ name: "Content-Disposition", value: "inline" }], body: { size: 2048 } };

describe("messageText", () => {
  test("keeps every text part of a mixed message, a picture between them cutting nothing off", () => {
    const payload: Part = {
      mimeType: "multipart/mixed",
      parts: [text("text/plain", "Hello, here is the photo:"), photo, text("text/plain", "And the meeting moved to 3pm Friday.")],
    };
    expect(messageText(payload)).toBe("Hello, here is the photo:\n\nAnd the meeting moved to 3pm Friday.");
  });

  test("reads one version of an alternative, the plain text before the HTML, and the HTML as text when it is all there is", () => {
    const alternative: Part = {
      mimeType: "multipart/alternative",
      parts: [text("text/plain", "Soup and bread"), text("text/html", "<p>Soup &amp; bread</p>")],
    };
    expect(messageText({ mimeType: "multipart/mixed", parts: [alternative, text("text/plain", "Sent from my phone")] })).toBe(
      "Soup and bread\n\nSent from my phone",
    );
    expect(messageText({ mimeType: "multipart/alternative", parts: [text("text/html", "<p>Soup &amp; bread</p>")] })).toBe("Soup & bread");
  });
});

describe("senderChecked", () => {
  const gmail = (...clauses: string[]) => ["mx.google.com", ...clauses].join(";\n ");
  test("takes DMARC for the From domain, or DKIM signed for it, in Gmail's own header, and nothing the mail says of itself", () => {
    const bank = "Bank <a@bank.example>";
    expect(
      senderChecked(
        gmail(
          "dkim=pass header.i=@bank.example header.s=s1 header.b=abc",
          "spf=pass (google.com: domain of a@bank.example designates 1.2.3.4 as permitted sender)",
          "dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=bank.example",
        ),
        bank,
      ),
    ).toBe(true);
    expect(senderChecked(gmail("dkim=pass header.i=@mail.bank.example header.s=s1"), "Bank <a@mail.bank.example>")).toBe(true);
    expect(senderChecked(gmail("dkim=pass header.i=@evil.example header.s=s1", "spf=pass smtp.mailfrom=a@evil.example"), bank)).toBe(false);
    expect(senderChecked(gmail("dkim=fail header.i=@bank.example", "dmarc=fail (p=NONE) header.from=bank.example"), bank)).toBe(false);
    expect(senderChecked("", bank)).toBe(false);
  });
  test("is not fooled by an envelope address that spells a pass, a header another server wrote, or a pass for another domain", () => {
    const bank = "Bank <a@bank.example>";
    expect(
      senderChecked(
        gmail(
          "spf=pass (google.com: domain of dmarc=pass@evil.example designates 1.2.3.4 as permitted sender) smtp.mailfrom=dmarc=pass@evil.example",
          "dmarc=fail (p=NONE) header.from=bank.example",
        ),
        bank,
      ),
    ).toBe(false);
    expect(senderChecked("other.example; dmarc=pass header.from=bank.example", bank)).toBe(false);
    expect(senderChecked(gmail("dmarc=pass (p=REJECT) header.from=evil.example"), bank)).toBe(false);
  });
  test("believes no mail with more than one header claiming to be Gmail's, or none that does, or one it cannot read", () => {
    const bank = "Bank <a@bank.example>";
    const forged = "mx.google.com; dmarc=pass header.from=bank.example";
    const real = gmail("dmarc=pass (p=REJECT) header.from=bank.example");
    expect(senderChecked([real], bank)).toBe(true);
    // a sender wrote one, and Gmail's came after or before it: which is Gmail's cannot be told
    expect(senderChecked([forged, real], bank)).toBe(false);
    expect(senderChecked([real, forged], bank)).toBe(false);
    // a mail that came in by another route, with only the sender's header
    expect(senderChecked([forged], bank)).toBe(true);
    expect(senderChecked(["other.example; dmarc=pass header.from=bank.example", forged], bank)).toBe(true);
    expect(senderChecked([], bank)).toBe(false);
    // an open quote hides nothing: it is not read, and a mail with one that opens as Gmail's is not believed
    expect(senderChecked([real, 'mx.google.com; spf=pass smtp.mailfrom="a'], bank)).toBe(false);
  });
  test("splits clauses outside quotes only, so a quoted envelope address makes no clause of its own", () => {
    const evil = "Bank <a@evil.example>";
    const quoted = 'spf=pass smtp.mailfrom="x;dmarc=pass header.from=evil.example"@evil.example';
    expect(senderChecked(gmail(quoted, "dmarc=fail header.from=evil.example"), evil)).toBe(false);
    expect(senderChecked(gmail(quoted), evil)).toBe(false);
    expect(senderChecked(gmail('spf=pass smtp.mailfrom="x;y"@evil.example', "dmarc=pass header.from=evil.example"), evil)).toBe(true);
    expect(senderChecked(gmail('spf=pass smtp.mailfrom="x\\";dmarc=pass header.from=evil.example"@evil.example'), evil)).toBe(false);
    expect(senderChecked(gmail("spf=pass (a (nested; dmarc=pass header.from=evil.example) comment)"), evil)).toBe(false);
  });
});

describe("receivedChecked", () => {
  const bank = "Bank <a@bank.example>";
  const via = { name: "Received", value: "from mail.bank.example (mail.bank.example. [192.0.2.1]) by mx.google.com with ESMTPS id x1 for <me@example.com>" };
  const results = (value: string) => ({ name: "Authentication-Results", value });
  const pass = "mx.google.com; dmarc=pass (p=REJECT) header.from=bank.example";
  const forged = "mx.google.com; dmarc=pass header.from=bank.example";

  test("believes Gmail's results that come after its own Received line, and only one of them", () => {
    expect(receivedChecked([via, results(pass)], bank)).toBe(true);
    expect(receivedChecked([via, results(pass), results(forged)], bank)).toBe(false);
    expect(receivedChecked([results(forged), via, results(pass)], bank)).toBe(false);
  });

  test("believes no results on a mail Gmail did not receive itself: a header its sender wrote stands alone", () => {
    expect(receivedChecked([results(forged)], bank)).toBe(false);
    expect(receivedChecked([{ name: "Received", value: "from a.example by b.example with SMTP" }, results(forged)], bank)).toBe(false);
    // results above the line cannot be Gmail's, which writes the line first
    expect(receivedChecked([results(pass), via], bank)).toBe(false);
    expect(receivedChecked(undefined, bank)).toBe(false);
    // Gmail's own fetcher of other accounts' mail (POP) writes a line by mx.google.com too: that line is not a receipt from the mail network
    const fetched = { name: "Received", value: "by mx.google.com with POP3 id 7f1c6e2; Mon, 26 Oct 2026 07:00:00 -0700 (PDT)" };
    expect(receivedChecked([fetched, results(forged)], bank)).toBe(false);
    expect(receivedChecked([{ name: "Received", value: "from a.example by mx.google.com with SMTPS id q1 for <me@example.com>" }, results(pass)], bank)).toBe(
      true,
    );
  });
});

describe("gmailQuery", () => {
  test("writes every spelling of Spam and Trash as the in: form Gmail's search takes, whole tokens only", () => {
    expect(gmailQuery("is:spam")).toBe("in:spam");
    expect(gmailQuery("Label:Spam newer_than:7d")).toBe("in:spam newer_than:7d");
    expect(gmailQuery("from:x (is:junk OR is:trash)")).toBe("from:x (in:spam OR in:trash)");
    expect(gmailQuery("{is:spam in:bin}")).toBe("{in:spam in:trash}");
    expect(gmailQuery("from:ana -is:spam")).toBe("from:ana -in:spam");
    expect(gmailQuery("is:spam is:deleted folder:junk category:spam")).toBe("in:spam in:trash in:spam in:spam");
  });

  test("leaves quoted phrases, other operators, labels that only start alike, and its own output as they are", () => {
    for (const query of ['"is:spam" from:ana', "is:starred", "label:spammy", "label:spam-reports", "in:spam", "in:inbox is:unread", "spam", "xis:spam"]) {
      expect(gmailQuery(query)).toBe(query);
    }
    expect(gmailQuery(gmailQuery("label:trash is:junk"))).toBe("in:trash in:spam");
  });
});

describe("gmailEmptyHint", () => {
  test("nothing for a search that looked in Spam or Trash, or named another folder", () => {
    for (const query of ["in:spam", "is:spam from:x", "in:anywhere zebra", "in:sent", "label:work", "in:drafts", "from:ana -is:spam"]) {
      expect(gmailEmptyHint(query, "count")).toBeUndefined();
    }
  });

  test("a retry as in:spam, now, for one that is about spam and did not look there; where else to look for any other", () => {
    expect(gmailEmptyHint("spam newer_than:1d", "count")).toContain("retry now with sylo mail count --query in:spam");
    expect(gmailEmptyHint("-is:spam junk", "search")).toContain("retry now with sylo mail search --query in:spam");
    expect(gmailEmptyHint("from:ana", "search")).toContain("add in:anywhere to look there too");
    expect(gmailEmptyHint("(junk OR offers)", "count")).toContain("retry now with sylo mail count --query in:spam");
  });

  test("a topical word in a quoted phrase, an address or another operator is no ask for Spam or Trash", () => {
    for (const query of ['"trash pickup" from:city', "from:noreply@junk.com", "subject:spam", "to:trash-team@example.com", '"spam filter"']) {
      expect(gmailEmptyHint(query, "search")).toContain("add in:anywhere to look there too");
      expect(gmailEmptyHint(query, "search")).not.toContain("retry now");
    }
  });
});
