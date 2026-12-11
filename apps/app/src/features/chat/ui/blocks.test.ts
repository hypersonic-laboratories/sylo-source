import { slugify } from "@sylo/mepedia/address";
import type { UiAction } from "@sylo/protocol/client/ui";
import { describe, expect, it } from "vitest";

import {
  blockSpans,
  changeDirection,
  chartGeometry,
  chartLabel,
  chartLabelWidths,
  formatValue,
  hasUiBlock,
  labelledPoints,
  mapsUrl,
  messageParts,
  nestedIndex,
  nodeLabel,
  PEEK_DIM,
  pageIdFor,
  pendingShapes,
  pinnedWidth,
  positionThumb,
  READ_EVERY_MS,
  readAgainIn,
  readableWords,
  readBlock,
  shapeOf,
  spends,
  tableLabel,
  tableLayout,
  tableRowLabels,
  tapFor,
  tapHint,
  tileBleed,
  tileColumns,
  tileLineMask,
  tilePeekOpacity,
  timelineStacks,
  urlParts,
  withoutFenceStart,
  wordsBeforeBlock,
} from "./blocks";

const BLOCK = [
  "root = Stack([t, b])",
  't = Table([["", "Ryanair FR812", "easyJet U2 8541"], ["Departs", "06:40 STN", "09:15 LGW"], ["Price", "£48", "£61"]])',
  'b = Buttons([Button("Hold easyJet"), Button("Other days")])',
].join("\n");
const REPLY = `easyJet works out cheaper once you add a bag.\n\`\`\`sylo-ui\n${BLOCK}\n\`\`\`\nWant me to hold it?`;

describe("messageParts", () => {
  it("splits a reply into its words and its block, in order", () => {
    expect(messageParts(REPLY)).toEqual([
      { kind: "text", text: "easyJet works out cheaper once you add a bag." },
      { kind: "ui", body: BLOCK, open: false },
      { kind: "text", text: "Want me to hold it?" },
    ]);
  });

  it("keeps a reply without a block as one part, and a block alone as one part", () => {
    expect(messageParts("Just words.")).toEqual([{ kind: "text", text: "Just words." }]);
    expect(messageParts(`\`\`\`sylo-ui\n${BLOCK}\n\`\`\``)).toEqual([{ kind: "ui", body: BLOCK, open: false }]);
  });

  it("reads a block still being written as open", () => {
    const parts = messageParts("Here.\n```sylo-ui\nroot = Stack([t])\nt = Tab", true);
    expect(parts.at(-1)).toEqual({ kind: "ui", body: "root = Stack([t])\nt = Tab", open: true });
  });

  it("never mistakes code the person asked for for a block", () => {
    const code = "Here it is:\n```ts\nconst a = 1;\n```";
    expect(messageParts(code)).toEqual([{ kind: "text", text: code }]);
    expect(hasUiBlock(code)).toBe(false);
    expect(hasUiBlock(REPLY)).toBe(true);
  });
});

describe("withoutFenceStart", () => {
  it("holds back a last line that may still become a block's fence while streaming", () => {
    expect(withoutFenceStart("Cheaper with a bag.\n```")).toBe("Cheaper with a bag.\n");
    expect(withoutFenceStart("Cheaper with a bag.\n```syl")).toBe("Cheaper with a bag.\n");
    // the reply's last words keep their end: a trailing break or space says the last word is whole
    expect(messageParts("Cheaper with a bag.\n```syl", true)).toEqual([{ kind: "text", text: "Cheaper with a bag.\n" }]);
  });

  it("leaves every other text as it is: a code fence of another language, a fence that closes a block, words", () => {
    expect(withoutFenceStart("Here:\n```python")).toBe("Here:\n```python");
    const closing = "```sylo-ui\nroot = Stack([t])\n```";
    expect(withoutFenceStart(closing)).toBe(closing);
    expect(withoutFenceStart("Plain words")).toBe("Plain words");
  });

  it("is only used while streaming: a finished reply is read as written", () => {
    expect(messageParts("Words\n```", false)).toEqual([{ kind: "text", text: "Words\n```" }]);
  });

  it("holds back a block's opening tag too, whole or half written, so it is never a frame of words", () => {
    for (const last of ["<", "<sy", "<sylo", "<sylo ui", "<sylo ui sh", "<sylo ui show", "<sylo ui show>", "<sylo-ui>", "  <SYLO UI SHOW>"]) {
      expect(withoutFenceStart(`Two from you:\n${last}`)).toBe("Two from you:\n");
    }
    expect(messageParts("Two from you:\n<sylo ui sh", true)).toEqual([{ kind: "text", text: "Two from you:\n" }]);
    // other markup, a tag that closes a block, and a tag in the middle of a line are words
    expect(withoutFenceStart("Use <b")).toBe("Use <b");
    expect(withoutFenceStart("Here:\n<div>")).toBe("Here:\n<div>");
    expect(withoutFenceStart("<sylo ui show>\nroot = Stack([t])\n</sylo>")).toBe("<sylo ui show>\nroot = Stack([t])\n</sylo>");
  });
});

