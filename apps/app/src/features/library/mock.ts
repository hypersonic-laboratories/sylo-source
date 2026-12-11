/**
 * The Library's samples: what the same believable weeks as Chat, Things and Mepedia would leave in
 * it. Every item is something the app already shows somewhere, with the same words and numbers:
 *
 *   Chat's cards        the letter to your landlord and the receipts script (their own text, read from
 *                       the cards' scenarios), the Toronto Hydro bill ($84.12, due Oct 21)
 *   Things              the travel expenses errand (the six Montreal receipts, the PDF of them for Priya,
 *                       the reimbursement form, the email that went with them), Maya's passport renewal
 *                       (the form and its $57 fee), the kitchen tap (Northside's $180), the contact
 *                       lenses ($96 on Aug 14), the dinner errand (Casa Lume), the Sony watch
 *   Mepedia             the photos you sent in Chat that its pages keep (Pepper, Sam, Nora, Priya)
 *   the Vault           the cards they were paid with (Visa ···· 4242 for travel and the passport,
 *                       Mastercard ···· 5100 for the lenses)
 *
 *   buildLibrary(Date.now())            // the story; also 'empty'
 *
 * Times are computed from the clock you pass where the story is relative (as Things does: the
 * expenses went two days ago), and the story's fixed dates where it has them (the Montreal trip,
 * Sep 14–17; the passport, Sep 16; the lenses, Aug 14).
 *
 * Honesty: these are samples. Nothing here is a file of yours, and the screen's footnote
 * says so. Every action is real inside the app: Delete removes an item (with Undo), Save to Files and
 * Share make the file from what the item holds (a PDF of a letter's words, the photo itself).
 */

import { shownRef } from "@sylo/protocol/client/artifacts";
import type { FileRef } from "@sylo/protocol/client/files";
import { buildPages } from "@/features/mepedia/mock";
import { dayAt, HOUR, MINUTE, weekday } from "@/features/things/time";
import { SCENARIOS as ARTIFACT_SCENARIOS, CODE_PROMPT, DOCUMENT_PROMPT } from "@/mock/cards/artifacts";
import { HEAT_PUMP, SEMI_CHARMED } from "@/mock/cards/pages";
import { SAMPLE_PICTURE_REFS } from "@/mock/cards/pictures";
import { HYDRO_PROMPT, hydroBill } from "@/mock/cards/requests";
import type { CodeArtifact, DocumentArtifact, EmailDraft } from "@/mock/cards/types";
import type { Scenario } from "@/mock/events";
import { madeFile } from "./files";
import { folderOfSample } from "./sample-folders";
import { buildPagesLibrary } from "./sample-pages";
import { itemFromFile, itemFromPicture } from "./stored";
import type { DocumentItem, EmailItem, LibraryItem, LinkItem, Money, PhotoItem, ReceiptItem } from "./types";

export type LibraryDevSet = "default" | "empty" | "pages";

