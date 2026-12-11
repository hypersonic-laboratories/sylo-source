/**
 * The ▯ on Tasks, Feed, Ideas, Mepedia and Drive (./chat-beside.ts): at the page's top-left, it shows the main chat as a column beside the page and puts it away.
 * The same place folds the sidebar away as one of those pages comes up, and brings it back as the person leaves for another page, if it was open when they came.
 * In every wide web window (the website, the desktop app); the Mac window draws no circle here: its title row's ▯ is the same control (./PageSteps.web.tsx).
 */
import { t } from "@lingui/core/macro";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useDeskSidebar } from "@/features/sidechats/deskSidebar";
import { foldDeskSidebar } from "@/features/sidechats/SideDrawer.web";
import { useLanguageUpdates } from "@/i18n/updates";
import { PressableScale } from "@/ui";
import { Glass } from "@/ui/Glass";
import { SidebarGlyph } from "@/ui/SidebarGlyph";
import { useShell } from "./accessory/store";
import { besidePage, CHAT_BESIDE_W, toggleChatBeside, useBesideShown, useChatBeside } from "./chat-beside";
import { useTitleRow } from "./title-row";
import { useBesideWindow } from "./website";

/** Where it stands: as Chat's sidebar button does, 16 in from the page's start and level with it. */
const BESIDE_EDGE = 16;
const BESIDE_TOP = 12;

export function ChatBesideToggle({ start }: { start: number }) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const wide = useBesideWindow();
  const titleRow = useTitleRow();
  const tab = useShell((s) => s.tab);
  const shown = useBesideShown();
  const on = wide && besidePage(tab);

  // the fold: as one of these pages comes up the sidebar goes (not as the person's choice: the saved one is untouched), and as they leave it comes back
  const wasOn = useRef(false);
  useEffect(() => {
    if (on && !wasOn.current) {
      if (useDeskSidebar.getState().open) {
        // folded on ⌘\'s own beat (the page's room eases, focus leaves the sidebar), without saving it as the person's choice
        foldDeskSidebar(false);
        useChatBeside.setState({ folded: true });
      }
    } else if (!on && wasOn.current && useChatBeside.getState().folded) {
      useChatBeside.setState({ folded: false });
      foldDeskSidebar(true);
    }
    wasOn.current = on;
  }, [on]);
  // the person opening the sidebar on one of these pages makes it theirs again: leaving brings nothing back
  useEffect(
    () =>
      useDeskSidebar.subscribe((s) => {
        if (s.open && wasOn.current) useChatBeside.setState({ folded: false });
      }),
    [],
  );

  if (!on || titleRow) return null;
  const label = shown ? t`Hide the chat` : t`Show the chat beside this page`;
  // the same circle, glyph and place as Chat's sidebar button (features/chat/ChatHeader.tsx `MenuPill`), so the two read as one control moving between pages
  const style = { position: "absolute" as const, zIndex: 42, top: BESIDE_TOP, left: start + (shown ? CHAT_BESIDE_W : 0) + BESIDE_EDGE };
  // lifted off the page as that button is: beside a page the two are on show together
  const lift = { boxShadow: isDark ? "0 2px 10px rgba(0,0,0,.5)" : "0 2px 10px rgba(30,40,70,.16)" } as object;
  const rtl = typeof document !== "undefined" && document.documentElement.dir === "rtl";
  return (
    <View style={style} testID="chat-beside-toggle">
      <PressableScale onPress={toggleChatBeside} pressScale="pressSmall" accessibilityRole="button" accessibilityLabel={label} style={[styles.circle, lift]}>
        <Glass interactive flat style={styles.glass} />
        <SidebarGlyph size={20} color={colors.text.secondary} rtl={rtl} style={{ position: "relative" }} />
      </PressableScale>
    </View>
  );
}

// the header's own circle: 44 across on its flat glass, as the pill beside it in Chat is 44 high
const styles = StyleSheet.create({
  circle: { width: 44, height: 44, borderRadius: 22, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  glass: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, borderRadius: 22 },
});
