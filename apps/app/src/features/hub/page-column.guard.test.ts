// The Hub's home ends on a block that must take its inset from the one gutter in ./frame, not pick its own (a block that did once stood flush against the
// window's edge on the wide page). An item's page is one component with a fixed order of sections, and where its source opens it has one door only (./source.ts).
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };
const source = (file: string) => fs.readFileSync(new URL(file, import.meta.url), "utf8");

describe("the block that closes the Hub's home", () => {
  it("takes its side margin from the page's gutter, never a number of its own", () => {
    const parts = source("./parts.tsx");
    const closing = parts.slice(parts.indexOf("export function Audit("), parts.indexOf("/** A shelf's heading"));
    expect(closing).not.toMatch(/wide \? \d+ : \d+/);
    expect(closing).not.toMatch(/(paddingHorizontal|marginHorizontal): (wide|pad)\b|marginHorizontal: \d/);
    expect(closing.match(/useGutter\(\)/g)).toHaveLength(1);
  });

  it("have a gutter of 44 in the wide frame and the app's shared page gutter (16, the same as Tasks and Feed) on a phone", async () => {
    const { gutterFor } = await import("./gutter");
    expect([gutterFor(true), gutterFor(false)]).toEqual([44, 16]);
  });
});

describe("an item's page", () => {
  it("is drawn by the page inside its frame, in one place", () => {
    const page = source("./HubPage.tsx");
    const frame = page.slice(page.indexOf("<HubFrame"), page.indexOf("</HubFrame>"));
    expect(frame).toContain("<HubDetail");
  });

  it("leads with the verb, then Save, then Share, for every kind of entry; Audit and Edit are in its sections, not the buttons", () => {
    const page = source("./HubDetail.tsx");
    const lead = page.slice(page.indexOf("function Lead("), page.indexOf("function Verb("));
    const at = (needle: string) => lead.indexOf(needle);
    expect(at("<Verb entry")).toBeGreaterThan(-1);
    expect(at("<SaveButton")).toBeGreaterThan(at("<Verb entry"));
    expect(at("<ShareButton")).toBeGreaterThan(at("<SaveButton"));
    expect(lead).not.toMatch(/auditThis|editThis/);
    expect(lead).not.toMatch(/entry\.kind === "skill" \? <Pill/);
  });

  it("has no strip of facts, and no 'What it needs' section: what it needs is said in Safety", () => {
    const page = source("./HubDetail.tsx");
    expect(page).not.toMatch(/function Strip\(/);
    expect(page).not.toContain("What it needs");
  });

  it("puts What it does first, Try asking next, then Safety, What's inside, Information and the audited card on a phone", () => {
    const page = source("./HubDetail.tsx");
    const phone = page.slice(page.indexOf("{older}\n        {does}"), page.indexOf("// ── a wide window"));
    const at = (needle: string) => phone.indexOf(needle);
    expect(at("{does}")).toBeGreaterThan(-1);
    for (const [before, after] of [
      ["{does}", "<Preview"],
      ["<Preview", "{safety}"],
      ["{safety}", "{inside}"],
      ["{inside}", "{info}"],
      ["{info}", "<Audit entry"],
    ] as const) {
      expect(at(after), `${after} after ${before}`).toBeGreaterThan(at(before));
    }
  });

  it("shows Safety whole, with nothing to open, and puts the audit in its own card at the foot, never in Safety", () => {
    const card = source("./safety-card.tsx");
    const safety = card.slice(card.indexOf("export function SafetyCard("));
    expect(safety).not.toMatch(/setOpen|Button|footer|auditThis|onToggle|See details/);
    const page = source("./HubDetail.tsx");
    expect(page.match(/<Audit entry=\{entry\} flush \/>/g)).toHaveLength(2);
  });

  it("draws Safety with the one shared card in both layouts, never a card of a kind's own", () => {
    const page = source("./HubDetail.tsx");
    expect(page.match(/<SafetyCard safe=\{safe\} \/>/g)).toHaveLength(2);
    expect(page).not.toMatch(/SafetyPanel|SafeBody|iconOf/);
  });

  it("says Sylo's audit without a link to GitHub, and without anyone having read anything", () => {
    const parts = source("./parts.tsx");
    const audit = parts.slice(parts.indexOf("export function Audit("), parts.indexOf("/** A shelf's heading"));
    expect(audit).not.toMatch(/openSystem|github|sourceLink|seeSource|Linking/i);
    expect(audit).toContain("auditThis(entry)");
  });

  it("draws no code in the app: What's inside is sentences and a link to the source, and no page part reads a body or a code view", () => {
    const sections = source("./detail-sections.tsx");
    const page = source("./HubDetail.tsx");
    for (const text of [sections, page]) {
      expect(text).not.toMatch(/CodeView|DocumentMarkdown|FileBox|isolate\.code\b|entry\.body|\.body\b/);
    }
    expect(sections).toContain("insideLines(entry)");
    expect(sections).toContain("<InsideButtons entry={entry} />");
  });

  it("opens the source's address only where it opens for a person, and the Hub's own full-source page for every other item", () => {
    const sections = source("./detail-sections.tsx");
    const see = sections.slice(sections.indexOf("export const seeSource"), sections.indexOf('/** "See full source": a soft capsule'));
    expect(see).toContain("sourceLink(installedSource(entry, hub))");
    expect(see).toContain('pathname: "/hub/source"');
    expect(sections).not.toMatch(/openSystem\(entry\.source\)/);
  });

  it("starts a chat with an example's own words when its Ask this is pressed", () => {
    const sections = source("./detail-sections.tsx");
    expect(sections).toMatch(/onPress=\{\(\) => toChat\(ask\)\}/);
  });

  it("ends What's inside with the verified copy: the hashes of what the item is made of, folded, and never left out", () => {
    const sections = source("./detail-sections.tsx");
    const inside = sections.slice(sections.indexOf("export function InsideCard("), sections.indexOf("// ──", sections.indexOf("export function InsideCard(")));
    expect(inside).toMatch(/<VerifiedCopy hashes=\{hashes\} \/>/);
    expect(inside).toContain("hashes.length === 0 ? null");
    // the page hands them over from the same data the tests read (safety.ts `hashesOf`), and they stay folded until asked for
    expect(source("./HubDetail.tsx")).toMatch(/hashes=\{safe\.hashes\}/);
    const hashes = sections.slice(sections.indexOf("function VerifiedCopy("), sections.indexOf("/** What changed since"));
    expect(hashes).toContain("useState(false)");
    expect(hashes).toContain("{open ?");
    expect(hashes).toContain("HUB_LINES.verifiedTitle");
  });

  it("lets the arrangement of the wide page depend only on the blocks' natural heights: no block is stretched by it", () => {
    const page = source("./HubDetail.tsx");
    const parts = source("./detail-parts.tsx");
    expect(page).not.toMatch(/flexGrow|grow=|styles\.fill/);
    expect(parts).not.toMatch(/flexGrow|grow\b/);
  });
});

describe("an item's preview", () => {
  it("sets Try asking and a soul's example exchanges in the same card row, wider on a desktop so two and a half show", () => {
    const sections = source("./detail-sections.tsx");
    expect(sections.match(/<CardRow/g)).toHaveLength(2);
    expect(sections).toMatch(/perView=\{2\.5\}/);
    expect(source("./HubDetail.tsx")).toContain("SoulExchanges");
  });

  it("opens an app's pictures in the chat's lightbox, never one of its own", () => {
    const sections = source("./detail-sections.tsx");
    expect(sections).toContain('from "@/features/chat/attachments/Lightbox"');
    expect(sections).toContain("<LocalLightbox");
    expect(sections).not.toMatch(/Modal\b/);
  });

  it("says what an item does in the author's own paragraphs, with no list of icons and no sentence made from its abilities", () => {
    const page = source("./HubDetail.tsx");
    expect(page).toContain("paragraphsOf(entry.description)");
    expect(page).not.toMatch(/ItemRows|abilitiesOf|canLine|describedBy/);
  });
});
