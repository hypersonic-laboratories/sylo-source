/**
 * The sample-data build's web pages and data files (`?state=pages`): a page your Sylo wrote before pages had a format of their own (Markdown whose
 * words are HTML, titled `hello.html`), a page with its own format, and files a person added (a page filed as text/plain, an SVG, a CSV, JSON and a
 * text file). Each is built by the same functions a signed-in Library uses (./stored.ts), so what is drawn is what a real item is drawn from; only the
 * bytes come from here (./sample-source.ts). Never reachable from a signed-in build.
 */
import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import type { FileRef } from "@sylo/protocol/client/files";

import { itemFromDocument, itemFromFile } from "./stored";
import type { LibraryItem } from "./types";

const HELLO = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Hello from Sylo</title>
<style>:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:radial-gradient(circle at 25% 20%,#3a2a4d,#131018 60%);color:#f3eef8}
.card{text-align:center;padding:48px 56px;border-radius:24px;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12)}h1{margin:0 0 8px;font-size:34px}p{margin:0;opacity:.7}</style></head>
<body><div class="card"><h1>Hello, world</h1><p>A page your Sylo made.</p></div></body></html>`;

const TIPS = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tip calculator</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:28px;background:#f6f4ee;color:#1d1b16}h1{font-size:24px;margin:0 0 16px}input{font-size:22px;width:100%;box-sizing:border-box;padding:12px;border-radius:12px;border:1px solid #c9c4b6}
.out{margin-top:16px;font-size:28px;font-weight:700;color:#1f6f4a}</style></head>
<body><h1>Tip calculator</h1><input id="b" type="number" value="48" aria-label="Bill"><div class="out" id="o"></div>
<script>var b=document.getElementById("b"),o=document.getElementById("o");function go(){o.textContent="18% tip: $"+(b.value*0.18).toFixed(2)}b.oninput=go;go()</script></body></html>`;

