// The reach scan: what a bundle's code and manifest can reach, as one table, from bytes alone. Pure: nothing submitted is
// run, imported, built or rendered, and no address it names is fetched.
//
// What it is: a tripwire over text. The manifest half is exact (the host holds an app to its manifest, so what it declares is the ceiling). The code half only
// finds what is written in the open or in the usual disguises (joined strings, escapes, base64, character codes, percent encoding); anything built from data it
// cannot see (a key derived at run time, a cipher) it does not read. A tripwire raises the sensitivity of the bundle and never lowers it; what an app may do at run
// time is held by the host's engine and the person's grants, not by this file.

import type { Manifest } from "@sylo/bundle/manifest";
import { type AuditFinding, auditBundle } from "../app-audit.ts";
import { type Category, type CheckFinding, FINDING_EXCERPT_MAX } from "./types.ts";

export type HostOp = "host.files" | "host.fetch" | "host.exec";

/** One command a skill lists in `uses`, and what the table makes of it. */
export interface ReachedCommand {
  readonly command: string;
  readonly category: Category;
}

export interface Reach {
  readonly kind: Manifest["kind"];
  /** Every capability an app declares, with its stated reason and origins. */
  readonly capabilities: readonly { readonly api: string; readonly why: string; readonly origins: readonly string[] }[];
  /** Every origin the manifest names for the network: `net` and every other capability's, and each key's. Sorted, once each. */
  readonly origins: readonly string[];
  /** The keys the person types in for the app, each with the origins it may be sent to. */
  readonly secrets: readonly { readonly name: string; readonly label: string; readonly origins: readonly string[] }[];
  readonly hostOps: readonly HostOp[];
  /** The app runs when nobody has it open: a `background` capability or a schedule. */
  readonly background: boolean;
  readonly schedules: number;
  readonly chatPost: boolean;
  readonly appsCall: boolean;
  readonly task: boolean;
  /** A skill's `uses`, each classified. Empty for an app or a soul. */
  readonly commands: readonly ReachedCommand[];
  /** Origins and hosts the code names that the manifest does not (an address the host would block at run time). */
  readonly undeclaredAddresses: readonly string[];
  /** Everything in the code the filter looks for. Each one raises sensitivity. */
  readonly tripwires: readonly CheckFinding[];
}

/** Whether a command (`namespace action`) is consequential in the catalogue (the commands spec, rule 1), or undefined when the catalogue does not know it. */
export type GateOf = (command: string) => string | undefined;

export interface ReachOptions {
  /** Where the commands' gate classes come from (the command catalogue). Required: without one a command the names do not place would pass as harmless. */
  readonly gateOf: GateOf;
}

// ---- commands -------------------------------------------------------------------------------------------------------------------------------------------

/** Namespaces whose every action touches a key, a login or a card. */
const KEY_NAMESPACES: ReadonlySet<string> = new Set(["vault"]);
/** Namespaces whose every action spends or holds money. */
const MONEY_NAMESPACES: ReadonlySet<string> = new Set(["wallet", "pay", "payment", "payments", "card", "cards"]);
const MONEY_COMMANDS: ReadonlySet<string> = new Set(["browser pay"]);
/** An action's name that says it reaches another person or an outside service, whichever namespace holds it. */
const SENDING_ACTION =
  /^(?:send|reply|reply-all|forward|share|invite|post|publish|message|dm|call|place|book|order|purchase|buy|pay|transfer|submit|fill|press|act|write-to|email|text)$/u;
const MONEY_ACTION = /^(?:pay|purchase|buy|checkout|transfer|order)$/u;
const SENDING_NAMESPACES: ReadonlySet<string> = new Set(["call", "message", "messages", "sms", "mail-send", "slack"]);

/** The table: one command, one category. A `consequential` gate class, which the catalogue knows and a name may not say, is `sends` too. Unknown to a catalogue that was given is `acts-unknown`: fail closed. */
export function classifyCommand(command: string, gateOf: GateOf): Category {
  const [namespace = "", action = ""] = command.trim().split(/\s+/u);
  if (KEY_NAMESPACES.has(namespace)) {
    return "keys";
  }
  if (MONEY_NAMESPACES.has(namespace) || MONEY_COMMANDS.has(`${namespace} ${action}`) || MONEY_ACTION.test(action)) {
    return "money";
  }
  if (SENDING_NAMESPACES.has(namespace) || SENDING_ACTION.test(action)) {
    return "sends";
  }
  const gate = gateOf(command);
  if (gate === undefined) {
    return "acts-unknown";
  }
  return gate === "consequential" ? "sends" : "reads";
}

