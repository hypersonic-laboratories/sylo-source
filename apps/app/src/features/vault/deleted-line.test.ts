// The delete toast names the account when another login of the same site is held, so the person sees which one went.
import { describe, expect, it } from "vitest";

import { deletedLine } from "./deleted-line.ts";
import type { VaultEntry } from "./types.ts";

const login = (id: string, domain: string, account: string): VaultEntry => ({ id, kind: "login", site: { domain }, account, savedAt: 0 });

describe("deletedLine", () => {
  it("names only the site when it is the one login there", () => {
    const only = login("a", "github.com", "y···@outlook.com");
    expect(deletedLine(only, [only, login("b", "netflix.com", "m···@example.com")])).toBe("Deleted your github.com login");
  });

  it("names the account when two logins share a site", () => {
    const first = login("a", "github.com", "y···@outlook.com");
    const second = login("b", "github.com", "w···@example.com");
    expect(deletedLine(first, [first, second])).toBe("Deleted your github.com login (y···@outlook.com)");
    expect(deletedLine(second, [first, second])).toBe("Deleted your github.com login (w···@example.com)");
  });

  it("says a card by its brand and last four", () => {
    const card = { id: "c", kind: "card", brand: "Visa", last4: "4242" } as unknown as VaultEntry;
    expect(deletedLine(card, [card])).toBe("Deleted Visa ···· 4242");
  });
});
