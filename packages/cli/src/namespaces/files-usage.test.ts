import { describe, expect, test } from "vitest";
import { type DriveUsage, NO_FILES } from "../context.ts";
import { fakeFiles, filesSession } from "./files.fixture.ts";
import { size } from "./files.ts";

const MIB = 1024 * 1024;
const MB = 1_000_000;

function usage(extra: Partial<DriveUsage> = {}): DriveUsage {
  return {
    used: 100 * MIB,
    limit: 1024 * MIB,
    parts: [
      { class: "files", bytes: 40 * MIB },
      { class: "photos", bytes: 30 * MIB },
      { class: "apps", bytes: 10 * MIB },
      { class: "memory", bytes: 5 * MIB },
      { class: "other", bytes: 15 * MIB },
    ],
    apps: [{ app: "notes", files: 6 * MIB, data: 4 * MIB, count: 12 }],
    tasks: [
      { day: "2026-11-03", count: 2, bytes: 3 * MIB },
      { day: "2026-11-04", count: 1, bytes: 9 * MIB },
    ],
    ...extra,
  };
}

const withUsage = (answer: DriveUsage) => ({ ...fakeFiles(), usage: async () => answer });

describe("sylo files usage", () => {
  test("tells the whole, the five parts in the bar's order, each app and the tasks that kept the most", async () => {
    const text = await filesSession(withUsage(usage())).run("sylo files usage");
    const lines = text.split("\n");
    expect(lines.slice(0, 6)).toEqual([
      expect.stringMatching(/^Drive holds .* of .*\.$/u),
      expect.stringMatching(/^Files: /u),
      expect.stringMatching(/^Photos and video: /u),
      expect.stringMatching(/^Apps: /u),
      expect.stringMatching(/^Memory and Journal: /u),
      expect.stringMatching(/^Other: /u),
    ]);
    expect(text).toMatch(/\n {2}notes: .*12 items\)/u);
    expect(text.indexOf("2026-11-04")).toBeLessThan(text.indexOf("2026-11-03"));
  });

  test("lists no apps or tasks it has none of, and says how many more apps than it shows", async () => {
    const none = await filesSession(withUsage(usage({ apps: [], tasks: [] }))).run("sylo files usage");
    expect(none).not.toContain("Apps, the most first");
    expect(none).not.toContain("lately");
    const many = Array.from({ length: 14 }, (_, index) => ({ app: `app${index}`, files: MIB, data: 0, count: 1 }));
    expect(await filesSession(withUsage(usage({ apps: many }))).run("sylo files usage")).toContain("and 4 more.");
  });

  test("tells a day once, however many tasks and chats kept files on it, their files and bytes added (rule 235)", async () => {
    const split = usage({
      tasks: [
        { day: "2026-11-04", count: 1, bytes: 2 * MB },
        { day: "2026-11-04", count: 3, bytes: 5 * MB },
        { day: "2026-11-03", count: 2, bytes: 1 * MB },
        { day: "2026-11-04", count: 1, bytes: 1 * MB },
      ],
    });
    const lines = (await filesSession(withUsage(split)).run("sylo files usage")).split("\n");
    const days = lines.filter((line) => /^ {2}2026-/u.test(line));
    expect(days).toHaveLength(2);
    expect(days[0]).toMatch(/^ {2}2026-11-04: 5 files, 8(?:\.0+)? ?MB/u);
    expect(days[1]).toMatch(/^ {2}2026-11-03: 2 files/u);
    expect(lines).toContain("Files kept by tasks and chats lately, the most first:");
  });

  test("tells a plan's storage as it is sold, in GB past a GB, and every size in the same decimal units", async () => {
    const plan = usage({ used: 1_600_000, limit: 100_000_000_000, tasks: [{ day: "2026-11-07", count: 1, bytes: 6 * MIB }] });
    const text = await filesSession(withUsage(plan)).run("sylo files usage");
    expect(text.split("\n")[0]).toBe("Drive holds 1.6 MB of 100.0 GB.");
    expect(text).toContain("  2026-11-07: 1 file, 6.3 MB");
    const cases: readonly [number, string][] = [
      [0, "0 bytes"],
      [999, "999 bytes"],
      [1000, "1.0 KB"],
      [2048, "2.0 KB"],
      [999_949, "999.9 KB"],
      [999_950, "1.0 MB"],
      [1_258_291, "1.3 MB"],
      [999_950_000, "1.0 GB"],
      [5_000_000_000, "5.0 GB"],
      [25_000_000_000, "25.0 GB"],
      [2_500_000_000_000, "2500.0 GB"],
    ];
    expect(cases.map(([bytes]) => size(bytes))).toEqual(cases.map(([, written]) => written));
  });

  test("names no file, folder or person, only app ids, sizes and days", async () => {
    const text = await filesSession(withUsage(usage())).run("sylo files usage");
    expect(text.replace(/[0-9.]+ ?(?:bytes|KB|MB|GB)|\d{4}-\d{2}-\d{2}|\d+/gu, "")).toMatch(/^[A-Za-z ,.:()\n]*$/u);
  });

  test("says so where the host cannot count, and refuses where no files are kept", async () => {
    expect(await filesSession(fakeFiles()).run("sylo files usage")).toBe("error unavailable: Their Drive's use can't be counted here.");
    for (const files of [undefined, NO_FILES]) {
      expect(await filesSession(files).run("sylo files usage")).toBe("error not_allowed: Files are not kept here.");
    }
  });
});
