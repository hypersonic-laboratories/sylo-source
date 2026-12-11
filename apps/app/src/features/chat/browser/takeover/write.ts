import { writeDeviceClipboard } from "@/core/platform/device-clipboard";
import type { ClipboardWriter } from "./copied";

/** The device's clipboard; false when the platform refused (a web page needs the person's tap just before), so "Copied" is only ever said over a text that landed. */
export const writeToClipboard: ClipboardWriter = writeDeviceClipboard;
