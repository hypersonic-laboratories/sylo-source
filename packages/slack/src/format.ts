// A copy of tools/src/slack-agent/format.ts (which stays until the dev tool is retired), with its token-shape scan from core.ts.
// Claude writes Markdown; Slack renders its own "mrkdwn". Left alone, `**bold**` shows up with its asterisks, headings as `#` and links as
// `[text](url)`. This converts the common Markdown to what Slack renders, and keeps code (fences and inline) byte for byte.

const MARK = "\u0001";

/** Code is lifted out first so nothing inside it is rewritten, and put back at the end. */
function liftCode(text: string, code: string[], inline = true): string {
  const stash = (block: string): string => `${MARK}C${code.push(block) - 1}${MARK}`;
  // A fence loses its language tag (Slack shows it as text) and its Markdown indentation stays.
  const fenced = text.replace(/^([ \t]*)```[^\n`]*\n([\s\S]*?)\n?[ \t]*```[ \t]*$/gm, (_all, _indent: string, body: string) =>
    stash(`\`\`\`\n${body}\n\`\`\``),
  );
  return inline ? fenced.replace(/`[^`\n]+`/g, stash) : fenced;
}

/** Slack reads `&`, `<` and `>` as markup; mentions and links already in Slack's own form, and a quote's leading `>`, are kept. */
function escapeSlack(text: string): string {
  const quoted = text.replace(/^([ \t]*)>(?=[ \t]|$)/gm, `$1${MARK}Q`);
  return quoted
    .split(/(<(?:[@#!]|https?:\/\/|mailto:)[^>\n]*>)/)
    .map((part, i) => (i % 2 ? part : part.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")))
    .join("")
    .replaceAll(`${MARK}Q`, ">");
}

/** Slack has no tables; a run of pipe rows reads best as a code block. */
function fenceTables(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let open = false;
  for (const line of lines) {
    const row = /^\s*\|.*\|\s*$/.test(line);
    if (row && !open) {
      out.push("```");
      open = true;
    } else if (!row && open) {
      out.push("```");
      open = false;
    }
    out.push(line);
  }
  if (open) {
    out.push("```");
  }
  return out.join("\n");
}

export function toSlackMrkdwn(markdown: string): string {
  const code: string[] = [];
  // Fences and inline code first, then tables (which become fences of their own), so no rewrite below reaches into code.
  const bare = liftCode(fenceTables(liftCode(markdown.replace(/\r\n/g, "\n"), code)), code, false);
  const inline = escapeSlack(bare)
    // Headings become bold lines.
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t#]*$/gm, "**$1**")
    // Horizontal rules have no Slack form.
    .replace(/^[ \t]*([-*_])([ \t]*\1){2,}[ \t]*$/gm, "")
    // Links: [text](url) -> <url|text>. A bare image becomes its link.
    .replace(/!?\[([^\]\n]+)\]\(\s*(https?:\/\/[^\s)]+|mailto:[^\s)]+)(?:\s+"[^"]*")?\s*\)/g, (_all, label: string, url: string) => `<${url}|${label}>`)
    // Bold is parked behind markers so the single-asterisk italics pass cannot touch it.
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, `${MARK}B$1${MARK}b`)
    .replace(/__(?=\S)([\s\S]*?\S)__/g, `${MARK}B$1${MARK}b`)
    // Bullets: `- x` and `* x` -> `• x`, keeping nesting.
    .replace(/^([ \t]*)[-*+][ \t]+/gm, (_all, indent: string) => `${indent.replace(/\t/g, "  ")}• `)
    // Italics: *x* -> _x_.
    .replace(/(?<![\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])/g, "_$1_")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "~$1~")
    .replace(new RegExp(`${MARK}B`, "g"), "*")
    .replace(new RegExp(`${MARK}b`, "g"), "*");
  // Put code back; a table fence can hold inline-code stashes, so restore until none is left.
  let out = inline;
  for (let i = 0; i < 3 && out.includes(`${MARK}C`); i++) {
    out = out.replace(new RegExp(`${MARK}C(\\d+)${MARK}`, "g"), (_all, n: string) => code[Number(n)] ?? "");
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /xox[abeoprs]-[A-Za-z0-9-]{8,}/g,
  /xapp-[A-Za-z0-9-]{8,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[opsur]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

/** Last line of defence before text leaves for Slack: anything shaped like a credential is replaced. */
export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((out, pattern) => out.replace(pattern, "[redacted]"), text);
}
