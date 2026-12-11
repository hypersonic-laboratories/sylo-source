import { APP_TOOLS } from "@sylo/cli/app";
import { readArgs } from "@sylo/cli/app-tool";
import { describe, expect, test } from "vitest";
import { Sanitiser, Unsanitisable } from "./sanitise.ts";

const SECRET = Buffer.alloc(32, 7);
const PAGE = "3f2a9c41-7b1d-4e8a-9c3f-0d4e5f6a7b8c";
// biome-ignore lint/security/noSecrets: a made-up GitHub node id, whose mix of cases and digits is the shape the test keeps.
const NODE_ID = "I_kwDOLmQx8c6EvXrd";

const ISSUES = {
  total_count: 1,
  items: [
    {
      id: 2_215_334_871,
      node_id: NODE_ID,
      number: 41,
      title: "Move the allotment shed",
      state: "open",
      html_url: "https://github.com/ana-gardens/allotment-plans/issues/41",
      repository_url: "https://api.github.com/repos/ana-gardens/allotment-plans",
      ssh_url: "git@github.com:ana-gardens/allotment-plans.git",
      user: { login: "ana-gardens", id: 9_912_345, type: "User", user_view_type: "public" },
      labels: [{ id: 77, name: "weekend", color: "0e8a16", default: false }],
      reactions: { "+1": 2, "-1": 0, total_count: 2 },
      body: "Ask Bruno (bruno.costa@example.invalid) before Saturday.",
      updated_at: "2026-10-21T10:00:00Z",
      author_association: "OWNER",
    },
  ],
};

function sanitised(data: unknown, sanitiser = new Sanitiser(SECRET)): string {
  return JSON.stringify(sanitiser.answer(data));
}