const LANDING = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Lume Cafe</title>
<style>body{margin:0;font-family:Georgia,serif;background:#fff7ec;color:#3b2a1a}header{padding:40px 28px;background:#e8c9a0}h1{margin:0;font-size:34px}main{padding:28px}.pill{display:inline-block;padding:6px 14px;border-radius:99px;background:#3b2a1a;color:#fff7ec;font:600 13px system-ui}</style></head>
<body><header><h1>Lume Cafe</h1><p>Coffee, slowly.</p></header><main><span class="pill">Open today 8 to 5</span><p>Pastries from the oven at nine. Bring a book.</p></main></body></html>`;

const LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120" width="240" height="240"><rect width="120" height="120" rx="26" fill="#2b2140"/><circle cx="60" cy="60" r="30" fill="#f3b0c3"/><circle cx="48" cy="54" r="5" fill="#2b2140"/><circle cx="72" cy="54" r="5" fill="#2b2140"/><path d="M46 72 Q60 84 74 72" stroke="#2b2140" stroke-width="5" fill="none" stroke-linecap="round"/></svg>`;

const CSV = `date,place,amount\n2026-09-14,Hotel,214.00\n2026-09-15,Porter,171.00\n2026-09-16,Casa Lume,86.40\n2026-09-17,Taxi,42.00\n`;
const JSON_TEXT = `{\n  "name": "Sylo",\n  "theme": "dark",\n  "reminders": [\n    { "at": "09:00", "text": "Water the plants" },\n    { "at": "17:30", "text": "Call Priya" }\n  ]\n}\n`;
const NOTES = `Packing for Montreal\n\n- charger\n- the grey coat\n- boarding pass (Porter, Thursday 6:30 PM)\n- gift for Priya\n`;

/** A small picture (a sunset, 192 by 144) a sample file holds as bytes. */
const SUNSET_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAMAAAACQCAIAAADRMPOnAAADPklEQVR42u3dy05TURQG4F3iWJEpoFwGVkURHkDx8hTGZ5BrASGEmYkKSBz4NApeIMxNRBwoxiEELA6d1IGGRKMmcNrT497flw6BNps/a6+zV09b+vb0doDjOlGrWQQEiGYFKISSVUAFolkVqKYCkaUCWQOyVSCLQKYeyBaGLQxNNCoQKhA4SCQ3LZYAl/E4SOS/vQpTgdBEo4lGE40mGjTRqEDogXAVBs6B0ESjiUYTDZpoVCD0QLgrA2xh2MJwkIgKhCYa3NqMaTw+pRUVCBwkEkzjsYWhiQYVCAeJGGVgmArOgbCFoYlGBUIFAgeJBMNUXMZjCwPT+OM5N9b77x94v/TBKqlAvyuP9x41YVuLkpT8ZXx5oid75rYWPjpITM75DNH5YwrfJRmjllALCT7qmJ5fEpneSqb44QoXKt2NqmqVns1H294PFG90JrvzSefmw20HibG5ONWVZ1LfPviURA+UyGadZ3oO85rCwibRRPflnp4f+qa6EmiizcIaKfrljX8af+ne2WSfXROd1eWZM0VI8Jv7n1Ug6YnhlahAmiGjjFwe/bOdhVro/tnOWEcZ5FWEbGHYxZLYwgbmOgq41gNzHabxZNzFSqbx6IOiHqYOzrcXdrkH59sjW223NudfhEruyiDLtZj7wshEBUIFcpDoONE0HluYLcytzaR9Ge8/6ixaBVKBjDLq9tiY2Snscm/M7MQ2ynAZ7xreNF4HZAur62N9ereAa70+vRvfUmuitc8OEh0hNnWUUYrysTa5V6iFXpvci3KdVSDlxzD1L15X9rwSb+fI5NXE/tWFtqa/hojftRf/FvZyfP/aYlsTnz34qgOCN7CmfBn/YuzL0NLppjxv8FUHkWRotDr0uDXnZ0yhuqfyKa21EFZHq7kt6+poNZFVTWuYujpSDSFcX25t9FOElL5sJbkmemXk4MbyqQb95dQuShL9spWV4YP6p2f4IMkvW0l1Gv/87tcQws0nJ+v1p9I8EEn9TfXPfv7vw62jJ+nwd5M+5ipfuWMVMExFgBAgBAgECAFCgBAgECAECAFCgECAECAECAECAUKAECAECAECAUKAECAECAQIAUKAECAQIASIYvkO8jfTfrOdpm8AAAAASUVORK5CYII=";

/** A page that is only a fragment, filed as a note (`legacy-hello.html`: no `<html>`). */
const FRAGMENT = `<h1>Hello legacy</h1><p>written as a note</p><ul><li>one</li><li>two</li></ul>`;

/** A drawing saved as a document named `logo.svg` (a Markdown document whose words are an SVG): drawn as the picture it is. */
const DOC_LOGO = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#7c5cff"/><stop offset="1" stop-color="#f3b0c3"/></linearGradient></defs><rect width="120" height="120" rx="26" fill="url(#g)"/><path d="M34 62 L52 80 L88 40" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><circle cx="60" cy="60" r="46" fill="none" stroke="#ffffff55" stroke-width="3"/></svg>`;

/** A page whose body is one small SVG at the top left (what asking for an SVG leaves beside the SVG): the tile fits it, like the opened page does. */
const TICK = `<!doctype html><html><head><meta charset="utf-8"><title>Tick</title><style>body{margin:0;background:#fff}</style></head><body><svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 24 24"><circle cx="12" cy="12" r="11" fill="#1f6f4a"/><path d="M7 12.5l3.2 3.2L17 8.8" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg></body></html>`;

/** A small page on a dark ground: a card of 300 by 160 at the top left of a screen of 960. */
const CARD = `<!doctype html><html><head><meta charset="utf-8"><title>Card</title><style>body{margin:0;background:#12151c;color:#eef}.c{width:300px;height:160px;border-radius:18px;background:#2a3350;padding:20px;box-sizing:border-box}h1{margin:0;font:700 26px system-ui}p{margin:8px 0 0;opacity:.7;font:16px system-ui}</style></head><body><div class="c"><h1>Pro plan</h1><p>$12 a month</p></div></body></html>`;

/** What a sample file holds as bytes, by id (a picture), where it is not text. */
export function sampleFileBytes(id: string): Uint8Array | undefined {
  return id === "pages-file-sunset" ? Uint8Array.from(atob(SUNSET_PNG), (c) => c.charCodeAt(0)) : undefined;
}

/** What a sample file holds, by id. */
export const SAMPLE_FILE_TEXT: Readonly<Record<string, string>> = {
  "pages-file-landing": LANDING,
  "pages-file-logo": LOGO,
  "pages-file-data": CSV,
  "pages-file-config": JSON_TEXT,
  "pages-file-notes": NOTES,
};

/** What a sample document holds, by id. */
export const SAMPLE_DOCUMENT_TEXT: Readonly<Record<string, string>> = {
  "pages-doc-hello": HELLO,
  "pages-doc-tips": TIPS,
  "pages-doc-fragment": FRAGMENT,
  "pages-doc-logo": DOC_LOGO,
  "pages-doc-tick": TICK,
  "pages-doc-card": CARD,
  "pages-doc-csv": CSV,
};

const doc = (key: string, over: Partial<ArtifactRef>): ArtifactRef => ({
  id: key,
  kind: "document",
  format: "md",
  title: "Untitled",
  version: 1,
  state: "ready",
  excerpt: "",
  bytes: 1000,
  at: "2026-10-30T17:17:00.000Z",
  changedAt: "2026-10-30T17:17:00.000Z",
  kept: false,
  ...over,
});
const file = (key: string, name: string, media: string, text: string, at: string): FileRef =>
  ({
    id: key,
    name,
    media,
    size: text.length,
    sha256: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    source: { kind: "device" },
    at,
    waiting: false,
    words: false,
  }) as FileRef;

const fileOf = (key: string, name: string, media: string, size: number, at: string): FileRef =>
  ({ ...file(key, name, media, "", at), size: Math.round(size) }) as FileRef;

/** The `pages` set: every item through the same functions a signed-in Library uses. */
export function buildPagesLibrary(): LibraryItem[] {
  return [
    itemFromDocument(
      doc("pages-doc-logo", { title: "logo.svg", excerpt: DOC_LOGO.slice(0, 600), bytes: DOC_LOGO.length, changedAt: "2026-11-02T11:00:00.000Z" }),
    ),
    itemFromDocument(
      doc("pages-doc-tick", { title: "Tick", format: "html", excerpt: TICK.slice(0, 600), bytes: TICK.length, changedAt: "2026-11-02T10:50:00.000Z" }),
    ),
    itemFromDocument(
      doc("pages-doc-card", { title: "Card", format: "html", excerpt: CARD.slice(0, 600), bytes: CARD.length, changedAt: "2026-11-02T10:40:00.000Z" }),
    ),
    itemFromDocument(doc("pages-doc-csv", { title: "trip.csv", excerpt: CSV.slice(0, 600), bytes: CSV.length, changedAt: "2026-11-02T10:30:00.000Z" })),
    itemFromDocument(doc("pages-doc-hello", { title: "hello.html", excerpt: HELLO.slice(0, 600), bytes: HELLO.length })),
    itemFromDocument(
      doc("pages-doc-tips", {
        title: "Tip calculator",
        format: "html",
        excerpt: TIPS.slice(0, 600),
        bytes: TIPS.length,
        changedAt: "2026-10-30T16:00:00.000Z",
      }),
    ),
    itemFromDocument(
      doc("pages-doc-fragment", { title: "legacy-hello.html", excerpt: FRAGMENT, bytes: FRAGMENT.length, changedAt: "2026-10-30T15:00:00.000Z" }),
    ),
    itemFromFile(fileOf("pages-file-sunset", "sunset.png", "image/png", SUNSET_PNG.length * 0.75, "2026-11-02T09:55:00.000Z")),
    itemFromFile(file("pages-file-landing", "lume-cafe.html", "text/plain", LANDING, "2026-11-02T10:00:00.000Z")),
    itemFromFile(file("pages-file-logo", "logo.svg", "image/svg+xml", LOGO, "2026-11-02T09:50:00.000Z")),
    itemFromFile(file("pages-file-data", "expenses.csv", "text/csv", CSV, "2026-11-02T09:40:00.000Z")),
    itemFromFile(file("pages-file-config", "settings.json", "application/json", JSON_TEXT, "2026-11-02T09:30:00.000Z")),
    itemFromFile(file("pages-file-notes", "packing.txt", "text/plain", NOTES, "2026-11-02T09:20:00.000Z")),
  ];
}
