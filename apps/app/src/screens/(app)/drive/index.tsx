/**
 * Drive: everything Sylo made or you kept. The screen and its design intent live in
 * src/features/library/LibraryScreen.tsx.
 *
 * Dev (headless): /drive?state=empty|loading (&arrive=<ms>) · ?filter=saved|documents|photos|receipts
 * · ?q=<words> · ?open=<id> · ?autoplay=delete · ?y=<offset>|end · ?rm=1; the wide web also
 * ?select=<id>[,<id>…] · ?view=grid|list · ?look=1 · ?autoplay=keys. Lab: src/features/library/devRoutes.ts.
 */
import { LibraryScreen } from "@/features/library/LibraryScreen";

export default function Library() {
  return <LibraryScreen />;
}
