/**
 * The Library's words: what a kind is called, sizes, when, the source's line, and search. Plain
 * functions (no Intl), so iOS, Android and the web print the same words (as Things' clock does).
 *
 *   kindWord(item)          // "PDF", "Email", "Photo", "Receipt", "Link", "Python"
 *   size(2_400_000)         // "2.4 MB" (a no-break space before the unit)
 *   added(at, now)          // "Today at 9:41 AM", "Yesterday at 8:12 PM", "Wed, Sep 16"
 *   matches(item, 'porter') // search: every word must appear somewhere in it (accents ignored)
 *   moreWords("loading")    // "More of your Drive is still loading."
 */

import { plural, t } from "@lingui/core/macro";
import type { KindGlyphId } from "@/design/glyphs/sylo-kinds";
import { LANGUAGE_NAME } from "@/features/chat/cards/artifacts/syntax";
import { date, dayDiff, short, stamp } from "@/features/things/time";
import { i18n } from "@/i18n";
import type { LibraryFilter, LibraryItem, ReceiptCategory } from "./types";
import { filterLabel, inFilter } from "./types";

const NB = " ";

/**
 * What the list says of the documents still to come, under it: while a long Library is read a page at a time, that more is loading; when the read stopped
 * short, that some are not here and how to ask again. Null once the last page has come, so the list never says it is whole before it is.
 */
export function moreWords(more: "loading" | "stopped" | null, again: "pull" | "reopen"): string | null {
  if (more === null) return null;
  if (more === "loading") return t`More of your Drive is still loading.`;
  return again === "pull"
    ? t`Some items haven’t loaded yet. Pull down to load the rest.`
    : t`Some items haven’t loaded yet. Open your Drive again to load the rest.`;
}

/** What it is, in a word: the format for a document, else the kind. */
export function kindWord(item: LibraryItem): string {
  switch (item.kind) {
    case "document":
      if (item.file.mime.startsWith("video/")) return t`Video`;
      if (item.document.format === "File") return item.document.label ?? t`File`;
      return item.document.format === "Code" && item.document.language ? LANGUAGE_NAME[item.document.language] : formatWord(item.document.format);
    case "email":
      return t`Email`;
    case "photo":
      return t`Photo`;
    case "receipt":
      return item.receipt.status === "due" ? t`Bill` : t`Receipt`;
    case "link":
      return t`Link`;
  }
}

/** The word for a document's format: PDF, HTML and Markdown are names and stay as they are; the rest is a plain word. */
export function formatWord(format: Extract<LibraryItem, { kind: "document" }>["document"]["format"]): string {
  switch (format) {
    case "Doc":
      return t`Doc`;
    case "Code":
      return t`Code`;
    case "File":
      return t`File`;
    default:
      return format;
  }
}

/** Bytes as people read them: "2.4 MB", "184 KB", "1 KB" (never "0 KB": `sizeOf` says nothing is nothing). */
export function size(bytes: number): string {
  if (bytes >= 1e12) return `${round1(bytes / 1e12)}${NB}TB`;
  if (bytes >= 1e9) return `${round1(bytes / 1e9)}${NB}GB`;
  if (bytes >= 1e6) return `${bytes >= 1e7 ? Math.round(bytes / 1e6) : round1(bytes / 1e6)}${NB}MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))}${NB}KB`;
}

/** "1 item", "3 items". */
export const itemCount = (n: number): string => plural(n, { one: "# item", other: "# items" });

/** The wide toolbar's count: how many shown, whether more are on their way or never came, and how many are picked. */
export function countLine(shown: number, more: "loading" | "stopped" | null, picked: number): string {
  const base =
    more === "loading"
      ? plural(shown, { one: "# item, more loading…", other: "# items, more loading…" })
      : more === "stopped"
        ? plural(shown, { one: "# item so far", other: "# items so far" })
        : itemCount(shown);
  return picked ? t`${base}, ${picked} selected` : base;
}

