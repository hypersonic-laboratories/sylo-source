// The guards of a bundle: which names may be opened, which lines are secrets, which days are days, and what an archive may hold. All made-up.
import { describe, expect, it } from "vitest";

import { clearSecrets, clearTaken, isRealDay, LIMITS, labelOf, listZip, noteLines, readName, secretLine, secretName, stripRoot } from "./bundle";
import type { ZipEntry } from "./zip";
import { ZipProblem } from "./zip";

const entry = (name: string, extra: Partial<ZipEntry> = {}): ZipEntry => ({ name, method: 8, packed: 100, size: 200, offset: 0, link: false, ...extra });

describe("names", () => {
  it("keeps a plain path, ignores what archive tools add, and calls a climbing, absolute or odd name unsafe", () => {
    expect(readName("memory/2026-08-09.md")).toEqual({ kind: "ok", path: "memory/2026-08-09.md" });
    expect(readName("__MACOSX/memory/._x.md").kind).toBe("junk");
    expect(readName("memory/.DS_Store").kind).toBe("junk");
    expect(readName("memory/").kind).toBe("junk");
    for (const name of ["../../x", "memory/../../x", "/etc/passwd", "C:/Windows/x", "~/x", "a\\b", "a//b", "a/./b", "a\u0000b"]) {
      expect(readName(name).kind, name).toBe("unsafe");
    }
  });

  it("refuses the names a secret goes by, and only those", () => {
    for (const name of [
      ".env",
      "home/.env.local",
      "credentials.csv",
      "home/Credential.json",
      "keys/server.pem",
      "a/b.key",
      "home/.ssh/config",
      ".aws/credentials",
      "home/.netrc",
      "id_rsa",
      "my-token.txt",
      "SECRET.md",
      "passwords.csv",
    ]) {
      expect(secretName(name), name).toBe(true);
    }
    for (const name of ["home/MEMORY.md", "memory/2026-08-09.md", "memory/people/marisol-reyes.md", "files/budget.csv", "logins.json", "goals/run/goal.json"]) {
      expect(secretName(name), name).toBe(false);
    }
  });

  it("shows a name as letters, digits and a few marks, so it carries no markup or order", () => {
    expect(labelOf("memory/people/élena <b>x</b>.md")).toBe("memory/people/élena _b_x_/b_.md");
    expect(labelOf("a".repeat(300))).toHaveLength(120);
  });
});

describe("lines", () => {
  it("drops a line that is a key, a token, a password said aloud, a card or a national number", () => {
    for (const line of [
      "-----BEGIN RSA PRIVATE KEY-----",
      "key sk-test-FAKEFAKEFAKEFAKEFAKE0000",
      "token ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      ["AKIA", "ABCDEFGHIJKLMNOP"].join(""),
      "Bearer abcdefghijklmnopqrstuvwxyz012345",
      "Wifi password: hunter2-FAKE-9",
      "the password is swordfish",
      "Test card 4111 1111 1111 1111 exp 12/29",
      "SSN 078-05-1120",
    ]) {
      expect(secretLine(line), line).toBe(true);
    }
  });

  it("keeps the lines a person writes about their day, numbers included", () => {
    for (const line of [
      "Ran a 5K in 28:40, a personal best.",
      "Booked flights to Lisbon: out on Nov 12, back on Nov 19.",
      "Born May 14, 1992.",
      "Paid 1,200 for the deposit.",
      "Order 1234567890123 shipped",
      "The password manager is called Vault.",
    ]) {
      expect(secretLine(line), line).toBe(false);
    }
  });

  it("takes the sayings out of a note: no bullets, headings or rules, the secret ones counted", () => {
    const out = noteLines("# 2026-08-09\n\n- Arrived in Chicago.\n* [ ] Call mom\n1. Pack\n---\n## Notes\nWifi password: hunter2-FAKE-9\n\nSlept badly.\n");
    expect(out).toEqual({ lines: ["Arrived in Chicago.", "Call mom", "Pack", "Slept badly."], dropped: 1 });
  });

  it("keeps a page whole but for the secret lines", () => {
    expect(clearSecrets("# Memory\n\n- Likes jazz.\n- password: hunter2-FAKE-9\n")).toEqual({ text: "# Memory\n\n- Likes jazz.", dropped: 1 });
  });
});

describe("days", () => {
  it("accepts a real day on or before today and nothing else", () => {
    expect(isRealDay("2026-10-30", "2026-10-30")).toBe(true);
    expect(isRealDay("2026-02-28", "2026-10-30")).toBe(true);
    expect(isRealDay("2026-02-30", "2026-10-30")).toBe(false);
    expect(isRealDay("2026-10-31", "2026-10-30")).toBe(false);
    expect(isRealDay("2026-13-01", "2026-10-30")).toBe(false);
    expect(isRealDay("26-10-30", "2026-10-30")).toBe(false);
    expect(isRealDay("1969-12-31", "2026-10-30")).toBe(false);
  });
});

