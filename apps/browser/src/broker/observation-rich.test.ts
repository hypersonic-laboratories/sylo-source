import { readObservation } from "@sylo/protocol/box/observation";
import type { RoleWord } from "@sylo/protocol/box/ops";
import { describe, expect, it } from "vitest";
import { roleWordOf } from "./ax.ts";
import { listedNodes, type Page, type PageNode, RefBook, writeObservation } from "./observation.ts";

let keys = 0;

function node(role: RoleWord | undefined, name = "", more: Partial<Omit<PageNode, "role" | "name">> = {}): PageNode {
  keys += 1;
  return { key: `r${keys}`, role, name, states: [], ignored: false, children: [], ...more };
}

function page(children: readonly PageNode[]): Page {
  return {
    title: "Example",
    url: "https://www.example.com/",
    tabs: [{ tab: "t1", current: true, title: "Example", url: "https://www.example.com/" }],
    root: node(undefined, "Example", { children }),
  };
}

const body = (text: string): string[] => text.split("\n").slice(5);
const rich = { layout: "rich" } as const;

function members(): PageNode {
  const row = (name: string, role: string): PageNode =>
    node("row", "", {
      children: [
        node("cell", "", { children: [node("text", name)] }),
        node("cell", "", { children: [node("text", role)] }),
        node("cell", "", { children: [node("button", `Remove ${name}`)] }),
      ],
    });
  return node("table", "Members", {
    children: [node("row", "", { children: [node("header", "Name"), node("header", "Role"), node("header", "")] }), row("Ana", "Admin"), row("Ben", "Viewer")],
  });
}

