/** A staged file's words and address, on a phone: the picker's copy of it in the cache, read with the file system and opened elsewhere with sharing. */
import { File } from "expo-file-system";
import * as Sharing from "expo-sharing";

/** The file's text, at most `max` characters. */
export async function readText(source: unknown, max: number): Promise<string> {
  const text = await new File(source as string).text();
  return text.length > max ? text.slice(0, max) : text;
}

/** The file's bytes. */
export async function readBytes(source: unknown): Promise<Uint8Array> {
  return new Uint8Array(await new File(source as string).arrayBuffer());
}

/** The address the file is shown from: its own. */
export function addressOf(source: unknown): string {
  return source as string;
}

export function release(_address: string): void {}

/** Hands the file to the person's other apps through the share sheet. */
export async function openElsewhere(source: unknown, _name: string, mime: string): Promise<void> {
  await Sharing.shareAsync(source as string, { mimeType: mime || "application/octet-stream" });
}
