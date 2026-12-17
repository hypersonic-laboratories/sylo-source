// The one layout every email Sylo sends is drawn in: the mark and the name, a calm wash of Sylo Light behind one white card, the words, and a
// footer that says who it's from and why it came. The rule for writing a new email is in ./EMAILS.md; read it before adding one.
//
// Email-safe on purpose: tables for structure, every style inline, a <style> block only for dark mode and narrow screens (clients that drop it
// still get the light layout), Outlook's own markup in conditional comments, and nothing loaded from anywhere: the mark is attached to the
// email (./mark.ts) and the fonts are the reader's own. No tracking pixel, no tracked link, no remote image. Every value is escaped.

import type { EmailLanguage } from "./language.ts";
import { MARK_CID, MARK_SIZE, markAttachment } from "./mark.ts";

/** A piece of an email's body, in the order the card shows them. */
export type Block =
  /** A paragraph of our own words. */
  | { readonly kind: "text"; readonly text: string }
  /** A one-time code, drawn large, on its own, easy to read and copy: digits, or a standalone server's letters in two groups of four. */
  | { readonly kind: "code"; readonly code: string }
  /** A short list of facts as label and value rows: what happened, on which device, when. */
  | { readonly kind: "facts"; readonly rows: readonly { readonly label: string; readonly value: string }[] };

/** Everything an email says. The layout decides how it looks; a template decides only this. */
export interface EmailParts {
  readonly language: EmailLanguage;
  /** The subject line. Never a code or a secret: lock screens show it. */
  readonly subject: string;
  /** The inbox's preview line, after the subject. It replaces what the preview would otherwise show of the body. */
  readonly preview: string;
  /** The card's heading: what this email is about, in a few words. */
  readonly heading: string;
  readonly blocks: readonly Block[];
  /** One button at most, for the one thing the email asks. Leave it out when there's nothing to do. */
  readonly button?: { readonly label: string; readonly url: string };
  /** A quieter line under everything: what to do if this wasn't you, how long something lasts. */
  readonly note?: string;
  /** Why this person got this email, said in the footer. */
  readonly reason: string;
  /** For an email that isn't about the account itself (a reminder): the link that stops this kind. Required for those, never for the rest. */
  readonly stop?: { readonly label: string; readonly url: string };
}

/** An email as the sender takes it: subject, the HTML and its plain-text twin, and the mark it carries. */
export interface RenderedEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
  readonly attachments: readonly (typeof markAttachment)[];
}

/** Sylo's colours, from apps/app/src/design/tokens.ts, as solid hex: Outlook draws no rgba. Light, then dark. */
const INK = {
  light: {
    page: "#F6F7FB", // bg.grouped
    // syloLight.soft.light's three keys across the top, settling into the page colour, so where the email ends the client's own background matches it.
    wash: "linear-gradient(180deg, #EDF5FF 0px, #FBF0FB 150px, #FFF2EC 270px, #F6F7FB 440px)",
    card: "#FFFFFF", // bg.surface
    edge: "#E6E7EC", // border.subtle on white
    well: "#F1F2F6", // bg.sunken
    rule: "#ECEDF1", // separator on white
    primary: "#111217", // text.primary
    secondary: "#5D5D68", // text.secondary
    tertiary: "#6B6B75", // text.tertiary
    link: "#1F64A3", // text.link
  },
  dark: {
    page: "#0B0B0C",
    wash: "linear-gradient(180deg, #131720 0px, #1A1420 170px, #0B0B0C 420px)", // syloLight.soft.dark without its ember, which bands on near black
    card: "#141416",
    edge: "#26262B",
    well: "#1C1C20",
    rule: "#232327",
    primary: "#F5F5F6",
    secondary: "#B0B0B8",
    tertiary: "#94949D",
    link: "#7CBCF0",
  },
} as const;

/** The button: Sylo Light's deep gradient made for labels (syloLight.deepCta.label, white holds 4.66:1 along it), and its first stop where gradients aren't drawn. */
const BUTTON = { fill: "#2D74B6", gradient: "linear-gradient(100deg, #2D74B6 0%, #7F56BD 52%, #C94A2E 100%)", label: "#FFFFFF" } as const;

const FONT = "Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const WIDTH = 560;

