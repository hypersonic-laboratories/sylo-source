import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { describe, expect, it } from "vitest";

import {
  chatAttachMax,
  cleanMime,
  cleanName,
  failureWords,
  fitTo,
  isSvg,
  kindGlyph,
  kindWord,
  leftOutWords,
  MAX_ATTACHMENTS,
  overLimit,
  retryable,
  roomLeft,
  shortFailureWords,
  sizeWords,
  uploadMime,
} from "./limits";
import { kindOfType } from "./pick-types";

describe("limits", () => {
  it("allows eight to a message and counts the room left", () => {
    expect(MAX_ATTACHMENTS).toBe(8);
    expect(roomLeft(0)).toBe(8);
    expect(roomLeft(4)).toBe(4);
    expect(roomLeft(8)).toBe(0);
    expect(roomLeft(9)).toBe(0);
  });

  it("is eight over a connection that said attach_eight, and six over one that did not", () => {
    expect(chatAttachMax({ minor: CAPS_MINOR, caps: new Set(["attach_eight"]) })).toBe(8);
    expect(chatAttachMax({ minor: CAPS_MINOR, caps: new Set() })).toBe(6);
    expect(chatAttachMax(CAPS_MINOR)).toBe(6);
  });

  it("holds a file to 10 MiB", () => {
    // well past the old 10 MiB: a 50 MiB file is sent, and the ceiling is 100 MiB
    expect(overLimit(50 * 1024 * 1024)).toBe(false);
    expect(overLimit(100 * 1024 * 1024)).toBe(false);
    expect(overLimit(100 * 1024 * 1024 + 1)).toBe(true);
  });

  it("says every refusal in plain words that never name the being as anything but your Sylo", () => {
    const failures = [
      "no_keys",
      "busy",
      "too_big",
      "not_allowed_type",
      "unreadable",
      "quota",
      "day_limit",
      "unavailable",
      "refused",
      "offline",
      "unsupported",
      "stalled",
    ] as const;
    for (const failure of failures) {
      expect(failureWords(failure)).toMatch(/\S/);
      expect(failureWords(failure)).not.toMatch(/assistant|agent|bot\b/i);
    }
    expect(failureWords("too_big")).toBe("That file is too big to keep (100 MB at most).");
    expect(failureWords("not_allowed_type")).toBe("Your Sylo can’t read this kind of file.");
  });

  it("says a refused attachment is the Drive being full, the chat's own space being part of the same total", () => {
    expect(failureWords("quota")).toBe("Your Drive is full. Free up space or add storage.");
    expect(shortFailureWords("quota")).toBe("Drive is full");
  });

  it("says a used-up day or week of work is only a picture's, and promises no time it may not lift", () => {
    const words = failureWords("day_limit");
    expect(words).not.toMatch(/\d+ (files|MB)/u);
    expect(words).not.toMatch(/try again|tomorrow|\d{1,2}[:.]\d{2}/iu);
    expect(words).not.toMatch(/assistant|agent|bot\b|—/i);
  });

  it("offers no Retry for a full day (the next try is refused the same) but keeps it for a full space (free some, then Retry works)", () => {
    expect(retryable("day_limit")).toBe(false);
    expect(retryable("quota")).toBe(true);
  });

  it("offers Retry only where trying again could help", () => {
    expect(retryable("offline")).toBe(true);
    expect(retryable("busy")).toBe(true);
    expect(retryable("stalled")).toBe(true);
    expect(retryable("not_allowed_type")).toBe(false);
    expect(retryable("too_big")).toBe(false);
  });

  it("names a file's kind by its type, then by its ending", () => {
    expect(kindWord("a.bin", "application/pdf")).toBe("PDF");
    expect(kindWord("a", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe("Doc");
    expect(kindWord("a", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")).toBe("Sheet");
    expect(kindWord("a", "application/vnd.openxmlformats-officedocument.presentationml.presentation")).toBe("Slides");
    expect(kindWord("notes.md", "application/octet-stream")).toBe("Text");
    expect(kindWord("a.txt", "text/plain")).toBe("Text");
    expect(kindWord("budget.XLSX", "application/octet-stream")).toBe("Sheet");
    expect(kindWord("a.zip", "application/zip")).toBe("File");
  });

  it("writes sizes in plain words", () => {
    expect(sizeWords(512)).toBe("512 B");
    expect(sizeWords(81_200)).toBe("81 KB");
    expect(sizeWords(3_400_000)).toBe("3.4 MB");
    expect(sizeWords(12_000_000)).toBe("12 MB");
  });

  it("makes a name the protocol takes", () => {
    expect(cleanName("  a\nb.pdf ", "File")).toBe("a b.pdf");
    expect(cleanName(undefined, "Photo")).toBe("Photo");
    expect(cleanName("holiday.PNG", "Photo", "jpg")).toBe("holiday.jpg");
    expect(cleanName("noext", "Photo", "jpg")).toBe("noext.jpg");
    const long = cleanName(`${"x".repeat(200)}.pdf`, "File");
    expect([...long]).toHaveLength(120);
    expect(long.endsWith(".pdf")).toBe(true);
    expect(cleanName("‮hidden‬", "File")).toBe("hidden");
  });

  it("makes a media type the protocol takes", () => {
    expect(cleanMime("application/pdf")).toBe("application/pdf");
    expect(cleanMime("nonsense")).toBe("application/octet-stream");
    expect(cleanMime(undefined)).toBe("application/octet-stream");
  });

  it("fits a picture's long edge, and leaves a small one alone", () => {
    expect(fitTo(4000, 3000, 2048)).toEqual({ width: 2048, height: 1536 });
    expect(fitTo(3000, 6000, 2048)).toEqual({ width: 1024, height: 2048 });
    expect(fitTo(2048, 100, 2048)).toBeNull();
    expect(fitTo(800, 600, 2048)).toBeNull();
  });

  it("says in a few words why a chip failed, each its own", () => {
    expect(shortFailureWords("too_big")).toBe("Too big");
    expect(shortFailureWords("too_big_here")).toBe("Too big");
    expect(shortFailureWords("not_allowed_type")).toBe("Can’t read this kind");
    const all = ["no_keys", "busy", "too_big", "not_allowed_type", "unreadable", "quota", "day_limit", "offline", "unsupported", "stalled", "refused"] as const;
    for (const failure of all) {
      expect(shortFailureWords(failure).length).toBeLessThanOrEqual(22);
      expect(shortFailureWords(failure)).not.toMatch(/assistant|agent|bot\b/i);
    }
  });

  it("tells what a pick left out, and nothing when it all fit", () => {
    expect(leftOutWords(8, 0)).toBeUndefined();
    expect(leftOutWords(8, 1)).toBe("A message holds up to 8. Added the first 8.");
    expect(leftOutWords(2, 3)).toBe("A message holds up to 8. Added the first 2.");
    expect(leftOutWords(0, 2)).toBe("A message holds up to 8. Remove one to add another.");
    // a connection that did not say attach_eight takes 6: the words follow what the caller passes
    expect(leftOutWords(6, 1, 6)).toBe("A message holds up to 6 until Sylo is updated. Added the first 6.");
    expect(leftOutWords(0, 1, 4)).toBe("A message holds up to 4 until Sylo is updated. Remove one to add another.");
  });

  it("draws a file's kind as a glyph for every platform, a PDF its own", () => {
    expect(kindGlyph("PDF").web).toBe("picture_as_pdf");
    expect(kindGlyph("Doc").web).toBe("description");
    for (const kind of ["PDF", "Doc", "Sheet", "Slides", "Text", "File"] as const) {
      const glyph = kindGlyph(kind);
      expect(glyph.ios && glyph.android && glyph.web).toBeTruthy();
    }
  });
});

describe("an SVG goes up as a text file", () => {
  it("is a file (never a photo), whatever the device called it", () => {
    expect(kindOfType("image/svg+xml", "logo.svg")).toBe("file");
    expect(kindOfType("", "logo.SVG")).toBe("file");
    expect(kindOfType("image/png", "photo.png")).toBe("image");
    expect(isSvg("a.svg", undefined)).toBe(true);
    expect(isSvg("a.png", "image/svg+xml")).toBe(true);
    expect(isSvg("a.png", "image/png")).toBe(false);
  });

  it("goes under the type of its words, which your Sylo reads, so the composer takes it", () => {
    expect(uploadMime("logo.svg", "image/svg+xml")).toBe("text/xml");
    expect(uploadMime("logo.svg", "application/octet-stream")).toBe("text/xml");
    expect(uploadMime("data.csv", "text/csv")).toBe("text/csv");
    expect(uploadMime("data.bin", "")).toBe("application/octet-stream");
  });
});
