/**
 * How to ask each app for the full export of what you've said to it, in the words of the screen: where to click, what arrives, and how long it takes.
 * Each was checked against the app's own help pages when written; the page is named beside the steps, so a change there is a change here.
 *
 *   deepSteps("ChatGPT").steps  // ["Open ChatGPT, then Settings → Data controls.", …]
 *   readsExport("Claude")    // whether Sylo can read the file this app gives (a "Choose file" step), or the step says it can't yet
 *
 * - ChatGPT: help.openai.com/en/articles/7260999 (Settings → Data controls → Export data → Export → Confirm export; an email or text with
 *   "Download data export"; up to 7 days; the link lasts 24 hours; not for Business, Enterprise or Healthcare workspaces).
 * - Claude: support.claude.com/en/articles/9450526 (Settings → Privacy → Export data, on the web or in Claude Desktop, not the phone apps; an email with
 *   the link, good for 24 hours; Free, Pro and Max, and Team members once an owner allows it).
 * - Gemini: support.google.com/gemini/answer/16920332 and support.google.com/accounts/answer/3024190 (Google Takeout; My Activity with Gemini Apps only;
 *   email link, usually the same day, good for 7 days). The JSON choice is Takeout's own "Multiple formats" on My Activity; Google's pages don't name it.
 * - Muse: meta.com/help/artificial-intelligence/2225571704857152 (Settings → Data controls → Download your Muse data → Download). Meta doesn't say what
 *   file it is or how it arrives, so what Sylo reads is the zip Muse packs when asked (the message in ../assistants `MUSE_ZIP_PROMPT`, read by ./muse);
 *   the data download is read too where it holds conversations of a shape Sylo knows.
 * - Hermes: hermes-agent.nousresearch.com/docs/user-guide/sessions (`hermes sessions export <file>.jsonl`, one session a line).
 */
import { t } from "@lingui/core/macro";

import { type ImportFrom, MUSE_ZIP_PROMPT } from "../assistants";
import type { Service } from "./formats";

export type DeepSteps = {
  /** The steps, in order; the last says what arrives and how long it takes. */
  readonly steps: readonly string[];
  /** One more line under them: who it isn't for, or what to know first. */
  readonly note?: string;
  /** What the file is called under "Choose the file", where it isn't the zip or JSON an app emails. */
  readonly file?: string;
  /** The service whose export Sylo reads here; none where it doesn't yet. */
  readonly service?: Service;
  /** The message to copy into the app, for an app that packs the export when asked (the first step offers to copy it). */
  readonly prompt?: string;
};

/** Which service's export each app is read as; the others are not read yet. */
const SERVICE_OF_APP: Readonly<Partial<Record<ImportFrom, Service>>> = {
  ChatGPT: "chatgpt",
  Claude: "claude",
  Gemini: "gemini",
  Muse: "muse",
  Hermes: "hermes",
};

/** The steps of each app, in the language on screen: a function, so they are worked out when the screen is drawn. */
export function deepSteps(from: ImportFrom): DeepSteps {
  const service = SERVICE_OF_APP[from];
  switch (from) {
    case "ChatGPT":
      return {
        service: "chatgpt",
        steps: [
          t`Open ChatGPT, then Settings → Data controls.`,
          t`Under Export data, choose Export, then Confirm export.`,
          t`ChatGPT emails you when it’s ready: up to 7 days. Choose Download data export in that email (it works for 24 hours) to get a zip.`,
        ],
        note: t`Not available for Business, Enterprise or Healthcare workspaces.`,
      };
    case "Claude":
      return {
        service: "claude",
        steps: [
          t`On claude.ai or in Claude Desktop, open Settings → Privacy.`,
          t`Choose Export data.`,
          t`Claude emails you a download link after a short wait. It works for 24 hours; sign in to Claude to get the zip.`,
        ],
        note: t`You can’t request it from the phone apps.`,
      };
    case "Gemini":
      return {
        service: "gemini",
        steps: [
          t`Go to takeout.google.com and sign in to the account you use for Gemini.`,
          t`Choose Deselect all, then tick My Activity. Under All activity data included, keep only Gemini Apps, and set the format to JSON (Multiple formats).`,
          t`Choose Create export. Google emails you a link, usually the same day. It works for 7 days.`,
        ],
      };
    case "Muse":
      return {
        service: "muse",
        prompt: MUSE_ZIP_PROMPT,
        steps: [
          t`Copy the message and send it to Muse, in a chat.`,
          t`Muse packs your memory, daily notes, people, scheduled tasks and files into one zip, and tells you when it is done.`,
          t`Download muse-to-sylo.zip from your Muse Library. For your chats too, open Settings, then Data controls, then Download your Muse data, and choose both files below.`,
        ],
        note: t`Passwords never come over. Your saved logins stay in Muse; you add them again in Vault on your phone.`,
        file: t`The muse-to-sylo.zip, just as it came, and Muse’s data download if you have it. They’re opened on this device. Your words and the replies they answer leave this device.`,
      };
    case "Hermes":
      return {
        service: "hermes",
        steps: [
          t`In a terminal on the computer where Hermes runs, type: hermes sessions export hermes-sessions.jsonl`,
          t`It writes every session to that one file, right away. Nothing is emailed.`,
        ],
        note: t`Using Sylo on your phone? Move the file there first, with AirDrop, email or a drive.`,
        file: t`The .jsonl file it wrote, just as it came. It’s opened on this device. Your words and the replies they answer leave this device.`,
      };
    case "Another app":
      return { steps: [], note: t`Sylo reads the full export from ChatGPT, Claude, Gemini and Hermes. For another app, use Quick import.` };
    default:
      return service === undefined ? { steps: [] } : { steps: [], service };
  }
}

export const readsExport = (from: ImportFrom): boolean => SERVICE_OF_APP[from] !== undefined;

/** The service an app's export is read as, and the origin each is kept under; Hermes has none of its own in the protocol yet, so it is "another app". */
export const ORIGIN_OF_SERVICE = { chatgpt: "chatgpt", claude: "claude", gemini: "gemini", hermes: "unknown", muse: "muse" } as const satisfies Record<
  Service,
  string
>;

/** The app a service's export came from, for its logo. */
export const APP_OF_SERVICE: Readonly<Record<Service, ImportFrom>> = { chatgpt: "ChatGPT", claude: "Claude", gemini: "Gemini", hermes: "Hermes", muse: "Muse" };