/** The lines every email ends with, in each language: Sylo never asks for the code or the words, and doesn't watch the email. */
const PROMISE: Record<EmailLanguage, string> = {
  en: "Sylo never asks for your sign-in code or recovery words, and doesn't track whether you open this email.",
  ko: "사일로는 로그인 코드나 복구 단어를 절대 묻지 않으며, 이 메일을 열었는지 추적하지 않아요.",
  es: "Sylo nunca te pide tu código de acceso ni tus palabras de recuperación, y no rastrea si abres este correo.",
};

/** The name the header and footer give: the product's own, as each language writes it in its emails. */
const NAME: Record<EmailLanguage, string> = { en: "Sylo", ko: "사일로", es: "Sylo" };

/** Text made safe for HTML, in an element or an attribute. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** A link an email may carry: https, or http on this machine for a local run. Anything else is a bug in the caller, so it throws. */
export function checkedUrl(url: string): string {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  const local = parsed?.protocol === "http:" && (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  if (parsed === undefined || !(parsed.protocol === "https:" || local) || parsed.username !== "" || parsed.password !== "") {
    throw new RangeError("an email links only to an https address");
  }
  return parsed.href;
}

// Drawn into the HTML as it is, so held to these characters: digits, or a standalone server's two groups of four letters.
const CODE = /^(?:[0-9]{4,10}|[A-Z]{4}-[A-Z]{4})$/;

/** Draws an email in the layout, its mark named by `cid:` (a preview swaps in a data: URL a browser can show: ./preview.ts). */
export function renderEmail(parts: EmailParts): RenderedEmail {
  for (const block of parts.blocks) {
    if (block.kind === "code" && !CODE.test(block.code)) {
      throw new RangeError("a code is digits, or letters in two groups of four");
    }
  }
  const checked: EmailParts = {
    ...parts,
    ...(parts.button === undefined ? {} : { button: { label: parts.button.label, url: checkedUrl(parts.button.url) } }),
    ...(parts.stop === undefined ? {} : { stop: { label: parts.stop.label, url: checkedUrl(parts.stop.url) } }),
  };
  return {
    subject: parts.subject,
    html: html(checked, `cid:${MARK_CID}`),
    text: plainTwin(checked),
    attachments: [markAttachment],
  };
}

// ── the plain-text twin ──────────────────────────────────────────────────────────────────────────────────────────────────────────────────

function plainTwin(parts: EmailParts): string {
  const lines: string[] = [parts.heading, ""];
  for (const block of parts.blocks) {
    if (block.kind === "text") {
      lines.push(block.text, "");
    } else if (block.kind === "code") {
      lines.push(block.code, "");
    } else {
      lines.push(...block.rows.map((row) => `${row.label}: ${row.value}`), "");
    }
  }
  if (parts.button !== undefined) {
    lines.push(`${parts.button.label}: ${parts.button.url}`, "");
  }
  if (parts.note !== undefined) {
    lines.push(parts.note, "");
  }
  lines.push("--", NAME[parts.language], parts.reason, PROMISE[parts.language]);
  if (parts.stop !== undefined) {
    lines.push("", `${parts.stop.label}: ${parts.stop.url}`);
  }
  return `${lines.join("\n")}\n`;
}

// ── the HTML ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

const L = INK.light;
const D = INK.dark;

// Dark mode and narrow screens. Apple Mail, iOS Mail and Outlook for Mac follow `prefers-color-scheme`; Gmail's apps recolour on their own and
// Gmail on the web draws the light layout. Kept small: Gmail drops a <style> block it can't parse whole.
const STYLE = `<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
body{margin:0;padding:0;width:100%!important;-webkit-text-size-adjust:100%;-ms-text-size-adjust:100%}
table{border-collapse:collapse;mso-table-lspace:0;mso-table-rspace:0}
img{border:0;outline:none;text-decoration:none;-ms-interpolation-mode:bicubic}
a[x-apple-data-detectors]{color:inherit!important;text-decoration:none!important}
@media (max-width:600px){.s-outer{padding:24px 12px 32px!important}.s-card{padding:28px 22px!important}.s-code{font-size:32px!important;letter-spacing:5px!important}}
@media (prefers-color-scheme:dark){
.s-body{background-color:${D.page}!important}
.s-page{background-color:${D.page}!important;background-image:${D.wash}!important}
.s-card{background-color:${D.card}!important;border-color:${D.edge}!important}
.s-well{background-color:${D.well}!important}
.s-rule{border-color:${D.rule}!important}
.s-ink{color:${D.primary}!important}
.s-ink2{color:${D.secondary}!important}
.s-ink3{color:${D.tertiary}!important}
.s-link{color:${D.link}!important}
}
</style>`;

// Outlook.com's dark mode marks what it recoloured; these keep Sylo's own dark colours there. Its own block, so Gmail, which can't read these
// selectors, drops only this one.
const OUTLOOK_DARK = `<style>
[data-ogsb] .s-body,[data-ogsb] .s-page{background-color:${D.page}!important}
[data-ogsb] .s-card{background-color:${D.card}!important}
[data-ogsb] .s-well{background-color:${D.well}!important}
[data-ogsc] .s-ink{color:${D.primary}!important}
[data-ogsc] .s-ink2{color:${D.secondary}!important}
[data-ogsc] .s-ink3{color:${D.tertiary}!important}
[data-ogsc] .s-link{color:${D.link}!important}
</style>`;

// What an inbox shows after the subject: the preview line, then blank space so the body's first words don't follow it.
function previewLine(preview: string): string {
  const pad = "&#8199;&#65279;&#847; ".repeat(80);
  return `<div style="display:none;max-height:0;max-width:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${L.page};opacity:0;">${escapeHtml(preview)}${pad}</div>`;
}

function header(language: EmailLanguage, markSrc: string): string {
  const name = escapeHtml(NAME[language]);
  return [
    `<tr><td style="padding:0 4px 20px;">`,
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>`,
    `<td style="vertical-align:middle;padding-right:10px;"><img src="${escapeHtml(markSrc)}" width="${MARK_SIZE.width}" height="${MARK_SIZE.height}" alt="${name}" style="display:block;width:${MARK_SIZE.width}px;height:${MARK_SIZE.height}px;"></td>`,
    `<td class="s-ink" style="vertical-align:middle;font-family:${FONT};font-size:19px;line-height:24px;font-weight:600;letter-spacing:-0.2px;color:${L.primary};">${name}</td>`,
    `</tr></table>`,
    `</td></tr>`,
  ].join("");
}

function paragraph(words: string, last: boolean): string {
  return `<p class="s-ink2" style="margin:0 0 ${last ? 0 : 16}px;font-family:${FONT};font-size:16px;line-height:24px;color:${L.secondary};">${escapeHtml(words)}</p>`;
}

function code(shown: string, last: boolean): string {
  return [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 ${last ? 0 : 20}px;"><tr>`,
    `<td class="s-well s-ink s-code" bgcolor="${L.well}" align="center" style="background-color:${L.well};border-radius:14px;padding:22px 12px;`,
    `font-family:${FONT};font-size:36px;line-height:44px;font-weight:600;letter-spacing:6px;font-variant-numeric:tabular-nums;color:${L.primary};">${shown}</td>`,
    `</tr></table>`,
  ].join("");
}

function facts(rows: readonly { readonly label: string; readonly value: string }[], last: boolean): string {
  const cells = rows.map((row, index) => {
    const edge = index === 0 ? "" : `border-top:1px solid ${L.rule};`;
    const pad = "padding:12px 0;";
    return [
      `<tr>`,
      `<td class="s-rule s-ink3" style="${edge}${pad}width:30%;vertical-align:top;font-family:${FONT};font-size:14px;line-height:20px;color:${L.tertiary};">${escapeHtml(row.label)}</td>`,
      `<td class="s-rule s-ink" style="${edge}${pad}vertical-align:top;font-family:${FONT};font-size:14px;line-height:20px;font-weight:500;color:${L.primary};">${escapeHtml(row.value)}</td>`,
      `</tr>`,
    ].join("");
  });
  return [
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 ${last ? 0 : 20}px;">`,
    `<tr><td class="s-well" bgcolor="${L.well}" style="background-color:${L.well};border-radius:14px;padding:4px 18px;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${cells.join("")}</table>`,
    `</td></tr></table>`,
  ].join("");
}

// The one button: a pill of Sylo Light. Outlook for Windows draws its VML twin, rounded and filled with the gradient's first stop.
function buttonHtml(label: string, url: string): string {
  const href = escapeHtml(url);
  const words = escapeHtml(label);
  const height = 48;
  const width = Math.min(WIDTH - 64, Math.max(160, Math.round(label.length * 9.5 + 56)));
  return [
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 4px;"><tr><td>`,
    `<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${href}" style="height:${height}px;v-text-anchor:middle;width:${width}px;" arcsize="50%" stroke="f" fillcolor="${BUTTON.fill}"><w:anchorlock/><center style="color:${BUTTON.label};font-family:'Segoe UI',Arial,sans-serif;font-size:16px;font-weight:600;">${words}</center></v:roundrect><![endif]-->`,
    `<!--[if !mso]><!-->`,
    `<a href="${href}" target="_blank" rel="noopener" style="display:inline-block;background-color:${BUTTON.fill};background-image:${BUTTON.gradient};color:${BUTTON.label};`,
    `font-family:${FONT};font-size:16px;line-height:${height}px;font-weight:600;text-decoration:none;text-align:center;border-radius:999px;padding:0 28px;mso-hide:all;">${words}</a>`,
    `<!--<![endif]-->`,
    `</td></tr></table>`,
  ].join("");
}

function card(parts: EmailParts): string {
  const body: string[] = [
    `<h1 class="s-ink" style="margin:0 0 12px;font-family:${FONT};font-size:24px;line-height:31px;font-weight:600;letter-spacing:-0.3px;color:${L.primary};">${escapeHtml(parts.heading)}</h1>`,
  ];
  parts.blocks.forEach((block, index) => {
    const last = index === parts.blocks.length - 1 && parts.button === undefined && parts.note === undefined;
    if (block.kind === "text") {
      body.push(paragraph(block.text, last));
    } else if (block.kind === "code") {
      body.push(code(block.code, last));
    } else {
      body.push(facts(block.rows, last));
    }
  });
  if (parts.button !== undefined) {
    body.push(buttonHtml(parts.button.label, parts.button.url));
  }
  if (parts.note !== undefined) {
    const above = parts.button === undefined ? 4 : 20;
    body.push(
      `<p class="s-ink3" style="margin:${above}px 0 0;font-family:${FONT};font-size:14px;line-height:21px;color:${L.tertiary};">${escapeHtml(parts.note)}</p>`,
    );
  }
  // Its own table, with separate borders: a collapsed table draws a cell's border square around its rounded corners.
  return [
    `<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:separate;"><tr>`,
    `<td class="s-card" bgcolor="${L.card}" style="background-color:${L.card};border:1px solid ${L.edge};border-radius:24px;padding:36px 32px;">`,
    ...body,
    `</td></tr></table></td></tr>`,
  ].join("");
}

function footer(parts: EmailParts): string {
  const line = (words: string, top: number) =>
    `<p class="s-ink3" style="margin:${top}px 0 0;font-family:${FONT};font-size:12px;line-height:18px;color:${L.tertiary};">${words}</p>`;
  const stop =
    parts.stop === undefined
      ? []
      : [
          line(
            `<a class="s-link" href="${escapeHtml(parts.stop.url)}" target="_blank" rel="noopener" style="color:${L.link};text-decoration:underline;">${escapeHtml(parts.stop.label)}</a>`,
            10,
          ),
        ];
  return [`<tr><td style="padding:22px 8px 0;">`, line(escapeHtml(parts.reason), 0), line(escapeHtml(PROMISE[parts.language]), 6), ...stop, `</td></tr>`].join(
    "",
  );
}

function html(parts: EmailParts, markSrc: string): string {
  return [
    "<!doctype html>",
    `<html lang="${parts.language}" dir="ltr" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">`,
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="x-apple-disable-message-reformatting">',
    '<meta name="format-detection" content="telephone=no, date=no, address=no, email=no, url=no">',
    '<meta name="color-scheme" content="light dark">',
    '<meta name="supported-color-schemes" content="light dark">',
    `<title>${escapeHtml(parts.subject)}</title>`,
    // biome-ignore lint/security/noSecrets: Outlook's conditional markup, not a secret.
    "<!--[if mso]><noscript><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml></noscript><![endif]-->",
    STYLE,
    OUTLOOK_DARK,
    "</head>",
    `<body class="s-body" style="margin:0;padding:0;background-color:${L.page};">`,
    previewLine(parts.preview),
    `<table role="presentation" class="s-page" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${L.page}" style="background-color:${L.page};background-image:${L.wash};">`,
    // keep-all: Korean breaks between words, as it's written, rather than inside one; other scripts break as they always do.
    `<tr><td class="s-outer" align="center" style="padding:40px 16px 48px;word-break:keep-all;">`,
    `<!--[if mso]><table role="presentation" width="${WIDTH}" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:${WIDTH}px;">`,
    header(parts.language, markSrc),
    card(parts),
    footer(parts),
    "</table>",
    // biome-ignore lint/security/noSecrets: Outlook's conditional markup, not a secret.
    "<!--[if mso]></td></tr></table><![endif]-->",
    "</td></tr></table>",
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
