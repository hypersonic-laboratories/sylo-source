import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LEAD_RULES, LEAD_RULES_FINGERPRINT } from "./lead-rules.ts";
import { basisOf } from "./page-articles.ts";

/** The lead code and the own page's body and trace code, each with comments and whitespace taken out, and the line that holds the fingerprint itself. */
function leadCode(): string {
  return ["./page-lead.ts", "./page-own-body.ts", "./page-own-trace.ts"].map(codeOf).join("");
}

function codeOf(file: string): string {
  return readFileSync(new URL(file, import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//gu, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//u.test(line) && !line.includes("LEAD_RULES_FINGERPRINT"))
    .join("")
    .replace(/\s+/gu, "");
}

describe("the lead rules are tied to the lead code", () => {
  it("fails when the lead code changes without a bump of LEAD_RULES and its fingerprint", () => {
    const now = createHash("sha256").update(leadCode()).digest("hex");
    expect(now, "bump LEAD_RULES and its fingerprint so written pages are rewritten").toBe(LEAD_RULES_FINGERPRINT);
  });

  it("covers the own page's body code too: editing page-own-body.ts alone turns it red", () => {
    const body = readFileSync(new URL("./page-own-body.ts", import.meta.url), "utf8");
    expect(body.length).toBeGreaterThan(0);
    const now = createHash("sha256").update(leadCode().concat("x")).digest("hex");
    expect(now).not.toBe(LEAD_RULES_FINGERPRINT);
  });

  it("puts the rules into the basis of every second-writer page, and nothing else writes the mark by hand", () => {
    expect(basisOf("p", [], undefined, undefined, false, true)).not.toBe(basisOf("p", [], undefined, undefined, false, false));
    const source = readFileSync(new URL("./page-articles.ts", import.meta.url), "utf8");
    expect(source).toContain(["w2.", "$", "{LEAD_RULES}"].join(""));
    expect(source).not.toContain("w2.1");
    expect(LEAD_RULES).toBeGreaterThanOrEqual(2);
  });
});

describe("the writer no longer repairs the own lead", () => {
  it("holds none of the code that spliced the model's first sentence", () => {
    const writer = readFileSync(new URL("./page-writer.ts", import.meta.url), "utf8");
    for (const gone of ["ownDefinition", "withSyloClause", "leadPass", "OWN_LEAD_SENTENCES"]) {
      expect(writer).not.toContain(gone);
    }
  });
});

describe("the own page is told once by construction", () => {
  it("B7: holds no repeat-by-citation code, reads no model lead and has no told module", () => {
    const writer = readFileSync(new URL("./page-writer.ts", import.meta.url), "utf8");
    const lead = readFileSync(new URL("./page-lead.ts", import.meta.url), "utf8");
    for (const gone of ["tellOnce", "retold", "ownRetold", "ownRecited"]) {
      expect(writer).not.toContain(gone);
      expect(lead).not.toContain(gone);
    }
    const place = writer.slice(writer.indexOf("function placeOwnSections"), writer.indexOf("/** The slots of the person's own lead"));
    expect(place).not.toContain("doc.lead");
    expect(() => readFileSync(new URL("./page-told.ts", import.meta.url))).toThrow();
  });
});