/** The story's fixed dates (2026), as in Things and Mepedia. */
const fixed = (month: number, day: number, hour = 9, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();

/** "$1,284.60": by hand, no Intl (as Things' clock words), so every platform prints the same. */
export function dollars(minor: number): string {
  const whole = Math.floor(minor / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${whole}.${String(minor % 100).padStart(2, "0")}`;
}

const cad = (minor: number): Money => ({ minor, currency: "CAD", display: dollars(minor) });

/** The errands' names as Things shows them (features/things/mock.ts): the screen prefers the live title. */
const ERRAND = {
  expenses: "Travel expenses sent",
  passport: "Maya’s passport renewal",
  tap: "Kitchen tap fixed",
  lenses: "Contact lenses",
  dinner: "Dinner for 4, Friday",
  headphones: "Sony WH-1000XM6 under $400",
} as const;

/** The artifact a card scenario hands over (its `artifact` event). */
function artifactOf(s: Scenario) {
  for (const e of s.events) if (e.event.type === "artifact") return e.event.artifact;
  return undefined;
}

/** Sylo's words in a scenario, as the chat streamed them. */
function replyOf(s: Scenario): string {
  return s.events
    .map((e) => (e.event.type === "text.delta" ? e.event.text : ""))
    .join("")
    .trim();
}

/** UTF-8 length of a text, for a text file's size. */
function utf8Bytes(s: string): number {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

/** The bundled photos' real sizes (assets/mepedia/*.webp), so a photo's size is the file you'd save. */
const PHOTO_BYTES: Record<string, number> = { sam: 54_520, nora: 66_028, priya: 60_922, pepper: 134_262, dan: 69_570 };

const AAA = "A".repeat(43);

/** The Files your Sylo keeps, as `files_page` lists them: a PDF a browser task downloaded, what a task made, a file waiting for its key, and one you sent. */
function sampleFiles(now: number): LibraryItem[] {
  const at = (days: number, hour: number, minute: number) => new Date(dayAt(now, days, hour, minute)).toISOString();
  const ref = (n: string, over: Partial<FileRef>): FileRef => ({
    id: `f${n}`.padEnd(22, "A"),
    name: "File",
    media: "application/octet-stream",
    size: 1000,
    sha256: AAA,
    source: { kind: "output" },
    at: at(0, 9, 0),
    waiting: false,
    words: false,
    ...over,
  });
  return [
    ref("1", {
      name: "Porter boarding pass YUL to YYZ.pdf",
      media: "application/pdf",
      size: 184_300,
      path: "Downloads/Travel",
      source: { kind: "download", origin: "https://www.flyporter.com/en-ca/manage-booking" },
      at: at(0, 8, 41),
    }),
    ref("2", {
      name: "Casa Lume menu.png",
      media: "image/png",
      size: 2_410_000,
      path: "Downloads/Travel",
      source: { kind: "download", origin: "https://casalume.ca/menu" },
      at: at(-1, 17, 5),
    }),
    ref("3", { name: "September expenses.csv", media: "text/csv", size: 6_400, path: "Reports", source: { kind: "output" }, at: at(-2, 15, 20) }),
    ref("4", {
      name: "Lease renewal draft.docx",
      media: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      size: 52_900,
      source: { kind: "output" },
      at: at(-3, 11, 2),
      waiting: true,
    }),
    ref("5", { name: "Maya school form.pdf", media: "application/pdf", size: 312_000, source: { kind: "attachment" }, at: at(-4, 19, 30) }),
  ].map(itemFromFile);
}

export function buildLibrary(now: number, set: LibraryDevSet = "default"): LibraryItem[] {
  if (set === "empty") return [];
  if (set === "pages") return buildPagesLibrary();

  // ── from Chat's cards ──────────────────────────────────────────────────────────────────────────
  const letterChat = ARTIFACT_SCENARIOS.document();
  const letter = artifactOf(letterChat) as DocumentArtifact;
  const codeChat = ARTIFACT_SCENARIOS.code();
  const code = artifactOf(codeChat) as CodeArtifact;
  const emailChat = ARTIFACT_SCENARIOS.email();
  const email = artifactOf(emailChat) as EmailDraft;
  const bill = hydroBill();

  const letterItem: DocumentItem = {
    id: "letter-faucet",
    kind: "document",
    title: letter.title,
    by: "sylo",
    addedAt: dayAt(now, -1, 20, 12),
    source: { kind: "chat", at: dayAt(now, -1, 20, 11), quote: DOCUMENT_PROMPT, reply: replyOf(letterChat) },
    file: { name: "Letter to your landlord.pdf", mime: "application/pdf", path: "Drive/documents/Letter to your landlord.pdf", bytes: 48_200 },
    document: { format: letter.format === "Doc" ? "Doc" : "PDF", pages: letter.pages, excerpt: letter.excerpt, body: letter.body ?? letter.excerpt },
  };

  const scriptItem: DocumentItem = {
    id: "script-receipts",
    kind: "document",
    title: code.title,
    by: "sylo",
    addedAt: dayAt(now, -2, 15, 12),
    source: { kind: "chat", at: dayAt(now, -2, 15, 10), quote: CODE_PROMPT, reply: replyOf(codeChat) },
    file: { name: code.filename ?? "script.py", mime: "text/x-python", path: `Drive/documents/${code.filename ?? "script.py"}`, bytes: utf8Bytes(code.code) },
    document: {
      format: "Code",
      pages: code.code.replace(/\n+$/, "").split("\n").length,
      excerpt: code.code.split("\n").slice(0, 6).join("\n"),
      body: code.code,
      language: code.language,
    },
  };

  const pageItem = (id: string, title: string, body: string, at: number): DocumentItem => ({
    id,
    kind: "document",
    title,
    by: "sylo",
    addedAt: dayAt(now, -at, 11, 32),
    source: { kind: "chat", at: dayAt(now, -at, 11, 30), quote: `Tell me about ${title}`, reply: replyOf(letterChat) },
    file: { name: `${title}.md`, mime: "text/markdown", path: `Drive/documents/${title}.md`, bytes: utf8Bytes(body) },
    document: { format: "Markdown", pages: Math.max(1, Math.ceil(utf8Bytes(body) / 3000)), excerpt: body.slice(0, 600), body },
  });
  const heatPumpItem = pageItem("page-heat-pump", "How a heat pump works", HEAT_PUMP, 0);
  const semiCharmedItem = pageItem("page-semi-charmed", "Semi-Charmed Life", SEMI_CHARMED, 1);

  const hydro: ReceiptItem = {
    id: "hydro-september",
    kind: "receipt",
    title: "Toronto Hydro, September",
    by: "sylo",
    addedAt: dayAt(now, -1, 9, 14),
    source: { kind: "chat", at: dayAt(now, -1, 9, 12), quote: HYDRO_PROMPT, reply: replyOf(bill) },
    file: { name: "Toronto Hydro, September 2026.pdf", mime: "application/pdf", path: "Drive/receipts/2026-10-03 Toronto Hydro.pdf", bytes: 212_400 },
    receipt: {
      merchant: "Toronto Hydro",
      site: "torontohydro.com",
      category: "utility",
      total: cad(8412),
      status: "due",
      date: fixed(10, 3, 6, 0),
      due: fixed(10, 21, 23, 59),
      reference: "Account ending 0187",
      lines: [
        { label: "Period", value: "September 2026" },
        { label: "Electricity", value: "$61.37" },
        { label: "Delivery", value: "$13.07" },
        { label: "HST", value: "$9.68" },
        { label: "Last month", value: "$93.52" },
      ],
    },
  };

  // ── the travel expenses errand (Things: "Travel expenses sent", two days ago) ──────────────────
  // the six receipts Sylo read in your email, the PDF of them Priya asked for, the form, the email
  const found = dayAt(now, -2, 15, 34);
  const expenses = (at: number, step: string) => ({ kind: "errand" as const, at, thingId: "expenses", errand: ERRAND.expenses, step });

  const porterOut: ReceiptItem = {
    id: "porter-k7q2",
    kind: "receipt",
    title: "Porter, Toronto to Montreal",
    by: "sylo",
    addedAt: found,
    source: expenses(found, "Read your receipts in Gmail"),
    file: { name: "porter-booking-K7Q2.pdf", mime: "application/pdf", path: "Drive/receipts/2026-09-14 Porter K7Q2.pdf", bytes: 91_800 },
    receipt: {
      merchant: "Porter Airlines",
      site: "flyporter.com",
      category: "flight",
      total: cad(20615),
      status: "paid",
      date: fixed(9, 14, 6, 40),
      paidWith: "Visa ···· 4242",
      reference: "Booking K7Q2",
      lines: [
        { label: "Flight", value: "Toronto (YYZ) to Montreal (YUL)" },
        { label: "Departs", value: "Mon, Sep 14 · 8:05 AM" },
        { label: "Fare", value: "$171.00" },
        { label: "Taxes and fees", value: "$35.15" },
      ],
    },
  };
  const porterBack: ReceiptItem = {
    ...porterOut,
    id: "porter-k7q9",
    title: "Porter, Montreal to Toronto",
    file: { name: "porter-booking-K7Q9.pdf", mime: "application/pdf", path: "Drive/receipts/2026-09-17 Porter K7Q9.pdf", bytes: 92_300 },
    receipt: {
      ...porterOut.receipt,
      date: fixed(9, 17, 15, 20),
      reference: "Booking K7Q9",
      lines: [
        { label: "Flight", value: "Montreal (YUL) to Toronto (YYZ)" },
        { label: "Departs", value: "Thu, Sep 17 · 6:30 PM" },
        { label: "Fare", value: "$171.00" },
        { label: "Taxes and fees", value: "$35.15" },
      ],
    },
  };
  const hotel: ReceiptItem = {
    id: "hotel-4471",
    kind: "receipt",
    title: "Hotel, Montreal, 3 nights",
    by: "sylo",
    addedAt: found,
    source: expenses(found, "Read your receipts in Gmail"),
    file: { name: "hotel-folio-4471.pdf", mime: "application/pdf", path: "Drive/receipts/2026-09-17 Hotel folio 4471.pdf", bytes: 143_600 },
    receipt: {
      merchant: "Hotel in Old Montreal",
      category: "stay",
      total: cad(68745),
      status: "paid",
      date: fixed(9, 17, 11, 2),
      paidWith: "Visa ···· 4242",
      reference: "Folio 4471",
      lines: [
        { label: "Stay", value: "Sep 14–17 · 3 nights" },
        { label: "Room", value: "$214.00 a night" },
        { label: "Taxes", value: "$45.45" },
        // the email says so too: the minibar was yours, so it isn't in the total
        { label: "Minibar", value: "$42.00, paid by you" },
      ],
    },
  };

  const pdfAt = dayAt(now, -2, 15, 49);
  const receiptsPdf: DocumentItem = {
    id: "montreal-receipts",
    kind: "document",
    title: "Montreal receipts",
    by: "sylo",
    addedAt: pdfAt,
    source: expenses(pdfAt, "Put the 6 receipts in one PDF"),
    file: { name: "Montreal receipts.pdf", mime: "application/pdf", path: "Drive/documents/Montreal receipts.pdf", bytes: 2_400_000 },
    document: {
      format: "PDF",
      pages: 6,
      excerpt: "Montreal, September 14 to 17. Six receipts, $1,284.60 in all, in date order.",
      body: MONTREAL_RECEIPTS,
    },
  };

  const formAt = dayAt(now, -2, 15, 52);
  const form: DocumentItem = {
    id: "reimbursement-form",
    kind: "document",
    title: "Reimbursement form",
    by: "sylo",
    addedAt: formAt,
    source: expenses(formAt, "Filled in the reimbursement form"),
    file: { name: "Reimbursement form.pdf", mime: "application/pdf", path: "Drive/documents/Reimbursement form.pdf", bytes: 184_000 },
    document: {
      format: "PDF",
      pages: 1,
      excerpt: "Travel reimbursement, Arbour Studio. Montreal, client offsite, September 14 to 17. Total to reimburse: $1,284.60.",
      body: REIMBURSEMENT_FORM,
    },
  };

  const sentAt = dayAt(now, -2, 16, 48);
  const emailItem: EmailItem = {
    id: "email-priya",
    kind: "email",
    title: email.subject,
    by: "sylo",
    addedAt: sentAt,
    source: expenses(sentAt, "Sent the form to Priya"),
    file: {
      name: `${email.subject.replace(/[:/\\]/g, "")}.eml`,
      mime: "message/rfc822",
      path: "Drive/documents/Re Q3 travel expenses.eml",
      bytes: utf8Bytes(email.body) + 1_200,
    },
    email: {
      from: email.from,
      to: email.to,
      cc: email.cc,
      subject: email.subject,
      body: email.body,
      sentAt,
      // the two attachments are kept here too: each opens its own item
      attachments: (email.attachments ?? []).map((a) => ({
        ...a,
        item: a.name.startsWith("Montreal") ? receiptsPdf.id : a.name.startsWith("Reimbursement") ? form.id : undefined,
      })),
    },
  };

  // ── Maya's passport renewal (Things: watched every morning; paid Sep 16 with the travel Visa) ──
  const renewal = { kind: "errand" as const, thingId: "passport", errand: ERRAND.passport, site: "canada.ca" };
  const passportForm: DocumentItem = {
    id: "passport-form",
    kind: "document",
    title: "Maya’s passport renewal form",
    by: "sylo",
    addedAt: fixed(9, 16, 18, 48),
    source: { ...renewal, at: fixed(9, 16, 18, 48), step: "Filled in the renewal on canada.ca" },
    file: { name: "Passport renewal, Maya.pdf", mime: "application/pdf", path: "Drive/documents/Passport renewal, Maya.pdf", bytes: 312_400 },
    document: {
      format: "PDF",
      pages: 4,
      excerpt: "Child passport renewal, filled in on canada.ca for Maya. Her current passport expires December 2.",
      body: PASSPORT_FORM,
    },
  };
  const passportFee: ReceiptItem = {
    id: "passport-fee",
    kind: "receipt",
    title: "Passport renewal fee",
    by: "sylo",
    addedAt: fixed(9, 16, 19, 3),
    source: { ...renewal, at: fixed(9, 16, 19, 3), step: "Paid the renewal fee" },
    file: { name: "Passport fee receipt.pdf", mime: "application/pdf", path: "Drive/receipts/2026-09-16 Passport Canada.pdf", bytes: 38_100 },
    receipt: {
      merchant: "Passport Canada",
      site: "canada.ca",
      category: "government",
      total: cad(5700),
      status: "paid",
      date: fixed(9, 16, 19, 2),
      paidWith: "Visa ···· 4242",
      lines: [
        { label: "For", value: "Maya’s passport renewal" },
        { label: "Service", value: "Child passport, 5 years" },
      ],
    },
  };

  // ── the kitchen tap (Things: Dan replaced the cartridge three days ago, $180 paid on the day) ──
  const visit = dayAt(now, -3, 10);
  const plumber: ReceiptItem = {
    id: "northside-180",
    kind: "receipt",
    title: "Northside Plumbing",
    by: "sylo",
    addedAt: dayAt(now, -3, 11, 24),
    source: { kind: "errand", at: dayAt(now, -3, 11, 24), thingId: "tap", errand: ERRAND.tap, step: "Kept the invoice from your email" },
    file: { name: "Northside Plumbing invoice.pdf", mime: "application/pdf", path: "Drive/receipts/Northside Plumbing invoice.pdf", bytes: 64_700 },
    receipt: {
      merchant: "Northside Plumbing",
      category: "home",
      total: cad(18000),
      status: "paid",
      date: visit,
      reference: "Invoice 2291",
      lines: [
        { label: "Visit", value: `${weekday(visit)} · 10 AM` },
        { label: "Work", value: "Replaced the kitchen tap cartridge" },
        { label: "Rate", value: "$180, flat" },
        { label: "Paid", value: "On the day" },
      ],
    },
  };

  // ── the contact lenses (Things: ordered Aug 14 on clearly.ca, after your yes) ──────────────────
  const lenses: ReceiptItem = {
    id: "clearly-96",
    kind: "receipt",
    title: "Acuvue Oasys, 6 pack",
    by: "sylo",
    addedAt: fixed(8, 14, 20, 7),
    source: { kind: "errand", at: fixed(8, 14, 20, 6), thingId: "lenses", errand: ERRAND.lenses, step: "Ordered a box on clearly.ca", site: "clearly.ca" },
    file: { name: "clearly.ca order.pdf", mime: "application/pdf", path: "Drive/receipts/2026-08-14 clearly.ca.pdf", bytes: 52_300 },
    receipt: {
      merchant: "Clearly",
      site: "clearly.ca",
      category: "health",
      total: cad(9600),
      status: "paid",
      date: fixed(8, 14, 20, 6),
      paidWith: "Mastercard ···· 5100",
      reference: "Order 88412",
      lines: [
        { label: "Item", value: "Acuvue Oasys, 6 pack" },
        { label: "Shipping", value: "Free" },
      ],
    },
  };

  // ── links you kept ──────────────────────────────────────────────────────────────────────────
  const casaLume: LinkItem = {
    id: "link-casalume",
    kind: "link",
    title: "Casa Lume",
    by: "you",
    addedAt: now - 20 * MINUTE,
    source: {
      kind: "errand",
      at: now - 31 * MINUTE,
      thingId: "dinner",
      errand: ERRAND.dinner,
      step: "Searched tables on opentable.com",
      site: "opentable.com",
    },
    link: { url: "https://casalume.ca", domain: "casalume.ca", description: "Portuguese restaurant in Harbord Village, with a quiet back room for groups." },
  };
  const watchFrom = now - 4 * 24 * HOUR - 2 * HOUR;
  const sony: LinkItem = {
    id: "link-sony",
    kind: "link",
    title: "Sony WH-1000XM6, black",
    by: "you",
    addedAt: watchFrom + 3 * MINUTE,
    source: { kind: "errand", at: watchFrom, thingId: "headphones", errand: ERRAND.headphones, step: "Compared 3 stores", site: "bestbuy.ca" },
    link: {
      url: "https://www.bestbuy.ca/en-ca/product/sony-wh-1000xm6-wireless-headphones-black",
      domain: "bestbuy.ca",
      description: "Wireless noise cancelling headphones, black: the pair on your price watch.",
    },
  };

  // ── the photos you sent in Chat that Mepedia's pages keep (their own pictures and words) ──────
  const photos: PhotoItem[] = buildPages(now)
    .filter((p) => p.photo && p.photo.source.kind === "chat")
    .map((p) => {
      const photo = p.photo!;
      const source = photo.source.kind === "chat" ? photo.source : null;
      // "Pepper at home, in a photo you sent in Chat" → "Pepper at home"
      const title = photo.caption.replace(/, in a photo you sent in Chat$/, "");
      const day = new Date(photo.source.at);
      const stampName = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
      return {
        id: `photo-${p.id}`,
        kind: "photo",
        title,
        by: "you",
        addedAt: photo.source.at,
        source: { kind: "chat", at: photo.source.at, quote: source?.quote ?? "", reply: source?.reply },
        file: { name: `${title}.webp`, mime: "image/webp", path: `Drive/photos/${stampName} ${title}.webp`, bytes: PHOTO_BYTES[p.id] ?? 64_000 },
        photo: { image: photo.file, width: 768, height: 768, page: p.id },
      } satisfies PhotoItem;
    });

  // pictures Sylo made: photos whose WebP is fetched by id, as a signed-in build lists them
  const madePictures = [
    { ...itemFromPicture(SAMPLE_PICTURE_REFS.wide), addedAt: now - 3 * HOUR },
    { ...itemFromPicture(SAMPLE_PICTURE_REFS.tall), addedAt: now - 2 * HOUR },
    // a prompt an earlier Sylo cut on a code point at 120 ("…cozy and frien"): the chat store shows it cut at its last word, once, for every consumer
    // (core/chat/shown-refs.ts), so the sample list holds it as the signed-in build does
    { ...itemFromPicture(shownRef(SAMPLE_PICTURE_REFS.long)), addedAt: now - 1 * HOUR },
  ];

  const items: LibraryItem[] = [
    letterItem,
    scriptItem,
    heatPumpItem,
    semiCharmedItem,
    hydro,
    porterOut,
    porterBack,
    hotel,
    receiptsPdf,
    form,
    emailItem,
    passportForm,
    passportFee,
    plumber,
    lenses,
    casaLume,
    sony,
    ...photos,
    ...madePictures,
    ...sampleFiles(now),
  ];
  // what each weighs is the file you'd really get from it (made on the device from its words, or the
  // photo itself); only the PDFs Chat's email card already sized for Priya keep those sizes
  const CHAT_SIZED = new Set([receiptsPdf.id, form.id]);
  for (const item of items) {
    if (item.kind === "link" || item.kind === "photo" || item.remote || CHAT_SIZED.has(item.id)) continue;
    const made = madeFile(item, now);
    if (made) item.file.bytes = made.bytes.length;
  }
  // newest first: the order the Library shows (a stable tie-break, so the grid never reshuffles)
  for (const item of items) {
    const folder = folderOfSample(item.id);
    if (folder !== undefined) item.inFolder = folder;
  }
  return items.sort((a, b) => b.addedAt - a.addedAt || a.id.localeCompare(b.id));
}

// ───────────────────────────────────────── the documents' words
// A page break is a line of three dashes. The receipts and dates are the email's (mock/cards/artifacts.ts).

const MONTREAL_RECEIPTS = `# Montreal, September 14 to 17

Six receipts, $1,284.60 in all, in date order, for Arbour Studio’s client offsite.

Sep 14 · Porter, Toronto to Montreal · $206.15
Sep 14 · Taxi from the airport · $28.40
Sep 15 · Client dinner with the Halden team · $128.90
Sep 17 · Hotel, 3 nights · $687.45
Sep 17 · Taxi to the airport · $27.55
Sep 17 · Porter, Montreal to Toronto · $206.15

---

# Porter Airlines · Booking K7Q2

Toronto (YYZ) to Montreal (YUL), Monday, September 14, 8:05 AM.

Fare $171.00. Taxes and fees $35.15. Total $206.15, paid with Visa ···· 4242.

---

# Taxi from the airport

Montreal-Trudeau to Old Montreal, Monday, September 14. Total $28.40, tip included.

---

# Client dinner · Halden team

Tuesday, September 15, for four. Total $128.90, tip included. The guests’ names are on the back of the receipt.

---

# Hotel folio 4471

September 14 to 17, three nights at $214.00. Taxes $45.45. Total $687.45, paid with Visa ···· 4242.

A $42.00 minibar charge was paid separately, so it isn’t in the total.

---

# Porter Airlines · Booking K7Q9

Montreal (YUL) to Toronto (YYZ), Thursday, September 17, 6:30 PM.

Fare $171.00. Taxes and fees $35.15. Total $206.15, paid with Visa ···· 4242.`;

const REIMBURSEMENT_FORM = `# Travel reimbursement

Arbour Studio · Finance. Approver: Priya Desai.

Trip: Montreal, client offsite. Dates: September 14 to 17, 2026.

# Expenses

Airfare, Porter, two flights · $412.30
Hotel, three nights · $687.45
Meals, client dinner for four · $128.90
Taxis, two · $55.95

Total to reimburse: $1,284.60, in Canadian dollars.

Six receipts are attached in one PDF. The $42.00 minibar charge on the hotel folio isn’t claimed.`;

const PASSPORT_FORM = `# Child passport renewal

Filled in on canada.ca for Maya, and submitted on Wednesday, September 16.

# The child

Maya, your daughter. She turns 12 on November 3. Her current passport expires December 2.

# Who’s applying

You, her parent, with her other parent’s details from her page.

---

# Documents

The photo page of her current passport, uploaded with the form.

---

# Fee

$57.00, paid with Visa ···· 4242. The receipt is in your Drive.

---

# What happens next

Passport Canada received it on Friday, September 18. Renewals take about 20 business days, so it should be ready around October 16. Its status is checked every morning.`;
