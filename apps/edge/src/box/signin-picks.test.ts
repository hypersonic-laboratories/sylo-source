import { describe, expect, it } from "vitest";
import { accountLabelHash, MAX_LEARNED_LABELS, MAX_PICK_SITES, normalLabel, SignInPicks } from "./signin-picks.ts";

const store = () => {
  const kept = new Map<string, unknown>();
  return { kept, picks: new SignInPicks({ get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value) }) };
};

describe("the account a chooser last signed in to for a site", () => {
  it("keeps the number of the email for a site, the newest word for it, and never an address", () => {
    const { kept, picks } = store();
    expect(picks.before("example.com")).toBeUndefined();
    picks.remember("example.com", 2);
    picks.remember("shop.example.net", 1);
    picks.remember("example.com", 3);
    expect(picks.before("example.com")).toBe(3);
    expect(picks.before("shop.example.net")).toBe(1);
    expect(JSON.stringify([...kept.values()])).not.toContain("@");
  });

  it("keeps the newest sites only, and reads a damaged store as nothing", () => {
    const { kept, picks } = store();
    for (let at = 0; at < MAX_PICK_SITES + 5; at += 1) {
      picks.remember(`site${at}.example.com`, 1);
    }
    expect(picks.before("site0.example.com")).toBeUndefined();
    expect(picks.before(`site${MAX_PICK_SITES + 4}.example.com`)).toBe(1);
    kept.set("signin.picks", [["a.example.com", "x"], "junk", ["b.example.com", 0], ["c.example.com", 5]]);
    expect(picks.before("a.example.com")).toBeUndefined();
    expect(picks.before("b.example.com")).toBeUndefined();
    expect(picks.before("c.example.com")).toBe(5);
    picks.remember("d.example.com", 0);
    picks.remember("e.example.com", 1.5);
    expect(picks.before("d.example.com")).toBeUndefined();
    expect(picks.before("e.example.com")).toBeUndefined();
  });
});

describe("the labels of a site's account control, kept as hashes", () => {
  const salted = (salt: string, kept = new Map<string, unknown>()) => ({
    kept,
    picks: new SignInPicks({ get: (key) => kept.get(key), put: (key, value) => void kept.set(key, value) }, salt),
  });

  it("keeps a fixed-length hash by site, never the label, the newest verified sign-in's labels for the site replacing the last ones", () => {
    const { kept, picks } = salted("account-a");
    expect(picks.labelsOf("example.com")).toEqual([]);
    expect(picks.knowsLabel("example.com", "jackkim")).toBe(false);
    picks.rememberLabels("example.com", ["jackkim"]);
    picks.rememberLabels("example.org", ["jackkim"]);
    expect(picks.knowsLabel("example.com", "jackkim")).toBe(true);
    expect(picks.knowsLabel("example.com", "JACKKIM")).toBe(true);
    expect(picks.knowsLabel("example.net", "jackkim")).toBe(false);
    picks.rememberLabels("example.com", ["jack_k"]);
    expect(picks.knowsLabel("example.com", "jack_k")).toBe(true);
    expect(picks.knowsLabel("example.com", "jackkim")).toBe(false);
    expect(JSON.stringify([...kept.values()])).not.toMatch(/jackkim|jack_k|@/u);
    expect(picks.labelsOf("example.com")[0]).toMatch(/^[0-9a-f]{16}$/u);
  });

  it("hashes the label as it reads (case, spacing and marks do not matter) under the account's own salt: the site, the label and the account all matter", () => {
    expect(accountLabelHash("example.com", "Jack  Kim", "a")).toBe(accountLabelHash("example.com", "jack kim", "a"));
    expect(accountLabelHash("example.com", "jack\u200b kim", "a")).toBe(accountLabelHash("example.com", "Jack Kim", "a"));
    expect(accountLabelHash("example.com", "jack kim", "a")).not.toBe(accountLabelHash("example.org", "jack kim", "a"));
    expect(accountLabelHash("example.com", "jack", "a")).not.toBe(accountLabelHash("example.com", "jack kim", "a"));
    // (another account's hash of the same label is another hash, so no table made for one account confirms a label in another's)
    expect(accountLabelHash("example.com", "jackkim", "a")).not.toBe(accountLabelHash("example.com", "jackkim", "b"));
    expect(normalLabel("  Jack\n Kim ")).toBe("jack kim");
    const first = salted("a");
    const second = salted("b", first.kept);
    first.picks.rememberLabels("example.com", ["jackkim"]);
    expect(second.picks.knowsLabel("example.com", "jackkim")).toBe(false);
  });

  it("keeps at most the newest labels for a site, nothing blank, the newest sites, and reads a damaged store as nothing", () => {
    const { kept, picks } = salted("a");
    picks.rememberLabels("example.com", ["a", "b", "c", "d", " ", ""]);
    expect(picks.labelsOf("example.com")).toHaveLength(MAX_LEARNED_LABELS);
    expect(picks.knowsLabel("example.com", "a")).toBe(true);
    expect(picks.knowsLabel("example.com", "d")).toBe(false);
    picks.rememberLabels("example.com", [" ", ""]);
    expect(picks.knowsLabel("example.com", "a")).toBe(true);
    for (let at = 0; at < MAX_PICK_SITES + 3; at += 1) {
      picks.rememberLabels(`site${at}.example.com`, ["x"]);
    }
    expect(picks.labelsOf("site0.example.com")).toEqual([]);
    expect(picks.labelsOf(`site${MAX_PICK_SITES + 2}.example.com`)).toHaveLength(1);
    kept.set("signin.labels", ["junk", ["a.example.com", "x"], ["b.example.com", [1, "zz"]]]);
    expect(picks.labelsOf("a.example.com")).toEqual([]);
    expect(picks.labelsOf("b.example.com")).toEqual([]);
  });
});
