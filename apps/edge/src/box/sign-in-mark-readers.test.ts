// biome-ignore-all lint/security/noSecrets: sign-in addresses in the shapes the providers document, or made-up values.
// The box writes the address of a changed sign-in page with the sign-in mark (two ellipses) after main's text. The mark is read once, by
// `readObservation`, which takes it off the address and tells it as `signInMark`; every reader of an address then answers on main's exact text. These rows push the written look through
// the real reader and then through the readers that were once handed the marked string (`isHttps`, `ownEmailFor`, `inSignIn`), and compare each answer with the one for main's text.
import { isHttps } from "@sylo/protocol/box/identity-pages";
import { CONTENT_LINE, type Observation, readObservation } from "@sylo/protocol/box/observation";
import { describe, expect, it } from "vitest";
import { ownEmailFor } from "./own-email.ts";
import { inSignIn, siteOfAddress } from "./sign-in-typing.ts";

const MARK = "……";

/** The look of a page whose address the box wrote as `written`, read as the edge and the CLI read one. */
function looked(written: string): Observation {
  const read = readObservation(`Page: ""\nURL: ${written}\nTabs:\n  t1 (this one)\n${CONTENT_LINE}`);
  if (!read.ok) {
    throw new Error("the look is not an observation");
  }
  return read.observation;
}

const mine = "me@example.com";
const ask = (page: string) =>
  ownEmailFor({
    page,
    words: { said: ["Sign in to your.example.com"], thread: [], kept: [mine], start: undefined },
    details: [{ type: "email", value: mine } as never],
    mailboxes: [],
  });
const seeing = (url: string) => ({ known: [], latest: { url, nodes: [] } });

// (account the fill replaced, the address of the page, main's text for it: what the writer wrote before the mark existed)
const CASES = [
  ["login", "https://login.chase.com/", "https://your%20account.chase.com/"],
  ["login", "https://login.chase.com", "https://your%20account.chase.com"],
  ["oauth2", "https://shop.example.com/oauth2/login", "https://shop.example.com/your%20account/login"],
  ["acme-corp", "https://acme-corp.auth0.com/authorize", "https://your%20account.auth0.com/authorize"],
  ["acme-corp", "https://acme-corp.example.com/consent", "https://your%20account.example.com/consent"],
  ["acme-corp", "https://acme-corp.example.com/oauth2", "https://your%20account.example.com/oauth2"],
  ["acme-corp", "https://acme-corp.example.com/login/oauth", "https://your%20account.example.com/login/oauth"],
  ["acme-corp", "https://shop.example.com/x?u=acme-corp&client_id=1&response_type", "https://shop.example.com/x?u=your%20account&client_id=1&response_type"],
] as const;

describe("every reader of a look's address answers on main's text, whatever the box added to it (B10, B11)", () => {
  it.each(CASES)("after %s: %s is read as main's text, with the mark told apart", (_account, _page, main) => {
    const marked = looked(`${main}${MARK}`);
    const plain = looked(main);
    expect(marked.url).toBe(main);
    expect(marked.signInMark).toBe(true);
    expect(plain.signInMark).toBeUndefined();
    expect({ ...marked, signInMark: undefined }).toEqual({ ...plain, signInMark: undefined });
    // the readers the bug reached: each answers as for main's text
    expect(isHttps(marked.url)).toBe(isHttps(main));
    expect(ask(marked.url)).toEqual(ask(main));
    expect(inSignIn(seeing(marked.url))).toBe(inSignIn(seeing(main)));
    expect(siteOfAddress(marked.url)).toBe(siteOfAddress(main));
  });

  it("B10: a sign-in host after a fill that replaced `login` is read as main reads it, with the mark told apart", () => {
    const marked = looked(`https://your%20account.chase.com${MARK}`);
    expect(marked.url).toBe("https://your%20account.chase.com");
    expect(marked.signInMark).toBe(true);
    expect(isHttps(marked.url)).toBe(true);
  });

  it("B11: a sign-in path is still found after a fill that replaced `oauth2` (the mark does not end the path)", () => {
    const marked = looked(`https://shop.example.com/your%20account/login${MARK}`);
    expect(inSignIn(seeing(marked.url))).toBe(true);
    expect(inSignIn(seeing(`${marked.url}${MARK}`))).toBe(false);
  });
});
