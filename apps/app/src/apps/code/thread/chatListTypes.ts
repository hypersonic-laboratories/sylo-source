// From sylo3-rs app/src/features/thread/chatListTypes.ts @ fe58b765
import type { ReactElement, Ref } from "react";
import type { StyleProp, ViewStyle } from "react-native";

export type ChatListHandle = {
  /** Back to the newest message. */
  scrollToBottom: (animated?: boolean) => void;
};

export type ChatListProps<T> = {
  /** Newest first. */
  data: T[];
  keyExtractor: (item: T) => string;
  renderItem: (item: T) => ReactElement;
  contentContainerStyle?: StyleProp<ViewStyle>;
  /** The bottom of the thread (the typing dots). */
  ListHeaderComponent?: ReactElement | null;
  /** The top of the thread. */
  ListFooterComponent?: ReactElement | null;
  ref?: Ref<ChatListHandle>;
  /** The Pod holds earlier history that is not read yet: the list keeps asking for it (`onNearOldest`) while the reader is near the top, however the last ask ended. */
  hasOlder?: boolean;
  /** An older page is being read (the list does not ask again until it lands). */
  loadingOlder?: boolean;
  /** The last older page failed: the list does not ask by itself until Retry (useThread has its own timer for the first tries). */
  olderFailed?: boolean;
  /** Earlier history the Pod still holds: asked for (once per call) as the reader nears the top of what is loaded. */
  onNearOldest?: () => void;
  /** Newer history not loaded (opened far back): asked for as the reader nears the bottom. */
  onNearNewest?: () => void;
  /** Scroll to this row and keep it in view while the rows around it load (`at` changes per request). */
  anchor?: { key: string; at: number } | null;
  /** The message asked for is still being read (Android/iOS: the list is drawn but not shown until it lands). */
  seeking?: boolean;
  /** The row of `anchor` is on screen and has stopped moving (Android/iOS; the web lands in the frame it is drawn). */
  onLanded?: () => void;
  /** The reader's first touch after an anchor: the list stops holding the row (Android/iOS). */
  onTouched?: () => void;
  /** The row at the top of the view, told as the reader scrolls up the thread: where the session is kept when it is left. */
  onPlace?: (key: string) => void;
  /** Told when the reader reaches the bottom or leaves it. */
  onPinnedChange?: (pinned: boolean) => void;
};
