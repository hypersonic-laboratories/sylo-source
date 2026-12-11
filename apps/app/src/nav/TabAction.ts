/** A tab's one + : the button at its top right, beside the face. It carries the person to Chat, never to a form of its own. */
export type TabAction = { readonly label: string; readonly hint: string; readonly onPress: () => void };

/** A tab's refresh: the web's stand-in for pulling the page down, which a pointer and a keyboard cannot do. A button beside the title; `busy` while it runs. */
export type TabRefresh = { readonly label: string; readonly hint: string; readonly busy: boolean; readonly onPress: () => void };

/**
 * A tab whose + offers a few things instead of one (Mepedia's: add a fact, import memories): the + opens a small menu, each item a symbol and its
 * word. The same object feeds the native toolbar on iOS and the page's own title row on Android and web.
 */
export type TabMenu = {
  readonly label: string;
  readonly hint: string;
  readonly items: readonly TabMenuItem[];
};

export type TabMenuItem = {
  readonly key: string;
  readonly label: string;
  /** An SF Symbol (iOS) and its Material name (Android, web). */
  readonly icon: { readonly ios: string; readonly material: string };
  readonly onPress: () => void;
};

/** A tab's settings button, beside its face: the tab's own, never the app's (those are in the sidebar's menu). */
export type TabSettings = {
  readonly label: string;
  readonly hint: string;
  readonly icon: { readonly ios: string; readonly material: string };
  readonly onPress: () => void;
};
