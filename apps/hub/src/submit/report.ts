// The public audit report: deterministic sections first, each a fixed sentence per fact of the reach table, then
// the audit model's words quoted as plain text. Everything an author or the model wrote is untrusted text on a public page: it is cleaned to plain text (no link, no
// HTML, no Markdown, no hidden mark, no `@name` that would notify someone) and capped, and the model's words sit in a section of their own, so nothing it says can
// remove, reorder or contradict a deterministic line. Pure: the same inputs give the same bytes.

import { createHash } from "node:crypto";
import type { SubmissionChecks } from "./check.ts";
import type { Reach } from "./reach.ts";
import { type Sensitivity, sensitivityOf } from "./sensitive.ts";
import type { AuditVerdict } from "./types.ts";

export const MODEL_TEXT_MAX = 1200;
const FIELD_MAX = 120;
const FINDINGS_SHOWN = 20;

/** Plain text from untrusted text: links, HTML, Markdown, hidden and bidirectional marks, control characters, `@` and `#` references removed, whitespace collapsed. */
export function plainText(value: string, max = FIELD_MAX): string {
  return clean(value).replace(/\s+/gu, " ").trim().slice(0, max).trim();
}

function clean(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\p{Cf}\p{Zl}\p{Zp}\p{Cc}]/gu, (each) => (each === "\n" || each === "\t" ? each : ""))
    .replace(/<[^>]*>?/gu, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\b(?:[a-z][a-z0-9+.-]{1,12}:\/\/|www\.)[^\s]*/giu, "")
    .replace(/\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|im|dev|app|co|ai|xyz|ru|cn|info|me|sh|so|to|ly|gg)\b[^\s]*/giu, "")
    .replace(/[`*_~#>|\\[\](){}]/gu, "")
    .replace(/@/gu, " at ")
    .replace(/\bGH-\d+\b/giu, "")
    .replace(/^\s*[-+=]{2,}\s*$/gmu, "");
}

/** The model's words as quoted paragraphs, at most `MODEL_TEXT_MAX` characters in all. */
export function quoted(value: string, max = MODEL_TEXT_MAX): string {
  const paragraphs = clean(value)
    .split(/\n\s*\n/u)
    .map((each) => each.replace(/\s+/gu, " ").trim())
    .filter((each) => each !== "");
  const out: string[] = [];
  let left = max;
  for (const paragraph of paragraphs) {
    if (left <= 0) {
      break;
    }
    out.push(`> ${paragraph.slice(0, left)}`);
    left -= paragraph.length;
  }
  return out.join("\n>\n");
}

export interface ReportInput {
  readonly checks: SubmissionChecks;
  /** The model's verdict, or undefined when it did not read the version (too large, or the day's budget was spent: said in the report). */
  readonly audit?: AuditVerdict | undefined;
  /** Every file of the version's folder by its path under `v<n>/` (the layout's files and any beside them), as bytes. The report names the SHA-256 of each. */
  readonly files: Readonly<Record<string, Uint8Array>>;
  /** What sits in the entry's folder beside the versions (`entry.json`, a picture, but not `owners.json`) by file name; covered under `.entry/`. */
  readonly entryFiles?: Readonly<Record<string, Uint8Array>>;
  /** The `.sylo` the submission came as, when it came as one (a local check); a pull request's folder has none. */
  readonly archive?: { readonly sha256: string; readonly bytes: number } | undefined;
  /** The audited head commit of the pull request (40 hex): the merge must be of exactly this commit. */
  readonly head: string;
  /** The date of the audit, `YYYY-MM-DD`. */
  readonly date: string;
  readonly review: { readonly kind: "automatic" } | { readonly kind: "human"; readonly by: string };
  readonly unlisted: boolean;
  /** The audit was skipped on purpose, and why (a fixed sentence the caller chooses): bigger than the model's cap, or over the day's budget. */
  readonly auditSkipped?: string;
}

export interface Report {
  readonly md: string;
  readonly json: string;
}

/** The files the bot writes after a merge: they are not the version's source and a report never covers them. */
export const REPORT_FILE_NAMES: readonly string[] = ["report.md", "report.json"];

const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/** SHA-256 of every file a report covers, by path, sorted: the version's under their own paths, the entry's own under `.entry/`. */
export function fileHashes(files: Readonly<Record<string, Uint8Array>>, entryFiles: Readonly<Record<string, Uint8Array>> = {}): Record<string, string> {
  const all: [string, Uint8Array][] = [
    ...Object.entries(files).filter(([path]) => !REPORT_FILE_NAMES.includes(path)),
    ...Object.entries(entryFiles).map(([name, bytes]): [string, Uint8Array] => [`.entry/${name}`, bytes]),
  ];
  return Object.fromEntries(all.sort(([a], [b]) => a.localeCompare(b, "en")).map(([path, bytes]) => [path, sha256Hex(bytes)]));
}

const list = (values: readonly string[]): string => values.join(", ");
/** Text in a code span, which renders as it is: only what could break out of the span, hide, or run on is taken out. For ids, paths, origins, hosts, commands and code excerpts. */
const code = (value: string): string =>
  `\`${value
    .replace(/[\p{Cf}\p{Cc}\p{Zl}\p{Zp}`]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, FIELD_MAX)}\``;

