/**
 * Where the call's dock shows. Docked, it is the nav, so only on a tab's own routes; floating, it goes everywhere the app does (the tabs and the pages over
 * them). The tabs are read from the tab table's route folders (`segment`), never listed again here: a tab renamed or added (Drive, `/drive`, is the
 * `library` tab) is on both lists without anyone remembering to.
 */
import { ALL_TABS, PAGE_APPS, POD_SEGMENT } from "@/nav/tab-table";

/** The pages over the tabs a floating call still shows on. */
const PAGES = ["settings", "sylo", "history", "document", "browser"] as const;

const within = (segments: readonly string[]) => new RegExp(`^/(${segments.join("|")})(/|$)`);

/**
 * The app routes the one bar is on: every tab's, the page apps' (Remote, the Hub), and the apps your Sylo made (`apps/[id]`), since the bar floats in every
 * app. Without the last, a docked call hid the bar on an app's page and drew nothing in its place.
 */
const APP_SEGMENTS = [...ALL_TABS.map((t) => t.segment), ...Object.values(PAGE_APPS).map((a) => a.segment), POD_SEGMENT];

/** Where the docked call is (the nav is): every app's own routes. */
export const TAB_ROUTES = within(APP_SEGMENTS);

/** Where the floating call is: the apps, and the pages over them. */
export const FLOAT_ROUTES = within([...APP_SEGMENTS, ...PAGES]);
