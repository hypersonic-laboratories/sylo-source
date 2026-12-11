/** Starts the pod bundles sync (./pod-bundles-sync.ts) on the signed-in chat, in a build that has pod bundles. */
import { useEffect } from "react";

import { whenPodPack } from "@/design/glyphs/pod-glyph";
import { useSession } from "@/session/session";

import { RELEASE } from "../release";
import { type BundlesChat, syncPodBundles } from "./pod-bundles-sync";

export function usePodBundlesSync(): void {
  const chat = useSession((s) => s.chat);
  useEffect(() => {
    if (!RELEASE.podBundles || chat === undefined) return;
    // the apps are listed once the glyph pack is in (the web fetches it, and asks again after a failure), so no app's glyph is chosen and kept without its drawing
    let stop: (() => void) | undefined;
    const cancel = whenPodPack(() => {
      stop = syncPodBundles(chat as unknown as BundlesChat);
    });
    return () => {
      cancel();
      stop?.();
    };
  }, [chat]);
}
