// From sylo3-rs app/src/features/thread/model.ts @ fe58b765 (the desktop path: `blocksToRows`, `toolDetail`, `cleanUserText`); `useThread.ts:954-1037` for `reuseRows`
/**
 * A thread's rows, from the Mac's blocks. Pure (tested): the screen draws rows, never blocks.
 *
 * - user words are your bubbles, with the pictures and files sent with them;
 * - assistant words are the program's bubbles (markdown): each message is its own bubble (blocks of one message read as one);
 * - a run of tool calls is ONE quiet "N steps" row (folded), never raw tool output;
 * - thinking, envelopes and sub-agent (sidechain) work are not drawn here: this is a remote control, not a debugger.
 */
import { withoutSenderTag } from "@sylo/protocol/client/remote-said";
import { deepEqual } from "./deepEqual";
import { wordsOf } from "./outbox";
import { type BlobRef, type Block, isDrawnDataUrl } from "./wire";

/** A picture or file on a message: drawn from `uri` (an inline, allowlisted data url) or asked for by `ref`. */
export type Att = { name: string; uri?: string; ref?: BlobRef; contentType?: string; bytes?: number };
/** One tool call; `atts` are the pictures its result held (an image read, a screenshot). */
export type Step = {
  id: string;
  name: string;
  detail: string;
  /** The whole path the call's file argument named (`detail` keeps its last two segments): where a bare file name in the session's words was written or read. */
  path?: string;
  error?: boolean;
  running?: boolean;
  atts?: Att[];
  /** What the call gave back, as the computer sent it (its output, else its diff, else its summary), cut to what a card shows. */
  out?: string;
  /** The lines a change's diff added and took away, where the computer sent one. */
  diff?: { added: number; removed: number };
};

/** The lines a diff adds and takes away (its own headers and hunk lines left out), or none when there is no diff. */
export function diffCounts(diff: string | undefined): { readonly added: number; readonly removed: number } | undefined {
  if (diff === undefined || diff === "") return undefined;
  let added = 0;
  let removed = 0;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) added += 1;
    else if (line.startsWith("-")) removed += 1;
  }
  return added === 0 && removed === 0 ? undefined : { added, removed };
}

/** The most of a call's output a step keeps for its card. */
const OUT_MAX = 20_000;

/** A call's result as a step's card shows it: the output it printed, else its diff, else the computer's summary of it. */
function outOf(r: { stdout?: string; stderr?: string; diff?: string; summary?: string }): string {
  const printed = [r.stdout, r.stderr].filter((x): x is string => x !== undefined && x !== "").join("\n");
  const out = printed || r.diff || r.summary || "";
  return out.length > OUT_MAX ? `${out.slice(0, OUT_MAX)}\n…` : out;
}

export type Row =
  | {
      kind: "user";
      id: string;
      text: string;
      ts?: string;
      atts?: Att[];
      /** The send key of this message, once it is known (a pending row's, a landed block's). */
      key?: string;
      /** Written by your Sylo, not the person (the Mac says it). */
      bySylo?: true;
      /** How far the computer says it has got, from the transcript (capability `data_receipts`): the only source of Sent, Delivered and Read. */
      receipt?: "sent" | "delivered" | "read";
      /** A message Claude holds behind its running turn (a `queued` block). */
      queued?: boolean;
      /** Sent from here and not yet in the transcript. */
      pending?: true;
      /** A send that failed: its foot offers Retry. */
      failed?: boolean;
      /** Claude holds it for the session's own approval: not failed, so no Retry or Delete; the Allow prompt is its only foot. */
      held?: boolean;
      /** The send is being asked about (the Mac is checked), or cannot be told: look at the session first. */
      doubt?: "checking" | "manual" | "late";
      /** When the words under doubt first went (ms, persisted with the send): "Not sent" is counted from it, so a reload does not restart the wait. */
      doubtSince?: number;
    }
  | { kind: "assistant"; id: string; text: string; streaming?: boolean; ts?: string }
  /** Words another session sent (a `from` on a user block): its own row under who sent it, never the person's bubble and never your Sylo's. */
  | { kind: "peer"; id: string; from: string; text: string; ts?: string }
  | { kind: "steps"; id: string; steps: Step[]; ts?: string }
  | { kind: "notice"; id: string; text: string; tone?: "danger"; rule?: boolean };

