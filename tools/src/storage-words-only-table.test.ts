// `words.only-table` (N4 of the D7 spec): no screen under apps/app/src keeps words of its own for a full Drive, a file too big to keep or an app out of room. They are written
// once in apps/app/src/core/files/storage-words.ts, so the same refusal reads the same on the Drive screen, in a save, in a chat attach chip and in a place's row.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../apps/app/src/", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "node_modules" ? [] : sources(path);
    }
    return /\.tsx?$/u.test(name) && !/\.test\.tsx?$/u.test(name) ? [path] : [];
  });
}

describe("no words of a screen's own", () => {
  it("words.only-table: no source under apps/app/src writes a full-Drive refusal outside the table", () => {
    const offenders = sources(SRC)
      .filter((path) => !path.endsWith(join("core", "files", "storage-words.ts")))
      .filter((path) =>
        /(Your|your) Drive is (nearly )?full|Drive is full|has used all the room it may|too big to keep/u.test(
          readFileSync(path, "utf8").replace(/^\s*(\/\/|\*|\/\*).*$/gmu, ""),
        ),
      )
      .map((path) => path.slice(SRC.length));
    expect(offenders).toEqual([]);
  });

  it("words.only-table: the guard reads a source that does write one", () => {
    // A guard that matched nothing would stay green for ever: the table itself must match it.
    const table = readFileSync(join(SRC, "core", "files", "storage-words.ts"), "utf8");
    expect(/(Your|your) Drive is (nearly )?full|Drive is full|has used all the room it may|too big to keep/u.test(table)).toBe(true);
  });
});
