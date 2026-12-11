/**
 * The name of a hub app a row says its work came from ("from Meeting notes"), read from the Hub's catalogue once per launch and shared by every row: a row
 * selects its own app's name, so it draws again only when that name arrives. The catalogue is the only place a name comes from (no sample data is read
 * here, so a build never holds one): an app it does not know (removed, not here yet, or the Hub not ready) has no name, and its row says "from an app".
 */
import { isHubApp } from "@sylo/protocol/client/work-source";
import { useEffect } from "react";
import { create } from "zustand";

import { openHub } from "@/features/hub/use-hub";

import { hubAppNames, mayAskHub, type Names } from "./app-name-words";

const useNames = create<Names>(() => ({ names: hubAppNames(undefined), loaded: false, asking: false, failedAt: undefined }));

/** Asks the Hub's catalogue: once per launch when it answers, and after a pause when it does not. */
function ask(): void {
  if (!mayAskHub(useNames.getState(), Date.now())) return;
  useNames.setState({ asking: true });
  const failed = () => useNames.setState({ asking: false, failedAt: Date.now() });
  void openHub().then((state) => {
    if (state.status === "ready") useNames.setState({ names: hubAppNames(state.catalogue), loaded: true, asking: false, failedAt: undefined });
    else failed();
  }, failed);
}

/** The name of the hub app `app` (a source's `app`), or none for anything else, and for an app the catalogue does not know. */
export function useHubAppName(app: string | undefined): string | undefined {
  const id = app !== undefined && isHubApp(app) ? app : undefined;
  useEffect(() => {
    if (id !== undefined) ask();
  }, [id]);
  return useNames((state) => (id === undefined ? undefined : state.names.get(id)));
}
