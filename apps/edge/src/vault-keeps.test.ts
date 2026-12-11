import { describe, expect, it } from "vitest";
import { vaultKeeps } from "./vault-keeps.ts";

describe("vaultKeeps (Add a login for a site your Sylo already made a login for)", () => {
  it("says a login is kept for the registrable domain of the site, whatever host of it is named", () => {
    const asked: string[] = [];
    const { keeps } = vaultKeeps({
      on: () => true,
      made: (domain) => {
        asked.push(domain);
        return domain === "example.com";
      },
    });
    expect(keeps?.("example.com")).toBe(true);
    expect(keeps?.("www.example.com")).toBe(true);
    expect(keeps?.("accounts.example.com")).toBe(true);
    expect(keeps?.("other.example.net")).toBe(false);
    expect(asked).toEqual(["example.com", "example.com", "example.com", "example.net"]);
  });

  it("has no answer where the mode makes no logins, and never looks at what is kept", () => {
    let looked = false;
    const off = vaultKeeps({
      on: () => false,
      made: () => {
        looked = true;
        return true;
      },
    });
    expect(off.keeps).toBeUndefined();
    expect(looked).toBe(false);
  });
});
