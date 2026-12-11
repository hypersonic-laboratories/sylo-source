/**
 * The top of a screen that covers the whole desktop window on a Mac (the file viewer, a call, a document, an email draft: routes over the app shell, so the
 * app's own title row (./TitleRow.web.tsx) is not drawn under them). The window's title bar is an overlay (apps/desktop tauri.conf.json): the traffic lights
 * stand in the window's first TITLE_ROW_H points whatever page is up, and those screens put their close or back button at the top-left, under the lights,
 * where it could not be pressed, and nothing dragged the window while one was open.
 *
 *   ( ● ● ● )                                   ← the row: empty, it drags the window
 *   (✕)  Montreal receipts            ⤓  ⋯      ← the screen's own bar, under the row (its top inset is the row's height more)
 *
 * The screen reads the row's height as more top inset (each already pads its top by the safe area), and a clear strip over the row is the window's drag
 * region. Nothing anywhere else: a phone, a browser, Windows and Linux (their own title bar), full screen (no lights).
 *
 *   <WindowTop><CallScreen /></WindowTop>   // the route file
 */
import { type CSSProperties, type ReactNode, useContext, useMemo } from "react";
import { type EdgeInsets, SafeAreaInsetsContext } from "react-native-safe-area-context";

import { TITLE_ROW_H, useMacLights } from "./title-row";

const strip: CSSProperties = { position: "fixed", top: 0, left: 0, right: 0, height: TITLE_ROW_H, zIndex: 44 };

/** The window's insets with the title row's height added at the top, while the lights stand over the page. */
export function withTitleRow(insets: EdgeInsets | null, lights: boolean): EdgeInsets | null {
  return insets === null || !lights ? insets : { ...insets, top: insets.top + TITLE_ROW_H };
}

export function WindowTop({ children }: { children: ReactNode }) {
  const lights = useMacLights();
  const window = useContext(SafeAreaInsetsContext);
  const insets = useMemo(() => withTitleRow(window, lights), [window, lights]);
  if (!lights) return children;
  return (
    <SafeAreaInsetsContext.Provider value={insets}>
      {children}
      <div style={strip} data-tauri-drag-region="" aria-hidden data-testid="window-top-drag" />
    </SafeAreaInsetsContext.Provider>
  );
}
