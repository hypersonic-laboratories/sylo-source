/**
 * Code's sidebar on a phone (./CodeSidebarParts.web.tsx is a pointer's): a group's head folds it; the head's tools, their menus and dragging a session are the
 * wide window's, so they draw nothing here (a session's menu still pins and archives it).
 */
import type { ReactElement, ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { Text } from "@/ui";

const none = null as unknown as ReactElement;
export const CS_ICON: Record<
  "chevron" | "more" | "plus" | "compose" | "sliders" | "sidebar" | "order" | "folder" | "list" | "calendar" | "grip" | "gear" | "check" | "archive" | "close",
  ReactElement
> = {
  chevron: none,
  more: none,
  plus: none,
  compose: none,
  sliders: none,
  sidebar: none,
  order: none,
  folder: none,
  list: none,
  calendar: none,
  grip: none,
  gear: none,
  check: none,
  archive: none,
  close: none,
};

export interface MenuItem {
  readonly key: string;
  readonly label: string;
  readonly icon?: ReactElement;
  readonly checked?: boolean;
  readonly disabled?: boolean;
  readonly apart?: boolean;
  readonly items?: readonly MenuItem[];
  readonly run?: () => void;
  /** The letter that picks it while the menu is open (shown at its end). */
  readonly letter?: string;
  readonly keys?: string;
  /** Said in the danger colour (Delete). */
  readonly danger?: boolean;
  readonly note?: string;
}

export function GroupHead({ label, open, onToggle, testID }: { label: string; open: boolean; onToggle: () => void; tools?: ReactNode; testID?: string }) {
  const { colors } = useTheme();
  return (
    <Pressable onPress={onToggle} accessibilityRole="button" accessibilityState={{ expanded: open }} style={styles.head} testID={testID}>
      <Text variant="subheadline" style={{ color: colors.text.secondary }}>
        {`${label} ${open ? "⌄" : "›"}`}
      </Text>
    </Pressable>
  );
}

export function Tools(_props: { children: ReactNode; open: boolean }) {
  return null;
}

export function Tool(_props: { icon: ReactElement; label: string; onPress: () => void }) {
  return null;
}

export function MenuTool(_props: { icon: ReactElement; label: string; items: readonly MenuItem[]; onOpen?: (open: boolean) => void }) {
  return null;
}

/** A floating menu is a wide window's (./CodeSidebarParts.web.tsx). */
export function FloatingMenu(_props: {
  items: readonly MenuItem[];
  at: { top: number; left: number };
  label: string;
  onClose: () => void;
  anchor: { current: unknown };
  flipTo?: number;
  above?: boolean;
}) {
  return null;
}

export function Empty({ words }: { words: string }) {
  return (
    <Text variant="subheadline" color="tertiary" style={styles.empty}>
      {words}
    </Text>
  );
}

export function DropZone({ children }: { to: "pinned" | "recents" | { section: string }; children: ReactNode }) {
  return <View>{children}</View>;
}

export function DragRow({ children }: { sessionKey: string; to: "pinned" | "recents" | { section: string }; children: ReactNode }) {
  return <View>{children}</View>;
}

const styles = StyleSheet.create({
  head: { minHeight: 34, marginTop: 10, paddingHorizontal: 12, justifyContent: "center" },
  empty: { paddingHorizontal: 12, paddingBottom: 8 },
});

export function CompactMenu(_props: { items: readonly MenuItem[]; label: string; onPick: (item: MenuItem) => void }) {
  return null;
}
