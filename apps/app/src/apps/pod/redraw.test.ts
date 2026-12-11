import { describe, expect, it, vi } from "vitest";
import { heldRedraw, readEditing } from "./redraw";

describe("a redraw of an open app from outside", () => {
  it("is drawn at once while nobody is typing", () => {
    const draw = vi.fn();
    heldRedraw(draw).want();
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("waits while the person types, then is drawn once when they stop", () => {
    const draw = vi.fn();
    const redraws = heldRedraw(draw);
    redraws.editing(true);
    redraws.want();
    redraws.want();
    expect(draw).not.toHaveBeenCalled();
    redraws.editing(false);
    expect(draw).toHaveBeenCalledTimes(1);
    redraws.editing(false);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("draws the person's own Reload at once, and nothing waits after it", () => {
    const draw = vi.fn();
    const redraws = heldRedraw(draw);
    redraws.editing(true);
    redraws.want();
    redraws.now();
    expect(draw).toHaveBeenCalledTimes(1);
    // the new document has nothing typed in it
    redraws.want();
    expect(draw).toHaveBeenCalledTimes(2);
  });

  it("forgets what the old document said once other code is in the frame", () => {
    const draw = vi.fn();
    const redraws = heldRedraw(draw);
    redraws.showing("<p>v1</p>");
    redraws.editing(true);
    redraws.want();
    redraws.showing("<p>v2</p>");
    redraws.editing(false);
    expect(draw).not.toHaveBeenCalled();
    redraws.want();
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("still waits when a new bundle of the same code leaves the document as it was", () => {
    const draw = vi.fn();
    const redraws = heldRedraw(draw);
    redraws.showing("<p>v1</p>");
    redraws.editing(true);
    // a grant changed: the bundle is new, its code and the frame's document are not
    redraws.showing("<p>v1</p>");
    redraws.want();
    expect(draw).not.toHaveBeenCalled();
    redraws.editing(false);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("draws the waiting redraw when a document that replaced the last one says nobody is typing", () => {
    const draw = vi.fn();
    const redraws = heldRedraw(draw);
    redraws.showing("<p>v1</p>");
    redraws.editing(true);
    redraws.want();
    // the app reloaded itself: the new document's first word, once it has loaded
    redraws.editing(false);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("reads only a boolean from the frame", () => {
    expect(readEditing({ editing: true })).toBe(true);
    expect(readEditing({ editing: false })).toBe(false);
    expect(readEditing({ editing: "yes" })).toBeUndefined();
    expect(readEditing(null)).toBeUndefined();
  });
});