describe("a rich observation", () => {
  it("writes the same bytes as the plain one for a page with no table, dialog or status, and the plain one never lists the new roles", () => {
    const tree = page([
      node("heading", "Team", { level: 1 }),
      members(),
      node("status", "Saved"),
      node("dialog", "Invite", { children: [node("button", "Send")] }),
    ]);
    const plain = writeObservation(tree, new RefBook());
    expect(body(plain)).toEqual([
      '  heading 1 "Team"',
      '  text "Ana"',
      '  text "Admin"',
      '  e1 button "Remove Ana"',
      '  text "Ben"',
      '  text "Viewer"',
      '  e2 button "Remove Ben"',
      '  dialog "Invite"',
      '    e3 button "Send"',
    ]);
    expect(writeObservation(tree, new RefBook(), {})).toBe(plain);
    const simple = page([node("heading", "Team", { level: 1 }), node("link", "Home")]);
    const text = writeObservation(simple, new RefBook());
    expect(writeObservation(simple, new RefBook(), rich)).toBe(text);
  });

  it("keeps a table as its rows and cells, with no names on the cells that hold only their text", () => {
    const text = writeObservation(page([members()]), new RefBook(), rich);
    expect(body(text)).toEqual([
      '  table "Members"',
      "    row",
      '      header "Name"',
      '      header "Role"',
      "      header",
      "    row",
      "      cell",
      '        text "Ana"',
      "      cell",
      '        text "Admin"',
      "      cell",
      '        e1 button "Remove Ana"',
      "    row",
      "      cell",
      '        text "Ben"',
      "      cell",
      '        text "Viewer"',
      "      cell",
      '        e2 button "Remove Ben"',
    ]);
    expect(readObservation(text).ok).toBe(true);
  });

  it("puts a dialog and a status first, once, and a dialog after 25000 characters is still written", () => {
    const filler = Array.from({ length: 400 }, (_, at) => node("text", `Paragraph ${at} lorem ipsum dolor sit amet consectetur adipiscing elit sed do`));
    const tree = page([
      ...filler,
      node("status", "Saved"),
      node("dialog", "Invite David", { children: [node("textbox", "Email"), node("button", "Send invite")] }),
    ]);
    // Before minor 44 a plain cut drops the tail, the dialog with it; from 44 it keeps the tail (change `eyes-and-hands`).
    const plain = writeObservation(tree, new RefBook(), { minor: 43 });
    expect(plain).not.toContain("Invite David");
    const text = writeObservation(tree, new RefBook(), rich);
    expect(body(text).slice(0, 5)).toEqual([
      '  status "Saved"',
      '  dialog "Invite David"',
      '    e1 textbox "Email"',
      '    e2 button "Send invite"',
      '  text "Paragraph 0 lorem ipsum dolor sit amet consectetur adipiscing elit sed do"',
    ]);
    expect(text.match(/Invite David/g)).toHaveLength(1);
    expect([...text].length).toBeLessThanOrEqual(20_000);
    expect(readObservation(text).ok).toBe(true);
  });

  it("says what a cut left out by group, with the first headings as masked JSON strings cut to 60 code points", () => {
    const long = `Heading ${"word ".repeat(30)}`;
    const filler = Array.from({ length: 400 }, (_, at) => node("text", `Paragraph ${at} lorem ipsum dolor sit amet consectetur adipiscing elit sed do`));
    const tree = page([
      ...filler,
      node("heading", 'Billing "plans"', { level: 2 }),
      node("heading", long, { level: 2 }),
      node("link", "Pricing"),
      node("link", "Docs"),
      node("button", "Upgrade"),
      node("textbox", "Card holder"),
      node("heading", "Card 4111 1111 1111 1111", { level: 2 }),
    ]);
    const text = writeObservation(tree, new RefBook(), rich);
    const lines = text.split("\n");
    const summary = lines.at(-2) ?? "";
    expect(lines.at(-1)).toMatch(/^\[more not shown: \d+ more lines\]$/);
    expect(summary).toMatch(/^\[not shown: 2 link, 1 button, 1 field, \d+ other; headings /u);
    expect(summary).toContain('; headings "Billing \\"plans\\"", "Heading word word');
    expect(summary).not.toContain("4111 1111");
    expect([...text].length).toBeLessThanOrEqual(20_000);
    const read = readObservation(text);
    expect(read.ok && read.observation.cut?.headings.length).toBe(3);
    expect(read.ok && read.observation.cut?.counts).toEqual({ link: 2, button: 1, field: 1, other: expect.any(Number) });
    expect(read.ok && read.observation.cut?.headings.every((heading) => [...heading].length <= 60)).toBe(true);
    // A plain observation of the same page writes no summary.
    expect(writeObservation(tree, new RefBook())).not.toContain("[not shown:");
  });

  it("gives refs only to the lines it keeps, though a node cut off would have been counted", () => {
    const filler = Array.from({ length: 400 }, (_, at) => node("text", `Paragraph ${at} lorem ipsum dolor sit amet consectetur adipiscing elit sed do`));
    const late = node("button", "Late");
    const refs = new RefBook();
    writeObservation(page([...filler, late]), refs, rich);
    expect(refs.peekFor(late.key, 0)).toBe("e1");
    expect(refs.keyOf("e1")).toBeUndefined();
  });

  it("keeps only the section of the heading it names, up to the next heading of the same or higher level", () => {
    const tree = page([
      node("heading", "Overview", { level: 1 }),
      node("text", "Intro"),
      node("heading", "Team members", { level: 2 }),
      node("text", "Ana"),
      node("heading", "Details", { level: 3 }),
      node("button", "Edit"),
      node("heading", "Billing", { level: 2 }),
      node("text", "Invoices"),
    ]);
    expect(body(writeObservation(tree, new RefBook(), { section: "TEAM" }))).toEqual([
      '  heading 2 "Team members"',
      '  text "Ana"',
      '  heading 3 "Details"',
      '  e1 button "Edit"',
    ]);
    expect(body(writeObservation(tree, new RefBook(), { section: "nowhere" }))).toEqual(["  (nothing on the page holds that)"]);
    const inDialog = page([
      node("text", "Before"),
      node("dialog", "Invite", { children: [node("text", "Email"), node("button", "Send")] }),
      node("text", "After"),
    ]);
    expect(body(writeObservation(inDialog, new RefBook(), { section: "invite" }))).toEqual(['  dialog "Invite"', '    text "Email"', '    e1 button "Send"']);
  });

  it("keeps the new roles out of a checkout's read and out of a field's role", () => {
    const tree = page([members(), node("status", "Saved")]).root;
    const roles = listedNodes(tree, new RefBook()).map((each) => each.role);
    expect(roles).toContain("button");
    expect(roles.filter((role) => ["table", "row", "cell", "header", "status"].includes(role))).toEqual([]);
    expect(roleWordOf({ role: { type: "role", value: "cell" }, properties: [{ name: "editable", value: { value: "plaintext" } }] }, { password: false })).toBe(
      "textbox",
    );
    expect(roleWordOf({ role: { type: "role", value: "gridcell" } }, { password: false })).toBe("cell");
    expect(roleWordOf({ role: { type: "role", value: "columnheader" } }, { password: false })).toBe("header");
  });
});
