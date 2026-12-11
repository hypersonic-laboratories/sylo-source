/** How a staged file is previewed, by its name and type: plain functions (kind.test.ts). The preview draws what this says. */
import type { CodeLanguage } from "@/mock/cards/types";

export type PreviewKind = "pdf" | "video" | "audio" | "markdown" | "code" | "text" | "table" | "office" | "other";

const TABLE_EXT = new Set(["csv", "tsv"]);
const OFFICE_EXT = new Set(["docx", "xlsx", "pptx"]);
/** The containers the player draws (the host hands one out only when its first bytes say the same). */
const VIDEO_EXT = new Set(["mp4", "m4v", "mov", "webm"]);
/** The containers the audio player draws (the host hands one out only when its first bytes say the same). */
export const AUDIO_EXT = new Set(["wav", "mp3", "aac", "m4a", "m4b", "ogg", "oga", "opus", "flac"]);
const MARKDOWN_EXT = new Set(["md", "markdown", "mdx", "mdown"]);
const TEXT_EXT = new Set(["txt", "log", "text", "out", "err", "ini", "conf", "cfg", "env", "lock", "srt", "vtt"]);
const CODE_EXT: Readonly<Record<string, CodeLanguage>> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  // C-family languages read well enough with the TypeScript rules (// and /* */ comments, quoted strings)
  go: "typescript",
  rs: "typescript",
  java: "typescript",
  kt: "typescript",
  kts: "typescript",
  c: "typescript",
  h: "typescript",
  cc: "typescript",
  cpp: "typescript",
  hpp: "typescript",
  cs: "typescript",
  dart: "typescript",
  gradle: "typescript",
  swift: "swift",
  py: "python",
  rb: "python",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  fish: "bash",
  // # comments and quoted strings: the shell rules fit these too
  yml: "bash",
  yaml: "bash",
  toml: "bash",
  sql: "sql",
  json: "json",
  jsonl: "json",
  ndjson: "json",
  geojson: "json",
  css: "css",
  scss: "css",
  less: "css",
  html: "html",
  htm: "html",
  xml: "html",
  plist: "html",
  vue: "html",
  svelte: "html",
};

/** The extension of a file name, lower case, without the dot ("" when it has none). */
export function extOf(name: string): string {
  const base = name.split("/").pop() ?? name;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

/** The language the code view colours a file with, by its name. */
export function languageOf(name: string): CodeLanguage | undefined {
  const lower = name.toLowerCase();
  if (lower === "dockerfile" || lower === "makefile") return "bash";
  return CODE_EXT[extOf(lower)];
}

/** How a file is previewed: by its extension first, else by the type the picker gave. */
export function previewKind(name: string, mime: string | undefined): PreviewKind {
  const ext = extOf(name);
  if (ext === "pdf") return "pdf";
  if (VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  if (TABLE_EXT.has(ext)) return "table";
  if (OFFICE_EXT.has(ext)) return "office";
  if (MARKDOWN_EXT.has(ext)) return "markdown";
  if (languageOf(name) !== undefined) return "code";
  if (TEXT_EXT.has(ext)) return "text";
  const type = (mime ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "application/pdf") return "pdf";
  if (type === "text/csv" || type === "text/tab-separated-values") return "table";
  if (type.startsWith("application/vnd.openxmlformats-officedocument.")) return "office";
  if (type === "text/markdown" || type === "text/x-markdown") return "markdown";
  if (type === "application/json" || type === "application/x-ndjson") return "code";
  if (type.startsWith("text/") || type === "application/xml" || type === "application/javascript") return "text";
  return "other";
}

/** The most of a text file that is read for the preview; a longer one shows its start, and says so. */
export const MAX_TEXT_CHARS = 600_000;