describe("the sanitiser", () => {
  test("replaces every text, address, login, id and link, keeping codes, dates, counts and the shape of each", () => {
    const out = sanitised(ISSUES);
    for (const original of ["allotment", "ana-gardens", "Bruno", "bruno.costa", "Saturday", "weekend", NODE_ID.slice(2), "2215334871", "9912345"]) {
      expect(out, original).not.toContain(original);
    }
    const [item] = (JSON.parse(out) as typeof ISSUES).items;
    expect(item?.title).toBe("Text 1");
    expect(item?.body).toBe("Text 3");
    expect(item?.user.login).toBe("user-1");
    expect(item?.number).toBe(41);
    expect(item?.state).toBe("open");
    expect(item?.updated_at).toBe("2026-10-21T10:00:00Z");
    expect(item?.reactions).toEqual({ "+1": 2, "-1": 0, total_count: 2 });
    expect(String(item?.id)).toMatch(/^[1-9][0-9]{9}$/);
    expect(item?.node_id).toMatch(/^[A-Z]_[a-z]{2}[A-Z]{3}[a-z][A-Z][a-z][0-9][a-z][0-9][A-Z][a-z][A-Z][a-z]{2}$/);
    expect(item?.html_url).toMatch(/^https:\/\/github\.com\/[a-z]{3}-[a-z]{7}\/[a-z]{9}-[a-z]{5}\/issues\/[0-9]{2}$/);
    expect(item?.ssh_url).toMatch(/^https:\/\/example\.com\//);
  });

  test("gives the same original the same stand-in across the answers of a run, so a read names the id a search found", () => {
    const sanitiser = new Sanitiser(SECRET);
    const search = sanitiser.answer({ results: [{ object: "page", id: PAGE, url: `https://www.notion.so/Trip-${PAGE.replaceAll("-", "")}` }] }) as {
      results: { id: string; url: string }[];
    };
    const page = sanitiser.answer({ object: "page_markdown", id: PAGE, markdown: "# Trip\n\nFlights on the 12th." }) as { id: string };
    expect(page.id).toBe(search.results[0]?.id);
    expect(sanitiser.id(PAGE)).toBe(page.id);
    // Still a version 4 UUID, in hex: what the Notion mapper checks an id against.
    expect(page.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-9[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(page.id).not.toBe(PAGE);
    expect(search.results[0]?.url).toMatch(/^https:\/\/www\.notion\.so\/[A-Z][a-z]{3}-[0-9a-f]{32}$/);
  });

  test("makes every address one at example.com, and keeps a due date's plain words", () => {
    const out = sanitised({ owners: [{ emailAddress: "ana@example.invalid", displayName: "Ana Lima" }], due: { string: "every week", date: "2026-10-23" } });
    expect(JSON.parse(out)).toEqual({
      owners: [{ emailAddress: "person-1@example.com", displayName: "Text 1" }],
      due: { string: "every week", date: "2026-10-23" },
    });
  });

  test("renames a Notion page's properties but its title, which are the person's own words", () => {
    const out = JSON.parse(
      sanitised({ properties: { title: { id: "title", type: "title" }, "Packing for Lisbon": { id: "a%3Bc", type: "checkbox", checkbox: true } } }),
    );
    expect(Object.keys(out.properties)).toEqual(["title", "Property 1"]);
    expect(out.properties["Property 1"].checkbox).toBe(true);
  });

  test("replaces a sheet's cells and its name in a range, keeping the cells' place", () => {
    const out = JSON.parse(
      sanitised({
        range: "'Budget 2026'!A1:C2",
        majorDimension: "ROWS",
        values: [
          ["Date", "Rent"],
          ["2026-10-01", 1250.5],
        ],
      }),
    );
    expect(out.range).toBe("Sheet1!A1:C2");
    expect(out.values[0]).toEqual(["Text 1", "Text 2"]);
    expect(out.values[1][1]).not.toBe(1250.5);
    expect(JSON.stringify(out)).not.toContain("Budget");
  });

  test("keeps a file's extension and rewrites every name of a path", () => {
    const out = JSON.parse(
      sanitised({ metadata: { name: "passport scan.pdf", path_display: "/Documents/passport scan.pdf", path_lower: "/documents/passport scan.pdf" } }),
    );
    expect(out.metadata).toEqual({ name: "Text 1.pdf", path_display: "/Text 2/Text 1.pdf", path_lower: "/text 3/text 1.pdf" });
  });

  test("refuses a string under a member it doesn't know, naming where and never the value", () => {
    const sanitiser = new Sanitiser(SECRET);
    expect(() => sanitiser.answer({ items: [{ id: "a1", nickname: "Nana" }] })).toThrow(Unsanitisable);
    expect(() => sanitiser.answer({ items: [{ id: "a1", nickname: "Nana" }] })).toThrow(/^\$\.items\[0\]\.nickname: a string under a member/);
    expect(() => sanitiser.answer({ items: [{ id: "a1", nickname: "Nana" }] })).not.toThrow(/Nana/);
  });

  test("refuses a value that isn't what its member's name says, and a member named like content", () => {
    const sanitiser = new Sanitiser(SECRET);
    expect(() => sanitiser.answer({ last_edited_time: "yesterday" })).toThrow(/a date, but isn't one/);
    expect(() => sanitiser.answer({ status: "ana@example.invalid" })).toThrow(/a code, but isn't one/);
    expect(() => sanitiser.answer({ "My trip": { id: "x" } })).toThrow(/isn't one an API would use/);
    expect(() => sanitiser.answer({ size: "large" })).toThrow(/a number, but isn't one/);
    expect(() => sanitiser.answer("loose text")).toThrow(/outside any member/);
  });

  test("refuses an answer an original survives in, as when an id is also a text", () => {
    const sanitiser = new Sanitiser(SECRET);
    expect(() => sanitiser.answer({ id: "20261022", size: "20261022" })).toThrow(/an original value is still in the result/);
    // An id that is also a code of the API's own, as Notion's title property's is, isn't the person's.
    expect(() => sanitiser.answer({ properties: { title: { id: "title", type: "title" } } })).not.toThrow();
  });

  test("gives answers the mappers still read, in words of the stand-ins", () => {
    const tool = APP_TOOLS.flatMap((set) => set.tools).find((each) => each.name === "github.search");
    expect(tool).toBeDefined();
    if (tool === undefined) {
      return;
    }
    const words = tool.map(new Sanitiser(SECRET).answer(ISSUES), readArgs(tool, ["query=is:issue"]), {});
    expect(words).toContain("Text 1");
    expect(words).toContain("by user-1");
    expect(words).not.toMatch(/allotment|Bruno|ana-gardens/);
  });
});
