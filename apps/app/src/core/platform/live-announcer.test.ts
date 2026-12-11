import { describe, expect, it } from "vitest";

import { createAnnouncer, FIRST_LINE_AFTER_MS, LINE_KEEP_MS, type LiveDocument, type LiveNode, MOST_LINES } from "./live-announcer.ts";

type FakeNode = LiveNode & { tag: string; attributes: Record<string, string>; children: FakeNode[] };

function node(tag: string): FakeNode {
  const children: FakeNode[] = [];
  return {
    tag,
    attributes: {},
    children,
    textContent: null,
    style: {},
    childNodes: children,
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    appendChild(child) {
      children.push(child as FakeNode);
    },
    removeChild(child) {
      children.splice(children.indexOf(child as FakeNode), 1);
    },
  };
}

// A page and a clock the test moves by hand.
function page() {
  const body: FakeNode[] = [];
  const doc: LiveDocument = { createElement: node, body: { appendChild: (child) => body.push(child as FakeNode) } };
  let now = 0;
  const timers: { at: number; run: () => void }[] = [];
  const schedule = (run: () => void, ms: number) => timers.push({ at: now + ms, run });
  const pass = (ms: number) => {
    now += ms;
    for (const timer of timers.filter((t) => t.at <= now)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.run();
    }
  };
  const said = (kind: "polite" | "assertive") => body.find((n) => n.attributes["aria-live"] === kind)?.children.map((line) => line.textContent) ?? [];
  return { body, announce: createAnnouncer(doc, schedule), pass, said };
}

describe("live announcer", () => {
  it("puts a hidden live region in the page before its first line, then says each message as a line of its own", () => {
    const { body, announce, pass, said } = page();
    announce("Sylo: Your flight is booked.");
    expect(body).toHaveLength(1);
    expect(body[0]?.attributes).toMatchObject({ "aria-live": "polite", role: "status", "aria-relevant": "additions" });
    expect(body[0]?.style).toMatchObject({ position: "absolute", width: "1px", clipPath: "inset(50%)" });
    expect(said("polite")).toEqual([]);
    pass(FIRST_LINE_AFTER_MS);
    expect(said("polite")).toEqual(["Sylo: Your flight is booked."]);
    announce("Sylo: Your flight is booked.");
    expect(said("polite")).toEqual(["Sylo: Your flight is booked.", "Sylo: Your flight is booked."]);
    expect(body).toHaveLength(1);
  });

  it("keeps assertive words apart, as an alert", () => {
    const { body, announce, pass, said } = page();
    announce("Sylo: Done.");
    announce("Not sent", { assertive: true });
    pass(FIRST_LINE_AFTER_MS);
    expect(body.map((n) => n.attributes.role)).toEqual(["status", "alert"]);
    expect(said("assertive")).toEqual(["Not sent"]);
    expect(said("polite")).toEqual(["Sylo: Done."]);
  });

  it("lets lines go after a while and never holds more than a few", () => {
    const { announce, pass, said } = page();
    announce("first");
    pass(FIRST_LINE_AFTER_MS);
    pass(LINE_KEEP_MS);
    expect(said("polite")).toEqual([]);
    for (let n = 0; n < MOST_LINES + 3; n++) {
      announce(`line ${n}`);
    }
    expect(said("polite")).toHaveLength(MOST_LINES);
    expect(said("polite")[0]).toBe("line 3");
    pass(LINE_KEEP_MS);
    expect(said("polite")).toEqual([]);
  });

  it("says nothing for no words, and nothing without a page body", () => {
    const { body, announce } = page();
    announce("");
    announce("   ");
    announce(null);
    expect(body).toHaveLength(0);
    const bare = createAnnouncer({ createElement: node, body: null }, () => {});
    expect(() => bare("Sylo: hi")).not.toThrow();
  });
});
