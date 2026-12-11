import type { Href } from "expo-router";

import { DESKTOP } from "@/nav/desktop";
import { RELEASE } from "@/release";

import { CHROME_SETUP_PATH } from "./model";

/** Whether this build, in this window, adds Sylo to Chrome: the desktop app's window, in a build that has the extension. */
export const CHROME_HERE: boolean = RELEASE.chromeExtension && DESKTOP;
/** The dialog over Settings that has the steps. */
export const CHROME_DIALOG = "/settings/chrome" as Href;
/** The steps in setup's own page: the permission list is also drawn there, where the Settings dialog is not reachable. */
export const CHROME_SETUP = CHROME_SETUP_PATH as Href;
/** Where the by-hand steps are, from the page the person is on. */
export const chromeSteps = (pathname: string): Href => (pathname.startsWith("/where/") ? CHROME_SETUP : CHROME_DIALOG);
