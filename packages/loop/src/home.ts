// Your Sylo's home files: its voice and identity, its notes about the person and about its own work. The prompt holds each one compacted and cut
// to its budget, so what a person's files grow to never moves the prompt past its size limit.

import { estimateTokens, fitTokens } from "@sylo/protocol/tokens";
import { SEED_TEXT } from "./prompt-text.ts";

export type HomeFileKey = keyof typeof SEED_TEXT;

export interface HomeFileSpec {
  readonly key: HomeFileKey;
  readonly name: string;
  /** The most the file may take in the prompt, its cut note included, in estimated tokens. */
  readonly maxTokens: number;
}

/** In the order the prompt holds them. */
export const HOME_FILES: readonly HomeFileSpec[] = Object.freeze([
  { key: "soul", name: "SOUL.md", maxTokens: 320 },
  { key: "identity", name: "IDENTITY.md", maxTokens: 160 },
  { key: "user", name: "USER.md", maxTokens: 1200 },
  { key: "memory", name: "MEMORY.md", maxTokens: 1040 },
  { key: "agents", name: "AGENTS.md", maxTokens: 400 },
  { key: "tools", name: "TOOLS.md", maxTokens: 240 },
]);

/** The person's own home files. One left out reads as its seed, the file a new Sylo starts with. */
export type HomeFiles = { readonly [K in HomeFileKey]?: string };

/** The seed a new Sylo starts with. */
export function homeSeed(key: HomeFileKey): string {
  return SEED_TEXT[key];
}

/** The file as the prompt holds it, or undefined when nothing is left once it's compacted. */
export function homeSection(spec: HomeFileSpec, content: string): string | undefined {
  return filledSection(spec, compactHome(content));
}

/**
 * Text made for a file's slot, such as the person's brief, as the prompt holds it: as it is, never compacted, and cut to whole lines with a
 * note only past the slot's cap, which what fills a slot is made to stay within. Undefined for none.
 */
export function filledSection(spec: HomeFileSpec, text: string): string | undefined {
  if (text.trim() === "") {
    return undefined;
  }
  if (estimateTokens(text) <= spec.maxTokens) {
    return text;
  }
  const note = `\n(The rest of ${spec.name} didn't fit here.)`;
  return `${fitTokens(text, spec.maxTokens - estimateTokens(note)).trimEnd()}${note}`;
}

const COMMENT = /<!--[\s\S]*?-->/g;
// A template's own guidance, in italics on a line of its own.
const ITALIC_NOTE = /^_[^_].*_$/;
// A field with no value yet, or with only its placeholder: `- **Vibe:**`, `- **Vibe:** _(sharp, warm?)_`.
const EMPTY_FIELD = /^[-*]\s+\*\*[^*]+:\*\*\s*(?:_\(.*\)_)?$/;

/** Drops what a template carries for whoever edits the file: comments, italic guidance, empty fields, and headings left with nothing under them. */
export function compactHome(content: string): string {
  const lines = content
    .replace(COMMENT, "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => !ITALIC_NOTE.test(line.trim()) && !EMPTY_FIELD.test(line.trim()));
  return collapseBlankLines(withoutEmptySections(lines)).join("\n");
}

function headingLevel(line: string): number | undefined {
  const level = line.length - line.replace(/^#+/, "").length;
  return level >= 1 && level <= 6 && /\s/.test(line.charAt(level)) ? level : undefined;
}

// A heading is empty when the next line with text is the end, or a heading of its own level or above. Removing one can empty its parent.
function withoutEmptySections(lines: readonly string[]): string[] {
  let current = [...lines];
  for (;;) {
    const kept = current.filter((line, index) => {
      const level = headingLevel(line);
      if (level === undefined) {
        return true;
      }
      const next = current.slice(index + 1).find((candidate) => candidate.trim() !== "");
      if (next === undefined) {
        return false;
      }
      const nextLevel = headingLevel(next);
      return nextLevel === undefined || nextLevel > level;
    });
    if (kept.length === current.length) {
      return kept;
    }
    current = kept;
  }
}

function collapseBlankLines(lines: readonly string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (line.trim() === "" && (out.length === 0 || out.at(-1) === "")) {
      continue;
    }
    out.push(line.trim() === "" ? "" : line);
  }
  while (out.at(-1) === "") {
    out.pop();
  }
  return out;
}
