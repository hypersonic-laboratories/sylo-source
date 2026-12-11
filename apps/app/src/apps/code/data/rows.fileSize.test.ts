import { describe, expect, it } from "vitest";

import { refOfAtt } from "./blobs";
import { blocksToRows, dataUrlBytes } from "./rows";
import type { Block } from "./wire";

const b64 = (body: string): string => btoa(String.fromCharCode(...new TextEncoder().encode(body)));

const fileBlock = (body: string): Block => ({
  id: "u1#0",
  order: "a",
  ts: "2026-11-15T10:00:00.000Z",
  role: "user",
  kind: "file",
  file: { mediaType: "text/plain", title: "note.txt", dataUrl: `data:text/plain;base64,${b64(body)}` },
});

describe("a text file sent with a start", () => {
  it("counts the bytes its data holds, for every padding", () => {
    for (const body of ["a", "ab", "abc", "abcd", "The secret fruit word in this file is: banana-4412\n"])
      expect(dataUrlBytes(`data:text/plain;base64,${b64(body)}`)).toBe(body.length);
  });

  it("is drawn at its true size, never at a floor of one byte", () => {
    const body = "The secret fruit word in this file is: banana-4412\n";
    const [row] = blocksToRows([fileBlock(body)]);
    const att = row?.kind === "user" ? row.atts?.[0] : undefined;
    expect(att?.bytes).toBe(51);
    expect(refOfAtt(att ?? { name: "x" }, "u1", 0).size).toBe(51);
  });
});
