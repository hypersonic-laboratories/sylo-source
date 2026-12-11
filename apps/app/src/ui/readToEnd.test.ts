// The gate both approval cards put on Allow: the end of the input has to have been in view, as measured for the question shown now.
import { describe, expect, it } from "vitest";

import { atEnd, END_SLACK, measured, type Reading, unread } from "./readToEnd";

/** What a card's scroller reports, in the order a phone reports it. */
function box(first: string) {
  let of = first;
  let reading: Reading = unread(of);
  return {
    get read() {
      return atEnd(reading, of);
    },
    layout: (room: number) => void (reading = measured(reading, of, { room })),
    content: (whole: number) => void (reading = measured(reading, of, { whole })),
    scroll: (y: number) => void (reading = measured(reading, of, { y })),
    /** The card now shows another question: its `of` changes, the scroller's reading does not until it measures. */
    show: (next: string) => {
      of = next;
    },
  };
}

describe("reading an input to its end", () => {
  it("is unread before anything is measured, and with only one of the two measures", () => {
    const b = box("q1");
    expect(b.read).toBe(false);
    b.layout(120);
    expect(b.read).toBe(false);
    const c = box("q1");
    c.content(120);
    expect(c.read).toBe(false);
  });

  it("is read at once when the input fits", () => {
    const b = box("q1");
    b.content(80);
    b.layout(80);
    expect(b.read).toBe(true);
    // a fraction of a point of rounding is still the end
    const c = box("q2");
    c.layout(120);
    c.content(120 + END_SLACK);
    expect(c.read).toBe(true);
  });

  it("is unread for a long input until it is scrolled to its tail, and unread again when scrolled back", () => {
    const b = box("q1");
    b.layout(160);
    b.content(4000);
    expect(b.read).toBe(false);
    b.scroll(1200);
    expect(b.read).toBe(false);
    b.scroll(4000 - 160 - END_SLACK - 1);
    expect(b.read).toBe(false);
    b.scroll(4000 - 160 - END_SLACK);
    expect(b.read).toBe(true);
    // past the end (a bounce) is still the end
    b.scroll(4000 - 160 + 30);
    expect(b.read).toBe(true);
    b.scroll(0);
    expect(b.read).toBe(false);
  });

  it("is unread again when a resize makes what fitted overflow, and read again at the new end", () => {
    const b = box("q1");
    b.layout(200);
    b.content(180);
    expect(b.read).toBe(true);
    // the window narrows: the words wrap to more lines in a box that is no taller
    b.content(520);
    expect(b.read).toBe(false);
    b.scroll(520 - 200);
    expect(b.read).toBe(true);
    // the window widens: the same words fit, and so are read
    b.content(180);
    b.scroll(0);
    expect(b.read).toBe(true);
  });

  it("starts a new question in the same card unread, in the render that shows it, whatever the last one measured", () => {
    const b = box("q1");
    b.layout(200);
    b.content(180);
    expect(b.read).toBe(true);
    b.show("q2");
    expect(b.read).toBe(false);
    // its first measures count only for it
    b.layout(200);
    expect(b.read).toBe(false);
    b.content(900);
    expect(b.read).toBe(false);
    b.scroll(700);
    expect(b.read).toBe(true);
  });

  it("does not read a card that becomes readable on the layout of the one that could not be read", () => {
    // the card first draws its short "can't read this" words in a box that fits; the same card then shows the whole command
    const b = box("c1:false");
    b.layout(200);
    b.content(60);
    expect(b.read).toBe(true);
    b.show("c1:true");
    expect(b.read).toBe(false);
    b.content(1400);
    expect(b.read).toBe(false);
    b.layout(200);
    b.scroll(1200);
    expect(b.read).toBe(true);
  });
});
