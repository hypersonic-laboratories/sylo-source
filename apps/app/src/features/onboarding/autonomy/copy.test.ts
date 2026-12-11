// The words a level says about itself, pinned: Transcendence acts first and tells the person after, signing in included, and payments and
// changes to the Vault still ask.
import { describe, expect, test, vi } from "vitest";

import { LEVEL } from "./copy";
import { AUTONOMY_PROMISE } from "./promise";

// the promise table is plain data; its hooks read the onboarding store, which this test never touches
vi.mock("@/state/onboarding", () => ({ useOnboarding: () => undefined }));
// the language hook pulls in react-native, which this node test never draws
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));

// the last two words are held by a no-break space so a line never ends on one word alone
const plain = (s: string) => s.replace(/\u00a0/g, " ");

describe("what each level says", () => {
  test("Transcendence acts first and tells you after, sign-ins included, and says payments and changes to the Vault still ask", () => {
    expect(plain(LEVEL.transcendence.meaning)).toBe("Acts first and tells you after. Only payments and Vault changes ask.");
  });

  test("Transcendence's line no longer says it acts as Proactive, or that a send needs a yes", () => {
    expect(LEVEL.transcendence.meaning).not.toMatch(/otherwise|as proactive|limits you sign|send/i);
  });

  test("Proactive's line still says sending needs a yes", () => {
    expect(plain(LEVEL.proactive.meaning)).toBe("Gets on with it. Sending or paying still needs your yes.");
  });

  test("Transcendence's line is one short line, as long as the others at most plus a little", () => {
    expect(LEVEL.transcendence.meaning.length).toBeLessThanOrEqual(70);
  });
});

describe("what Sylo promises about asking", () => {
  test("at Transcendence it promises only payments and Vault changes, never an ask before a send or a sign-in", () => {
    const t = AUTONOMY_PROMISE.transcendence;
    expect(t.short).toBe("Payments and Vault changes still need your yes.");
    expect(t.first).toBe("I’ll act first and tell you after, signing in included. I’ll always ask before I pay for anything or change your Vault.");
    // A sign-in with the one saved login for the site goes without asking at Transcendence (client protocol, rule 593): nothing promises a tap for it.
    expect(`${t.short} ${t.first} ${plain(LEVEL.transcendence.meaning)}`).not.toMatch(/use your Vault|Vault still ask/i);
    expect(`${t.short} ${t.first} ${t.cardHint}`).not.toMatch(/\bsend\b|\bsent\b/i);
  });

  test("Proactive still promises to ask before a send", () => {
    expect(AUTONOMY_PROMISE.proactive.first).toContain("send anything in your name");
    expect(AUTONOMY_PROMISE.proactive.short).toContain("sent");
  });
});