describe("the listing", () => {
  it("sorts entries into the usable and the counted, and takes a name once", () => {
    const listing = listZip([
      entry("home/MEMORY.md"),
      entry("home/MEMORY.md"),
      entry("../../x"),
      entry("links/a", { link: true }),
      entry(".env"),
      entry("files/huge.bin", { packed: 1024, size: 1 << 30 }),
      entry("files/video.mov", { packed: 60 * 1024 * 1024, size: 60 * 1024 * 1024 }),
      entry("__MACOSX/x"),
    ]);
    expect(listing.items.map((each) => each.path)).toEqual(["home/MEMORY.md"]);
    expect(listing.files).toEqual({ secret: 1, unsafe: 1, link: 1, too_big: 1, zip_bomb: 1, damaged: 0 });
  });

  it("lets a real text file that packs well through, and never opens one that packs past the ratio", () => {
    const small = listZip([entry("a.md", { packed: 10, size: 2000 })]);
    expect(small.items).toHaveLength(1);
    const big = listZip([entry("b.md", { packed: 10_000, size: LIMITS.floor * 2 })]);
    expect(big.files.zip_bomb).toBe(1);
  });

  it("refuses an archive with more entries than a pack has", () => {
    const many = Array.from({ length: LIMITS.entries + 1 }, (_, i) => entry(`f${i}.md`));
    expect(() => listZip(many)).toThrowError(ZipProblem);
  });

  it("takes off the one folder everything lies in, unless it is a folder the adapter names", () => {
    const wrapped = listZip([entry("pack/home/MEMORY.md"), entry("pack/manifest.json")]);
    expect(stripRoot(wrapped.items, ["home"]).map((each) => each.path)).toEqual(["home/MEMORY.md", "manifest.json"]);
    const bare = listZip([entry("home/MEMORY.md"), entry("home/USER.md")]);
    expect(stripRoot(bare.items, ["home"]).map((each) => each.path)).toEqual(["home/MEMORY.md", "home/USER.md"]);
    const mixed = listZip([entry("pack/home/MEMORY.md"), entry("README.txt")]);
    expect(stripRoot(mixed.items, ["home"]).map((each) => each.path)).toEqual(["pack/home/MEMORY.md", "README.txt"]);
  });
});

describe("the reply a message answers", () => {
  const talk = (reply: string) => ({
    service: "chatgpt" as const,
    talks: [{ at: 1, said: [{ at: 1, text: "ok then", reply }] }],
    memory: [],
    messages: 1,
  });

  it("goes off the device with the message, so the lines that look like secrets are taken out of it too, and are not counted as the person's", () => {
    const out = clearTaken(talk("Here is the key:\nsk-test-FAKEFAKEFAKEFAKEFAKE0000\nKeep it safe."));
    expect(out.taken.talks[0]?.said[0]?.reply).toBe("Here is the key:\nKeep it safe.");
    expect(out.dropped).toBe(0);
    expect(out.taken.talks[0]?.said[0]?.text).toBe("ok then");
  });

  it("is gone when it was only such a line, and the message stays", () => {
    const said = clearTaken(talk("sk-test-FAKEFAKEFAKEFAKEFAKE0000")).taken.talks[0]?.said[0];
    expect(said).toEqual({ at: 1, text: "ok then" });
  });
});

describe("the other side's answer to a message", () => {
  const talk = (answer: string) => ({
    service: "chatgpt" as const,
    talks: [{ at: 1, said: [{ at: 1, text: "ok then", answer }] }],
    memory: [],
    messages: 1,
  });

  it("goes off the device with the message, so the lines that look like secrets are taken out of it, and are not counted as the person's", () => {
    // Break: a key the assistant printed sent with its answer.
    const out = clearTaken(talk("Here is your new key:\nsk-test-FAKEFAKEFAKEFAKEFAKE0000\nKeep it safe."));
    expect(out.taken.talks[0]?.said[0]?.answer).toBe("Here is your new key:\nKeep it safe.");
    expect(out.dropped).toBe(0);
  });

  it("is gone when it was only such a line, and the message stays", () => {
    // Break: an answer of nothing but a secret line kept as an empty answer, or the message dropped with it.
    const said = clearTaken(talk("sk-test-FAKEFAKEFAKEFAKEFAKE0000")).taken.talks[0]?.said[0];
    expect(said).toEqual({ at: 1, text: "ok then" });
  });
});