describe("wordsBeforeBlock", () => {
  it("stops the live words where a block starts, in a fence or between tags, so its statements are never a bubble", () => {
    expect(wordsBeforeBlock('Two from you:\n<sylo ui show>\nroot = Stack([c])\nc = Checklist("To do",')).toBe("Two from you:\n");
    expect(wordsBeforeBlock("Two from you:\n```sylo-ui\nroot = Stack([c])\nc = Check")).toBe("Two from you:\n");
    // the tag alone, and the first half-written statements: never a frame of the tag as words
    for (const soFar of ["Two from you:\n<sylo ui show>\n", "Two from you:\n<sylo ui show>\nro", "Two from you:\n<sylo ui show>\nroot = St"]) {
      expect(wordsBeforeBlock(soFar)).toBe("Two from you:\n");
    }
    expect(wordsBeforeBlock('Two from you:\n```\nroot = Stack([c])\nc = Checklist("To do", ["a"])')).toBe("Two from you:\n");
  });

  it("holds back a line that may open one, and leaves every other text as it is", () => {
    expect(wordsBeforeBlock("Two from you:\n<sylo ui")).toBe("Two from you:\n");
    expect(wordsBeforeBlock("Two from you:\n```syl")).toBe("Two from you:\n");
    expect(wordsBeforeBlock("Just words, and a `code` mark.")).toBe("Just words, and a `code` mark.");
    expect(wordsBeforeBlock("Here:\n```ts\nconst a = 1;\n```")).toBe("Here:\n```ts\nconst a = 1;\n```");
  });
});

describe("a table the model fenced under our name", () => {
  // owner-asks-9: a code box labelled "sylo" of pipes, in two replies. The table is words and draws as a table, whole or streaming.
  const table = "| When | What it's like |\n|---|---|\n| Jun | Warm and lively |";
  const reply = `Late spring or early autumn.\n\n\`\`\`sylo\n${table}\n\`\`\`\n\nWant me to watch prices?`;

  it("is drawn as words, with no fence and no block, once the reply is whole", () => {
    expect(readableWords(reply, false)).toBe(`Late spring or early autumn.\n\n${table}\n\nWant me to watch prices?`);
    expect(hasUiBlock(reply)).toBe(false);
  });

  it("is words from its first pipe while the reply streams, never a code box for a frame", () => {
    expect(readableWords("Late spring.\n\n```sylo\n| When | Wha", true)).toBe("Late spring.\n\n| When | Wha");
    expect(wordsBeforeBlock("Late spring.\n\n```sylo\n| When | Wha")).toBe("Late spring.\n\n| When | Wha");
    // a fence that has only just opened is still held back
    expect(readableWords("Late spring.\n\n```syl", true)).toBe("Late spring.\n\n");
  });

  it("lays out around a block as the words they are, and leaves code alone", () => {
    const withBlock = `${reply}\n\`\`\`sylo-ui\n${BLOCK}\n\`\`\``;
    expect(messageParts(withBlock).map((part) => part.kind)).toEqual(["text", "ui"]);
    expect(JSON.stringify(messageParts(withBlock))).not.toContain("```sylo\\n|");
    expect(readableWords("Run:\n```sylo\nsylo mail list\n```", false)).toBe("Run:\n```sylo\nsylo mail list\n```");
  });
});

