/**
 * Report an issue's screenshot of the app (the web and the desktop window: ./report-capture.web.ts). A phone has no way for an app to take
 * its own screenshot, so here there is none; the phone's own screenshot, then "Add a screenshot", is the way.
 */
import type { Attachment } from "./support";

export const CAN_CAPTURE = false;

export async function captureApp(_background: string): Promise<Attachment | null> {
  return null;
}
