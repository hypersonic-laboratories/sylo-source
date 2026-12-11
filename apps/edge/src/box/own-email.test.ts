import { describe, expect, it } from "vitest";
import { ownEmailFor, ownSignInEmail } from "./own-email.ts";

const email = (value: string, extra: Record<string, unknown> = {}) => ({ type: "email", value, ...extra }) as never;

describe("the email of Personal Info that stands for the person at an email-only sign-in", () => {
  it("is none when the details hold no email, or one that is not shaped like an address", () => {
    expect(ownSignInEmail([], [])).toBeUndefined();
    expect(ownSignInEmail([email("not an address")], [])).toBeUndefined();
    expect(ownSignInEmail([{ type: "phone", value: "+15550100" } as never], [])).toBeUndefined();
  });

  it("skips an email kept for a place (it is that place's, not the person's own)", () => {
    expect(ownSignInEmail([email("shop@example.com", { for: "shop" })], [])).toBeUndefined();
  });

  it("prefers one a connected mailbox reads, then the primary, then the first", () => {
    const list = [email("a@example.com"), email("b@example.com", { primary: true }), email("c@example.com")];
    expect(ownSignInEmail(list, ["c@example.com"])).toBe("c@example.com");
    expect(ownSignInEmail(list, [])).toBe("b@example.com");
    expect(ownSignInEmail([email("a@example.com"), email("c@example.com")], [])).toBe("a@example.com");
  });

  it("trims the address", () => {
    expect(ownSignInEmail([email("  a@example.com ")], [])).toBe("a@example.com");
  });
});

// biome-ignore lint/security/noSecrets: a test title, not a secret.
describe("whether the person's own email is the account of this page (`ownEmailFor`)", () => {
  const mine = "me@example.com";
  const details = [email(mine)];
  const words = (...said: string[]) => ({ said, thread: [], kept: [mine], start: undefined });
  const at = (page: string, say: string, kept: readonly string[] = [mine], list = details) =>
    ownEmailFor({ page, words: { ...words(say), kept }, details: list, mailboxes: [] });

  it("is the person's email for the page of the site their words name", () => {
    expect(at("https://substack.com/sign-in", "Sign in to substack.com in my Chrome")).toEqual({ email: mine, source: "primary" });
    expect(at("https://www.perplexity.ai/", "Sign in to Perplexity in my Chrome")).toEqual({ email: mine, source: "primary" });
    expect(at("https://substack.com/sign-in", "Sign in to Substack")).toEqual({ email: mine, source: "primary" });
  });

  it.each([
    ["a page of a site that only starts with the name", "https://perplexity.ai.evil.com/", "Sign in to Perplexity"],
    ["a lookalike with a digit for a letter", "https://perp1exity.ai/", "Sign in to Perplexity"],
    ["a lookalike that adds a word", "https://substack-login.com/sign-in", "Sign in to Substack"],
    ["a page the words never named", "https://example.org/sign-in", "Sign in to Substack"],
  ])("is none for %s: the site must be the one their words name", (_name, page, say) => {
    expect(at(page, say)).toEqual({ skip: "site_not_named" });
  });

  it("is none on an identity provider's page, whatever the words say", () => {
    // (a provider's own host and a site's own OAuth consent page are both identity pages)
    expect(at("https://accounts.google.com/v3/signin/identifier", "Sign in to accounts.google.com")).toEqual({ skip: "identity_page" });
    expect(at("https://substack.com/oauth/authorize?client_id=x&response_type=code", "Sign in to substack.com")).toEqual({ skip: "identity_page" });
  });

  it("is none on a page no device fills (not https) and says so, and a bank's page is a page like any other", () => {
    expect(at("http://substack.com/sign-in", "Sign in to substack.com")).toEqual({ skip: "not_fillable" });
    expect(at("https://chase.com/", "Sign in to chase.com")).not.toEqual({ skip: "not_fillable" });
  });

  it("is none without an email of their own, or one they keep for someone they book for, or one Personal Info's own list does not hold", () => {
    expect(ownEmailFor({ page: "https://substack.com/sign-in", words: words("Sign in to substack.com"), details: [], mailboxes: [] })).toEqual({
      skip: "no_own_email",
    });
    expect(at("https://substack.com/sign-in", "Sign in to substack.com", [mine], [email(mine, { for: "shop" })])).toEqual({ skip: "no_own_email" });
    expect(at("https://substack.com/sign-in", "Sign in to substack.com", [])).toEqual({ skip: "not_kept" });
  });

  it("says where the address came from in fixed words: a connected mailbox, else the primary", () => {
    const page = "https://substack.com/sign-in";
    const say = words("Sign in to substack.com in my Chrome");
    const two = [email("a@example.com", { primary: true }), email(mine)];
    const kept = [mine, "a@example.com"];
    expect(ownEmailFor({ page, words: { ...say, kept }, details: two, mailboxes: [mine.toUpperCase()] })).toEqual({ email: mine, source: "connected" });
    expect(ownEmailFor({ page, words: { ...say, kept }, details: two, mailboxes: ["other@example.com"] })).toEqual({
      email: "a@example.com",
      source: "primary",
    });
  });

  it("never puts the address in the reason", () => {
    for (const result of [at("https://perp1exity.ai/", "Sign in to Perplexity"), at("https://substack.com/sign-in", "x", [])]) {
      expect(JSON.stringify(result)).not.toContain(mine);
    }
  });
});