/** What the foot of the list says: that samples are samples, or that a delete can be undone. `drag` is the wide web's way out of a file. */
export function footWords(name: string, mock: boolean, drag: boolean): string {
  if (!mock) return t`Files ${name} keeps for you stay until you delete them. Deleted files stay in Trash for 30 days.`;
  return drag
    ? t`These are samples, so you can see how your Drive works. None of them is a file of yours, and what you save, share or drag out is made from the sample.`
    : t`These are samples, so you can see how your Drive works. None of them is a file of yours, and what you save or share is made from the sample.`;
}

/** `size`, except that no bytes at all is "0 KB": a part, an app or the room left that holds nothing says so. */
export const sizeOf = (bytes: number): string => (bytes <= 0 ? `0${NB}KB` : size(bytes));

const round1 = (n: number) => i18n.number(Math.round(n * 10) / 10);

/** When it came in, as people say it: "Today at 9:41 AM", "Yesterday at 8:12 PM", "Wed, Sep 16". */
export function added(at: number, now: number): string {
  const diff = dayDiff(now, at);
  const time = stamp(at);
  if (diff === 0) return t`Today at ${time}`;
  if (diff === -1) return t`Yesterday at ${time}`;
  return date(at, now);
}

/** A page's place in a document ("Page 2 of 6"). */
export const pageOf = (page: number, of: number): string => t`Page ${page} of ${of}`;

/** A name and its size, said together ("Receipt.pdf, 184 KB"). */
export const nameAndSize = (name: string, bytes: string): string => t`${name}, ${bytes}`;

/** A date and its time, "Wed, Sep 16 at 9:41 AM", for a fact row. */
export function dayAtTime(at: number, now: number): string {
  const dayWord = date(at, now);
  const time = stamp(at);
  return t`${dayWord} at ${time}`;
}

/** The short form for a tile's meta line: "9:41 AM", "Yesterday", "Sat", "Sep 14". */
export const when = short;

/** "Wed, Sep 16" (+ the year when it isn't this one). */
export const day = date;

/** A tile's one meta line: when it came in, then what it weighs ("Yesterday · 48 KB"); a link, that it's a link (its face shows the site). */
export function metaLine(item: LibraryItem, now: number): string {
  if (item.kind !== "link" && item.file.waiting) return `${when(item.addedAt, now)}${NB}· ${t`Waiting to be stored`}`;
  return `${when(item.addedAt, now)}${NB}· ${item.kind === "link" ? t`Link` : size(item.file.bytes)}`;
}