describe("a block written between tags", () => {
  const tagged = 'Two from you:\n<sylo ui show>\nroot = Stack([c])\nc = Checklist("To do", ["Buy oat milk", "Call the plumber"])\n</sylo>\nWant more?';

  it("is a block of the reply, drawn full width, with the tags nowhere in its words", () => {
    const parts = messageParts(tagged);
    expect(parts.map((part) => part.kind)).toEqual(["text", "ui", "text"]);
    expect(JSON.stringify(parts)).not.toContain("<sylo");
    expect(hasUiBlock(tagged)).toBe(true);
    // and while it streams
    expect(messageParts(tagged.slice(0, tagged.indexOf("Call")), true).map((part) => part.kind)).toEqual(["text", "ui"]);
    expect(JSON.stringify(messageParts(tagged.slice(0, tagged.indexOf("Call")), true))).not.toContain("<sylo");
  });
});

describe("reading a block", () => {
  it("draws the shell as soon as the root arrives, its unwritten children pending", () => {
    const reading = readBlock('root = Stack([t, b])\nt = Table([["a", "b"], ["1", "2"]])\nb = Butt', true);
    expect(reading.kind).toBe("ui");
    if (reading.kind !== "ui") return;
    expect(reading.root.children.map((c) => c.type)).toEqual(["Table", "Pending"]);
  });

  it("waits for a root, and turns a finished block with no root into its text", () => {
    expect(readBlock('t = Table([["a"], ["1"]])', true)).toEqual({ kind: "waiting" });
    expect(readBlock('t = Table([["a"], ["1"]])', false).kind).toBe("text");
  });

  it("reads again at most once every 80 ms", () => {
    expect(READ_EVERY_MS).toBe(80);
    expect(readAgainIn(1000, 1000)).toBe(80);
    expect(readAgainIn(1000, 1050)).toBe(30);
    expect(readAgainIn(1000, 1200)).toBe(0);
    // a clock that went back never waits longer than one interval
    expect(readAgainIn(1000, 900)).toBe(80);
  });
});

describe("pendingShapes", () => {
  it("names the component each child's statement is starting, for its skeleton", () => {
    expect(pendingShapes("root = Stack([t, o, b])\nt = Table([[\nb = Butt")).toEqual(["Table", undefined, undefined]);
    expect(pendingShapes('root = Stack([t, b])\nt = Table([["a"]])\nb = Buttons([Button("x')).toEqual(["Table", "Buttons"]);
  });

  it("names Fares and Stays, so a block of picks is drawn in their shape while it is written", () => {
    expect(pendingShapes('root = Stack([f, s])\nf = Fares([Fare("JetBlue", "SFO"\ns = Stays([Stay(')).toEqual(["Fares", "Stays"]);
  });

  it("knows nothing of a root written some other way, or of a name that isn't a component", () => {
    expect(pendingShapes("root = Stack(items)")).toEqual([]);
    expect(pendingShapes('root = Stack([Table([["a"]])])')).toEqual([]);
    expect(pendingShapes("root = Stack([x])\nx = Weather(1)")).toEqual([undefined]);
  });

  it("is used only when the root's children line up with its names", () => {
    expect(shapeOf(["Table", "Buttons"], [{ type: "Pending" }, { type: "Pending" }], 1)).toBe("Buttons");
    expect(shapeOf(["Table", "Buttons"], [{ type: "Pending" }], 0)).toBeUndefined();
  });
});

