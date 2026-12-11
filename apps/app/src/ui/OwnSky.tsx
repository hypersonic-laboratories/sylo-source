/**
 * A full-screen page of the root stack on an iPhone (a call, the live browser, an email on its own screen), on the Sylo sky or a picture: its own
 * backdrop under it. Such a page is presented full screen, and UIKit takes the app under it away once it is up: the root's backdrop (app/_layout.tsx)
 * goes with it, the page's own ground is clear there (design/sky-theme.ts), and what showed was the window's white, under white words.
 *
 *   export default onOwnSky(lateScreen("call"), "call-sky");
 *
 * Android draws such a page inside the root's own view (the root's backdrop stays under it): nothing to add.
 *
 * The web lays a page that is a transparent modal there (app/_layout.tsx: the document reader, the live browser) over the app, which stays drawn
 * under it: on the sky or a picture its clear ground let the chat show through, under its own words. Such a page asks for its own sky there too:
 *
 *   export default onOwnSky(DocumentRoute, "document-sky", { web: true });   // the web only (an iPhone pushes it, over a tab's own sky)
 *   <UnderOwnSky id="browser-sky">{screen}</UnderOwnSky>        // one branch of a page only (not the panel beside the page)
 */
import type { ComponentType, ReactNode } from "react";
import { Platform, StyleSheet, View } from "react-native";

import { useTheme } from "../design/theme";
import { SkyBackdrop } from "./SkyBackdrop";

export function onOwnSky<P extends object>(Page: ComponentType<P>, id: string, where: { ios?: boolean; web?: boolean } = { ios: true }): ComponentType<P> {
  const here = (Platform.OS === "ios" && where.ios === true) || (Platform.OS === "web" && where.web === true);
  if (!here) return Page;
  function OnOwnSky(props: P) {
    return (
      <UnderOwnSky id={id}>
        <Page {...props} />
      </UnderOwnSky>
    );
  }
  return OnOwnSky;
}

/** `children` on their own sky or picture when the background is one, and as they are otherwise. */
export function UnderOwnSky({ id, children }: { id: string; children: ReactNode }) {
  const { sky } = useTheme();
  // the same tree either way: the page is not mounted again (its scroll lost) when the background is turned on or off under it
  return (
    <View style={styles.fill}>
      {sky ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <SkyBackdrop id={id} />
        </View>
      ) : null}
      {children}
    </View>
  );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
