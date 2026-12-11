/**
 * DocumentScreen: the phone's reader for a document Sylo wrote, opened from its card in the chat (/document?turn=<turn id>&id=<document id>),
 * and from a task's timeline (&from=<what it came from>&via=<where Back-to-it goes>).
 *
 * It is pushed over what opened it, never a half sheet: Back (the circle, the system's back, a swipe on iOS) returns to the same place, the
 * chat at the same scroll spot, because the chat stays mounted under it. The page itself is DocumentReader (the desktop docks the same
 * reader beside the chat, ./ReaderDock.web.tsx).
 *
 * - Choosing another document from the title swaps this page in place (the route's params change), so Back is still one step.
 */
import { router, useLocalSearchParams } from "expo-router";

import { DocumentReader, readerDev } from "./DocumentReader";

export { readerDev };

const back = () => (router.canGoBack() ? router.back() : router.replace("/chat"));

export function DocumentScreen() {
  const params = useLocalSearchParams<{ turn?: string; id?: string; from?: string; via?: string }>();
  const { from, via } = params;
  return (
    <DocumentReader
      mode="screen"
      turn={params.turn}
      id={params.id ?? ""}
      from={from && via ? { label: from, open: () => router.push(via as never) } : undefined}
      onBack={back}
      onPick={(e) => router.setParams({ turn: e.turn, id: e.doc.id, from: undefined, via: undefined })}
    />
  );
}
