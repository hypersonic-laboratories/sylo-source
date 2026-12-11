// `room.one-question` as a guard on the source: the Drive has one definition of "room" (`refusesGrowth`, storage-overage.ts), asked through `FilesDesk.growthRoom`.
// A second one, a comparison of what is used against the limit written beside a save, would drift from the bar the person reads; so would a save that never asks.
import { describe, expect, it } from "vitest";
import syloSource from "../sylo.ts?raw";

// Every source of the edge's own code (tests excluded), read as text at build time: workerd has no file system.
// @ts-expect-error vite replaces `import.meta.glob` when it bundles this test; the edge project loads no vite client types.
const SOURCES: Readonly<Record<string, string>> = import.meta.glob(["../**/*.ts", "!../**/*.test.ts"], { query: "?raw", import: "default", eager: true });

describe("the Drive's one room question", () => {
  it("room.one-question: no source outside storage-overage.ts compares a used total with the limit", () => {
    const offenders = Object.entries(SOURCES)
      .filter(([path]) => !path.endsWith("storage-overage.ts"))
      .filter(([, text]) => /\bused\s*\+[^;\n]*<=?\s*(?:\w+\.)?limit\b|\busage\.limit\b|\bsample\.limit\b/u.test(text))
      .map(([path]) => path.replace(/^\.\.\//u, ""));
    // The desk reads the limit to show the bar and to build the sample (files-desk.ts, dev routes): none of them compares it with a save.
    expect(offenders.filter((path) => !["files/files-desk.ts"].includes(path))).toEqual([]);
  });

  it("room.one-question: the object binds the documents to the desk's question and keeps no second check for an app's saved items", () => {
    const sylo = syloSource;
    expect(sylo).toContain("bindDriveRoom(");
    expect(sylo).not.toContain("driveHasRoom");
    expect(sylo).toMatch(/kv: \{ store: this\.#appKv, room: async \(bytes\) => .*growthRoom\(bytes, bytes\)/u);
  });

  it('room.unreachable: a count that cannot be taken is not an "ok": the question has a third answer, and the app\'s saved item and the attachment both read it', () => {
    const desk = Object.entries(SOURCES).find(([path]) => path.endsWith("files-desk.ts"))?.[1] ?? "";
    const body = desk.slice(desk.indexOf("async #growthRoom("), desk.indexOf('#diskRoom(): "ok" | "full"'));
    // Both ends were found: an end that is missing would slice to the end of the file and pass for nothing.
    expect(desk).toContain('#diskRoom(): "ok" | "full"');
    expect(body.length).toBeGreaterThan(200);
    expect(body.length).toBeLessThan(5000);
    expect(body).toContain('"unreachable"');
    // A key held with no usable intent is an outage, never an ok.
    expect(body).toMatch(/sessionHeld/u);
    expect(body).toMatch(/holds\("files"\)/u);
    expect(body).toMatch(/holds\("core"\)/u);
    // A blanket `catch { return "ok" }` is the outage that lets a flipped account (no caps) grow without bound.
    expect(body).not.toMatch(/catch\s*(\(\w*\))?\s*\{\s*return "ok"/u);
    expect(syloSource).toMatch(/room: async \(bytes\) => appRoom\(/u);
    // The always-save rule: what your Sylo is (chat, memory, journal) never asks the room question; only these sources do.
    const askers = Object.entries(SOURCES)
      .filter(([, text]) => /\bgrowthRoom\(|\bdriveRoom\b/u.test(text))
      .map(([path]) => (path.startsWith("./") ? path.replace(/^\.\//u, "files/") : path.replace(/^\.\.\//u, "")))
      .sort();
    expect(askers).toEqual(["attachments.ts", "files/files-desk.ts", "sealed-store.ts", "sylo.ts"]);
  });
});
