/**
 * The Library's contract: everything Sylo made or you kept, one item per thing, each with
 * where it came from and the file it is in your pod. Facts only: the server says
 * what an item is; the app owns how it looks (a document's page, a receipt's slip, a photo's crop).
 *
 *   kind      document · email · photo · receipt · link        (the filters group them: Documents is
 *                                                                document + email; Saved is `by: 'you'`)
 *   by        sylo: Sylo made it or fetched it on an errand · you: you kept it (a photo you sent, a
 *             card you saved from Chat)
 *   source    the errand (its thing in Things opens) or the chat (your words and Sylo's reply)
 *   file      the file in your pod: its name, type, size and path (a link has none: it's an address)
 *
 * The backend doc takes this file as is. Times are ms epoch; money is the contract's `Money` (minor
 * units, ISO currency, and the words it reads as). Search runs on device over these fields.
 */

import { t } from "@lingui/core/macro";
import type { StoredThumbRef } from "@/core/chat/thumb-wire";
import type { CodeLanguage, Person } from "@/mock/cards/types";
import { fileType } from "../../core/files/kind";

export type LibraryKind = "document" | "email" | "photo" | "receipt" | "link";

/** Who put it in your Library: Sylo (made it, or found it on an errand) or you (you kept it). */
export type LibraryBy = "sylo" | "you";

/** Money as every card carries it: minor units, the ISO currency, and how it reads ("$84.12"). */
export type Money = { minor: number; currency: string; display: string };

/** Where it came from. Either opens: an errand its thing in Things; a chat its conversation. */
export type LibrarySource =
  | {
      /** A file your Sylo keeps for you (Files): where it came from, in a line the server's source and the app's words make ("From a browser task on example.com"). */
      kind: "stored";
      at: number;
      line: string;
      /** The site a download came from (a letter disc; the phone never fetches it). */
      site?: string;
    }
  | {
      kind: "errand";
      /** When the errand made or found it. */
      at: number;
      /** Its thing in Things ("expenses"): the link back. */
      thingId: string;
      /** The errand's name as Things shows it ("Travel expenses sent"), kept for when the thing is gone. */
      errand: string;
      /** The step that made or found it ("Filled in the reimbursement form"), server-phrased. */
      step?: string;
      /** Where that step happened (a letter disc; the phone never fetches it). */
      site?: string;
    }
  | {
      kind: "chat";
      at: number;
      /** What you said, in your words. */
      quote: string;
      /** What Sylo said back (markdown's **bold** only). */
      reply?: string;
      /** The turn in your chat, once chats keep ids across sessions (absent on the samples). */
      turnId?: string;
    };

/** The file, in your pod. */
export type PodFile = {
  /** As it saves: "Montreal receipts.pdf". */
  name: string;
  /** Its media type: "application/pdf", "image/webp", "message/rfc822", "text/x-python". */
  mime: string;
  /** Where it lives in your pod: "Drive/receipts/2026-09-14 Porter K7Q2.pdf". */
  path: string;
  bytes: number;
  /** What a stored file's record says besides the above (capability `drive_folders`): when it was last renamed or moved, the device that added it, a picture's size in pixels and date taken, a PDF's pages. */
  changed?: number;
  device?: string;
  px?: { w: number; h: number };
  taken?: number;
  pages?: number;
  /** A file your Sylo keeps (Files) has its id: the bytes are fetched by it. The samples and what you kept from Chat have none. */
  id?: string;
  /** Its SHA-256 (base64url) as the list gave it: the bytes fetched by `id` must hash to it. */
  sha256?: string;
  /** A kept file still waiting for a key to be sealed with: it can be lost with your Sylo's storage until then. */
  waiting?: boolean;
  /** Where a stored file came from (`output`: a file a task made; `download`, `attachment`, `device` and the rest: content from outside). Only what your Sylo made may run its scripts. */
  origin?: string;
};

/** A picture the app can draw: a bundled sample (a module id) or the pod's thumbnail address. */
export type ImageRef = number | { uri: string };

/** What a receipt is for: the app picks its glyph (the kind-glyph library) from it. */
export type ReceiptCategory = "flight" | "stay" | "dining" | "utility" | "government" | "health" | "home" | "shopping";

type Base = {
  id: string;
  title: string;
  by: LibraryBy;
  /** When it came into your Library. */
  addedAt: number;
  /** The folder of the person's own it is in (capability `drive_folders`: a folder's id); none at the top. Only a stored file is ever in one. */
  inFolder?: string;
  /** When it was moved to Trash (ms): set only on the items the Trash view lists. */
  trashedAt?: number;
  source: LibrarySource;
  /** What your Sylo holds this as, when it does: the delete goes to it, once the Undo window has passed. None for the samples and what you kept from Chat. */
  remote?: {
    kind: "file" | "document";
    id: string;
    /** A document's version, so a thumbnail made of an older one is made again. */
    version?: number;
    /** The app whose own folder holds this file: it is looked at there, not edited or deleted one by one, and it is not one of the Drive's own files (change `app_folders`). */
    app?: string;
  };
  /** The reference to the thumbnail your Sylo keeps with it (a list from 162 on carries one when it has one): the tile draws from it, a stale one until it is replaced. */
  thumb?: StoredThumbRef;
  /** What a thumbnail of it is made of: a stored file's SHA-256, a document's version as text. A thumbnail put names it, so one of changed contents is refused. */
  contentOf?: string;
};