const SYSTEM_REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
const COMMAND_TAGS = /<(command-name|command-message|command-args|local-command-stdout|local-command-caveat)>[\s\S]*?<\/\1>/g;
const ATTACHMENT_MANIFEST = /\n*\[?Attachments?\]?:?\s*\n(?:\s*\d+\.\s.*(?:\n|$))+\s*$/;
// a picture the program made smaller adds its own words after the path (`, original 2145x1062, displayed at 2000x990. Multiply ...`)
const IMAGE_NOTE = /\[Image: source: \/[^\]\n]*?\.[A-Za-z0-9]{2,5}(?:, original \d[^\]\n]*)?\]/g;

/** What a user block says, without the harness's own tags (reminders, slash-command plumbing). */
export function cleanUserText(text: string): string {
  // the program's framing of a message another session sent is not the person's: only their own words are in the bubble (the computer strips it too; this holds if it did not)
  return wordsOf(text.replace(IMAGE_NOTE, "").replace(SYSTEM_REMINDER, "").replace(COMMAND_TAGS, "").replace(ATTACHMENT_MANIFEST, "").trim());
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** One line saying what a tool call touched: its file, command, pattern or description. */
export function toolDetail(name: string, input: unknown): string {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const path = str(i.file_path) || str(i.path) || str(i.notebook_path);
  const pick =
    (name === "Bash" && (str(i.description) || str(i.command))) ||
    path.split("/").slice(-2).join("/") ||
    str(i.pattern) ||
    str(i.url) ||
    str(i.query) ||
    str(i.description) ||
    str(i.prompt) ||
    str(i.subject) ||
    "";
  const line = pick.split("\n")[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}

/** The whole path of a call's file argument, for the step to keep. */
function pathOf(input: unknown): { path: string } | undefined {
  const i = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const path = str(i.file_path) || str(i.path) || str(i.notebook_path);
  return path === "" ? undefined : { path: path.length > 1024 ? path.slice(0, 1024) : path };
}

/** A tool's name as a person reads it: an MCP tool by its own last segment. */
export function toolLabel(name: string): string {
  return name.startsWith("mcp__") ? (name.split("__").pop() ?? name) : name;
}

/** The message a block belongs to: `order` is `<ts>#<message uuid>#<index>`, so blocks of one message share the middle. */
function messageOf(b: Block): string {
  return b.order.split("#")[1] || b.id;
}

const byOrder = (a: Block, b: Block): number => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0);

type Picture = NonNullable<Block["image"]>;

const pictureAtt = (m: Picture): Att | undefined => {
  if ("dataUrl" in m) return isDrawnDataUrl(m.dataUrl) ? { name: "Image", uri: m.dataUrl, contentType: m.mediaType } : undefined;
  return { name: "Image", ref: { id: m.ref }, contentType: m.mediaType, bytes: m.bytes };
};

/** The bytes a base64 data URL holds, so an inline file's chip says its true size and not a floor of one. */
export const dataUrlBytes = (url: string): number => {
  const body = url.slice(url.indexOf("base64,") + 7);
  const padding = body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0;
  return Math.floor((body.length * 3) / 4) - padding;
};

const attOf = (b: Block): Att | undefined => {
  if (b.kind === "image" && b.image) return pictureAtt(b.image);
  if (b.kind === "file" && b.file) {
    const base: Att = { name: b.file.title || "Attachment", contentType: b.file.mediaType };
    if ("dataUrl" in b.file) {
      const sized = { ...base, bytes: dataUrlBytes(b.file.dataUrl) };
      return isDrawnDataUrl(b.file.dataUrl) ? { ...sized, uri: b.file.dataUrl } : sized;
    }
    return { ...base, ref: { id: b.file.ref }, bytes: b.file.bytes };
  }
  return undefined;
};

/** Whether the words are only whitespace and invisible format characters (a zero-width space is Cf, which `trim` keeps): no bubble to draw. */
export const isInvisible = (text: string): boolean => /^[\s\p{Cf}\p{Zs}]*$/u.test(text);

/** Blocks, in any order, as rows. Pure and total: an unknown kind draws nothing. */
export function blocksToRows(blocks: readonly Block[]): Row[] {
  const rows: Row[] = [];
  const toolAt = new Map<string, [number, number]>();
  const userMsg = new Map<string, number>();
  const assistantMsg = new Map<string, string>();
  const sorted = [...blocks].sort(byOrder);
  // A queued block and its landed twin are one message: the queued half goes once the user turn has landed (a message taken mid-turn never lands: its queued block stays)
  const landed = new Set(sorted.filter((b) => b.kind === "text" && b.role === "user").map((b) => cleanUserText(b.text ?? "")));
  // A queued block skipped for its landed twin hands its send key to that twin (the program's own record of the taken message carries none), one key to one row, in order
  const keysOf = new Map<string, string[]>();
  for (const b of sorted) {
    if (b.kind !== "queued" || !b.key || !landed.has(cleanUserText(b.text ?? ""))) continue;
    const words = cleanUserText(b.text ?? "");
    keysOf.set(words, [...(keysOf.get(words) ?? []), b.key]);
  }
  const userRow = (b: Block): Extract<Row, { kind: "user" }> | undefined => {
    const at = userMsg.get(messageOf(b));
    const r = at === undefined ? undefined : rows[at];
    return r?.kind === "user" && at === rows.length - 1 ? r : undefined;
  };
  for (const b of sorted) {
    if (b.sidechain || b.kind === "envelope" || b.kind === "thinking") continue;
    if (b.kind === "queued" && landed.has(cleanUserText(b.text ?? ""))) continue;
    if (b.kind === "text" || b.kind === "queued") {
      const user = b.role === "user" || b.kind === "queued";
      const text = user ? cleanUserText(b.text ?? "") : (b.text ?? "").trim();
      if (!text || (!user && isInvisible(text))) continue;
      // a keyed block whose Mac still marks a peer sender is the person's own send (the key names it): draw it as their bubble, not a peer row
      if (user && b.kind === "text" && b.from && !b.key) {
        rows.push({ kind: "peer", id: b.id, from: b.from, text, ...(b.ts ? { ts: b.ts } : null) });
        continue;
      }
      if (user) {
        const same = userRow(b);
        // two messages the person typed are two bubbles, though the program wrote them as the parts of one record: their keys differ
        if (same && !(b.key && same.key && b.key !== same.key)) {
          same.text = same.text ? `${same.text}\n\n${text}` : text;
          if (b.key && !same.key) same.key = b.key;
          if (b.receipt) same.receipt = b.receipt;
          continue;
        }
        userMsg.set(messageOf(b), rows.length);
        const key = b.key ?? (b.kind === "text" && b.by !== "sylo" ? keysOf.get(text)?.shift() : undefined);
        rows.push({
          kind: "user",
          id: b.id,
          // a lab Sylo's words open with `[From <name>]` for the session's model; the bubble's caption says who sent them
          text: b.by === "sylo" ? withoutSenderTag(text) : text,
          ...(b.ts ? { ts: b.ts } : null),
          ...(key ? { key } : null),
          ...(b.receipt ? { receipt: b.receipt } : null),
          ...(b.by === "sylo" ? { bySylo: true as const } : null),
          ...(b.kind === "queued" ? { queued: true } : null),
        });
      } else if (b.role === "assistant") {
        const last = rows[rows.length - 1];
        // Words of one message split across blocks read as one bubble; another message is a bubble of its own, in order.
        if (last?.kind === "assistant" && assistantMsg.get(last.id) === messageOf(b)) rows[rows.length - 1] = { ...last, text: `${last.text}\n\n${text}` };
        else {
          assistantMsg.set(b.id, messageOf(b));
          rows.push({ kind: "assistant", id: b.id, text, ...(b.ts ? { ts: b.ts } : null) });
        }
      } else rows.push({ kind: "notice", id: b.id, text });
    } else if (b.kind === "tool_use" && b.tool) {
      const step: Step = { id: b.id, name: b.tool.name, detail: toolDetail(b.tool.name, b.tool.input), running: true, ...pathOf(b.tool.input) };
      // (a call with no result block yet is running while the session works; `withStreaming` settles it otherwise)
      const last = rows[rows.length - 1];
      if (last?.kind === "steps") {
        toolAt.set(b.tool.id, [rows.length - 1, last.steps.length]);
        rows[rows.length - 1] = { ...last, steps: [...last.steps, step] };
      } else {
        toolAt.set(b.tool.id, [rows.length, 0]);
        rows.push({ kind: "steps", id: b.id, steps: [step], ...(b.ts ? { ts: b.ts } : null) });
      }
    } else if (b.kind === "tool_result" && b.result) {
      const at = toolAt.get(b.result.toolUseId);
      const row = at ? rows[at[0]] : undefined;
      if (at && row?.kind === "steps") {
        const shown = (b.result.images ?? []).flatMap((m) => pictureAtt(m) ?? []);
        const out = outOf(b.result);
        const diff = diffCounts(b.result.diff);
        const steps = row.steps.map((s, i) =>
          i === at[1]
            ? {
                ...s,
                ...(b.result?.isError ? { error: true } : null),
                ...(shown.length > 0 ? { atts: shown } : null),
                ...(out !== "" ? { out } : null),
                ...(diff ? { diff } : null),
                running: false,
              }
            : s,
        );
        rows[at[0]] = { ...row, steps };
      }
    } else if (b.kind === "notice") {
      const text = (b.text ?? "").trim();
      if (text) rows.push({ kind: "notice", id: b.id, text, ...(b.subtype === "compact_boundary" ? { rule: true } : null) });
    } else if (b.kind === "image" || b.kind === "file") {
      const att = attOf(b);
      if (att === undefined) continue;
      if (b.role === "user") {
        const same = userRow(b);
        if (same) same.atts = [...(same.atts ?? []), att];
        else {
          userMsg.set(messageOf(b), rows.length);
          rows.push({ kind: "user", id: b.id, text: "", ...(b.ts ? { ts: b.ts } : null), atts: [att], ...(b.key ? { key: b.key } : null) });
        }
      } else rows.push({ kind: "notice", id: b.id, text: b.kind === "image" ? "Claude showed an image" : `File: ${att.name}` });
    }
  }
  return rows;
}

/**
 * The last assistant row is still being written while the session works and nothing came after it. A pure step after `blocksToRows`, so a block never
 * carries it.
 */
const settled = (r: Row): Row => (r.kind === "steps" && r.steps.some((x) => x.running) ? { ...r, steps: r.steps.map(({ running: _r, ...rest }) => rest) } : r);

export function withStreaming(rows: Row[], working: boolean): Row[] {
  if (!working) return rows.some((r) => r.kind === "steps" && r.steps.some((x) => x.running)) ? rows.map(settled) : rows;
  const last = rows[rows.length - 1];
  if (last?.kind !== "assistant") return rows;
  return [...rows.slice(0, -1), { ...last, streaming: true }];
}

/**
 * The rows of this build over the rows of the last: a row that says the same keeps its object, so a list that draws a row only when its object changed
 * draws the row that changed and no other. (RS `useThread.ts:954-1037`, the depth-4 compare.) The array is the last one itself when nothing changed.
 */
export function reuseRows(prev: readonly Row[], next: Row[]): Row[] {
  const byId = new Map<string, Row>();
  for (const r of prev) byId.set(r.id, r);
  let same = prev.length === next.length;
  const out = next.map((r, i) => {
    const was = byId.get(r.id);
    const keep = was !== undefined && deepEqual(was, r) ? was : r;
    if (keep !== prev[i]) same = false;
    return keep;
  });
  return same ? (prev as Row[]) : out;
}
