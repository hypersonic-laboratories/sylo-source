/**
 * WebPageFrame: a web page your Sylo wrote, drawn as a page, as outside content that never runs with the app's privileges (iOS and Android; the
 * web's twin is ./WebPageFrame.web.tsx).
 *
 *   <WebPageFrame html={source} title="Trip planner" style={{ flex: 1 }} />
 *   pageFrameAvailable      // false in a build without the native view: the caller shows the source instead
 *
 * - The view is Expo's own WebView (`ExpoDomWebViewModule`, already in the build). It loads our host document as a data: address
 *   (./pageDocument.ts, `pageHostDocument`): our policy is the first thing in it, and the page sits in the host's child frame
 *   (`sandbox="allow-scripts"`, an opaque origin of its own) under that policy. Nothing from the network, and the host's `frame-src 'none'`
 *   refuses every load of the child after its first, so the page cannot navigate; without `allow-top-navigation` it cannot move the host.
 * - That view is built for trusted code: its Android side turns file access on and adds two script interfaces to every frame, and neither side
 *   lets the app refuse a navigation. Here they reach nothing: the policy lets the page load no file: address, `useExpoModulesBridge` is off
 *   (the interface it would expose answers nothing), there is no `onMessage`, no injected script, and nothing navigates. A view set up for
 *   untrusted pages (file access off, no interfaces, navigation decided by the app) needs a native build; until then this is the shape.
 * - The page scrolls inside itself. Its white is the page's: a page that sets no background is a white page, in both themes.
 */
import { requireNativeView, requireOptionalNativeModule } from "expo";
import { useMemo } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";

import { pageDataUri } from "./pageDocument";

export type WebPageFrameProps = {
  /** The page's HTML source. */
  html: string;
  /** What VoiceOver and TalkBack call the page. */
  title: string;
  /** Whether the page's scripts run (default). False for a preview (the Library's folded pane, a thumbnail): the page is drawn, nothing in it runs. */
  scripts?: boolean;
  style?: StyleProp<ViewStyle>;
};

type NativeProps = {
  source: { uri: string };
  injectedJavaScriptObject: string;
  useExpoModulesBridge: boolean;
  mediaPlaybackRequiresUserAction: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  onMessage?: (event: { nativeEvent: { data: string } }) => void;
  /** Android: the view's rendering process crashed or was reclaimed by the system. The module answers true to the platform, so the app lives on; the view is blank. */
  onRenderProcessGone?: () => void;
  /** iOS: the view's web content process ended. The app lives on; the view is blank. */
  onContentProcessDidTerminate?: () => void;
};

const MODULE = "ExpoDomWebViewModule";

/** Whether this build carries the native view. */
export const pageFrameAvailable: boolean = (() => {
  try {
    return requireOptionalNativeModule(MODULE) != null;
  } catch {
    return false;
  }
})();

/** Whether a page's scripts run here: they do, inside its frame. */
export const pageScriptsRun = true;

/** The native view itself, for what draws no page of its own (the Library's thumbnailer); a page is drawn by `WebPageFrame`. */
export const NativeWebView = pageFrameAvailable ? requireNativeView<NativeProps>(MODULE) : null;

export function WebPageFrame({ html, title, scripts = true, style }: WebPageFrameProps) {
  const uri = useMemo(() => pageDataUri(html, title, scripts), [html, title, scripts]);
  if (!NativeWebView) return null;
  return (
    <View style={[styles.page, style]}>
      <NativeWebView
        accessibilityLabel={title}
        source={{ uri }}
        injectedJavaScriptObject="{}"
        useExpoModulesBridge={false}
        mediaPlaybackRequiresUserAction
        style={styles.fill}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { backgroundColor: "#ffffff", overflow: "hidden" },
  fill: { flex: 1, backgroundColor: "#ffffff" },
});