describe("tapFor", () => {
  const device = {
    pageId: (address: string) => (address === "person/ana-souza" ? "p-17" : undefined),
    hasThing: (id: string) => id === "run_42",
  };
  const tap = (action: UiAction) => tapFor(action, device);

  it("sends exactly the words shown, and spends the block", () => {
    const sent = tap({ kind: "reply", text: "Hold easyJet" });
    expect(sent).toEqual({ kind: "send", text: "Hold easyJet" });
    expect(spends(sent)).toBe(true);
  });

  it("puts a draft in the composer without sending, and doesn't spend the block", () => {
    const draft = tap({ kind: "draft", text: "Book the 09:15 for Friday" });
    expect(draft).toEqual({ kind: "draft", text: "Book the 09:15 for Friday" });
    expect(spends(draft)).toBe(false);
  });

  it("opens a page or a thing only when this device has it", () => {
    expect(tap({ kind: "open", target: "page", id: "person/ana-souza" })).toEqual({ kind: "navigate", href: "/mepedia/p-17" });
    expect(tap({ kind: "open", target: "page", id: "person/someone-else" })).toEqual({ kind: "unavailable" });
    expect(tap({ kind: "open", target: "thing", id: "run_42" })).toEqual({ kind: "navigate", href: "/things/run_42" });
    expect(tap({ kind: "open", target: "thing", id: "run_43" })).toEqual({ kind: "unavailable" });
    expect(tapFor({ kind: "open", target: "thing", id: "run_42" })).toEqual({ kind: "unavailable" });
  });

  it("asks before any web page, and checks the link again whatever the reading said", () => {
    expect(tap({ kind: "open_url", url: "https://www.timeout.com/lisbon", host: "www.timeout.com" })).toEqual({
      kind: "confirm",
      url: "https://www.timeout.com/lisbon",
      host: "www.timeout.com",
    });
    for (const url of ["http://example.com", "javascript:alert(1)", "https://127.0.0.1/x", "https://user:pw@example.com", "sylo://x", "https://localhost/"]) {
      expect(tap({ kind: "open_url", url, host: "example.com" })).toEqual({ kind: "unavailable" });
    }
  });

  it("says where each tap goes", () => {
    expect(tapHint({ kind: "send", text: "x" })).toMatch(/message/);
    expect(tapHint({ kind: "confirm", url: "https://a.com", host: "a.com" })).toContain("a.com");
    expect(tapHint({ kind: "navigate", href: "/things/x" })).toContain("Tasks");
    expect(tapHint({ kind: "unavailable" })).toBeTruthy();
  });
});

describe("pageIdFor", () => {
  const pages = [
    { id: "p-1", kind: "person", name: "Ana Souza" },
    { id: "p-2", kind: "place", name: "Casa Lume" },
  ];
  it("finds a page by its address, as the address is made from its kind and name", () => {
    expect(pageIdFor("person/ana-souza", pages, slugify)).toBe("p-1");
    expect(pageIdFor("place/casa-lume", pages, slugify)).toBe("p-2");
    expect(pageIdFor("person/casa-lume", pages, slugify)).toBeUndefined();
    expect(pageIdFor("person", pages, slugify)).toBeUndefined();
  });
});

describe("links", () => {
  it("searches Apple Maps on Apple devices and Google Maps elsewhere, both https", () => {
    expect(mapsUrl("Casa Lume", "Rua da Rosa 12, Lisbon", "ios")).toBe("https://maps.apple.com/?q=Casa%20Lume%2C%20Rua%20da%20Rosa%2012%2C%20Lisbon");
    expect(mapsUrl("Casa Lume", "Rua da Rosa 12", "web")).toBe("https://www.google.com/maps/search/?api=1&query=Casa%20Lume%2C%20Rua%20da%20Rosa%2012");
    expect(tapFor({ kind: "open_url", url: mapsUrl("A", "B", "android"), host: "" }).kind).toBe("confirm");
  });

  it("shows a link whole with its host apart", () => {
    expect(urlParts("https://www.TimeOut.com/lisbon?x=1")).toEqual({ before: "https://", host: "www.TimeOut.com", after: "/lisbon?x=1" });
    expect(urlParts("http://bad.example")).toEqual({ before: "", host: "", after: "http://bad.example" });
  });
});

