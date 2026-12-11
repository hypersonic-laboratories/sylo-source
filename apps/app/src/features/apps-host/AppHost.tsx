/**
 * AppHost (iOS and Android): an app in `react-native-webview`, as untrusted code. The view is incognito (no cookies or storage kept), has no file
 * access, opens no windows, and refuses every navigation but its first load; the app sits in a frame of the page it loads (./document.ts), so it
 * reaches the host through that page's relay. (On Android the native channel's object is put into every frame of the page, the app's too, so an app can write
 * to it directly: nothing here relies on it being absent, because every message, from the relay or not, is a string the bridge checks (./bridge.ts)
 * as the app's.) The reply goes back by the page's `__syloReply`. The web twin is ./AppHost.web.tsx.
 */
import { type ComponentProps, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { useLanguageUpdates } from "@/i18n/updates";
import type { AppHostProps } from "./AppHost.types";
import { type Bridge, createBridge } from "./bridge";
import { openBundle } from "./bundle";
import { appHostDocument } from "./document";
import { OpensElsewhere } from "./OpensElsewhere";
import { cantOpenHere, isBlockNetworkRefusal, mayRun, opensOnIphone, type Surface } from "./surface";

export type { AppHostProps } from "./AppHost.types";

type WebViewErrorEvent = Parameters<NonNullable<ComponentProps<typeof WebView>["onError"]>>[0];

/** A load the view may make: its own first document and the app's frame in it, which have no address of their own. */
export const allowsLoad = (url: string): boolean => url === "about:blank" || url === "about:srcdoc";

/** The engine this view is made of: WebKit on iOS, System WebView on Android. */
const SURFACE: Surface = Platform.OS === "ios" ? "ios" : "android";

/**
 * The one component that holds an app, and it takes no html: it opens the verified bundle it is given once for each bundle (./bundle.ts, `openBundle`, which hashes the code again
 * when it opens it, not on each render), and makes its view from what that answers and from nothing else. Anything this build did not make as a bundle is refused, whatever it looks like, and no view is made.
 */
export function AppHost({ app, handlers, title, onBlocked, reloadKey = 0, style }: AppHostProps) {
  useLanguageUpdates();
  const bundle = useMemo(() => openBundle(app), [app]);
  // WebKit can turn WebRTC off, so iOS runs any app; System WebView cannot, so Android runs only an app a person at Sylo has read (./surface.ts), as the web does.
  const runs = bundle !== undefined && mayRun(SURFACE, bundle.reviewed, bundle.provenance);
  // not keyed by the title, which an app sets itself (`ui.setTitle`): that would draw the app again and drop the calls it had in flight
  const titled = useRef(title);
  titled.current = title;
  const doc = useMemo(() => (runs && bundle !== undefined ? appHostDocument(bundle.code, titled.current) : undefined), [runs, bundle]);
  const view = useRef<WebView | null>(null);
  const bridge = useRef<Bridge | null>(null);
  const live = useRef({ handlers, onBlocked });
  live.current = { handlers, onBlocked };
  // The bridge reads the newest sealed manifest of the same code: a new bundle object for unchanged code (a sync frame re-minted it) must not replace the bridge, or a call still running is answered by nobody.
  const latest = useRef(bundle);
  latest.current = bundle;
  const holds = bundle !== undefined;
  // the engine could not hold the network shut for this view (the patch says so through `onError`): no page was loaded, and the host says so in place of a blank view
  const [refused, setRefused] = useState(false);
  const onError = useCallback((event: WebViewErrorEvent) => {
    if (isBlockNetworkRefusal(event.nativeEvent)) setRefused(true);
  }, []);
  // one bridge per document and bundle, closed when the view goes: a call that was running when the document changed answers nothing in the next. It reads the manifest the bundle
  // was sealed with, and the handlers as they are when a call arrives.
  useEffect(() => {
    const sealed = latest.current;
    if (doc === undefined || sealed === undefined) return undefined;
    const own = createBridge({
      manifest: () => (latest.current ?? sealed).manifest,
      handlers: () => live.current.handlers,
      onBlocked: (directive) => live.current.onBlocked?.(directive),
    });
    bridge.current = own;
    return () => {
      own.close();
      if (bridge.current === own) bridge.current = null;
    };
  }, [doc, holds, reloadKey]);
  const onMessage = useCallback(async (event: WebViewMessageEvent) => {
    const own = bridge.current;
    const target = view.current;
    if (!own || !target) return;
    const reply = await own.receive(event.nativeEvent.data);
    if (reply && view.current === target) target.injectJavaScript(`window.__syloReply(${JSON.stringify(reply)});true;`);
  }, []);
  if (bundle === undefined) return <OpensElsewhere style={style} line={cantOpenHere()} />;
  // anything else says where it opens, and no view is made
  if (doc === undefined) return <OpensElsewhere style={style} />;
  if (refused) return <OpensElsewhere style={style} line={SURFACE === "ios" ? cantOpenHere() : opensOnIphone()} />;
  return (
    <View style={[styles.host, style]}>
      <WebView
        ref={view}
        key={`${reloadKey}|${doc}`}
        source={{ html: doc, baseUrl: "about:blank" }}
        originWhitelist={["about:*"]}
        onShouldStartLoadWithRequest={(request) => allowsLoad(request.url)}
        onMessage={onMessage}
        onError={onError}
        incognito
        blockNetwork
        allowFileAccess={false}
        allowFileAccessFromFileURLs={false}
        allowUniversalAccessFromFileURLs={false}
        allowsLinkPreview={false}
        javaScriptCanOpenWindowsAutomatically={false}
        setSupportMultipleWindows={false}
        sharedCookiesEnabled={false}
        thirdPartyCookiesEnabled={false}
        cacheEnabled={false}
        domStorageEnabled={false}
        geolocationEnabled={false}
        mediaPlaybackRequiresUserAction
        injectedJavaScriptForMainFrameOnly
        accessibilityLabel={title}
        style={styles.view}
      />
    </View>
  );
}

const styles = StyleSheet.create({ host: { overflow: "hidden" }, view: { flex: 1, backgroundColor: "transparent" } });
