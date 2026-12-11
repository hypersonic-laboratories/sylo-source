/**
 * WebPageFrame (web twin): a web page your Sylo wrote, drawn in a host of its own (./pageDocument.ts says what holds it there).
 *
 * - In a browser the frame loads /page-frame (apps/app/public/page-frame.html), served with the page's own policy as a header: a network
 *   response does not take the app's policy, so the page's scripts run, and the header (`sandbox allow-scripts`, nothing from the network, no
 *   frame loads) holds whatever the page does. The app hands it the page in one message once it has loaded; the page itself sits in the host's
 *   child frame, whose origin is opaque and its own.
 * - In the desktop app the build is read from disk under the app's own policy, which a frame there inherits, and it has no host of its own yet:
 *   the page is drawn as it is (its layout, styles and pictures) in a frame with every sandbox flag on, so none of its scripts run
 *   (`pageScriptsRun` is false and the reader says so).
 * - A page asked to run no script (`scripts` false: a file someone stored, the preview pane) is drawn that way everywhere: a srcdoc frame with every sandbox
 *   flag on whose first bytes are a policy of its own (script-src 'none', nothing from the network: ./pageDocument.ts). Nothing in it runs or loads. The
 *   frame is in the app's document, so a link clicked in it can only take that same frame to a path of the app (frame-src 'self': in a browser and in the
 *   desktop app alike), where it stays opaque and scriptless. The desktop app's policy also lets a frame load the phone check's reCAPTCHA paths
 *   (apps/desktop/src-tauri/tauri.conf.json), the one other place a click can take it: a request to Google with the link's own query and no Sylo id.
 */
import { createElement, useCallback, useMemo, useRef } from "react";
import { StyleSheet, View } from "react-native";

import { inDesktopApp } from "@/core/platform/web-passkey";
import { PAGE_SANDBOX, pageChild } from "./pageDocument";
import type { WebPageFrameProps } from "./WebPageFrame";

export type { WebPageFrameProps } from "./WebPageFrame";

export const pageFrameAvailable = true;

/** Whether a page's scripts run here: in a browser they do, in the desktop app not yet. */
export const pageScriptsRun = !inDesktopApp();

/** Where the host page is served, beside the app. */
export const PAGE_HOST_PATH = "/page-frame";

const FRAME_STYLE = { border: 0, width: "100%", height: "100%", flex: 1, backgroundColor: "#ffffff", colorScheme: "light" };

export function WebPageFrame({ html, title, scripts = true, style }: WebPageFrameProps) {
  const run = scripts && pageScriptsRun;
  const child = useMemo(() => pageChild(html, run), [html, run]);
  const frame = useRef<HTMLIFrameElement | null>(null);
  const hand = useCallback(() => frame.current?.contentWindow?.postMessage({ page: child, title }, "*"), [child, title]);
  return (
    <View style={[styles.page, style]}>
      {run
        ? createElement("iframe", {
            key: child,
            ref: frame,
            title,
            src: PAGE_HOST_PATH,
            sandbox: PAGE_SANDBOX,
            referrerPolicy: "no-referrer",
            onLoad: hand,
            style: FRAME_STYLE,
          })
        : createElement("iframe", { key: child, title, srcDoc: child, sandbox: "", referrerPolicy: "no-referrer", style: FRAME_STYLE })}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { backgroundColor: "#ffffff", overflow: "hidden" },
});
