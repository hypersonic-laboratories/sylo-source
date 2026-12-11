import { describe, expect, it } from "vitest";

import { extOf, languageOf, previewKind } from "./kind";

describe("how a staged file is previewed", () => {
  it("draws a PDF as pages, by its name or its type", () => {
    expect(previewKind("Plan.PDF", undefined)).toBe("pdf");
    expect(previewKind("scan", "application/pdf")).toBe("pdf");
  });

  it("plays a video by its name: an MP4, M4V, MOV or WebM", () => {
    for (const name of ["a.mp4", "A.MOV", "clip.m4v", "x.WEBM", "physbones-ue-LEFT-off-RIGHT.mp4"])
      expect(previewKind(name, "application/octet-stream")).toBe("video");
    expect(previewKind("movie.avi", undefined)).toBe("other");
    expect(previewKind("mp4", undefined)).toBe("other");
  });

  it("plays audio by its name: WAV, MP3, AAC, M4A, Ogg, Opus or FLAC", () => {
    for (const name of ["hero-drive.wav", "A.MP3", "voice.m4a", "x.AAC", "a.ogg", "a.opus", "a.flac"])
      expect(previewKind(name, "application/octet-stream")).toBe("audio");
    expect(previewKind("take.wma", undefined)).toBe("other");
    expect(previewKind("wav", undefined)).toBe("other");
  });

  it("draws a CSV or TSV as a table, Markdown as a document, and code as code", () => {
    expect(previewKind("sales.csv", "text/csv")).toBe("table");
    expect(previewKind("sales.tsv", undefined)).toBe("table");
    expect(previewKind("notes.md", "text/markdown")).toBe("markdown");
    expect(previewKind("app.tsx", "text/plain")).toBe("code");
    expect(previewKind("Dockerfile", undefined)).toBe("code");
  });

  it("reads the words out of a Word, Excel or PowerPoint file, by its name or its type", () => {
    expect(previewKind("Saturday plan.docx", "application/octet-stream")).toBe("office");
    expect(previewKind("budget.XLSX", undefined)).toBe("office");
    expect(previewKind("deck", "application/vnd.openxmlformats-officedocument.presentationml.presentation")).toBe("office");
  });

  it("draws other text as text, and anything it cannot read as other", () => {
    expect(previewKind("todo.txt", "text/plain")).toBe("text");
    expect(previewKind("readme", "text/plain")).toBe("text");
    expect(previewKind("deck.key", "application/octet-stream")).toBe("other");
  });

  it("reads the extension and language from the last dot of the name", () => {
    expect(extOf("a/b/archive.tar.GZ")).toBe("gz");
    expect(extOf(".gitignore")).toBe("");
    expect(languageOf("run.py")).toBe("python");
    expect(languageOf("notes.txt")).toBeUndefined();
  });
});
