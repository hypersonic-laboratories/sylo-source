import { describe, expect, it } from "vitest";
import { quoteActionLabel, quoteHead, quoteText, siteName } from "./quote-head";

const field = (label: string, value: string) => ({ label, value });

describe("quoteHead", () => {
  it("names who it's for from To, and puts the subject under it", () => {
    expect(quoteHead("email", [field("To", "Marrielle Reyes"), field("Subject", "Re: Make Payments access")])).toEqual({
      title: "Email to Marrielle Reyes",
      lines: [{ value: "Re: Make Payments access" }],
    });
  });

  it("reads To and Subject in Spanish and Korean, with or without a colon", () => {
    expect(quoteHead("email", [field("Para:", "Ana"), field("Asunto", "Hola")]).title).toBe("Email to Ana");
    expect(quoteHead("message", [field("받는 사람", "민지")])).toEqual({ title: "Message to 민지", lines: [] });
    expect(quoteHead("email", [field("제목", "회의")]).lines).toEqual([{ value: "회의" }]);
  });

  it("keeps every other field as a line with its label, so nothing is dropped", () => {
    const head = quoteHead("email", [field("To", "Nora"), field("Cc", "Jack Morris"), field("Subject", "Dinner")]);
    expect(head.lines).toEqual([{ value: "Dinner" }, { label: "Cc", value: "Jack Morris" }]);
  });

  it("names the kind alone when nothing says who it's for", () => {
    expect(quoteHead("note", [])).toEqual({ title: "Note", lines: [] });
    expect(quoteHead("doc", [field("Title", "Q3 plan")])).toEqual({ title: "Document", lines: [{ label: "Title", value: "Q3 plan" }] });
    // an empty To says nothing: the field stays a line, the title the kind
    expect(quoteHead("email", [field("To", " ")]).title).toBe("Email");
  });

  it("takes the first To when there are two", () => {
    const head = quoteHead("email", [field("To", "Ana"), field("To", "Ben")]);
    expect(head.title).toBe("Email to Ana");
    expect(head.lines).toEqual([{ label: "To", value: "Ben" }]);
  });
});

describe("quoteText", () => {
  it("is the fields, a blank line, then the words", () => {
    expect(quoteText([field("To", "Ana")], "Hi")).toBe("To: Ana\n\nHi");
    expect(quoteText([], "Hi")).toBe("Hi");
  });
});

describe("the open button", () => {
  const open = (host: string) => quoteActionLabel({ kind: "open_url", url: `https://${host}/`, host });

  it("names the app a link opens when people know it by name", () => {
    expect(open("mail.google.com")).toBe("Open in Gmail");
    expect(open("outlook.office.com")).toBe("Open in Outlook");
    expect(open("www.linkedin.com")).toBe("Open in LinkedIn");
    expect(open("uk.linkedin.com")).toBe("Open in LinkedIn");
    expect(open("jack.substack.com")).toBe("Open in Substack");
  });

  it("names any other site by its address, without www", () => {
    expect(open("www.example.com")).toBe("Open in example.com");
    // a Google address that isn't one of its apps stays an address
    expect(siteName("sites.google.com")).toBe("sites.google.com");
  });

  it("says what a draft does", () => {
    expect(quoteActionLabel({ kind: "draft", text: "Hi" })).toBe("Edit in the message box");
  });
});
