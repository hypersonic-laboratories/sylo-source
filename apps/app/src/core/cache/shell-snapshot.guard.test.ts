// What the snapshot may hold is a closed list, and these tests fail when it stops being one. The snapshot sits in the app's storage unsealed, so nothing a
// person wrote, asked or uses may be able to reach it: not through the writer (`snapshotText` rebuilds it field by field) and not through the reader
// (`parseSnapshot` takes exactly the closed shape). A new field of free text, or an id that is not the build's, fails here before it ships.
import { describe, expect, test } from "vitest";

import { parseSnapshot, SHELL_VERSION, type ShellSnapshotData, snapshotText } from "./shell-snapshot.ts";

const SHIPPED = new Set(["chat", "tasks", "feed", "ideas", "mepedia", "library", "remote"]);
const parse = (text: string) => parseSnapshot(text, (id) => SHIPPED.has(id));

const SAMPLE: ShellSnapshotData = {
  v: SHELL_VERSION,
  owner: "AAAAAAAAAAAAAAAAAAAAAA",
  build: 0,
  at: 1_800_000_000_000,
  apps: [
    { id: "chat", place: "tab" },
    { id: "tasks", place: "tab" },
    { id: "feed", place: "sidebar" },
  ],
  badges: { chat: "3", tasks: "9+", dot: true },
};

const FREE_TEXT = "Remind me to call Alice about the loan";

/** Every place in a value where a string or a number sits, as a path. */
function leaves(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (typeof value === "string" || typeof value === "number") {
    return [path];
  }
  if (Array.isArray(value)) {
    return value.flatMap((each, at) => leaves(each, [...path, at]));
  }
  if (typeof value === "object" && value !== null) {
    return Object.entries(value).flatMap(([key, each]) => leaves(each, [...path, key]));
  }
  return [];
}

function withLeaf(value: unknown, path: (string | number)[], to: unknown): unknown {
  if (path.length === 0) {
    return to;
  }
  const [head, ...rest] = path as [string | number, ...(string | number)[]];
  const copy: unknown = Array.isArray(value) ? [...value] : { ...(value as object) };
  (copy as Record<string | number, unknown>)[head] = withLeaf((value as Record<string | number, unknown>)[head], rest, to);
  return copy;
}

describe("the snapshot is a closed shape", () => {
  test("the sample is read back as it was written", () => {
    expect(parse(snapshotText(SAMPLE))).toEqual(SAMPLE);
  });

  test("no string in it can be free text: each one, made into a sentence, is refused", () => {
    const written = JSON.parse(snapshotText(SAMPLE));
    const strings = leaves(written).filter(
      (path) => typeof path.reduce<unknown>((at, key) => (at as Record<string | number, unknown>)[key], written) === "string",
    );
    // owner, three app ids and places, and the two badge strings: seen to be all of them, so a new string field changes this count and is looked at
    expect(strings).toHaveLength(1 + 3 * 2 + 2);
    for (const path of strings) {
      expect(parse(JSON.stringify(withLeaf(written, path, FREE_TEXT))), path.join(".")).toBeUndefined();
    }
  });

  test("no number in it is anything but a whole time or minor: a fraction or a negative is refused", () => {
    const written = JSON.parse(snapshotText(SAMPLE));
    for (const key of ["build", "at"]) {
      expect(parse(JSON.stringify({ ...written, [key]: -1 })), key).toBeUndefined();
      expect(parse(JSON.stringify({ ...written, [key]: 0.5 })), key).toBeUndefined();
    }
  });

  test("the writer carries nothing that is not a field: an object with more is written without it", () => {
    const noisy = { ...SAMPLE, title: FREE_TEXT, apps: [{ id: "chat", place: "tab", name: FREE_TEXT }], badges: { ...SAMPLE.badges, note: FREE_TEXT } };
    const text = snapshotText(noisy as unknown as ShellSnapshotData);
    expect(text).not.toContain("Alice");
    expect(Object.keys(JSON.parse(text)).sort()).toEqual(["apps", "at", "badges", "build", "owner", "v"]);
    expect(parse(text)).toBeDefined();
  });
});