const API_SAYS: Readonly<Record<string, string>> = {
  net: "It can talk to the websites listed below.",
  "host.files": "It can read and change files on the computer it runs on.",
  "host.fetch": "It can make requests from the computer it runs on.",
  "host.exec": "It can run programs on the computer it runs on.",
  background: "It can run when nobody has it open.",
  task: "It can start tasks.",
  "chat.post": "It can post into the person's chat.",
  "apps.call": "It can call the person's other apps.",
};

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one fixed sentence per fact of the reach table, per kind
function reachLines(reach: Reach): string[] {
  const lines: string[] = [];
  if (reach.kind === "soul") {
    lines.push("A soul only changes how your Sylo talks. It reaches nothing.");
    return lines;
  }
  if (reach.kind === "app") {
    lines.push(
      reach.origins.length === 0 ? "Network: none. It has no network of its own." : `Network: it can reach ${list(reach.origins.map(code))}.`,
      reach.secrets.length === 0
        ? "Keys: none. It asks for no key."
        : `Keys: it asks the person for ${list(reach.secrets.map((each) => `${code(each.label)} (sent only to ${list(each.origins.map(code))})`))}.`,
      reach.hostOps.length === 0
        ? "The computer: it does not reach the computer it runs on."
        : `The computer: ${list(reach.hostOps.map((op) => API_SAYS[op] ?? op))}`,
      `Schedules: ${reach.schedules === 0 ? "none" : `${reach.schedules} run on a timer`}; ${reach.background ? "it can run when nobody has it open" : "it runs only when opened or called"}.`,
      reach.chatPost ? "Chat: it can post into the person's chat." : "Chat: it cannot post into the chat on its own.",
    );
    for (const each of reach.capabilities) {
      lines.push(`Asks for ${code(each.api)}: ${plainText(each.why)}`);
    }
    if (reach.undeclaredAddresses.length > 0) {
      lines.push(
        `Its code names ${list(reach.undeclaredAddresses.slice(0, 10).map(code))}, which its manifest does not list. The host blocks any address not listed.`,
      );
    }
    return lines;
  }
  lines.push(reach.commands.length === 0 ? "Commands: it uses none beyond what every skill may." : "Commands it uses, by what they do:");
  const byCategory = (name: string): string[] => reach.commands.filter((each) => each.category === name).map((each) => each.command);
  const named: readonly (readonly [string, string])[] = [
    ["keys", "uses the person's logins and cards"],
    ["money", "can pay"],
    ["sends", "can send or act toward other people"],
    ["acts-unknown", "unknown to this check"],
    ["reads", "only reads or keeps the person's own things"],
  ];
  for (const [name, says] of named) {
    const commands = byCategory(name);
    if (commands.length > 0) {
      lines.push(`  ${says}: ${list(commands.map(code))}`);
    }
  }
  return lines;
}