export type DocumentItem = Base & {
  kind: "document";
  file: PodFile;
  document: {
    format: "PDF" | "Doc" | "Markdown" | "HTML" | "Code" | "File";
    /** A stored file's format word when it is none of the above: its extension ("PNG", "CSV"). */
    label?: string;
    /** The folder a stored file is in (its `path`), if it is in one. */
    folder?: string;
    /** A page count for PDF and Doc; a line count for code. */
    pages: number;
    /** Its first lines, for the face. */
    excerpt: string;
    /** The whole text (paragraphs split by blank lines; "# " starts a heading), for the viewer. A web page's is its source, or (a document your Sylo wrote, listed) its plain words. */
    body: string;
    /** Code only: its language, for the colours. */
    language?: CodeLanguage;
  };
};

export type EmailItem = Base & {
  kind: "email";
  file: PodFile;
  email: {
    /** The account it went from, masked. */
    from: string;
    to: Person[];
    cc?: Person[];
    subject: string;
    body: string;
    /** When it went (an email kept here was sent: a draft waits in Chat, never here). */
    sentAt: number;
    /** Its attachments; `item` is the attachment's own item in your Library, when it's kept there too. */
    attachments?: { name: string; size: string; item?: string }[];
  };
};

export type PhotoItem = Base & {
  kind: "photo";
  file: PodFile;
  photo: {
    image: ImageRef;
    width: number;
    height: number;
    /** The page in Mepedia it's kept with (Pepper's picture is on Pepper's page). */
    page?: string;
  };
};

export type ReceiptItem = Base & {
  kind: "receipt";
  file: PodFile;
  receipt: {
    merchant: string;
    /** The merchant's site (a letter disc). */
    site?: string;
    category: ReceiptCategory;
    total: Money;
    /** paid: a receipt · due: a bill still to pay (`due` says when). */
    status: "paid" | "due";
    /** When it was paid, or when the bill was issued. */
    date: number;
    due?: number;
    /** How it was paid, as anyone but you sees it: "Visa ···· 4242". */
    paidWith?: string;
    /** The merchant's own number for it ("Booking K7Q2"). */
    reference?: string;
    /** Its lines, as the receipt prints them. */
    lines: { label: string; value: string }[];
  };
};

export type LinkItem = Base & {
  kind: "link";
  link: {
    url: string;
    /** As written ("casalume.ca"); a letter disc, never a fetched favicon. */
    domain: string;
    /** What's there, in a line (from the card it was kept from; the phone never fetches the page). */
    description?: string;
  };
};

export type LibraryItem = DocumentItem | EmailItem | PhotoItem | ReceiptItem | LinkItem;

/** The filters, in order: Saved is what you kept; Documents holds emails too; Files is what your Sylo keeps for you, by folder. */
export const FILTERS = ["all", "saved", "documents", "files", "photos", "receipts"] as const;
export type LibraryFilter = (typeof FILTERS)[number];

export const filterLabel = (f: LibraryFilter): string => {
  switch (f) {
    case "all":
      return t`All`;
    case "saved":
      return t`Saved`;
    case "documents":
      return t`Documents`;
    case "files":
      return t`Files`;
    case "photos":
      return t`Photos`;
    case "receipts":
      return t`Receipts`;
  }
};

/**
 * Whether an item is a picture: a photo item (one your Sylo made or kept), or a file your Sylo keeps whose type is a raster picture, which is what a
 * photo sent in Chat becomes. The type is read where every other screen reads it (core/files/kind.ts), so what is filed under Files by what it is
 * also shows under Photos, whoever put it there. The name may be what makes a vague type a picture, but never what hides an active one: a file whose
 * stored type is markup (an SVG or a page) stays a document, whatever its name ends in.
 */
export function isPicture(item: LibraryItem): boolean {
  if (item.kind === "photo") return true;
  if (item.kind !== "document" || item.remote?.kind !== "file") return false;
  const storedAs = fileType({ name: "", media: item.file.mime });
  return storedAs !== "svg" && storedAs !== "html" && fileType({ name: item.file.name, media: item.file.mime }) === "image";
}

export function inFilter(item: LibraryItem, filter: LibraryFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "saved":
      return item.by === "you";
    case "documents":
      return (item.kind === "document" && item.remote?.kind !== "file") || item.kind === "email";
    case "files":
      return item.remote?.kind === "file";
    case "photos":
      return isPicture(item);
    case "receipts":
      return item.kind === "receipt";
  }
}

/** The file an item is in your pod, or undefined for a link (an address, not a file). */
export function fileOf(item: LibraryItem): PodFile | undefined {
  return item.kind === "link" ? undefined : item.file;
}