/** A video's length as a clock: "0:42", "1:23", "1:02:03" (past an hour). Whole seconds, rounded down; under a second is "0:01" so a clip never reads as empty. */
export function lengthLabel(ms: number): string {
  const total = Math.max(1, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** The length a video's thumbnail carries (the device that made it read it), as a clock, or null for anything else. */
export function videoLength(item: LibraryItem): string | null {
  if (item.kind !== "document" || !item.file.mime.startsWith("video/") || item.thumb?.ms === undefined) return null;
  return lengthLabel(item.thumb.ms);
}

/** A document's page count, or a script's lines. */
export function pagesWord(item: LibraryItem): string | null {
  if (item.kind !== "document") return null;
  const n = item.document.pages;
  if (n <= 0) return null;
  if (item.document.format === "Code") return plural(n, { one: "# line", other: "# lines" });
  return plural(n, { one: "# page", other: "# pages" });
}

/** "PDF · 6 pages · 2.4 MB · Added Today at 9:41 AM": the facts line and when it came in. */
export function addedFacts(item: LibraryItem, now: number): string {
  const facts = factsLine(item);
  const when = added(item.addedAt, now);
  return t`${facts} · Added ${when}`;
}

/** What several selected items are, by kind: "2 emails, 3 photos, 1 PDF file". */
export function kindsLine(items: readonly LibraryItem[]): string {
  const held = new Map<string, { n: number; item: LibraryItem }>();
  for (const i of items) {
    const key = i.kind === "document" ? `document:${kindWord(i)}` : i.kind === "receipt" ? `receipt:${i.receipt.status}` : i.kind;
    const have = held.get(key);
    if (have) have.n += 1;
    else held.set(key, { n: 1, item: i });
  }
  return [...held.values()]
    .map(({ n, item }) => {
      switch (item.kind) {
        case "email":
          return plural(n, { one: "# email", other: "# emails" });
        case "photo":
          return plural(n, { one: "# photo", other: "# photos" });
        case "link":
          return plural(n, { one: "# link", other: "# links" });
        case "receipt":
          return item.receipt.status === "due" ? plural(n, { one: "# bill", other: "# bills" }) : plural(n, { one: "# receipt", other: "# receipts" });
        case "document": {
          const word = kindWord(item);
          return plural(n, { one: `# ${word} file`, other: `# ${word} files` });
        }
      }
    })
    .join(", ");
}

/** The facts line under an item's title: "PDF · 6 pages · 2.4 MB", "Photo · 768 × 768 · 134 KB", "Link · casalume.ca". */
export function factsLine(item: LibraryItem): string {
  const parts = [kindWord(item)];
  const pages = pagesWord(item);
  if (pages) parts.push(pages);
  const length = videoLength(item);
  if (length) parts.push(length);
  if (item.kind === "photo") parts.push(`${item.photo.width}${NB}×${NB}${item.photo.height}`);
  if (item.kind === "link") parts.push(item.link.domain);
  else parts.push(size(item.file.bytes));
  return parts.join(`${NB}· `);
}

/** The kind-glyph a receipt draws (the kind-glyph library, a fixed decision). */
export const RECEIPT_GLYPH: Record<ReceiptCategory, KindGlyphId> = {
  flight: "flight",
  stay: "hotel",
  dining: "dining",
  utility: "home",
  government: "passport",
  health: "eye",
  home: "wrench",
  shopping: "package",
};

/** "Due Wed, Oct 21" · "Paid Sep 14" (a bill says when it's due; a receipt when it was paid). */
export function receiptState(item: LibraryItem, now: number): string | null {
  if (item.kind !== "receipt") return null;
  const r = item.receipt;
  if (r.status === "due" && r.due) {
    const due = date(r.due, now);
    return t`Due ${due}`;
  }
  const paid = date(r.date, now);
  return t`Paid ${paid}`;
}

/** A line's label and its value ("Subtotal: $12.00"); one message so a language may set its colon its own way. */
export function labelled(label: string, value: string): string {
  return t`${label}: ${value}`;
}

/** How a receipt was paid ("Paid with Visa ···· 4242"). */
export const paidWith = (how: string): string => t`Paid with ${how}`;

/** The plain words of an item (search, Android's Share, a screen reader's summary). */
export function plainText(item: LibraryItem): string {
  switch (item.kind) {
    case "document":
      return item.document.body.replace(/^# /gm, "").replace(/^---$/gm, "");
    case "email":
      return `${item.email.subject}\n\n${item.email.body}`;
    case "photo":
      return item.title;
    case "receipt": {
      const r = item.receipt;
      return [r.merchant, ...r.lines.map((l) => labelled(l.label, l.value)), t`Total: ${r.total.display}`, r.paidWith ? paidWith(r.paidWith) : ""]
        .filter(Boolean)
        .join("\n");
    }
    case "link":
      return [item.title, item.link.description, item.link.url].filter(Boolean).join("\n");
  }
}

// ───────────────────────────────────────── search (on device)

/** Lower case, accents off ("Hôtel" finds "hotel"), curly quotes straight. */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[’‘]/g, "'").toLowerCase();
}

/** Everything a search looks through: names, where it came from, and what's in it. */
function haystack(item: LibraryItem): string {
  const parts: string[] = [item.title, kindWord(item)];
  const s = item.source;
  if (s.kind === "errand") parts.push(s.errand, s.step ?? "", s.site ?? "");
  else if (s.kind === "stored") parts.push(s.line);
  else parts.push(s.quote, s.reply ?? "");
  if (item.kind !== "link") parts.push(item.file.name);
  if (item.kind === "document" && item.document.folder) parts.push(item.document.folder);
  switch (item.kind) {
    case "document":
      parts.push(item.document.body);
      break;
    case "email":
      parts.push(
        item.email.subject,
        item.email.body,
        ...item.email.to.map((p) => `${p.name} ${p.address}`),
        ...(item.email.attachments ?? []).map((a) => a.name),
      );
      break;
    case "photo":
      parts.push(item.photo.page ?? "");
      break;
    case "receipt":
      parts.push(
        item.receipt.merchant,
        item.receipt.site ?? "",
        item.receipt.total.display,
        item.receipt.reference ?? "",
        ...item.receipt.lines.map((l) => `${l.label} ${l.value}`),
      );
      break;
    case "link":
      parts.push(item.link.domain, item.link.url, item.link.description ?? "");
      break;
  }
  return fold(parts.join(" \n "));
}

const cache = new WeakMap<LibraryItem, string>();

/** Every word of the query appears somewhere in the item (in any order). An empty query matches all. */
export function matches(item: LibraryItem, query: string): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  let hay = cache.get(item);
  if (hay === undefined) {
    hay = haystack(item);
    cache.set(item, hay);
  }
  return words.every((w) => hay.includes(w));
}