describe("a scrolling table's first column and position bar", () => {
  it("is as wide as its widest text really draws, with the padding and a point, so a time never breaks in the middle", () => {
    // "12:20-3:20pm" measured at 84.2 pt, 28 pt of padding (16 + 12): 85 + 28 + 1
    expect(pinnedWidth(84.2, 124, 360, 28, 60)).toBe(114);
    // wider than the estimate says: the measure wins, which is the point (the estimate wrapped "11am-3:30pm")
    expect(pinnedWidth(104, 124, 360, 28, 60)).toBeGreaterThan(124);
    // not yet measured: the estimate
    expect(pinnedWidth(0, 124, 360, 28, 60)).toBe(124);
  });

  it("is held to its share of the card so the rest keeps room to move, never under its longest word", () => {
    expect(pinnedWidth(400, 124, 360, 28, 60)).toBe(162);
    expect(pinnedWidth(400, 124, 360, 28, 200)).toBe(200);
  });

  it("shows how much of the table the card holds and where it is, thumb inside track", () => {
    // a card of 270 pt over 540 pt of table: half the track, at the start, in the middle, at the end
    expect(positionThumb(240, 270, 540, 0)).toEqual({ width: 120, start: 0 });
    expect(positionThumb(240, 270, 540, 135)).toEqual({ width: 120, start: 60 });
    expect(positionThumb(240, 270, 540, 270)).toEqual({ width: 120, start: 120 });
    // overscroll and a bounce stay inside the track
    expect(positionThumb(240, 270, 540, -30).start).toBe(0);
    expect(positionThumb(240, 270, 540, 400).start).toBe(120);
    // a very long table keeps a thumb big enough to see
    expect(positionThumb(240, 270, 5400, 0).width).toBe(24);
    // nothing to scroll: the whole track
    expect(positionThumb(240, 270, 270, 0)).toEqual({ width: 240, start: 0 });
  });
});

describe("tables", () => {
  const header = ["", "Ryanair FR812", "easyJet U2 8541"];
  const rows = [
    ["Departs", "06:40 STN", "09:15 LGW"],
    ["Price", "£48", "£61"],
  ];

  it("shares the width when every column fits, and scrolls with its first column held when not", () => {
    expect(tableLayout(header, rows, 340).mode).toBe("fit");
    const wide = ["", "One", "Two", "Three", "Four", "Five"];
    const wideRows = [["Departure time", "06:40 Stansted", "09:15 Gatwick", "11:05 Luton", "14:30 Heathrow", "18:45 City"]];
    expect(tableLayout(wide, wideRows, 340).mode).toBe("scroll");
    expect(tableLayout(wide, wideRows, 1200).mode).toBe("fit");
  });

  it("holds a first column of short times whole, so '11am-3:30pm' never breaks in the middle", () => {
    const head = ["Time", "What", "Where"];
    const body = [
      ["11am-3:30pm", "Sandcastle classic with food trucks", "Ocean Beach"],
      ["12:20-3:20pm", "Docent-led hike, carpool from campus", "Stanford"],
      ["8pm", "Blues and soul", "Fox Theater"],
    ];
    const layout = tableLayout(head, body, 340);
    // 12 characters at about 9.8 pt a digit, with the edge padding: wider than its longest word was estimated before
    expect(layout.min[0]).toBeGreaterThan(130);
    expect(layout.natural[0]).toBeGreaterThanOrEqual(layout.min[0] ?? 0);
    // a first column of longer names keeps wrapping at its words
    expect(tableLayout(["", "A"], [["Cervejaria Ramiro de Lisboa", "x"]], 340).min[0]).toBeLessThan(150);
    // only the first column holds its cells whole
    expect(tableLayout(["", "A"], [["x", "11am-3:30pm sandcastle"]], 340).min[1]).toBeLessThan(150);
  });

  it("sizes every column to hold its longest word, so a weekday never breaks in the middle of a four-column table", () => {
    const head = ["Date", "Day", "Holiday", "Where"];
    const body = [
      ["6 January 2027", "Wednesday", "Epiphany", "Nationwide"],
      ["25 December 2026", "Friday", "Christmas Day", "Nationwide"],
    ];
    const layout = tableLayout(head, body, 1000);
    // "Wednesday" draws about 82 pt wide at the cell text size; the column is that plus its two paddings
    expect(layout.min[1]).toBeGreaterThanOrEqual(82 + 24);
    // a long word is held to its own width, not clipped to a 120 pt cap
    expect(tableLayout(["A", "B"], [["x", "Internationalization"]], 1000).min[1]).toBeGreaterThanOrEqual(150);
  });

  it("reads each row with its column headers, and the table with its shape", () => {
    expect(tableRowLabels(header, rows)).toEqual([
      "Departs, Ryanair FR812: 06:40 STN, easyJet U2 8541: 09:15 LGW",
      "Price, Ryanair FR812: £48, easyJet U2 8541: £61",
    ]);
    expect(tableRowLabels(["", ""], [["Bag", "included"]])).toEqual(["Bag, included"]);
    expect(tableLabel(header, 2, "Friday flights")).toBe("Friday flights. Table: 2 rows, 3 columns. Ryanair FR812, easyJet U2 8541");
  });
});

