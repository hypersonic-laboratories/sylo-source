/**
 * Where "open this app's usage" goes: the one place that knows. An app's usage (its Sparks, what it spent) is the Hub's own page for it, reached from the app's
 * page (View usage) and from the Sparks rows that list apps (Where your Sparks went). If the page ever moves, only this changes.
 */
import type { Href } from "expo-router";

/** The destination for an app's usage, given the id of the app's page in the Hub's catalogue (`useAppFaces`). */
export const appUsageHref = (page: string): Href => `/hub/usage?id=${encodeURIComponent(page)}` as Href;
