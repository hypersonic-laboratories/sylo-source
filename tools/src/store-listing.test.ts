import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// One listing (tools/store-listing/listing.json) feeds the App Store and Google Play. These tests fail when it would be refused by a store, when it
// breaks the copy rules, or when the submit path stops sending it.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DIR = join(ROOT, "tools/store-listing");
const listing = JSON.parse(readFileSync(join(DIR, "listing.json"), "utf8"));

function check(edit: (l: typeof listing) => void) {
  const file = join(mkdtempSync(join(tmpdir(), "listing-")), "listing.json");
  const copy = structuredClone(listing);
  edit(copy);
  writeFileSync(file, JSON.stringify(copy));
  const r = spawnSync(process.execPath, [join(DIR, "check.mjs"), file], { encoding: "utf8" });
  return { code: r.status, out: r.stderr + r.stdout };
}

describe("store listing", () => {
  it("is accepted as shipped", () => {
    expect(check(() => {})).toEqual({ code: 0, out: "listing.json ok\n" });
  });

  it.each([
    ["a subtitle over 30 characters", (l: typeof listing) => (l.subtitle = "x".repeat(31)), "subtitle"],
    ["keywords over 100 characters", (l: typeof listing) => (l.keywords = "a,".repeat(51).slice(0, -1)), "keywords"],
    ["promotional text over 170", (l: typeof listing) => (l.promotionalText = "x".repeat(171)), "promotionalText"],
    ["a Play short description over 80", (l: typeof listing) => (l.shortDescription = "x".repeat(81)), "shortDescription"],
    ["a mention of Google Play in the App Store text", (l: typeof listing) => (l.description += "\nAlso on Google Play."), "google play"],
    ["Sylo Plus in the App Store text", (l: typeof listing) => (l.plan.apple = "Sylo Plus is $5. "), "plan or a price"],
    ["the being called an assistant", (l: typeof listing) => (l.promotionalText = "Your Sylo is a helpful assistant."), "bot, assistant or agent"],
    ["a dash in a headline", (l: typeof listing) => (l.screenshots.frames[0].headline = "Yours — not theirs."), "dash"],
    ["a frame that does not exist", (l: typeof listing) => l.screenshots.ios.push(99), "does not exist"],
  ])("refuses %s", (_what, edit, needle) => {
    const r = check(edit);
    expect(r.code).toBe(1);
    expect(r.out.toLowerCase()).toContain(needle.toLowerCase());
  });

  it("never tells the App Store that no one can read messages, and names no other AI in keywords", () => {
    expect(listing.privacy.apple).not.toMatch(/no one|including us/i);
    expect(listing.privacy.apple).toMatch(/AI providers/);
    expect(listing.keywords).not.toMatch(/assistant|agent|chatgpt|claude|gemini/i);
  });

  it("keeps Google Play's plan line out of the App Store description", () => {
    expect(listing.plan.apple).not.toMatch(/plus/i);
    expect(listing.description).toContain("{{plan}}");
  });

  it("uses the shipped app icon, a 1024 square with no alpha, as the App Store icon", () => {
    const png = readFileSync(join(ROOT, "apps/app/assets/images/icon.png"));
    expect([png.readUInt32BE(16), png.readUInt32BE(20), png[24], png[25]]).toEqual([1024, 1024, 8, 2]);
  });

  it("never writes to a version App Review holds", () => {
    const sync = readFileSync(join(DIR, "sync-apple.mjs"), "utf8");
    expect(sync).toContain("refusing to write to a version in");
    expect(sync).toMatch(/EDITABLE = new Set\(\[[^\]]*\]\)/);
    expect(sync.match(/EDITABLE = new Set\(\[[^\]]*\]\)/)?.[0]).not.toMatch(/WAITING_FOR_REVIEW|IN_REVIEW|READY_FOR_SALE/);
  });

  it("sends the listing before it submits", () => {
    const submit = readFileSync(join(DIR, "submit-apple.sh"), "utf8");
    expect(submit.indexOf("sync-apple.mjs")).toBeGreaterThan(-1);
    expect(submit.indexOf("sync-apple.mjs")).toBeLessThan(submit.indexOf("exec python3"));
    expect(submit).not.toMatch(/'WAITING_FOR_REVIEW'\)\]/);
  });
});
