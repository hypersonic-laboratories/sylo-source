import { Platform } from "react-native";

/** The web's system sans, as typography.ts sets it (the globe's 2D canvas needs it as a CSS font stack). */
export const GLOBE_FONT = '-apple-system, BlinkMacSystemFont, "Inter Variable", Inter, "Segoe UI", Roboto, system-ui, sans-serif';

/**
 * The system sans as Skia's font manager knows it (iOS and Android). Skia's own default, "System",
 * is a name only iOS answers to: Android has no family of that name, and every name and initial on
 * the globe drew nothing there. "sans-serif" is Android's alias for its system sans (Roboto).
 */
export const NATIVE_FONT = Platform.OS === "android" ? "sans-serif" : "System";
