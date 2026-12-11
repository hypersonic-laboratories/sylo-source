/**
 * Settings → Advanced → "Uncensored mode": the account's switch for Uncensored mode (client protocol, rule 1138). Shown only where the build carries it and the server offers it. Turning it on
 * for the first time (or after a named section of the Terms changed) opens the click-through; turning it off always works. Whether the provider's retention is confirmed stays internal: the person is not shown it.
 *
 *   Advanced
 *   Uncensored mode                              ( )
 *   For adults. Fewer limits on what your Sylo says.
 */
import { useState } from "react";
import { type Glyph, Group, ToggleRow } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useTurnOn } from "./use-turn-on";
import { useUncensored } from "./use-uncensored";
import { UNCENSORED_WORDS as W } from "./words";

const ICON: Glyph = { ios: "eye.slash", android: "visibility_off", web: "visibility_off" };

/** The "Advanced" section at the foot of Settings (phone and desktop); nothing, heading included, where the control is not offered. */
export function UncensoredRow() {
  useLanguageUpdates();
  const u = useUncensored();
  const { turnOn, sheet } = useTurnOn();
  const [busy, setBusy] = useState(false);
  if (!u.offered) return null;
  const change = (on: boolean) => {
    setBusy(true);
    void (on ? turnOn() : u.setOn(false)).finally(() => setBusy(false));
  };
  return (
    <>
      <Group title={W.advanced}>
        <ToggleRow icon={ICON} title={W.title} line={W.settingLine} value={u.on} onChange={change} busy={busy} />
      </Group>
      {sheet}
    </>
  );
}
