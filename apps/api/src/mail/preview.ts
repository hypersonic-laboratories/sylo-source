// Writes every email Sylo sends, in every language, as static HTML a browser opens, and an index that shows each one in light and dark beside
// its plain-text twin:
//
//   pnpm --filter @sylo/api mail-preview [folder]      (default: apps/api/mail-previews, which git ignores)
//
// The mark is swapped from `cid:` to a data: URL so a browser shows it; that is the only change from what is sent. The stop page is written too.
// A new email gets a line in SAMPLES below, so its preview is never forgotten (./EMAILS.md).

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { EMAIL_LANGUAGES, type EmailLanguage } from "./language.ts";
import { escapeHtml, type RenderedEmail } from "./layout.ts";
import { MARK_CID, markDataUrl } from "./mark.ts";
import { stopPage } from "./stop.ts";
import {
  deletedEmail,
  deletionCancelledEmail,
  deletionRequestedEmail,
  deviceEmail,
  feedbackAnswerEmail,
  nudgeEmail,
  otherEmail,
  recoveryEmail,
  signInEmail,
  welcomeEmail,
} from "./templates.ts";

const AT = Date.UTC(2026, 10, 25, 9, 46);
const STOP = "https://api.sylo.im/mail/stop?k=preview-only-not-a-real-key-000000000000";

/** Every email, by a file name, made in a language. */
export const SAMPLES: Readonly<Record<string, (language: EmailLanguage) => RenderedEmail>> = {
  "sign-in-code": (language) => signInEmail("042719", language),
  welcome: (language) => welcomeEmail("production", language),
  "new-device": (language) => deviceEmail("macos", AT, language),
  "recovery-words": (language) => recoveryEmail(AT, language),
  reminder: (language) => nudgeEmail(STOP, "production", language),
  "deletion-requested": (language) => deletionRequestedEmail(AT + 7 * 86_400_000, language),
  "deletion-cancelled": (language) => deletionCancelledEmail(language),
  deleted: (language) => deletedEmail(AT, language),
  "report-answer": (language) => feedbackAnswerEmail("Thank you for telling us.\n\nWe found the cause and fixed it. Update the app to get it.", AT, language),
  other: (language) =>
    otherEmail({
      language,
      subject: "Your Sylo export is ready",
      preview: "It's ready to download for the next 7 days.",
      heading: "Your export is ready",
      paragraphs: ["The copy of your Sylo you asked for is ready. It's ready to download for the next 7 days."],
      button: { label: "Download your export", url: "https://sylo.im/download" },
      note: "An example of the generic template, not an email Sylo sends.",
      reason: "You got this because you asked for an export of your Sylo.",
    }),
};

function previewHtml(email: RenderedEmail): string {
  return email.html.replace(`src="cid:${MARK_CID}"`, `src="${markDataUrl()}"`);
}

function index(names: readonly string[]): string {
  const rows = names.flatMap((name) =>
    EMAIL_LANGUAGES.map((language) => {
      const file = `${name}.${language}.html`;
      const email = SAMPLES[name]?.(language);
      return [
        `<section id="${name}-${language}"><h2>${escapeHtml(name)} <span>${language}</span> <small>${escapeHtml(email?.subject ?? "")}</small></h2>`,
        `<div class="row"><iframe src="${file}" title="${escapeHtml(name)} light"></iframe>`,
        `<iframe class="dark" src="${file}" title="${escapeHtml(name)} dark"></iframe>`,
        `<pre>${escapeHtml(email?.text ?? "")}</pre></div></section>`,
      ].join("");
    }),
  );
  return [
    "<!doctype html>",
    '<html lang="en"><head><meta charset="utf-8"><title>Sylo emails</title>',
    "<style>body{font:14px/1.4 -apple-system,system-ui,sans-serif;margin:24px;background:#fafafa;color:#111}h1{font-size:20px}",
    "h2{font-size:15px;margin:32px 0 8px}h2 span{color:#2F7EC0}h2 small{color:#6b6b75;font-weight:400;margin-left:8px}",
    ".row{display:grid;grid-template-columns:420px 420px 1fr;gap:16px;align-items:start}iframe{width:420px;height:760px;border:1px solid #ddd;border-radius:12px;background:#fff}",
    // The second frame asks its page for dark: Chrome and Safari pass an iframe's color-scheme to its document's prefers-color-scheme.
    "iframe.dark{color-scheme:dark;background:#000}pre{white-space:pre-wrap;font:12px/1.5 ui-monospace,Menlo,monospace;background:#fff;border:1px solid #ddd;border-radius:12px;padding:12px;margin:0}</style>",
    "</head><body><h1>Every email Sylo sends, light, dark and plain text</h1>",
    '<p><a href="stop-page.en.html">The stop page</a> · built by apps/api/src/mail/preview.ts</p>',
    ...rows,
    "</body></html>",
    "",
  ].join("\n");
}

/** Writes the previews into `folder`; answers the files written. */
export function writePreviews(folder: string): string[] {
  mkdirSync(folder, { recursive: true });
  const written: string[] = [];
  const write = (name: string, contents: string) => {
    writeFileSync(join(folder, name), contents);
    written.push(name);
  };
  for (const [name, make] of Object.entries(SAMPLES)) {
    for (const language of EMAIL_LANGUAGES) {
      const email = make(language);
      write(`${name}.${language}.html`, previewHtml(email));
      write(`${name}.${language}.txt`, email.text);
    }
  }
  for (const language of EMAIL_LANGUAGES) {
    for (const state of ["ask", "done"] as const) {
      write(`stop-page${state === "done" ? "-done" : ""}.${language}.html`, stopPage(language, state));
    }
  }
  write("index.html", index(Object.keys(SAMPLES)));
  return written;
}

if (import.meta.main) {
  const folder = resolve(process.argv[2] ?? join(import.meta.dirname, "../../mail-previews"));
  const written = writePreviews(folder);
  process.stdout.write(`wrote ${written.length} files to ${folder}\nopen ${join(folder, "index.html")}\n`);
}
