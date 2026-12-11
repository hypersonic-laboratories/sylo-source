// The row that is one switch: announced as a switch with its label and state, turned by Space (Enter is the row's own press), and by no other key.
import { describe, expect, it } from "vitest";
import { switchRowAccess, turnsSwitch } from "./toggle-access.ts";

describe("switchRowAccess", () => {
  it("is a switch named by its title, with its line as the hint and its state on the row", () => {
    expect(switchRowAccess({ title: "Include error text", line: "Adds the wording.", value: true, disabled: false, busy: false })).toEqual({
      accessibilityRole: "switch",
      accessibilityLabel: "Include error text",
      accessibilityHint: "Adds the wording.",
      accessibilityState: { disabled: false, busy: false, checked: true },
      "aria-checked": true,
      "aria-busy": false,
    });
  });

  it("is disabled while busy, as the switch it replaces was", () => {
    expect(switchRowAccess({ title: "t", value: false, disabled: false, busy: true }).accessibilityState).toEqual({
      disabled: true,
      busy: true,
      checked: false,
    });
  });
});

describe("turnsSwitch", () => {
  const key = (name: string) => {
    const seen = { prevented: 0 };
    return { event: { key: name, preventDefault: () => (seen.prevented += 1) }, seen };
  };

  it("turns on Space and keeps the page from scrolling", () => {
    const { event, seen } = key(" ");
    let turned = 0;
    expect(turnsSwitch(event, () => (turned += 1))).toBe(true);
    expect(turned).toBe(1);
    expect(seen.prevented).toBe(1);
  });

  it.each(["Enter", "Tab", "a", "Escape", "ArrowDown"])("leaves %j alone", (name) => {
    const { event, seen } = key(name);
    let turned = 0;
    expect(turnsSwitch(event, () => (turned += 1))).toBe(false);
    expect(turned).toBe(0);
    expect(seen.prevented).toBe(0);
  });
});
