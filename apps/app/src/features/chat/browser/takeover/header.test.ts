import { describe, expect, it } from "vitest";
import { browserLine, headerParts, headerSub, partsText, syloBrowser } from "./header.ts";

const base = { sealedTo: undefined, chrome: undefined, vaultLine: undefined, driving: false, domain: "", status: "Working" } as const;

describe("the takeover header's browser line", () => {
  it("names a browser whose place is not known 'The browser', never Sylo's own, where it has no site yet (rule 766)", () => {
    expect(headerSub({ ...base, driving: true, unnamed: "The browser" })).toBe("The browser");
    expect(headerSub({ ...base, unnamed: "The browser" })).toBe("The browser · Working");
    expect(headerSub({ ...base, driving: true, unnamed: "The browser" })).not.toContain(syloBrowser());
    expect(browserLine({ sealedTo: undefined, chrome: undefined, unnamed: "The browser" })).toBe("The browser");
    expect(browserLine({ sealedTo: undefined, chrome: undefined })).toBe(syloBrowser());
  });

  it("names the cloud's browser only for a task that never ran in a Chrome of the person's", () => {
    expect(browserLine({ sealedTo: undefined, chrome: undefined })).toBe(syloBrowser());
  });

  it("names the Chrome once its sealed stream has started", () => {
    expect(browserLine({ sealedTo: "Mac", chrome: "Chrome on Mac" })).toBe("Sealed · Chrome on Mac");
  });

  it("names the Chrome before any sealed stream has started, and never falls back to Sylo's Browser", () => {
    expect(browserLine({ sealedTo: undefined, chrome: "Chrome on Mac" })).toBe("Chrome on Mac");
    expect(browserLine({ sealedTo: undefined, chrome: "Your Chrome" })).toBe("Your Chrome");
  });
});

describe("the takeover header's second line", () => {
  it("keeps a Chrome's name while watching, then the status and the site", () => {
    expect(headerSub({ ...base, chrome: "Chrome on Mac", domain: "bbc.com" })).toBe("Chrome on Mac on bbc.com · Working");
    expect(headerSub({ ...base, sealedTo: "Mac", chrome: "Chrome on Mac", domain: "bbc.com" })).toBe("Sealed · Chrome on Mac on bbc.com · Working");
  });

  it("keeps a Chrome's name while driving, and leads with the site for the cloud's browser", () => {
    expect(headerSub({ ...base, chrome: "Your Chrome", driving: true })).toBe("Your Chrome");
    expect(headerSub({ ...base, driving: true, domain: "bbc.com" })).toBe("bbc.com");
    expect(headerSub({ ...base, driving: true })).toBe(syloBrowser());
    expect(headerSub({ ...base, domain: "bbc.com" })).toBe("bbc.com · Working");
  });

  it("leads with the Chrome, then where the task stands, then the site, in every state", () => {
    const waiting = { ...base, status: "Waiting for you", domain: "united.com" } as const;
    expect(headerSub({ ...waiting, chrome: "Chrome on Bison" })).toBe("Chrome on Bison on united.com · Needs you");
    expect(headerSub({ ...waiting, chrome: "Your Chrome" })).toBe("Your Chrome on united.com · Needs you");
    expect(headerSub({ ...waiting, sealedTo: "Bison", chrome: "Chrome on Bison" })).toBe("Sealed · Chrome on Bison on united.com · Needs you");
    expect(headerSub({ ...base, chrome: "Chrome on Bison", domain: "united.com" })).toBe("Chrome on Bison on united.com · Working");
    // the cloud's browser keeps its own line, led by the site
    expect(headerSub(waiting)).toBe("united.com · Waiting for you");
  });

  it("reads a person's own Chrome as one line, device then site, and keeps the device phrase and the standing apart from the site so a narrow header cuts the site", () => {
    const parts = headerParts({ ...base, sealedTo: "Mac", chrome: "Chrome on Mac", domain: "the-internet.herokuapp.com", status: "Waiting for you" });
    expect(parts).toEqual({ device: "Chrome on Mac", sealed: true, site: "the-internet.herokuapp.com", stands: "Needs you" });
    expect(partsText(parts ?? ({} as never))).toBe("Sealed · Chrome on Mac on the-internet.herokuapp.com · Needs you");
    // driving, the title says the standing; before a sealed stream, no seal; the cloud's own browser has no parts
    expect(headerParts({ ...base, chrome: "Chrome on Mac", driving: true, domain: "bbc.com" })).toEqual({
      device: "Chrome on Mac",
      sealed: false,
      site: "bbc.com",
      stands: "",
    });
    expect(headerParts(base)).toBeUndefined();
    // no site yet: the device alone, never a dangling "on"
    expect(headerSub({ ...base, chrome: "Chrome on Mac" })).toBe("Chrome on Mac · Working");
  });

  it("says a Vault step's own line while watching, and never the phone as the only way", () => {
    const line = "This step uses your Vault. Finish it in Sylo on Mac.";
    expect(headerSub({ ...base, vaultLine: line, chrome: "Chrome on Mac" })).toBe(line);
    expect(headerSub({ ...base, vaultLine: line, chrome: "Chrome on Mac", driving: true })).not.toBe(line);
  });
});

describe("the header's line while the person holds a task of the cloud's browser", () => {
  it("names the task, so the Hand back beside it says which task it gives back", () => {
    expect(headerSub({ ...base, driving: true, domain: "books.toscrape.com", task: "Visit ten book category pages" })).toBe(
      "Visit ten book category pages · books.toscrape.com",
    );
    expect(headerSub({ ...base, driving: true, task: "Visit ten book category pages" })).toBe("Visit ten book category pages");
  });

  it("leaves a task in the person's own Chrome to the device phrase, which only the device may word", () => {
    expect(headerSub({ ...base, chrome: "Your Chrome", driving: true, task: "Book flights" })).toBe("Your Chrome");
  });

  it("is the site as before while watching", () => {
    expect(headerSub({ ...base, domain: "bbc.com", task: "Book flights" })).toBe("bbc.com · Working");
  });
});
