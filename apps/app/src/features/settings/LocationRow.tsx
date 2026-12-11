/**
 * Settings › Location: one row while the phone has not allowed location (never asked, or refused), so a person who declined in the guided start can turn it
 * on later. Pressing it asks, or opens the phone's settings for this app where it will not ask again. Gone once it is on, and absent where there is nothing to
 * turn on (the web). Your Sylo uses it for local answers such as the weather, places nearby and the time zone.
 */

import { t } from "@lingui/core/macro";
import { useLanguageUpdates } from "@/i18n/Provider";
import { locationWords } from "../chat/permission/access";
import { useLocationAccess } from "../chat/permission/use-location";
import { type Glyph, Row } from "./parts";

const PIN: Glyph = { ios: "mappin.and.ellipse", android: "location_on", web: "location_on" };

export function LocationRow() {
  useLanguageUpdates();
  const { access, press, turnOn } = useLocationAccess();
  if (press === undefined) return null;
  const words = locationWords(press);
  return (
    <Row
      icon={PIN}
      title={t`Location`}
      line={words.line}
      {...(access?.state === "denied" ? { detail: t`Off` } : {})}
      {...(press === "settings" ? { chevron: true } : {})}
      onPress={() => void turnOn().catch(() => undefined)}
      accessibilityHint={words.hint}
    />
  );
}