/** The folder a stored file is in, or undefined for one that is in none and for every other item. */
export function folderOf(item: LibraryItem): string | undefined {
  return item.kind === "document" && item.remote?.kind === "file" ? item.document.folder : undefined;
}

/** The value of the folder chip for the files that are in no folder. */
export const NO_FOLDER = "";

/** The folders the stored files are in, most files first then by name, with how many each holds; the files in none count under `NO_FOLDER`. */
export function foldersOf(items: readonly LibraryItem[]): { folder: string; count: number }[] {
  const held = new Map<string, number>();
  for (const i of items) {
    if (i.remote?.kind !== "file") continue;
    const f = folderOf(i) ?? NO_FOLDER;
    held.set(f, (held.get(f) ?? 0) + 1);
  }
  return [...held.entries()].map(([folder, count]) => ({ folder, count })).sort((a, b) => b.count - a.count || a.folder.localeCompare(b.folder));
}

/** What a filter, a folder (the Files filter's) and a search leave, in the Library's order. */
export function visible(items: readonly LibraryItem[], filter: LibraryFilter, query: string, folder?: string): LibraryItem[] {
  return items.filter((i) => inFilter(i, filter) && (filter !== "files" || folder === undefined || (folderOf(i) ?? NO_FOLDER) === folder) && matches(i, query));
}

/** How many items each filter holds (the chips' and the sidebar's counts). */
export function counts(items: readonly LibraryItem[]): Record<LibraryFilter, number> {
  const out = { all: 0, saved: 0, documents: 0, files: 0, photos: 0, receipts: 0 } as Record<LibraryFilter, number>;
  for (const f of Object.keys(out) as LibraryFilter[]) out[f] = items.filter((i) => inFilter(i, f)).length;
  return out;
}

/** The empty state for a filter, or a search that found nothing: what the place holds, and what fills it. */
export function emptyWords(filter: LibraryFilter, query: string, name: string): { title: string; body: string } {
  const q = query.trim();
  if (q) {
    return { title: t`Nothing matches “${q}”`, body: t`Search looks through names, where things came from, and the words inside them.` };
  }
  switch (filter) {
    case "all":
      return {
        title: t`Nothing here yet`,
        body: t`What ${name} makes for you lands here: letters, forms, receipts from your errands. So does anything you keep from a chat.`,
      };
    case "saved":
      return { title: t`Nothing saved yet`, body: t`What you keep lands here: a photo you send, a link or a card you save from a chat.` };
    case "documents":
      return { title: t`No documents yet`, body: t`Letters, forms and emails ${name} writes for you land here.` };
    case "files":
      return { title: t`No files yet`, body: t`What ${name} downloads or makes for you, and what you add, is kept here, in folders.` };
    case "photos":
      return { title: t`No photos yet`, body: t`Photos you send ${name} in Chat, and pictures it makes, land here.` };
    case "receipts":
      return { title: t`No receipts yet`, body: t`Bills and receipts from your errands land here, with what was paid and where.` };
  }
}

export { filterLabel };