describe("charts", () => {
  it("draws bars from a zero baseline, never floating, negative ones below it", () => {
    const { marks, baseline } = chartGeometry("bar", [10, 20, -10], 300, 120);
    expect(baseline).toBeCloseTo(80);
    expect(marks[1]?.y).toBeCloseTo(0);
    expect(marks[1]?.height).toBeCloseTo(80);
    expect(marks[2]?.y).toBeCloseTo(80);
    expect(marks[2]?.height).toBeCloseTo(40);
    expect(marks.every((m) => m.x >= 0 && m.x + m.width <= 300)).toBe(true);
  });

  // nothing to scale by: the hairline is where a bar of zero stands, the foot, as on a chart with values (a week with no spend)
  it("draws an all-zero bar chart's baseline at the foot, not the top, and an all-negative one's at the top", () => {
    const zero = chartGeometry("bar", [0, 0, 0], 300, 120);
    expect(zero.baseline).toBe(120);
    expect(zero.marks.every((m) => m.y === 120 && m.height === 0)).toBe(true);
    expect(chartGeometry("bar", [0, Number.NaN], 300, 120).baseline).toBe(120);
    expect(chartGeometry("bar", [-5, -10], 300, 120).baseline).toBe(0);
  });

  it("puts a line's points across the whole width", () => {
    const { marks, baseline } = chartGeometry("line", [8200, 9100, 11250], 200, 100);
    expect(marks.map((m) => m.x)).toEqual([0, 100, 200]);
    // its own range, with air: the highest point near the top, the lowest near the foot, never on the edges
    expect(marks[2]?.y).toBeGreaterThan(5);
    expect(marks[2]?.y).toBeLessThan(20);
    expect(marks[0]?.y).toBeGreaterThan(80);
    expect(marks[0]?.y).toBeLessThan(95);
    expect(baseline).toBe(100);
    expect(chartGeometry("line", [5], 200, 100).marks[0]?.x).toBe(100);
    expect(chartGeometry("bar", [], 200, 100).marks).toEqual([]);
  });

  // The labels under a chart sit in a row: a line's points are spread from end to end (inside the box by their radius), not centred in equal
  // slots, so equal slots put the middle labels off their points (10 pt on a 300 pt chart of four).
  it("sets each middle label of a line chart under its point, the first and last at the ends, and a bar chart's under its bar", () => {
    const inset = 6;
    for (const n of [2, 3, 4, 7]) {
      const values = Array.from({ length: n }, (_, i) => i + 1);
      const points = chartGeometry("line", values, 300 - inset * 2, 100).marks.map((m) => inset + m.x);
      const widths = chartLabelWidths("line", n, 300, inset);
      expect(widths.reduce((sum, w) => sum + w, 0)).toBeCloseTo(300);
      const starts = widths.map((_, i) => widths.slice(0, i).reduce((sum, w) => sum + w, 0));
      for (let i = 1; i < n - 1; i++) expect(starts[i]! + widths[i]! / 2).toBeCloseTo(points[i]!);
    }
    const bars = chartGeometry("bar", [1, 2, 3, 4], 300, 100).marks.map((m) => m.x + m.width / 2);
    const widths = chartLabelWidths("bar", 4, 300, 0);
    bars.forEach((centre, i) => expect(widths[i]! * i + widths[i]! / 2).toBeCloseTo(centre));
    expect(chartLabelWidths("line", 1, 300, inset)).toEqual([300]);
    expect(chartLabelWidths("line", 0, 300, inset)).toEqual([]);
    expect(chartLabelWidths("line", 3, 0, inset)).toEqual([0, 0, 0]);
  });

  it("prints every value on a short chart, and only the first, last and highest on a long one", () => {
    expect([...labelledPoints([1, 2, 3])]).toEqual([0, 1, 2]);
    expect([...labelledPoints([1, 9, 3, 4, 5, 6, 7, 2])].sort()).toEqual([0, 1, 7]);
  });

  it("reads as the table it draws", () => {
    expect(chartLabel("bar", ["Mon", "Tue"], [12, 30.5], "Spend this week")).toBe("Bar chart, Spend this week. Mon 12, Tue 30.5");
    expect(formatValue(1234.5)).toBe("1,235");
    expect(formatValue(-3)).toBe("−3");
    expect(formatValue(0.125)).toBe("0.13");
  });
});

