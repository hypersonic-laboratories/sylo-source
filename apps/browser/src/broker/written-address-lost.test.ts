// biome-ignore-all lint/security/noSecrets: a public sign-in address in the shape the provider documents.
import { atPersonOnlyPage, SIGN_IN_MARK } from "@sylo/protocol/box/identity-pages";
import { describe, expect, it, vi } from "vitest";

// SPEC-3B-REVISED v3.12 (the code review's M9). The writer marks an address whose mask took a `? # & = ;` out of it. With today's mask rules that cannot happen to an address of printable
// ASCII alone (the one rule that spans separators, a private key's block, needs a space, which marks the address by itself), so the term is a guard against a later mask rule. This row
// puts such a rule in: a mask that replaces a run holding `&` and `=` in a consent address that stays a consent page, so no other term of the writer marks it.
vi.mock("./mask.ts", async (importOriginal) => {
  const original = await importOriginal<typeof import("./mask.ts")>();
  return { ...original, mask: (text: string): string => original.mask(text).replace("key-a=1&b=2-end", "[secret]") };
});

const { writtenAddress } = await import("./observation.ts");

const BASE = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x&response_type=code&prompt=admin_consent";

describe("an address whose mask took separators out of it", () => {
  it("M9: is marked by the lost separators alone, and the same address with the separators kept is not", () => {
    const url = `${BASE}&k=key-a=1&b=2-end&c=1`;
    expect(url).not.toMatch(/[^!-~]/u);
    const address = writtenAddress(url);
    expect(address).toBe(`${BASE}&k=[secret]&c=1${SIGN_IN_MARK}`);
    expect(atPersonOnlyPage(address.slice(0, -SIGN_IN_MARK.length))).toBe(true);
    // control: the mask replaces nothing here, nothing else marks it, so main's text stands
    expect(writtenAddress(`${BASE}&k=key-a&c=1`)).toBe(`${BASE}&k=key-a&c=1`);
  });
});
