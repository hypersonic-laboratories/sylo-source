/**
 * AppHost (web and desktop): an app in `<iframe sandbox="allow-scripts" srcdoc>`. The srcdoc is the outer document (./document.ts), which holds the
 * app's own frame under a policy of ours, so the app has an opaque origin, no network and no navigation; its calls reach the bridge only through
 * the outer frame's relay. The desktop app wraps this same build; the frame has no allow-same-origin, so it can't reach the page's window, and with it
 * not Tauri's IPC.
 */
import { createElement, useCallback, useEffect, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { inDesktopApp } from "@/core/platform/web-passkey";
import { useLanguageUpdates } from "@/i18n/updates";
import type { AppHostProps } from "./AppHost.types";
import { createBridge } from "./bridge";
import { openBundle } from "./bundle";
import { APP_HOST_PATH, appFrameDocument, appHostDocument } from "./document";
import { linkFrame } from "./frameLink";
import { OpensElsewhere } from "./OpensElsewhere";
import { APP_ALLOW, APP_SANDBOX } from "./policy";
import { cantOpenHere, mayRun } from "./surface";

export type { AppHostProps } from "./AppHost.types";

/**
 * The one component that holds an app, and it takes no html: it opens the verified bundle it is given once for each bundle (./bundle.ts, `openBundle`, which hashes the code again
 * when it opens it, not on each render), and makes its frame from what that answers and from nothing else. Anything this build did not make as a bundle is refused, whatever it looks like, and no frame is made.
 */
export function AppHost({ app, handlers, title, onBlocked, reloadKey = 0, style }: AppHostProps) {
  useLanguageUpdates();
  const bundle = useMemo(() => openBundle(app), [app]);
  // a browser has no switch that refuses WebRTC or a prerender hint, so it runs only an app a person at Sylo has read (./surface.ts)
  const runs = bundle !== undefined && mayRun("web", bundle.reviewed, bundle.provenance);
  // In a browser the app is drawn in a host page served with a policy of its own (./document.ts, APP_HOST): a `srcdoc` frame would take the web build's policy, which runs no inline script.
  // The desktop app reads its build from disk with no such header, and keeps the `srcdoc` host. Neither is keyed by the title, which an app sets itself: that would draw the app again.
  const served = !inDesktopApp();
  const titled = useRef(title);
  titled.current = title;
  const doc = useMemo(
    () => (runs && bundle !== undefined ? (served ? appFrameDocument(bundle.code) : appHostDocument(bundle.code, titled.current)) : undefined),
    [runs, bundle, served],
  );
  const frame = useRef<HTMLIFrameElement | null>(null);
  const live = useRef({ handlers, onBlocked });
  live.current = { handlers, onBlocked };
  // The bridge reads the newest sealed manifest of the same code: a new bundle object for unchanged code (a sync frame re-minted it) must not replace the bridge, or a call still running is answered by nobody.
  const latest = useRef(bundle);
  latest.current = bundle;
  const holds = bundle !== undefined;
  // one bridge per document and bundle, made when the frame is there and closed when it goes: a call that was running when the document changed answers nothing in the next.
  // It reads the manifest the bundle was sealed with, and the handlers as they are when a call arrives.
  useEffect(() => {
    const sealed = latest.current;
    if (!frame.current || doc === undefined || sealed === undefined) return undefined;
    const bridge = createBridge({
      manifest: () => (latest.current ?? sealed).manifest,
      handlers: () => live.current.handlers,
      onBlocked: (directive) => live.current.onBlocked?.(directive),
    });
    return linkFrame(window, frame.current, bridge);
  }, [doc, holds, reloadKey]);
  const hand = useCallback(() => frame.current?.contentWindow?.postMessage({ syloApp: doc, title: titled.current }, "*"), [doc]);
  if (bundle === undefined) return <OpensElsewhere style={style} line={cantOpenHere()} />;
  // anything else says where it opens, and no frame is made
  if (doc === undefined) return <OpensElsewhere style={style} />;
  return (
    <View style={[styles.host, style]}>
      {createElement("iframe", {
        key: `${reloadKey}|${doc}`,
        ref: frame,
        title,
        ...(served ? { src: APP_HOST_PATH, onLoad: hand } : { srcDoc: doc }),
        sandbox: APP_SANDBOX,
        allow: APP_ALLOW,
        referrerPolicy: "no-referrer",
        style: FRAME_STYLE,
      })}
    </View>
  );
}

const FRAME_STYLE = { border: 0, width: "100%", height: "100%", flex: 1, backgroundColor: "transparent" };

const styles = StyleSheet.create({ host: { overflow: "hidden" } });
