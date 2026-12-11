import { describe, expect, test } from "vitest";
import { downloadType, readBoxDownloadEnded, readBoxDownloads, readBoxUploaded } from "./downloads.ts";
import { checkBoxArgs, DOWNLOAD_MINOR } from "./ops.ts";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

describe("which downloads the box keeps", () => {
  test("goes by the bytes before the name for a PDF, and by the name for text", () => {
    expect(downloadType("invoice", bytes("%PDF-1.4"))).toBe("pdf");
    expect(downloadType("invoice.pdf", bytes("<html>"))).toBeUndefined();
    expect(downloadType("rows.CSV", bytes("a,b\n"))).toBe("text");
    expect(downloadType("rows", bytes("a,b\n"))).toBeUndefined();
  });

  test("takes a zip only under an office file's name", () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00]);
    expect(downloadType("budget.xlsx", zip)).toBe("office");
    expect(downloadType("budget.zip", zip)).toBeUndefined();
  });
});

describe("the box's answers", () => {
  test("reads a listing of every state", () => {
    const text = JSON.stringify({
      downloads: [
        { download: "d1", file: "receipt.pdf", state: "done", size: 1200, type: "pdf" },
        { download: "d2", file: "photo.png", state: "refused", size: 30, why: "type" },
        { download: "d3", file: "big.pdf", state: "coming", size: 0 },
        { download: "d4", file: "x.csv", state: "failed", size: 3 },
      ],
    });
    expect(readBoxDownloads(text)?.map((record) => record.state)).toEqual(["done", "refused", "coming", "failed"]);
    expect(readBoxDownloads(JSON.stringify({ downloads: [] }))).toEqual([]);
  });

  test("refuses a listing that breaks its form", () => {
    const done = { download: "d1", file: "receipt.pdf", state: "done", size: 1200, type: "pdf" };
    for (const wrong of [
      { downloads: [{ ...done, type: undefined }] },
      { downloads: [{ ...done, why: "size" }] },
      { downloads: [{ ...done, download: "d0" }] },
      { downloads: [{ ...done, file: " receipt.pdf" }] },
      { downloads: [{ ...done, file: "a\nb" }] },
      { downloads: [{ ...done, size: -1 }] },
      { downloads: [{ ...done, extra: 1 }] },
      { downloads: [{ download: "d2", file: "x", state: "refused", size: 1, why: "other" }] },
      { downloads: Array.from({ length: 21 }, () => done) },
      { downloads: [], more: 1 },
    ]) {
      expect(readBoxDownloads(JSON.stringify(wrong)), JSON.stringify(wrong)).toBeUndefined();
    }
    expect(readBoxDownloads("not json")).toBeUndefined();
  });

  test("reads an end and an upload's answers", () => {
    expect(readBoxDownloadEnded('{"download":"d7","ended":true}')).toBe("d7");
    expect(readBoxDownloadEnded('{"download":"d7"}')).toBeUndefined();
    expect(readBoxUploaded('{"uploaded":3}')).toEqual({ uploaded: 3 });
    expect(readBoxUploaded('{"part":1,"parts":2}')).toEqual({ part: 1, parts: 2 });
    expect(readBoxUploaded('{"part":2,"parts":2}')).toBeUndefined();
  });

  test("takes the ops only on a connection of the minor that added them", () => {
    expect(checkBoxArgs("downloads", {}, DOWNLOAD_MINOR - 1)).toEqual({ ok: false, code: "unsupported" });
    expect(checkBoxArgs("downloads", {}, DOWNLOAD_MINOR)).toEqual({ ok: true });
  });
});
