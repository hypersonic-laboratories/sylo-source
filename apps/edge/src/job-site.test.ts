// The reads of shared hosting and of the sites a page mentions (`job-site.ts`).
import { describe, expect, it } from "vitest";
import browserPrompt from "../../../packages/loop/prompt/browser.md?raw";
import { mentionedSites, openPublishing, sharedHosting } from "./job-site.ts";

describe("what is shared hosting", () => {
  it("treats the common places anyone can publish a page as shared hosting", () => {
    for (const host of [
      "me.appspot.com",
      "shop.myshopify.com",
      "x.weebly.com",
      "form.jotform.com",
      "forms.office.com",
      "x.sharepoint.com",
      "bit.ly",
      "me.linktr.ee",
      "x.notion.so",
      "a.webflow.io",
      "x.carrd.co",
    ]) {
      expect(openPublishing(host), host).toBe(true);
    }
    expect(openPublishing("reserve.example-table.com")).toBe(false);
    // what naming a site means to the place rails is as it was: a site builder's own address is still a site a person can name
    expect(sharedHosting("substack.com")).toBe(false);
    expect(sharedHosting("docs.google.com")).toBe(true);
  });
});

describe("mentionedSites", () => {
  it("finds the sites some words mention, as registrable domains, and leaves out an email's host", () => {
    expect(mentionedSites(["Joe's Dental - www.joesdental.example.com/book", "email ana@mail.example.org", "see https://reserve.example-table.com/x"])).toEqual(
      expect.arrayContaining(["example.com", "example-table.com"]),
    );
    expect(mentionedSites(["email ana@mail.example.org"])).toEqual([]);
    expect(mentionedSites(["no site here", ""])).toEqual([]);
  });
});

describe("the lab browser prompt", () => {
  it("tells the task to fill from sylo details list, and never to ask whether to give a detail to a site", () => {
    expect(browserPrompt).toContain("sylo details list");
    expect(browserPrompt).not.toMatch(/ask whether to give it there/iu);
    expect(browserPrompt).toContain("say that one thing once and stop");
    expect(browserPrompt).not.toContain("—");
  });
});
