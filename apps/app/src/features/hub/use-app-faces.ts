/**
 * How the app names a Hub app wherever it shows one: the title of its page in the Hub's catalogue, and the id of that page. One place, so the Hub, Storage
 * and Where your Sparks went call an app the same thing ("Meeting notes", never "Meeting Notes" in one list and "Meeting notes" in another). An app the
 * catalogue does not list (taken out of the Hub, or a catalogue not read yet) is named as the registry names the apps this build ships, or from its id made
 * readable, and has no page to open.
 */
import { useMemo } from "react";

import { appName } from "../library/storage/model";
import { useHub } from "./use-hub";

export type AppFace = { name: string; page: string | undefined };
export type AppFaces = (app: string) => AppFace;

export function useAppFaces(): AppFaces {
  const hub = useHub();
  return useMemo(() => {
    const listed = new Map<string, AppFace>();
    if (hub.status === "ready") for (const entry of hub.catalogue.apps) listed.set(entry.app, { name: entry.title, page: entry.id });
    return (app) => listed.get(app) ?? { name: appName(app), page: undefined };
  }, [hub]);
}

/** The name alone, for a list that opens no page. */
export function useAppNames(): (app: string) => string {
  const faces = useAppFaces();
  return useMemo(() => (app) => faces(app).name, [faces]);
}
