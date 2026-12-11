import * as Clipboard from "expo-clipboard";

/** What the text is, so the platform can treat it so where it can. */
export interface ClipboardWriteOptions {
  /** A secret: Android keeps it out of the keyboard's and the system overlay's preview. A platform with no such flag (the web, iOS through this module) writes it plainly. */
  readonly sensitive?: boolean;
}

/** Writes `text` to this device's clipboard; true only when the platform says it took it (a refusal or a throw is false, never a quiet success). */
export async function writeDeviceClipboard(text: string, options: ClipboardWriteOptions = {}): Promise<boolean> {
  try {
    const result = options.sensitive
      ? await Clipboard.setStringAsync(text, { android: { isSensitive: true } } as Clipboard.SetStringOptions)
      : await Clipboard.setStringAsync(text);
    return result === true;
  } catch {
    return false;
  }
}