// ---- the manifest -----------------------------------------------------------------------------------------------------------------------------------

const HOST_OPS: readonly HostOp[] = ["host.files", "host.fetch", "host.exec"];

const uniqueSorted = (values: readonly string[]): string[] => [...new Set(values.map((value) => value.toLowerCase()))].sort();

function originsOf(value: string): string {
  try {
    return new URL(value).origin.toLowerCase();
  } catch {
    return value.toLowerCase();
  }
}

function hostOf(address: string): string {
  try {
    return new URL(address.startsWith("//") ? `https:${address}` : address).hostname.toLowerCase();
  } catch {
    return "";
  }
}

// ---- the code ---------------------------------------------------------------------------------------------------------------------------------------

/** The files whose text is code an app runs or shows: the server's and the view's. */
export const isCodePath = (path: string): boolean => path.startsWith("server/") || path.startsWith("view/");

/** Extra shapes of reaching out or running text, over the app-audit rules (which stay the one list of what an app may not contain). */
const EXTRA_RULES: readonly { readonly rule: string; readonly pattern: RegExp }[] = [
  {
    rule: "run-time code",
    pattern: /\brequire\s*\(|\bprocess\s*\.|\bchild_process\b|\b(?:Deno|Bun)\s*\.|\.\s*constructor\s*\(|\[\s*["'`]constructor["'`]\s*\]|\bimport\.meta\b/giu,
  },
  { rule: "address assembled from parts", pattern: /\[\s*["'`][^\]]*["'`]\s*\]\s*\.\s*(?:join|concat)\s*\(|\.\s*concat\s*\(\s*["'`]/giu },
  {
    rule: "load by attribute",
    pattern:
      /\bnew\s+Image\b|\bsetAttribute\s*\(\s*["'`]?(?:src|href|data|action|srcset|poster|formaction)|\.\s*(?:src|href|srcset|action|poster)\s*=(?!=)|createElement\s*\(\s*["'`](?:img|script|audio|video|source|form|a)["'`]/giu,
  },
  { rule: "css import", pattern: /@import\b|\burl\s*\(\s*["']?[^)"']*\\/giu },
  { rule: "eval reference", pattern: /\beval\b/giu },
  { rule: "string as code", pattern: /\bset(?:Timeout|Interval|Immediate)\s*\(\s*["'`]/giu },
  {
    rule: "address built at run time",
    pattern: /\b(?:https?|wss?):\/\/\$\{|["'`]\s*(?:https?|wss?):\/\/["'`]\s*\+|["'`]\s*(?:https?|wss?)\s*:\s*["'`]\s*\+/giu,
  },
  {
    rule: "special address",
    pattern: /\b(?:data|javascript|blob|file|vbscript):[^\s"'`<>)]{2,}|\bhttps?:\/\/(?:\d{1,3}\.){3}\d{1,3}\b|\bhttps?:\/\/\[[0-9a-f:]+\]/giu,
  },
  { rule: "reversed string", pattern: /split\s*\(\s*["'`]{2}\s*\)\s*\.\s*reverse\s*\(|\.\s*reverse\s*\(\s*\)\s*\.\s*join/giu },
  { rule: "hidden character", pattern: /[​-‏‪-‮⁠-⁤⁦-⁩﻿]/gu },
  {
    rule: "global access by name",
    pattern:
      /\bglobalThis\b|\bgetOwnPropertyNames\b|\bObject\s*\.\s*(?:entries|keys|values)\s*\(\s*(?:window|globalThis|self)\b|\bProxy\b|\b__proto__\b|\bdefineProperty\b/giu,
  },
];

/** A line longer than this with no break is a packed or minified file, which this scan cannot read as code. */
export const PACKED_LINE = 4000;

const LINE_BREAKS = /[^\n]/gu;

/** Joins `"a" + "b"` into `"ab"` (any quote), over and over, keeping the line breaks that stood between the pieces so the lines of findings stay put. */
function joinLiterals(text: string): string {
  let current = text;
  for (let round = 0; round < 64; round += 1) {
    const next = current.replace(
      /(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1(\s*)\+(\s*)\1((?:(?!\1)[^\\\n]|\\.)*)\1/gu,
      (_all, quote: string, a: string, left: string, right: string, b: string) => {
        return `${quote}${a}${b}${quote}${(left + right).replace(LINE_BREAKS, "")}`;
      },
    );
    if (next === current) {
      break;
    }
    current = next;
  }
  return current;
}

const printable = (code: number): boolean => code >= 0x20 && code < 0x7f && code !== 0x22 && code !== 0x27 && code !== 0x5c && code !== 0x60;

/** Decodes `\xNN`, `\uNNNN` and `\u{N}` escapes, and runs of percent escapes, to the characters they spell (not quotes, backslashes or controls). */
function decodeEscapes(text: string): string {
  return text
    .replace(/\\x([0-9a-f]{2})/giu, (all, hex: string) => (printable(Number.parseInt(hex, 16)) ? String.fromCharCode(Number.parseInt(hex, 16)) : all))
    .replace(/\\u([0-9a-f]{4})/giu, (all, hex: string) => (printable(Number.parseInt(hex, 16)) ? String.fromCharCode(Number.parseInt(hex, 16)) : all))
    .replace(/\\u\{([0-9a-f]{1,6})\}/giu, (all, hex: string) => (printable(Number.parseInt(hex, 16)) ? String.fromCharCode(Number.parseInt(hex, 16)) : all))
    .replace(/(?:%[0-9a-f]{2}){4,}/giu, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run;
      }
    });
}

/** What `String.fromCharCode(104, 116, ...)`, `[104,116,...]` mapped through it, or a hex or decimal list spells, for each run of 6 or more small numbers. */
function decodeCodeLists(text: string): string[] {
  const out: string[] = [];
  for (const run of text.matchAll(/(?:\b(?:0x[0-9a-f]{2}|\d{2,3})\b\s*,\s*){5,}\b(?:0x[0-9a-f]{2}|\d{2,3})\b/giu)) {
    const decoded = run[0]
      .split(",")
      .map((each) => Number(each.trim()))
      .filter((code) => Number.isInteger(code) && code >= 0x20 && code < 0x7f)
      .map((code) => String.fromCharCode(code))
      .join("");
    if (decoded.length >= 6) {
      out.push(decoded);
    }
  }
  return out;
}

const PAYLOAD_WORDS =
  /https?:\/\/|wss?:\/\/|\bfetch\b|\beval\b|XMLHttp|WebSocket|\bimport\s*\(|\bFunction\b|sendBeacon|child_process|\brequire\b|document\s*\.\s*write/iu;

/** Quoted runs that are base64 or hex and spell a payload word when decoded. */
function decodeEncodedLiterals(text: string): string[] {
  const out: string[] = [];
  for (const literal of text.matchAll(/["'`]([A-Za-z0-9+/_-]{12,}={0,2})["'`]/gu)) {
    const run = literal[1] as string;
    for (const decoded of [safeBase64(run), /^[0-9a-f]+$/iu.test(run) && run.length % 2 === 0 ? safeHex(run) : undefined]) {
      if (decoded !== undefined && decoded.length >= 4 && /^[\t\n\r\u0020-\u007e]+$/u.test(decoded) && PAYLOAD_WORDS.test(decoded)) {
        out.push(decoded);
      }
    }
  }
  return out;
}

function safeBase64(run: string): string | undefined {
  try {
    return Buffer.from(run.replace(/-/gu, "+").replace(/_/gu, "/"), "base64").toString("latin1");
  } catch {
    return undefined;
  }
}

function safeHex(run: string): string | undefined {
  return Buffer.from(run, "hex").toString("latin1");
}

const excerpt = (value: string): string => value.replace(/\s+/gu, " ").slice(0, FINDING_EXCERPT_MAX);

const lineOf = (text: string, index: number): number => {
  let line = 1;
  for (let at = text.indexOf("\n"); at !== -1 && at < index; at = text.indexOf("\n", at + 1)) {
    line += 1;
  }
  return line;
};

/**
 * Every tripwire of one code file: the app-audit rules over the text as written, the extra rules, and the same rules again over the text with joined strings and
 * escapes decoded, and over each decoded run that spells a payload word (base64, hex, character codes). A finding of the decoded view carries the rule it matched
 * with " (decoded)" so the report can say the code hid it.
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass per view of the text, each rule listed in order so the table and the code read side by side
export function scanCode(path: string, text: string, declaredHosts: readonly string[]): { findings: CheckFinding[]; addresses: string[] } {
  const found: CheckFinding[] = [];
  const addresses: string[] = [];
  const seen = new Set<string>();
  const add = (rule: string, line: number, what: string): void => {
    const key = `${rule}\0${line}\0${what}`;
    if (!seen.has(key)) {
      seen.add(key);
      found.push({ check: "reach", rule, path, line, excerpt: excerpt(what) });
    }
  };
  const note = (finding: AuditFinding, suffix: string): void => {
    // The audit rule's `Function(` is case-insensitive, so it also finds every ordinary `function (`; only the capitalised constructor is a tripwire.
    if (finding.rule === "obfuscation" && /^function\s*\($/u.test(finding.found)) {
      return;
    }
    add(`${finding.rule}${suffix}`, finding.line, finding.found);
    if (finding.rule === "address") {
      addresses.push(finding.found);
    }
  };
  const views: { text: string; suffix: string }[] = [{ text, suffix: "" }];
  const joined = decodeEscapes(joinLiterals(text));
  if (joined !== text) {
    views.push({ text: joined, suffix: " (decoded)" });
  }
  for (const view of views) {
    for (const finding of auditBundle(view.text, { hosts: declaredHosts })) {
      note(finding, view.suffix);
    }
    for (const rule of EXTRA_RULES) {
      for (const match of view.text.matchAll(rule.pattern)) {
        add(`${rule.rule}${view.suffix}`, lineOf(view.text, match.index), match[0]);
        if (rule.rule === "special address") {
          addresses.push(match[0]);
        }
      }
    }
  }
  // Payloads hidden in a literal: decoded, scanned again as if written in the open.
  for (const payload of [...decodeEncodedLiterals(joined), ...decodeCodeLists(joined)]) {
    add("encoded payload", 0, payload);
    for (const finding of auditBundle(payload, { hosts: declaredHosts })) {
      note(finding, " (encoded)");
    }
  }
  text.split("\n").forEach((each, index) => {
    // Packed or minified code (long, hardly any whitespace) is code this scan cannot read as written.
    if (each.length > PACKED_LINE && (each.match(/\s/gu)?.length ?? 0) < each.length / 50) {
      add("packed or minified code", index + 1, `${each.length} characters on one line`);
    }
  });
  return { findings: found.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule)), addresses };
}

const TEXT_DECODER = new TextDecoder("utf-8", { fatal: false });

/** The reach of a checked bundle: its manifest and its layout files (as `checkBundle` returns them). */
export function reachOf(manifest: Manifest, files: Readonly<Record<string, Uint8Array>>, options: ReachOptions): Reach {
  const base = { kind: manifest.kind };
  const tripwires: CheckFinding[] = [];
  const addresses: string[] = [];
  if (manifest.kind === "app") {
    const app = manifest.app;
    const capabilities = app.capabilities.map((each) => ({ api: each.api, why: each.why, origins: (each.origins ?? []).map(originsOf) }));
    const secrets = (app.secrets ?? []).map((each) => ({ name: each.name, label: each.label, origins: uniqueSorted(each.origins.map(originsOf)) }));
    const origins = uniqueSorted([...capabilities.flatMap((each) => each.origins), ...secrets.flatMap((each) => each.origins)]);
    const declaredHosts = origins.map(hostOf).filter((host) => host !== "");
    for (const path of Object.keys(files).sort()) {
      if (isCodePath(path) && /\.(?:js|mjs|html|htm|svg|css|json)$/iu.test(path)) {
        const scan = scanCode(path, TEXT_DECODER.decode(files[path] as Uint8Array), declaredHosts);
        tripwires.push(...scan.findings);
        addresses.push(...scan.addresses);
      }
    }
    const apis = new Set(capabilities.map((each) => each.api));
    return {
      ...base,
      capabilities,
      origins,
      secrets,
      hostOps: HOST_OPS.filter((op) => apis.has(op)),
      background: apis.has("background") || (app.server?.schedule?.length ?? 0) > 0,
      schedules: app.server?.schedule?.length ?? 0,
      chatPost: apis.has("chat.post"),
      appsCall: apis.has("apps.call"),
      task: apis.has("task"),
      commands: [],
      undeclaredAddresses: uniqueSorted(addresses.map((each) => (hostOf(each) === "" ? each : hostOf(each)))),
      tripwires,
    };
  }
  const uses = manifest.kind === "skill" ? (manifest.skill.uses ?? []) : [];
  return {
    ...base,
    capabilities: [],
    origins: [],
    secrets: [],
    hostOps: [],
    background: false,
    schedules: 0,
    chatPost: false,
    appsCall: false,
    task: false,
    commands: uses.map((command) => ({ command, category: classifyCommand(command, options.gateOf) })),
    undeclaredAddresses: [],
    tripwires,
  };
}
