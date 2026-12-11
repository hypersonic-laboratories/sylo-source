/**
 * The quiet note (Forgotten later) under Sylo's end message of an import that has been forgotten since (./forgotten-later; the words are the server's, the
 * `later` of the import's status). The message is never rewritten: it was true when it was said, and the note says what became of its import. The import is
 * the one the message names (`source`, capability `import_status`), and its state is the reading the chat holds of that source, which a chat that shows the
 * message asks for itself (the sources list is watched while one is on screen).
 */
import { useEffect, useSyncExternalStore } from "react";

import { Text } from "@/ui";

import { liveSources } from "../../mepedia/noted/live-link";
import { useWatchSources } from "../../mepedia/sources/use-sources";
import { forgottenLaterNote } from "./forgotten-later";
import { importReadings } from "./paste-link";

/** The note for a Sylo message that ends the import `source`, or undefined: nothing for a message that is no import's end. */
export function useForgottenLater(source: string | undefined): string | undefined {
  // the list is asked for only while an end message is on screen; it is what tells that its import was forgotten
  useWatchSources(source === undefined ? undefined : liveSources);
  useEffect(() => {
    if (source !== undefined) importReadings.want(source);
  }, [source]);
  return useSyncExternalStore(
    importReadings.subscribe,
    () => forgottenLaterNote(source, importReadings.later),
    () => undefined,
  );
}

/** The line itself, in the chat's quiet footnote voice. */
export function ForgottenLater({ note }: { note: string }) {
  return (
    <Text variant="footnote" color="tertiary" testID="forgotten-later">
      {note}
    </Text>
  );
}