describe("tileColumns", () => {
  it("fills the row with equal cells when they all fit, else even rows of two, else scrolls or stacks", () => {
    expect(tileColumns(2, 398, 148, 8, "scroll")).toBe(2);
    expect(tileColumns(3, 398, 112, 8, "stack")).toBe(3);
    expect(tileColumns(3, 398, 148, 8, "scroll")).toBe("scroll");
    expect(tileColumns(4, 398, 148, 8, "scroll")).toBe(2);
    expect(tileColumns(4, 398, 112, 8, "stack")).toBe(2);
    expect(tileColumns(3, 398, 148, 8, "stack")).toBe(1);
    // at the largest text two no longer fit side by side: one to a row, never a sideways line
    expect(tileColumns(2, 398, 260, 8, "scroll")).toBe(1);
    expect(tileColumns(6, 1100, 148, 8, "scroll")).toBe(6);
  });
});

describe("words and layout", () => {
  it("reads a stat's change for its direction only", () => {
    expect(changeDirection("+12%")).toBe("up");
    expect(changeDirection("−3%")).toBe("down");
    expect(changeDirection("-£40")).toBe("down");
    expect(changeDirection("same as last week")).toBe("none");
  });

  it("stacks a timeline's time over its title at large text, in a narrow room or for a long time", () => {
    expect(timelineStacks(["09:00", "13:30"], 1, 340)).toBe(false);
    expect(timelineStacks(["09:00"], 1.6, 340)).toBe(true);
    expect(timelineStacks(["Friday evening"], 1, 340)).toBe(true);
    expect(timelineStacks(["09:00"], 1, 220)).toBe(true);
  });

  it("labels each component from its own words", () => {
    expect(nodeLabel({ type: "Place", name: "Casa Lume", address: "Rua da Rosa 12", note: "Book ahead" })).toBe("Casa Lume, Rua da Rosa 12, Book ahead");
    expect(nodeLabel({ type: "Flight", airline: "easyJet", number: "U2 8541", from: "LGW", to: "LIS", departs: "09:15", arrives: "12:05", price: "£61" })).toBe(
      "easyJet U2 8541, leaves LGW at 09:15, arrives LIS at 12:05, £61",
    );
    expect(nodeLabel({ type: "Stats", stats: [{ label: "Spent", value: "£412", change: "+12%" }] })).toBe("Spent: £412, +12%");
    expect(nodeLabel({ type: "Link", url: "https://a.com", host: "a.com", title: "A" })).toBe("A, a.com");
    expect(nodeLabel({ type: "Buttons", buttons: [] })).toBeUndefined();
  });
});

