import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

// React Native's `accessibilityRole` takes a short list on Android, and an unknown value is a red error screen there ("alertdialog" was one).
// Dialogs take the `role` prop, which every platform accepts. Every literal `accessibilityRole` in the app is held to the list.
const ROLES = new Set([
  "none",
  "button",
  "togglebutton",
  "link",
  "search",
  "image",
  "keyboardkey",
  "text",
  "adjustable",
  "imagebutton",
  "header",
  "summary",
  "alert",
  "checkbox",
  "combobox",
  "menu",
  "menubar",
  "menuitem",
  "progressbar",
  "radio",
  "radiogroup",
  "scrollbar",
  "spinbutton",
  "switch",
  "tab",
  "tabbar",
  "tablist",
  "timer",
  "list",
  "toolbar",
  "grid",
]);

const root = filePathOf(new URL("..", import.meta.url));

describe("accessibilityRole", () => {
  it("is a value Android accepts, wherever it is a literal", () => {
    const bad: string[] = [];
    for (const file of ts.sys.readDirectory(root, [".tsx"], ["**/node_modules"])) {
      const text = ts.sys.readFile(file) ?? "";
      for (const m of text.matchAll(/accessibilityRole=(?:"([^"]+)"|\{"([^"]+)"[^}]*\})/g)) {
        const value = m[1] ?? m[2];
        if (!ROLES.has(value)) bad.push(`${file.slice(root.length)}: ${value}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
