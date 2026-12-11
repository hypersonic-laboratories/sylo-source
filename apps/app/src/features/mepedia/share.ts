/**
 * Export (native): the system share sheet with the page as a real `.md` file (ui/shareFile.ts), so it
 * lands in Files, Mail, Drive or any notes app that takes Markdown. The web twin downloads the same
 * file (share.web.ts).
 *
 *   const how = await shareMarkdown(pageMarkdown(page, pages, now, shown), fileName(page));
 */
import { shareFile, utf8Bytes } from "@/ui/shareFile";

export type ShareResult = "shared" | "downloaded" | "dismissed";

export async function shareMarkdown(text: string, file: string): Promise<ShareResult> {
  return shareFile({ name: file, mime: "text/markdown", bytes: utf8Bytes(text) }, file);
}