describe("the places a block's choices and checklists are keyed by", () => {
  it("never give a child of a Stack the place of one of the root's children, so one tap never marks two rows of choices", () => {
    // root = Stack([g, b]); g = Stack([Buttons(Yes, No)]); b = Buttons(Morning, Evening): Yes is under the root's first child, Morning its second
    expect(nestedIndex(0, 0)).not.toBe(1);
    const root = Array.from({ length: 40 }, (_, i) => i);
    const nested = root.flatMap((parent) => root.map((at) => nestedIndex(parent, at)));
    expect(new Set([...root, ...nested]).size).toBe(root.length + nested.length);
  });
});

describe("blockSpans: a block's words with their links", () => {
  const LONG = "https://vinassessment.com/vehicle/2024-Tesla-Model-Y-Long-Range-AWD/5YJYGDEEXRA239340";

  it("makes a web address in a cell a link, shortened, and keeps the address whole", () => {
    const spans = blockSpans(LONG, 28);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.href).toBe(LONG);
    expect([...(spans[0]?.text ?? "")].length).toBeLessThanOrEqual(28);
  });

  it("finds a link among words, and leaves the words around it alone", () => {
    expect(blockSpans("Ask at https://example.com/menu, then order")).toEqual([
      { text: "Ask at ", bold: false },
      { text: "https://example.com/menu", bold: false, href: "https://example.com/menu" },
      { text: ", then order", bold: false },
    ]);
  });

  it("keeps only what the ask can show: https and a domain name, nothing a tap here could dial or send", () => {
    expect(blockSpans("call 555-123-4567")).toEqual([{ text: "call 555-123-4567", bold: false }]);
    expect(blockSpans("http://example.com/a")).toEqual([{ text: "http://example.com/a", bold: false }]);
    expect(blockSpans("[go](https://user:pw@example.com/)")).toEqual([{ text: "go", bold: false }]);
    expect(blockSpans("https://example.com:8443/a").every((s) => s.href === undefined)).toBe(true);
  });

  it("reads no Markdown but a written link: asterisks in a figure stay", () => {
    expect(blockSpans("2 * 3 * 4 and *b*")).toEqual([{ text: "2 * 3 * 4 and *b*", bold: false }]);
  });
});

describe("tileBleed", () => {
  it("reaches the screen's edge when it is near, a phone's margin or the room a reply leaves on its right", () => {
    expect(tileBleed(16, 16)).toBe(16);
    expect(tileBleed(44, 16)).toBe(44);
    expect(tileBleed(0, 16)).toBe(0);
  });
  it("keeps its bleed when the edge is far (a desktop pane), unknown, or past the screen", () => {
    expect(tileBleed(300, 16)).toBe(16);
    expect(tileBleed(undefined, 16)).toBe(16);
    expect(tileBleed(-4, 16)).toBe(16);
    expect(tileBleed(Number.NaN, 16)).toBe(16);
  });
});

describe("tileLineMask", () => {
  it("fades only the edges that have more beyond them", () => {
    expect(tileLineMask(false, false)).toBeUndefined();
    expect(tileLineMask(false, true, 36)).toBe(
      "linear-gradient(to right, #000 0px, #000 calc(100% - 36px), rgba(0,0,0,0.55) calc(100% - 16px), rgba(0,0,0,0) 100%)",
    );
    expect(tileLineMask(true, false, 36)).toBe("linear-gradient(to right, rgba(0,0,0,0) 0px, rgba(0,0,0,0.55) 16px, #000 36px, #000 100%)");
    expect(tileLineMask(true, true)).toContain("rgba(0,0,0,0) 0px");
  });
});

describe("tilePeekOpacity", () => {
  it("draws a whole tile in full, a sliver at the edge faint, and in between by how much shows", () => {
    expect(tilePeekOpacity(16, 192, 0, 402)).toBe(1);
    expect(tilePeekOpacity(384, 560, 0, 402)).toBeCloseTo(PEEK_DIM + (1 - PEEK_DIM) * (18 / 176));
    expect(tilePeekOpacity(600, 776, 0, 402)).toBe(PEEK_DIM);
    expect(tilePeekOpacity(384, 560, 200, 402)).toBe(1);
  });
});
