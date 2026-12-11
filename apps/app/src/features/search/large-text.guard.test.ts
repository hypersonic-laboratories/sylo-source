/**
 * Search's field and pills, and Hub's search fields, grow with the system's text size: each holds its height as a minimum, never a fixed one.
 * At AX3 to AX5 the input's 16 pt grows past 50 pt, and a field fixed at 40 pt (or a pill at 34) cut the typed words, the placeholder and the
 * pill labels at top and bottom. Library's search field (features/library/parts.tsx) was the one that grew; these now do as it does.
 *
 * The close button beside the field is named by the word it shows: "Cancel" on a phone, so Voice Control's "Tap Cancel" finds it.
 */
import { describe, expect, it } from "vitest";

import { readFileSync } from "../../ui/headlessChrome";

const read = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

/** The body of `key: { ... }` in a file's StyleSheet, flattened to one line. */
function styleOf(src: string, key: string): string {
  const at = src.search(new RegExp(`^\\s*${key}:\\s*\\{`, "m"));
  expect(at, `style ${key}`).toBeGreaterThanOrEqual(0);
  const open = src.indexOf("{", at);
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    if (src[i] === "}" && --depth === 0) return src.slice(open, i + 1).replace(/\s+/g, " ");
  }
  throw new Error(`style ${key} not closed`);
}

/** Each search field, its input and the pills: the file and the style key. */
const GROWS: [file: string, key: string][] = [
  ["./SearchFrame.tsx", "field"],
  ["./SearchFrame.tsx", "input"],
  ["./Pills.tsx", "pill"],
  ["../hub/parts.tsx", "searchField"],
  ["../hub/parts.tsx", "searchInput"],
  ["../hub/HubHome.tsx", "deskField"],
  ["../hub/HubHome.tsx", "input"],
];

describe("search fields and pills with large text", () => {
  it("hold a minimum height, never a fixed one", () => {
    for (const [file, key] of GROWS) {
      const style = styleOf(read(file), key);
      expect(style, `${file} ${key}`).not.toMatch(/[{,]\s*height:/);
      expect(style, `${file} ${key}`).toMatch(/minHeight:/);
    }
  });

  it("name the close button by what it shows", () => {
    expect(read("./SearchFrame.tsx")).toContain("accessibilityLabel={closeLabel(wide)}");
  });
});