/** `report.md` and `report.json` for one audited version. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: the report is its sections in order, each a few lines
export function writeReport(input: ReportInput): Report {
  const { checks } = input;
  const reach = checks.reach;
  const bundle = checks.bundle;
  const sensitivity: Sensitivity = reach === undefined ? { sensitive: false, reasons: [] } : sensitivityOf(reach, input.audit);
  const md: string[] = [];
  md.push(
    bundle === undefined
      ? "# Audit report: not a valid bundle"
      : `# Audit report: ${plainText(bundle.title, 40)} (${code(bundle.id)}, version ${bundle.version})`,
    "",
  );
  md.push(`Kind: ${bundle === undefined ? "unknown" : bundle.kind}. Audited at pull request head ${code(input.head)} on ${plainText(input.date, 10)}.`);
  if (input.unlisted) {
    md.push("This entry is unlisted: it is hidden from lists, not secret. Anyone with its id can find it and this report.");
  }
  md.push("", "## What it can reach", "");
  if (reach === undefined) {
    md.push("Not read: the bundle did not pass its checks.");
  } else {
    md.push(...reachLines(reach).map((each) => (each.startsWith("  ") ? each : `- ${each}`)));
  }
  md.push("", "## Does a person look at it first", "");
  md.push(
    sensitivity.sensitive
      ? `Yes. A person from Sylo reads it before it is listed, because:\n${sensitivity.reasons.map((each) => `- ${each.says}`).join("\n")}`
      : "No. It reaches nothing that needs a person to look first, and it is listed once its checks pass.",
  );
  md.push("", "## Checks", "");
  for (const check of checks.checks) {
    md.push(
      `- ${check.name}: ${check.pass ? "passed" : "failed"}${check.findings.length > 0 ? `, ${check.findings.length} finding${check.findings.length === 1 ? "" : "s"}` : ""}`,
    );
    for (const finding of check.findings.slice(0, FINDINGS_SHOWN)) {
      const where = `${plainText(finding.path, 80)}${finding.line > 0 ? `:${finding.line}` : ""}`;
      md.push(`  - ${where === "" ? "" : `${code(where)} `}${plainText(finding.rule, 60)}${finding.excerpt === "" ? "" : ` ${code(finding.excerpt)}`}`);
    }
    if (check.findings.length > FINDINGS_SHOWN) {
      md.push(`  - and ${check.findings.length - FINDINGS_SHOWN} more`);
    }
  }
  md.push("", "## Files", "");
  const hashes = fileHashes(input.files, input.entryFiles);
  md.push(`- files covered: ${Object.keys(hashes).length}`);
  if (input.archive !== undefined) {
    md.push(`- archive sha256: ${code(input.archive.sha256)}`, `- archive bytes: ${input.archive.bytes}`);
  }
  if (bundle !== undefined) {
    md.push(`- bundle hash: ${code(bundle.hash)}`);
  }
  md.push("", "## Review", "");
  md.push(input.review.kind === "automatic" ? "Checked automatically." : `Reviewed by a person at Sylo: ${plainText(input.review.by, 40)}.`);
  md.push("", "## The automatic reader", "");
  if (input.audit === undefined) {
    md.push(`No model read this version: ${plainText(input.auditSkipped ?? "it has not been read yet", 160)}.`);
  } else {
    md.push(
      `Read by ${code(input.audit.model ?? "a model")}. It can add concerns and ask for a person to look; it cannot remove anything above. Verdict: ${input.audit.verdict === "ok" ? "no concern" : "a person should look"}.`,
      "",
      quoted([input.audit.summary, ...input.audit.concerns.map((each) => `Concern: ${each}`)].join("\n\n")),
    );
  }
  md.push("");
  // The members up to `files` are what the signer reads (its publish check recomputes every hash and refuses a report that says the checks failed); the rest is for people.
  const json = JSON.stringify({
    v: 1,
    kind: bundle?.kind ?? null,
    entry: bundle?.id ?? null,
    version: bundle?.version ?? null,
    passed: checks.pass,
    checkedAt: input.date,
    head: input.head,
    sensitive: sensitivity.sensitive,
    files: hashes,
    archive: input.archive ?? null,
    unlisted: input.unlisted,
    review: input.review,
    sensitivity,
    checks,
    audit:
      input.audit === undefined
        ? null
        : {
            model: input.audit.model ?? null,
            verdict: input.audit.verdict,
            summary: quoted(input.audit.summary),
            concerns: input.audit.concerns.map((each) => plainText(each, 300)),
          },
    auditSkipped: input.auditSkipped ?? null,
  });
  return { md: md.join("\n"), json: `${json}\n` };
}
