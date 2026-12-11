/**
 * What a written piece's card (./UiQuote) says above its words, and the whole piece as text. Kept apart from the card so the tests read it in node without
 * loading a picture.
 *
 * - The action names the app a link opens when it is one people know by name ("Open in Gmail", not "Open in mail.google.com"); any other
 *   site is named by its address. The tap still shows the whole link before it opens.
 * - The title names who it's for from the field a model labels To ("Email to Marrielle Reyes"), in English, Spanish or Korean; the Subject is the line under
 *   it. Every other field, or a To in a language the card doesn't know, is a line of its own with its label, so nothing the model wrote is dropped.
 */
import { t } from "@lingui/core/macro";
import type { UiAction, UiQuoteField, UiQuoteKind } from "@sylo/protocol/client/ui";

export type QuoteAction = Exclude<UiAction, { kind: "reply" }>;

export const kindLabel = (kind: UiQuoteKind): string => ({ email: t`Email`, message: t`Message`, note: t`Note`, post: t`Post`, doc: t`Document` })[kind];

/** The title with who it's for: "Email to Marrielle Reyes". */
const kindTo = (kind: UiQuoteKind, to: string): string =>
  ({
    email: t`Email to ${to}`,
    message: t`Message to ${to}`,
    note: t`Note to ${to}`,
    post: t`Post to ${to}`,
    doc: t`Document for ${to}`,
  })[kind];

// the labels a model gives these two fields, in the languages the app speaks; any other label is a line of its own
const TO = new Set(["to", "para", "받는 사람", "받는사람", "수신", "수신자"]);
const SUBJECT = new Set(["subject", "asunto", "제목"]);
const named = (field: UiQuoteField) =>
  field.label
    .trim()
    .replace(/[:：]$/, "")
    .toLowerCase();

/** One line under the title: the subject's words alone, or any other field with its label. */
export type QuoteLine = { label?: string; value: string };

/** What the card's head says: its title, and the lines under it. Every field is in one or the other. */
export function quoteHead(kind: UiQuoteKind, fields: readonly UiQuoteField[]): { title: string; lines: QuoteLine[] } {
  const to = fields.find((field) => TO.has(named(field)) && field.value.trim() !== "");
  const subject = fields.find((field) => SUBJECT.has(named(field)) && field.value.trim() !== "");
  const rest = fields.filter((field) => field !== to && field !== subject).map((field) => ({ label: field.label, value: field.value }));
  return {
    title: to ? kindTo(kind, to.value.trim()) : kindLabel(kind),
    lines: [...(subject ? [{ value: subject.value }] : []), ...rest],
  };
}

/** The whole piece as text, as Copy takes it and a screen reader reads it: the fields, a blank line, then the words. */
export function quoteText(fields: readonly UiQuoteField[], body: string): string {
  const head = fields.map((field) => `${field.label}: ${field.value}`).join("\n");
  return head === "" ? body : `${head}\n\n${body}`;
}

// the apps people know by name, by the address their links open; a subdomain of one of the last (a Substack, a Slack workspace) is that app too
const SITES: Readonly<Record<string, string>> = {
  "mail.google.com": "Gmail",
  "gmail.com": "Gmail",
  "docs.google.com": "Google Docs",
  "drive.google.com": "Google Drive",
  "calendar.google.com": "Google Calendar",
  "keep.google.com": "Google Keep",
  "outlook.live.com": "Outlook",
  "outlook.office.com": "Outlook",
  "outlook.office365.com": "Outlook",
  "mail.yahoo.com": "Yahoo Mail",
  "icloud.com": "iCloud",
  "notion.so": "Notion",
  "notion.com": "Notion",
  "linkedin.com": "LinkedIn",
  "x.com": "X",
  "twitter.com": "X",
  "facebook.com": "Facebook",
  "instagram.com": "Instagram",
  "threads.net": "Threads",
  "threads.com": "Threads",
  "bsky.app": "Bluesky",
  "reddit.com": "Reddit",
  "medium.com": "Medium",
  "substack.com": "Substack",
  "slack.com": "Slack",
  "discord.com": "Discord",
  "web.whatsapp.com": "WhatsApp",
  "messenger.com": "Messenger",
  "web.telegram.org": "Telegram",
};

/** What a link's site is called: the app's own name when people know it by one, else its address without "www.". */
export function siteName(host: string): string {
  const bare = host
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^www\./, "");
  const labels = bare.split(".");
  // the address itself, then each parent down to a two-part name ("uk.linkedin.com" is LinkedIn; "sites.google.com" is not Gmail)
  for (let i = 0; i <= labels.length - 2; i++) {
    const name = SITES[labels.slice(i).join(".")];
    if (name !== undefined) return name;
  }
  return bare;
}

/** What the card's action row says: where it goes, in the words the person would use. */
export function quoteActionLabel(action: QuoteAction): string {
  switch (action.kind) {
    case "open_url":
      return t`Open in ${{ host: siteName(action.host) }}`;
    case "draft":
      return t`Edit in the message box`;
    case "open":
      return t`Open`;
  }
}
