/**
 * A file through the system share sheet (iOS and Android), so Save Image, AirDrop, Mail, Files and
 * Drive all get the real thing: the bytes are written to the cache under their own name first.
 *
 *   const how = await shareFile({ name: 'Montreal receipts.pdf', mime: 'application/pdf', bytes }, 'Montreal receipts');
 *
 * - iOS: React Native's share with the file's URL; it says whether you shared or closed the sheet.
 * - Android: expo-sharing (React Native's share takes text only there). It can't tell a share from a
 *   closed sheet, so it reports 'shared' once the sheet goes: callers never claim more than that
 *   (no "Sent" note on Android).
 * - Never the web: its own twins use the Web Share API or a download.
 */
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Platform, Share } from "react-native";

/** `blob` is the web's big file, already one `Blob` (then `bytes` is empty): a file past 10 MiB is never held as bytes. */
export type SharedFile = { name: string; mime: string; bytes: Uint8Array; blob?: Blob };
export type FileShareOutcome = "shared" | "dismissed";

/** `written` runs on the file's uri once it is on disk and before the sheet opens (a file that must be protected before anything reads it). */
export async function shareFile(file: SharedFile, title: string, written?: (uri: string) => Promise<void>): Promise<FileShareOutcome> {
  const out = new File(Paths.cache, file.name);
  if (out.exists) out.delete();
  out.create();
  out.write(file.bytes);
  await written?.(out.uri);
  if (Platform.OS === "android") {
    await Sharing.shareAsync(out.uri, { mimeType: file.mime, dialogTitle: title });
    return "shared";
  }
  const r = await Share.share({ url: out.uri, title });
  return r.action === Share.dismissedAction ? "dismissed" : "shared";
}

/** Text as a file's bytes (UTF-8). */
export function utf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}
