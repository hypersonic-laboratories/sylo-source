/**
 * The system bar's bottom inset as this device knows it (./tab-bottom.ts says why a tab needs it before UIKit tells it): what Chat last measured, kept
 * between launches, and what any tab has read in this run. One memory for the app, so the first tab to hear from UIKit settles it for the tabs not shown yet.
 */
import { kv } from "@/state/storage";

import { NATIVE_TABS } from "./native-tabs";
import { createBarBottomMemory } from "./tab-bottom";

/**
 * Where the bar's inset is kept between launches (Chat writes it as it measures: app/(app)/chat/index.tsx). Why `.v2`: the old key may hold an inset taken
 * while iOS drew the JS bar (#1966), smaller than UIKit's; read as the floor on the first cold launch it would sit the composer behind the system bar.
 */
export const BAR_BOTTOM_KEY = "sylo.chat.barBottom.v2";

export const systemBarBottom = createBarBottomMemory();

// only an iPhone on the system bar has one to remember; read once, as the app starts, so a tab's first render already has it
if (NATIVE_TABS) systemBarBottom.remember(kv.getNumber(BAR_BOTTOM_KEY));
