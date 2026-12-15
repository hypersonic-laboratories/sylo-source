/**
 * Settings › Notifications: one row while the phone has not allowed notifications (never asked, or refused). Pressing it asks, or opens the
 * phone's settings for this app where it will not ask again. Gone once they are on, and absent where there is nothing to turn on (the web, the
 * desktop app, a build without push). It is the person's own ask: nothing else in the app shows the system's prompt except the card the first
 * task brings (features/chat/notice/NotifyDock.tsx) and the signing of a routine.
 */

import { t } from "@lingui/core/macro";
import { Linking } from "react-native";
import type { NotificationsCore } from "@/core/notifications/notifications-core";
import { notificationsRowWords } from "@/core/notifications/offer-words";
import { notificationsRowState, pressNotificationsRow, rowPress } from "@/core/notifications/settings-row";
import { useNotifications } from "@/core/notifications/use-notifications";
import { usePinned } from "@/core/server/use-pinned";
import { SERVER_WORDS } from "@/features/onboarding/server/words";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { type Glyph, Row } from "./parts";

const BELL: Glyph = { ios: "bell", android: "notifications", web: "notifications" };

export function NotificationsRow() {
  useLanguageUpdates();
  const pinned = usePinned();
  const real = useSession((s) => s.notifications);
  const core = pretend ?? real;
  const snapshot = useNotifications(core);
  const state = notificationsRowState(snapshot);
  const press = rowPress(snapshot);
  // a person's own server can send no push yet (nothing reaches a phone without our relay): said, with nothing to turn on
  if (pinned) return <Row icon={BELL} title={t`Notifications`} line={SERVER_WORDS.noPush} />;
  if (core === undefined || state === undefined || press === undefined) return null;
  const words = notificationsRowWords(press);
  return (
    <Row
      icon={BELL}
      title={t`Notifications`}
      line={words.line}
      {...(state === "denied" ? { detail: t`Off` } : {})}
      {...(press === "settings" ? { chevron: true } : {})}
      onPress={() => void pressNotificationsRow(core, () => Linking.openSettings()).catch(() => undefined)}
      accessibilityHint={words.hint}
    />
  );
}

/** Dev only: a notification core standing in for a phone's. */
let pretend: NotificationsCore | undefined;

/** Dev only (/settings?notifications=undetermined|denied): the row as it reads on a phone with that permission, without a phone. */
export function pretendNotifications(permission: "undetermined" | "denied"): void {
  const snapshot = { permission, canAskAgain: permission === "undetermined", registered: false, registeredAt: undefined, failure: undefined };
  pretend = { getSnapshot: () => snapshot, subscribe: () => () => undefined, ask: async () => permission } as unknown as NotificationsCore;
}
