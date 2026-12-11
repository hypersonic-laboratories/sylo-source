/**
 * The tabs in the tab bar, in the person's order (Manage apps), the ⌘ digits following it. Every place that DRAWS the bar reads this; `TABS`
 * (./tabs.ts) is the build's own table, for what only counts the tabs or looks one up, and ./use-apps.ts has every app and where it lives.
 */
import { useMemo } from "react";

import { useActiveLocale } from "@/i18n/updates";

import { type AppSpec, appSpec, withFields } from "./tabs";
import { usePlacement } from "./use-apps";

export function useTabs(): readonly AppSpec[] {
  const { tabbar } = usePlacement();
  // the spec's words are getters: made again when the language changes, so the bar follows it
  const locale = useActiveLocale();
  // ⌘1 to ⌘9: a tenth docked app has no digit
  return useMemo(() => tabbar.map((id, i) => withFields(appSpec(id), { shortcut: i < 9 ? String(i + 1) : "" })), [tabbar, locale]);
}
